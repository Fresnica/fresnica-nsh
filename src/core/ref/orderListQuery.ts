import type { Asset, Offer } from './marketsTypes';
import { assetKey } from './classicAmounts';

export type OrderListQuery = Readonly<{ text: string; asset?: Asset }>;
export const emptyOrderQuery: OrderListQuery = { text: '' };
export const orderAssetCode = (asset: Asset) => asset.kind === 'native' ? 'XLM' : asset.code;

/** Both sides of an open offer are searchable. Filter identity never relies on a displayed ticker. */
export function filterOpenOrders(offers: readonly Offer[], { text, asset }: OrderListQuery): readonly Offer[] {
  const normalized = text.trim().toLowerCase();
  if (!asset && !normalized) return offers;
  const [left, separator, right, extra] = normalized.split(/(\/|→|->)/u);
  if (extra || (separator && !left.trim() && !right.trim())) return [];
  const tokens = left.split(/\s+/u).filter(Boolean);
  const rightTokens = right?.split(/\s+/u).filter(Boolean);
  const matchesLeg = (terms: readonly string[], field: string) =>
    terms.every(term => field.includes(term));
  const key = asset && assetKey(asset);
  return offers.filter(offer => {
    const selling = assetKey(offer.selling);
    const buying = assetKey(offer.buying);
    if (key && selling !== key && buying !== key) return false;
    const sellField = selling.toLowerCase();
    const buyField = buying.toLowerCase();
    if (rightTokens) {
      // Arrows follow the displayed sell → buy direction; a slash names an unordered pair.
      return (matchesLeg(tokens, sellField) && matchesLeg(rightTokens, buyField)) ||
        (separator === '/' && matchesLeg(tokens, buyField) && matchesLeg(rightTokens, sellField));
    }
    const fields = [offer.id, sellField, buyField];
    return !normalized || (tokens.length > 0 && tokens.every(term => fields.some(field => field.includes(term))));
  });
}

export function openOrderAssets(offers: readonly Offer[], selected?: Asset): Asset[] {
  const assets = new Map<string, Asset>();
  for (const { selling, buying } of offers) {
    assets.set(assetKey(selling), selling);
    assets.set(assetKey(buying), buying);
  }
  // A refresh may remove the last matching order. Keep the filter visible and removable.
  if (selected) assets.set(assetKey(selected), selected);
  return [...assets.values()].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'native' ? -1 : 1;
    const left = assetKey(a), right = assetKey(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}
