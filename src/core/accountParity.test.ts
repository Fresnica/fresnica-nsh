import { expect, test } from "nsh/test";
import type { FresnicaBridge } from "fresnica/native";
import {
  checkMnemonicWordFormat,
  checkStellarSecretFormat,
  isSupportedMnemonicImportLanguage,
  parseAccountImportIndex,
} from "./ref/capabilities/account/accountImportFormat";
import { createNetworkAccountRepository } from "./ref/capabilities/account/createNetworkAccountRepository";
import { mnemonicGenerationStrength } from "./ref/capabilities/account/newMnemonicLength";
import { isDeferredMnemonicSigner } from "./ref/capabilities/account/pendingMnemonicDraft";
import { findOrphanSignerIds, isWatchOnly } from "./ref/capabilities/account/walletInvariants";
import { discreetAccountLabel } from "./ref/discreetAccountLabel";
import { createAccountOperationsController, stellarHdPath } from "../state/accounts/accountOperations";
import { createNshMutableAccountRepository } from "../state/accounts/nshAccountRepository";
import { createNshAccountSignerRepository, nshAccountId } from "../state/security/nshSecurityPorts";
import {
  addWatchOnlyWallet,
  attachWalletMnemonic,
  bootstrapWallet,
  canConvertToWatchOnly,
  convertAccountToWatchOnly,
  createProtectedWallet,
  DEFAULT_NEW_MNEMONIC_WORD_COUNT,
  deriveHdWallet,
  detachWalletSigner,
  findOrphanSigners,
  finishVerifiedBackup,
  getBridge,
  importMnemonicWallet,
  importSecretWallet,
  isWalletBackupDeferred,
  isWalletReadOnly,
  listHdSourceCandidates,
  moveWallet,
  network,
  removeSelectedWallet,
  renameWallet,
  saveGeneratedWallet,
  selectedWallet,
  selectWallet,
  setAppLockEnabled,
  setWalletHidden,
  wallets,
} from "../state/wallet";
import type { WalletSummary } from "../types";

const PHRASE =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PASS = "batch2-parity-unified-pass";

test("Batch2 (C4): verbatim pure-TS helpers drive real NSH consumer outcomes", () => {
  expect(DEFAULT_NEW_MNEMONIC_WORD_COUNT).toBe("24");
  expect(mnemonicGenerationStrength("24")).toBe(256);
  expect(mnemonicGenerationStrength("12")).toBe(128);

  expect(checkMnemonicWordFormat(PHRASE)).toBe("valid");
  expect(checkMnemonicWordFormat("not enough words")).toBe("invalid");
  expect(checkStellarSecretFormat("SINVALID")).toBe("invalid");
  expect(checkStellarSecretFormat("SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN")).toBe("valid");
  expect(isSupportedMnemonicImportLanguage("english")).toBe(true);
  expect(isSupportedMnemonicImportLanguage("klingon")).toBe(false);
  expect(parseAccountImportIndex("0")).toBe(0);
  expect(parseAccountImportIndex("2147483647")).toBe(2147483647);
  expect(parseAccountImportIndex("2147483648")).toBeUndefined();
  expect(parseAccountImportIndex("-1")).toBeUndefined();
  expect(stellarHdPath(0)).toBe("m/44'/148'/0'");

  const watch: WalletSummary = {
    name: "Watch",
    address: "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR",
    network: "mainnet",
    protected: false,
    walletType: "watch-only",
  };
  const contract: WalletSummary = {
    name: "Contract",
    address: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    network: "mainnet",
    protected: true,
    walletType: "secret",
  };
  const classicSigner: WalletSummary = {
    name: "Signer",
    address: "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR",
    network: "mainnet",
    protected: true,
    walletType: "mnemonic",
  };
  expect(isWalletReadOnly(watch)).toBe(true);
  expect(isWalletReadOnly(contract)).toBe(true);
  expect(isWalletReadOnly(classicSigner)).toBe(false);

  expect(discreetAccountLabel({ label: "Main Checking", address: watch.address })).toBe("Main Checking");
  expect(discreetAccountLabel({ label: watch.address, address: watch.address })).toBeUndefined();
  expect(isWatchOnly("acc-empty", [])).toBe(true);
  expect(findOrphanSignerIds([{ id: "s1", publicKey: "G", kind: "protected-software", createdAt: new Date(0), updatedAt: new Date(0) }], [])).toEqual(["s1"]);
  expect(isDeferredMnemonicSigner({ id: "s1", publicKey: "G", kind: "protected-software", recoveryKind: "mnemonic", backupState: "deferred", envelopeJson: "enc-1", createdAt: new Date(0), updatedAt: new Date(0) })).toBe(true);
});

