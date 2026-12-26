// Production wrapper over minimally-adapted upstream ref-mobile AccountPickerSheet.tsx.
import { AccountPickerSheet as RefAccountPickerSheet } from "../../core/ref/features/accounts/AccountPickerSheet";
import type { AccountRecord } from "../../core/ref/capabilities/account/types";
import { findReviewValueCollisions } from "../../core/ref/reviewValueCollisions";
import { nshAccountId } from "../../state/security/nshSecurityPorts";
import type { WalletSummary } from "../../types";

export type AccountPickerSheetProps = Readonly<{
  open: boolean;
  wallets: readonly WalletSummary[];
  selectedWalletName?: string;
  hideAddresses: boolean;
  isBackupPending: (w: WalletSummary) => boolean;
  displayName: (w: WalletSummary) => string;
  onToggleAddresses: () => void;
  onAddAccount: () => void;
  onSelectWallet: (w: WalletSummary) => void | Promise<void>;
  onClose: () => void;
}>;

/** Strict upstream B18 disambiguation: expand ONLY on abbreviated address collision. */
export function computeAccountDisplayDisambiguation(
  wallets: readonly Pick<WalletSummary, "address">[],
): ReadonlySet<string> {
  return findReviewValueCollisions(wallets.map((w) => w.address));
}

function toAccountRecord(w: WalletSummary, idx: number, label: string): AccountRecord {
  const epoch = new Date(0);
  return {
    id: nshAccountId(w),
    address: w.address,
    identityKind: w.address.startsWith("C") ? "contract" : "classic",
    networkId: w.network === "testnet" ? "stellar-testnet" : "stellar-mainnet",
    label,
    sortOrder: idx,
    hidden: Boolean(w.hidden),
    createdAt: epoch,
    updatedAt: epoch,
  };
}

export function AccountPickerSheet(props: AccountPickerSheetProps) {
  const byId = () => {
    const map = new Map<string, WalletSummary>();
    for (const w of props.wallets) map.set(nshAccountId(w), w);
    return map;
  };
  const records = () =>
    props.wallets.map((w, idx) => toAccountRecord(w, idx, props.displayName(w)));
  const selectedId = () => {
    const sel = props.wallets.find((w) => w.name === props.selectedWalletName);
    return sel ? nshAccountId(sel) : "";
  };
  const deferredIds = () =>
    props.wallets.filter((w) => props.isBackupPending(w)).map((w) => nshAccountId(w));

  return (
    <RefAccountPickerSheet
      accounts={records()}
      deferredBackupAccountIds={deferredIds()}
      selectedAccountId={selectedId()}
      visible={props.open}
      active={props.open}
      hideAddresses={props.hideAddresses}
      onToggleAddresses={props.onToggleAddresses}
      isWatchOnlyAccount={(accountId) => {
        const w = byId().get(accountId);
        return !w || !w.protected;
      }}
      onAddAccount={props.onAddAccount}
      onRequestClose={props.onClose}
      onSelectAccount={async (accountId) => {
        const w = byId().get(accountId);
        if (!w) throw new Error("account-not-found");
        await props.onSelectWallet(w);
      }}
    />
  );
}
