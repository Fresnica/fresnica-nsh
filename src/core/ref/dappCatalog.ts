// Catalog listings are public, untrusted descriptions, not dApp origin attestations.
import { normalizeUntrustedDappUrl } from './externalDappUrl';
import type { DappPublicMediaPort } from './dappPublicMedia';

export type DappCatalogEntry = Readonly<{
  id: string;
  title: string;
  description: string;
  category: string;
  websiteUrl: string;
  iconUrl?: string; // untrusted public display candidate, never an attested origin
}>;

export type DappCatalogLoadResult =
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{
      kind: 'ready';
      entries: readonly DappCatalogEntry[];
      featured?: readonly DappCatalogEntry[];
      stale?: boolean;
    }>;

export type DappCatalogPort = Readonly<{
  load: () => Promise<DappCatalogLoadResult>;
  // An optional, synchronous public-only snapshot for offline startup. Never a grant.
  readCached?: () => DappCatalogLoadResult;
  // Reuses an already-validated response in this catalog instance while it is current.
  // This read never requests data or renews launch trust; persisted data is not eligible.
  readReusable?: () => Extract<DappCatalogLoadResult, { kind: 'ready' }> | undefined;
  // Fresh, exactly validated FChain response only. Never inferred from Realm
  // cache, public display details or a manually entered URL.
  isTrustedLiveEntry?: (entry: DappCatalogEntry) => boolean;
  publicMedia?: DappPublicMediaPort; // read-only detail and opt-in display icons; never authorization
}>;

export function catalogCategories(entries: readonly DappCatalogEntry[]): readonly string[] {
  return Array.from(new Set(entries.map(entry => entry.category).filter(Boolean)));
}

function normalizeSearch(value: string): string {
  return value.normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').toLowerCase();
}

function searchWords(value: string): readonly string[] {
  return value.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

function publicTarget(url: string) {
  try {
    return normalizeUntrustedDappUrl(url);
  } catch {
    return undefined;
  }
}

// One insertion, deletion, replacement or adjacent transposition. Only used
// for longer ASCII identity words, never descriptions, categories or domains.
function oneTypo(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) index++;
  if (shorter.length !== longer.length) return shorter.slice(index) === longer.slice(index + 1);
  return (
    shorter.slice(index + 1) === longer.slice(index + 1) ||
    (shorter[index] === longer[index + 1] &&
      shorter[index + 1] === longer[index] &&
      shorter.slice(index + 2) === longer.slice(index + 2))
  );
}

export function filterCatalogEntries(
  entries: readonly DappCatalogEntry[],
  category: string | undefined,
  searchText: string,
): readonly DappCatalogEntry[] {
  const query = normalizeSearch(searchText.trim());
  const terms = searchWords(query);
  // A full domain/address query matches the advertised public host, not path,
  // query, icon URL, or a similar-looking host selected by fuzzy search.
  const queryHost = query.includes('.') && !/\s/u.test(query) ? publicTarget(searchText)?.hostname : undefined;
  return entries.filter(entry => {
    if (category !== undefined && entry.category !== category) return false;
    if (!query) return true;
    const hostname = publicTarget(entry.websiteUrl)?.hostname ?? '';
    if (queryHost) return hostname === queryHost || hostname.endsWith('.' + queryHost);

    const identity = [entry.title, entry.id].map(normalizeSearch);
    const fields = [...identity, normalizeSearch(entry.description), normalizeSearch(entry.category), hostname];
    if (fields.some(value => value.includes(query))) return true;
    const identityWords = identity.flatMap(searchWords).filter(word => /^[a-z]{4,}$/u.test(word));
    return terms.length > 0 && terms.every(term =>
      fields.some(value => value.includes(term)) ||
      (/^[a-z]{5,}$/u.test(term) && identityWords.some(word => oneTypo(term, word))),
    );
  });
}

// Display recommendations in API order, but only when that exact listing is
// present in this network's directory. Return the directory entry, not the
// recommendation's metadata. This is not a launch/permission decision.
export function listedFeaturedEntries(
  entries: readonly DappCatalogEntry[],
  featured: readonly DappCatalogEntry[] = [],
): readonly DappCatalogEntry[] {
  const available = new Map(entries.map(entry => [entry.id, entry]));
  const result: DappCatalogEntry[] = [];
  for (const candidate of featured) {
    const entry = available.get(candidate.id);
    if (entry?.websiteUrl === candidate.websiteUrl) {
      result.push(entry);
      available.delete(candidate.id);
    }
  }
  return result;
}

// Display metadata only. A unique listing cannot authorize a saved origin.
export function uniqueCatalogEntriesByOrigin(entries: readonly DappCatalogEntry[]): ReadonlyMap<string, DappCatalogEntry> {
  const matching = new Map<string, DappCatalogEntry>();
  const ambiguous = new Set<string>();
  for (const entry of entries) {
    const origin = publicTarget(entry.websiteUrl)?.origin;
    if (!origin || ambiguous.has(origin)) continue;
    if (matching.has(origin)) {
      matching.delete(origin);
      ambiguous.add(origin);
    } else {
      matching.set(origin, entry);
    }
  }
  return matching;
}

export function uniqueCatalogTitlesByOrigin(entries: readonly DappCatalogEntry[]): ReadonlyMap<string, string> {
  return new Map(Array.from(uniqueCatalogEntriesByOrigin(entries), ([origin, entry]) => [origin, entry.title]));
}
