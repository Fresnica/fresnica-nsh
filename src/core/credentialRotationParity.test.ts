import { expect, test } from "nsh/test";
import { SecureStorage } from "nsh-secure-storage";
import {
  biometricTxSigningEnabled,
  bootstrapWallet,
  canUseBiometricTxSigning,
  createProtectedWallet,
  finishVerifiedBackup,
  getBridge,
  isBiometricTxSigningUnavailable,
  isWalletBiometricEnrolled,
  network,
  pendingBiometricRevocations,
  reconcilePendingBiometricRevocations,
  reprotectWalletPasscode,
  revokeWalletBiometrics,
  saveGeneratedWallet,
  selectWallet,
  setAppLockEnabled,
  setBiometricTxSigningEnabled,
  setLocalAuthForTest,
  setSecureStoreForTest,
  wallets,
} from "../state/wallet";

test("Batch1 R5: single-wallet durable revocation survives reprotectWalletPasscode while healthy sibling renews", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);
  const backing = SecureStorage.memory();
  const revokedName = "R5RevokedRotate";
  const controlName = "R5HealthyRotate";
  const revokedKey = `fresnica:sysauth:v2:${revokedName}`;
  const revokedReceipt = `fresnica:sysauth-receipt:v1:${revokedName}`;
  const pass = "r5-unified-pass-one";
  const next = "r5-unified-pass-two";
  let failDelete = false;
  let biometricPrompts = 0;

  setSecureStoreForTest({
    read: (a) => backing.read(a),
    write: (a) => backing.write(a),
    containsKey: (a) => backing.containsKey(a),
    delete: async (a) => {
      if (failDelete && a.key.includes(revokedName)) throw new Error("pending-delete-fault");
      return backing.delete(a);
    },
  });
  setLocalAuthForTest({
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => {
      biometricPrompts += 1;
      return true;
    },
    stopAuthentication: async () => true,
  });

  try {
    for (const n of [revokedName, controlName]) {
      const draft = createProtectedWallet(n, pass, "12", pass, false);
      expect(draft).toBeTruthy();
      expect(saveGeneratedWallet(draft!, null)).toBe(true);
      const w = wallets().find((x) => x.name === n)!;
      expect(w).toBeTruthy();
      finishVerifiedBackup(w.name, w.address);
    }
    await setBiometricTxSigningEnabled(true, pass);
    expect(canUseBiometricTxSigning(revokedName)).toBe(true);
    expect(canUseBiometricTxSigning(controlName)).toBe(true);

    failDelete = true;
    await expect(revokeWalletBiometrics(revokedName)).rejects.toThrow("system-auth-revoke-failed");
    expect(pendingBiometricRevocations()).toContain(revokedName);
    expect(JSON.parse(getBridge().getAppPrefs()).pendingBiometricRevocations).toContain(revokedName);
    expect(isWalletBiometricEnrolled(revokedName)).toBe(true);
    expect(isBiometricTxSigningUnavailable()).toBe(true);
    expect(canUseBiometricTxSigning(revokedName)).toBe(false);
    expect(canUseBiometricTxSigning(controlName)).toBe(true);

    const oldSlot = getBridge().systemAuthSlotId(network(), revokedName);
    const beforePrompts = biometricPrompts;
    selectWallet(controlName);
    expect(await reprotectWalletPasscode(pass, next, next, false)).toBe(true);
    const rotatedSlot = getBridge().systemAuthSlotId(network(), revokedName);
    expect(rotatedSlot).not.toBe(oldSlot);

    expect(biometricTxSigningEnabled()).toBe(true);
    expect(canUseBiometricTxSigning(controlName)).toBe(true);
    expect(canUseBiometricTxSigning(revokedName)).toBe(false);
    expect(biometricPrompts).toBe(beforePrompts);
    expect(pendingBiometricRevocations()).toContain(revokedName);
    expect(JSON.parse(getBridge().getAppPrefs()).pendingBiometricRevocations).toContain(revokedName);
    expect(await backing.read({ key: revokedReceipt })).not.toBe(rotatedSlot);
    expect(await backing.containsKey({ key: revokedKey })).toBe(true);
  } finally {
    failDelete = false;
    await reconcilePendingBiometricRevocations().catch(() => undefined);
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});

test("Batch1 R5: global-disable cleanup intent survives unrelated passphrase rotation", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);
  const name = "R5RevokedRotate";
  const key = `fresnica:sysauth:v2:${name}`;
  const receipt = `fresnica:sysauth-receipt:v1:${name}`;
  const pass = "r5-unified-pass-two";
  const next = "r5-unified-pass-three";
  const backing = SecureStorage.memory();
  let failDelete = false;

  setSecureStoreForTest({
    read: (a) => backing.read(a),
    write: (a) => backing.write(a),
    containsKey: (a) => backing.containsKey(a),
    delete: async (a) => {
      if (failDelete && a.key.includes(name)) throw new Error("pending-global-delete-fault");
      return backing.delete(a);
    },
  });
  setLocalAuthForTest({
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => true,
    stopAuthentication: async () => true,
  });

  try {
    await setBiometricTxSigningEnabled(true, pass);
    expect(canUseBiometricTxSigning(name)).toBe(true);

    failDelete = true;
    await expect(setBiometricTxSigningEnabled(false, pass)).rejects.toThrow("system-auth-revoke-failed");
    expect(biometricTxSigningEnabled()).toBe(false);
    expect(pendingBiometricRevocations()).toContain(name);
    expect(JSON.parse(getBridge().getAppPrefs()).pendingBiometricRevocations).toContain(name);

    const beforeSlot = getBridge().systemAuthSlotId(network(), name);
    expect(await reprotectWalletPasscode(pass, next, next, false)).toBe(true);
    const afterSlot = getBridge().systemAuthSlotId(network(), name);
    expect(afterSlot).not.toBe(beforeSlot);

    expect(biometricTxSigningEnabled()).toBe(false);
    expect(canUseBiometricTxSigning(name)).toBe(false);
    expect(pendingBiometricRevocations()).toContain(name);
    expect(JSON.parse(getBridge().getAppPrefs()).pendingBiometricRevocations).toContain(name);
    expect(await backing.containsKey({ key })).toBe(true);
    expect(await backing.read({ key: receipt })).not.toBe(afterSlot);
  } finally {
    failDelete = false;
    await reconcilePendingBiometricRevocations().catch(() => undefined);
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});

