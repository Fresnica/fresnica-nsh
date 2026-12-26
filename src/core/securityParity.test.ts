import { expect, test } from "nsh/test";
import { SecureStorage } from "nsh-secure-storage";
import type { FresnicaBridge } from "fresnica/native";
import { createCredentialStoreController } from "../state/security/credentialStore";
import type { WalletSummary } from "../types";
import {
  ALLOWED_AUTO_LOCK_TIMEOUT_SEC,
  createProtectionMutex,
  DEFAULT_SECURITY_PREFERENCES,
  isAllowedAutoLockTimeoutSec,
  recoveryExportText,
  securityCodeError,
} from "./securityPolicy";
import {
  beginSystemAuthDisable,
  cancelSystemAuthDisable,
  completeSystemAuthDisable,
  failSystemAuthDisable,
  requestSystemAuthDisable,
  SYSTEM_AUTH_DISABLE_IDLE,
} from "./ref/systemAuthDisableFlow";
import {
  assertNewProtectionPassphrase,
  assessNewProtectionPassphrase,
  NEW_PROTECTION_PASSPHRASE_MIN_UNICODE_SCALARS,
} from "./ref/newPassphrasePolicy";
import {
  addWatchOnlyWallet,
  appLockEnabled,
  autoLockTimeoutSec,
  biometricTxSigningEnabled,
  bootstrapWallet,
  canLockSession,
  canUseBiometricTxSigning,
  createProtectedWallet,
  finishVerifiedBackup,
  getBridge,
  network,
  detachWalletSigner,
  removeSelectedWallet,
  reprotectWalletPasscode,
  resumeAppFromBackground,
  signExternalXdrWithBiometrics,
  signSep53WithBiometrics,
  developerMode,
  isBiometricTxSigningUnavailable,
  isWalletBiometricEnrolled,
  pendingBiometricRevocations,
  protectedSignerVerificationIdentity,
  protectionErrorText,
  revokeWalletBiometrics,
  reconcilePendingBiometricRevocations,
  refreshBiometricEnrollments,
  saveGeneratedWallet,
  screenCaptureProtectionApplied,
  screenCaptureWindowState,
  screenCaptureProtectionEnabled,
  selectWallet,
  setAppLockEnabled,
  setAutoLockTimeoutSec,
  setBiometricTxSigningEnabled,
  setDeveloperMode,
  setLocalAuthForTest,
  setPrefsWriterForTest,
  setScreenCaptureNativeAdapterForTest,
  setScreenCaptureProtection,
  setSecureStoreForTest,
  wallets,
} from "../state/wallet";

const ANDROID_CAPTURE_CAPS = {
  platform: "android",
  screenCaptureSupported: true,
  sensitiveClipboardSupported: true,
};

function makeLocalAuthStub(opts: { canCheck: boolean; approve: boolean }) {
  return {
    isDeviceSupported: async () => opts.canCheck,
    canCheckBiometrics: async () => opts.canCheck,
    authenticate: async () => opts.approve,
    stopAuthentication: async () => true,
  };
}

test("Batch1: DEFAULT_SECURITY_PREFERENCES keeps biometricTransactionSigning opt-in false and allows only 0/30/60/300s", () => {
  expect(DEFAULT_SECURITY_PREFERENCES.biometricUnlock).toBe(true);
  expect(DEFAULT_SECURITY_PREFERENCES.biometricTransactionSigning).toBe(false);
  expect(DEFAULT_SECURITY_PREFERENCES.backgroundTimeoutMs).toBe(30_000);
  expect(DEFAULT_SECURITY_PREFERENCES.screenCaptureProtection).toBe(true);
  expect([...ALLOWED_AUTO_LOCK_TIMEOUT_SEC]).toEqual([0, 30, 60, 300]);
  expect(isAllowedAutoLockTimeoutSec(30)).toBe(true);
  expect(isAllowedAutoLockTimeoutSec(45)).toBe(false);
  expect(isAllowedAutoLockTimeoutSec(-1)).toBe(false);
});

