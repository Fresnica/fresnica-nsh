// NSH adapter of ref-mobile requestSendPrefill.ts (dd4227b7).
import type { BalanceSnapshot, NetworkId, ParsedSep7Uri, PaymentMemoType, WalletSummary } from "../types";
import { projectCreditBalanceAvailability } from "./ref/creditBalanceAvailability";

export type RequestSendPrefill =
  | { kind: "ready"; destination: string; amount: string; asset: string; memoType: PaymentMemoType; memoValue: string; message?: string }
  | { kind: "blocked"; reason: "account-ineligible" | "asset-unavailable" };

export function resolveRequestSendPrefill(
  intent: ParsedSep7Uri,
  payer: WalletSummary | null | undefined,
  network: NetworkId,
  snapshot: BalanceSnapshot | null,
): RequestSendPrefill {
  if (intent.kind !== "pay" || !payer?.protected || payer.hidden || payer.network !== network ||
      intent.network !== network || intent.networkPassphrase !== (network === "mainnet" ?
        "Public Global Stellar Network ; September 2015" : "Test SDF Network ; September 2015")) {
    return { kind: "blocked", reason: "account-ineligible" };
  }
  // The original requires a matching native or issued balance line, never
  // substitutes native XLM if the requested credit asset is unavailable.
  const selected = snapshot?.exists && snapshot.balanceLines?.find(line => line.asset.kind === "native" ?
    intent.asset === "XLM" : intent.asset === line.asset.code + ":" + line.asset.issuer);
  if (!selected || !intent.asset ||
      (selected.asset.kind === "credit" && projectCreditBalanceAvailability(selected).sendBlockedReason !== undefined)) {
    return { kind: "blocked", reason: "asset-unavailable" };
  }
  const kind = intent.memoType;
  return { kind: "ready", destination: intent.destination, amount: intent.amount ?? "", asset: intent.asset,
    memoType: intent.memo ? (kind === "id" || kind === "hash" || kind === "return" ? kind : "text") : "none",
    memoValue: intent.memo ?? "", ...(intent.message ? {message: intent.message} : {}) };
}
