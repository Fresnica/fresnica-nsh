import { assetKey } from './classicAmounts';
import type { BalanceLine } from './balanceTypes';

export type HomeAssetFilters = Readonly<{
  starredOnly: boolean;
  hideZero: boolean;
}>;

export const defaultHomeAssetFilters: HomeAssetFilters = Object.freeze({
  starredOnly: false,
  hideZero: false,
});

export function filterHomeAssetBalances(
  balances: readonly BalanceLine[],
  filters: HomeAssetFilters,
  favoriteAssetKeys: readonly string[],
): readonly BalanceLine[] {
  if (!filters.starredOnly && !filters.hideZero) return balances;
  const favorites = filters.starredOnly ? new Set(favoriteAssetKeys) : undefined;
  // Only known zero ledger balances are hidden. Native XLM always remains the first portfolio asset.
  return balances.filter(line =>
    line.asset.kind === 'native' || (
      (!favorites || favorites.has(assetKey(line.asset))) &&
      (!filters.hideZero || !/^0(?:[.]0{1,7})?$/.test(line.balance))
    ),
  );
}