test("Batch1: createProtectionMutex enforces mutual exclusion between rotation, registration, and biometric signing", async () => {
  const mutex = createProtectionMutex();
  let releaseSign!: () => void;
  const signDone = mutex.runBiometricSign(
    () => new Promise<string>((resolve) => { releaseSign = () => resolve("signed"); }),
  );
  expect(mutex.isBusy()).toBe(true);
  expect(mutex.isAuthenticating()).toBe(true);
  await expect(mutex.runBiometricSign(async () => "second")).rejects.toThrow("authentication-in-progress");
  await expect(mutex.runExclusive(async () => "rotated")).rejects.toThrow("protection-busy");
  await expect(mutex.runRegister(async () => "registered")).rejects.toThrow("protection-busy");
  releaseSign();
  expect(await signDone).toBe("signed");
  expect(mutex.isBusy()).toBe(false);
  expect(mutex.isAuthenticating()).toBe(false);

  // Rejected biometric work must also unwind both busy and authenticating flags
  let rejectSign!: () => void;
  const failingSign = mutex.runBiometricSign(
    () => new Promise<string>((_res, rej) => { rejectSign = () => rej(new Error("native-sign-failed")); }),
  );
  await expect(mutex.runBiometricSign(async () => "overlap")).rejects.toThrow("authentication-in-progress");
  rejectSign();
  await expect(failingSign).rejects.toThrow("native-sign-failed");
  expect(mutex.isBusy()).toBe(false);
  expect(mutex.isAuthenticating()).toBe(false);

  let releaseRot!: () => void;
  const rotDone = mutex.runExclusive(
    () => new Promise<string>((resolve) => { releaseRot = () => resolve("rotated"); }),
  );
  expect(mutex.isBusy()).toBe(true);
  await expect(mutex.runBiometricSign(async () => "signed")).rejects.toThrow("protection-busy");
  await expect(mutex.runRegister(async () => "registered")).rejects.toThrow("protection-busy");
  releaseRot();
  expect(await rotDone).toBe("rotated");
  expect(mutex.isBusy()).toBe(false);
});

test("Batch1: verbatim systemAuthDisableFlow state machine enforces confirmation before disabling", () => {
  expect(SYSTEM_AUTH_DISABLE_IDLE).toEqual({ kind: "idle" });
  expect(() => beginSystemAuthDisable(SYSTEM_AUTH_DISABLE_IDLE)).toThrow("system-auth-disable-confirmation-required");
  const s1 = requestSystemAuthDisable(SYSTEM_AUTH_DISABLE_IDLE);
  expect(s1).toEqual({ kind: "confirming" });
  expect(cancelSystemAuthDisable(s1)).toEqual({ kind: "idle" });

  const s2 = beginSystemAuthDisable(s1);
  expect(s2).toEqual({ kind: "disabling" });
  expect(cancelSystemAuthDisable(s2)).toEqual({ kind: "disabling" });

  const s3 = failSystemAuthDisable("failed");
  expect(s3).toEqual({ kind: "confirming", error: "failed" });
  expect(completeSystemAuthDisable()).toEqual({ kind: "idle" });
});

test("Batch1: recoveryExportText formats secret, mnemonic passphrase, index, and language identically to ref-mobile", () => {
  expect(recoveryExportText({ kind: "secret", secret: "SABC123" })).toBe("SABC123");
  expect(
    recoveryExportText({
      kind: "mnemonic",
      mnemonic: "word1 word2",
      mnemonicPassphrase: "extra-bip39-passphrase",
      index: 2,
      language: "en",
    }),
  ).toBe("word1 word2\nMnemonic passphrase: extra-bip39-passphrase\nDerivation index: 2\nLanguage: en");
  expect(
    recoveryExportText({
      kind: "mnemonic",
      mnemonic: "word1 word2",
      index: 0,
      language: "en",
    }),
  ).toBe("word1 word2\nDerivation index: 0\nLanguage: en");
});

test("Batch1: verbatim newPassphrasePolicy enforces 15-scalar threshold, numeric/predictable blocks, and short-risk consent", () => {
  expect(NEW_PROTECTION_PASSPHRASE_MIN_UNICODE_SCALARS).toBe(15);
  expect(assessNewProtectionPassphrase("1234567890").rejection).toBe("numeric-only");
  expect(assessNewProtectionPassphrase("password123").rejection).toBe("predictable");
  expect(assessNewProtectionPassphrase("amber-river").meetsMinimum).toBe(false);
  expect(assessNewProtectionPassphrase("amber-river-cedar").meetsMinimum).toBe(true);
  expect(() => assertNewProtectionPassphrase("amber-river", false)).toThrow("app-passphrase-short-risk-required");
  expect(() => assertNewProtectionPassphrase("amber-river", true)).not.toThrow();
});

test("Batch1: securityCodeError attaches machine-readable code for security setting rejections", () => {
  const err = securityCodeError("session-auth-cancelled");
  expect(err.code).toBe("session-auth-cancelled");
  expect(err.message).toBe("session-auth-cancelled");
});