test("Batch2 (C4): mutable repository genuinely drives moveAccount, renameAccount, setAccountHidden, and network scoping", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);

  const wA = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
  const wB = "GBBM6BKZPEHWYO3E3YKREDPQXMS4VK35YLNU7NFBRI26RAN7GI5POFBB";
  expect(addWatchOnlyWallet(wA, "AcctA")).toBe(true);
  expect(addWatchOnlyWallet(wB, "AcctB")).toBe(true);

  const before = wallets().map((w) => w.name);
  const idxB = before.indexOf("AcctB");
  const idxA = before.indexOf("AcctA");
  expect(idxA).toBeGreaterThanOrEqual(0);
  expect(idxB).toBeGreaterThan(idxA);

  // Real moveWallet -> verbatim moveAccount -> real setAccountSortOrders persistence
  moveWallet("AcctB", wB, -1);
  const after = wallets().map((w) => w.name);
  expect(after.indexOf("AcctB")).toBeLessThan(after.indexOf("AcctA"));

  // Real renameWallet -> verbatim renameAccount -> real bridge.renameWallet
  const renamed = renameWallet("AcctB", "Savings", { network: network(), name: "AcctB", address: wB });
  expect(renamed.label).toBe("Savings");
  expect(wallets().find((w) => w.name === "AcctB")?.label).toBe("Savings");

  // Real setWalletHidden -> verbatim accountVisibility -> real bridge.setWalletHiddenForAccount
  const hidden = setWalletHidden("AcctB", true, { network: network(), name: "AcctB", address: wB });
  expect(hidden.hidden).toBe(true);
  expect(() => setWalletHidden("AcctA", true, { network: network(), name: "AcctA", address: wA })).toThrow();

  // Restore visibility
  const restored = setWalletHidden("AcctB", false, { network: network(), name: "AcctB", address: wB });
  expect(restored.hidden).toBe(false);

  // createNetworkAccountRepository rejects network mismatch
  const mutRepo = createNshMutableAccountRepository({
    getBridge,
    getNetwork: () => network(),
    getWallets: () => wallets(),
    getWalletOrder: () => [],
    commitWalletOrder: () => {},
  });
  const scoped = createNetworkAccountRepository(mutRepo, "mainnet");
  expect(scoped.listAccounts().every((a) => a.networkId === "mainnet")).toBe(true);
  expect(findOrphanSigners()).toEqual([]);
});

