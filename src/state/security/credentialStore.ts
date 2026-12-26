import { signal } from "nsh";
import type { FresnicaBridge } from "fresnica/native";
import type { LocalAuth } from "nsh-biometrics";
import { SecureStorage } from "nsh-secure-storage";
import { rustBackend } from "nsh-secure-storage/rust";
import {
  createCredentialLifecycle,
  type AuthSnapshot,
  type RenewalLease,
  type StagedImplicitRenewal,
  type StagedRevocation,
} from "../../core/credentialLifecycle";
import {
  createProtectionMutex,
  DEFAULT_SECURITY_PREFERENCES,
  securityCodeError,
} from "../../core/securityPolicy";
import { authorizeSensitiveSetting } from "../../core/ref/capabilities/application-security/authorizeSensitiveSetting";
import { signerInventory } from "../../core/ref/capabilities/application-security/recoveryManagement";
import {
  reviewedSignerEnrollments,
} from "../../core/ref/capabilities/application-security/systemAuth";
import { t } from "../../i18n";
import type { NetworkId, WalletSummary } from "../../types";
import {
  createNshAccountSignerRepository,
  createNshSecuritySdkPort,
} from "./nshSecurityPorts";

export type LocalAuthLike = Pick<
  LocalAuth,
  "isDeviceSupported" | "canCheckBiometrics" | "authenticate" | "stopAuthentication"
>;
export type SecureStoreLike = Pick<SecureStorage, "read" | "write" | "delete" | "containsKey">;

