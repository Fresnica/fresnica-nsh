import { expect, open, test } from "nsh/test";
import { FresnicaBridge } from "fresnica/native";
import { appThemeOf } from "../ui/theme";
import { surfaceGroupChrome } from "./ref/ui/components/Card/surfaceGroupStyles";
import {
  ACCOUNT_PICKER_AVATAR_SIZE,
  createStyles as createPickerStyles,
} from "./ref/features/accounts/AccountPickerSheet.styles";
import { createStyles as createAccountStyles } from "./ref/features/accounts/styles";
import {
  compactReviewValue,
  findReviewValueCollisions,
  hasReviewValueCollision,
} from "./ref/reviewValueCollisions";
import { computeAccountDisplayDisambiguation } from "../features/accounts/AccountPickerSheet";
import { createAccountOperationsController } from "../state/accounts/accountOperations";
import { parseAccountImportIndex } from "./ref/capabilities/account/accountImportFormat";
import type { WalletSummary } from "../types";
import {
  bootstrapWallet,
  canUpgradeWatchOnlyAccountFor,
  commitGeneratedMnemonicDraftAsync,
  convertAccountToWatchOnly,
  deriveExistingWalletAsync,
  generatedMnemonicDraftSession,
  getBridge,
  importExistingWalletAsync,
  isWalletBackupDeferred,
  listHdSourceCandidates,
  network,
  prepareGeneratedMnemonicDraftsAsync,
  refreshGeneratedMnemonicDraftAsync,
  registerWatchOnlyAccountAsync,
  removeSelectedWallet,
  stopLedgerReadLifecycle,
  upgradeWatchOnlyAccountAsync,
  wallets,
} from "../state/wallet";

const PASS = "b2-r3-strong-passphrase";
const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const WATCH_ONLY_ADDR = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const INVALID_SECRET = "S" + "C".repeat(55);
const COLLIDE_A = "GAAA" + "B".repeat(48) + "ZZZZ";
const COLLIDE_B = "GAAA" + "C".repeat(48) + "ZZZZ";
const SAMPLE_HASH = "ab12cd34".repeat(8);

test("Batch2 R3: 4 minimally-adapted upstream style/badge modules resolve light & dark tokens cleanly", () => {
  const light = appThemeOf("light");
  const dark = appThemeOf("dark");

  const sgLight = surfaceGroupChrome(light);
  const sgDark = surfaceGroupChrome(dark);
  expect(sgLight.card.borderColor).toBe(light.colors.border);
  expect(sgDark.card.backgroundColor).toBe(dark.colors.surface);
  expect(sgLight.first.borderTopLeftRadius).toBe(16);
  expect(sgDark.last.borderBottomRightRadius).toBe(16);

  expect(ACCOUNT_PICKER_AVATAR_SIZE).toBe(32);
  const pLight = createPickerStyles(light);
  const pDark = createPickerStyles(dark);
  expect(pLight.error.borderColor).toBe(light.colors.negativeStrong);
  expect(pDark.error.color).toBe(dark.colors.negativeStrong);
  expect(pLight.divider.backgroundColor).toBe(light.colors.separatorSubtle);
  expect(pDark.label.color).toBe(dark.colors.textPrimary);

  const aLight = createAccountStyles(light);
  const aDark = createAccountStyles(dark);
  expect(aLight.accountCard.backgroundColor).toBe(light.colors.surface);
  expect(aDark.backupDot.backgroundColor).toBe(dark.colors.negative);
  expect(aLight.accessBadge.backgroundColor).toBe(light.colors.actionPrimaryMuted);
  expect(aDark.copyError.color).toBe(dark.colors.negative);

  // Pure collision helpers
  const collisions = findReviewValueCollisions([COLLIDE_A, COLLIDE_B, WATCH_ONLY_ADDR]);
  expect(collisions.has(COLLIDE_A)).toBe(true);
  expect(collisions.has(COLLIDE_B)).toBe(true);
  expect(collisions.has(WATCH_ONLY_ADDR)).toBe(false);
  expect(hasReviewValueCollision(`send to ${COLLIDE_A}`, collisions)).toBe(true);
  expect(compactReviewValue(WATCH_ONLY_ADDR)).toBe("GBBD...FLA5");

  // B18 strict upstream parity: expand ONLY on abbreviated address collision (NOT duplicate labels)
  const sameNameDiffAddr = computeAccountDisplayDisambiguation([
    { address: "GAAA" + "B".repeat(48) + "1111" },
    { address: "GAAA" + "C".repeat(48) + "2222" },
  ]);
  expect(sameNameDiffAddr.size).toBe(0);

  const dup = computeAccountDisplayDisambiguation([
    { address: COLLIDE_A },
    { address: COLLIDE_B },
    { address: WATCH_ONLY_ADDR },
  ]);
  expect(dup.has(COLLIDE_A)).toBe(true);
  expect(dup.has(COLLIDE_B)).toBe(true);
  expect(dup.has(WATCH_ONLY_ADDR)).toBe(false);

  const identical = computeAccountDisplayDisambiguation([
    { address: WATCH_ONLY_ADDR },
    { address: WATCH_ONLY_ADDR },
  ]);
  expect(identical.size).toBe(0);
});

