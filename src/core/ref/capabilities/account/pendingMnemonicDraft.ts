import type { AccountSignerRepository } from './AccountSignerRepository';
import type { AccountRecord } from './types';
import type { SignerRecord } from '../signer/types';

export type PendingMnemonicDraft = Readonly<{ accountId: string; signerId: string; signerPublicKey: string }>;

export function isPendingMnemonicSigner(signer: SignerRecord): boolean {
  return signer.kind === 'protected-software' && signer.recoveryKind === 'mnemonic' && signer.backupState === 'pending';
}

export function isDeferredMnemonicSigner(signer: SignerRecord): boolean {
  return signer.kind === 'protected-software' && signer.recoveryKind === 'mnemonic' &&
    signer.backupState === 'deferred' && Boolean(signer.envelopeJson);
}

export function findDeferredMnemonicBackup(
  repository: AccountSignerRepository,
  account: AccountRecord,
): PendingMnemonicDraft | undefined {
  if (account.identityKind !== 'classic') return undefined;
  const signers = repository.listSignersForAccount(account.id).filter(isDeferredMnemonicSigner);
  const signer = signers[0];
  return signers.length === 1 && signer?.publicKey === account.address
    ? { accountId: account.id, signerId: signer.id, signerPublicKey: signer.publicKey }
    : undefined;
}

export function findPendingMnemonicDraft(repository: AccountSignerRepository, accounts = repository.listAccounts()): PendingMnemonicDraft | undefined {
  const signers = repository.listSigners().filter(isPendingMnemonicSigner);
  if (signers.length > 1) throw new Error('multiple-pending-mnemonic-backups');
  const signer = signers[0];
  if (!signer) return undefined;
  const attached = accounts.filter(account => repository.listSignersForAccount(account.id).some(s => s.id === signer.id));
  if (attached.length !== 1) throw new Error('pending-mnemonic-backup-account-invalid');
  return { accountId: attached[0].id, signerId: signer.id, signerPublicKey: signer.publicKey };
}

/** A legacy persisted pending draft needs another eligible signer. Fresh opted-in drafts use the generated draft commit path. */
export function canDeferMnemonicDraft(
  repository: AccountSignerRepository,
  draft?: Pick<PendingMnemonicDraft, 'accountId'>,
  excludedAccountId?: string,
): boolean {
  return repository.listAccounts().some(account =>
    account.id !== draft?.accountId && account.id !== excludedAccountId && !account.hidden && account.identityKind === 'classic' &&
    repository.listSignersForAccount(account.id).some(signer =>
      signer.kind === 'protected-software' && !!signer.envelopeJson &&
      (signer.backupState === 'confirmed' || signer.backupState === 'not-required' ||
        (isDeferredMnemonicSigner(signer) && signer.publicKey === account.address)),
    ),
  );
}

// Use the same remaining-signer rule as startup for local account mutations.
export function canKeepLegacyMnemonicDraft(
  repository: AccountSignerRepository,
  excludedAccountId: string,
): boolean {
  const pending = findPendingMnemonicDraft(repository);
  return !pending || canDeferMnemonicDraft(repository, pending, excludedAccountId);
}

export function assertSavedMnemonicAccountSelectable(
  repository: AccountSignerRepository,
  expected: PendingMnemonicDraft,
  networkId: string,
): void {
  const draft = findPendingMnemonicDraft(repository);
  const account = repository.getAccount(expected.accountId);
  const attached = repository.listSignersForAccount(expected.accountId);
  const signer = attached[0];
  if (draft?.accountId !== expected.accountId || draft.signerId !== expected.signerId ||
      draft.signerPublicKey !== expected.signerPublicKey || !account || account.hidden ||
      account.networkId !== networkId || account.identityKind !== 'classic' ||
      account.address !== expected.signerPublicKey || attached.length !== 1 || signer?.id !== expected.signerId ||
      !isPendingMnemonicSigner(signer) || !signer.envelopeJson?.trim() ||
      repository.listSigners().some(item => item.id !== signer.id && item.publicKey === signer.publicKey) ||
      !canDeferMnemonicDraft(repository, expected)) throw new Error('account-not-selectable');
}

export function matchesDiscardableMnemonicDraft(
  account: AccountRecord | undefined,
  signer: SignerRecord | undefined,
  expectedEnvelope: string,
): boolean {
  return !!account && !!signer && account.identityKind === 'classic' && account.address === signer.publicKey &&
    isPendingMnemonicSigner(signer) && signer.envelopeJson === expectedEnvelope;
}
