export const XLM_QUOTE_TTL_MS = 300_000;
export const XLM_QUOTE_CACHE_MS = 60_000;
export const MAX_STROOPS = 9_223_372_036_854_775_807n;

export const COINGECKO_XLM_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd,eur,cny&include_last_updated_at=true";

export type FiatCurrency = "USD" | "EUR" | "CNY";

export type XlmQuote = Readonly<{
  currency: FiatCurrency;
  rate: string;
  updatedAt: number;
  source: "CoinGecko";
}>;

export type XlmQuoteFetcher = (currency: FiatCurrency, signal?: AbortSignal) => Promise<XlmQuote>;

const FIAT_CURRENCIES: readonly FiatCurrency[] = ["USD", "EUR", "CNY"];

const CURRENCY_SYMBOL: Record<FiatCurrency, string> = {
  USD: "$",
  EUR: "€",
  CNY: "¥",
};

const quoteCache = new Map<FiatCurrency, { quote: XlmQuote; fetchedAt: number }>();
let customFetcher: XlmQuoteFetcher | null = null;

export function setXlmQuoteFetcher(fn: XlmQuoteFetcher | null): void {
  customFetcher = fn;
}

export function hasCustomXlmQuoteFetcher(): boolean {
  return customFetcher !== null;
}

export function clearXlmQuoteCache(): void {
  quoteCache.clear();
}

export function getCachedXlmQuote(currency: FiatCurrency, now: number = Date.now()): XlmQuote | null {
  const hit = quoteCache.get(currency);
  if (
    hit &&
    now - hit.fetchedAt >= 0 &&
    now - hit.fetchedAt < XLM_QUOTE_CACHE_MS &&
    isQuoteFresh(hit.quote, currency, now)
  ) {
    return hit.quote;
  }
  return null;
}

export function formatStroops(value: bigint): string {
  if (value < 0n || value > MAX_STROOPS) throw new Error("invalid_request");
  return `${value / 10_000_000n}.${String(value % 10_000_000n).padStart(7, "0")}`;
}

export function parseXlmQuote(
  raw: unknown,
  currency: FiatCurrency,
  now: number = Date.now(),
): XlmQuote {
  const stellar =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>).stellar : undefined;
  const fields =
    stellar && typeof stellar === "object" ? (stellar as Record<string, unknown>) : {};
  const rate = fields[currency.toLowerCase()];
  const updatedAt = fields.last_updated_at;
  if (
    typeof rate !== "number" ||
    !Number.isFinite(rate) ||
    rate < 0.00000001 ||
    rate > 1_000_000 ||
    typeof updatedAt !== "number" ||
    !Number.isSafeInteger(updatedAt) ||
    now - updatedAt * 1000 >= XLM_QUOTE_TTL_MS ||
    updatedAt * 1000 > now + 60_000
  ) {
    throw new Error("quote-unavailable");
  }
  return Object.freeze({
    currency,
    rate: rate.toFixed(8),
    updatedAt: updatedAt * 1000,
    source: "CoinGecko" as const,
  });
}