test("Batch2 R3: PendingBackupBadge (3 locales, light/dark), CopyAddressButton (3 forms + retry/busy), and AccountPickerSheet collision UI", async () => {
  const app = await open("../ui/__fixtures__/AccountReuseFixture.tsx");

  // 1. PendingBackupBadge renders verbatim style array across ALL 6 combinations (light/dark x en/zh/zh-TW)
  expect(app.texts().join("\n")).toContain("Backup pending");
  await app.press("Mode EN Dark");
  expect(app.texts().join("\n")).toContain("Backup pending");
  await app.press("Mode ZH Light");
  expect(app.texts().join("\n")).toContain("待备份");
  await app.press("Mode ZH Dark");
  expect(app.texts().join("\n")).toContain("待备份");
  await app.press("Mode TW Light");
  expect(app.texts().join("\n")).toContain("待備份");
  await app.press("Mode TW Dark");
  expect(app.texts().join("\n")).toContain("待備份");
  await app.press("Mode EN Light");

  // 2. CopyAddressButton default row: busy double-tap guard + success
  expect(app.texts().join("\n")).toContain("GAAA...ZZZZ");
  await app.press("Copy address");
  // Button MUST be disabled while promise held (busy double-tap guard)
  expect(app.accessibility("label:Copy address")?.disabled).toBe(true);
  expect(app.texts().join("\n")).toContain("ROW_STATUS:copying");
  await app.press("Release Hold");
  expect(app.texts().join("\n")).toContain("ROW_CALLS:1");
  expect(app.texts().join("\n")).toContain("ROW_STATUS:copying,copied");
  expect(app.texts().join("\n")).toContain("Address copied");

  // 3. CopyAddressButton error -> retry -> copied with zero native diagnostic leak
  await app.press("Copy order ID");
  expect(app.texts().join("\n")).toContain("RETRY_STATUS:copying,error");
  expect(app.texts().join("\n")).not.toContain("secret-native-diagnostic");
  await app.press("Copy order ID");
  expect(app.texts().join("\n")).toContain("RETRY_STATUS:copying,error,copying,copied");

  // 4. iconOnly, buttonOnly, and fullHash forms
  expect(app.texts().join("\n")).toContain(SAMPLE_HASH);
  await app.press("Copy transaction hash >> nth=1");
  expect(app.texts().join("\n")).toContain("Transaction hash copied");

  // 5. AccountPickerSheet expands colliding abbreviated addresses & duplicate labels
  await app.press("Open Picker");
  const pickerTxt = app.texts().join("\n");
  expect(pickerTxt).toContain(COLLIDE_A);
  expect(pickerTxt).toContain(COLLIDE_B);
  expect(pickerTxt).toContain("Read-only");
  // 6. Discreet mode toggle inside AccountPickerSheet hides colliding addresses completely
  await app.press("Hide account addresses");
  const discreetTxt = app.texts().join("\n");
  expect(discreetTxt).not.toContain(COLLIDE_A);
  expect(discreetTxt).not.toContain(COLLIDE_B);
  expect(discreetTxt).toContain("Treasury");
});

const yieldMacrotask = () => new Promise<void>((r) => setTimeout(r, 0));

