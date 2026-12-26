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

  const dup = computeAccountDisplayDisambiguation(
    [{ address: COLLIDE_A }, { address: COLLIDE_B }, { address: WATCH_ONLY_ADDR }],
    ["Same Label", "Same Label", "Unique"],
  );
  expect(dup.addressCollisions.has(COLLIDE_A)).toBe(true);
  expect(dup.duplicateLabels.has("Same Label")).toBe(true);
  expect(dup.duplicateLabels.has("Unique")).toBe(false);
});

test("Batch2 R3: PendingBackupBadge (3 locales, light/dark), CopyAddressButton (3 forms + retry/busy), and AccountPickerSheet collision UI", async () => {
  const app = await open("../ui/__fixtures__/AccountReuseFixture.tsx");

  // 1. PendingBackupBadge renders verbatim style array across EN/light, ZH/dark, ZH-TW/light
  expect(app.texts().join("\n")).toContain("Backup pending");
  await app.press("Mode ZH Dark");
  expect(app.texts().join("\n")).toContain("待备份");
  await app.press("Mode TW Light");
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

  // 3. Verbatim commitGeneratedMnemonicDraft (confirmed Chinese mnemonic)
  const committed = await commitGeneratedMnemonicDraftAsync(sessionId!, "chinese_simplified", "12", "confirmed");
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
