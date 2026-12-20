// Direct pure-TS port of ref-mobile/src/features/home/homeAssetFilters.ts
import type { BalanceAsset } from "../types";

export type HomeAssetFilters = Readonly<{
  starredOnly: boolean;
  hideZero: boolean;
}>;

export const defaultHomeAssetFilters: HomeAssetFilters = Object.freeze({
  starredOnly: false,
  hideZero: false,
});

export function isZeroAssetBalance(balance: string): boolean {
  return /^0(?:[.]0{1,7})?$/.test(balance.trim());
}

/** Filters non-native portfolio balances while always keeping native XLM visible outside this list. */
export function filterHomeAssetBalances(
  balances: readonly BalanceAsset[],
  filters: HomeAssetFilters,
  favoriteAssetKeys: readonly string[],
): BalanceAsset[] {
  if (!filters.starredOnly && !filters.hideZero) return [...balances];
  const favorites = filters.starredOnly ? new Set(favoriteAssetKeys) : undefined;
  return balances.filter((line) => {
    if (line.identity === "XLM") return true;
    if (favorites && !favorites.has(line.identity)) return false;
    if (filters.hideZero && isZeroAssetBalance(line.balance)) return false;
    return true;
  });
}
