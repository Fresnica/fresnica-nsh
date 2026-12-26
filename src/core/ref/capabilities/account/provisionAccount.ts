import type { FresnicaSdkPort } from '../ports/FresnicaSdkPort';
import type { ProtectedSigner } from '../ports/fresnicaTypes';
import { authorizeAccountProtection } from '../application-security/authorizeAccountProtection';
import {
  protectedSignerVerificationIdentity,
  requiresExistingAppPassphrase,
  verifyExistingAppPassphrase,
} from '../application-security/verifyExistingAppPassphrase';
import { canDeferMnemonicDraft } from './pendingMnemonicDraft';
import type { AccountSignerRepository } from './AccountSignerRepository';
import { nextAccountSortOrder } from './accountOrder';
import {
  mnemonicGenerationStrength,
  type NewMnemonicLanguage,
  type NewMnemonicOption,
  type NewMnemonicWordCount,
} from './newMnemonicLength';
import type { AccountRecord } from './types';
import type { BackupState, RecoveryKind, SignerRecord } from '../signer/types';

export type ProvisionRecordIdFactory = (kind: 'account' | 'signer') => string;

export type ProvisionAccountDependencies = {
  sdk: FresnicaSdkPort;
  repository: AccountSignerRepository;
  createId: ProvisionRecordIdFactory;
  now: () => Date;
};

export type WatchOnlyAccountInput = {
  address: string;
  networkId: string;
  label?: string;
};

export type ProvisionAccountBaseInput = {
  appPassphrase: string;
  networkId: string;
  label?: string;
};

export type ImportSecretAccountInput = ProvisionAccountBaseInput & {
  secret: string;
};

export type ImportMnemonicAccountInput = ProvisionAccountBaseInput & {
  mnemonic: string;
  mnemonicPassphrase: string;
  index: number;
  language?: string;
};

export type WatchOnlyUpgradeTarget = Readonly<Pick<AccountRecord, 'id' | 'address' | 'networkId'>>;

type WatchOnlyUpgradeInput = Readonly<{
  appPassphrase: string;
  confirmAppPassphrase?: string;
  shortPassphraseRiskAccepted?: boolean;
}> & (
  | Readonly<{ kind: 'secret'; secret: string }>
  | Readonly<{ kind: 'mnemonic'; mnemonic: string; mnemonicPassphrase: string; index: number; language?: string }>
);

export function canUpgradeWatchOnlyAccount(
  repository: AccountSignerRepository,
  target: WatchOnlyUpgradeTarget,
): boolean {
  return resolveWatchOnlyUpgradeTarget(repository, target) !== undefined;
}

function resolveWatchOnlyUpgradeTarget(
  repository: AccountSignerRepository,
  target: WatchOnlyUpgradeTarget,
): AccountRecord | undefined {
  const account = repository.getAccount(target.id);
  return account?.identityKind === 'classic' &&
    account.networkId === target.networkId &&
    account.address === target.address &&
    /^G[A-Z2-7]{55}$/u.test(account.address) &&
    !account.hidden &&
    repository.isWatchOnly(account.id)
    ? account : undefined;
}

export type GenerateMnemonicAccountInput = ProvisionAccountBaseInput & {
  language: string;
  strength: number;
  mnemonicPassphrase: string;
  index: number;
};

export type DeriveMnemonicAccountInput = ProvisionAccountBaseInput & {
  sourceEnvelopeJson: string;
  expectedSourceSignerPublicKey: string;
  index: number;
  backupState: Extract<BackupState, 'confirmed' | 'not-required'>;
};

export type ProvisionedAccount = {
  account: AccountRecord;
  signer: SignerRecord;
};

export type GeneratedProvisionedAccount = ProvisionedAccount & {
  mnemonic: string;
  language: string;
  index: number;
};

export type GeneratedMnemonicDraft = Readonly<{ mnemonic: string }>;
type LanguageDrafts = Readonly<Record<NewMnemonicWordCount, GeneratedMnemonicDraft>>;
export type GeneratedMnemonicDrafts = Readonly<Record<NewMnemonicLanguage, LanguageDrafts>>;

type PrepareGeneratedMnemonicDraftsInput = Readonly<{
  networkId: string;
  label?: string;
  appPassphrase: string;
  confirmAppPassphrase?: string;
  shortPassphraseRiskAccepted?: boolean;
}>;

