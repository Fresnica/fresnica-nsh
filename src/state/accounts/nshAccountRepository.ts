import type { FresnicaBridge } from "fresnica/native";
import type {
  AccountSignerRepository,
  AccountSortOrderUpdate,
} from "../../core/ref/capabilities/account/AccountSignerRepository";
import { createNetworkAccountRepository } from "../../core/ref/capabilities/account/createNetworkAccountRepository";
import type { AccountRecord } from "../../core/ref/capabilities/account/types";
import { isWatchOnly as refIsWatchOnly } from "../../core/ref/capabilities/account/walletInvariants";
import type { WatchOnlySignerRemoval } from "../../core/ref/capabilities/account/watchOnlyConversion";
import { walletIdentity } from "../../core/accountManagement";
import { securityCodeError } from "../../core/securityPolicy";
import { executeNativeCommit } from "./accountCommitContract";
import { createNshAccountSignerRepository, nshAccountId } from "../security/nshSecurityPorts";
import type { NetworkId, WalletSummary } from "../../types";

export interface NshMutableAccountRepositoryDeps {
  readonly getBridge: () => FresnicaBridge;
  readonly getNetwork: () => NetworkId;
  readonly getWallets: () => readonly WalletSummary[];
  readonly getWalletOrder: () => readonly string[];
  readonly commitWalletOrder: (nextOrder: string[]) => void;
  readonly getScopeEpoch?: () => number;
  readonly getAuthGeneration?: () => number;
  readonly onWalletCommitted?: (wallet: WalletSummary, kind: "watch" | "create" | "upgrade") => void;
  readonly onDeleteAccount?: (accountId: string, wallet: WalletSummary) => void;
  readonly onRemoveUniqueAccountSigner?: (expected: WatchOnlySignerRemoval, wallet: WalletSummary) => void;
  readonly consumeCommitProofJson?: () => string;
}

function accountIdentityKind(w: Pick<WalletSummary, "address">): AccountRecord["identityKind"] {
  return w.address.startsWith("C") ? "contract" : "classic";
}

function walletSortIndex(w: WalletSummary, order: readonly string[], fallbackIndex: number): number {
  const rank = order.indexOf(walletIdentity(w));
  return rank >= 0 ? rank : order.length + fallbackIndex;
}

/**
 * Real mutable AccountSignerRepository over NSH reactive wallets + persisted walletOrder + Rust bridge.
 *
 * Implements real Rust-backed writes for sorting, renaming, visibility, watch-only creation,
 * staged protected creation/upgrade, signer removal, and account deletion so verbatim ref-mobile
 * orchestration modules (`moveAccount`, `renameAccount`, `setAccountHidden`, `deleteLocalAccount`,
 * `prepareWatchOnlyConversion`, `provisionAccount`, `importExistingWalletAccount`,
 * `deriveExistingWalletAccount`) genuinely drive NSH state and native Rust persistence.
 */