test("Batch2 (C2): mnemonic options, atomic visible watch-only upgrade, and C-address rejection", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);

  // Contract C... watch-only rejected cleanly at vendor validate_record boundary
  expect(addWatchOnlyWallet("CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4", "ContractWatch")).toBe(false);

  // Import with index 0, index 1, and mnemonic passphrase yield distinct Classic addresses
  expect(importMnemonicWallet("Mnem0", PHRASE, PASS, PASS, false, { accountIndex: 0, language: "english" })).toBe(true);
  const addr0 = wallets().find((w) => w.name === "Mnem0")!.address;
  expect(importMnemonicWallet("Mnem1", PHRASE, PASS, "", false, { accountIndex: 1, language: "english" })).toBe(true);
  const addr1 = wallets().find((w) => w.name === "Mnem1")!.address;
  expect(importMnemonicWallet("MnemPass", PHRASE, PASS, "", false, { accountIndex: 0, mnemonicPassphrase: "salt", language: "english" })).toBe(true);
  const addrPass = wallets().find((w) => w.name === "MnemPass")!.address;

  expect(addr0).not.toBe(addr1);
  expect(addr0).not.toBe(addrPass);

  // Duplicate protected import rejected
  expect(importMnemonicWallet("Dup0", PHRASE, PASS, "", false, { accountIndex: 0, language: "english" })).toBe(false);

  // Rename Mnem1 -> convert to watch-only (preserves label!) -> re-import under new name upgrades IN PLACE
  renameWallet("Mnem1", "KeptLabel", { network: network(), name: "Mnem1", address: addr1 });
  expect(canConvertToWatchOnly({ network: network(), name: "Mnem1", address: addr1 })).toBe(true);
  const conv = await convertAccountToWatchOnly({
    target: { network: network(), name: "Mnem1", address: addr1 },
    passcode: PASS,
    backupAcknowledged: true,
    signal: new AbortController().signal,
  });
  expect(conv.committed).toBe(true);
  expect(conv.wallet.protected).toBe(false);
  expect(conv.wallet.label).toBe("KeptLabel");
  expect(wallets().find((w) => w.name === "Mnem1")?.protected).toBe(false);
  expect(wallets().find((w) => w.name === "Mnem1")?.label).toBe("KeptLabel");

  // Importing same mnemonic index 1 upgrades visible watch-only "Mnem1" atomically instead of creating "OtherName"
  expect(importMnemonicWallet("OtherName", PHRASE, PASS, "", false, { accountIndex: 1, language: "english" })).toBe(true);
  expect(wallets().some((w) => w.name === "OtherName")).toBe(false);
  expect(wallets().find((w) => w.name === "Mnem1")?.protected).toBe(true);
  expect(wallets().find((w) => w.name === "Mnem1")?.label).toBe("KeptLabel");

  // Detach via sync facade + re-attach with explicit index 1 & language preserves label
  detachWalletSigner(PASS, { network: network(), name: "Mnem1", address: addr1 });
  await new Promise((r) => setTimeout(r, 20));
  const reattached = attachWalletMnemonic(PHRASE, PASS, "", false, { network: network(), name: "Mnem1", address: addr1 }, { accountIndex: 1, language: "english" });
  expect(reattached.protected).toBe(true);
  expect(reattached.label).toBe("KeptLabel");

  // Importing matching secret key over a visible watch-only account also upgrades in place
  const sec = "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN";
  const secAddr = "GDF7SRE3D3Q3G53I3E73S2Y362Z3G4K4J6N2F4B4M5X7Y6V5C3B2A1Z0";
  void secAddr;
  expect(importSecretWallet("SecTemp", sec, PASS, "", false)).toBe(true);
  const actualSecAddr = wallets().find((w) => w.name === "SecTemp")!.address;
  detachWalletSigner(PASS, { network: network(), name: "SecTemp", address: actualSecAddr });
  renameWallet("SecTemp", "SecLabel", { network: network(), name: "SecTemp", address: actualSecAddr });
  expect(importSecretWallet("SecNewName", sec, PASS, "", false)).toBe(true);
  expect(wallets().some((w) => w.name === "SecNewName")).toBe(false);
  expect(wallets().find((w) => w.name === "SecTemp")?.protected).toBe(true);
  expect(wallets().find((w) => w.name === "SecTemp")?.label).toBe("SecLabel");
});

