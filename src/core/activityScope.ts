import type { SessionSubmission } from "../types";

export type ActivityScope = Readonly<{ network: string; account: string }>;
export type ScopedSessionSubmission = SessionSubmission & ActivityScope;

function matchesScope(row: ActivityScope, scope: ActivityScope): boolean {
  return row.network === scope.network && row.account === scope.account;
}

export function activityRowsForScope<T extends ActivityScope>(
  rows: readonly T[],
  scope: ActivityScope | null,
): T[] {
  return scope ? rows.filter((row) => matchesScope(row, scope)) : [];
}

export function recordScopedSubmission(
  rows: ScopedSessionSubmission[],
  scope: ActivityScope | null,
  entry: SessionSubmission,
): ScopedSessionSubmission[] {
  if (!scope) return rows;
  const sameHash = (row: ScopedSessionSubmission) =>
    Boolean(entry.hash) && matchesScope(row, scope) && row.hash === entry.hash;
  const existing = rows.find(sameHash);
  if (existing?.status === "submitted" && existing.ledger != null &&
      (entry.status !== "submitted" || entry.ledger == null)) {
    // Preserve terminal ledger-backed status against late non-terminal observations.
    return rows;
  }
  return [{ ...entry, ...scope }, ...rows.filter((row) => !sameHash(row))].slice(0, 20);
}