export interface ReviewedBiometricAttempt {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

export interface BiometricUnlockContext {
  readonly walletName: string;
  readonly unlockKeyB64: string;
  /** Synchronous last-moment lease re-validation for callers before native signing. */
  readonly assertAuthorized: () => void;
}

export interface RotationRenewalOutcome {
  readonly status: "complete" | "partial-recovery-required" | "not-applicable";
  readonly renewed: readonly string[];
  readonly failed: readonly string[];
  readonly skipped: readonly string[];
}

export interface CredentialStoreControllerDeps {
  readonly getBridge: () => FresnicaBridge;
  readonly getLocalAuth: () => LocalAuthLike;
  readonly getReviewedLocalAuth: () => LocalAuthLike;
  readonly getNetwork: () => NetworkId;
  readonly getWallets: () => readonly WalletSummary[];
  readonly getSelectedWallet: () => WalletSummary | null;
  readonly getAppLocked: () => boolean;
  readonly getLifecycle: () => string;
  readonly getScopeEpoch: () => number;
  readonly requiresExistingAppPassphrase: () => boolean;
  readonly protectedSignerVerificationIdentity: () => string;
  readonly writePrefsStrict: () => void;
  readonly setStatusBanner: (msg: string | null) => void;
  readonly logEvent: (category: string, message: string, level?: "info" | "warn" | "error") => void;
}

function sysAuthKeyName(walletName: string): string {
  return `fresnica:sysauth:v2:${walletName}`;
}

function sysAuthReceiptName(walletName: string): string {
  return `fresnica:sysauth-receipt:v1:${walletName}`;
}

function legacySysAuthKeyName(net: NetworkId, walletName: string): string {
  return `fresnica:sysauth:${net}:${walletName}`;
}

export function createCredentialStoreController(deps: CredentialStoreControllerDeps) {
  let _secureStore: SecureStorage | null = null;
  let _secureStoreOverride: SecureStoreLike | null = null;

  const biometricTxSigningEnabled = signal<boolean>(
    DEFAULT_SECURITY_PREFERENCES.biometricTransactionSigning === true,
  );
  const biometricsAvailable = signal<boolean>(false);
  const biometricEnrolledNames = signal<string[]>([]);
  const pendingBiometricRevocations = signal<string[]>([]);
  const lifecycleRevision = signal<number>(0);

  const protectionMutex = createProtectionMutex();
  const nshRepo = createNshAccountSignerRepository({
    getWallets: deps.getWallets,
    getNetwork: deps.getNetwork,
    getBridge: deps.getBridge,
    getScopeEpoch: deps.getScopeEpoch,
    getAuthGeneration: () => lifecycle.getAuthGeneration(),
  });
  const nshSdk = createNshSecuritySdkPort({
    getBridge: deps.getBridge,
    getNetwork: deps.getNetwork,
    getWallets: deps.getWallets,
    getLocalAuth: deps.getLocalAuth,
    getBiometricTxSigningEnabled: () => biometricTxSigningEnabled(),
    isWalletEnrolled: (walletName) => isWalletBiometricEnrolled(walletName),
  });
  const lifecycle = createCredentialLifecycle({
    getGlobalEnabled: () => biometricTxSigningEnabled(),
    setGlobalEnabled: (enabled) => biometricTxSigningEnabled.set(enabled),
    writePrefsStrict: deps.writePrefsStrict,
    onPendingChanged: (names) => pendingBiometricRevocations.set(names),
    onStateChanged: () => lifecycleRevision.set(lifecycleRevision() + 1),
  });

  function getSecureStore(): SecureStoreLike {
    if (_secureStoreOverride) return _secureStoreOverride;
    if (!_secureStore) {
      _secureStore = deps.getBridge().persistent
        ? new SecureStorage({ backend: rustBackend })
        : SecureStorage.memory();
    }
    return _secureStore;
  }

  function setSecureStoreForTest(store: SecureStoreLike | null): void {
    _secureStoreOverride = store;
  }

  function loadPersistedPendingRevocations(names: readonly string[]): void {
    lifecycle.loadPersisted(names);
  }

  async function deleteAndVerifyTargetKeys(target: string): Promise<boolean> {
    const store = getSecureStore();
    const keys = [
      sysAuthReceiptName(target),
      sysAuthKeyName(target),
      legacySysAuthKeyName("testnet", target),
      legacySysAuthKeyName("mainnet", target),
    ];
    let allGone = true;
    for (const key of keys) {
      try {
        if (await store.containsKey({ key })) {
          await store.delete({ key });
        }
        if (await store.containsKey({ key })) {
          allGone = false;
        }
      } catch {
        allGone = false;
      }
    }
    return allGone;
  }

  async function refreshBiometricsCapability(): Promise<void> {
    try {
      const supported = await deps.getLocalAuth().isDeviceSupported();
      biometricsAvailable.set(supported);
    } catch {
      biometricsAvailable.set(false);
    }
  }

  async function refreshBiometricEnrollments(): Promise<void> {
    const net = deps.getNetwork();
    const list = deps.getWallets();
    const enrolled: string[] = [];
    for (const w of list) {
      if (!w.protected) continue;
      try {
        const store = getSecureStore();
        const expected = deps.getBridge().systemAuthSlotId(net, w.name);
        const receipt = await store.read({ key: sysAuthReceiptName(w.name) });
        // Legacy V2 entries have no receipt. Their envelope binding is checked
        // after biometric authorization, never by releasing key material during
        // a passive refresh. A known mismatched receipt is always invalid.
        const valid =
          receipt === expected
            ? await store.containsKey({ key: sysAuthKeyName(w.name) })
            : (!receipt || receipt === `legacy-slot:${expected}`) &&
              ((await store.containsKey({ key: sysAuthKeyName(w.name) })) ||
                (await store.containsKey({ key: legacySysAuthKeyName(net, w.name) })) ||
                (await store.containsKey({
                  key: legacySysAuthKeyName(net === "mainnet" ? "testnet" : "mainnet", w.name),
                })));
        if (valid) enrolled.push(w.name);
      } catch {
        // Ignore secure storage unavailability in restricted contexts
      }
    }
    if (deps.getNetwork() === net && deps.getWallets() === list) {
      biometricEnrolledNames.set(enrolled);
    }
  }

  function isWalletBiometricEnrolled(walletName?: string): boolean {
    const target = walletName ?? deps.getSelectedWallet()?.name;
    if (!target) return false;
    return biometricEnrolledNames().includes(target);
  }

  function canUseBiometricTxSigning(walletName?: string): boolean {
    // Unconditionally track ALL reactive dependencies BEFORE any early return so
    // computed()/effect() callers immediately re-evaluate on durable revocation,
    // enrollment, global toggle, or selection change.
    lifecycleRevision();
    const pending = pendingBiometricRevocations();
    const globalOn = biometricTxSigningEnabled();
    const enrolled = biometricEnrolledNames();
    const target = walletName ?? deps.getSelectedWallet()?.name;
    if (!target) return false;
    const physicallyEnrolled = enrolled.includes(target);
    return (
      globalOn &&
      !pending.includes(target) &&
      lifecycle.isAuthorized(target, physicallyEnrolled)
    );
  }

  function isBiometricTxSigningUnavailable(): boolean {
    lifecycleRevision();
    const enabled = biometricTxSigningEnabled();
    const hasProtected = deps.requiresExistingAppPassphrase();
    const pending = pendingBiometricRevocations();
    const enrolled = biometricEnrolledNames();
    const list = deps.getWallets();
    if (!enabled || !hasProtected) return false;
    if (pending.length > 0) return true;
    return list.some((w) => w.protected && !enrolled.includes(w.name));
  }

  async function enrollTargetsDurable(
    targets: readonly WalletSummary[],
    passcode: string,
    opts?: { enableGlobal?: boolean; expectedSnapshot?: AuthSnapshot },
  ): Promise<void> {
    const names = targets.map((w) => w.name);
    const staged = lifecycle.beginExplicitEnroll(names, opts?.expectedSnapshot);

    const store = getSecureStore();
    const net = deps.getNetwork();
    const bridge = deps.getBridge();
    const written = new Set<string>();

    const compensate = async () => {
      const verifiedDeleted = new Set<string>();
      for (const name of written) {
        if (await deleteAndVerifyTargetKeys(name)) {
          verifiedDeleted.add(name);
        }
      }
      lifecycle.abortExplicitEnroll(staged, written, verifiedDeleted);
      await refreshBiometricEnrollments();
    };

    try {
      for (const w of targets) {
        const raw = bridge.prepareSystemAuthKey(net, w.name, passcode);
        written.add(w.name);
        await store.write({ key: sysAuthKeyName(w.name), value: raw });
        await store.write({ key: sysAuthReceiptName(w.name), value: JSON.parse(raw).slotId });
      }
    } catch (err) {
      await compensate();
      throw err;
    }

    let committed = false;
    try {
      committed = lifecycle.commitExplicitEnroll(staged, {
        enableGlobal: opts?.enableGlobal,
      });
    } catch (err) {
      await compensate();
      throw err;
    }

    if (!committed) {
      await compensate();
      throw securityCodeError("authorization-context-changed");
    }

    await refreshBiometricEnrollments();
  }

  async function revokeTargetsDurableUnlocked(targets: readonly string[]): Promise<void> {
    const cleanTargets = Array.from(new Set(targets.filter((n) => n.length > 0)));
    if (!cleanTargets.length) return;
    const staged = lifecycle.stageRevocation(cleanTargets);

    const confirmedTokens = new Map<string, number>();
    const failed: string[] = [];
    for (const [name, opId] of staged.tokens) {
      if (await deleteAndVerifyTargetKeys(name)) {
        confirmedTokens.set(name, opId);
        deps.logEvent("security", `Revoked system_auth key for ${name}`);
      } else {
        failed.push(name);
      }
    }

    try {
      lifecycle.commitDeleted(confirmedTokens);
    } catch (err) {
      await refreshBiometricEnrollments();
      throw err;
    }
    await refreshBiometricEnrollments();
    if (failed.length > 0) {
      throw securityCodeError("system-auth-revoke-failed");
    }
  }

  async function enrollWalletBiometrics(passcode: string): Promise<void> {
    return protectionMutex.runRegister(async () => {
      const w = deps.getSelectedWallet();
      if (!w) throw new Error(t("wallet.errNoWallet"));
      await enrollTargetsDurable([w], passcode, { enableGlobal: true });
      deps.setStatusBanner(t("wallet.statusBioEnabled", { name: w.name }));
      deps.logEvent("security", `Enrolled system_auth key in SecureStorage for ${w.name}`);
    });
  }

  async function revokeWalletBiometrics(walletName?: string): Promise<void> {
    const target = walletName ?? deps.getSelectedWallet()?.name;
    if (!target) return;
    return protectionMutex.runRegister(async () => {
      await revokeTargetsDurableUnlocked([target]);
    });
  }

  async function reconcilePendingBiometricRevocations(): Promise<string[]> {
    if (!lifecycle.hasPendingDisposals()) return [];
    return protectionMutex.runRegister(async () => {
      const snapshot = lifecycle.snapshotPendingDisposals();
      if (snapshot.size === 0) return [];
      const confirmedTokens = new Map<string, number>();
      for (const [name, opId] of snapshot) {
        if (await deleteAndVerifyTargetKeys(name)) {
          confirmedTokens.set(name, opId);
          deps.logEvent("security", `Reconciled system_auth revocation for ${name}`);
        }
      }
      try {
        lifecycle.commitDeleted(confirmedTokens);
      } catch (err) {
        await refreshBiometricEnrollments();
        throw err;
      }
      await refreshBiometricEnrollments();
      return pendingBiometricRevocations();
    });
  }

  async function setBiometricTxSigningEnabled(next: boolean, passcode?: string): Promise<void> {
    if (deps.getAppLocked() || deps.getLifecycle() !== "active") {
      throw securityCodeError("security-setting-retired");
    }
    const needsPass = deps.requiresExistingAppPassphrase();
    if (next && !needsPass) {
      throw securityCodeError("protected-signer-required");
    }
    const beforeIdentity = deps.protectedSignerVerificationIdentity();
    const beforeProtectedNames = deps
      .getWallets()
      .filter((w) => w.protected)
      .map((w) => w.name);
    const beforeAuthGen = lifecycle.getAuthGeneration();
    const beforeRevGens = lifecycle.snapshotWalletRevocationGens(beforeProtectedNames);

    if (next) {
      // Enable path uses verbatim ref-mobile authorizeSensitiveSetting + reviewedSignerEnrollments.
      if (needsPass) {
        const authAbort = new AbortController();
        // Rust verifyAppPassphrase already verifies ALL protected wallets (verify_all).
        // Scope a single-call memo keyed by (passphrase, signerInventory) so verbatim
        // verifyExistingAppPassphrase runs O(N) Argon2id derivations instead of O(N²).
        // The memo is discarded immediately after this call returns.
        let batchResult: { pass: string; inventory: string; ok: boolean } | null = null;
        const scopedSdk = {
          ...nshSdk,
          async verifyProtectedSignerPassphrase(input: Parameters<typeof nshSdk.verifyProtectedSignerPassphrase>[0]) {
            const inv = signerInventory(nshRepo.listSigners());
            if (batchResult && batchResult.pass === input.appPassphrase && batchResult.inventory === inv) {
              return batchResult.ok;
            }
            const ok = await nshSdk.verifyProtectedSignerPassphrase(input);
            batchResult = { pass: input.appPassphrase, inventory: inv, ok };
            return ok;
          },
        };
        await authorizeSensitiveSetting({ sdk: scopedSdk, repository: nshRepo }, passcode ?? "", authAbort.signal);
        if (deps.getAppLocked() || deps.getLifecycle() !== "active") {
          throw securityCodeError("security-setting-retired");
        }
        if (
          deps.protectedSignerVerificationIdentity() !== beforeIdentity ||
          !lifecycle.matchesAuthSnapshot(beforeAuthGen, beforeRevGens)
        ) {
          throw securityCodeError("authorization-context-changed");
        }
      }
      if (!(await deps.getLocalAuth().canCheckBiometrics())) {
        throw securityCodeError("session-auth-unavailable");
      }
      const ok = await deps.getLocalAuth().authenticate({
        localizedReason: t("settings.bioTxSigning"),
        options: {
          biometricOnly: true,
          biometricStrength: "strong",
          sensitiveTransaction: true,
          cancelTitle: t("common.cancel"),
          negativeButton: t("common.cancel"),
        },
      });
      if (!ok) {
        throw securityCodeError("user-cancel");
      }
      if (deps.getAppLocked() || deps.getLifecycle() !== "active") {
        throw securityCodeError("security-setting-retired");
      }
      if (
        deps.protectedSignerVerificationIdentity() !== beforeIdentity ||
        !lifecycle.matchesAuthSnapshot(beforeAuthGen, beforeRevGens)
      ) {
        throw securityCodeError("authorization-context-changed");
      }
      const enrollments = reviewedSignerEnrollments(nshRepo);
      const enrolledKeys = new Set(enrollments.map((e) => e.expectedSignerPublicKey));
      const protectedList = deps
        .getWallets()
        .filter((w) => w.protected && enrolledKeys.has(w.address));
      if (!protectedList.length || !passcode) {
        throw securityCodeError("protected-signer-required");
      }
      await protectionMutex.runRegister(async () => {
        if (
          deps.protectedSignerVerificationIdentity() !== beforeIdentity ||
          !lifecycle.matchesAuthSnapshot(beforeAuthGen, beforeRevGens)
        ) {
          throw securityCodeError("authorization-context-changed");
        }
        await enrollTargetsDurable(protectedList, passcode, {
          enableGlobal: true,
          expectedSnapshot: { authGen: beforeAuthGen, revGens: beforeRevGens },
        });
      });
      deps.logEvent(
        "security",
        `Biometric tx signing -> true (${protectedList.length} signers enrolled)`,
      );
      return;
    }

    // Disable path keeps synchronous passphrase verification right before durable global disable
    // so zero extra microtask yields appear before revocation commits to disk.
    if (needsPass) {
      if (!passcode || !deps.getBridge().verifyAppPassphrase(passcode)) {
        throw securityCodeError("invalid-passcode");
      }
      if (deps.getAppLocked() || deps.getLifecycle() !== "active") {
        throw securityCodeError("security-setting-retired");
      }
      if (
        deps.protectedSignerVerificationIdentity() !== beforeIdentity ||
        !lifecycle.matchesAuthSnapshot(beforeAuthGen, beforeRevGens)
      ) {
        throw securityCodeError("authorization-context-changed");
      }
    }

    // Disable path: atomically persist feature-off + authGeneration bump + durable pending revocations
    // BEFORE acquiring protectionMutex, so disable intent dominates any concurrent rotation.
    const targets = Array.from(
      new Set([
        ...deps.getWallets().filter((w) => w.protected).map((w) => w.name),
        ...biometricEnrolledNames(),
        ...pendingBiometricRevocations(),
      ]),
    );
    lifecycle.stageRevocation(targets, { isGlobalDisable: true });

    const remaining = await reconcilePendingBiometricRevocations();
    if (remaining.length > 0) {
      deps.logEvent(
        "security",
        `Biometric tx signing disabled; pending revocation remains for: ${remaining.join(", ")}`,
        "warn",
      );
      throw securityCodeError("system-auth-revoke-failed");
    }
    deps.logEvent("security", "Biometric tx signing -> false (all credentials revoked and verified)");
  }

  async function releaseBiometricUnlockKeyUnlocked(
    reason: string,
    reviewAttempt?: ReviewedBiometricAttempt,
    strongBiometricsOnly = true,
  ): Promise<BiometricUnlockContext> {
    const w = deps.getSelectedWallet();
    if (!w) throw new Error(t("wallet.errNoWallet"));
    const net = deps.getNetwork();
    const epoch = deps.getScopeEpoch();
    const initialAuthGen = lifecycle.getAuthGeneration();
    const initialRevGens = lifecycle.snapshotWalletRevocationGens([w.name]);
    const expectedSlotId = deps.getBridge().systemAuthSlotId(net, w.name);

    const assertAuthorized = () => {
      if (
        !canUseBiometricTxSigning(w.name) ||
        !lifecycle.matchesAuthSnapshot(initialAuthGen, initialRevGens)
      ) {
        throw new Error(t("wallet.errBioDisabled"));
      }
      if (
        epoch !== deps.getScopeEpoch() ||
        deps.getLifecycle() === "background" ||
        deps.getAppLocked() ||
        deps.getNetwork() !== net ||
        deps.getSelectedWallet()?.name !== w.name ||
        deps.getSelectedWallet()?.address !== w.address
      ) {
        throw new Error(t("wallet.errBioCancelled"));
      }
      if (deps.getBridge().systemAuthSlotId(net, w.name) !== expectedSlotId) {
        const error = new Error(t("wallet.errBioNotEnrolled"));
        if (reviewAttempt) throw Object.assign(error, { code: "ERR_BIOMETRICS_NOT_ENROLLED" });
        throw error;
      }
      if (reviewAttempt && (reviewAttempt.signal.aborted || !reviewAttempt.isCurrent())) {
        throw new Error(t("wallet.errBioCancelled"));
      }
    };

    assertAuthorized();
    const auth = reviewAttempt ? deps.getReviewedLocalAuth() : deps.getLocalAuth();
    const request = auth.authenticate({
      localizedReason: reason,
      options:
        reviewAttempt && strongBiometricsOnly
          ? { biometricOnly: true, biometricStrength: "strong", sensitiveTransaction: true }
          : { sensitiveTransaction: true },
    });
    const cancel = () => {
      void auth.stopAuthentication().catch(() => undefined);
    };
    reviewAttempt?.signal.addEventListener("abort", cancel, { once: true });
    let ok: boolean;
    try {
      ok = await request;
    } finally {
      reviewAttempt?.signal.removeEventListener("abort", cancel);
    }
    if (!ok) {
      const error = new Error(t("wallet.errBioCancelled"));
      if (reviewAttempt) throw Object.assign(error, { code: "ERR_BIOMETRICS_CANCELLED" });
      throw error;
    }
    assertAuthorized();
    const store = getSecureStore();
    let stored = await store.read({ key: sysAuthKeyName(w.name) });
    if (!stored) {
      stored = await store.read({ key: legacySysAuthKeyName(net, w.name) });
    }
    if (!stored) {
      stored = await store.read({
        key: legacySysAuthKeyName(net === "mainnet" ? "testnet" : "mainnet", w.name),
      });
    }
    assertAuthorized();
    if (!stored) {
      const error = new Error(t("wallet.errBioNotEnrolled"));
      if (reviewAttempt) throw Object.assign(error, { code: "ERR_BIOMETRICS_NOT_ENROLLED" });
      throw error;
    }
    const { slotId, unlockKeyB64 } = JSON.parse(stored) as {
      slotId: string;
      unlockKeyB64: string;
    };
    if (slotId !== expectedSlotId) {
      const error = new Error(t("wallet.errBioNotEnrolled"));
      if (reviewAttempt) throw Object.assign(error, { code: "ERR_BIOMETRICS_NOT_ENROLLED" });
      throw error;
    }
    // Only after user authorization and native envelope binding.
    await store.write({ key: sysAuthKeyName(w.name), value: stored });
    assertAuthorized();
    await store.write({ key: sysAuthReceiptName(w.name), value: slotId });
    assertAuthorized();
    return { walletName: w.name, unlockKeyB64, assertAuthorized };
  }

  async function withBiometricUnlockKey<T>(
    reason: string,
    operation: (ctx: BiometricUnlockContext) => Promise<T> | T,
    reviewAttempt?: ReviewedBiometricAttempt,
    strongBiometricsOnly = true,
  ): Promise<T> {
    return protectionMutex.runBiometricSign(async () => {
      const ctx = await releaseBiometricUnlockKeyUnlocked(
        reason,
        reviewAttempt,
        strongBiometricsOnly,
      );
      // Final synchronous handoff gate: ZERO await/microtask between this check
      // and invoking operation(ctx). Blocks any disable/revocation/lock/slot change
      // that settled on a microtask after release resolved.
      ctx.assertAuthorized();
      return await operation(ctx);
    });
  }

  function isProtectionExclusiveBlocked(): boolean {
    return protectionMutex.isBusy() || protectionMutex.isAuthenticating();
  }

  function runProtectionExclusive<T>(work: () => Promise<T>): Promise<T> {
    return protectionMutex.runExclusive(work);
  }

  function captureRotationRenewalLease(inventory: readonly WalletSummary[]): RenewalLease {
    return lifecycle.captureRenewalLease(
      inventory.map((w) => w.name),
      isWalletBiometricEnrolled,
    );
  }

  async function prepareLegacyReceiptsBeforeRotation(
    lease: RenewalLease,
    inventory: readonly WalletSummary[],
    net: NetworkId,
  ): Promise<void> {
    const bridge = deps.getBridge();
    const beforeStore = getSecureStore();
    for (const w of inventory) {
      if (!lifecycle.canRenewTarget(lease, w.name)) continue;
      const receipt = await beforeStore.read({ key: sysAuthReceiptName(w.name) });
      if (!lifecycle.canRenewTarget(lease, w.name)) continue;
      if (!receipt) {
        const oldSlot = bridge.systemAuthSlotId(net, w.name);
        await beforeStore.write({
          key: sysAuthReceiptName(w.name),
          value: `legacy-slot:${oldSlot}`,
        });
      }
    }
  }

  async function renewEnrolledAfterRotation(
    lease: RenewalLease,
    inventory: readonly WalletSummary[],
    net: NetworkId,
    nextPassphrase: string,
    isWalletUnchanged: (w: WalletSummary) => boolean,
  ): Promise<RotationRenewalOutcome> {
    const bridge = deps.getBridge();
    const renewed: string[] = [];
    const failed: string[] = [];
    const skipped: string[] = [];
    for (const w of inventory) {
      if (!lease.targets.has(w.name)) continue;
      if (!isWalletUnchanged(w)) {
        skipped.push(w.name);
        continue;
      }
      let staged: StagedImplicitRenewal | null = null;
      try {
        staged = lifecycle.stageImplicitRenewal(lease, w.name);
        if (!staged) {
          // Explicit revocation or global disable dominates implicit renewal.
          skipped.push(w.name);
          continue;
        }
        const raw = bridge.prepareSystemAuthKey(net, w.name, nextPassphrase);
        const store = getSecureStore();
        await store.write({ key: sysAuthKeyName(w.name), value: raw });
        await store.write({ key: sysAuthReceiptName(w.name), value: JSON.parse(raw).slotId });
        if (!isWalletUnchanged(w)) {
          const deleted = await deleteAndVerifyTargetKeys(w.name);
          lifecycle.abortImplicitRenewal(staged, deleted);
          skipped.push(w.name);
          continue;
        }
        if (lifecycle.canRenewTarget(lease, w.name)) {
          for (const old of ["testnet", "mainnet"] as const) {
            if (await store.containsKey({ key: legacySysAuthKeyName(old, w.name) })) {
              await store.delete({ key: legacySysAuthKeyName(old, w.name) });
            }
          }
        }
        const committed = lifecycle.commitImplicitRenewal(lease, staged);
        if (!committed) {
          // Concurrent revocation or global disable arrived mid-write.
          // Best-effort cleanup of newly written keys without touching the revocation record.
          await deleteAndVerifyTargetKeys(w.name);
          skipped.push(w.name);
          continue;
        }
        renewed.push(w.name);
      } catch {
        const deleted = await deleteAndVerifyTargetKeys(w.name);
        if (staged) {
          lifecycle.abortImplicitRenewal(staged, deleted);
        } else if (!deleted) {
          lifecycle.markUnpersistedRevocation(w.name);
        }
        failed.push(w.name);
        deps.logEvent(
          "security",
          `Post-rotation biometric renewal failed for ${w.name}; re-registration required`,
          "warn",
        );
      }
    }
    const status: RotationRenewalOutcome["status"] =
      failed.length > 0
        ? "partial-recovery-required"
        : renewed.length > 0
          ? "complete"
          : "not-applicable";
    return { status, renewed, failed, skipped };
  }

  function stageAccountMutationRevocation(walletName: string): StagedRevocation {
    return lifecycle.stageRevocation([walletName]);
  }

  function rollbackAccountMutationRevocation(staged: StagedRevocation): void {
    try {
      lifecycle.rollbackUnusedRevocation(staged);
    } catch {
      // Leave durable pending intent if rollback persistence fails.
    }
  }

  async function hasPhysicalBiometricSlot(walletName: string): Promise<boolean> {
    if (!walletName) return false;
    const store = getSecureStore();
    const keys = [
      sysAuthKeyName(walletName),
      sysAuthReceiptName(walletName),
      legacySysAuthKeyName("mainnet", walletName),
      legacySysAuthKeyName("testnet", walletName),
    ];
    for (const key of keys) {
      try {
        if (await store.containsKey({ key })) return true;
      } catch {
        // Fail closed when secure store cannot confirm absence.
        return true;
      }
    }
    return false;
  }

  async function revokeSingleWalletSignerInsideExclusive(walletName: string): Promise<boolean> {
    if (!walletName) return true;
    await revokeTargetsDurableUnlocked([walletName]);
    await refreshBiometricEnrollments();
    return !(await hasPhysicalBiometricSlot(walletName));
  }

  return {
    biometricTxSigningEnabled,
    biometricsAvailable,
    biometricEnrolledNames,
    pendingBiometricRevocations,
    setSecureStoreForTest,
    loadPersistedPendingRevocations,
    getAuthGeneration: () => lifecycle.getAuthGeneration(),
    refreshBiometricsCapability,
    refreshBiometricEnrollments,
    isWalletBiometricEnrolled,
    canUseBiometricTxSigning,
    isBiometricTxSigningUnavailable,
    enrollWalletBiometrics,
    revokeWalletBiometrics,
    reconcilePendingBiometricRevocations,
    setBiometricTxSigningEnabled,
    withBiometricUnlockKey,
    isProtectionExclusiveBlocked,
    runProtectionExclusive,
    captureRotationRenewalLease,
    prepareLegacyReceiptsBeforeRotation,
    renewEnrolledAfterRotation,
    stageAccountMutationRevocation,
    rollbackAccountMutationRevocation,
    hasPhysicalBiometricSlot,
    revokeSingleWalletSignerInsideExclusive,
  };
}