test("Batch2 (C3): HD derive binds explicit user-selected source, enforces verified backup and index 0..0x7fffffff", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);

  const draft = createProtectedWallet("UnverifiedSrc", PASS, "12", PASS, false);
  expect(draft).toBeTruthy();
  expect(saveGeneratedWallet(draft!, null)).toBe(true);
  const unverified = wallets().find((w) => w.name === "UnverifiedSrc")!;
  expect(isWalletBackupDeferred("UnverifiedSrc")).toBe(true);
  expect(canConvertToWatchOnly({ network: network(), name: unverified.name, address: unverified.address })).toBe(false);

  // Unverified backup source must NOT appear in HD candidates and must fail delete/derive
  expect(listHdSourceCandidates().some((c) => c.signerPublicKey === unverified.address)).toBe(false);
  expect(() =>
    deriveHdWallet("BadChild", 0, PASS, { network: network(), name: unverified.name, address: unverified.address }),
  ).toThrow("hd-source-not-eligible");
  expect(removeSelectedWallet({ network: network(), name: unverified.name, address: unverified.address })).toBe(false);

  // Verify backup -> becomes eligible HD source
  finishVerifiedBackup(unverified.name, unverified.address);
  expect(isWalletBackupDeferred("UnverifiedSrc")).toBe(false);
  expect(listHdSourceCandidates().some((c) => c.signerPublicKey === unverified.address)).toBe(true);

  // Select a DIFFERENT wallet as selectedWallet() and prove HD derive uses EXPLICIT source (NOT selectedWallet())
  expect(addWatchOnlyWallet("GBBM6BKZPEHWYO3E3YKREDPQXMS4VK35YLNU7NFBRI26RAN7GI5POFBB", "DifferentSelected")).toBe(true);
  selectWallet("DifferentSelected");
  expect(selectedWallet()?.name).toBe("DifferentSelected");

  // Index > 0x7fffffff rejected
  expect(() =>
    deriveHdWallet("TooHigh", 0x8000_0000, PASS, { network: network(), name: unverified.name, address: unverified.address }),
  ).toThrow("invalid-derivation-index");

  // Deriving index 2 explicitly from UnverifiedSrc succeeds while selectedWallet() is DifferentSelected
  const child = deriveHdWallet("ExplicitChild", 2, PASS, { network: network(), name: unverified.name, address: unverified.address });
  expect(child.protected).toBe(true);
  expect(child.address).not.toBe(unverified.address);

  // Index 0 is accepted as a valid index (not rejected as falsy/invalid; duplicate of root address reports duplicate)
  expect(() =>
    deriveHdWallet("Idx0", 0, PASS, { network: network(), name: unverified.name, address: unverified.address }),
  ).toThrow("duplicate-account-identity");
});

test("Batch2 (C1): post-commit cleanup failure marks pendingAccountCleanups and never rolls back revocation", () => {
  const w: WalletSummary = {
    name: "CleanupTarget",
    address: "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR",
    network: "mainnet",
    protected: true,
    walletType: "mnemonic",
    backupPending: false,
  };
  let rolledBack = 0;
  let staged = 0;
  const fakeBridge = {
    systemAuthSlotId: () => "slot-1",
    detachWalletSignerChecked: () =>
      JSON.stringify({
        wallet: { ...w, protected: false, walletType: "watch-only" },
        detached: true,
        cleanupPending: true,
        cleanupErrors: ["testnet:dapp-db-busy"],
      }),
    removeWalletChecked: () =>
      JSON.stringify({
        deleted: true,
        cleanupPending: true,
        cleanupErrors: ["ledger:mainnet:io-error"],
      }),
  } as unknown as FresnicaBridge;

  const ops = createAccountOperationsController({
    getBridge: () => fakeBridge,
    getNetwork: () => "mainnet",
    getWallets: () => [w],
    getWalletOrder: () => [],
    commitWalletOrder: () => {},
    getScopeEpoch: () => 1,
    getAuthGeneration: () => 1,
    isProtectionExclusiveBlocked: () => false,
    runProtectionExclusive: (work) => work(),
    stageAccountMutationRevocation: (name) => {
      staged += 1;
      return {
        tokens: new Map([[name, staged]]),
        previousDisposals: new Map(),
        alreadyRevoked: new Set(),
      };
    },
    rollbackAccountMutationRevocation: () => {
      rolledBack += 1;
    },
    reconcilePendingBiometricRevocations: async () => [],
    clearDeferredBackupFor: () => {},
    onAccountRenamed: () => {},
    onAccountVisibilityChanged: () => {},
    onAccountDetached: () => {
      throw new Error("ui-refresh-glitch");
    },
    onAccountDeletedCommitted: () => {
      throw new Error("cache-clear-glitch");
    },
    onReloadState: () => {},
    onHdDerived: () => {},
  });

  // Committed detach with cleanup error must NOT roll back revocation and MUST record pendingAccountCleanups
  const detached = ops.detachWalletSignerSync(PASS, w);
  expect(detached.protected).toBe(false);
  expect(rolledBack).toBe(0);
  expect(ops.pendingAccountCleanups().some((x) => x.includes("detach:CleanupTarget:testnet:dapp-db-busy"))).toBe(true);
  expect(ops.pendingAccountCleanups().some((x) => x.includes("ui-refresh-glitch"))).toBe(true);

  // Committed delete with cleanup error must return deleted=true, NOT roll back, and record pendingAccountCleanups
  const del = ops.deleteAccountChecked({ name: w.name, address: w.address, network: "mainnet" });
  expect(del.deleted).toBe(true);
  expect(del.cleanupPending).toBe(true);
  expect(rolledBack).toBe(0);
  expect(ops.pendingAccountCleanups().some((x) => x.includes("delete:CleanupTarget:ledger:mainnet:io-error"))).toBe(true);
  expect(ops.pendingAccountCleanups().some((x) => x.includes("cache-clear-glitch"))).toBe(true);
});

