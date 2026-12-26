import { assertWatchOnlyConversionCurrent, type WatchOnlySignerRemoval } from '../../../capabilities/account/watchOnlyConversion';
import { matchesDiscardableMnemonicDraft } from '../../../capabilities/account/pendingMnemonicDraft';
import { signerInventory, type ProtectionUpdate } from '../../../capabilities/application-security/recoveryManagement';
import type {
  AccountSignerRegistration,
  AccountSignerRepository,
  AccountSortOrderUpdate,
  WatchOnlySignerUpgrade,
} from '../../../capabilities/account/AccountSignerRepository';
import {
  findOrphanSignerIds,
  isWatchOnly as deriveWatchOnly,
} from '../../../capabilities/account/walletInvariants';
import type {
  AccountRecord,
  AccountSignerReference,
} from '../../../capabilities/account/types';
import type {
  BackupState,
  SignerRecord,
} from '../../../capabilities/signer/types';

export class InMemoryAccountSignerRepository implements AccountSignerRepository {
  private readonly accounts = new Map<string, AccountRecord>();
  private readonly signers = new Map<string, SignerRecord>();
  private readonly references = new Map<string, AccountSignerReference>();

  replaceProtection(expected: readonly SignerRecord[], updates: readonly ProtectionUpdate[], now: Date): void {
    const replace = () => {
      if (signerInventory(this.listSigners()) !== signerInventory(expected)) throw new Error('protection-context-changed');
      const targets = expected.filter(s => s.kind === 'protected-software');
      if (updates.length !== targets.length || new Set(updates.map(u => u.id)).size !== targets.length ||
          targets.some(s => !updates.some(u => u.id === s.id && u.protectedSigner.signerPublicKey === s.publicKey && Boolean(u.protectedSigner.envelopeJson))))
        throw new Error('protection-update-invalid');
      for (const update of updates) {
        const signer = this.signers.get(update.id)!;
        this.signers.set(update.id, { ...signer, envelopeJson: update.protectedSigner.envelopeJson, envelopeRevision: `${now.getTime()}:${update.id}`, updatedAt: now });
      }
    };
    replace();
  }

  createAccount(account: AccountRecord): void {
    this.assertAccountIdentityAvailable(account);
    this.accounts.set(account.id, account);
  }

  createSigner(signer: SignerRecord): void {
    this.signers.set(signer.id, signer);
  }

  createAccountWithSigner(registration: AccountSignerRegistration): void {
    const {account, signer, attachedAt} = registration;
    this.assertAccountIdentityAvailable(account);

    const referenceId = this.referenceId(account.id, signer.id);
    this.accounts.set(account.id, account);
    this.signers.set(signer.id, signer);
    this.references.set(referenceId, {
      id: referenceId,
      accountId: account.id,
      signerId: signer.id,
      createdAt: attachedAt,
    });
  }

  upgradeWatchOnlyAccountWithSigner(registration: WatchOnlySignerUpgrade): void {
    const {accountId, signer, attachedAt} = registration;
    if (!this.accounts.has(accountId)) {
      throw new Error('account-not-found');
    }
    if (!this.isWatchOnly(accountId)) {
      throw new Error('account-not-watch-only');
    }
    if (this.signers.has(signer.id)) {
      throw new Error('signer-already-exists');
    }

    const referenceId = this.referenceId(accountId, signer.id);
    this.signers.set(signer.id, signer);
    this.references.set(referenceId, {
      id: referenceId,
      accountId,
      signerId: signer.id,
      createdAt: attachedAt,
    });
  }

  attachSigner(accountId: string, signerId: string, createdAt: Date): void {
    if (!this.accounts.has(accountId)) {
      throw new Error('account-not-found');
    }

    if (!this.signers.has(signerId)) {
      throw new Error('signer-not-found');
    }

    const id = this.referenceId(accountId, signerId);
    this.references.set(id, {id, accountId, signerId, createdAt});
  }

  detachSigner(accountId: string, signerId: string): void {
    this.references.delete(this.referenceId(accountId, signerId));
    this.deleteOrphanSigners();
  }

