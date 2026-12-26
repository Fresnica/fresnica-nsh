import { securityCodeError } from "./securityPolicy";

export type PendingDisposalKind = "revocation" | "tentative-enroll" | "tentative-renew";

export interface PendingDisposalRecord {
  readonly kind: PendingDisposalKind;
  readonly opId: number;
  readonly authGeneration: number;
}

export interface StagedRevocation {
  readonly tokens: ReadonlyMap<string, number>;
  readonly previousDisposals: ReadonlyMap<string, PendingDisposalRecord | undefined>;
  /** Preserved for inspection/diagnostics: names whose prior record was kind="revocation". */
  readonly alreadyRevoked: ReadonlySet<string>;
}

export interface RenewalLease {
  readonly authGeneration: number;
  readonly targets: ReadonlySet<string>;
  readonly walletRevGens: ReadonlyMap<string, number>;
}

export interface StagedImplicitRenewal {
  readonly walletName: string;
  readonly opId: number;
  readonly authGeneration: number;
}

export interface StagedExplicitEnroll {
  readonly authGeneration: number;
  readonly tokens: ReadonlyMap<string, number>;
  readonly priorRevoked: ReadonlySet<string>;
}

export interface AuthSnapshot {
  readonly authGen: number;
  readonly revGens: ReadonlyMap<string, number>;
}

export interface CredentialLifecycleDeps {
  /** Bound directly to biometricTxSigningEnabled() signal so external/fixture mutations stay coherent. */
  readonly getGlobalEnabled: () => boolean;
  readonly setGlobalEnabled: (enabled: boolean) => void;
  /** Must throw securityCodeError("security-preferences-save-failed") on failure. */
  readonly writePrefsStrict: () => void;
  /** Updates reactive pendingBiometricRevocations signal. */
  readonly onPendingChanged: (names: string[]) => void;
  /** Optional reactive revision hook fired on every disposal/generation/kind change. */
  readonly onStateChanged?: () => void;
}

function uniqueNames(targets: readonly string[]): string[] {
  return Array.from(new Set(targets.filter((n) => typeof n === "string" && n.length > 0)));
}

/**
 * Single source of truth for biometric credential authorization, revocation,
 * explicit enrollment, and implicit passphrase-rotation renewal.
 *
 * Precedence invariants:
 * - I1: Authorization requires globalEnabled && physicallyEnrolled && !disposals.has(name).
 * - I2: Explicit revocation / global disable ALWAYS dominates implicit renewal.
 * - I3: Explicit enrollment requires a fresh matching authGeneration and aborts if superseded.
 * - I4: Every revocation write/commit is keyed by monotonic opId; concurrent intents are lossless.
 * - I5: Cold-start persisted pending names are always reloaded fail-closed as kind="revocation".
 */