test("Batch2 (C3/Polish A): unknown backupPending on mnemonic stays deferred; secret maps to not-required", () => {
  const mnemUnknown: WalletSummary = {
    name: "UnknownBackup",
    address: "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR",
    network: "mainnet",
    protected: true,
    walletType: "mnemonic",
  };
  const secretWallet: WalletSummary = {
    name: "SecretKey",
    address: "GBBM6BKZPEHWYO3E3YKREDPQXMS4VK35YLNU7NFBRI26RAN7GI5POFBB",
    network: "mainnet",
    protected: true,
    walletType: "secret",
  };
  const fakeBridge = {
    systemAuthSlotId: () => "slot-test",
  } as unknown as FresnicaBridge;

  const signerRepo = createNshAccountSignerRepository({
    getWallets: () => [mnemUnknown, secretWallet],
    getNetwork: () => "mainnet",
    getBridge: () => fakeBridge,
  });

  const mnemSigner = signerRepo.getSigner(nshAccountId(mnemUnknown));
  expect(mnemSigner?.recoveryKind).toBe("mnemonic");
  expect(mnemSigner?.backupState).toBe("deferred");

  const secretSigner = signerRepo.getSigner(nshAccountId(secretWallet));
  expect(secretSigner?.recoveryKind).toBe("secret");
  expect(secretSigner?.backupState).toBe("not-required");

  const ops = createAccountOperationsController({
    getBridge: () => fakeBridge,
    getNetwork: () => "mainnet",
    getWallets: () => [mnemUnknown, secretWallet],
    getWalletOrder: () => [],
    commitWalletOrder: () => {},
    getScopeEpoch: () => 1,
    getAuthGeneration: () => 1,
    isProtectionExclusiveBlocked: () => false,
    runProtectionExclusive: (work) => work(),
    stageAccountMutationRevocation: (name) => ({
      tokens: new Map([[name, 1]]),
      previousDisposals: new Map(),
      alreadyRevoked: new Set(),
    }),
    rollbackAccountMutationRevocation: () => {},
    reconcilePendingBiometricRevocations: async () => [],
    clearDeferredBackupFor: () => {},
    onAccountRenamed: () => {},
    onAccountVisibilityChanged: () => {},
    onAccountDetached: () => {},
    onAccountDeletedCommitted: () => {},
    onReloadState: () => {},
    onHdDerived: () => {},
  });

  expect(ops.listHdSourceCandidates()).toEqual([]);
  expect(ops.canConvertToWatchOnly({ network: "mainnet", name: mnemUnknown.name, address: mnemUnknown.address })).toBe(false);
});