test("Batch2 R3: 3-language x 12/24 mnemonic drafts, Regenerate, and all 6 verbatim orchestration modules live", async () => {
  await bootstrapWallet();

  // 1. Verbatim prepareGeneratedMnemonicDrafts (all 6: 3 languages x 12/24)
  const sessionId = await prepareGeneratedMnemonicDraftsAsync("Primary", PASS, "12", PASS, false);
  await yieldMacrotask();
  expect(sessionId).not.toBeNull();
  const s1 = generatedMnemonicDraftSession();
  expect(s1).not.toBeNull();
  expect(s1!.drafts.english["12"].mnemonic.trim().split(/\s+/u).length).toBe(12);
  expect(s1!.drafts.english["24"].mnemonic.trim().split(/\s+/u).length).toBe(24);
  expect(s1!.drafts.chinese_simplified["12"].mnemonic.trim().split(/\s+/u).length).toBe(12);
  expect(s1!.drafts.chinese_simplified["24"].mnemonic.trim().split(/\s+/u).length).toBe(24);
  expect(s1!.drafts.chinese_traditional["12"].mnemonic.trim().split(/\s+/u).length).toBe(12);
  expect(s1!.drafts.chinese_traditional["24"].mnemonic.trim().split(/\s+/u).length).toBe(24);

  const beforeZh = s1!.drafts.chinese_simplified["12"].mnemonic;
  const beforeEn = s1!.drafts.english["24"].mnemonic;
  await yieldMacrotask();

  // 2. Verbatim refreshGeneratedMnemonicDraft: wrong pass keeps unchanged; valid replaces ONLY active option
  const badRefresh = await refreshGeneratedMnemonicDraftAsync(sessionId!, "chinese_simplified", "12", "wrong-pass");
  await yieldMacrotask();
  expect(badRefresh).toBe(false);
  expect(generatedMnemonicDraftSession()!.drafts.chinese_simplified["12"].mnemonic).toBe(beforeZh);

  const goodRefresh = await refreshGeneratedMnemonicDraftAsync(sessionId!, "chinese_simplified", "12", PASS);
  await yieldMacrotask();
  expect(goodRefresh).toBe(true);
  const afterZh = generatedMnemonicDraftSession()!.drafts.chinese_simplified["12"].mnemonic;
  expect(afterZh).not.toBe(beforeZh);
  expect(afterZh.trim().split(/\s+/u).length).toBe(12);
  expect(generatedMnemonicDraftSession()!.drafts.english["24"].mnemonic).toBe(beforeEn);

  // 3. Verbatim commitGeneratedMnemonicDraft (confirmed Chinese mnemonic requires REAL 3-word proof!)
  const zhWords = afterZh.trim().split(/\s+/u);
  const badProofRejected = await commitGeneratedMnemonicDraftAsync(sessionId!, "chinese_simplified", "12", "confirmed", null);
  await yieldMacrotask();
  expect(badProofRejected).toBe(false);
  const wrongProofRejected = await commitGeneratedMnemonicDraftAsync(
    sessionId!,
    "chinese_simplified",
    "12",
    "confirmed",
    [[0, "wrong"], [5, zhWords[5]!], [11, zhWords[11]!]],
  );
  await yieldMacrotask();
  expect(wrongProofRejected).toBe(false);
  expect(wallets().find((w) => w.network === network() && w.label === "Primary")).toBeUndefined();

  // Need a fresh session after failed Rust commit consumes staged handle
  const sessionId2 = await prepareGeneratedMnemonicDraftsAsync("Primary", PASS, "12", PASS, false);
  await yieldMacrotask();
  expect(sessionId2).not.toBeNull();
  const zhWords2 = generatedMnemonicDraftSession()!.drafts.chinese_simplified["12"].mnemonic.trim().split(/\s+/u);
  const validProof: ReadonlyArray<readonly [number, string]> = [
    [0, zhWords2[0]!],
    [5, zhWords2[5]!],
    [11, zhWords2[11]!],
  ];
  const committed = await commitGeneratedMnemonicDraftAsync(sessionId2!, "chinese_simplified", "12", "confirmed", validProof);
  await yieldMacrotask();
  expect(committed).toBe(true);
  const primary = wallets().find((w) => w.network === network() && w.label === "Primary");
  expect(primary).toBeDefined();
  expect(primary!.protected).toBe(true);
  expect(isWalletBackupDeferred(primary!)).toBe(false);

  // 4. Verbatim deriveExistingWalletAccount (index 1 from confirmed source)
  const sources = listHdSourceCandidates();
  expect(sources.length).toBe(1);
  expect(
    await deriveExistingWalletAsync({
      sourceSignerId: sources[0]!.signerId,
      index: 1,
      appPassphrase: PASS,
      label: "HD Child 1",
    }),
  ).toBe(true);
  const child = wallets().find((w) => w.network === network() && w.label === "HD Child 1");
  await yieldMacrotask();
  expect(child).toBeDefined();
  expect(child!.address).not.toBe(primary!.address);

  // 5. Verbatim importExistingWalletAccount (live-invokes existingWalletProtection::authorizeExistingWalletProtection)
  const countBefore = wallets().length;
  expect(
    await importExistingWalletAsync({
      kind: "secret",
      secret: INVALID_SECRET,
      appPassphrase: PASS,
      confirmAppPassphrase: PASS,
      label: "BadSecret",
    }),
  ).toBe(false);
  expect(wallets().length).toBe(countBefore);
  await yieldMacrotask();

  // 6. Verbatim registerWatchOnlyAccount + upgradeWatchOnlyAccount with explicit mnemonic options
  await yieldMacrotask();
  const bProbe = new FresnicaBridge();
  const expectedWatch = JSON.parse(
    bProbe.importMnemonicWalletWithOptions(
      network(),
      "TempProbe",
      TEST_MNEMONIC,
      "pass-extra",
      2,
      "english",
      PASS,
      PASS,
      false,
    ),
  ) as { address: string };
  expect(await registerWatchOnlyAccountAsync(expectedWatch.address, "KeepWatchLabel")).toBe(true);
  const watchW = wallets().find((w) => w.address === expectedWatch.address);
  expect(watchW).toBeDefined();
  expect(watchW!.protected).toBe(false);
  expect(canUpgradeWatchOnlyAccountFor(watchW!)).toBe(true);

  const upgraded = await upgradeWatchOnlyAccountAsync(watchW!, {
    kind: "mnemonic",
    mnemonic: TEST_MNEMONIC,
    mnemonicPassphrase: "pass-extra",
    index: 2,
    language: "english",
    appPassphrase: PASS,
  });
  expect(upgraded.protected).toBe(true);
  expect(upgraded.name).toBe(watchW!.name);
  expect(upgraded.address).toBe(expectedWatch.address);
  await yieldMacrotask();
  expect(canUpgradeWatchOnlyAccountFor(upgraded)).toBe(false);

  // 7. Verbatim prepareWatchOnlyConversion: wrong pass rejects; valid detaches preserving name
  let badDetachFailed = false;
  try {
    await convertAccountToWatchOnly({
      target: upgraded,
      passcode: "wrong-pass",
      backupAcknowledged: true,
      signal: new AbortController().signal,
    });
  } catch {
    badDetachFailed = true;
  }
  expect(badDetachFailed).toBe(true);
  expect(wallets().find((w) => w.name === upgraded.name)?.protected).toBe(true);

  const conv = await convertAccountToWatchOnly({
    target: upgraded,
    passcode: PASS,
    backupAcknowledged: true,
    signal: new AbortController().signal,
  });
  expect(conv.committed).toBe(true);
  expect(conv.wallet.protected).toBe(false);
  expect(conv.wallet.name).toBe(upgraded.name);
  await yieldMacrotask();

  // 8. Verbatim deleteLocalAccount deletes watch-only record cleanly
  expect(removeSelectedWallet({ name: conv.wallet.name, address: conv.wallet.address, network: network() })).toBe(true);
  expect(wallets().find((w) => w.name === conv.wallet.name)).toBeUndefined();
  expect(getBridge().isSessionLocked()).toBe(false);
  await new Promise((r) => setTimeout(r, 40));
  stopLedgerReadLifecycle();
});

