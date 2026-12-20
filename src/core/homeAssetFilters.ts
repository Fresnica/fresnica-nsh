// Thin adapter over verbatim ref-mobile/src/features/home/homeAssetFilters.ts
import type { BalanceAsset } from "../types";
import type { BalanceLine } from "./ref/balanceTypes";
import {
  defaultHomeAssetFilters,
  filterHomeAssetBalances as refFilterHomeAssetBalances,
  type HomeAssetFilters,
} from "./ref/homeAssetFilters";

export { defaultHomeAssetFilters, refFilterHomeAssetBalances, type HomeAssetFilters };

export function isZeroAssetBalance(balance: string): boolean {
  return /^0(?:[.]0{1,7})?$/.test(balance.trim());
}

export function toBalanceLine(asset: BalanceAsset): BalanceLine {
  if (asset.identity === "XLM") {
    return { asset: { kind: "native", code: "XLM" }, balance: asset.balance, sellingLiabilities: asset.sellingLiabilities, buyingLiabilities: asset.buyingLiabilities };
  }
  const [code = asset.identity, issuer = ""] = asset.identity.split(":");
  return {
    asset: { kind: "credit", code, issuer },
    balance: asset.balance,
    sellingLiabilities: asset.sellingLiabilities,
    buyingLiabilities: asset.buyingLiabilities,
  };
}

export function filterHomeAssetBalances(
  balances: readonly BalanceAsset[],
  filters: HomeAssetFilters,
  favoriteAssetKeys: readonly string[],
): BalanceAsset[] {
  if (!filters.starredOnly && !filters.hideZero) return [...balances];
  const lines = balances.map(toBalanceLine);
  const kept = new Set(
    refFilterHomeAssetBalances(lines, filters, favoriteAssetKeys).map((line) =>
      line.asset.kind === "native" ? "XLM" : `${line.asset.code}:${line.asset.issuer}`,
    ),
  );
  return balances.filter((b) => kept.has(b.identity));
}
