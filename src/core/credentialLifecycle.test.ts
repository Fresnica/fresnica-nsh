import { expect, test } from "nsh/test";
import { createCredentialLifecycle } from "./credentialLifecycle";
import { securityCodeError } from "./securityPolicy";

function makeHarness(initialGlobal = true) {
  let globalEnabled = initialGlobal;
  let pending: string[] = [];
  let failWrites = false;
  let writeCount = 0;

  const lifecycle = createCredentialLifecycle({
    getGlobalEnabled: () => globalEnabled,
    setGlobalEnabled: (v) => {
      globalEnabled = v;
    },
    writePrefsStrict: () => {
      if (failWrites) throw securityCodeError("security-preferences-save-failed");
      writeCount += 1;
    },
    onPendingChanged: (names) => {
      pending = [...names];
    },
  });

  return {
    lifecycle,
    getGlobal: () => globalEnabled,
    setGlobal: (v: boolean) => {
      globalEnabled = v;
    },
    getPending: () => pending,
    getWriteCount: () => writeCount,
    setFailWrites: (v: boolean) => {
      failWrites = v;
    },
  };
}

test("CredentialLifecycle: single-wallet revocation excludes revoked wallet from renewal lease while sibling stays eligible", () => {
  const h = makeHarness(true);
  const lc = h.lifecycle;

  expect(lc.isAuthorized("Revoked", true)).toBe(true);
  expect(lc.isAuthorized("Healthy", true)).toBe(true);

  const rev = lc.stageRevocation(["Revoked"]);
  const revOpId = rev.tokens.get("Revoked")!;
  expect(lc.hasPendingRevocation("Revoked")).toBe(true);
  expect(lc.isAuthorized("Revoked", true)).toBe(false);
  expect(lc.isAuthorized("Healthy", true)).toBe(true);

  const lease = lc.captureRenewalLease(["Revoked", "Healthy"], () => true);
  expect(lease.targets.has("Revoked")).toBe(false);
  expect(lease.targets.has("Healthy")).toBe(true);

  const beforeWrites = h.getWriteCount();
  expect(lc.stageImplicitRenewal(lease, "Revoked")).toBeNull();
  expect(h.getWriteCount()).toBe(beforeWrites);
  expect(lc.snapshotPendingDisposals().get("Revoked")).toBe(revOpId);

  const healthyToken = lc.stageImplicitRenewal(lease, "Healthy");
  expect(healthyToken).not.toBeNull();
  expect(lc.commitImplicitRenewal(lease, healthyToken!)).toBe(true);
  expect(h.getPending()).toEqual(["Revoked"]);
});

test("CredentialLifecycle: global disable invalidates renewal lease and produces empty targets", () => {
  const h = makeHarness(true);
  const lc = h.lifecycle;
  const genBefore = lc.getAuthGeneration();

  lc.stageRevocation(["A", "B"], { isGlobalDisable: true });
  expect(h.getGlobal()).toBe(false);
  expect(lc.getAuthGeneration()).toBe(genBefore + 1);
  expect(lc.isAuthorized("A", true)).toBe(false);
  expect(lc.captureRenewalLease(["A", "B"], () => true).targets.size).toBe(0);
});

test("CredentialLifecycle: concurrent global disable after lease capture prevents stageImplicitRenewal", () => {
  const h = makeHarness(true);
  const lc = h.lifecycle;

  const lease = lc.captureRenewalLease(["WalletA"], () => true);
  expect(lease.targets.has("WalletA")).toBe(true);

  lc.stageRevocation(["WalletA"], { isGlobalDisable: true });
  expect(lc.canRenewTarget(lease, "WalletA")).toBe(false);
  expect(lc.stageImplicitRenewal(lease, "WalletA")).toBeNull();
  expect(lc.hasPendingRevocation("WalletA")).toBe(true);
  expect(h.getGlobal()).toBe(false);
});