  removeUniqueAccountSigner(expected: WatchOnlySignerRemoval): void {
    assertWatchOnlyConversionCurrent(this, expected);
    const refs = [...this.references.values()].filter(
      ref => ref.accountId === expected.account.id || ref.signerId === expected.signerId,
    );
    if (refs.length !== 1) throw new Error('watch-only-conversion-retired');
    this.references.delete(refs[0].id);
    this.signers.delete(expected.signerId);
  }

  deleteAccount(accountId: string): void {
    this.accounts.delete(accountId);

    for (const [id, reference] of this.references.entries()) {
      if (reference.accountId === accountId) {
        this.references.delete(id);
      }
    }

    this.deleteOrphanSigners();
  }

  discardPendingMnemonicDraft(accountId: string, signerId: string, expectedEnvelope: string): void {
    const account = this.accounts.get(accountId);
    const primary = this.signers.get(signerId);
    const references = [...this.references.values()];
    const reference = this.referenceId(accountId, signerId);
    if (!matchesDiscardableMnemonicDraft(account, primary, expectedEnvelope) || !this.references.has(reference) ||
        references.filter(ref => ref.accountId === accountId || ref.signerId === signerId).length !== 1)
      throw new Error('pending-draft-not-discardable');
    this.accounts.delete(accountId);
    this.references.delete(reference);
    this.signers.delete(signerId);
  }

  getAccount(accountId: string): AccountRecord | undefined {
    return this.accounts.get(accountId);
  }

  getSigner(signerId: string): SignerRecord | undefined {
    return this.signers.get(signerId);
  }

  listAccounts(): AccountRecord[] {
    return [...this.accounts.values()];
  }

  listSigners(): SignerRecord[] {
    return [...this.signers.values()];
  }

  setAccountLabel(accountId: string, label: string, updatedAt: Date): void {
    const account = this.accounts.get(accountId);
    if (!account) {
      throw new Error('account-not-found');
    }
    this.accounts.set(accountId, {...account, label, updatedAt});
  }

  setAccountHidden(accountId: string, hidden: boolean, updatedAt: Date): void {
    const account = this.accounts.get(accountId);
    if (!account) {
      throw new Error('account-not-found');
    }
    this.accounts.set(accountId, {...account, hidden, updatedAt});
  }

  setAccountSortOrders(updates: readonly AccountSortOrderUpdate[]): void {
    for (const update of updates) {
      if (!this.accounts.has(update.accountId)) {
        throw new Error('account-not-found');
      }
    }

    for (const update of updates) {
      const account = this.accounts.get(update.accountId)!;
      this.accounts.set(update.accountId, {
        ...account,
        sortOrder: update.sortOrder,
        updatedAt: update.updatedAt,
      });
    }
  }

  listSignersForAccount(accountId: string): SignerRecord[] {
    const signerIds = [...this.references.values()]
      .filter(reference => reference.accountId === accountId)
      .map(reference => reference.signerId);

    return signerIds.flatMap(signerId => {
      const signer = this.signers.get(signerId);
      return signer ? [signer] : [];
    });
  }

  setSignerBackupState(
    signerId: string,
    backupState: BackupState,
    updatedAt: Date,
  ): void {
    const signer = this.signers.get(signerId);
    if (!signer) {
      throw new Error('signer-not-found');
    }

    this.signers.set(signerId, {...signer, backupState, updatedAt});
  }

  isWatchOnly(accountId: string): boolean {
    return deriveWatchOnly(accountId, [...this.references.values()]);
  }

  private assertAccountIdentityAvailable(account: AccountRecord): void {
    const duplicate = [...this.accounts.values()].some(
      existing =>
        existing.networkId === account.networkId &&
        existing.address === account.address,
    );

    if (duplicate) {
      throw new Error('duplicate-account-identity');
    }
  }

  private deleteOrphanSigners(): void {
    const orphanIds = findOrphanSignerIds(
      [...this.signers.values()],
      [...this.references.values()],
    );

    for (const signerId of orphanIds) {
      this.signers.delete(signerId);
    }
  }

  private referenceId(accountId: string, signerId: string): string {
    return `${accountId}:${signerId}`;
  }
}
