// Thin structural ports for original ref-mobile ledger state machines.
export type InternetConnectivity = "unknown" | "online" | "offline";
export interface AccountRecord {
  readonly id: string;
  readonly address: string;
  readonly networkId: string;
  readonly identityKind: "classic";
  readonly hidden?: boolean;
}
// Phase 2 binds the existing pending-row reload. Persistent 60-second
// reconciliation is deliberately stage 3, not substituted here.
export type TransactionReconciliationReason = "cold-start" | "foreground" | "network-recovery" | "manual-refresh" | "account-effects" | "node-recovery" | "post-submit";
export interface TransactionReconciliationCoordinator {
  reconcile(reason: TransactionReconciliationReason): Promise<void>;
}