export function createCredentialLifecycle(deps: CredentialLifecycleDeps) {
  let opSeq = 0;
  let authGeneration = 0;
  const walletRevocationGen = new Map<string, number>();
  let disposals = new Map<string, PendingDisposalRecord>();

  const syncPending = (): void => {
    deps.onPendingChanged(Array.from(disposals.keys()));
    deps.onStateChanged?.();
  };

  const getWalletRevGen = (name: string): number => walletRevocationGen.get(name) ?? 0;

  const bumpWalletRevGen = (name: string): number => {
    const next = getWalletRevGen(name) + 1;
    walletRevocationGen.set(name, next);
    return next;
  };

  const getAuthGeneration = (): number => authGeneration;

  const snapshotWalletRevocationGens = (names: readonly string[]): ReadonlyMap<string, number> => {
    const snap = new Map<string, number>();
    for (const name of uniqueNames(names)) {
      snap.set(name, getWalletRevGen(name));
    }
    return snap;
  };

  const matchesAuthSnapshot = (
    expectedAuthGen: number,
    expectedRevGens: ReadonlyMap<string, number>,
  ): boolean => {
    if (authGeneration !== expectedAuthGen) return false;
    for (const [name, gen] of expectedRevGens) {
      if (getWalletRevGen(name) !== gen) return false;
    }
    return true;
  };

  const hasPendingDisposals = (): boolean => disposals.size > 0;
  const hasPendingDisposal = (name: string): boolean => disposals.has(name);
  const hasPendingRevocation = (name: string): boolean => disposals.get(name)?.kind === "revocation";
  const pendingNames = (): string[] => Array.from(disposals.keys());

  const snapshotPendingDisposals = (): ReadonlyMap<string, number> => {
    const snap = new Map<string, number>();
    for (const [name, rec] of disposals) {
      snap.set(name, rec.opId);
    }
    return snap;
  };

  const isAuthorized = (name: string, physicallyEnrolled: boolean): boolean => {
    if (!name) return false;
    if (!deps.getGlobalEnabled()) return false;
    if (!physicallyEnrolled) return false;
    return !disposals.has(name);
  };

  const loadPersisted = (names: readonly string[]): void => {
    disposals = new Map();
    authGeneration += 1;
    for (const name of uniqueNames(names)) {
      bumpWalletRevGen(name);
      disposals.set(name, { kind: "revocation", opId: ++opSeq, authGeneration });
    }
    syncPending();
  };

  const stageRevocation = (
    targets: readonly string[],
    options?: { isGlobalDisable?: boolean },
  ): StagedRevocation => {
    const clean = uniqueNames(targets);
    const isGlobalDisable = options?.isGlobalDisable === true;
    const prevGlobal = deps.getGlobalEnabled();
    const prevAuthGen = authGeneration;
    const prevDisposals = new Map<string, PendingDisposalRecord | undefined>();
    const prevRevGens = new Map<string, number | undefined>();
    const alreadyRevoked = new Set<string>();

    for (const name of clean) {
      const existing = disposals.get(name);
      prevDisposals.set(name, existing);
      prevRevGens.set(name, walletRevocationGen.get(name));
      if (existing?.kind === "revocation") {
        alreadyRevoked.add(name);
      }
    }

    if (isGlobalDisable) {
      authGeneration += 1;
      deps.setGlobalEnabled(false);
    }

    const tokens = new Map<string, number>();
    for (const name of clean) {
      bumpWalletRevGen(name);
      const opId = ++opSeq;
      disposals.set(name, { kind: "revocation", opId, authGeneration });
      tokens.set(name, opId);
    }

    syncPending();
    try {
      deps.writePrefsStrict();
    } catch (err) {
      if (isGlobalDisable) {
        deps.setGlobalEnabled(prevGlobal);
        if (authGeneration === prevAuthGen + 1) {
          authGeneration = prevAuthGen;
        }
      }
      for (const [name, opId] of tokens) {
        if (disposals.get(name)?.opId === opId) {
          const prevRec = prevDisposals.get(name);
          if (prevRec === undefined) disposals.delete(name);
          else disposals.set(name, prevRec);
          const prevGen = prevRevGens.get(name);
          if (prevGen === undefined) walletRevocationGen.delete(name);
          else walletRevocationGen.set(name, prevGen);
        }
      }
      syncPending();
      throw err;
    }

    return { tokens, previousDisposals: prevDisposals, alreadyRevoked };
  };

  const commitDeleted = (confirmedTokens: ReadonlyMap<string, number>): void => {
    const removed: Array<[string, PendingDisposalRecord]> = [];
    for (const [name, opId] of confirmedTokens) {
      const cur = disposals.get(name);
      if (cur && cur.opId === opId) {
        disposals.delete(name);
        removed.push([name, cur]);
      }
    }
    syncPending();
    try {
      deps.writePrefsStrict();
    } catch (err) {
      for (const [name, rec] of removed) {
        if (!disposals.has(name)) {
          disposals.set(name, rec);
        }
      }
      syncPending();
      throw err;
    }
  };

  const rollbackUnusedRevocation = (staged: StagedRevocation): void => {
    const removable = new Map<string, number>();
    for (const [name, opId] of staged.tokens) {
      // Only clear if there was NO pre-existing disposal record of ANY kind
      // (neither "revocation", "tentative-enroll", nor "tentative-renew") AND
      // this staged token still owns the live slot.
      if (
        staged.previousDisposals.get(name) === undefined &&
        disposals.get(name)?.opId === opId
      ) {
        removable.set(name, opId);
      }
    }
    if (removable.size > 0) {
      commitDeleted(removable);
    }
  };

  const captureRenewalLease = (
    walletNames: readonly string[],
    isPhysicallyEnrolled: (name: string) => boolean,
  ): RenewalLease => {
    const leaseAuthGen = authGeneration;
    const targets = new Set<string>();
    const walletRevGens = new Map<string, number>();
    if (deps.getGlobalEnabled()) {
      for (const name of uniqueNames(walletNames)) {
        if (isAuthorized(name, isPhysicallyEnrolled(name))) {
          targets.add(name);
          walletRevGens.set(name, getWalletRevGen(name));
        }
      }
    }
    return { authGeneration: leaseAuthGen, targets, walletRevGens };
  };

  const canRenewTarget = (lease: RenewalLease, name: string): boolean => {
    if (!lease.targets.has(name)) return false;
    if (!deps.getGlobalEnabled()) return false;
    if (authGeneration !== lease.authGeneration) return false;
    if (getWalletRevGen(name) !== (lease.walletRevGens.get(name) ?? -1)) return false;
    if (disposals.get(name)?.kind === "revocation") return false;
    return true;
  };

  const stageImplicitRenewal = (
    lease: RenewalLease,
    name: string,
  ): StagedImplicitRenewal | null => {
    if (!canRenewTarget(lease, name)) return null;
    const prev = disposals.get(name);
    const opId = ++opSeq;
    disposals.set(name, { kind: "tentative-renew", opId, authGeneration: lease.authGeneration });
    syncPending();
    try {
      deps.writePrefsStrict();
    } catch (err) {
      if (disposals.get(name)?.opId === opId) {
        if (prev === undefined) disposals.delete(name);
        else disposals.set(name, prev);
      }
      syncPending();
      throw err;
    }
    return { walletName: name, opId, authGeneration: lease.authGeneration };
  };

  const commitImplicitRenewal = (
    lease: RenewalLease,
    token: StagedImplicitRenewal,
  ): boolean => {
    if (!canRenewTarget(lease, token.walletName)) return false;
    const live = disposals.get(token.walletName);
    if (!live || live.kind !== "tentative-renew" || live.opId !== token.opId) {
      return false;
    }
    disposals.delete(token.walletName);
    syncPending();
    try {
      deps.writePrefsStrict();
    } catch (err) {
      if (!disposals.has(token.walletName)) {
        disposals.set(token.walletName, live);
      }
      syncPending();
      throw err;
    }
    return true;
  };

  const markUnpersistedRevocation = (name: string): void => {
    if (!name) return;
    if (disposals.get(name)?.kind !== "revocation") {
      bumpWalletRevGen(name);
      disposals.set(name, { kind: "revocation", opId: ++opSeq, authGeneration });
      syncPending();
    }
    try {
      deps.writePrefsStrict();
    } catch {
      // Native commit may already have succeeded; keep fail-closed in-memory revocation.
    }
  };

  const abortImplicitRenewal = (
    token: StagedImplicitRenewal,
    keysVerifiedDeleted: boolean,
  ): void => {
    const live = disposals.get(token.walletName);
    if (keysVerifiedDeleted) {
      if (live && live.opId === token.opId) {
        try {
          commitDeleted(new Map([[token.walletName, token.opId]]));
        } catch {
          // Prefs save failed during post-commit cleanup: escalate in-memory to
          // revocation so the wallet stays fail-closed without throwing past commit.
          disposals.set(token.walletName, {
            kind: "revocation",
            opId: token.opId,
            authGeneration: token.authGeneration,
          });
          bumpWalletRevGen(token.walletName);
          syncPending();
        }
      }
      return;
    }
    if (!live) {
      bumpWalletRevGen(token.walletName);
      disposals.set(token.walletName, {
        kind: "revocation",
        opId: ++opSeq,
        authGeneration,
      });
      syncPending();
      try {
        deps.writePrefsStrict();
      } catch {
        // Keep fail-closed in-memory revocation.
      }
      return;
    }
    if (live.opId === token.opId || live.kind !== "revocation") {
      disposals.set(token.walletName, {
        kind: "revocation",
        opId: live.opId,
        authGeneration: live.authGeneration,
      });
      bumpWalletRevGen(token.walletName);
      syncPending();
      try {
        deps.writePrefsStrict();
      } catch {
        // Keep fail-closed in-memory revocation.
      }
    }
  };

  const beginExplicitEnroll = (
    targets: readonly string[],
    expected?: AuthSnapshot,
  ): StagedExplicitEnroll => {
    if (expected && !matchesAuthSnapshot(expected.authGen, expected.revGens)) {
      throw securityCodeError("authorization-context-changed");
    }
    const clean = uniqueNames(targets);
    const prevAuthGen = authGeneration;
    const prevDisposals = new Map<string, PendingDisposalRecord | undefined>();
    const priorRevoked = new Set<string>();
    for (const name of clean) {
      const existing = disposals.get(name);
      prevDisposals.set(name, existing);
      if (existing?.kind === "revocation") {
        priorRevoked.add(name);
      }
    }

    const enrollGen = ++authGeneration;
    const tokens = new Map<string, number>();
    for (const name of clean) {
      const opId = ++opSeq;
      disposals.set(name, { kind: "tentative-enroll", opId, authGeneration: enrollGen });
      tokens.set(name, opId);
    }

    syncPending();
    try {
      deps.writePrefsStrict();
    } catch (err) {
      if (authGeneration === enrollGen) {
        authGeneration = prevAuthGen;
      }
      for (const [name, opId] of tokens) {
        if (disposals.get(name)?.opId === opId) {
          const prevRec = prevDisposals.get(name);
          if (prevRec === undefined) disposals.delete(name);
          else disposals.set(name, prevRec);
        }
      }
      syncPending();
      throw err;
    }

    return { authGeneration: enrollGen, tokens, priorRevoked };
  };

  const commitExplicitEnroll = (
    staged: StagedExplicitEnroll,
    options?: { enableGlobal?: boolean },
  ): boolean => {
    if (authGeneration !== staged.authGeneration) return false;
    for (const [name, opId] of staged.tokens) {
      const live = disposals.get(name);
      if (!live || live.kind !== "tentative-enroll" || live.opId !== opId) {
        return false;
      }
    }
    const enableGlobal = options?.enableGlobal !== false;
    const prevGlobal = deps.getGlobalEnabled();
    const removed: Array<[string, PendingDisposalRecord]> = [];
    for (const [name] of staged.tokens) {
      const rec = disposals.get(name);
      if (rec) {
        disposals.delete(name);
        removed.push([name, rec]);
      }
    }
    if (enableGlobal) deps.setGlobalEnabled(true);
    syncPending();
    try {
      deps.writePrefsStrict();
    } catch (err) {
      if (enableGlobal) deps.setGlobalEnabled(prevGlobal);
      for (const [name, rec] of removed) {
        if (!disposals.has(name)) {
          disposals.set(name, rec);
        }
      }
      syncPending();
      throw err;
    }
    return true;
  };

  const abortExplicitEnroll = (
    staged: StagedExplicitEnroll,
    writtenNames: ReadonlySet<string>,
    verifiedDeletedNames: ReadonlySet<string>,
  ): void => {
    const removable = new Map<string, number>();
    let needsNotify = false;
    for (const [name, opId] of staged.tokens) {
      const live = disposals.get(name);
      const mustStayRevoked =
        (writtenNames.has(name) && !verifiedDeletedNames.has(name)) ||
        (staged.priorRevoked.has(name) && !verifiedDeletedNames.has(name));
      if (live && live.opId !== opId) {
        if (live.kind === "revocation") continue;
        if (mustStayRevoked) {
          disposals.set(name, {
            kind: "revocation",
            opId: live.opId,
            authGeneration: live.authGeneration,
          });
          bumpWalletRevGen(name);
          needsNotify = true;
        }
        continue;
      }
      if (!live) {
        if (mustStayRevoked) {
          bumpWalletRevGen(name);
          disposals.set(name, {
            kind: "revocation",
            opId: ++opSeq,
            authGeneration,
          });
          needsNotify = true;
        }
        continue;
      }
      if (mustStayRevoked) {
        disposals.set(name, {
          kind: "revocation",
          opId,
          authGeneration: live.authGeneration,
        });
        bumpWalletRevGen(name);
        needsNotify = true;
      } else {
        removable.set(name, opId);
      }
    }
    if (needsNotify) {
      syncPending();
      try {
        deps.writePrefsStrict();
      } catch {
        // Fail-closed in-memory revocation remains active.
      }
    }
    if (removable.size > 0) {
      try {
        commitDeleted(removable);
      } catch {
        // Durable pending record remains on disk for reconciliation.
      }
    }
  };

  return {
    getAuthGeneration,
    snapshotWalletRevocationGens,
    matchesAuthSnapshot,
    hasPendingDisposals,
    hasPendingDisposal,
    hasPendingRevocation,
    pendingNames,
    snapshotPendingDisposals,
    isAuthorized,
    loadPersisted,
    stageRevocation,
    commitDeleted,
    rollbackUnusedRevocation,
    captureRenewalLease,
    canRenewTarget,
    stageImplicitRenewal,
    commitImplicitRenewal,
    abortImplicitRenewal,
    markUnpersistedRevocation,
    beginExplicitEnroll,
    commitExplicitEnroll,
    abortExplicitEnroll,
  };
}
