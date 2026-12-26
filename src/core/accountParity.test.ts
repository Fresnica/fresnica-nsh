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
  attachWalletSecret,
  deferredBackupWalletNames,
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
  stopLedgerReadLifecycle,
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

const yieldMacrotask = () => new Promise<void>((r) => setTimeout(r, 0));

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
  await yieldMacrotask();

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
  await yieldMacrotask();

  // Importing same mnemonic index 1 upgrades visible watch-only "Mnem1" atomically instead of creating "OtherName"
  expect(importMnemonicWallet("OtherName", PHRASE, PASS, "", false, { accountIndex: 1, language: "english" })).toBe(true);
  await yieldMacrotask();
  expect(wallets().some((w) => w.name === "OtherName")).toBe(false);
  expect(wallets().find((w) => w.name === "Mnem1")?.protected).toBe(true);
  expect(wallets().find((w) => w.name === "Mnem1")?.label).toBe("KeptLabel");

  // Detach via sync facade + re-attach with explicit index 1 & language preserves label
  detachWalletSigner(PASS, { network: network(), name: "Mnem1", address: addr1 });
  await new Promise((r) => setTimeout(r, 20));
  const reattached = attachWalletMnemonic(PHRASE, PASS, "", false, { network: network(), name: "Mnem1", address: addr1 }, { accountIndex: 1, language: "english" });
  expect(reattached.protected).toBe(true);
  expect(reattached.label).toBe("KeptLabel");
  await yieldMacrotask();

  // Importing matching secret key over a visible watch-only account also upgrades in place
  const sec = "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN";
  const secAddr = "GDF7SRE3D3Q3G53I3E73S2Y362Z3G4K4J6N2F4B4M5X7Y6V5C3B2A1Z0";
  void secAddr;
  expect(importSecretWallet("SecTemp", sec, PASS, "", false)).toBe(true);
  const actualSecAddr = wallets().find((w) => w.name === "SecTemp")!.address;
  detachWalletSigner(PASS, { network: network(), name: "SecTemp", address: actualSecAddr });
  await yieldMacrotask();
  renameWallet("SecTemp", "SecLabel", { network: network(), name: "SecTemp", address: actualSecAddr });
  expect(importSecretWallet("SecNewName", sec, PASS, "", false)).toBe(true);
  expect(wallets().some((w) => w.name === "SecNewName")).toBe(false);
  expect(wallets().find((w) => w.name === "SecTemp")?.protected).toBe(true);
  expect(wallets().find((w) => w.name === "SecTemp")?.label).toBe("SecLabel");
  await new Promise((r) => setTimeout(r, 40));
  stopLedgerReadLifecycle();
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
  expect(addWatchOnlyWallet("GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY", "DifferentSelected")).toBe(true);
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

test("Batch2 R2 (Cat 1): identity binding enforced on rename, hide, attach, detach, and delete", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);

  const addrA = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";
  const addrB = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  expect(addWatchOnlyWallet(addrA, "BindA")).toBe(true);
  expect(addWatchOnlyWallet(addrB, "BindB")).toBe(true);

  const wA = wallets().find((w) => w.name === "BindA")!;
  const sec = "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN";

  // Missing target rejected on rename, hide, attachSecret, attachMnemonic
  expect(() => renameWallet("BindA", "NoTarget")).toThrow("account-not-found");
  expect(() => setWalletHidden("BindA", true)).toThrow("account-not-found");
  expect(() => attachWalletSecret(sec, PASS, PASS, false)).toThrow("watch-only-upgrade-unavailable");
  expect(() => attachWalletMnemonic(PHRASE, PASS, PASS, false)).toThrow("watch-only-upgrade-unavailable");

  // Wrong address or wrong network rejected
  expect(() => renameWallet("BindA", "WrongAddr", { network: "mainnet", name: "BindA", address: addrB })).toThrow("account-not-found");
  expect(() => renameWallet("BindA", "WrongNet", { network: "testnet", name: "BindA", address: addrA })).toThrow("account-not-found");
  expect(() => setWalletHidden("BindA", true, { network: "mainnet", name: "BindA", address: addrB })).toThrow("account-not-found");
  expect(() => attachWalletSecret(sec, PASS, PASS, false, { network: "mainnet", name: "BindA", address: addrB })).toThrow("watch-only-upgrade-unavailable");

  // Hidden watch-only rejected on attach
  setWalletHidden("BindA", true, wA);
  const wAHidden = wallets().find((w) => w.name === "BindA")!;
  expect(() => attachWalletSecret(sec, PASS, PASS, false, wAHidden)).toThrow("watch-only-upgrade-unavailable");
  expect(() => attachWalletMnemonic(PHRASE, PASS, PASS, false, wAHidden)).toThrow("watch-only-upgrade-unavailable");
  setWalletHidden("BindA", false, wAHidden);

  // removeWalletChecked rejects non-empty slot on watch-only
  expect(() => getBridge().removeWalletChecked("mainnet", "BindA", addrA, "stale-slot")).toThrow("account-removal-target-changed");

  // Protected wallet: removeWalletChecked & detachWalletSignerChecked reject EMPTY slot
  const wSec = wallets().find((w) => w.name === "Mnem0")!;
  expect(() => getBridge().removeWalletChecked("mainnet", wSec.name, wSec.address, "")).toThrow("account-removal-target-changed");
  expect(() => getBridge().detachWalletSignerChecked("mainnet", wSec.name, wSec.address, "", PASS)).toThrow("watch-only-conversion-retired");
});

