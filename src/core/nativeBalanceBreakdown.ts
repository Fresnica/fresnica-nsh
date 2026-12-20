// Direct BigInt stroops port of ref-mobile/src/capabilities/balance/nativeBalanceBreakdown.ts
const STROOPS = 10_000_000n;
export const DEFAULT_BASE_RESERVE_STROOPS = 5_000_000;
export const DEFAULT_FEE_BUFFER_STROOPS = 1_000n; // 0.0001 XLM safety buffer for base tx fee

export interface NativeBalanceBreakdownInput {
  xlmBalance: string;
  sellingLiabilities?: string;
  subentryCount: number;
  numSponsoring?: number;
  numSponsored?: number;
  baseReserveStroops?: number;
}

export interface NativeBalanceBreakdown {
  total: string;
  available: string;
  reserved: string;
  accountMinimum: string;
  grossEntryReserve: string;
  sponsorshipOffset: string;
  sellingLiabilities: string;
  subentryCount: number;
  numSponsoring: number;
  numSponsored: number;
}

export function parseStroopsExact(value: string | undefined): bigint {
  const clean = (value ?? "0").trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(clean)) return 0n;
  const [integer, fraction = ""] = clean.split(".");
  return BigInt(integer!) * STROOPS + BigInt(fraction.padEnd(7, "0"));
}

export function stroopsToXlmString(value: bigint): string {
  const nonNeg = value > 0n ? value : 0n;
  const whole = nonNeg / STROOPS;
  const frac = (nonNeg % STROOPS).toString().padStart(7, "0");
  return `${whole.toString()}.${frac}`;
}

export function trimTrailingZeros(decimalStr: string): string {
  if (!decimalStr.includes(".")) return decimalStr;
  return decimalStr.replace(/\.?0+$/, "") || "0";
}

export function projectNativeBalanceBreakdown(
  input: NativeBalanceBreakdownInput,
): NativeBalanceBreakdown {
  const subentryCount = Math.max(0, Math.floor(input.subentryCount || 0));
  const numSponsoring = Math.max(0, Math.floor(input.numSponsoring ?? 0));
  const numSponsored = Math.max(0, Math.floor(input.numSponsored ?? 0));
  const baseReserveStroops =
    input.baseReserveStroops && input.baseReserveStroops > 0
      ? Math.floor(input.baseReserveStroops)
      : DEFAULT_BASE_RESERVE_STROOPS;

  const total = parseStroopsExact(input.xlmBalance);
  const selling = parseStroopsExact(input.sellingLiabilities);
  const units = Math.max(0, 2 + subentryCount + numSponsoring - numSponsored);
  const baseReserve = 2n * BigInt(baseReserveStroops);
  const reserve = BigInt(units) * BigInt(baseReserveStroops);
  const remaining = total - reserve - selling;

  return {
    total: stroopsToXlmString(total),
    available: stroopsToXlmString(remaining > 0n ? remaining : 0n),
    reserved: stroopsToXlmString(reserve),
    accountMinimum: stroopsToXlmString(baseReserve),
    grossEntryReserve: stroopsToXlmString(
      BigInt(subentryCount + numSponsoring) * BigInt(baseReserveStroops),
    ),
    sponsorshipOffset: stroopsToXlmString(BigInt(numSponsored) * BigInt(baseReserveStroops)),
    sellingLiabilities: stroopsToXlmString(selling),
    subentryCount,
    numSponsoring,
    numSponsored,
  };
}

/** Exact BigInt stroops Max spendable amount for `Send -> Max` (zero float drift). */
export function computeMaxSpendableAmount(
  assetIdentity: string,
  balance: string,
  sellingLiabilities: string | undefined,
  subentryCount: number,
  numSponsoring?: number,
  numSponsored?: number,
  feeBufferStroops: bigint = DEFAULT_FEE_BUFFER_STROOPS,
): string {
  const cleanId = assetIdentity.trim();
  if (cleanId.toUpperCase() === "XLM") {
    const bd = projectNativeBalanceBreakdown({
      xlmBalance: balance,
      sellingLiabilities,
      subentryCount,
      numSponsoring,
      numSponsored,
    });
    const availStroops = parseStroopsExact(bd.available);
    const spendable = availStroops > feeBufferStroops ? availStroops - feeBufferStroops : 0n;
    return trimTrailingZeros(stroopsToXlmString(spendable));
  }
  const total = parseStroopsExact(balance);
  const selling = parseStroopsExact(sellingLiabilities);
  const spendable = total > selling ? total - selling : 0n;
  return trimTrailingZeros(stroopsToXlmString(spendable));
}
