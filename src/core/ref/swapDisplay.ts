import { derivePathPaymentProtection } from './quotePolicy';
import type { PathPaymentQuote, PathPaymentQuoteClock } from './pathPaymentTypes';
import { amount as fromStroops, assetKey, stroops } from './classicAmounts';
import type { StellarPaymentAsset } from './stellarTypes';
import { formatDisplayAmount } from './formatDisplayAmount';
import { formatPublicAddress } from './formatPublicAddress';

export const swapAssetCode = (asset: StellarPaymentAsset) => (asset.kind === 'native' ? 'XLM' : asset.code);

type SwapRoute = Readonly<{
  request: Pick<PathPaymentQuote['request'], 'sourceAsset' | 'destinationAsset'>;
  path: PathPaymentQuote['path'];
}>;

export function swapRouteLabels(quotes: readonly SwapRoute[]): readonly string[] {
  const routes = quotes.map(quote => [quote.request.sourceAsset, ...quote.path, quote.request.destinationAsset]);
  const groups = new Map<string, Map<string, StellarPaymentAsset>>();
  for (const asset of routes.flat()) {
    const code = swapAssetCode(asset).toUpperCase();
    const group = groups.get(code) ?? new Map<string, StellarPaymentAsset>();
    group.set(assetKey(asset), asset);
    groups.set(code, group);
  }
  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.size < 2) continue;
    const compactCounts = new Map<string, number>();
    for (const asset of group.values()) {
      if (asset.kind === 'native') continue;
      const compact = formatPublicAddress(asset.issuer);
      compactCounts.set(compact, (compactCounts.get(compact) ?? 0) + 1);
    }
    for (const asset of group.values()) {
      if (asset.kind === 'native') continue;
      const compact = formatPublicAddress(asset.issuer);
      const issuer = (compactCounts.get(compact) ?? 0) > 1 ? asset.issuer : compact;
      labels.set(assetKey(asset), `${asset.code} · ${issuer}`);
    }
  }
  return routes.map(route => route.map(asset => labels.get(assetKey(asset)) ?? swapAssetCode(asset)).join(' → '));
}

export function formatSwapFee(value: string): string {
  // Preserve the raw display for an unknown value, rather than presenting a false fee.
  if (!/^\d+$/.test(value)) return value;
  try {
    return `${formatDisplayAmount(fromStroops(BigInt(value)))} XLM`;
  } catch {
    return value;
  }
}

export function swapQuoteRate(source: string, destination: string): string | undefined {
  try {
    const pay = stroops(source);
    if (pay <= 0n) return undefined;
    const display = (stroops(destination) * 10_000_000n) / pay;
    return display > 0n ? formatDisplayAmount(fromStroops(display)) : undefined;
  } catch {
    return undefined;
  }
}

export function swapQuoteProtectionDisplay(quote: PathPaymentQuote, bpsText: string, clock?: PathPaymentQuoteClock) {
  if (!clock || !/^(0|[1-9]\d{0,3})$/.test(bpsText)) return undefined;
  try {
    const protection = derivePathPaymentProtection(quote, Number(bpsText), clock);
    return protection.mode === 'strict_send'
      ? {
          label: 'swap.preview.minReceive',
          value: `${formatDisplayAmount(protection.destinationMinimum)} ${swapAssetCode(quote.request.destinationAsset)}`,
        }
      : {
          label: 'swap.preview.maxSend',
          value: `${formatDisplayAmount(protection.sourceMaximum)} ${swapAssetCode(quote.request.sourceAsset)}`,
        };
  } catch {
    return undefined;
  }
}