type MnemonicDraftOwner = {
  sdk: FresnicaSdkPort;
  repository: AccountSignerRepository;
  networkId: string;
  label?: string;
  recordsIdentity: string;
  existingCredential: boolean;
  choices: Map<string, { token: symbol; publicKey: string }>;
};

type MnemonicDraftState = Readonly<{
  owner: MnemonicDraftOwner;
  option: NewMnemonicOption;
  token: symbol;
  signer: ProtectedSigner;
}>;

// Opaque draft identity: copying a display object cannot authorize a write.
// Neither a mnemonic nor a passphrase is kept in these values.
const mnemonicDrafts = new WeakMap<GeneratedMnemonicDraft, MnemonicDraftState>();
const currentMnemonicDraftOwner = new WeakMap<AccountSignerRepository, MnemonicDraftOwner>();

// One repository owner spans credential authorization and protected writes.
// A remounted route shares only settlement, never credentials or results.
const protectedProvisions = new WeakMap<AccountSignerRepository, Promise<void>>();
const provisioningObservers = new WeakMap<AccountSignerRepository, Set<() => void>>();

export class AccountProvisioningInProgressError extends Error {
  constructor() {
    super('account-provisioning-in-progress');
  }
}

type ProvisionAuthorization = () => void | Promise<void>;

// Returns a synchronous ownership check for the final write. Approval alone
// is insufficient if the review is retired while its callback settles.
export type MnemonicImportAddressReview = (address: string) => Promise<() => void>;

export function subscribeProtectedAccountProvisioning(
  repository: AccountSignerRepository,
  onSettled: () => void,
): () => void {
  const observers = provisioningObservers.get(repository) ?? new Set<() => void>();
  provisioningObservers.set(repository, observers);
  observers.add(onSettled);
  return () => {
    observers.delete(onSettled);
    if (!observers.size && provisioningObservers.get(repository) === observers) {
      provisioningObservers.delete(repository);
    }
  };
}

export async function registerWatchOnlyAccount(
  dependencies: ProvisionAccountDependencies,
  input: WatchOnlyAccountInput,
): Promise<AccountRecord> {
  const networkId = requireNonEmpty(input.networkId, 'networkId');
  const identity = await dependencies.sdk.parseAccount(input.address);
  const now = dependencies.now();
  const account: AccountRecord = {
    id: requireRecordId(dependencies.createId('account'), 'account'),
    address: identity.address,
    identityKind: identity.kind,
    networkId,
    label: input.label?.trim() ?? '',
    sortOrder: nextAccountSortOrder(dependencies.repository.listAccounts()),
    hidden: false,
    createdAt: now,
    updatedAt: now,
  };

  dependencies.repository.createAccount(account);
  return account;
}

export async function importSecretAccount(
  dependencies: ProvisionAccountDependencies,
  input: ImportSecretAccountInput,
  authorize?: ProvisionAuthorization,
): Promise<ProvisionedAccount> {
  return runProtectedProvisioning(dependencies.repository, authorize, async assertProtectionCurrent => {
    const protectedSigner = await dependencies.sdk.protectSecret({
      secret: input.secret,
      appPassphrase: input.appPassphrase,
    });

    return persistProtectedSigner(dependencies, protectedSigner, {
      networkId: input.networkId,
      label: input.label,
      recoveryKind: 'secret',
      backupState: 'not-required',
      duplicatePolicy: 'upgrade-watch-only',
      assertProtectionCurrent,
    });
  });
}

export async function importMnemonicAccount(
  dependencies: ProvisionAccountDependencies,
  input: ImportMnemonicAccountInput,
  authorize?: ProvisionAuthorization,
  reviewAddress?: MnemonicImportAddressReview,
): Promise<ProvisionedAccount> {
  return runProtectedProvisioning(dependencies.repository, authorize, async assertProtectionCurrent => {
    const protectedSigner = await dependencies.sdk.protectMnemonic({
      mnemonic: input.mnemonic,
      mnemonicPassphrase: input.mnemonicPassphrase,
      index: input.index,
      language: input.language,
      appPassphrase: input.appPassphrase,
    });

    return persistProtectedSigner(dependencies, protectedSigner, {
      networkId: input.networkId,
      label: input.label,
      recoveryKind: 'mnemonic',
      backupState: 'not-required',
      duplicatePolicy: 'upgrade-watch-only',
      assertProtectionCurrent,
      reviewAddress,
    });
  });
}

