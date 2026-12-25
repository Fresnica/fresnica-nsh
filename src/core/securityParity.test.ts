import { expect, test } from "nsh/test";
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
  autoLockTimeoutSec,
  biometricTxSigningEnabled,
  bootstrapWallet,
  createProtectedWallet,
  developerMode,
  protectedSignerVerificationIdentity,
  saveGeneratedWallet,
  screenCaptureProtectionEnabled,
  setAutoLockTimeoutSec,
  setBiometricTxSigningEnabled,
  setDeveloperMode,
  setScreenCaptureProtection,
  wallets,
} from "../state/wallet";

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

test("Batch1: wallet setDeveloperMode(false) restores screenCaptureProtection and setAutoLockTimeoutSec enforces 0/30/60/300s", async () => {
  await bootstrapWallet();
  await setDeveloperMode(false);
  expect(screenCaptureProtectionEnabled()).toBe(true);
  await expect(setScreenCaptureProtection(false)).rejects.toThrow("developer-mode-required");
  expect(screenCaptureProtectionEnabled()).toBe(true);

  await setDeveloperMode(true);
  await setScreenCaptureProtection(false);
  expect(screenCaptureProtectionEnabled()).toBe(false);
  // Turning Developer Mode OFF MUST restore screenCaptureProtectionEnabled to true immediately.
  await setDeveloperMode(false);
  expect(developerMode()).toBe(false);
  expect(screenCaptureProtectionEnabled()).toBe(true);

  await expect(setAutoLockTimeoutSec(45)).rejects.toThrow("invalid-security-preferences");
  await setAutoLockTimeoutSec(60);
  expect(autoLockTimeoutSec()).toBe(60);
  await setAutoLockTimeoutSec(30);
  expect(autoLockTimeoutSec()).toBe(30);
});

test("Batch1: wallet setBiometricTxSigningEnabled enforces protected signer requirement and read-only passphrase verification", async () => {
  await bootstrapWallet();
  if (!wallets().some((w) => w.protected)) {
    await expect(setBiometricTxSigningEnabled(true, "any-pass")).rejects.toThrow("protected-signer-required");
  }
  const pass = "amber-river-cedar-moon";
  const draftId = createProtectedWallet("SecParityWallet", pass, "12", pass, false);
  expect(draftId).toBeTruthy();
  expect(saveGeneratedWallet(draftId!, null)).toBe(true);
  expect(protectedSignerVerificationIdentity()).toContain("SecParityWallet:");
  // Wrong or missing passphrase must be rejected before any enrollment or toggle mutation.
  await expect(setBiometricTxSigningEnabled(true, "")).rejects.toThrow("invalid-passcode");
  await expect(setBiometricTxSigningEnabled(true, "wrong-passphrase")).rejects.toThrow("invalid-passcode");
  expect(biometricTxSigningEnabled()).toBe(false);
  // Disabling with wrong passphrase must also fail closed when protected signers exist.
  await expect(setBiometricTxSigningEnabled(false, "wrong-passphrase")).rejects.toThrow("invalid-passcode");
  // Disabling with correct passphrase succeeds via read-only verifyAppPassphrase.
  await setBiometricTxSigningEnabled(false, pass);
  expect(biometricTxSigningEnabled()).toBe(false);
});