test("CredentialLifecycle: concurrent single-wallet revocation mid-renewal prevents commitImplicitRenewal and preserves revocation", () => {
  const h = makeHarness(true);
  const lc = h.lifecycle;

  const lease = lc.captureRenewalLease(["WalletA"], () => true);
  const token = lc.stageImplicitRenewal(lease, "WalletA")!;
  expect(token).not.toBeNull();

  // Simulate user revocation landing after stageImplicitRenewal wrote the tentative marker.
  const rev = lc.stageRevocation(["WalletA"]);
  const revOpId = rev.tokens.get("WalletA")!;
  expect(revOpId).toBeGreaterThan(token.opId);

  expect(lc.commitImplicitRenewal(lease, token)).toBe(false);
  expect(lc.snapshotPendingDisposals().get("WalletA")).toBe(revOpId);
  expect(lc.hasPendingRevocation("WalletA")).toBe(true);

  // Even aborting the superseded renewal with keysVerifiedDeleted=true must NOT clear the newer revocation.
  lc.abortImplicitRenewal(token, true);
  expect(lc.snapshotPendingDisposals().get("WalletA")).toBe(revOpId);
  expect(h.getPending()).toEqual(["WalletA"]);
});

test("CredentialLifecycle: abortImplicitRenewal with failed delete escalates to revocation and blocks future renewal", () => {
  const h = makeHarness(true);
  const lc = h.lifecycle;

  const lease = lc.captureRenewalLease(["WalletA"], () => true);
  const token = lc.stageImplicitRenewal(lease, "WalletA")!;
  lc.abortImplicitRenewal(token, false);

  expect(lc.hasPendingRevocation("WalletA")).toBe(true);
  expect(lc.canRenewTarget(lease, "WalletA")).toBe(false);
  const nextLease = lc.captureRenewalLease(["WalletA"], () => true);
  expect(nextLease.targets.has("WalletA")).toBe(false);
});

test("CredentialLifecycle: explicit enroll succeeds under fresh generation, rejects stale snapshot, and aborts if superseded", () => {
  const h = makeHarness(false);
  const lc = h.lifecycle;

  lc.stageRevocation(["WalletA"]);
  const authGen = lc.getAuthGeneration();
  const revGens = lc.snapshotWalletRevocationGens(["WalletA"]);

  // Explicit enroll after prior revocation succeeds cleanly.
  const staged = lc.beginExplicitEnroll(["WalletA"], { authGen, revGens });
  expect(staged.priorRevoked.has("WalletA")).toBe(true);
  expect(lc.commitExplicitEnroll(staged)).toBe(true);
  expect(h.getGlobal()).toBe(true);
  expect(h.getPending()).toEqual([]);

  // Concurrent revocation during biometric prompt invalidates snapshot.
  const beforeAuthGen = lc.getAuthGeneration();
  const beforeRevGens = lc.snapshotWalletRevocationGens(["WalletA"]);
  lc.stageRevocation(["WalletA"]);
  expect(() =>
    lc.beginExplicitEnroll(["WalletA"], { authGen: beforeAuthGen, revGens: beforeRevGens }),
  ).toThrow("authorization-context-changed");

  // Concurrent revocation mid-enroll prevents commitExplicitEnroll from enabling global or clearing revocation.
  h.setGlobal(false);
  const s2 = lc.beginExplicitEnroll(["WalletA"]);
  const concurrentRev = lc.stageRevocation(["WalletA"]);
  expect(lc.commitExplicitEnroll(s2)).toBe(false);
  expect(h.getGlobal()).toBe(false);
  expect(lc.snapshotPendingDisposals().get("WalletA")).toBe(concurrentRev.tokens.get("WalletA"));
});

test("CredentialLifecycle: partial multi-wallet abortExplicitEnroll escalates undeleted and restores priorRevoked", () => {
  const h = makeHarness(false);
  const lc = h.lifecycle;

  // B was already revoked before explicit enroll starts.
  lc.stageRevocation(["B"]);
  const staged = lc.beginExplicitEnroll(["A", "B", "C"]);
  expect(staged.priorRevoked.has("B")).toBe(true);
  expect(staged.priorRevoked.has("A")).toBe(false);

  // A was written but delete failed -> must escalate to revocation.
  // B was not written, but was priorRevoked -> must stay revocation.
  // C was not written and not priorRevoked -> cleanly cleared.
  lc.abortExplicitEnroll(staged, new Set(["A"]), new Set());

  expect(lc.hasPendingRevocation("A")).toBe(true);
  expect(lc.hasPendingRevocation("B")).toBe(true);
  expect(lc.hasPendingDisposal("C")).toBe(false);
  expect(lc.captureRenewalLease(["A", "B", "C"], () => true).targets.size).toBe(0);
});