export function createNshMutableAccountRepository(deps: NshMutableAccountRepositoryDeps): AccountSignerRepository {
  const unsupportedDirectWrite = (): never => {
    throw securityCodeError("nsh-native-signer-mutation-required");
  };

  const signerRepo = createNshAccountSignerRepository({
    getWallets: deps.getWallets,
    getNetwork: deps.getNetwork,
    getBridge: deps.getBridge,
    getScopeEpoch: deps.getScopeEpoch,
    getAuthGeneration: deps.getAuthGeneration,
  });

  const findWalletByAccountId = (accountId: string): WalletSummary | undefined =>
    deps
      .getWallets()
      .find((w) => w.network === deps.getNetwork() && nshAccountId(w) === accountId);

  const listAccounts = (): AccountRecord[] => {
    const order = deps.getWalletOrder();
    const now = new Date(0);
    return deps
      .getWallets()
      .filter((w) => w.network === deps.getNetwork())
      .map((w, idx) => ({
        id: nshAccountId(w),
        address: w.address,
        identityKind: accountIdentityKind(w),
        networkId: w.network,
        label: w.label ?? w.name,
        sortOrder: walletSortIndex(w, order, idx),
        hidden: Boolean(w.hidden),
        createdAt: now,
        updatedAt: now,
      }));
  };

  const rawRepo: AccountSignerRepository = {
    createSigner: unsupportedDirectWrite,
    attachSigner: unsupportedDirectWrite,
    detachSigner: unsupportedDirectWrite,
    discardPendingMnemonicDraft: unsupportedDirectWrite,
    setSignerBackupState: unsupportedDirectWrite,

    createAccount: (account) => {
      const net = deps.getNetwork();
      executeNativeCommit<WalletSummary, WalletSummary>({
        opLabel: `watch:${account.address}`,
        callNative: () => deps.getBridge().addWatchWallet(net, account.label.trim() || "Watch-only", account.address),
        parseAndValidate: (raw) => JSON.parse(raw) as WalletSummary,
        extractValue: (saved) => saved,
        postCommitTasks: (saved) => [{ label: "select", run: () => deps.onWalletCommitted?.(saved, "watch") }],
        isSelectionError: (label) => label === "select",
      });
    },

    createAccountWithSigner: ({ account, signer }) => {
      const net = deps.getNetwork();
      const proofJson = deps.consumeCommitProofJson ? deps.consumeCommitProofJson() : "";
      executeNativeCommit<WalletSummary, WalletSummary>({
        opLabel: `create:${account.address}`,
        callNative: () =>
          deps.getBridge().commitStagedWalletProvision(
            net,
            signer.envelopeJson ?? "",
            account.address,
            account.label,
            signer.backupState ?? "",
            "",
            "",
            proofJson,
          ),
        parseAndValidate: (raw) => JSON.parse(raw) as WalletSummary,
        extractValue: (saved) => saved,
        postCommitTasks: (saved) => [{ label: "select", run: () => deps.onWalletCommitted?.(saved, "create") }],
        isSelectionError: (label) => label === "select",
      });
    },

    upgradeWatchOnlyAccountWithSigner: ({ accountId, signer }) => {
      const target = findWalletByAccountId(accountId);
      if (!target) throw securityCodeError("account-not-found");
      if (target.protected) throw securityCodeError("account-not-watch-only");
      const net = deps.getNetwork();
      executeNativeCommit<WalletSummary, WalletSummary>({
        opLabel: `upgrade:${target.name}`,
        callNative: () =>
          deps.getBridge().commitStagedWalletProvision(
            net,
            signer.envelopeJson ?? "",
            target.address,
            "",
            signer.backupState ?? "",
            target.name,
            target.address,
            "",
          ),
        parseAndValidate: (raw) => JSON.parse(raw) as WalletSummary,
        extractValue: (saved) => saved,
        postCommitTasks: (saved) => [{ label: "select", run: () => deps.onWalletCommitted?.(saved, "upgrade") }],
        isSelectionError: (label) => label === "select",
      });
    },

    removeUniqueAccountSigner: (expected) => {
      const target = findWalletByAccountId(expected.account.id);
      if (!target) throw securityCodeError("watch-only-conversion-retired");
      if (!deps.onRemoveUniqueAccountSigner) {
        throw securityCodeError("nsh-native-signer-mutation-required");
      }
      deps.onRemoveUniqueAccountSigner(expected, target);
    },

    deleteAccount: (accountId) => {
      const target = findWalletByAccountId(accountId);
      if (!target) throw securityCodeError("account-not-found");
      if (!deps.onDeleteAccount) {
        throw securityCodeError("nsh-native-signer-mutation-required");
      }
      deps.onDeleteAccount(accountId, target);
    },

    getAccount: (accountId) => listAccounts().find((a) => a.id === accountId),
    listAccounts,
    getSigner: signerRepo.getSigner,
    listSigners: signerRepo.listSigners,
    listSignersForAccount: signerRepo.listSignersForAccount,

    isWatchOnly: (accountId) => {
      const refs = signerRepo.listSignersForAccount(accountId).map((s) => ({
        id: `${accountId}:${s.id}`,
        accountId,
        signerId: s.id,
        createdAt: s.createdAt,
      }));
      return refIsWatchOnly(accountId, refs);
    },

    setAccountLabel: (accountId, label) => {
      const w = findWalletByAccountId(accountId);
      if (!w) throw securityCodeError("account-not-found");
      deps.getBridge().renameWalletForAccount(deps.getNetwork(), w.name, w.address, label);
    },

    setAccountHidden: (accountId, hidden) => {
      const w = findWalletByAccountId(accountId);
      if (!w) throw securityCodeError("account-not-found");
      deps.getBridge().setWalletHiddenForAccount(deps.getNetwork(), w.name, w.address, hidden);
    },

    setAccountSortOrders: (updates: readonly AccountSortOrderUpdate[]) => {
      if (updates.length === 0) return;
      const accounts = listAccounts();
      const override = new Map(updates.map((u) => [u.accountId, u.sortOrder]));
      const sorted = accounts
        .map((a) => ({
          account: a,
          sortOrder: override.get(a.id) ?? a.sortOrder,
        }))
        .sort((l, r) => (l.sortOrder !== r.sortOrder ? l.sortOrder - r.sortOrder : l.account.id.localeCompare(r.account.id)));
      const nextIdentities: string[] = [];
      for (const item of sorted) {
        const w = findWalletByAccountId(item.account.id);
        if (w) nextIdentities.push(walletIdentity(w));
      }
      // Preserve any identities stored for the other network or temporarily absent wallets.
      for (const existingId of deps.getWalletOrder()) {
        if (!nextIdentities.includes(existingId)) nextIdentities.push(existingId);
      }
      deps.commitWalletOrder(nextIdentities);
    },
  };

  return createNetworkAccountRepository(rawRepo, deps.getNetwork());
}