// Approximate fiat display only. Exact ledger quantities are never converted back from this value.
export function estimateFiat(amount: string, rate: string): string | undefined {
  const amountMatch = /^(\d{1,30})(?:\.(\d{1,7}))?$/.exec(amount.trim());
  const rateMatch = /^(\d{1,7})\.(\d{8})$/.exec(rate);
  if (!amountMatch || !rateMatch) return undefined;
  const stroops = BigInt(amountMatch[1]! + (amountMatch[2] ?? "").padEnd(7, "0"));
  const price = BigInt(rateMatch[1]! + rateMatch[2]!);
  const cents = (stroops * price + 5_000_000_000_000n) / 10_000_000_000_000n;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

// An explicit fiat draft is converted directly from the quoted rate, never from
// the rounded two-decimal display returned by estimateFiat.
export function xlmAmountFromFiat(
  value: string,
  quote: XlmQuote,
  currency: FiatCurrency,
  now: number = Date.now(),
): string | undefined {
  const fiat = /^(\d{1,20})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  const rate = /^(\d{1,7})\.(\d{8})$/.exec(quote.rate);
  if (
    !fiat ||
    !rate ||
    quote.currency !== currency ||
    quote.source !== "CoinGecko" ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(quote.updatedAt) ||
    quote.updatedAt > now + 60_000 ||
    now - quote.updatedAt >= XLM_QUOTE_TTL_MS
  ) {
    return undefined;
  }
  const cents = BigInt(fiat[1]! + (fiat[2] ?? "").padEnd(2, "0"));
  const price = BigInt(rate[1]! + rate[2]!);
  if (price === 0n || price > 100_000_000_000_000n) return undefined;
  const stroops = (cents * 10_000_000_000_000n + price / 2n) / price;
  return stroops > 0n && stroops <= MAX_STROOPS ? formatStroops(stroops) : undefined;
}

export function isQuoteFresh(
  quote: XlmQuote | null,
  currency: FiatCurrency,
  now: number = Date.now(),
): quote is XlmQuote {
  return Boolean(
    quote &&
      quote.currency === currency &&
      now - quote.updatedAt < XLM_QUOTE_TTL_MS &&
      quote.updatedAt <= now + 60_000,
  );
}

export function formatFiatDisplay(decimalAmount: string, currency: FiatCurrency): string {
  const [wholeRaw = "0", frac] = decimalAmount.split(".");
  const whole = wholeRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const formatted = frac !== undefined ? `${whole}.${frac}` : whole;
  return `${CURRENCY_SYMBOL[currency]}${formatted}`;
}

export function formatUnitRate(rate: string, currency: FiatCurrency): string {
  const num = Number(rate);
  const fixed = Number.isFinite(num) ? num.toFixed(4) : rate;
  return `${CURRENCY_SYMBOL[currency]}${fixed}`;
}

export async function fetchCoinGeckoXlmQuote(
  currency: FiatCurrency,
  force: boolean = false,
  signal?: AbortSignal,
): Promise<XlmQuote> {
  if (!FIAT_CURRENCIES.includes(currency)) throw new Error("quote-unavailable");
  if (signal?.aborted) throw new Error("quote-unavailable");

  const now = Date.now();
  if (!force) {
    const hit = quoteCache.get(currency);
    if (
      hit &&
      now - hit.fetchedAt >= 0 &&
      now - hit.fetchedAt < XLM_QUOTE_CACHE_MS &&
      isQuoteFresh(hit.quote, currency, now)
    ) {
      return hit.quote;
    }
  }

  if (customFetcher) {
    const q = await customFetcher(currency, signal);
    if (signal?.aborted) throw new Error("quote-unavailable");
    quoteCache.set(currency, { quote: q, fetchedAt: Date.now() });
    return q;
  }

  const reqSignal = signal ?? AbortSignal.timeout(8000);
  const res = await fetch(COINGECKO_XLM_URL, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: reqSignal,
  });
  if (!res.ok) throw new Error(`quote-http-${res.status}`);
  const body = await res.text();
  if (signal?.aborted || body.length > 16384) throw new Error("quote-unavailable");

  const parsed: unknown = JSON.parse(body);
  const fetchedAt = Date.now();
  for (const cur of FIAT_CURRENCIES) {
    try {
      const q = parseXlmQuote(parsed, cur, fetchedAt);
      quoteCache.set(cur, { quote: q, fetchedAt });
    } catch {
      // Skip any missing or invalid currency entry while keeping valid ones
    }
  }

  const hit = quoteCache.get(currency);
  if (!hit || !isQuoteFresh(hit.quote, currency, fetchedAt)) {
    throw new Error("quote-unavailable");
  }
  return hit.quote;
}
