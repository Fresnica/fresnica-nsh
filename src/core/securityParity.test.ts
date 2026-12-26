import { expect, test } from "nsh/test";
import { SecureStorage } from "nsh-secure-storage";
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
  createProtectedWallet,
  finishVerifiedBackup,
  getBridge,
  network,
  reprotectWalletPasscode,
  developerMode,
  isBiometricTxSigningUnavailable,
  isWalletBiometricEnrolled,
  pendingBiometricRevocations,
  protectedSignerVerificationIdentity,
  reconcilePendingBiometricRevocations,
  refreshBiometricEnrollments,
  saveGeneratedWallet,
  screenCaptureProtectionApplied,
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
  await expect(mutex.runExclusive(async () => "rotated")).rejects.toThrow("protection-busy");
  await expect(mutex.runRegister(async () => "registered")).rejects.toThrow("protection-busy");
  releaseSign();
  expect(await signDone).toBe("signed");
  expect(mutex.isBusy()).toBe(false);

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