/** Attach authority to the reviewed public identity, never provision a different account. */
export async function upgradeWatchOnlyAccount(
  dependencies: ProvisionAccountDependencies,
  target: WatchOnlyUpgradeTarget,
  input: WatchOnlyUpgradeInput,
  assertCurrent: () => void,
): Promise<ProvisionedAccount> {
  const expected = { id: target.id, address: target.address, networkId: target.networkId };
  const assertTargetCurrent = () => {
    assertCurrent();
    const account = resolveWatchOnlyUpgradeTarget(dependencies.repository, expected);
    if (!account) throw new Error('watch-only-upgrade-unavailable');
    return account;
  };
  return runProtectedProvisioning(dependencies.repository, async () => {
    assertTargetCurrent();
    await authorizeAccountProtection(
      dependencies, input.appPassphrase, input.confirmAppPassphrase, input.shortPassphraseRiskAccepted,
    );
  }, async assertProtectionCurrent => {
    assertTargetCurrent();
    const { appPassphrase } = input;
    const expectedSignerPublicKey = expected.address;
    let protectedSigner: ProtectedSigner;
    try {
      protectedSigner = input.kind === 'secret'
        ? await dependencies.sdk.protectSecret({ secret: input.secret, appPassphrase, expectedSignerPublicKey })
        : await dependencies.sdk.protectMnemonic({
            mnemonic: input.mnemonic, mnemonicPassphrase: input.mnemonicPassphrase,
            language: input.language, index: input.index, appPassphrase, expectedSignerPublicKey,
          });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'identity-mismatch') {
        throw new Error('watch-only-address-mismatch');
      }
      throw error;
    }
    assertTargetCurrent();
    return persistProtectedSigner(dependencies, protectedSigner, {
      networkId: expected.networkId,
      recoveryKind: input.kind,
      backupState: 'not-required',
      watchOnlyUpgrade: { target: expected, assertTargetCurrent },
      assertProtectionCurrent,
    });
  });
}

export async function generateMnemonicAccount(
  dependencies: ProvisionAccountDependencies,
  input: GenerateMnemonicAccountInput,
  authorize?: ProvisionAuthorization,
): Promise<GeneratedProvisionedAccount> {
  return runProtectedProvisioning(dependencies.repository, authorize, async assertProtectionCurrent => {
    assertNoPendingMnemonicBackup(dependencies.repository);
    const generated = await dependencies.sdk.generateMnemonic({
      language: input.language,
      strength: input.strength,
      mnemonicPassphrase: input.mnemonicPassphrase,
      index: input.index,
      appPassphrase: input.appPassphrase,
    });

    const persisted = await persistProtectedSigner(dependencies, generated.signer, {
      networkId: input.networkId,
      label: input.label,
      recoveryKind: 'mnemonic',
      backupState: 'pending',
      assertProtectionCurrent,
    });

    return {
      ...persisted,
      mnemonic: generated.mnemonic,
      language: generated.language,
      index: generated.index,
    };
  });
}

export async function prepareGeneratedMnemonicDrafts(
  dependencies: ProvisionAccountDependencies,
  input: PrepareGeneratedMnemonicDraftsInput,
  assertCurrent: () => void,
  onAuthorized?: () => void,
): Promise<GeneratedMnemonicDrafts> {
  const { sdk, repository } = dependencies;
  const networkId = requireNonEmpty(input.networkId, 'networkId');
  return runProtectedProvisioning(repository, undefined, async assertProtectionCurrent => {
    const owner: MnemonicDraftOwner = {
      sdk,
      repository,
      networkId,
      label: input.label?.trim(),
      recordsIdentity: mnemonicDraftRecordsIdentity(repository),
      existingCredential: requiresExistingAppPassphrase(repository),
      choices: new Map(),
    };
    const assertSafe = () => assertMnemonicDraftContext(owner, assertCurrent, assertProtectionCurrent);
    assertSafe();
    await authorizeAccountProtection(
      dependencies, input.appPassphrase, input.confirmAppPassphrase, input.shortPassphraseRiskAccepted,
    );
    assertSafe();
    onAuthorized?.();
    assertSafe();
    async function prepareLanguage(language: NewMnemonicLanguage): Promise<LanguageDrafts> {
      const words24 = await generateTransientMnemonic(owner, { language, count: '24' }, input.appPassphrase, assertSafe);
      const words12 = await generateTransientMnemonic(owner, { language, count: '12' }, input.appPassphrase, assertSafe);
      return Object.freeze({ '24': words24, '12': words12 });
    }
    // Generate sequentially under the same foreground authorization. No
    // password survives this preparation just to support a later switch.
    const drafts = Object.freeze({
      english: await prepareLanguage('english'),
      chinese_simplified: await prepareLanguage('chinese_simplified'),
      chinese_traditional: await prepareLanguage('chinese_traditional'),
    });
    assertSafe();
    currentMnemonicDraftOwner.set(repository, owner);
    return drafts;
  });
}

