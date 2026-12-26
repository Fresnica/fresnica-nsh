import { expect, open, test } from "nsh/test";
import type { FresnicaBridge } from "fresnica/native";
import { createStyles } from "./ref/features/security/NewPassphraseGuidance/styles";
import { recoverySigners } from "./ref/capabilities/application-security/recoveryManagement";
import { appThemeOf } from "../ui/theme";
import {
  createNshAccountSignerRepository,
  createNshSecuritySdkPort,
  nshAccountId,
  nshEnvelopeIdentity,
} from "../state/security/nshSecurityPorts";
import {
  autoLockTimeoutSec,
  biometricAppUnlockEnabled,
  biometricTxSigningEnabled,
  bootstrapWallet,
  canRevealRecoveryMaterial,
  createProtectedWallet,
  getBridge,
  importSecretWallet,
  revealWalletBackupVerified,
  saveGeneratedWallet,
  screenCaptureProtectionApplied,
  screenCaptureProtectionEnabled,
  setAppLockEnabled,
  setAutoLockTimeoutSec,
  setBiometricAppUnlockEnabled,
  setDeveloperMode,
  setLocalAuthForTest,
  setScreenCaptureNativeAdapterForTest,
  wallets,
} from "../state/wallet";
import type { WalletSummary } from "../types";

const makeAuthStub = (impl?: {
  authenticate?: () => Promise<boolean>;
  canCheck?: () => Promise<boolean>;
}) => ({
  isDeviceSupported: async () => true,
  canCheckBiometrics: impl?.canCheck ?? (async () => true),
  authenticate: impl?.authenticate ?? (async () => true),
  stopAuthentication: async () => true,
});

test("Round8 (C5): ordinary security preferences share single authoritative owner across 0/30/300s and both orders", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);
  let flagSecure = false;
  setScreenCaptureNativeAdapterForTest(
    (enabled: boolean) => {
      flagSecure = enabled;
      return true;
    },
    {
      platform: "android",
      screenCaptureSupported: true,
      sensitiveClipboardSupported: true,
    },
  );
  setLocalAuthForTest(makeAuthStub());

  try {
    await setDeveloperMode(false);
    const captureBefore = screenCaptureProtectionEnabled();
    const captureAppliedBefore = screenCaptureProtectionApplied();
    const txBioBefore = biometricTxSigningEnabled();
    expect(flagSecure).toBe(true);

    // Order A: timeout -> biometricUnlock across 0, 300, 30
    for (const sec of [0, 300, 30]) {
      await setAutoLockTimeoutSec(sec);
      expect(autoLockTimeoutSec()).toBe(sec);
      expect(JSON.parse(getBridge().getAppPrefs()).autoLockTimeoutSec).toBe(sec);

      await setBiometricAppUnlockEnabled(false);
      expect(biometricAppUnlockEnabled()).toBe(false);
      expect(autoLockTimeoutSec()).toBe(sec);
      expect(JSON.parse(getBridge().getAppPrefs()).biometricAppUnlockEnabled).toBe(false);
      expect(JSON.parse(getBridge().getAppPrefs()).autoLockTimeoutSec).toBe(sec);

      await setBiometricAppUnlockEnabled(true);
      expect(biometricAppUnlockEnabled()).toBe(true);
      expect(autoLockTimeoutSec()).toBe(sec);
      expect(JSON.parse(getBridge().getAppPrefs()).biometricAppUnlockEnabled).toBe(true);
      expect(JSON.parse(getBridge().getAppPrefs()).autoLockTimeoutSec).toBe(sec);
    }

    // Order B: biometricUnlock -> timeout across 0, 300, 30
    await setBiometricAppUnlockEnabled(false);
    for (const sec of [0, 300, 30]) {
      await setAutoLockTimeoutSec(sec);
      expect(autoLockTimeoutSec()).toBe(sec);
      expect(biometricAppUnlockEnabled()).toBe(false);
      const prefs = JSON.parse(getBridge().getAppPrefs());
      expect(prefs.autoLockTimeoutSec).toBe(sec);
      expect(prefs.biometricAppUnlockEnabled).toBe(false);
    }

    // Ordinary preferences must never overwrite independent security state.
    expect(screenCaptureProtectionEnabled()).toBe(captureBefore);
    expect(screenCaptureProtectionApplied()).toBe(captureAppliedBefore);
    expect(flagSecure).toBe(true);
    expect(biometricTxSigningEnabled()).toBe(txBioBefore);
  } finally {
    setLocalAuthForTest(null);
    setScreenCaptureNativeAdapterForTest(null, null);
  }
});