test("CredentialLifecycle: rollbackUnusedRevocation preserves prior revocation and superseded concurrent opId", () => {
  const h = makeHarness(true);
  const lc = h.lifecycle;

  // Pre-existing revocation must survive rollback.
  const first = lc.stageRevocation(["Prior"]);
  const second = lc.stageRevocation(["Prior"]);
  expect(second.alreadyRevoked.has("Prior")).toBe(true);
  lc.rollbackUnusedRevocation(second);
  expect(lc.hasPendingRevocation("Prior")).toBe(true);
  expect(lc.snapshotPendingDisposals().get("Prior")).toBe(second.tokens.get("Prior"));
  expect(second.tokens.get("Prior")).not.toBe(first.tokens.get("Prior"));

  // Superseded opId must survive rollback of older staged revocation.
  const oldMut = lc.stageRevocation(["Race"]);
  const newerRev = lc.stageRevocation(["Race"]);
  lc.rollbackUnusedRevocation(oldMut);
  expect(lc.snapshotPendingDisposals().get("Race")).toBe(newerRev.tokens.get("Race"));

  // Fresh un-superseded revocation clears cleanly on rollback.
  const fresh = lc.stageRevocation(["Fresh"]);
  lc.rollbackUnusedRevocation(fresh);
  expect(lc.hasPendingDisposal("Fresh")).toBe(false);
});

test("CredentialLifecycle: writePrefsStrict failure rolls back every transition and loadPersisted is fail-closed", () => {
  const h = makeHarness(true);
  const lc = h.lifecycle;

  const lease = lc.captureRenewalLease(["W"], () => true);

  // stageRevocation (global disable) rollback
  h.setFailWrites(true);
  const gen0 = lc.getAuthGeneration();
  expect(() => lc.stageRevocation(["W"], { isGlobalDisable: true })).toThrow("security-preferences-save-failed");
  expect(h.getGlobal()).toBe(true);
  expect(lc.getAuthGeneration()).toBe(gen0);
  expect(h.getPending()).toEqual([]);

  // stageImplicitRenewal rollback
  expect(() => lc.stageImplicitRenewal(lease, "W")).toThrow("security-preferences-save-failed");
  expect(h.getPending()).toEqual([]);

  // commitImplicitRenewal rollback
  h.setFailWrites(false);
  const renewTok = lc.stageImplicitRenewal(lease, "W")!;
  h.setFailWrites(true);
  expect(() => lc.commitImplicitRenewal(lease, renewTok)).toThrow("security-preferences-save-failed");
  expect(lc.hasPendingDisposal("W")).toBe(true);
  h.setFailWrites(false);
  expect(lc.commitImplicitRenewal(lease, renewTok)).toBe(true);
  expect(h.getPending()).toEqual([]);

  // beginExplicitEnroll rollback
  h.setFailWrites(true);
  const genBeforeEnroll = lc.getAuthGeneration();
  expect(() => lc.beginExplicitEnroll(["W"])).toThrow("security-preferences-save-failed");
  expect(lc.getAuthGeneration()).toBe(genBeforeEnroll);
  expect(h.getPending()).toEqual([]);

  // commitExplicitEnroll rollback
  h.setFailWrites(false);
  h.setGlobal(false);
  const enrollTok = lc.beginExplicitEnroll(["W"]);
  h.setFailWrites(true);
  expect(() => lc.commitExplicitEnroll(enrollTok)).toThrow("security-preferences-save-failed");
  expect(h.getGlobal()).toBe(false);
  expect(lc.hasPendingDisposal("W")).toBe(true);
  h.setFailWrites(false);
  expect(lc.commitExplicitEnroll(enrollTok)).toBe(true);
  expect(h.getGlobal()).toBe(true);
  expect(h.getPending()).toEqual([]);

  // commitDeleted rollback
  const rev = lc.stageRevocation(["W"]);
  h.setFailWrites(true);
  expect(() => lc.commitDeleted(rev.tokens)).toThrow("security-preferences-save-failed");
  expect(lc.hasPendingRevocation("W")).toBe(true);
  h.setFailWrites(false);

  // loadPersisted reloads entries fail-closed as kind="revocation"
  lc.loadPersisted(["ColdA", "ColdB"]);
  expect(lc.hasPendingRevocation("ColdA")).toBe(true);
  expect(lc.hasPendingRevocation("ColdB")).toBe(true);
  expect(lc.isAuthorized("ColdA", true)).toBe(false);
  expect(lc.captureRenewalLease(["ColdA", "ColdB"], () => true).targets.size).toBe(0);
});

