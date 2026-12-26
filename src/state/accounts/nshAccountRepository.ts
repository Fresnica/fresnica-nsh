import type { FresnicaBridge } from "fresnica/native";
import type { AccountSignerRepository, AccountSortOrderUpdate } from "../../core/ref/capabilities/account/AccountSignerRepository";
import type { AccountRecord } from "../../core/ref/capabilities/account/types";
import { createNetworkAccountRepository } from "../../core/ref/capabilities/account/createNetworkAccountRepository";
import { isWatchOnly as refIsWatchOnly } from "../../core/ref/capabilities/account/walletInvariants";
import { securityCodeError } from "../../core/securityPolicy";
import { walletIdentity } from "../../core/accountManagement";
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
 * Implements REAL write operations for sorting (`setAccountSortOrders`), renaming (`setAccountLabel`),
 * and visibility (`setAccountHidden`) so verbatim ref-mobile modules (`moveAccount`, `renameAccount`,
 * `setAccountHidden`) genuinely drive NSH state. Signer cryptographic persistence remains native in Rust.
 */
export function createNshMutableAccountRepository(deps: NshMutableAccountRepositoryDeps): AccountSignerRepository {
  const unsupportedCryptoWrite = (): never => {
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
    createAccount: unsupportedCryptoWrite,
    createSigner: unsupportedCryptoWrite,
    createAccountWithSigner: unsupportedCryptoWrite,
    upgradeWatchOnlyAccountWithSigner: unsupportedCryptoWrite,
    attachSigner: unsupportedCryptoWrite,
    detachSigner: unsupportedCryptoWrite,
    removeUniqueAccountSigner: unsupportedCryptoWrite,
    deleteAccount: unsupportedCryptoWrite,
    discardPendingMnemonicDraft: unsupportedCryptoWrite,
    setSignerBackupState: unsupportedCryptoWrite,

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
