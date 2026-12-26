import { computed } from "nsh";
import { expect, test } from "nsh/test";
import { SecureStorage } from "nsh-secure-storage";
import type { FresnicaBridge } from "fresnica/native";
import { t } from "../i18n";
import type { WalletSummary } from "../types";
import { createCredentialStoreController } from "../state/security/credentialStore";
import {
  bootstrapWallet,
  canUseBiometricTxSigning,
  createProtectedWallet,
  detachWalletSigner,
  finishVerifiedBackup,
  getBridge,
  isBiometricTxSigningUnavailable,
  lastPassphraseRotationResult,
  network,
  pendingBiometricRevocations,
  reconcilePendingBiometricRevocations,
  reprotectWalletPasscodeWithOutcome,
  revokeWalletBiometrics,
  saveGeneratedWallet,
  setAppLockEnabled,
  setBiometricTxSigningEnabled,
  setLocalAuthForTest,
  setPrefsWriterForTest,
  setSecureStoreForTest,
  statusBanner,
  wallets,
} from "../state/wallet";

test("Batch1 R6 (P1-A): rejected detachWalletSigner during tentative enrollment preserves revocation ownership", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);
  const name = "R6TentativeRollback";
  const control = "R6TentativeHealthy";
  const key = `fresnica:sysauth:v2:${name}`;
  const receipt = `fresnica:sysauth-receipt:v1:${name}`;
  const pass = "r6-tentative-pass-one";
  const backing = SecureStorage.memory();
  let failDelete = false;
  let blockWrite = false;
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const reached = new Promise<void>((r) => (entered = r));

  setSecureStoreForTest({
    read: (a) => backing.read(a),
    write: async (a) => {
      if (blockWrite && a.key === key) {
        blockWrite = false;
        entered();
        await gate;
      }
      return backing.write(a);
    },
    containsKey: (a) => backing.containsKey(a),
    delete: async (a) => {
      if (failDelete && a.key.includes(name)) throw new Error("delete-fail");
      return backing.delete(a);
    },
  });
  setLocalAuthForTest({
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => true,
    stopAuthentication: async () => true,
  });

  let flight: Promise<void> | undefined;
  try {
    for (const n of [name, control]) {
      const d = createProtectedWallet(n, pass, "12", pass, false);
      expect(d).toBeTruthy();
      expect(saveGeneratedWallet(d!, null)).toBe(true);
      const w = wallets().find((x) => x.name === n)!;
      finishVerifiedBackup(w.name, w.address);
    }
    await setBiometricTxSigningEnabled(true, pass);

    failDelete = true;
    await expect(revokeWalletBiometrics(name)).rejects.toThrow("system-auth-revoke-failed");
    expect(canUseBiometricTxSigning(name)).toBe(false);
    expect(JSON.parse(getBridge().getAppPrefs()).pendingBiometricRevocations).toContain(name);

    blockWrite = true;
    flight = setBiometricTxSigningEnabled(true, pass);
    await reached;
    expect(canUseBiometricTxSigning(name)).toBe(false);

    const target = wallets().find((x) => x.name === name)!;
    expect(() => detachWalletSigner("wrong-pass", target)).toThrow();
    expect(canUseBiometricTxSigning(name)).toBe(false);
    expect(pendingBiometricRevocations()).toContain(name);
    expect(JSON.parse(getBridge().getAppPrefs()).pendingBiometricRevocations).toContain(name);

    release();
    await expect(flight).rejects.toThrow("authorization-context-changed");
    expect(canUseBiometricTxSigning(name)).toBe(false);
    expect(pendingBiometricRevocations()).toContain(name);
    expect(JSON.parse(getBridge().getAppPrefs()).pendingBiometricRevocations).toContain(name);
    expect(await backing.containsKey({ key })).toBe(true);
    expect(await backing.containsKey({ key: receipt })).toBe(true);
  } finally {
    release();
    if (flight) await flight.catch(() => undefined);
    failDelete = false;
    await reconcilePendingBiometricRevocations().catch(() => undefined);
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});

