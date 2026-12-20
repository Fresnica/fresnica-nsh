// Direct pure-TS port of ref-mobile/src/capabilities/history/historyDisplayVisibility.ts
import type { HistoryOperation } from "../types";
import { parseStroopsExact } from "./nativeBalanceBreakdown";

const DUST_MAX_STROOPS = 1_000_000n; // 0.1 XLM (official ref-mobile threshold)

const TECHNICAL_OPERATION_TYPES = new Set([
  "manage_data",
  "bump_sequence",
  "begin_sponsoring_future_reserves",
  "end_sponsoring_future_reserves",
  "revoke_sponsorship",
  "extend_footprint_ttl",
  "restore_footprint",
]);

/**
 * Reversible display policy matching official Fresnica Mobile:
 * hides low-relevance technical operations unless explicitly revealed.
 */
export function isNormallyHiddenHistory(
  op: HistoryOperation,
  accountAddress?: string,
): boolean {
  const opType = op.type.toLowerCase();
  if (opType === "create_claimable_balance") {
    return Boolean(accountAddress && op.sourceAccount && op.sourceAccount !== accountAddress);
  }
  return TECHNICAL_OPERATION_TYPES.has(opType);
}

/**
 * Official Fresnica Mobile dust policy:
 * ONLY native XLM incoming/self payments & path payments <= 0.1 XLM.
 * Never infers dust/spam from an issued asset amount (e.g. 0.0005 BTC is real money).
 */
export function isDustHistory(op: HistoryOperation, accountAddress?: string): boolean {
  const kind = op.type.toLowerCase();
  if (kind !== "payment" && kind !== "path_payment_strict_receive" && kind !== "path_payment_strict_send") {
    return false;
  }
  if (!op.amount) return false;
  // Must be native XLM only
  if (op.asset && op.asset !== "XLM") return false;
  // Never hide outgoing payments
  if (accountAddress) {
    const isIncoming = op.to === accountAddress;
    const isOutgoing = op.from === accountAddress && !isIncoming;
    if (isOutgoing) return false;
    if (op.to && !isIncoming) return false;
  }
  const stroops = parseStroopsExact(op.amount);
  return stroops > 0n && stroops <= DUST_MAX_STROOPS;
}