test("Batch1: screen capture separates desired vs OS-confirmed state, rejects native/prefs failures, and restores on setDeveloperMode(false)", async () => {
  await bootstrapWallet();
  let windowFlagSecure = false;
  let allowNativeConfirm = true;
  setScreenCaptureNativeAdapterForTest((enabled) => {
    if (!allowNativeConfirm) return false;
    windowFlagSecure = enabled;
    return true;
  }, ANDROID_CAPTURE_CAPS);

  try {
    await setDeveloperMode(false);
    expect(windowFlagSecure).toBe(true);
    expect(screenCaptureProtectionEnabled()).toBe(true);
    expect(screenCaptureProtectionApplied()).toBe(true);

    // Non-dev disable must be rejected without clearing OS FLAG_SECURE
    await expect(setScreenCaptureProtection(false)).rejects.toThrow("developer-mode-required");
    expect(windowFlagSecure).toBe(true);
    expect(screenCaptureProtectionApplied()).toBe(true);

    // In dev mode, disabling clears real window flag
    await setDeveloperMode(true);
    await setScreenCaptureProtection(false);
    expect(windowFlagSecure).toBe(false);
    expect(screenCaptureProtectionEnabled()).toBe(false);
    expect(screenCaptureProtectionApplied()).toBe(false);

    // If OS refuses to re-apply FLAG_SECURE, setDeveloperMode(false) MUST reject and NOT claim applied=true
    allowNativeConfirm = false;
    await expect(setDeveloperMode(false)).rejects.toThrow("screen-capture-protection-failed");
    expect(windowFlagSecure).toBe(false);
    expect(screenCaptureProtectionApplied()).toBe(false);
    expect(developerMode()).toBe(true);

    // When OS confirms, setDeveloperMode(false) restores window FLAG_SECURE and applied=true
    allowNativeConfirm = true;
    await setDeveloperMode(false);
    expect(developerMode()).toBe(false);
    expect(windowFlagSecure).toBe(true);
    expect(screenCaptureProtectionEnabled()).toBe(true);
    expect(screenCaptureProtectionApplied()).toBe(true);

    // Strict persistence failure must reject and roll back timeout / capture changes
    setPrefsWriterForTest(() => { throw new Error("disk-full"); });
    await expect(setAutoLockTimeoutSec(60)).rejects.toThrow("security-preferences-save-failed");
    expect(autoLockTimeoutSec()).toBe(30);
    setPrefsWriterForTest(null);

    await expect(setAutoLockTimeoutSec(45)).rejects.toThrow("invalid-security-preferences");
    await setAutoLockTimeoutSec(60);
    expect(autoLockTimeoutSec()).toBe(60);
    await setAutoLockTimeoutSec(30);
    expect(autoLockTimeoutSec()).toBe(30);
  } finally {
    setPrefsWriterForTest(null);
    setScreenCaptureNativeAdapterForTest(null, null);
  }
});

test("Batch1: biometric tx signing enrolls all protected wallets even when watch-only selected, detects invalidation, and reconciles failed revocations", async () => {
  await bootstrapWallet();
  const backing = SecureStorage.memory();
  let failDeleteForKey: string | null = null;
  const store = {
    read: (args: { key: string }) => backing.read(args),
    write: (args: { key: string; value: string | null }) => backing.write(args),
    containsKey: (args: { key: string }) => backing.containsKey(args),
    delete: async (args: { key: string }) => {
      if (failDeleteForKey && args.key.includes(failDeleteForKey)) {
        throw new Error("keystore-io-error");
      }
      return backing.delete(args);
    },
  };
  setSecureStoreForTest(store);
  setLocalAuthForTest(makeLocalAuthStub({ canCheck: true, approve: true }));

  try {
    if (!wallets().some((w) => w.protected)) {
      await expect(setBiometricTxSigningEnabled(true, "any-pass")).rejects.toThrow("protected-signer-required");
      expect(canLockSession()).toBe(false);
    }

    const pass = "amber-river-cedar-moon";
    const d1 = createProtectedWallet("SecWalletA", pass, "12", pass, false);
    expect(d1).toBeTruthy();
    expect(saveGeneratedWallet(d1!, null)).toBe(true);
    const d2 = createProtectedWallet("SecWalletB", pass, "12", pass, false);
    expect(d2).toBeTruthy();
    expect(saveGeneratedWallet(d2!, null)).toBe(true);

    // Add and select a watch-only wallet so selectedWallet() is NOT protected
    const watchOk = addWatchOnlyWallet("GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR", "WatchOnlyObs");
    expect(watchOk).toBe(true);
    selectWallet("WatchOnlyObs");

    expect(protectedSignerVerificationIdentity()).toContain("SecWalletA:");
    expect(protectedSignerVerificationIdentity()).toContain("SecWalletB:");
    await setAppLockEnabled(true);
    expect(appLockEnabled()).toBe(true);
    expect(canLockSession()).toBe(true);

    // Wrong or missing passphrase rejected before any mutation
    await expect(setBiometricTxSigningEnabled(true, "")).rejects.toThrow("invalid-passcode");
    await expect(setBiometricTxSigningEnabled(true, "wrong-pass")).rejects.toThrow("invalid-passcode");
    expect(biometricTxSigningEnabled()).toBe(false);

    // Enabling succeeds even with watch-only selected and enrolls BOTH protected wallets
    await setBiometricTxSigningEnabled(true, pass);
    expect(biometricTxSigningEnabled()).toBe(true);
    expect(isWalletBiometricEnrolled("SecWalletA")).toBe(true);
    expect(isWalletBiometricEnrolled("SecWalletB")).toBe(true);
    expect(isBiometricTxSigningUnavailable()).toBe(false);

    // Simulate OS credential invalidation (external deletion of SecWalletB key) -> re-enroll state detected
    await backing.delete({ key: "fresnica:sysauth:v2:SecWalletB" });
    await refreshBiometricEnrollments();
    expect(isWalletBiometricEnrolled("SecWalletB")).toBe(false);
    expect(isBiometricTxSigningUnavailable()).toBe(true);

    // Re-enrolling restores full availability
    await setBiometricTxSigningEnabled(true, pass);
    expect(isWalletBiometricEnrolled("SecWalletB")).toBe(true);
    expect(isBiometricTxSigningUnavailable()).toBe(false);

    // Revocation failure MUST NOT be swallowed: feature turns off, error is thrown, pending revocation persists
    failDeleteForKey = "SecWalletA";
    await expect(setBiometricTxSigningEnabled(false, pass)).rejects.toThrow("system-auth-revoke-failed");
    expect(biometricTxSigningEnabled()).toBe(false);
    expect(pendingBiometricRevocations()).toContain("SecWalletA");
    expect(isWalletBiometricEnrolled("SecWalletA")).toBe(true);
    expect(isWalletBiometricEnrolled("SecWalletB")).toBe(false);

    // Once SecureStorage recovers, startup/manual reconciliation clears the remaining credential cleanly
    failDeleteForKey = null;
    const remaining = await reconcilePendingBiometricRevocations();
    expect(remaining).toEqual([]);
    expect(pendingBiometricRevocations()).toEqual([]);
    expect(isWalletBiometricEnrolled("SecWalletA")).toBe(false);
  } finally {
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
    setPrefsWriterForTest(null);
  }
});