test("Batch1 R6 (P1-B): post-commit renewal persistence failure reports passphrase committed with partial-recovery-required", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);
  const name = "R6TentativeRollback";
  const pass = "r6-tentative-pass-one";
  const next = "r6-tentative-pass-two";
  const backing = SecureStorage.memory();
  setSecureStoreForTest(backing);
  setLocalAuthForTest({
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => true,
    stopAuthentication: async () => true,
  });

  try {
    await setBiometricTxSigningEnabled(true, pass);
    const beforeSlot = getBridge().systemAuthSlotId(network(), name);

    setPrefsWriterForTest(() => {
      throw new Error("renewal-prefs-failure");
    });
    const res = await reprotectWalletPasscodeWithOutcome(pass, next, next, false);
    setPrefsWriterForTest(null);

    expect(res.passphraseCommitted).toBe(true);
    expect(res.biometricRenewalStatus).toBe("partial-recovery-required");
    expect(res.failedBiometricWallets).toContain(name);
    expect(lastPassphraseRotationResult()?.passphraseCommitted).toBe(true);
    expect(lastPassphraseRotationResult()?.biometricRenewalStatus).toBe("partial-recovery-required");
    expect(statusBanner()).toBe(t("security.appPassphraseChangedBiometricsIncomplete"));
    expect(getBridge().verifyAppPassphrase(pass)).toBe(false);
    expect(getBridge().verifyAppPassphrase(next)).toBe(true);
    expect(getBridge().systemAuthSlotId(network(), name)).not.toBe(beforeSlot);
    expect(canUseBiometricTxSigning(name)).toBe(false);
    expect(isBiometricTxSigningUnavailable()).toBe(true);
  } finally {
    setPrefsWriterForTest(null);
    await reconcilePendingBiometricRevocations().catch(() => undefined);
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});

test("Batch1 R6 (P1-C): final synchronous handoff blocks dispatch on last-microtask disable or generation bump", async () => {
  const name = "R6DispatchWallet";
  let slot = "r6-slot-v1";
  const key = `fresnica:sysauth:v2:${name}`;
  const receipt = `fresnica:sysauth-receipt:v1:${name}`;
  const w = { name, address: "r6-synthetic-address", network: "mainnet", protected: true, walletType: "mnemonic" } as WalletSummary;
  const inventory = [w];
  const auth = {
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => true,
    stopAuthentication: async () => true,
  };
  const fakeBridge = {
    persistent: false,
    systemAuthSlotId: () => slot,
    verifyAppPassphrase: (p: string) => p === "synthetic-pass",
  } as unknown as FresnicaBridge;

  let persisted = { enabled: true, pending: [] as string[] };
  const ctl = createCredentialStoreController({
    getBridge: () => fakeBridge,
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
    writePrefsStrict: () => {
      persisted = {
        enabled: ctl.biometricTxSigningEnabled(),
        pending: [...ctl.pendingBiometricRevocations()],
      };
    },
    setStatusBanner: () => {},
    logEvent: () => {},
  });

  const backing = SecureStorage.memory();
  await backing.write({ key, value: JSON.stringify({ slotId: slot, unlockKeyB64: "inert-placeholder" }) });
  await backing.write({ key: receipt, value: slot });

  let mode: "none" | "disable" | "slot-change" = "none";
  let disableFlight: Promise<void> | undefined;
  let calls = 0;
  let disabledBeforeCall = false;

  ctl.setSecureStoreForTest({
    read: (a) => backing.read(a),
    write: async (a) => {
      await backing.write(a);
      if (a.key === receipt && mode === "disable") {
        mode = "none";
        queueMicrotask(() =>
          queueMicrotask(() => {
            disableFlight = ctl.setBiometricTxSigningEnabled(false, "synthetic-pass").catch(() => undefined);
          }),
        );
      } else if (a.key === receipt && mode === "slot-change") {
        mode = "none";
        queueMicrotask(() =>
          queueMicrotask(() => {
            slot = "r6-slot-v2";
          }),
        );
      }
    },
    containsKey: (a) => backing.containsKey(a),
    delete: (a) => backing.delete(a),
  });

  ctl.biometricTxSigningEnabled.set(true);
  await ctl.refreshBiometricEnrollments();
  expect(ctl.canUseBiometricTxSigning(name)).toBe(true);

  // 1. Healthy non-revoked call dispatches exactly once.
  await ctl.withBiometricUnlockKey(
    "healthy-inert-op",
    ({ assertAuthorized }) => {
      assertAuthorized();
      calls += 1;
    },
    { signal: new AbortController().signal, isCurrent: () => true },
  );
  expect(calls).toBe(1);

  // 2. Last-microtask global disable blocks dispatch completely.
  calls = 0;
  mode = "disable";
  await expect(
    ctl.withBiometricUnlockKey(
      "disabled-inert-op",
      () => {
        calls += 1;
        disabledBeforeCall = !persisted.enabled;
      },
      { signal: new AbortController().signal, isCurrent: () => true },
    ),
  ).rejects.toThrow();
  if (disableFlight) await disableFlight;
  expect(calls).toBe(0);
  expect(disabledBeforeCall).toBe(false);

  // 3. Last-microtask slot rotation blocks dispatch completely.
  await ctl.reconcilePendingBiometricRevocations();
  await backing.write({ key, value: JSON.stringify({ slotId: slot, unlockKeyB64: "inert-placeholder" }) });
  await backing.write({ key: receipt, value: slot });
  ctl.biometricTxSigningEnabled.set(true);
  await ctl.refreshBiometricEnrollments();
  expect(ctl.canUseBiometricTxSigning(name)).toBe(true);

  calls = 0;
  mode = "slot-change";
  await expect(
    ctl.withBiometricUnlockKey(
      "slot-changed-inert-op",
      () => {
        calls += 1;
      },
      { signal: new AbortController().signal, isCurrent: () => true },
    ),
  ).rejects.toThrow();
  expect(calls).toBe(0);
});

