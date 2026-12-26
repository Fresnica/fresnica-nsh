import { signal } from "nsh";
import type { FresnicaBridge } from "fresnica/native";
import { moveAccount, orderAccounts } from "../../core/ref/capabilities/account/accountOrder";
import { setAccountHidden as refSetAccountHidden } from "../../core/ref/capabilities/account/accountVisibility";
import { isAccountReadOnly as refIsAccountReadOnly } from "../../core/ref/capabilities/account/isAccountReadOnly";
import {
  canKeepLegacyMnemonicDraft,
} from "../../core/ref/capabilities/account/pendingMnemonicDraft";
import { renameAccount as refRenameAccount } from "../../core/ref/capabilities/account/renameAccount";
import { findOrphanSignerIds as refFindOrphanSignerIds } from "../../core/ref/capabilities/account/walletInvariants";
import {
  assertWatchOnlyConversionCurrent,
  watchOnlyConversionSigner,
  type WatchOnlySignerRemoval,
} from "../../core/ref/capabilities/account/watchOnlyConversion";
import {
  listExistingWalletHdSourceCandidates,
  stellarHdPath,
  type ExistingWalletHdSourceCandidate,
} from "../../core/ref/features/accounts/deriveExistingWalletAccount";
import { parseAccountImportIndex } from "../../core/ref/capabilities/account/accountImportFormat";
import { securityCodeError } from "../../core/securityPolicy";
import { exactWallet, type WalletTarget } from "../../core/accountManagement";
import type { StagedRevocation } from "../../core/credentialLifecycle";
import { nshAccountId } from "../security/nshSecurityPorts";
import { createNshMutableAccountRepository } from "./nshAccountRepository";
import type { NetworkId, WalletSummary } from "../../types";

export { stellarHdPath, type ExistingWalletHdSourceCandidate };

export interface WatchOnlyConversionOutcome {
  readonly committed: true;
  readonly wallet: WalletSummary;
  readonly cleanupPending: boolean;
  readonly cleanupErrors: readonly string[];
}

export interface DeleteAccountOutcome {
  readonly deleted: true;
  readonly cleanupPending: boolean;
  readonly cleanupErrors: readonly string[];
}

export interface AccountOperationsDeps {
  readonly getBridge: () => FresnicaBridge;
  readonly getNetwork: () => NetworkId;
  readonly getWallets: () => readonly WalletSummary[];
  readonly getWalletOrder: () => readonly string[];
  readonly commitWalletOrder: (nextOrder: string[]) => void;
  readonly getScopeEpoch: () => number;
  readonly getAuthGeneration: () => number;
  readonly isProtectionExclusiveBlocked: () => boolean;
  readonly runProtectionExclusive: <T>(work: () => Promise<T>) => Promise<T>;
  readonly stageAccountMutationRevocation: (walletName: string) => StagedRevocation;
  readonly rollbackAccountMutationRevocation: (staged: StagedRevocation) => void;
  readonly reconcilePendingBiometricRevocations: () => Promise<string[]>;
  readonly clearDeferredBackupFor: (walletName: string) => void;
  readonly onAccountRenamed: (wallet: WalletSummary, prevLabel: string) => void;
  readonly onAccountVisibilityChanged: (wallet: WalletSummary, hidden: boolean) => void;
  readonly onAccountDetached: (wallet: WalletSummary) => void;
  readonly onAccountDeletedCommitted: (wallet: WalletSummary) => void;
  readonly onReloadState: () => void;
  readonly onHdDerived: (wallet: WalletSummary, index: number) => void;
}