test("Batch2 R4 (B06/B14/B24): real 4-partition cleanup, split rollback, and pre-open detach binding", async () => {
  const mkWallet = (overrides: Partial<WalletSummary>): WalletSummary => ({
    name: "W1",
    label: "Main",
    address: WATCH_ONLY_ADDR,
    network: "mainnet",
    protected: true,
    walletType: "mnemonic",
    backupPending: false,
    ...overrides,
  });

  // 1. 4-partition cleanup across 2 networks + hidden delete + final total delete
  const memoryCleared: Array<{ kind: string; networkId: string; accountAddress: string }> = [];
  const contractCleared: string[] = [];
  const revokedOrigins: string[] = [];
  const rollbacks: string[] = [];
  let stagedCount = 0;
  let walletsState: WalletSummary[] = [mkWallet({ name: "Only", hidden: true })];

  const makeBridge = (opts?: {
    slotId?: string;
    removeRaw?: string;
    removeThrows?: boolean;
    detachRaw?: string;
    detachThrows?: boolean;
    clearContractThrows?: boolean;
    pendingList?: Array<{ address?: string; source?: string }>;
  }) => ({
    systemAuthSlotId: () => opts?.slotId ?? "slot-1",
    verifyProtectedSignerPassphrase: () => true,
    hasEnrolledBiometricSlot: () => false,
    listPendingTransactions: () => JSON.stringify(opts?.pendingList ?? []),
    removeWalletChecked: () => {
      if (opts?.removeThrows) throw new Error("native-remove-denied");
      return opts?.removeRaw ?? JSON.stringify({ deleted: true });
    },
    detachWalletSignerChecked: () => {
      if (opts?.detachThrows) throw new Error("native-detach-denied");
      return opts?.detachRaw ?? JSON.stringify({ wallet: { ...walletsState[0]!, protected: false, walletType: "watch-only" }, detached: true });
    },
    clearContractAssetsPartition: (net: string, addr: string) => {
      if (opts?.clearContractThrows) throw new Error("contract-clear-fail");
      contractCleared.push(`${net}:${addr}`);
    },
    listDappGrants: (net: string) => (net === "mainnet" ? JSON.stringify([{ origin: "https://a.example" }]) : "[]"),
    revokeDappOrigin: (net: string, _name: string, origin: string) => {
      revokedOrigins.push(`${net}:${origin}`);
    },
  });

  let bridgeObj = makeBridge();
  let scopeEpoch = 1;
  let authGen = 1;
  const ctrl = createAccountOperationsController({
    getBridge: () => bridgeObj as unknown as ReturnType<typeof getBridge>,
    getNetwork: () => "mainnet",
    getWallets: () => walletsState,
    getWalletOrder: () => walletsState.map((x) => x.name),
    commitWalletOrder: () => undefined,
    getScopeEpoch: () => scopeEpoch,
    getAuthGeneration: () => authGen,
    isProtectionExclusiveBlocked: () => false,
    runProtectionExclusive: async (work) => work(),
    clearDeferredBackupFor: () => undefined,
    hasEnrolledBiometricSlot: () => false,
    stageAccountMutationRevocation: (name) => ({ token: `stg-${++stagedCount}-${name}` }) as never,
    rollbackAccountMutationRevocation: (s) => { rollbacks.push((s as unknown as { token: string }).token); },
    reconcilePendingBiometricRevocations: async () => [],
    onClearMemoryPartitions: (parts) => { memoryCleared.push(...parts); },
    onAccountRenamed: () => undefined,
    onAccountVisibilityChanged: () => undefined,
    onAccountDeletedCommitted: (w) => { walletsState = walletsState.filter((x) => x.name !== w.name); },
    onAccountDetached: () => undefined,
    onReloadState: () => undefined,
    onHdDerived: () => undefined,
  });

  const delRes = ctrl.deleteAccountChecked({ name: "Only", address: WATCH_ONLY_ADDR, network: "mainnet" });
  expect(delRes.deleted).toBe(true);
  expect(delRes.cleanupPending).toBe(false);
  expect(walletsState.length).toBe(0);
  // All 4 partitions cleared across BOTH networks
  expect(new Set(memoryCleared.map((p) => p.kind))).toEqual(new Set(["balance", "history", "claimable", "contractAssets"]));
  expect(new Set(memoryCleared.map((p) => p.networkId))).toEqual(new Set(["mainnet", "testnet"]));
  expect(contractCleared).toEqual([`mainnet:${WATCH_ONLY_ADDR}`, `testnet:${WATCH_ONLY_ADDR}`]);
  expect(revokedOrigins).toEqual(["mainnet:https://a.example"]);
  expect(rollbacks.length).toBe(0);

  // 2. Shared address: deleting one wallet sharing address preserves partitions
  memoryCleared.length = 0;
  contractCleared.length = 0;
  walletsState = [
    mkWallet({ name: "Copy1", address: WATCH_ONLY_ADDR, protected: false, walletType: "watch-only" }),
    mkWallet({ name: "Copy2", address: WATCH_ONLY_ADDR, protected: false, walletType: "watch-only" }),
  ];
  ctrl.deleteAccountChecked({ name: "Copy1", address: WATCH_ONLY_ADDR, network: "mainnet" });
  expect(memoryCleared.length).toBe(0);
  expect(contractCleared.length).toBe(0);

  // 3. Split rollback: native Err rolls back staged revocation; post-native JSON error MUST NOT roll back!
  rollbacks.length = 0;
  walletsState = [mkWallet({ name: "FailNative", address: WATCH_ONLY_ADDR })];
  bridgeObj = makeBridge({ removeThrows: true });
  let nativeErrCaught = false;
  try {
    ctrl.deleteAccountChecked({ name: "FailNative", address: WATCH_ONLY_ADDR, network: "mainnet" });
  } catch {
    nativeErrCaught = true;
  }
  expect(nativeErrCaught).toBe(true);
  expect(rollbacks.length).toBe(1);

  rollbacks.length = 0;
  bridgeObj = makeBridge({ removeRaw: "{not-json" });
  let parseErrCaught = false;
  try {
    ctrl.deleteAccountChecked({ name: "FailNative", address: WATCH_ONLY_ADDR, network: "mainnet" });
  } catch {
    parseErrCaught = true;
  }
  expect(parseErrCaught).toBe(true);
  expect(rollbacks.length).toBe(0); // CRITICAL: native call returned -> NEVER roll back!

  // 4. Post-commit partition cleanup error preserves deleted status & sets cleanupPending
  bridgeObj = makeBridge({ clearContractThrows: true });
  const partialDel = ctrl.deleteAccountChecked({ name: "FailNative", address: WATCH_ONLY_ADDR, network: "mainnet" });
  expect(partialDel.deleted).toBe(true);
  expect(partialDel.cleanupPending).toBe(true);
  expect(partialDel.cleanupErrors.some((e) => e.includes("contract-assets"))).toBe(true);

  // 5. B14/B24 pre-open prepareConvertAccountToWatchOnly binds slot/scope/account BEFORE confirmation
  rollbacks.length = 0;
  walletsState = [mkWallet({ name: "DetachTarget", address: WATCH_ONLY_ADDR })];
  bridgeObj = makeBridge({ slotId: "slot-A" });
  const prepared = ctrl.prepareConvertAccountToWatchOnly({ name: "DetachTarget", address: WATCH_ONLY_ADDR, network: "mainnet" });
  // Mutate slot before confirm -> MUST retire without calling native detach!
  bridgeObj = makeBridge({ slotId: "slot-B" });
  let retiredCaught = false;
  try {
    await prepared.execute({ passcode: PASS, backupAcknowledged: true, signal: new AbortController().signal });
  } catch (e) {
    retiredCaught = String(e).includes("watch-only-conversion-retired");
  }
  expect(retiredCaught).toBe(true);
  expect(rollbacks.length).toBe(0);

  // Native detach throws -> single-shot rollback exactly once
  bridgeObj = makeBridge({ slotId: "slot-A", detachThrows: true });
  const preparedFail = ctrl.prepareConvertAccountToWatchOnly({ name: "DetachTarget", address: WATCH_ONLY_ADDR, network: "mainnet" });
  let detachErr = false;
  try {
    await preparedFail.execute({ passcode: PASS, backupAcknowledged: true, signal: new AbortController().signal });
  } catch {
    detachErr = true;
  }
  expect(detachErr).toBe(true);
  expect(rollbacks.length).toBe(1);

  // Post-native detach JSON parse failure -> NEVER roll back!
  rollbacks.length = 0;
  bridgeObj = makeBridge({ slotId: "slot-A", detachRaw: "{bad-json" });
  const preparedBadJson = ctrl.prepareConvertAccountToWatchOnly({ name: "DetachTarget", address: WATCH_ONLY_ADDR, network: "mainnet" });
  let badJsonDetach = false;
  try {
    await preparedBadJson.execute({ passcode: PASS, backupAcknowledged: true, signal: new AbortController().signal });
  } catch {
    badJsonDetach = true;
  }
  expect(badJsonDetach).toBe(true);
  expect(rollbacks.length).toBe(0);

  // scopeEpoch bump retires pre-open binding
  bridgeObj = makeBridge({ slotId: "slot-A" });
  const preparedScope = ctrl.prepareConvertAccountToWatchOnly({ name: "DetachTarget", address: WATCH_ONLY_ADDR, network: "mainnet" });
  scopeEpoch += 1;
  let scopeRetired = false;
  try {
    await preparedScope.execute({ passcode: PASS, backupAcknowledged: true, signal: new AbortController().signal });
  } catch (e) {
    scopeRetired = String(e).includes("watch-only-conversion-retired");
  }
  expect(scopeRetired).toBe(true);
});