test("Round8 (C5): concurrent timeout update during in-flight async biometric unlock prompt is rejected cleanly", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);
  let resolvePrompt!: (ok: boolean) => void;
  let promptStarted!: () => void;
  const started = new Promise<void>((r) => {
    promptStarted = r;
  });

  setLocalAuthForTest(
    makeAuthStub({
      authenticate: () => {
        promptStarted();
        return new Promise<boolean>((r) => {
          resolvePrompt = r;
        });
      },
    }),
  );

  try {
    await setAutoLockTimeoutSec(0);
    await setBiometricAppUnlockEnabled(false);
    expect(autoLockTimeoutSec()).toBe(0);
    expect(biometricAppUnlockEnabled()).toBe(false);

    // Start async biometric-unlock enablement (pauses on OS prompt)
    const pendingEnable = setBiometricAppUnlockEnabled(true);
    await started;

    // Concurrent timeout change while prompt is open must fail busy without mutating state
    await expect(setAutoLockTimeoutSec(300)).rejects.toThrow("security-setting-busy");
    expect(autoLockTimeoutSec()).toBe(0);
    expect(JSON.parse(getBridge().getAppPrefs()).autoLockTimeoutSec).toBe(0);

    // Approve prompt: biometricUnlock commits true while timeout stays 0
    resolvePrompt(true);
    await pendingEnable;
    expect(biometricAppUnlockEnabled()).toBe(true);
    expect(autoLockTimeoutSec()).toBe(0);
    const prefsAfterApprove = JSON.parse(getBridge().getAppPrefs());
    expect(prefsAfterApprove.biometricAppUnlockEnabled).toBe(true);
    expect(prefsAfterApprove.autoLockTimeoutSec).toBe(0);

    // Cancel path: reject cleanly, preserve both settings, allow subsequent timeout update
    await setBiometricAppUnlockEnabled(false);
    const pendingCancel = setBiometricAppUnlockEnabled(true);
    await new Promise<void>((r) => queueMicrotask(r));
    resolvePrompt(false);
    await expect(pendingCancel).rejects.toThrow("session-auth-cancelled");
    expect(biometricAppUnlockEnabled()).toBe(false);
    expect(autoLockTimeoutSec()).toBe(0);

    await setAutoLockTimeoutSec(300);
    expect(autoLockTimeoutSec()).toBe(300);
    expect(JSON.parse(getBridge().getAppPrefs()).autoLockTimeoutSec).toBe(300);
  } finally {
    setLocalAuthForTest(null);
  }
});

test("Round8: verbatim NewPassphraseGuidance/styles.ts runs cleanly on light and dark NSH themes", () => {
  const lightTheme = appThemeOf("light", "emerald");
  const darkTheme = appThemeOf("dark", "emerald");
  const light = createStyles(lightTheme);
  const dark = createStyles(darkTheme);

  expect(light.content.gap).toBe(lightTheme.spacing.sm);
  expect(light.body.color).toBe(lightTheme.colors.textPrimary);
  expect(light.error.color).toBe(lightTheme.colors.negative);
  expect(light.button.paddingVertical).toBe(12);

  expect(dark.content.gap).toBe(darkTheme.spacing.sm);
  expect(dark.body.color).toBe(darkTheme.colors.textPrimary);
  expect(dark.error.color).toBe(darkTheme.colors.negative);
  expect(dark.error.color).not.toBe("");
});

test("Round8 (C2): ports reject unknown walletType, bind slotId+scopeEpoch+authGeneration, and enforce AND match", async () => {
  let slot = "slot-alpha-1";
  let scopeEpoch = 1;
  let authGeneration = 2;
  const knownWallet: WalletSummary = {
    name: "KnownMnemonic",
    address: "GKNOWN1111111111111111111111111111111111111111111111111",
    network: "mainnet",
    protected: true,
    walletType: "mnemonic",
  };
  const unknownWallet = {
    name: "UnknownType",
    address: "GUNKNOWN11111111111111111111111111111111111111111111111",
    network: "mainnet",
    protected: true,
    walletType: "hardware-unknown",
  } as unknown as WalletSummary;
  const walletList = [knownWallet, unknownWallet];
  const fakeBridge = {
    persistent: false,
    systemAuthSlotId: (_net: string, name: string) => `${slot}:${name}`,
    revealWalletBackup: () => JSON.stringify({ kind: "mnemonic", mnemonic: "alpha beta" }),
    verifyAppPassphrase: () => true,
  } as unknown as FresnicaBridge;

  const repo = createNshAccountSignerRepository({
    getWallets: () => walletList,
    getNetwork: () => "mainnet",
    getBridge: () => fakeBridge,
    getScopeEpoch: () => scopeEpoch,
    getAuthGeneration: () => authGeneration,
  });
  const sdk = createNshSecuritySdkPort({
    getBridge: () => fakeBridge,
    getNetwork: () => "mainnet",
    getWallets: () => walletList,
    isWalletEnrolled: () => true,
  });

  // Unknown walletType must be excluded / rejected (never defaulted to mnemonic)
  const signers = repo.listSigners();
  expect(signers.length).toBe(1);
  expect(signers[0]!.id).toBe(nshAccountId(knownWallet));
  expect(recoverySigners(repo, nshAccountId(unknownWallet))).toEqual([]);

  const rev1 = signers[0]!.envelopeRevision!;
  slot = "slot-alpha-2";
  const revSlotChanged = repo.listSigners()[0]!.envelopeRevision!;
  expect(revSlotChanged).not.toBe(rev1);

  scopeEpoch = 2;
  const revEpochChanged = repo.listSigners()[0]!.envelopeRevision!;
  expect(revEpochChanged).not.toBe(revSlotChanged);

  authGeneration = 3;
  const revGenChanged = repo.listSigners()[0]!.envelopeRevision!;
  expect(revGenChanged).not.toBe(revEpochChanged);

  // Strict AND match on envelopeJson && expectedSignerPublicKey
  const validEnv = nshEnvelopeIdentity(knownWallet, `${slot}:${knownWallet.name}`);
  expect(await sdk.hasSignerSystemAuth(validEnv, knownWallet.address)).toBe(true);
  expect(await sdk.hasSignerSystemAuth(validEnv, unknownWallet.address)).toBe(false);
  expect(await sdk.hasSignerSystemAuth("stale-envelope", knownWallet.address)).toBe(false);

  await expect(
    sdk.reveal({
      envelopeJson: validEnv,
      expectedSignerPublicKey: unknownWallet.address,
      freshAppPassphrase: "pw",
    }),
  ).rejects.toThrow("recovery-unavailable");
  await expect(
    sdk.reveal({
      envelopeJson: nshEnvelopeIdentity(unknownWallet, `${slot}:${unknownWallet.name}`),
      expectedSignerPublicKey: unknownWallet.address,
      freshAppPassphrase: "pw",
    }),
  ).rejects.toThrow("recovery-unavailable");
});