test("Batch2 R2 (Cat 2): address uniqueness enforced and watch-only upgrade preserves original name/label", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);

  const addrWatch = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  expect(addWatchOnlyWallet(addrWatch, "UniqueWatch")).toBe(true);
  // Duplicate against visible watch-only rejected
  expect(addWatchOnlyWallet(addrWatch, "DupVisible")).toBe(false);

  const secDraft = createProtectedWallet("OrigNoLabel", PASS, "12", PASS, false);
  expect(secDraft).toBeTruthy();
  expect(saveGeneratedWallet(secDraft!, null)).toBe(true);
  const wTmp = wallets().find((w) => w.name === "OrigNoLabel")!;
  finishVerifiedBackup(wTmp.name, wTmp.address);
  // Duplicate against protected wallet rejected
  expect(addWatchOnlyWallet(wTmp.address, "DupProtected")).toBe(false);

  // Use existing Mnem0 (no custom label) for detach -> hide -> dup rejected -> upgrade in place preserves no label
  const wMnem0 = wallets().find((w) => w.name === "Mnem0")!;
  expect(wMnem0.label).toBeFalsy();
  detachWalletSigner(PASS, wMnem0);
  await new Promise((r) => setTimeout(r, 20));
  setWalletHidden("Mnem0", true, wallets().find((w) => w.name === "Mnem0")!);
  expect(addWatchOnlyWallet(wMnem0.address, "DupHidden")).toBe(false);

  // Restore -> upgrade in place under a DIFFERENT incoming name -> MUST NOT overwrite original name or invent label
  setWalletHidden("Mnem0", false, wallets().find((w) => w.name === "Mnem0")!);
  expect(importMnemonicWallet("ShouldNotBecomeLabel", PHRASE, PASS, "", false, { accountIndex: 0, language: "english" })).toBe(true);
  expect(wallets().some((w) => w.name === "ShouldNotBecomeLabel")).toBe(false);
  const upgraded = wallets().find((w) => w.name === "Mnem0")!;
  expect(upgraded.protected).toBe(true);
  expect(upgraded.label).toBeFalsy();
});