test("CredentialLifecycle R6: rollbackUnusedRevocation preserves prior tentative-enroll and tentative-renew ownership", () => {
  const h = makeHarness(true);
  const lc = h.lifecycle;

  // Case 1: prior tentative-enroll holding an earlier revocation must stay revoked on aborted account mutation.
  lc.stageRevocation(["EnrollTarget"]);
  const enroll = lc.beginExplicitEnroll(["EnrollTarget"]);
  const mutDuringEnroll = lc.stageRevocation(["EnrollTarget"]);
  expect(mutDuringEnroll.previousDisposals.get("EnrollTarget")?.kind).toBe("tentative-enroll");
  lc.rollbackUnusedRevocation(mutDuringEnroll);
  expect(lc.hasPendingRevocation("EnrollTarget")).toBe(true);
  expect(lc.isAuthorized("EnrollTarget", true)).toBe(false);
  expect(lc.commitExplicitEnroll(enroll)).toBe(false);
  expect(lc.hasPendingRevocation("EnrollTarget")).toBe(true);

  // Case 2: prior tentative-renew must stay revoked on aborted account mutation.
  const lease = lc.captureRenewalLease(["RenewTarget"], () => true);
  const renew = lc.stageImplicitRenewal(lease, "RenewTarget")!;
  const mutDuringRenew = lc.stageRevocation(["RenewTarget"]);
  expect(mutDuringRenew.previousDisposals.get("RenewTarget")?.kind).toBe("tentative-renew");
  lc.rollbackUnusedRevocation(mutDuringRenew);
  expect(lc.hasPendingRevocation("RenewTarget")).toBe(true);
  expect(lc.isAuthorized("RenewTarget", true)).toBe(false);
  expect(lc.commitImplicitRenewal(lease, renew)).toBe(false);
  expect(lc.hasPendingRevocation("RenewTarget")).toBe(true);
});

test("CredentialLifecycle R6: abortExplicitEnroll defense-in-depth recovers missing live entry for undeleted or priorRevoked wallets", () => {
  const h = makeHarness(false);
  const lc = h.lifecycle;

  lc.stageRevocation(["MissingTarget"]);
  const staged = lc.beginExplicitEnroll(["MissingTarget"]);
  // Simulate external deletion wiping the live slot before abortExplicitEnroll runs.
  lc.commitDeleted(staged.tokens);
  expect(lc.hasPendingDisposal("MissingTarget")).toBe(false);

  lc.abortExplicitEnroll(staged, new Set(["MissingTarget"]), new Set());
  expect(lc.hasPendingRevocation("MissingTarget")).toBe(true);
  expect(lc.isAuthorized("MissingTarget", true)).toBe(false);
});

test("CredentialLifecycle R6: abortImplicitRenewal and markUnpersistedRevocation never throw and keep fail-closed state on prefs failure", () => {
  let stateChanges = 0;
  let globalEnabled = true;
  let pending: string[] = [];
  let failWrites = false;
  const lc = createCredentialLifecycle({
    getGlobalEnabled: () => globalEnabled,
    setGlobalEnabled: (v) => { globalEnabled = v; },
    writePrefsStrict: () => {
      if (failWrites) throw securityCodeError("security-preferences-save-failed");
    },
    onPendingChanged: (names) => { pending = [...names]; },
    onStateChanged: () => { stateChanges += 1; },
  });

  const lease = lc.captureRenewalLease(["W1", "W2"], () => true);
  const before = stateChanges;
  const tok = lc.stageImplicitRenewal(lease, "W1")!;
  expect(stateChanges).toBeGreaterThan(before);

  // Even when writePrefsStrict fails AND keys were deleted, abortImplicitRenewal never throws and escalates fail-closed.
  failWrites = true;
  expect(() => lc.abortImplicitRenewal(tok, true)).not.toThrow();
  expect(lc.hasPendingRevocation("W1")).toBe(true);
  expect(pending).toContain("W1");
  expect(lc.isAuthorized("W1", true)).toBe(false);

  // markUnpersistedRevocation never throws and fires onStateChanged.
  const beforeMark = stateChanges;
  expect(() => lc.markUnpersistedRevocation("W2")).not.toThrow();
  expect(stateChanges).toBeGreaterThan(beforeMark);
  expect(lc.hasPendingRevocation("W2")).toBe(true);
  expect(lc.isAuthorized("W2", true)).toBe(false);
});