export function createAccountOperationsController(deps: AccountOperationsDeps) {
  const pendingAccountCleanups = signal<string[]>([]);

  const recordCleanupPending = (entry: string, errors: readonly string[]): void => {
    if (errors.length === 0) return;
    const prev = pendingAccountCleanups();
    const added = errors.map((e) => `${entry}:${e}`).filter((e) => !prev.includes(e));
    if (added.length > 0) pendingAccountCleanups.set([...prev, ...added]);
  };

  const repo = () =>
    createNshMutableAccountRepository({
      getBridge: deps.getBridge,
      getNetwork: deps.getNetwork,
      getWallets: deps.getWallets,
      getWalletOrder: deps.getWalletOrder,
      commitWalletOrder: deps.commitWalletOrder,
      getScopeEpoch: deps.getScopeEpoch,
      getAuthGeneration: deps.getAuthGeneration,
    });

  const resolveManaged = (target?: WalletTarget | null): WalletSummary => {
    if (!target) {
      throw securityCodeError("account-not-found");
    }
    const found = exactWallet(deps.getWallets(), target, deps.getNetwork());
    if (!found) throw securityCodeError("account-not-found");
    return found;
  };

  const orderWalletsUsingRef = (list: readonly WalletSummary[]): WalletSummary[] => {
    const net = deps.getNetwork();
    const order = deps.getWalletOrder();
    const byId = new Map<string, WalletSummary>();
    const accounts = list.map((w, idx) => {
      const id = nshAccountId(w);
      byId.set(id, w);
      const key = JSON.stringify([w.name, w.address]);
      const pos = order.indexOf(key);
      return {
        id,
        address: w.address,
        identityKind: (w.address.startsWith("C") ? "contract" : "classic") as "contract" | "classic",
        networkId: net,
        label: w.label ?? w.name,
        sortOrder: pos >= 0 ? pos : order.length + idx,
        hidden: Boolean(w.hidden),
        createdAt: new Date(0),
        updatedAt: new Date(0),
      };
    });
    return orderAccounts(accounts)
      .map((a) => byId.get(a.id))
      .filter((w): w is WalletSummary => w !== undefined);
  };

  const moveWallet = (name: string, address: string, direction: -1 | 1): void => {
    const w = resolveManaged({ name, address, network: deps.getNetwork() });
    const accountId = nshAccountId(w);
    // Drives real repository.setAccountSortOrders via verbatim ref-mobile moveAccount().
    moveAccount(
      { repository: repo(), now: () => new Date() },
      accountId,
      direction === -1 ? "up" : "down",
    );
    deps.onReloadState();
  };

  const renameWallet = (name: string, label: string, target?: WalletTarget): WalletSummary => {
    const w = resolveManaged(target);
    if (w.name !== name) throw securityCodeError("account-not-found");
    const prevLabel = w.label ?? w.name;
    const updatedAccount = refRenameAccount(
      { repository: repo(), now: () => new Date() },
      nshAccountId(w),
      label,
    );
    deps.onReloadState();
    const updated =
      deps.getWallets().find((item) => item.name === w.name && item.address === w.address) ?? {
        ...w,
        label: updatedAccount.label,
      };
    deps.onAccountRenamed(updated, prevLabel);
    return updated;
  };

  const setWalletHidden = (name: string, hidden: boolean, target?: WalletTarget): WalletSummary => {
    const w = resolveManaged(target);
    if (w.name !== name) throw securityCodeError("account-not-found");
    if (Boolean(w.hidden) === hidden) return w;
    if (hidden && isBackupPendingForAccount(w)) {
      throw securityCodeError("account-hide-requires-verified-backup");
    }
    // Enforces last-visible-account-cannot-be-hidden + canKeepLegacyMnemonicDraft via verbatim ref-mobile.
    refSetAccountHidden(
      { repository: repo(), now: () => new Date() },
      nshAccountId(w),
      hidden,
    );
    deps.onAccountVisibilityChanged({ ...w, hidden }, hidden);
    const updated =
      deps.getWallets().find((item) => item.name === w.name && item.address === w.address) ?? {
        ...w,
        hidden,
      };
    return updated;
  };

  const isWalletReadOnly = (w: Pick<WalletSummary, "address" | "protected">): boolean =>
    refIsAccountReadOnly(w.address.startsWith("C") ? "contract" : "classic", Boolean(w.protected));

  const findOrphanSigners = (): string[] => {
    const r = repo();
    const signers = r.listSigners();
    const refs = r.listAccounts().flatMap((a) =>
      r.listSignersForAccount(a.id).map((s) => ({
        id: `${a.id}:${s.id}`,
        accountId: a.id,
        signerId: s.id,
        createdAt: s.createdAt,
      })),
    );
    return refFindOrphanSignerIds(signers, refs);
  };

  const isBackupPendingForAccount = (w: WalletSummary | null | undefined): boolean => {
    if (!w) return false;
    if (w.backupPending === true) return true;
    if (!w.protected) return false;
    if (w.walletType === "secret") return false;
    if (w.walletType === "mnemonic") return w.backupPending !== false;
    return true;
  };

  const listHdSourceCandidates = (): ExistingWalletHdSourceCandidate[] =>
    listExistingWalletHdSourceCandidates({
      networkId: deps.getNetwork(),
      repository: repo(),
    });

  const canConvertToWatchOnly = (target?: WalletTarget | null): boolean => {
    if (!target) return false;
    const w = exactWallet(deps.getWallets(), target, deps.getNetwork());
    if (!w || !w.protected || w.hidden || isBackupPendingForAccount(w)) return false;
    return watchOnlyConversionSigner(repo(), { id: nshAccountId(w), address: w.address }) !== undefined;
  };

  const executeDetachChecked = (
    w: WalletSummary,
    expected: WatchOnlySignerRemoval,
    expectedSlotId: string,
    passcode: string,
    deferReconcile = false,
  ): WatchOnlyConversionOutcome => {
    const net = deps.getNetwork();
    const stagedRevocation = deps.stageAccountMutationRevocation(w.name);
    let parsed: {
      wallet: WalletSummary;
      detached: boolean;
      cleanupPending?: boolean;
      cleanupErrors?: string[];
    };
    try {
      const raw = deps
        .getBridge()
        .detachWalletSignerChecked(net, w.name, expected.account.address, expectedSlotId, passcode);
      parsed = JSON.parse(raw);
      if (!parsed.detached) throw securityCodeError("watch-only-conversion-failed");
    } catch (err) {
      // Native commit did NOT occur -> safe to roll back ONLY unused staged revocation.
      deps.rollbackAccountMutationRevocation(stagedRevocation);
      throw err;
    }
    // Native detach COMMITTED -> NEVER roll back staged revocation!
    const cleanupErrors: string[] = Array.isArray(parsed.cleanupErrors) ? [...parsed.cleanupErrors] : [];
    let cleanupPending = Boolean(parsed.cleanupPending) || cleanupErrors.length > 0;
    try {
      deps.clearDeferredBackupFor(parsed.wallet.name);
    } catch (err) {
      cleanupPending = true;
      cleanupErrors.push(`deferred-backup:${String(err)}`);
    }
    if (!deferReconcile) {
      void deps.reconcilePendingBiometricRevocations().catch((err) => {
        recordCleanupPending(`detach:${w.name}`, [`revoke-reconcile:${String(err)}`]);
      });
    }
    try {
      deps.onAccountDetached(parsed.wallet);
    } catch (err) {
      cleanupPending = true;
      cleanupErrors.push(`ui-refresh:${String(err)}`);
    }
    if (cleanupPending) {
      recordCleanupPending(`detach:${w.name}`, cleanupErrors);
    }
    return { committed: true, wallet: parsed.wallet, cleanupPending, cleanupErrors };
  };

  const convertAccountToWatchOnly = async (input: {
    target: WalletTarget;
    passcode: string;
    backupAcknowledged: boolean;
    signal: AbortSignal;
  }): Promise<WatchOnlyConversionOutcome> => {
    if (!input.backupAcknowledged || !input.passcode) {
      throw securityCodeError("watch-only-conversion-backup-required");
    }
    const w = resolveManaged(input.target);
    if (isBackupPendingForAccount(w)) throw securityCodeError("account-delete-requires-verified-backup");
    const r = repo();
    const accountId = nshAccountId(w);
    const signer = watchOnlyConversionSigner(r, { id: accountId, address: w.address });
    if (!signer) throw securityCodeError("watch-only-conversion-unavailable");
    const expectedSlotId = deps.getBridge().systemAuthSlotId(deps.getNetwork(), w.name);
    const expected: WatchOnlySignerRemoval = {
      account: { id: accountId, address: w.address },
      signerId: signer.id,
      envelopeJson: signer.envelopeJson,
      envelopeRevision: signer.envelopeRevision,
    };

    const outcome = await deps.runProtectionExclusive(async () => {
      if (input.signal.aborted) throw securityCodeError("watch-only-conversion-retired");
      assertWatchOnlyConversionCurrent(repo(), expected);
      return executeDetachChecked(w, expected, expectedSlotId, input.passcode, true);
    });
    try {
      await deps.reconcilePendingBiometricRevocations();
    } catch (err) {
      const msg = `revoke-reconcile:${String(err)}`;
      recordCleanupPending(`detach:${w.name}`, [msg]);
      return {
        ...outcome,
        cleanupPending: true,
        cleanupErrors: [...outcome.cleanupErrors, msg],
      };
    }
    return outcome;
  };

  const detachWalletSignerSync = (passcode: string, target?: WalletTarget): WalletSummary => {
    // Always allow synchronous detach to stage revocation immediately (Batch 1 R6 invariant:
    // a concurrent tentative enrollment must observe the bumped authGeneration and abort).
    const w = resolveManaged(target);
    if (isBackupPendingForAccount(w)) throw securityCodeError("account-delete-requires-verified-backup");
    const accountId = nshAccountId(w);
    const signer = watchOnlyConversionSigner(repo(), { id: accountId, address: w.address });
    if (!signer) throw securityCodeError("watch-only-conversion-unavailable");
    const expectedSlotId = deps.getBridge().systemAuthSlotId(deps.getNetwork(), w.name);
    const expected: WatchOnlySignerRemoval = {
      account: { id: accountId, address: w.address },
      signerId: signer.id,
      envelopeJson: signer.envelopeJson,
      envelopeRevision: signer.envelopeRevision,
    };
    return executeDetachChecked(w, expected, expectedSlotId, passcode).wallet;
  };

  const deleteAccountChecked = (
    expected: Pick<WalletSummary, "name" | "address"> & { network?: NetworkId },
  ): DeleteAccountOutcome => {
    const net = deps.getNetwork();
    if (expected.network && expected.network !== net) {
      throw securityCodeError("account-removal-target-changed");
    }
    const w = deps
      .getWallets()
      .find((item) => item.name === expected.name && item.address === expected.address && item.network === net);
    if (!w) throw securityCodeError("account-not-found");
    // Always allow account deletion to stage durable revocation immediately even while an async
    // biometric revoke/enroll holds protectionMutex (Batch 1 P1-B invariant).
    if (isBackupPendingForAccount(w)) throw securityCodeError("account-delete-requires-verified-backup");
    if (!canKeepLegacyMnemonicDraft(repo(), nshAccountId(w))) {
      throw securityCodeError("account-removal-blocked-by-pending-backup");
    }

    const expectedSlotId = w.protected ? deps.getBridge().systemAuthSlotId(net, w.name) : "";
    const stagedRevocation = w.protected ? deps.stageAccountMutationRevocation(w.name) : null;
    let parsed: { deleted: boolean; cleanupPending?: boolean; cleanupErrors?: string[] };
    try {
      const raw = deps.getBridge().removeWalletChecked(net, w.name, w.address, expectedSlotId);
      parsed = JSON.parse(raw);
      if (!parsed.deleted) throw securityCodeError("account-delete-failed");
    } catch (err) {
      // Native delete did NOT occur -> safe to roll back ONLY unused staged revocation.
      if (stagedRevocation) deps.rollbackAccountMutationRevocation(stagedRevocation);
      throw err;
    }

    // Native delete COMMITTED -> NEVER roll back staged revocation, NEVER report "not deleted"!
    const cleanupErrors: string[] = Array.isArray(parsed.cleanupErrors) ? [...parsed.cleanupErrors] : [];
    let cleanupPending = Boolean(parsed.cleanupPending) || cleanupErrors.length > 0;
    try {
      deps.clearDeferredBackupFor(w.name);
    } catch (err) {
      cleanupPending = true;
      cleanupErrors.push(`deferred-backup:${String(err)}`);
    }
    void deps.reconcilePendingBiometricRevocations().catch((err) => {
      recordCleanupPending(`delete:${w.name}`, [`revoke-reconcile:${String(err)}`]);
    });
    try {
      deps.onAccountDeletedCommitted(w);
    } catch (err) {
      cleanupPending = true;
      cleanupErrors.push(`ui-cleanup:${String(err)}`);
    }
    if (cleanupPending) {
      recordCleanupPending(`delete:${w.name}`, cleanupErrors);
    }
    return { deleted: true, cleanupPending, cleanupErrors };
  };

  const deriveHdAccount = (input: {
    source: WalletTarget;
    newName: string;
    accountIndex: number;
    passcode: string;
  }): WalletSummary => {
    if (
      !Number.isSafeInteger(input.accountIndex) ||
      input.accountIndex < 0 ||
      input.accountIndex > 0x7fff_ffff ||
      parseAccountImportIndex(String(input.accountIndex)) === undefined
    ) {
      throw securityCodeError("invalid-derivation-index");
    }
    const parsed = input.accountIndex;
    const src = exactWallet(deps.getWallets(), input.source, deps.getNetwork());
    if (
      !src ||
      !src.protected ||
      src.hidden ||
      src.walletType !== "mnemonic" ||
      isBackupPendingForAccount(src)
    ) {
      throw securityCodeError("hd-source-not-eligible");
    }
    const srcId = nshAccountId(src);
    if (!listHdSourceCandidates().some((c) => c.signerId === srcId)) {
      throw securityCodeError("hd-source-not-eligible");
    }
    const net = deps.getNetwork();
    const expectedSlotId = deps.getBridge().systemAuthSlotId(net, src.name);
    const label = input.newName.trim() || `${src.name}-HD${parsed}`;
    const derived = JSON.parse(
      deps
        .getBridge()
        .deriveHdWalletChecked(net, src.name, src.address, expectedSlotId, label, parsed, input.passcode),
    ) as WalletSummary;
    deps.onHdDerived(derived, parsed);
    return derived;
  };

  return {
    pendingAccountCleanups,
    orderWalletsUsingRef,
    moveWallet,
    renameWallet,
    setWalletHidden,
    isWalletReadOnly,
    findOrphanSigners,
    isBackupPendingForAccount,
    listHdSourceCandidates,
    canConvertToWatchOnly,
    convertAccountToWatchOnly,
    detachWalletSignerSync,
    deleteAccountChecked,
    deriveHdAccount,
  };
}