export async function refreshGeneratedMnemonicDraft(
  dependencies: ProvisionAccountDependencies,
  draft: GeneratedMnemonicDraft,
  appPassphrase: string,
  assertCurrent: () => void,
): Promise<GeneratedMnemonicDraft> {
  const { sdk, repository } = dependencies;
  return runProtectedProvisioning(repository, undefined, async assertProtectionCurrent => {
    const state = requireActiveMnemonicDraft(dependencies, draft);
    const { owner, option, signer } = state;
    const assertSafe = () => {
      assertMnemonicDraftContext(owner, assertCurrent, assertProtectionCurrent);
      requireActiveMnemonicDraft(dependencies, draft);
    };
    assertSafe();
    if (owner.existingCredential) {
      await verifyExistingAppPassphrase(dependencies, appPassphrase);
    } else if (!(await sdk.verifyProtectedSignerPassphrase({
      envelopeJson: signer.envelopeJson,
      expectedSignerPublicKey: signer.signerPublicKey,
      appPassphrase,
    }))) {
      throw new Error('invalid-passcode');
    }
    assertSafe();
    return generateTransientMnemonic(owner, option, appPassphrase, assertSafe);
  });
}

export async function commitGeneratedMnemonicDraft(
  dependencies: ProvisionAccountDependencies,
  draft: GeneratedMnemonicDraft,
  networkId: string,
  assertCurrent: () => void,
  backupState: 'pending' | 'confirmed' | 'deferred' = 'pending',
): Promise<ProvisionedAccount> {
  const { repository } = dependencies;
  return runProtectedProvisioning(repository, undefined, async assertProtectionCurrent => {
    const { owner, signer } = requireActiveMnemonicDraft(dependencies, draft);
    if (networkId !== owner.networkId) throw new Error('mnemonic-draft-network-changed');
    const assertSafe = () => {
      assertMnemonicDraftContext(owner, assertCurrent, assertProtectionCurrent);
      requireActiveMnemonicDraft(dependencies, draft);
    };
    assertSafe();

    // The chosen backup outcome is stored atomically with the exact protected signer.
    const result = await persistProtectedSigner(dependencies, signer, {
      networkId: owner.networkId,
      label: owner.label,
      recoveryKind: 'mnemonic',
      backupState,
      requireExactAddress: true,
      assertProtectionCurrent: assertSafe,
    });
    currentMnemonicDraftOwner.delete(repository);
    owner.choices.clear();
    return result;
  });
}

async function generateTransientMnemonic(
  owner: MnemonicDraftOwner,
  option: NewMnemonicOption,
  appPassphrase: string,
  assertSafe: () => void,
): Promise<GeneratedMnemonicDraft> {
  const { language, count } = option;
  assertSafe();
  const generated = await owner.sdk.generateMnemonic({
    language,
    index: 0,
    mnemonicPassphrase: '',
    strength: mnemonicGenerationStrength(count),
    appPassphrase,
  });
  assertSafe();
  const { signerPublicKey, envelopeJson } = generated.signer;
  if (generated.language !== language || generated.index !== 0 ||
      generated.mnemonic.trim().split(/\s+/u).length !== Number(count) ||
      !signerPublicKey.trim() || !envelopeJson.trim()) {
    throw new Error('mnemonic-draft-invalid-sdk-result');
  }
  if ([...owner.choices.values()].some(choice => choice.publicKey === signerPublicKey)) {
    throw new Error('mnemonic-draft-duplicate-signer');
  }

  const draft = Object.freeze({ mnemonic: generated.mnemonic });
  const token = Symbol();
  mnemonicDrafts.set(draft, { owner, option, token, signer: { signerPublicKey, envelopeJson } });
  // Retire only the previous draft of this language and length after success.
  owner.choices.set(mnemonicDraftKey(option), { token, publicKey: signerPublicKey });
  return draft;
}

function mnemonicDraftKey({ language, count }: NewMnemonicOption): string {
  return language + ':' + count;
}