test("Batch1 R5: concurrent global disable staged during passphrase rotation is never superseded by renewal", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);
  const name = "R5HealthyRotate";
  const key = `fresnica:sysauth:v2:${name}`;
  const receipt = `fresnica:sysauth-receipt:v1:${name}`;
  const pass = "r5-unified-pass-three";
  const next = "r5-unified-pass-four";
  const backing = SecureStorage.memory();
  let release!: () => void;
  let entered!: () => void;
  let blockRead = false;
  const gate = new Promise<void>((r) => (release = r));
  const reached = new Promise<void>((r) => (entered = r));

  setSecureStoreForTest({
    read: async (a) => {
      if (blockRead && a.key === receipt) {
        blockRead = false;
        entered();
        await gate;
      }
      return backing.read(a);
    },
    write: (a) => backing.write(a),
    containsKey: (a) => backing.containsKey(a),
    delete: (a) => backing.delete(a),
  });
  setLocalAuthForTest({
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => true,
    stopAuthentication: async () => true,
  });

  let flight: Promise<boolean> | undefined;
  try {
    await setBiometricTxSigningEnabled(true, pass);
    expect(canUseBiometricTxSigning(name)).toBe(true);
    const beforeSlot = getBridge().systemAuthSlotId(network(), name);

    blockRead = true;
    flight = reprotectWalletPasscode(pass, next, next, false);
    await reached;

    await expect(setBiometricTxSigningEnabled(false, pass)).rejects.toThrow("protection-busy");
    expect(biometricTxSigningEnabled()).toBe(false);
    expect(pendingBiometricRevocations()).toContain(name);
    expect(JSON.parse(getBridge().getAppPrefs()).pendingBiometricRevocations).toContain(name);

    release();
    expect(await flight).toBe(true);
    const afterSlot = getBridge().systemAuthSlotId(network(), name);
    expect(afterSlot).not.toBe(beforeSlot);

    expect(biometricTxSigningEnabled()).toBe(false);
    expect(canUseBiometricTxSigning(name)).toBe(false);
    expect(pendingBiometricRevocations()).toContain(name);
    expect(JSON.parse(getBridge().getAppPrefs()).pendingBiometricRevocations).toContain(name);
    expect(await backing.containsKey({ key })).toBe(true);
    expect(await backing.read({ key: receipt })).not.toBe(afterSlot);

    await reconcilePendingBiometricRevocations();
    expect(pendingBiometricRevocations()).not.toContain(name);
    expect(await backing.containsKey({ key })).toBe(false);
  } finally {
    release();
    if (flight) await flight.catch(() => undefined);
    await reconcilePendingBiometricRevocations().catch(() => undefined);
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});

test("Batch1 R5: revocation during explicit biometric prompt aborts enable; fresh explicit re-enroll succeeds", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);
  const name = "R5HealthyRotate";
  const pass = "r5-unified-pass-four";
  const backing = SecureStorage.memory();
  let enteredPrompt!: () => void;
  let releasePrompt!: () => void;
  let blockPrompt = false;
  const reachedPrompt = new Promise<void>((r) => (enteredPrompt = r));
  const promptGate = new Promise<void>((r) => (releasePrompt = r));

  setSecureStoreForTest(backing);
  setLocalAuthForTest({
    isDeviceSupported: async () => true,
    canCheckBiometrics: async () => true,
    authenticate: async () => {
      if (blockPrompt) {
        blockPrompt = false;
        enteredPrompt();
        await promptGate;
      }
      return true;
    },
    stopAuthentication: async () => true,
  });

  let enableFlight: Promise<void> | undefined;
  try {
    await setBiometricTxSigningEnabled(true, pass);
    expect(canUseBiometricTxSigning(name)).toBe(true);

    // Concurrent revocation landing mid-prompt must abort enable.
    blockPrompt = true;
    enableFlight = setBiometricTxSigningEnabled(true, pass);
    await reachedPrompt;
    await revokeWalletBiometrics(name);
    releasePrompt();
    await expect(enableFlight).rejects.toThrow("authorization-context-changed");
    expect(canUseBiometricTxSigning(name)).toBe(false);

    // Fresh explicit re-enable after revocation completes cleanly under a new generation.
    await setBiometricTxSigningEnabled(true, pass);
    expect(biometricTxSigningEnabled()).toBe(true);
    expect(canUseBiometricTxSigning(name)).toBe(true);
    expect(pendingBiometricRevocations()).not.toContain(name);
  } finally {
    releasePrompt();
    if (enableFlight) await enableFlight.catch(() => undefined);
    setSecureStoreForTest(null);
    setLocalAuthForTest(null);
  }
});
