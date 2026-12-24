import type { NetworkId, WalletSummary } from "../types";

export type WalletTarget = Pick<WalletSummary, "name" | "address" | "network">;
export type WalletDefaults = Partial<Record<NetworkId, string>>;

// Native storage name is immutable; labels are editable presentation metadata.
export function walletIdentity(wallet: Pick<WalletSummary, "name" | "address">): string {
  return JSON.stringify([wallet.name, wallet.address]);
}
export function exactWallet(list: readonly WalletSummary[], target: WalletTarget, network: NetworkId) {
  return target.network === network
    ? list.find(w => w.network === network && walletIdentity(w) === walletIdentity(target))
    : undefined;
}
export function orderedWallets(list: readonly WalletSummary[], order: readonly string[]): WalletSummary[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...list].sort((a, b) => (rank.get(walletIdentity(a)) ?? Infinity) - (rank.get(walletIdentity(b)) ?? Infinity));
}
export function appendWalletOrder(order: readonly string[], list: readonly WalletSummary[]): string[] {
  return [...new Set([...order, ...list.map(walletIdentity)])];
}
export function moveWalletOrder(order: readonly string[], list: readonly WalletSummary[], id: string, direction: -1 | 1): string[] {
  const next = appendWalletOrder(order, list);
  const rows = orderedWallets(list, next).map(walletIdentity);
  const index = rows.indexOf(id);
  if (index < 0 || !rows[index + direction]) return next;
  const from = next.indexOf(id), to = next.indexOf(rows[index + direction]);
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}
export function chosenWallet(list: readonly WalletSummary[], network: NetworkId, id?: string): WalletSummary | null {
  const visible = list.filter(w => w.network === network && !w.hidden);
  return visible.find(w => walletIdentity(w) === id) ?? visible[0] ?? null;
}
export function removeWalletDefault(defaults: WalletDefaults, id: string): WalletDefaults {
  return Object.fromEntries(Object.entries(defaults).filter(([, value]) => value !== id));
}
