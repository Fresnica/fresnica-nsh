// Thin adapter over verbatim ref-mobile/src/capabilities/balance/nativeBalanceBreakdown.ts
import {
  projectNativeBalanceBreakdown as refProjectNativeBalanceBreakdown,
  type NativeBalanceBreakdown as RefNativeBalanceBreakdown,
} from "./ref/nativeBalanceBreakdown";
import { amount as stroopsToXlmRef, nativeAvailable, stroops as parseStroopsRef } from "./ref/classicAmounts";
import type { StellarAccountState } from "./ref/stellarTypes";

export { refProjectNativeBalanceBreakdown, type RefNativeBalanceBreakdown };

const STROOPS = 10_000_000n;
export const DEFAULT_BASE_RESERVE_STROOPS = 5_000_000;
export const DEFAULT_FEE_BUFFER_STROOPS = 1_000n;

export interface NativeBalanceBreakdownInput {
  xlmBalance: string;
  sellingLiabilities?: string;
  subentryCount: number;
  numSponsoring?: number;
  numSponsored?: number;
  baseReserveStroops?: number;
  accountState?: StellarAccountState;
}

export type NativeBalanceBreakdown = RefNativeBalanceBreakdown;

export function parseStroopsExact(value: string | undefined): bigint {
  const clean = (value ?? "0").trim();
  try {
    return parseStroopsRef(clean);
  } catch {
    return 0n;
  }
}

export function stroopsToXlmString(value: bigint): string {
  const nonNeg = value > 0n ? value : 0n;
  return stroopsToXlmRef(nonNeg);
}

export function trimTrailingZeros(decimalStr: string): string {
  if (!decimalStr.includes(".")) return decimalStr;
  return decimalStr.replace(/\.?0+$/, "") || "0";
}

function normalizeBalanceStr(v: string | undefined): string {
  const clean = (v ?? "0").trim();
  return /^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(clean) ? clean : "0";
}

export function projectNativeBalanceBreakdown(
  input: NativeBalanceBreakdownInput,
): NativeBalanceBreakdown {
  const baseReserveStroops =
    input.baseReserveStroops && input.baseReserveStroops > 0
      ? Math.floor(input.baseReserveStroops)
      : DEFAULT_BASE_RESERVE_STROOPS;
  const account: StellarAccountState = input.accountState ?? {
    address: "",
    subentryCount: Math.max(0, Math.floor(input.subentryCount || 0)),
    numSponsoring: Math.max(0, Math.floor(input.numSponsoring ?? 0)),
    numSponsored: Math.max(0, Math.floor(input.numSponsored ?? 0)),
    flags: { authRequired: false, authClawbackEnabled: false },
    balances: [
      {
        kind: "native",
        balance: normalizeBalanceStr(input.xlmBalance),
        sellingLiabilities: normalizeBalanceStr(input.sellingLiabilities),
      },
    ],
  };
  return refProjectNativeBalanceBreakdown(account, {
    baseFeeStroops: 100,
    baseReserveStroops,
  });
}

/** Exact BigInt stroops Max spendable amount for `Send -> Max` using verbatim ref-mobile `nativeAvailable`. */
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
    const account: StellarAccountState = {
      address: "",
      subentryCount: Math.max(0, Math.floor(subentryCount || 0)),
      numSponsoring: Math.max(0, Math.floor(numSponsoring ?? 0)),
      numSponsored: Math.max(0, Math.floor(numSponsored ?? 0)),
      flags: { authRequired: false, authClawbackEnabled: false },
      balances: [
        {
          kind: "native",
          balance: normalizeBalanceStr(balance),
          sellingLiabilities: normalizeBalanceStr(sellingLiabilities),
        },
      ],
    };
    try {
      const avail = nativeAvailable(
        account,
        { baseFeeStroops: 100, baseReserveStroops: DEFAULT_BASE_RESERVE_STROOPS },
        feeBufferStroops,
      );
      return trimTrailingZeros(stroopsToXlmRef(avail));
    } catch {
      return "0";
    }
  }
  const total = parseStroopsExact(balance);
  const selling = parseStroopsExact(sellingLiabilities);
  const spendable = total > selling ? total - selling : 0n;
  return trimTrailingZeros(stroopsToXlmRef(spendable > 0n ? spendable : 0n));
}
export { STROOPS };