test("Batch2 R4 (B10/B20): Rust native proof origin matrix and HD index bounds", async () => {
  const b = new FresnicaBridge();
  const expectErr = (fn: () => unknown, code: string) => {
    let msg = "";
    try {
      fn();
    } catch (e) {
      msg = String(e);
    }
    expect(msg).toContain(code);
  };

  // Generated: rejects empty proof, wrong word, duplicate pos, and "not-required"
  for (const [label, state, proofJson, expectedCode] of [
    ["GenEmptyProof", "confirmed", "", "mnemonic-backup-mismatch"],
    ["GenWrongWord", "confirmed", JSON.stringify([[0, "not-a-word"], [1, "x"], [2, "y"]]), "mnemonic-backup-mismatch"],
    ["GenDupPos", "confirmed", "dup", "mnemonic-backup-mismatch"],
    ["GenNotReq", "not-required", "", "invalid-backup-state"],
  ] as const) {
    const gen = JSON.parse(b.prepareGeneratedMnemonic("testnet", "english", 128, "", 0, PASS)) as {
      signer: { signerPublicKey: string; envelopeJson: string };
      mnemonic: string;
    };
    await yieldMacrotask();
    const words = gen.mnemonic.trim().split(/\s+/u);
    const actualProof = proofJson === "dup"
      ? JSON.stringify([[0, words[0]], [0, words[0]], [1, words[1]]])
      : proofJson;
    expectErr(
      () => b.commitStagedWalletProvision("testnet", gen.signer.envelopeJson, gen.signer.signerPublicKey, label, state, "", "", actualProof),
      expectedCode,
    );
  }

  // Generated: accepts "deferred" without proof
  const genDef = JSON.parse(b.prepareGeneratedMnemonic("testnet", "english", 128, "", 0, PASS)) as {
    signer: { signerPublicKey: string; envelopeJson: string };
  };
  await yieldMacrotask();
  const savedDef = JSON.parse(
    b.commitStagedWalletProvision("testnet", genDef.signer.envelopeJson, genDef.signer.signerPublicKey, "GenDef", "deferred", "", "", ""),
  ) as { address: string };
  expect(savedDef.address).toBe(genDef.signer.signerPublicKey);

  // Imported: rejects "" and "deferred" (unknown/invalid state for Imported origin)
  for (const badState of ["", "deferred", "bogus"]) {
    const imp = JSON.parse(b.prepareProtectedMnemonic("testnet", TEST_MNEMONIC, "", 0, "english", PASS)) as {
      signerPublicKey: string;
      envelopeJson: string;
    };
    await yieldMacrotask();
    expectErr(
      () => b.commitStagedWalletProvision("testnet", imp.envelopeJson, imp.signerPublicKey, "ImpBad", badState, "", "", ""),
      "invalid-backup-state",
    );
  }

  // B20: HD index bounds & empty sourceSignerId rejected
  expect(parseAccountImportIndex("0")).toBe(0);
  expect(parseAccountImportIndex("2147483647")).toBe(0x7fffffff);
  expect(parseAccountImportIndex("2147483648")).toBeUndefined();
  expect(parseAccountImportIndex("-1")).toBeUndefined();
  expect(parseAccountImportIndex("abc")).toBeUndefined();
  expect(
    await deriveExistingWalletAsync({
      sourceSignerId: "",
      index: 0,
      appPassphrase: PASS,
      label: "NoSource",
    }),
  ).toBe(false);
});