test("Round8 (C3): revealWalletBackupVerified runs verbatim revealRecoveryMaterial with abort and context guards", async () => {
  await bootstrapWallet();
  const pass = "cedar-harbor-quartz-pine";
  const draft = createProtectedWallet("RevealMnem", pass, "12", pass, false);
  expect(draft).toBeTruthy();
  expect(saveGeneratedWallet(draft!, null)).toBe(true);
  const mnemWallet = wallets().find((w) => w.name === "RevealMnem")!;
  expect(canRevealRecoveryMaterial({ network: mnemWallet.network, name: mnemWallet.name, address: mnemWallet.address })).toBe(true);

  const okController = new AbortController();
  const revealed = await revealWalletBackupVerified(
    pass,
    { network: mnemWallet.network, name: mnemWallet.name, address: mnemWallet.address },
    okController.signal,
    () => {},
  );
  expect(revealed.kind).toBe("mnemonic");
  expect(revealed.mnemonic?.split(" ").length).toBe(12);

  // Aborted signal must fail closed
  const aborted = new AbortController();
  aborted.abort();
  await expect(
    revealWalletBackupVerified(
      pass,
      { network: mnemWallet.network, name: mnemWallet.name, address: mnemWallet.address },
      aborted.signal,
      () => {},
    ),
  ).rejects.toThrow("recovery-unavailable");

  // Context change guard must fail closed
  await expect(
    revealWalletBackupVerified(
      pass,
      { network: mnemWallet.network, name: mnemWallet.name, address: mnemWallet.address },
      new AbortController().signal,
      () => {
        throw new Error("recovery-context-changed");
      },
    ),
  ).rejects.toThrow("recovery-context-changed");

  // Also verify secret wallet kind flows through verbatim revealRecoveryMaterial
  const secretKey = "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN";
  expect(importSecretWallet("RevealSec", secretKey, pass, pass, false)).toBe(true);
  const secWallet = wallets().find((w) => w.name === "RevealSec")!;
  expect(canRevealRecoveryMaterial({ network: secWallet.network, name: secWallet.name, address: secWallet.address })).toBe(true);
  const secRevealed = await revealWalletBackupVerified(
    pass,
    { network: secWallet.network, name: secWallet.name, address: secWallet.address },
    new AbortController().signal,
    () => {},
  );
  expect(secRevealed.kind).toBe("secret");
  expect(secRevealed.secret).toBe(secretKey);
});

test("Round8 (C5 UI): Rendered settings retain Immediately when biometric-unlock switch changes", async () => {
  const app = await open("../../App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "Round8PrefUI");
  await app.type("New App Passphrase", "round8-preference-ui-passphrase");
  await app.type("Confirm App Passphrase", "round8-preference-ui-passphrase");
  await app.press("Generate");
  await app.press("Verify later");
  await app.press("Settings");
  await app.press("Security");
  await app.press("App Lock");
  await app.press("Auto lock 30 seconds");
  await app.press("Immediately");
  expect(app.texts().join("\n")).toContain("Immediately");
  await app.press("Use biometrics for App unlock");
  expect(app.texts().join("\n")).toContain("Immediately");
});
