import { signal } from "nsh";
import type { FresnicaBridge } from "fresnica/native";
import { moveAccount, orderAccounts } from "../../core/ref/capabilities/account/accountOrder";
import { setAccountHidden as refSetAccountHidden } from "../../core/ref/capabilities/account/accountVisibility";
import { deleteLocalAccount as refDeleteLocalAccount } from "../../core/ref/capabilities/account/deleteLocalAccount";
import { isAccountReadOnly as refIsAccountReadOnly } from "../../core/ref/capabilities/account/isAccountReadOnly";
import { canKeepLegacyMnemonicDraft } from "../../core/ref/capabilities/account/pendingMnemonicDraft";
import { renameAccount as refRenameAccount } from "../../core/ref/capabilities/account/renameAccount";
import { findOrphanSignerIds as refFindOrphanSignerIds } from "../../core/ref/capabilities/account/walletInvariants";
import {
  assertWatchOnlyConversionCurrent,
  prepareWatchOnlyConversion,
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
import {
  executeNativeCommit,
  loadPersistentAccountCleanups,
  savePersistentAccountCleanups,
} from "./accountCommitContract";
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
  readonly hasEnrolledBiometricSlot?: (walletName: string) => boolean;
  readonly hasPhysicalBiometricSlot?: (walletName: string) => Promise<boolean>;
  readonly revokeSingleWalletSignerInsideExclusive?: (walletName: string) => Promise<boolean>;
  readonly onClearMemoryPartitions?: (partitions: ReadonlyArray<{ kind: "balance" | "history" | "claimable" | "contractAssets"; networkId: string; accountAddress: string }>) => void;
  readonly persistPendingCleanups?: (entries: readonly string[]) => void;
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
    if (added.length > 0) {
      const next = [...prev, ...added];
      pendingAccountCleanups.set(next);
      try {
        deps.persistPendingCleanups?.(next);
      } catch {
        // fallback directly to durable redb cache
      }
      savePersistentAccountCleanups(deps.getBridge(), next);
    }
  };

  const hydratePendingCleanups = (): string[] => {
    const loaded = loadPersistentAccountCleanups(deps.getBridge());
    const merged = Array.from(new Set([...pendingAccountCleanups(), ...loaded]));
    pendingAccountCleanups.set(merged);
    return merged;
  };

  const repo = (
    overrides?: Pick<
      Parameters<typeof createNshMutableAccountRepository>[0],
      "onDeleteAccount" | "onRemoveUniqueAccountSigner"
    >,
  ) =>
    createNshMutableAccountRepository({
      getBridge: deps.getBridge,
      getNetwork: deps.getNetwork,
      getWallets: deps.getWallets,
      getWalletOrder: deps.getWalletOrder,
      commitWalletOrder: deps.commitWalletOrder,
      getScopeEpoch: deps.getScopeEpoch,
      getAuthGeneration: deps.getAuthGeneration,
      ...overrides,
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
        identityKind: w.address.startsWith("C") ? ("contract" as const) : ("classic" as const),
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

  const isBackupPendingForAccount = (w: Pick<WalletSummary, "protected" | "walletType" | "backupPending">): boolean => {
    if (!w.protected) return false;
    if (w.backupPending === true) return true;
    if (w.walletType === "secret") return false;
    if (w.walletType === "mnemonic") return w.backupPending !== false;
    // Unknown protected walletType MUST fail closed as backup-pending.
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
    if (!w || isBackupPendingForAccount(w)) return false;
    return watchOnlyConversionSigner(repo(), { id: nshAccountId(w), address: w.address }) !== undefined;
  };

  /**
   * Prepares a watch-only conversion bound to the exact account, slot, revision, scopeEpoch,
   * and authGeneration visible BEFORE displaying the confirmation sheet (B14 / B24 parity).
   * Uses the unified `executeNativeCommit` boundary and honest physical biometric slot probes.
   */
  const prepareConvertAccountToWatchOnly = (target: WalletTarget) => {
    const w = resolveManaged(target);
    if (isBackupPendingForAccount(w)) throw securityCodeError("account-delete-requires-verified-backup");
    const net = deps.getNetwork();
    const accountId = nshAccountId(w);
    const expectedSlotId = deps.getBridge().systemAuthSlotId(net, w.name);
    const initialScopeEpoch = deps.getScopeEpoch();
    const initialAuthGen = deps.getAuthGeneration();
    const initialRevision = `${w.network}:${w.name}:${w.address}:${w.hidden ? "H" : "V"}:${expectedSlotId}`;

    let outcome: WatchOnlyConversionOutcome | null = null;
    let activePasscode = "";
    const deferredDappRevokes: string[] = [];

    const checkHasPhysicalSlot = async (): Promise<boolean> => {
      if (deps.hasPhysicalBiometricSlot) {
        return deps.hasPhysicalBiometricSlot(w.name);
      }
      return deps.hasEnrolledBiometricSlot ? deps.hasEnrolledBiometricSlot(w.name) : false;
    };

    const convRepo = repo({
      onRemoveUniqueAccountSigner: (expected, targetWallet) => {
        const res = executeNativeCommit<
          { wallet: WalletSummary; detached: boolean; cleanupPending?: boolean; cleanupErrors?: string[] },
          WalletSummary
        >({
          opLabel: `detach:${targetWallet.name}`,
          stage: () => deps.stageAccountMutationRevocation(targetWallet.name),
          rollback: (staged) => deps.rollbackAccountMutationRevocation(staged),
          callNative: () =>
            deps
              .getBridge()
              .detachWalletSignerChecked(net, targetWallet.name, expected.account.address, expectedSlotId, activePasscode),
          parseAndValidate: (raw) => {
            const parsed = JSON.parse(raw) as {
              wallet: WalletSummary;
              detached: boolean;
              cleanupPending?: boolean;
              cleanupErrors?: string[];
            };
            if (!parsed || !parsed.detached || !parsed.wallet) {
              throw securityCodeError("watch-only-conversion-failed");
            }
            return parsed;
          },
          extractValue: (parsed) => parsed.wallet,
          initialCleanupPending: (parsed) => Boolean(parsed.cleanupPending),
          initialCleanupErrors: (parsed) => (Array.isArray(parsed.cleanupErrors) ? parsed.cleanupErrors : []),
          postCommitTasks: (_parsed, detachedWallet) => [
            {
              label: "deferred-backup",
              run: () => deps.clearDeferredBackupFor(detachedWallet.name),
            },
            {
              label: "ui-refresh",
              run: () => deps.onAccountDetached(detachedWallet),
            },
          ],
          recordCleanupPending,
        });
        outcome = {
          committed: true,
          wallet: res.value,
          cleanupPending: res.cleanupPending,
          cleanupErrors: res.cleanupErrors,
        };
      },
    });

    const assertCurrent = () => {
      const current = exactWallet(deps.getWallets(), target, net);
      if (!current || current.name !== w.name || current.address !== w.address) {
        throw securityCodeError("watch-only-conversion-retired");
      }
      if (deps.getScopeEpoch() !== initialScopeEpoch || deps.getAuthGeneration() !== initialAuthGen) {
        throw securityCodeError("watch-only-conversion-retired");
      }
      const liveSlot = deps.getBridge().systemAuthSlotId(net, current.name);
      const liveRevision = `${current.network}:${current.name}:${current.address}:${current.hidden ? "H" : "V"}:${liveSlot}`;
      if (liveSlot !== expectedSlotId || liveRevision !== initialRevision) {
        throw securityCodeError("watch-only-conversion-retired");
      }
      if (isBackupPendingForAccount(current)) {
        throw securityCodeError("account-delete-requires-verified-backup");
      }
    };

    const hasUnresolvedSubmission = (): boolean => {
      try {
        const pending = JSON.parse(deps.getBridge().listPendingTransactions(net)) as Array<{ address?: string; source?: string }>;
        if (pending.some((p) => p.address === w.address || p.source === w.address)) return true;
      } catch {
        // Rust detachWalletSignerChecked enforces authoritative submission checks.
      }
      return false;
    };

    const run = prepareWatchOnlyConversion(
      {
        repository: convRepo,
        sdk: {
          verifyProtectedSignerPassphrase: async (verifyInput) =>
            deps.getBridge().verifyProtectedSignerPassphrase(
              net,
              verifyInput.envelopeJson,
              verifyInput.expectedSignerPublicKey,
              verifyInput.appPassphrase,
            ),
          hasSystemAuthDomain: async () => checkHasPhysicalSlot(),
          removeSignerSystemAuth: async () => {
            if (deps.revokeSingleWalletSignerInsideExclusive) {
              return deps.revokeSingleWalletSignerInsideExclusive(w.name);
            }
            deps.stageAccountMutationRevocation(w.name);
            return true;
          },
          hasSignerSystemAuth: async () => checkHasPhysicalSlot(),
        },
        wholeTransactionProtection: {
          runExclusive: deps.runProtectionExclusive,
        },
        assertCurrent,
        hasUnresolvedSubmission,
        revokeDappAccess: (revokedAccountId) => {
          deferredDappRevokes.push(revokedAccountId);
        },
      },
      { id: accountId, address: w.address },
    );

    const execute = async (input: {
      passcode: string;
      backupAcknowledged: boolean;
      signal: AbortSignal;
    }): Promise<WatchOnlyConversionOutcome> => {
      activePasscode = input.passcode;
      try {
        await run({
          passphrase: input.passcode,
          backupAcknowledged: input.backupAcknowledged,
          signal: input.signal,
        });
      } finally {
        activePasscode = "";
      }

      if (!outcome) {
        throw securityCodeError("watch-only-conversion-failed");
      }
      let finalOutcome: WatchOnlyConversionOutcome = outcome;

      // Best-effort post-commit reconciliation AFTER protectionMutex has been released.
      const postErrors: string[] = [];
      if (deferredDappRevokes.length > 0) {
        for (const revokeNet of ["mainnet", "testnet"] as const) {
          try {
            const grants = JSON.parse(deps.getBridge().listDappGrants(revokeNet, w.name)) as Array<{ origin?: string }>;
            for (const g of grants) {
              if (g.origin) deps.getBridge().revokeDappOrigin(revokeNet, w.name, g.origin);
            }
          } catch (err) {
            postErrors.push(`dapp-revoke-${revokeNet}:${String(err)}`);
          }
        }
      }
      try {
        await deps.reconcilePendingBiometricRevocations();
      } catch (err) {
        postErrors.push(`revoke-reconcile:${String(err)}`);
      }
      if (postErrors.length > 0) {
        recordCleanupPending(`detach:${w.name}`, postErrors);
        finalOutcome = {
          ...finalOutcome,
          cleanupPending: true,
          cleanupErrors: [...finalOutcome.cleanupErrors, ...postErrors],
        };
      }
      return finalOutcome;
    };

    return {
      accountId,
      walletName: w.name,
      address: w.address,
      expectedSlotId,
      initialScopeEpoch,
      initialAuthGen,
      initialRevision,
      execute,
    };
  };

  const convertAccountToWatchOnly = async (input: {
    target: WalletTarget;
    passcode: string;
    backupAcknowledged: boolean;
    signal: AbortSignal;
  }): Promise<WatchOnlyConversionOutcome> => {
    const prepared = prepareConvertAccountToWatchOnly(input.target);
    return prepared.execute({
      passcode: input.passcode,
      backupAcknowledged: input.backupAcknowledged,
      signal: input.signal,
    });
  };

  const detachWalletSignerSync = (passcode: string, target?: WalletTarget): WalletSummary => {
    const w = resolveManaged(target);
    if (isBackupPendingForAccount(w)) throw securityCodeError("account-delete-requires-verified-backup");
    const accountId = nshAccountId(w);
    const signer = watchOnlyConversionSigner(repo(), { id: accountId, address: w.address });
    if (!signer) throw securityCodeError("watch-only-conversion-unavailable");
    const net = deps.getNetwork();
    const expectedSlotId = deps.getBridge().systemAuthSlotId(net, w.name);
    const res = executeNativeCommit<
      { wallet: WalletSummary; detached: boolean; cleanupPending?: boolean; cleanupErrors?: string[] },
      WalletSummary
    >({
      opLabel: `detach:${w.name}`,
      stage: () => deps.stageAccountMutationRevocation(w.name),
      rollback: (staged) => deps.rollbackAccountMutationRevocation(staged),
      callNative: () =>
        deps
          .getBridge()
          .detachWalletSignerChecked(net, w.name, w.address, expectedSlotId, passcode),
      parseAndValidate: (raw) => {
        const parsed = JSON.parse(raw) as {
          wallet: WalletSummary;
          detached: boolean;
          cleanupPending?: boolean;
          cleanupErrors?: string[];
        };
        if (!parsed || !parsed.detached || !parsed.wallet) {
          throw securityCodeError("watch-only-conversion-failed");
        }
        return parsed;
      },
      extractValue: (parsed) => parsed.wallet,
      initialCleanupPending: (parsed) => Boolean(parsed.cleanupPending),
      initialCleanupErrors: (parsed) => (Array.isArray(parsed.cleanupErrors) ? parsed.cleanupErrors : []),
      postCommitTasks: (_parsed, detachedWallet) => [
        { label: "deferred-backup", run: () => deps.clearDeferredBackupFor(detachedWallet.name) },
        { label: "ui-refresh", run: () => deps.onAccountDetached(detachedWallet) },
      ],
      recordCleanupPending,
    });
    void deps.reconcilePendingBiometricRevocations().catch((err) => {
      recordCleanupPending(`detach:${w.name}`, [`revoke-reconcile:${String(err)}`]);
    });
    return res.value;
  };

  /**
   * Executes local account deletion through verbatim `ref-mobile` `deleteLocalAccount`.
   * Cache and dApp cleanup calls are deferred until native Rust `removeWalletChecked` commits;
   * if native removal fails, staged biometric revocation is rolled back and NO caches are touched.
   */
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
    // Fail-closed guard for unknown protected walletType (where toSignerRecord returns null).
    if (isBackupPendingForAccount(w)) throw securityCodeError("account-delete-requires-verified-backup");

    const deferredPartitions: Array<{ kind: "balance" | "history" | "claimable" | "contractAssets"; networkId: string; accountAddress: string }> = [];
    const deferredCleanups: Array<{ label: string; run: () => void }> = [];
    let commitParsed: { deleted: boolean; cleanupPending?: boolean; cleanupErrors?: string[] } | null = null;
    let cleanupPending = false;
    const cleanupErrors: string[] = [];

    const deleteRepo = repo({
      onDeleteAccount: (_accountId, targetWallet) => {
        const expectedSlotId = targetWallet.protected
          ? deps.getBridge().systemAuthSlotId(net, targetWallet.name)
          : "";
        const res = executeNativeCommit<
          { deleted: boolean; cleanupPending?: boolean; cleanupErrors?: string[] },
          { deleted: boolean; cleanupPending?: boolean; cleanupErrors?: string[] }
        >({
          opLabel: `delete:${targetWallet.name}`,
          stage: targetWallet.protected
            ? () => deps.stageAccountMutationRevocation(targetWallet.name)
            : undefined,
          rollback: (staged) => deps.rollbackAccountMutationRevocation(staged),
          callNative: () =>
            deps.getBridge().removeWalletChecked(net, targetWallet.name, targetWallet.address, expectedSlotId),
          parseAndValidate: (raw) => {
            const parsed = JSON.parse(raw) as { deleted: boolean; cleanupPending?: boolean; cleanupErrors?: string[] };
            if (!parsed || !parsed.deleted) throw securityCodeError("account-delete-failed");
            return parsed;
          },
          extractValue: (parsed) => parsed,
          initialCleanupPending: (parsed) => Boolean(parsed.cleanupPending),
          initialCleanupErrors: (parsed) => (Array.isArray(parsed.cleanupErrors) ? parsed.cleanupErrors : []),
          recordCleanupPending,
        });
        commitParsed = res.value;
        if (res.cleanupPending) {
          cleanupPending = true;
          cleanupErrors.push(...res.cleanupErrors);
        }
      },
    });

    const listUnresolved = () => {
      const out: Array<{ id: string; accountId: string; networkId?: string }> = [];
      try {
        const pending = JSON.parse(deps.getBridge().listPendingTransactions(net)) as Array<{ address?: string; source?: string }>;
        for (const p of pending) {
          if (p.address === w.address || p.source === w.address) {
            out.push({ id: `${net}:${w.name}:${out.length}`, accountId: nshAccountId(w), networkId: net });
          }
        }
      } catch {
        // Rust removeWalletChecked also enforces authoritative unresolved submission checks.
      }
      return out;
    };

    refDeleteLocalAccount(
      {
        repository: deleteRepo,
        pendingSubmissions: { listUnresolved },
        balanceCache: {
          clearPartition: (p) => {
            deferredPartitions.push({ kind: "balance", networkId: p.networkId, accountAddress: p.accountAddress });
          },
        },
        historyCache: {
          clearPartition: (p) => {
            deferredPartitions.push({ kind: "history", networkId: p.networkId, accountAddress: p.accountAddress });
          },
        },
        claimableCache: {
          clearPartition: (networkId, accountAddress) => {
            deferredPartitions.push({ kind: "claimable", networkId, accountAddress });
          },
        },
        contractAssets: {
          clearPartition: (networkId, accountAddress) => {
            deferredPartitions.push({ kind: "contractAssets", networkId, accountAddress });
            deferredCleanups.push({
              label: `contract-assets:${networkId}`,
              run: () => {
                deps.getBridge().clearContractAssetsPartition(networkId, accountAddress);
              },
            });
          },
        },
        dappPermissions: {
          revokeAccount: () => {
            deferredCleanups.push({
              label: "dapp-permissions",
              run: () => {
                for (const revokeNet of ["mainnet", "testnet"] as const) {
                  const grants = JSON.parse(deps.getBridge().listDappGrants(revokeNet, w.name)) as Array<{ origin?: string }>;
                  for (const g of grants) {
                    if (g.origin) deps.getBridge().revokeDappOrigin(revokeNet, w.name, g.origin);
                  }
                }
              },
            });
          },
        },
        cacheNetworkIds: ["mainnet", "testnet"],
        onDeleted: () => {
          // Native delete COMMITTED -> NEVER roll back staged revocation, NEVER report "not deleted"!
          if (commitParsed && Array.isArray(commitParsed.cleanupErrors)) {
            cleanupErrors.push(...commitParsed.cleanupErrors);
          }
          cleanupPending = Boolean(commitParsed?.cleanupPending) || cleanupErrors.length > 0;
          if (deferredPartitions.length > 0) {
            try {
              deps.onClearMemoryPartitions?.(deferredPartitions);
            } catch (err) {
              cleanupPending = true;
              cleanupErrors.push(`memory-partitions:${String(err)}`);
            }
          }
          for (const task of deferredCleanups) {
            try {
              task.run();
            } catch (err) {
              cleanupPending = true;
              cleanupErrors.push(`${task.label}:${String(err)}`);
            }
          }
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
        },
      },
      nshAccountId(w),
    );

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
    hydratePendingCleanups,
    orderWalletsUsingRef,
    moveWallet,
    renameWallet,
    setWalletHidden,
    isWalletReadOnly,
    findOrphanSigners,
    isBackupPendingForAccount,
    listHdSourceCandidates,
    canConvertToWatchOnly,
    prepareConvertAccountToWatchOnly,
    convertAccountToWatchOnly,
    detachWalletSignerSync,
    deleteAccountChecked,
    deriveHdAccount,
  };
}
