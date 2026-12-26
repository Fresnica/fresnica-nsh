import type { AccountSignerRepository } from '../account/AccountSignerRepository';
import type { FresnicaSdkPort } from '../ports/FresnicaSdkPort';
import type { ProtectedSigner, RevealedSigningMaterial } from '../ports/fresnicaTypes';
import type { SignerRecord } from '../signer/types';
import { assertNewProtectionPassphrase } from './newPassphrasePolicy';
import type { WalletProtectionUpdateGate } from './wholeTransactionProtectionGate';

export type ProtectionUpdate = Readonly<{ id: string; protectedSigner: ProtectedSigner }>;
export interface RecoveryRepository extends AccountSignerRepository {
  replaceProtection(expected: readonly SignerRecord[], updates: readonly ProtectionUpdate[], now: Date): void;
}
export type RecoveryManagementDependencies = Readonly<{
  sdk: FresnicaSdkPort;
  repository: RecoveryRepository;
  hasUnresolvedSubmission: () => boolean;
  retireAfterPassphraseChange?: () => void | Readonly<{
    listSigners: AccountSignerRepository['listSigners'];
    registerSignerSystemAuth: FresnicaSdkPort['registerSignerSystemAuth'];
  }>;
  wholeTransactionProtection?: WalletProtectionUpdateGate;
  captureReviewedSigningRotation?: (signal: AbortSignal) => Promise<
    ((assertCommittedInventory: () => void, signal: AbortSignal) => Promise<void>) | undefined
  >;
  assertCurrent: () => void;
  now: () => Date;
}>;
const rotating = new WeakSet<RecoveryRepository>();
export function signerInventory(signers: readonly SignerRecord[]): string {
  return JSON.stringify([...signers].sort((a, b) => a.id.localeCompare(b.id)));
}
export function recoverySigners(repository: AccountSignerRepository, accountId: string): SignerRecord[] {
  if (!repository.getAccount(accountId)) return [];
  return repository
    .listSignersForAccount(accountId)
    .filter(
      s =>
        s.kind === 'protected-software' &&
        Boolean(s.envelopeJson) &&
        (s.recoveryKind === 'mnemonic' || s.recoveryKind === 'secret') &&
        s.backupState !== 'pending',
    );
}
export async function revealRecoveryMaterial(
  deps: RecoveryManagementDependencies,
  input: Readonly<{ accountId: string; signerId: string; passphrase: string; signal: AbortSignal }>,
): Promise<RevealedSigningMaterial> {
  deps.assertCurrent();
  if (input.signal.aborted || rotating.has(deps.repository)) throw new Error('recovery-unavailable');
  const before = signerInventory(deps.repository.listSigners());
  const signer = recoverySigners(deps.repository, input.accountId).find(s => s.id === input.signerId);
  if (!signer?.envelopeJson || !input.passphrase) throw new Error('recovery-unavailable');
  const material = await deps.sdk.reveal({
    envelopeJson: signer.envelopeJson,
    expectedSignerPublicKey: signer.publicKey,
    freshAppPassphrase: input.passphrase,
  });
  deps.assertCurrent();
  if (
    input.signal.aborted ||
    rotating.has(deps.repository) ||
    before !== signerInventory(deps.repository.listSigners()) ||
    material.kind !== signer.recoveryKind
  )
    throw new Error('recovery-context-changed');
  if (material.kind === 'secret' ? !material.secret : !material.mnemonic) throw new Error('recovery-unavailable');
  return material;
}
type ChangeWalletPassphraseInput = Readonly<{
  currentPassphrase: string;
  newPassphrase: string;
  confirmation: string;
  shortPassphraseRiskAccepted?: boolean;
  signal: AbortSignal;
}>;

export function changeWalletPassphrase(
  deps: RecoveryManagementDependencies,
  input: ChangeWalletPassphraseInput,
): Promise<void> {
  const work = () => stageAndCommitWalletPassphrase(deps, input);
  return deps.wholeTransactionProtection ? deps.wholeTransactionProtection.runExclusive(work) : work();
}