function requireActiveMnemonicDraft(
  { sdk, repository }: ProvisionAccountDependencies,
  draft: GeneratedMnemonicDraft,
): MnemonicDraftState {
  const state = mnemonicDrafts.get(draft);
  if (!state || sdk !== state.owner.sdk || repository !== state.owner.repository ||
      currentMnemonicDraftOwner.get(repository) !== state.owner ||
      state.owner.choices.get(mnemonicDraftKey(state.option))?.token !== state.token) {
    throw new Error('mnemonic-draft-no-longer-current');
  }
  return state;
}

function assertMnemonicDraftContext(
  owner: MnemonicDraftOwner,
  assertCurrent: () => void,
  assertProtectionCurrent: () => void,
): void {
  assertCurrent();
  if (!canDeferMnemonicDraft(owner.repository)) assertNoPendingMnemonicBackup(owner.repository);
  assertProtectionCurrent();
  if (mnemonicDraftRecordsIdentity(owner.repository) !== owner.recordsIdentity) {
    throw new Error('mnemonic-draft-wallet-records-changed');
  }
}

function mnemonicDraftRecordsIdentity(repository: AccountSignerRepository): string {
  const accounts = [...repository.listAccounts()].sort((left, right) => left.id.localeCompare(right.id));
  const signers = [...repository.listSigners()].sort((left, right) => left.id.localeCompare(right.id));
  return JSON.stringify([
    accounts.map(account => [
      account,
      repository.listSignersForAccount(account.id).map(signer => signer.id).sort(),
    ]),
    signers,
  ]);
}

export async function deriveMnemonicAccount(
  dependencies: ProvisionAccountDependencies,
  input: DeriveMnemonicAccountInput,
): Promise<ProvisionedAccount> {
  // The existing derive SDK call owns fresh source-passphrase authorization.
  return runProtectedProvisioning(dependencies.repository, undefined, async assertProtectionCurrent => {
    const protectedSigner = await dependencies.sdk.deriveMnemonicSigner({
      sourceEnvelopeJson: input.sourceEnvelopeJson,
      appPassphrase: input.appPassphrase,
      expectedSourceSignerPublicKey: input.expectedSourceSignerPublicKey,
      index: input.index,
    });

    return persistProtectedSigner(dependencies, protectedSigner, {
      networkId: input.networkId,
      label: input.label,
      recoveryKind: 'mnemonic',
      backupState: input.backupState,
      duplicatePolicy: 'upgrade-watch-only',
      assertProtectionCurrent,
    });
  });
}

async function runProtectedProvisioning<T>(
  repository: AccountSignerRepository,
  authorize: ProvisionAuthorization | undefined,
  provision: (assertProtectionCurrent: () => void) => Promise<T>,
): Promise<T> {
  const active = protectedProvisions.get(repository);
  if (active) {
    await active;
    // The caller must reconcile current public state and explicitly retry.
    // It must never run an authorization decision made before this owner.
    throw new AccountProvisioningInProgressError();
  }
  let settle!: () => void;
  const completion = new Promise<void>(resolve => { settle = resolve; });
  protectedProvisions.set(repository, completion);
  try {
    const protectionIdentity = protectedSignerVerificationIdentity(repository);
    const assertProtectionCurrent = () => {
      if (protectedSignerVerificationIdentity(repository) !== protectionIdentity) {
        throw new Error('account-protection-changed');
      }
    };
    if (authorize) await authorize();
    assertProtectionCurrent();
    return await provision(assertProtectionCurrent);
  } finally {
    protectedProvisions.delete(repository);
    settle();
    for (const observer of [...(provisioningObservers.get(repository) ?? [])]) {
      try {
        observer();
      } catch {
        // Presentation observers cannot change a persistence result or leave
        // another caller behind this operation's duplicate gate.
      }
    }
  }
}

type PersistProtectedSignerOptions = {
  networkId: string;
  label?: string;
  recoveryKind: RecoveryKind;
  backupState?: BackupState;
  duplicatePolicy?: 'reject' | 'upgrade-watch-only';
  reviewAddress?: MnemonicImportAddressReview;
  requireExactAddress?: boolean;
  watchOnlyUpgrade?: Readonly<{ target: WatchOnlyUpgradeTarget; assertTargetCurrent: () => AccountRecord }>;
  assertProtectionCurrent: () => void;
};