test("Batch1 R6 (P2): reactive computed authorization and unavailable signals update immediately when revocation begins", async () => {
  const name = "R6ReactiveWallet";
  const slot = "r6-reactive-slot";
  const key = `fresnica:sysauth:v2:${name}`;
  const receipt = `fresnica:sysauth-receipt:v1:${name}`;
  const w = { name, address: "r6-reactive-addr", network: "mainnet", protected: true, walletType: "mnemonic" } as WalletSummary;
  const inventory = [w];
  const auth = {
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => true,
    stopAuthentication: async () => true,
  };
  const bridge = { persistent: false, systemAuthSlotId: () => slot } as unknown as FresnicaBridge;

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

  const backing = SecureStorage.memory();
  await backing.write({ key, value: JSON.stringify({ slotId: slot, unlockKeyB64: "inert-placeholder" }) });
  await backing.write({ key: receipt, value: slot });

  let release!: () => void;
  let entered!: () => void;
  let block = true;
  const gate = new Promise<void>((r) => (release = r));
  const reached = new Promise<void>((r) => (entered = r));
  ctl.setSecureStoreForTest({
    read: (a) => backing.read(a),
    write: (a) => backing.write(a),
    containsKey: (a) => backing.containsKey(a),
    delete: async (a) => {
      if (block) {
        block = false;
        entered();
        await gate;
      }
      return backing.delete(a);
    },
  });

  ctl.biometricTxSigningEnabled.set(true);
  await ctl.refreshBiometricEnrollments();

  const reactiveEligible = computed(() => ctl.canUseBiometricTxSigning(name));
  const reactiveUnavailable = computed(() => ctl.isBiometricTxSigningUnavailable());
  expect(reactiveEligible()).toBe(true);
  expect(reactiveUnavailable()).toBe(false);

  const flight = ctl.revokeWalletBiometrics(name);
  try {
    await reached;
    expect(ctl.pendingBiometricRevocations()).toContain(name);
    expect(ctl.canUseBiometricTxSigning(name)).toBe(false);
    expect(reactiveEligible()).toBe(false);
    expect(reactiveUnavailable()).toBe(true);
  } finally {
    release();
    await flight.catch(() => undefined);
  }
});
