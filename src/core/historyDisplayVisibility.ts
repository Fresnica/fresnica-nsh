// Thin adapter over verbatim ref-mobile/src/capabilities/history/historyDisplayVisibility.ts
import type { HistoryOperation } from "../types";
import type { HistoryAsset, HistoryEntry } from "./ref/historyTypes";
import {
  isDustHistory as refIsDustHistory,
  isNormallyHiddenHistory as refIsNormallyHiddenHistory,
} from "./ref/historyDisplayVisibility";

export { refIsDustHistory, refIsNormallyHiddenHistory };

function legacyAsset(identity: string | null | undefined): HistoryAsset {
  if (!identity || identity === "XLM") return { kind: "native", code: "XLM" };
  const [code = identity, issuer = ""] = identity.split(":");
  return { kind: "credit", code, issuer };
}

/** Fallback mapper only for legacy redb-cached operations created before `bridge.rs` emitted `entry`. */
export function toHistoryEntry(op: HistoryOperation, accountAddress = ""): HistoryEntry {
  if (op.entry) return op.entry;
  const base = {
    id: op.operationId,
    pagingToken: op.operationId,
    operationType: op.type,
    occurredAt: op.createdAt,
    transactionHash: op.txHash,
    sourceAccount: op.sourceAccount ?? "",
  };
  const opType = op.type.toLowerCase();
  if (opType === "payment") {
    const fromStr = op.from ?? op.sourceAccount ?? "";
    const toStr = op.to ?? "";
    const fromSelf = Boolean(accountAddress && fromStr === accountAddress);
    const toSelf = Boolean(accountAddress && toStr === accountAddress);
    return {
      ...base,
      kind: "payment",
      successful: true,
      direction: fromSelf ? (toSelf ? "self" : "outgoing") : toSelf ? "incoming" : "neutral",
      amount: op.amount ?? "0",
      asset: legacyAsset(op.asset),
      counterparty: fromSelf ? toStr : fromStr,
      participants: [
        { role: "sender", identity: fromStr },
        { role: "recipient", identity: toStr },
      ],
    };
  }
  if (opType === "create_claimable_balance") {
    return {
      ...base,
      kind: "claimable-create",
      successful: true,
      asset: legacyAsset(op.asset),
      amount: op.amount ?? "0",
      claimants: [],
      role: accountAddress && op.sourceAccount === accountAddress ? "funder" : "claimant",
    };
  }
  if (
    opType === "manage_data" ||
    opType === "bump_sequence" ||
    opType === "begin_sponsoring_future_reserves" ||
    opType === "end_sponsoring_future_reserves" ||
    opType === "revoke_sponsorship" ||
    opType === "extend_footprint_ttl" ||
    opType === "restore_footprint"
  ) {
    return { ...base, kind: "maintenance", successful: true };
  }
  return { ...base, kind: "unsupported", reason: "operation-type" };
}

export function isNormallyHiddenHistory(op: HistoryOperation, accountAddress?: string): boolean {
  return refIsNormallyHiddenHistory(toHistoryEntry(op, accountAddress), accountAddress ?? "");
}

export function isDustHistory(op: HistoryOperation, accountAddress?: string): boolean {
  return refIsDustHistory(toHistoryEntry(op, accountAddress));
}
