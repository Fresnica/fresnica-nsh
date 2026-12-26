import type { FresnicaBridge } from "fresnica/native";
import type { StagedRevocation } from "../../core/credentialLifecycle";
import { securityCodeError } from "../../core/securityPolicy";

/**
 * Unified commit outcome contract (Planner §1C).
 * Every native account mutation distinguishes:
 *  - definitively uncommitted (native call threw Err) -> safe single-shot rollback
 *  - uncertain (native call returned, JSON receipt unparseable) -> NEVER roll back, persist durable marker
 *  - committed / committed-cleanup-pending -> preserve committed identity, persist remaining cleanup/selection work
 */
export type AccountCommitOutcome<T> =
  | Readonly<{
      status: "committed";
      value: T;
      cleanupPending: false;
      cleanupErrors: readonly [];
      selectionPending?: boolean;
    }>
  | Readonly<{
      status: "committed-cleanup-pending";
      value: T;
      cleanupPending: true;
      cleanupErrors: readonly string[];
      selectionPending?: boolean;
    }>;

export interface PostCommitTask {
  readonly label: string;
  readonly run: () => void;
}

export interface NativeCommitSpec<TParsed, TValue> {
  readonly opLabel: string;
  readonly stage?: () => StagedRevocation | null;
  readonly rollback?: (staged: StagedRevocation) => void;
  readonly callNative: () => string;
  readonly parseAndValidate: (raw: string) => TParsed;
  readonly extractValue: (parsed: TParsed) => TValue;
  readonly initialCleanupErrors?: (parsed: TParsed) => readonly string[];
  readonly initialCleanupPending?: (parsed: TParsed) => boolean;
  readonly postCommitTasks?: (parsed: TParsed, value: TValue) => readonly PostCommitTask[];
  readonly recordCleanupPending?: (opLabel: string, errors: readonly string[]) => void;
  readonly isSelectionError?: (label: string) => boolean;
}

export function executeNativeCommit<TParsed, TValue>(
  spec: NativeCommitSpec<TParsed, TValue>,
): AccountCommitOutcome<TValue> {
  const staged = spec.stage ? spec.stage() : null;
  let nativeReturned = false;
  let rolledBack = false;

  const rollbackOnce = () => {
    if (staged && spec.rollback && !nativeReturned && !rolledBack) {
      rolledBack = true;
      spec.rollback(staged);
    }
  };

  let raw: string;
  try {
    raw = spec.callNative();
  } catch (err) {
    // Native Rust returned Err -> definitively uncommitted -> safe to roll back once.
    rollbackOnce();
    throw err;
  }

  // Native call returned -> NEVER roll back staged revocation!
  nativeReturned = true;

  let parsed: TParsed;
  try {
    parsed = spec.parseAndValidate(raw);
  } catch (err) {
    spec.recordCleanupPending?.(spec.opLabel, [`uncertain:${String(err)}`]);
    throw securityCodeError("account-commit-outcome-uncertain");
  }

  const value = spec.extractValue(parsed);
  const cleanupErrors: string[] = spec.initialCleanupErrors ? [...spec.initialCleanupErrors(parsed)] : [];
  let cleanupPending = Boolean(spec.initialCleanupPending?.(parsed)) || cleanupErrors.length > 0;
  let selectionPending = false;

  const tasks = spec.postCommitTasks ? spec.postCommitTasks(parsed, value) : [];
  for (const task of tasks) {
    try {
      task.run();
    } catch (err) {
      cleanupPending = true;
      cleanupErrors.push(`${task.label}:${String(err)}`);
      if (spec.isSelectionError?.(task.label)) {
        selectionPending = true;
      }
    }
  }

  if (cleanupPending) {
    spec.recordCleanupPending?.(spec.opLabel, cleanupErrors);
    return {
      status: "committed-cleanup-pending",
      value,
      cleanupPending: true,
      cleanupErrors,
      ...(selectionPending ? { selectionPending: true } : {}),
    };
  }

  return {
    status: "committed",
    value,
    cleanupPending: false,
    cleanupErrors: [],
  };
}

export function loadPersistentAccountCleanups(bridge: FresnicaBridge): string[] {
  try {
    const raw = bridge.getPendingAccountCleanups();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
  } catch {
    return [];
  }
}

export function savePersistentAccountCleanups(bridge: FresnicaBridge, entries: readonly string[]): boolean {
  try {
    const clean = Array.from(new Set(entries.filter((x) => typeof x === "string" && x.length > 0)));
    bridge.setPendingAccountCleanups(JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export function reconcilePendingAccountCleanups(
  entries: readonly string[],
  runner: (entry: string) => boolean,
): string[] {
  const remaining: string[] = [];
  for (const entry of entries) {
    try {
      if (!runner(entry)) remaining.push(entry);
    } catch {
      remaining.push(entry);
    }
  }
  return remaining;
}