async function persistProtectedSigner(
  dependencies: ProvisionAccountDependencies,
  protectedSigner: { signerPublicKey: string; envelopeJson: string },
  options: PersistProtectedSignerOptions,
): Promise<ProvisionedAccount> {
  const networkId = requireNonEmpty(options.networkId, 'networkId');
  const { signerPublicKey, envelopeJson } = protectedSigner;
  const upgrade = options.watchOnlyUpgrade;
  if (upgrade && signerPublicKey !== upgrade.target.address) throw new Error('watch-only-address-mismatch');
  if (upgrade && !envelopeJson.trim()) throw new Error('protected-signer-envelope-missing');
  const identity = await dependencies.sdk.parseAccount(signerPublicKey);

  if (identity.kind !== 'classic') {
    throw new Error('unsupported-account-kind');
  }
  if (options.requireExactAddress && identity.address !== signerPublicKey) {
    throw new Error('mnemonic-address-mismatch');
  }

  // Use the same parsed public identity and protected SDK result for both the
  // preview and final record; the review callback receives only the address.
  let assertReviewCurrent: (() => void) | undefined;
  if (options.reviewAddress) {
    if (identity.address !== signerPublicKey) throw new Error('mnemonic-address-mismatch');
    options.assertProtectionCurrent();
    assertReviewCurrent = await options.reviewAddress(identity.address);
    if (typeof assertReviewCurrent !== 'function') throw new Error('mnemonic-address-review-not-approved');
  }

  const existingAccounts =
    options.duplicatePolicy === 'upgrade-watch-only'
      ? dependencies.repository
          .listAccounts()
          .filter(account => account.networkId === networkId && account.address === identity.address)
      : [];
  // Legacy duplicate identities retain independent metadata and signer references.
  if (existingAccounts.length > 1) throw new Error('account-already-exists');
  if (upgrade && identity.address !== upgrade.target.address) throw new Error('watch-only-address-mismatch');
  const existingAccount = upgrade?.assertTargetCurrent() ?? existingAccounts[0];

  if (existingAccount && !dependencies.repository.isWatchOnly(existingAccount.id)) {
    throw new Error('account-already-exists');
  }
  if (existingAccount?.hidden) {
    throw new Error('account-not-selectable');
  }

  const now = dependencies.now();
  const account: AccountRecord = existingAccount ?? {
    id: requireRecordId(dependencies.createId('account'), 'account'),
    address: identity.address,
    identityKind: 'classic',
    networkId,
    label: options.label?.trim() ?? '',
    sortOrder: nextAccountSortOrder(dependencies.repository.listAccounts()),
    hidden: false,
    createdAt: now,
    updatedAt: now,
  };
  const signer: SignerRecord = {
    id: requireRecordId(dependencies.createId('signer'), 'signer'),
    publicKey: signerPublicKey,
    kind: 'protected-software',
    envelopeJson,
    recoveryKind: options.recoveryKind,
    ...(options.backupState === undefined ? {} : { backupState: options.backupState }),
    createdAt: now,
    updatedAt: now,
  };

  if (options.recoveryKind === 'mnemonic' && options.backupState === 'pending') {
    // Recheck after the asynchronous SDK parse, immediately before the
    // synchronous write, including changes made through another repo handle.
    assertNoPendingMnemonicBackup(dependencies.repository);
  }
  if (options.requireExactAddress &&
      (dependencies.repository.getAccount(account.id) || dependencies.repository.getSigner(signer.id))) {
    throw new Error('mnemonic-draft-record-id-conflict');
  }
  options.assertProtectionCurrent();
  assertReviewCurrent?.();
  upgrade?.assertTargetCurrent();

  if (existingAccount) {
    try {
      dependencies.repository.upgradeWatchOnlyAccountWithSigner({
        accountId: existingAccount.id,
        signer,
        attachedAt: now,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'account-not-watch-only') {
        throw new Error('account-already-exists');
      }
      throw error;
    }
  } else {
    dependencies.repository.createAccountWithSigner({
      account,
      signer,
      attachedAt: now,
    });
  }

  return { account, signer };
}

function assertNoPendingMnemonicBackup(repository: AccountSignerRepository): void {
  if (repository.listSigners().some(signer => signer.kind === 'protected-software'
    && signer.recoveryKind === 'mnemonic' && signer.backupState === 'pending')) {
    throw new Error('pending-mnemonic-backup-exists');
  }
}

function requireNonEmpty(value: string, field: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new Error(`invalid-${field}`);
  }
  return normalized;
}

function requireRecordId(value: string, kind: 'account' | 'signer'): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new Error(`invalid-${kind}-record-id`);
  }
  return normalized;
}