test("Batch1: reprotectWalletPasscode preserves biometric enrollment across all protected signers and rotates SecureStorage slot receipts", async () => {
  await setAppLockEnabled(false);
  await bootstrapWallet();
  const backing = SecureStorage.memory();
  setSecureStoreForTest(backing);
  setLocalAuthForTest(makeLocalAuthStub({ canCheck: true, approve: true }));
  try {
    const oldPass = "amber-river-cedar-moon";
    const newPass = "silver-forest-ocean-star";
    if (!wallets().some((w) => w.name === "SecWalletA")) {
      const d = createProtectedWallet("SecWalletA", oldPass, "12", oldPass, false);
      expect(d).toBeTruthy();
      expect(saveGeneratedWallet(d!, null)).toBe(true);
    }
    for (const w of wallets().filter((x) => x.protected)) { finishVerifiedBackup(w.name, w.address); }
    selectWallet("SecWalletA");
    const oldSlotA = getBridge().systemAuthSlotId(network(), "SecWalletA");
    await setBiometricTxSigningEnabled(true, oldPass);
    expect(isWalletBiometricEnrolled("SecWalletA")).toBe(true);
    expect(await backing.read({ key: "fresnica:sysauth-receipt:v1:SecWalletA" })).toBe(oldSlotA);

    const rotated = await reprotectWalletPasscode(oldPass, newPass, newPass, false);
    expect(rotated).toBe(true);
    const newSlotA = getBridge().systemAuthSlotId(network(), "SecWalletA");
    expect(newSlotA).not.toBe(oldSlotA);
    expect(isWalletBiometricEnrolled("SecWalletA")).toBe(true);
    expect(await backing.read({ key: "fresnica:sysauth-receipt:v1:SecWalletA" })).toBe(newSlotA);
    expect(isBiometricTxSigningUnavailable()).toBe(false);

  } finally {
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});

test("Batch1: P1-1 regression — unconfirmed disable and double-fault rollbacks transition screenCaptureWindowState to unknown (never false protected)", async () => {
  await setAppLockEnabled(false);
  await bootstrapWallet();
  let windowFlagSecure = true;
  let nextNativeConfirm = true;
  setScreenCaptureNativeAdapterForTest((enabled) => {
    windowFlagSecure = enabled;
    return nextNativeConfirm;
  }, ANDROID_CAPTURE_CAPS);

  try {
    // Establish confirmed protected state in dev mode
    await setDeveloperMode(true);
    await setScreenCaptureProtection(true);
    expect(screenCaptureWindowState()).toBe("protected");
    expect(screenCaptureProtectionApplied()).toBe(true);

    // Case A: Unconfirmed disable (OS cleared flag, confirmation returned false) MUST NOT retain Applied=true
    nextNativeConfirm = false;
    await expect(setScreenCaptureProtection(false)).rejects.toThrow("screen-capture-protection-failed");
    expect(windowFlagSecure).toBe(false);
    expect(screenCaptureWindowState()).toBe("unknown");
    expect(screenCaptureProtectionApplied()).toBe(false);

    // Recover confirmed unprotected state in dev mode
    nextNativeConfirm = true;
    await setScreenCaptureProtection(false);
    expect(screenCaptureWindowState()).toBe("unprotected");
    expect(screenCaptureProtectionApplied()).toBe(false);

    // Case B: setDeveloperMode(false) confirms protect=true, prefs write fails, rollback confirm ALSO fails -> unknown (never guessed true)
    let nativeCalls = 0;
    setScreenCaptureNativeAdapterForTest((enabled) => {
      nativeCalls += 1;
      windowFlagSecure = enabled;
      return nativeCalls === 1; // 1st call (enable) confirms, 2nd call (rollback) fails!
    }, ANDROID_CAPTURE_CAPS);
    setPrefsWriterForTest(() => { throw new Error("prefs-disk-io"); });
    await expect(setDeveloperMode(false)).rejects.toThrow("security-preferences-save-failed");
    expect(screenCaptureWindowState()).toBe("unknown");
    expect(screenCaptureProtectionApplied()).toBe(false);
    setPrefsWriterForTest(null);

    // Case C: setScreenCaptureProtection(true) confirms enable, prefs write fails, rollback confirm ALSO fails -> unknown (never guessed required)
    nativeCalls = 0;
    setScreenCaptureNativeAdapterForTest((enabled) => {
      nativeCalls += 1;
      windowFlagSecure = enabled;
      return nativeCalls === 1;
    }, ANDROID_CAPTURE_CAPS);
    setPrefsWriterForTest(() => { throw new Error("prefs-disk-io"); });
    await expect(setScreenCaptureProtection(true)).rejects.toThrow("security-preferences-save-failed");
    expect(screenCaptureWindowState()).toBe("unknown");
    expect(screenCaptureProtectionApplied()).toBe(false);
  } finally {
    setPrefsWriterForTest(null);
    setScreenCaptureNativeAdapterForTest(null, null);
  }
});

test("Batch1: P1-2 regression — single-wallet revoke double-fault, reconcile commit failure, and enrollment commit-failure compensation", async () => {
  await setAppLockEnabled(false);
  await bootstrapWallet();
  const backing = SecureStorage.memory();
  let failDelete = false;
  const store = {
    read: (args: { key: string }) => backing.read(args),
    write: (args: { key: string; value: string | null }) => backing.write(args),
    containsKey: (args: { key: string }) => backing.containsKey(args),
    delete: async (args: { key: string }) => {
      if (failDelete) throw new Error("keystore-io-error");
      return backing.delete(args);
    },
  };
  setSecureStoreForTest(store);
  setLocalAuthForTest(makeLocalAuthStub({ canCheck: true, approve: true }));

  try {
    const pass = "silver-forest-ocean-star"; // current pass after test #9 rotation
    if (biometricTxSigningEnabled()) await setBiometricTxSigningEnabled(false, pass);
    // Case A: Enrollment final prefs commit failure triggers compensating deletion and leaves enabled=false
    let prefsWriteCount = 0;
    const realSetPrefs = (payload: string) => getBridge().setAppPrefs(payload);
    setPrefsWriterForTest((payload) => {
      prefsWriteCount += 1;
      // 1st write: write-ahead tentative pending succeeds; 2nd write: final commit fails; 3rd write: cleanup update succeeds
      if (prefsWriteCount === 2) throw new Error("commit-disk-full");
      realSetPrefs(payload);
    });
    await expect(setBiometricTxSigningEnabled(true, pass)).rejects.toThrow("security-preferences-save-failed");
    expect(biometricTxSigningEnabled()).toBe(false);
    expect(isWalletBiometricEnrolled("SecWalletA")).toBe(false);
    setPrefsWriterForTest(null);

    // Enroll cleanly so we can test single-wallet revocation double fault
    await setBiometricTxSigningEnabled(true, pass);
    expect(isWalletBiometricEnrolled("SecWalletA")).toBe(true);

    // Case B: Single-wallet revoke write-ahead fails upfront -> rejects BEFORE touching SecureStorage
    setPrefsWriterForTest(() => { throw new Error("write-ahead-failed"); });
    await expect(revokeWalletBiometrics("SecWalletA")).rejects.toThrow("security-preferences-save-failed");
    expect(isWalletBiometricEnrolled("SecWalletA")).toBe(true);
    setPrefsWriterForTest(null);

    // Case C: Single-wallet revoke double fault (write-ahead succeeds, delete fails AND post-delete prefs save fails)
    // Durable pending marker MUST already be persisted in bridge.getAppPrefs()!
    prefsWriteCount = 0;
    failDelete = true;
    setPrefsWriterForTest((payload) => {
      prefsWriteCount += 1;
      if (prefsWriteCount === 1) { realSetPrefs(payload); return; }
      throw new Error("post-delete-save-failed");
    });
    await expect(revokeWalletBiometrics("SecWalletA")).rejects.toThrow("security-preferences-save-failed");
    const persistedAfterDoubleFault = JSON.parse(getBridge().getAppPrefs() || "{}") as { pendingBiometricRevocations?: string[] };
    expect(persistedAfterDoubleFault.pendingBiometricRevocations).toContain("SecWalletA");
    expect(pendingBiometricRevocations()).toContain("SecWalletA");

    // Case D: Reconciliation deletes key cleanly, but final prefs commit fails -> MUST reject (never return []) and keep disk truth!
    failDelete = false;
    setPrefsWriterForTest(() => { throw new Error("reconcile-commit-failed"); });
    await expect(reconcilePendingBiometricRevocations()).rejects.toThrow("security-preferences-save-failed");
    expect(pendingBiometricRevocations()).toContain("SecWalletA");

    // Once prefs recover, reconciliation finishes durably and returns []
    setPrefsWriterForTest(null);
    const remaining = await reconcilePendingBiometricRevocations();
    expect(remaining).toEqual([]);
    const persistedFinal = JSON.parse(getBridge().getAppPrefs() || "{}") as { pendingBiometricRevocations?: string[] };
    expect(persistedFinal.pendingBiometricRevocations).toEqual([]);
  } finally {
    setPrefsWriterForTest(null);
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});

test("Batch1: P2 regression — setAppLockEnabled rolls back on prefs failure and protectionErrorText localizes all machine codes", async () => {
  await setAppLockEnabled(false);
  expect(appLockEnabled()).toBe(false);
  setPrefsWriterForTest(() => { throw new Error("disk-error"); });
  try {
    await expect(setAppLockEnabled(true)).rejects.toThrow("security-preferences-save-failed");
    expect(appLockEnabled()).toBe(false);
  } finally {
    setPrefsWriterForTest(null);
  }

  for (const code of [
    "session-auth-unavailable",
    "session-auth-cancelled",
    "screen-capture-protection-failed",
    "system-auth-revoke-failed",
    "security-preferences-save-failed",
    "developer-mode-required",
    "security-setting-busy",
    "protected-signer-required",
  ]) {
    const rendered = protectionErrorText(securityCodeError(code));
    expect(rendered).not.toBe(code);
    expect(rendered.length).toBeGreaterThan(5);
  }
});

test("Batch1: P1-A regression — pending-revocation credential is never authorizable across canUseBiometricTxSigning or signing paths (with or without reviewAttempt)", async () => {
  await setAppLockEnabled(false);
  await bootstrapWallet();
  const backing = SecureStorage.memory();
  let failDeleteFor: string | null = null;
  let authPromptCalls = 0;
  const store = {
    read: (args: { key: string }) => backing.read(args),
    write: (args: { key: string; value: string | null }) => backing.write(args),
    containsKey: (args: { key: string }) => backing.containsKey(args),
    delete: async (args: { key: string }) => {
      if (failDeleteFor && args.key.includes(failDeleteFor)) throw new Error("keystore-delete-denied");
      return backing.delete(args);
    },
  };
  setSecureStoreForTest(store);
  setLocalAuthForTest({
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => { authPromptCalls += 1; return true; },
    stopAuthentication: async () => true,
  });

  try {
    const pass = "silver-forest-ocean-star";
    await setBiometricTxSigningEnabled(true, pass);
    expect(canUseBiometricTxSigning("SecWalletA")).toBe(true);
    expect(canUseBiometricTxSigning("SecWalletB")).toBe(true);

    // Fail single-wallet revocation on SecWalletA while global setting stays ON
    failDeleteFor = "SecWalletA";
    await expect(revokeWalletBiometrics("SecWalletA")).rejects.toThrow("system-auth-revoke-failed");
    expect(biometricTxSigningEnabled()).toBe(true);
    expect(pendingBiometricRevocations()).toContain("SecWalletA");
    expect(JSON.parse(getBridge().getAppPrefs() || "{}").pendingBiometricRevocations).toContain("SecWalletA");
    expect(isWalletBiometricEnrolled("SecWalletA")).toBe(true);
    expect(isBiometricTxSigningUnavailable()).toBe(true);

    // Critical P1-A invariant: SecWalletA MUST NOT be authorizable while SecWalletB remains usable
    expect(canUseBiometricTxSigning("SecWalletA")).toBe(false);
    expect(canUseBiometricTxSigning("SecWalletB")).toBe(true);

    // Both reviewed (with reviewAttempt) and non-reviewed signing paths MUST reject BEFORE prompting biometrics
    selectWallet("SecWalletA");
    authPromptCalls = 0;
    const ac = new AbortController();
    await expect(
      signSep53WithBiometrics("hello", { signal: ac.signal, isCurrent: () => true }),
    ).rejects.toThrow();
    await expect(
      signExternalXdrWithBiometrics("AAAA", "test"),
    ).rejects.toThrow();
    expect(authPromptCalls).toBe(0);

    // Wrong-passcode detachWalletSigner MUST NOT erase the pre-existing pending revocation for SecWalletA
    expect(() => detachWalletSigner("wrong-pass", wallets().find((w) => w.name === "SecWalletA"))).toThrow();
    expect(pendingBiometricRevocations()).toContain("SecWalletA");
    expect(JSON.parse(getBridge().getAppPrefs() || "{}").pendingBiometricRevocations).toContain("SecWalletA");

    // Clean up pending revocation
    failDeleteFor = null;
    expect(await reconcilePendingBiometricRevocations()).toEqual([]);
    expect(canUseBiometricTxSigning("SecWalletA")).toBe(false);
  } finally {
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});

test("Batch1: P1-B regression — concurrent removeSelectedWallet and enrollment never lose another wallet's durable pending revocation", async () => {
  await setAppLockEnabled(false);
  await bootstrapWallet();
  const backing = SecureStorage.memory();
  let releaseDeleteA!: () => void;
  let blockDeleteA = false;
  let deleteAEntered!: () => void;
  const deleteAStarted = new Promise<void>((resolve) => { deleteAEntered = resolve; });

  const store = {
    read: (args: { key: string }) => backing.read(args),
    write: (args: { key: string; value: string | null }) => backing.write(args),
    containsKey: (args: { key: string }) => backing.containsKey(args),
    delete: async (args: { key: string }) => {
      if (blockDeleteA && args.key.includes("AuditConcA")) {
        blockDeleteA = false;
        deleteAEntered();
        await new Promise<void>((resolve) => { releaseDeleteA = resolve; });
      }
      return backing.delete(args);
    },
  };
  setSecureStoreForTest(store);
  setLocalAuthForTest(makeLocalAuthStub({ canCheck: true, approve: true }));

  try {
    const pass = "silver-forest-ocean-star";
    const dA = createProtectedWallet("AuditConcA", pass, "12", pass, false);
    expect(dA).toBeTruthy();
    expect(saveGeneratedWallet(dA!, null)).toBe(true);
    const dB = createProtectedWallet("AuditConcB", pass, "12", pass, false);
    expect(dB).toBeTruthy();
    expect(saveGeneratedWallet(dB!, null)).toBe(true);
    for (const w of wallets().filter((x) => x.name === "AuditConcA" || x.name === "AuditConcB")) {
      finishVerifiedBackup(w.name, w.address);
    }

    await setBiometricTxSigningEnabled(true, pass);
    expect(canUseBiometricTxSigning("AuditConcA")).toBe(true);
    expect(canUseBiometricTxSigning("AuditConcB")).toBe(true);

    // 1. Start revoking AuditConcA and pause inside SecureStorage.delete
    blockDeleteA = true;
    const revokeAPromise = revokeWalletBiometrics("AuditConcA");
    await deleteAStarted;
    expect(JSON.parse(getBridge().getAppPrefs() || "{}").pendingBiometricRevocations).toContain("AuditConcA");

    // 2. Concurrently remove AuditConcB while revokeA still holds protectionMutex
    const walletB = wallets().find((w) => w.name === "AuditConcB")!;
    expect(removeSelectedWallet(walletB)).toBe(true);
    expect(wallets().some((w) => w.name === "AuditConcB")).toBe(false);
    expect(JSON.parse(getBridge().getAppPrefs() || "{}").pendingBiometricRevocations).toContain("AuditConcB");
    expect(await backing.containsKey({ key: "fresnica:sysauth:v2:AuditConcB" })).toBe(true);

    // 3. Release revokeA and await completion: AuditConcA cleared, AuditConcB MUST STILL BE DURABLY PENDING!
    releaseDeleteA();
    await revokeAPromise;
    expect(await backing.containsKey({ key: "fresnica:sysauth:v2:AuditConcA" })).toBe(false);
    expect(pendingBiometricRevocations()).not.toContain("AuditConcA");
    expect(pendingBiometricRevocations()).toContain("AuditConcB");
    const persistedAfterA = JSON.parse(getBridge().getAppPrefs() || "{}") as { pendingBiometricRevocations?: string[] };
    expect(persistedAfterA.pendingBiometricRevocations).toContain("AuditConcB");

    // 4. Re-enrolling remaining wallets while AuditConcB is pending MUST NOT erase AuditConcB's pending revocation
    await setBiometricTxSigningEnabled(true, pass);
    expect(pendingBiometricRevocations()).toContain("AuditConcB");
    expect(JSON.parse(getBridge().getAppPrefs() || "{}").pendingBiometricRevocations).toContain("AuditConcB");

    // 5. Reconcile cleans AuditConcB durably
    expect(await reconcilePendingBiometricRevocations()).toEqual([]);
    expect(await backing.containsKey({ key: "fresnica:sysauth:v2:AuditConcB" })).toBe(false);
    expect(JSON.parse(getBridge().getAppPrefs() || "{}").pendingBiometricRevocations).toEqual([]);
  } finally {
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});

test("Batch1: root resumeAppFromBackground re-confirms OS screen capture window state across any screen", async () => {
  await setAppLockEnabled(false);
  await setDeveloperMode(false);
  await bootstrapWallet();
  let calls = 0;
  let confirmResult = false;
  setScreenCaptureNativeAdapterForTest(() => {
    calls += 1;
    return confirmResult;
  }, ANDROID_CAPTURE_CAPS);
  try {
    resumeAppFromBackground();
    expect(calls).toBe(1);
    expect(screenCaptureWindowState()).toBe("unknown");
    expect(screenCaptureProtectionApplied()).toBe(false);

    confirmResult = true;
    resumeAppFromBackground();
    expect(calls).toBe(2);
    expect(screenCaptureWindowState()).toBe("protected");
    expect(screenCaptureProtectionApplied()).toBe(true);
  } finally {
    setScreenCaptureNativeAdapterForTest(null, null);
  }
});

test("Batch1 R9: concurrent withBiometricUnlockKey rejects overlapping biometric prompt until first settles", async () => {
  const name = "R9ConcurrentBio";
  const slot = "r9-slot";
  const key = `fresnica:sysauth:v2:${name}`;
  const receipt = `fresnica:sysauth-receipt:v1:${name}`;
  const w: WalletSummary = {
    name,
    address: "r9-synthetic-address",
    network: "mainnet",
    protected: true,
    walletType: "secret",
  };
  const inventory = [w];
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((r) => { entered = r; });
  const gate = new Promise<void>((r) => { release = r; });
  let prompts = 0;
  let firstCalls = 0;
  let secondCalls = 0;
  let thirdCalls = 0;
  const auth = {
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => {
      prompts += 1;
      if (prompts === 1) {
        entered();
        await gate;
      }
      return true;
    },
    stopAuthentication: async () => true,
  };
  const bridge = {
    persistent: false,
    systemAuthSlotId: () => slot,
    verifyAppPassphrase: () => true,
  } as unknown as FresnicaBridge;
  const ctl = createCredentialStoreController({
    getBridge: () => bridge,
    getLocalAuth: () => auth,
    getReviewedLocalAuth: () => auth,
    getNetwork: () => "mainnet",
    getWallets: () => inventory,
    getSelectedWallet: () => w,
    getAppLocked: () => false,
    getLifecycle: () => "active",
    getScopeEpoch: () => 1,
    requiresExistingAppPassphrase: () => true,
    protectedSignerVerificationIdentity: () => name,
    writePrefsStrict: () => {},
    setStatusBanner: () => {},
    logEvent: () => {},
  });
  const storage = SecureStorage.memory();
  await storage.write({ key, value: JSON.stringify({ slotId: slot, unlockKeyB64: "inert-placeholder" }) });
  await storage.write({ key: receipt, value: slot });
  ctl.setSecureStoreForTest(storage);
  ctl.biometricTxSigningEnabled.set(true);
  await ctl.refreshBiometricEnrollments();
  expect(ctl.canUseBiometricTxSigning(name)).toBe(true);

  const first = ctl.withBiometricUnlockKey("first prompt", () => { firstCalls += 1; });
  try {
    await started;
    expect(ctl.isProtectionExclusiveBlocked()).toBe(true);
    await expect(
      ctl.withBiometricUnlockKey("overlapping prompt", () => { secondCalls += 1; }),
    ).rejects.toThrow("authentication-in-progress");
    expect(prompts).toBe(1);
    expect(secondCalls).toBe(0);
  } finally {
    release();
    await first;
  }
  expect(firstCalls).toBe(1);
  expect(ctl.isProtectionExclusiveBlocked()).toBe(false);

  // Subsequent non-overlapping request succeeds cleanly
  await ctl.withBiometricUnlockKey("after settle", () => { thirdCalls += 1; });
  expect(prompts).toBe(2);
  expect(thirdCalls).toBe(1);
});