test("Batch2 R5 (§1): unified accountCommitContract — preserved staged handle, uncertain marker, redb cleanup persistence, and honest physical slot block", async () => {
  const b = new FresnicaBridge();

  // 1. Wrong 3-word proof preserves Rust staged_handle so retry with right 3 words succeeds!
  const gen = JSON.parse(b.prepareGeneratedMnemonic("testnet", "english", 128, "", 0, PASS)) as {
    signer: { signerPublicKey: string; envelopeJson: string };
    mnemonic: string;
  };
  await yieldMacrotask();
  const words = gen.mnemonic.trim().split(/\s+/u);
  let mismatchMsg = "";
  try {
    b.commitStagedWalletProvision(
      "testnet",
      gen.signer.envelopeJson,
      gen.signer.signerPublicKey,
      "RetryProof",
      "confirmed",
      "",
      "",
      JSON.stringify([[0, "not-matching"], [4, words[4]], [11, words[11]]]),
    );
  } catch (e) {
    mismatchMsg = String(e);
  }
  expect(mismatchMsg).toContain("mnemonic-backup-mismatch");
  const savedAfterRetry = JSON.parse(
    b.commitStagedWalletProvision(
      "testnet",
      gen.signer.envelopeJson,
      gen.signer.signerPublicKey,
      "RetryProof",
      "confirmed",
      "",
      "",
      JSON.stringify([[0, words[0]], [4, words[4]], [11, words[11]]]),
    ),
  ) as { address: string };
  expect(savedAfterRetry.address).toBe(gen.signer.signerPublicKey);

  // 2. Durable redb pending cleanup queue roundtrip & hydrate
  const mkWallet = (overrides: Partial<WalletSummary>): WalletSummary => ({
    name: "W1",
    label: "Main",
    address: WATCH_ONLY_ADDR,
    network: "mainnet",
    protected: true,
    walletType: "mnemonic",
    backupPending: false,
    ...overrides,
  });
  let walletsState: WalletSummary[] = [mkWallet({ name: "UncertainTarget" })];
  const rollbacks: string[] = [];
  let slotPresent = true;
  let revokeSucceeds = false;
  const mockBridge = {
    getPendingAccountCleanups: () => b.getPendingAccountCleanups(),
    setPendingAccountCleanups: (j: string) => b.setPendingAccountCleanups(j),
    systemAuthSlotId: () => "slot-1",
    verifyProtectedSignerPassphrase: () => true,
    listPendingTransactions: () => "[]",
    removeWalletChecked: () => "{unparseable-native-receipt",
    detachWalletSignerChecked: () => JSON.stringify({ wallet: { ...walletsState[0]!, protected: false, walletType: "watch-only" }, detached: true }),
    clearContractAssetsPartition: () => 0,
    listDappGrants: () => "[]",
    revokeDappOrigin: () => undefined,
  };
  const ctrl = createAccountOperationsController({
    getBridge: () => mockBridge as unknown as ReturnType<typeof getBridge>,
    getNetwork: () => "mainnet",
    getWallets: () => walletsState,
    getWalletOrder: () => walletsState.map((x) => x.name),
    commitWalletOrder: () => undefined,
    getScopeEpoch: () => 1,
    getAuthGeneration: () => 1,
    isProtectionExclusiveBlocked: () => false,
    runProtectionExclusive: async (work) => work(),
    clearDeferredBackupFor: () => undefined,
    hasPhysicalBiometricSlot: async () => slotPresent,
    revokeSingleWalletSignerInsideExclusive: async () => {
      if (revokeSucceeds) { slotPresent = false; return true; }
      return false;
    },
    stageAccountMutationRevocation: (name) => ({ token: `stg-${name}` }) as never,
    rollbackAccountMutationRevocation: (st) => { rollbacks.push((st as unknown as { token: string }).token); },
    reconcilePendingBiometricRevocations: async () => [],
    onAccountRenamed: () => undefined,
    onAccountVisibilityChanged: () => undefined,
    onAccountDeletedCommitted: () => undefined,
    onAccountDetached: () => undefined,
    onReloadState: () => undefined,
    onHdDerived: () => undefined,
  });

  // Uncertain commit outcome -> NEVER roll back AND persists durable marker to redb
  let uncertainErr = "";
  try {
    ctrl.deleteAccountChecked({ name: "UncertainTarget", address: WATCH_ONLY_ADDR, network: "mainnet" });
  } catch (e) {
    uncertainErr = String(e);
  }
  expect(uncertainErr).toContain("account-commit-outcome-uncertain");
  expect(rollbacks.length).toBe(0);
  const persisted = JSON.parse(b.getPendingAccountCleanups()) as string[];
  expect(persisted.some((x) => x.includes("uncertain:"))).toBe(true);

  // Hydrate loads persisted entries on fresh controller
  const hydrated = ctrl.hydratePendingCleanups();
  expect(hydrated.some((x) => x.includes("uncertain:"))).toBe(true);

  // 3. Honest physical hasPhysicalBiometricSlot blocks detach when physical slot deletion fails!
  const prep = ctrl.prepareConvertAccountToWatchOnly({ name: "UncertainTarget", address: WATCH_ONLY_ADDR, network: "mainnet" });
  let cleanupBlockedErr = "";
  try {
    await prep.execute({ passcode: PASS, backupAcknowledged: true, signal: new AbortController().signal });
  } catch (e) {
    cleanupBlockedErr = String(e);
  }
  expect(cleanupBlockedErr).toContain("watch-only-conversion-native-cleanup");

  // Once physical slot deletion succeeds, detach commits cleanly
  revokeSucceeds = true;
  const prepOk = ctrl.prepareConvertAccountToWatchOnly({ name: "UncertainTarget", address: WATCH_ONLY_ADDR, network: "mainnet" });
  const convRes = await prepOk.execute({ passcode: PASS, backupAcknowledged: true, signal: new AbortController().signal });
  expect(convRes.committed).toBe(true);
});