async function stageAndCommitWalletPassphrase(
  deps: RecoveryManagementDependencies,
  input: ChangeWalletPassphraseInput,
): Promise<void> {
  assertNewProtectionPassphrase(input.newPassphrase, input.shortPassphraseRiskAccepted);
  if (
    !input.currentPassphrase ||
    input.newPassphrase !== input.confirmation ||
    input.newPassphrase === input.currentPassphrase
  )
    throw new Error('passphrase-confirmation-invalid');
  if (rotating.has(deps.repository)) throw new Error('protection-busy');
  const expected = deps.repository.listSigners().map(s => ({ ...s }));
  const targets = expected.filter(s => s.kind === 'protected-software');
  const check = () => {
    deps.assertCurrent();
    if (
      input.signal.aborted ||
      deps.hasUnresolvedSubmission() ||
      signerInventory(deps.repository.listSigners()) !== signerInventory(expected)
    )
      throw new Error('protection-context-changed');
  };
  check();
  if (!targets.length || targets.some(s => !s.envelopeJson || s.backupState === 'pending'))
    throw new Error('protection-unavailable');
  rotating.add(deps.repository);
  try {
    // Discovery is optional. A partial snapshot cannot authorize restoration.
    const discovery = await optionalEnrollment(async signal => {
      const enrolled = new Set<string>();
      if ((await deps.sdk.hasSystemAuthDomain()) !== true) return;
      for (const signer of targets) {
        if (signal.aborted) return;
        check();
        const registered = await deps.sdk.hasSignerSystemAuth(signer.envelopeJson!, signer.publicKey);
        if (registered === true) enrolled.add(signer.id);
        else if (registered !== false) return;
      }
      if (signal.aborted || !enrolled.size) return;
      check();
      const renew = enrolled.size === targets.length
        ? await deps.captureReviewedSigningRotation?.(input.signal)
        : undefined;
      return { enrolled, renew };
    });
    check();
    const updates: ProtectionUpdate[] = [];
    for (const signer of targets) {
      check();
      const next = await deps.sdk.reprotect({
        envelopeJson: signer.envelopeJson!,
        currentPassphrase: input.currentPassphrase,
        newPassphrase: input.newPassphrase,
        expectedSignerPublicKey: signer.publicKey,
      });
      check();
      if (next.signerPublicKey !== signer.publicKey || !next.envelopeJson || next.envelopeJson === signer.envelopeJson)
        throw new Error('protection-identity-mismatch');
      const verified = await deps.sdk.verifyProtectedSignerPassphrase({
        envelopeJson: next.envelopeJson,
        appPassphrase: input.newPassphrase,
        expectedSignerPublicKey: signer.publicKey,
      });
      check();
      if (verified !== true) throw new Error('protection-verification-failed');
      updates.push({ id: signer.id, protectedSigner: next });
    }
    check();
    // The pinned RN SDK invalidates old signer registration inside reprotect. Commit
    // all new envelopes before passing any of them back to native registration.
    deps.repository.replaceProtection(expected, updates, deps.now());
    // The old screen unmounts on revision change. Only the new, revision-bound
    // enrollment methods may continue after this point.
    const scope = deps.retireAfterPassphraseChange?.();
    if (!discovery) return;
    await optionalEnrollment(async signal => {
      const list = () => scope ? scope.listSigners() : deps.repository.listSigners();
      const inventory = list();
      if (updates.some(({ id, protectedSigner }) => !inventory.some(signer =>
        signer.id === id && signer.publicKey === protectedSigner.signerPublicKey &&
        signer.envelopeJson === protectedSigner.envelopeJson))) return;
      const committed = signerInventory(inventory);
      const assertCommittedInventory = () => {
        deps.assertCurrent();
        if (signal.aborted || (!scope && input.signal.aborted) || signerInventory(list()) !== committed)
          throw new Error('protection-context-changed');
      };
      let restoredAll = true;
      for (const { id, protectedSigner } of updates) {
        if (!discovery.enrolled.has(id)) continue;
        assertCommittedInventory();
        try {
          const registered = await (scope || deps.sdk).registerSignerSystemAuth({
            envelopeJson: protectedSigner.envelopeJson,
            appPassphrase: input.newPassphrase,
            expectedSignerPublicKey: protectedSigner.signerPublicKey,
          });
          if (registered !== true) restoredAll = false;
        } catch {
          restoredAll = false;
        }
      }
      if (restoredAll && discovery.renew) {
        assertCommittedInventory();
        await discovery.renew(assertCommittedInventory, scope ? signal : input.signal);
      }
    });
  } finally {
    rotating.delete(deps.repository);
  }
}

// Bound each optional phase, never reprotect or the atomic repository write.
// Native work may settle late. The expired signal fences subsequent writes.
async function optionalEnrollment<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(undefined);
    }, 5000);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
