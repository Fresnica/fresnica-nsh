import type { AccountSignerRepository } from './AccountSignerRepository';
import { canKeepLegacyMnemonicDraft } from './pendingMnemonicDraft';
import type { AccountRecord } from './types';
import type { SignerRecord } from '../signer/types';
import type { FresnicaSdkPort } from '../ports/FresnicaSdkPort';
import type { WalletProtectionUpdateGate } from '../application-security/wholeTransactionProtectionGate';

type AccountIdentity = Pick<AccountRecord, 'id' | 'address'>;
type RecoverableSigner = SignerRecord & { envelopeJson: string };

export type WatchOnlySignerRemoval = Readonly<{
  account: AccountIdentity;
  signerId: string;
  envelopeJson: string;
  envelopeRevision?: string;
}>;

export type WatchOnlyConversion = (input: Readonly<{
  passphrase: string;
  backupAcknowledged: boolean;
  signal: AbortSignal;
}>) => Promise<void>;

type Dependencies = Readonly<{
  repository: AccountSignerRepository;
  sdk: Pick<FresnicaSdkPort, 'verifyProtectedSignerPassphrase' | 'hasSystemAuthDomain' |
    'hasSignerSystemAuth' | 'removeSignerSystemAuth'>;
  wholeTransactionProtection: WalletProtectionUpdateGate;
  assertCurrent(): void;
  hasUnresolvedSubmission(): boolean;
  revokeDappAccess(accountId: string): void;
}>;

export function watchOnlyConversionSigner(
  repository: AccountSignerRepository,
  expected: AccountIdentity,
): RecoverableSigner | undefined {
  const account = repository.getAccount(expected.id);
  if (!account || account.hidden || account.identityKind !== 'classic' || account.address !== expected.address ||
      !/^G[A-Z2-7]{55}$/u.test(account.address))
    return undefined;
  const attached = repository.listSignersForAccount(account.id);
  if (attached.length !== 1) return undefined;
  const [signer] = attached;
  if (signer.kind !== 'protected-software' || signer.publicKey !== account.address || !signer.envelopeJson?.trim() ||
      (signer.recoveryKind !== 'mnemonic' && signer.recoveryKind !== 'secret') ||
      (signer.backupState !== 'confirmed' && signer.backupState !== 'not-required') ||
      repository.listSigners().some(other => other.id !== signer.id && other.publicKey === signer.publicKey) ||
      repository.listAccounts().some(other => other.id !== account.id &&
        repository.listSignersForAccount(other.id).some(item => item.id === signer.id))) return undefined;
  // The next bootstrap must not turn a separate legacy draft into a blocking backup.
  if (!canKeepLegacyMnemonicDraft(repository, account.id)) return undefined;
  return { ...signer, envelopeJson: signer.envelopeJson };
}

export function assertWatchOnlyConversionCurrent(
  repository: AccountSignerRepository,
  expected: WatchOnlySignerRemoval,
): void {
  const signer = watchOnlyConversionSigner(repository, expected.account);
  if (!signer || signer.id !== expected.signerId || signer.envelopeJson !== expected.envelopeJson ||
      signer.envelopeRevision !== expected.envelopeRevision) throw new Error('watch-only-conversion-retired');
}

// Bind the confirmation to the signer seen before displaying the destructive prompt.
export function prepareWatchOnlyConversion(deps: Dependencies, account: AccountIdentity): WatchOnlyConversion {
  deps.assertCurrent();
  const signer = watchOnlyConversionSigner(deps.repository, account);
  if (!signer) throw new Error('watch-only-conversion-unavailable');
  const expected: WatchOnlySignerRemoval = {
    account: { id: account.id, address: account.address },
    signerId: signer.id,
    envelopeJson: signer.envelopeJson,
    envelopeRevision: signer.envelopeRevision,
  };

  return ({ passphrase, backupAcknowledged, signal }) => deps.wholeTransactionProtection.runExclusive(async () => {
    const check = () => {
      deps.assertCurrent();
      if (signal.aborted) throw new Error('watch-only-conversion-retired');
      if (deps.hasUnresolvedSubmission()) throw new Error('watch-only-conversion-pending');
      assertWatchOnlyConversionCurrent(deps.repository, expected);
    };
    if (!backupAcknowledged || !passphrase) throw new Error('watch-only-conversion-backup-required');
    check();
    const verified = await deps.sdk.verifyProtectedSignerPassphrase({
      expectedSignerPublicKey: signer.publicKey, envelopeJson: expected.envelopeJson, appPassphrase: passphrase,
    });
    check();
    if (verified !== true) throw new Error('invalid-passcode');

    if (await deps.sdk.hasSystemAuthDomain()) {
      check();
      // Remove this signer only; the wallet's other biometric registrations remain valid.
      await deps.sdk.removeSignerSystemAuth(signer.publicKey);
      check();
      if (await deps.sdk.hasSignerSystemAuth(expected.envelopeJson, signer.publicKey))
        throw new Error('watch-only-conversion-native-cleanup');
    }
    check();
    deps.revokeDappAccess(expected.account.id);
    check();
    deps.repository.removeUniqueAccountSigner(expected);
  });
}