test("Batch2 R2 (Cat 3): HD derive rejects omitted source, hidden/secret/unverified sources before passphrase, and non-integer indices", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);

  const wSec = wallets().find((w) => w.name === "SecTemp")!;
  const wMnem = wallets().find((w) => w.name === "Mnem0")!;

  // Omitted explicitSource throws hd-source-not-eligible (never falls back to selectedWallet)
  selectWallet("Mnem0");
  expect(() => deriveHdWallet("NoSource", 1, PASS)).toThrow("hd-source-not-eligible");

  // Secret wallet rejected as HD source even with wrong passphrase
  expect(() => deriveHdWallet("FromSec", 1, "wrong-pass", wSec)).toThrow("hd-source-not-eligible");

  // Hidden confirmed mnemonic wallet rejected as HD source (TS + Rust) even with wrong passphrase
  setWalletHidden("Mnem0", true, wMnem);
  const wMnemHidden = wallets().find((w) => w.name === "Mnem0")!;
  expect(listHdSourceCandidates().some((c) => c.signerPublicKey === wMnem.address)).toBe(false);
  expect(() => deriveHdWallet("FromHidden", 1, "wrong-pass", wMnemHidden)).toThrow("hd-source-not-eligible");
  const mnemSlot = getBridge().systemAuthSlotId("mainnet", "Mnem0");
  expect(() =>
    getBridge().deriveHdWalletChecked("mainnet", "Mnem0", wMnem.address, mnemSlot, "FromHiddenRust", 1, "wrong-pass"),
  ).toThrow("hd-source-not-eligible");
  setWalletHidden("Mnem0", false, wMnemHidden);

  // Non-integer, negative, NaN, and > 0x7fffffff indices rejected
  const wMnemVis = wallets().find((w) => w.name === "Mnem0")!;
  for (const bad of [-1, 1.5, Number.NaN, 0x8000_0000]) {
    expect(() => deriveHdWallet("BadIdx", bad, PASS, wMnemVis)).toThrow("invalid-derivation-index");
  }
});

test("Batch2 R2 (Cat 4): pending backup blocks hide, delete, detach, HD derive; unknown walletType fails closed; prefs cannot override Rust truth", async () => {
  await bootstrapWallet();
  await setAppLockEnabled(false);

  const draft = createProtectedWallet("GuardMnem", PASS, "12", PASS, false);
  expect(draft).toBeTruthy();
  expect(saveGeneratedWallet(draft!, null)).toBe(true);
  const wDef = wallets().find((w) => w.name === "GuardMnem")!;

  // All 4 operations blocked while backup pending
  expect(isWalletBackupDeferred(wDef)).toBe(true);
  expect(() => setWalletHidden("GuardMnem", true, wDef)).toThrow();
  expect(removeSelectedWallet(wDef)).toBe(false);
  expect(canConvertToWatchOnly(wDef)).toBe(false);
  expect(() => detachWalletSigner(PASS, wDef)).toThrow("account-delete-requires-verified-backup");
  expect(() => deriveHdWallet("BadChild", 1, PASS, wDef)).toThrow("hd-source-not-eligible");

  // Verify backup on Rust -> persistent backupPending:false wins even if stale deferred prefs still contain name
  deferredBackupWalletNames.set(["GuardMnem"]);
  finishVerifiedBackup(wDef.name, wDef.address);
  const wVerified = wallets().find((w) => w.name === "GuardMnem")!;
  deferredBackupWalletNames.set(["GuardMnem"]);
  expect(isWalletBackupDeferred(wVerified)).toBe(false);
  deferredBackupWalletNames.set([]);

  // Unknown protected walletType fails closed in accountOperations
  const unknownWallet: WalletSummary = {
    name: "FutureKind",
    address: "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR",
    network: "mainnet",
    protected: true,
    walletType: "future-hw" as unknown as WalletSummary["walletType"],
  };
  const ops = createAccountOperationsController({
    getBridge: () => ({ systemAuthSlotId: () => "slot-x" } as unknown as FresnicaBridge),
    getNetwork: () => "mainnet",
    getWallets: () => [unknownWallet],
    getWalletOrder: () => [],
    commitWalletOrder: () => {},
    getScopeEpoch: () => 1,
    getAuthGeneration: () => 1,
    isProtectionExclusiveBlocked: () => false,
    runProtectionExclusive: (work) => work(),
    stageAccountMutationRevocation: (name) => ({ tokens: new Map([[name, 1]]), previousDisposals: new Map(), alreadyRevoked: new Set() }),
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
  expect(ops.isBackupPendingForAccount(unknownWallet)).toBe(true);
  expect(() => ops.setWalletHidden("FutureKind", true, unknownWallet)).toThrow("account-hide-requires-verified-backup");
  expect(() => ops.deleteAccountChecked(unknownWallet)).toThrow("account-delete-requires-verified-backup");
  expect(() => ops.detachWalletSignerSync(PASS, unknownWallet)).toThrow("account-delete-requires-verified-backup");
  expect(() => ops.deriveHdAccount({ source: unknownWallet, newName: "X", accountIndex: 1, passcode: PASS })).toThrow("hd-source-not-eligible");
});
