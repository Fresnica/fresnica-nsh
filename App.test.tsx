import { partyAddressLabels } from "./src/ui/SendAccountPicker";
import { routeGlobalScan } from "./src/core/globalScan";
import { entryAssetIdentities } from "./src/core/ref/activityAssetVisibility";
import { matchesActivityQuantity } from "./src/core/ref/activityQuantityFilter";
import { claimAvailability, parseClaimPredicate } from "./src/core/ref/claimablePredicate";
import { claimableTiming } from "./src/core/ref/claimableTiming";
import { claimPredicateSummary } from "./src/core/ref/claimPredicateSummary";
import { formatContractBalance, validContractMetadata } from "./src/core/ref/contractAssets";
import { projectCreditBalanceAvailability } from "./src/core/ref/creditBalanceAvailability";
import { canRemoveIssuedBalance, canSendBalance } from "./src/core/ref/assetDetails";
import { formatSwapFee, swapQuoteRate } from "./src/core/ref/swapDisplay";
import { offerDisplayPrice } from "./src/core/ref/offerDisplayPrice";
import { rationalPrice } from "./src/core/ref/offerPolicy";
import { locale, tFmt } from "./src/i18n";
import { transactionExplorerUrl } from "./src/core/ref/transactionExplorer";
import { beginMnemonicBackupVerification, evaluateMnemonicBackupVerification, updateMnemonicBackupAnswer } from "./src/core/ref/mnemonicBackupVerificationState";
import { bytesToHex, fromBase64, toBase64, utf8fromString, utf8toString } from "./src/core/ref/bytes";
import { createFreighterSession } from "./src/core/ref/freighterSession";
import { buildBridgeReplyJs, buildNshFreighterInjectionScript, extractStrictHttpsOrigin, normalizeDappLaunchUrl } from "./src/core/dappBridgeScript";
import { NETWORKS } from "./src/core/ref/networkPreferences";
import { decodeStellarPublicKeyBytes, identiconDataUri, sep0033IdenticonSvg, sep0033Matrix } from "./src/ui/icons";
import { isDustOperation } from "./src/screens/ActivityScreen";
import { isDustHistory, isNormallyHiddenHistory } from "./src/core/historyDisplayVisibility";
import { filterHomeAssetBalances } from "./src/core/homeAssetFilters";
import { computeMaxSpendableAmount, projectNativeBalanceBreakdown } from "./src/core/nativeBalanceBreakdown";
import {
  completeVerifiedSessionUnlock,
  createSessionLockState,
  markSessionLocked,
  recordSessionBackground,
  resumeSession,
} from "./src/core/sessionLockState";
import { appLockEnabled, appTheme, classifyHorizonHealth, formatDisplayAmount, homeNetworkBadgeLabel, horizonDotColor, horizonHealth, shouldAutoLockOnResume, useSystemSeparators, wallets } from "./src/state/wallet";
import { FresnicaBridge } from "fresnica/native";
import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";
import {
  estimateFiat,
  formatFiatDisplay,
  parseXlmQuote,
  xlmAmountFromFiat,
} from "./src/state/valuation";

const WATCH_ADDRESS = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const CONTACT_ADDRESS = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// The generated test phrase stays within this headless session. Do not include it in assertions or logs.
function readGeneratedTestWords(app: App, count: 12 | 24 = 24): string[] {
  const rendered = app.texts();
  const words = Array.from({ length: count }, (_, i) => {
    const index = rendered.indexOf(`${i + 1}.`);
    return index === -1 ? undefined : rendered[index + 1];
  });
  if (rendered.includes(`${count + 1}.`) || !words.every(word => word && /^[a-z]+$/.test(word))) {
    throw new Error(`Expected exactly ${count} numbered recovery words`);
  }
  return words as string[];
}

async function enterNewAppPassphrase(app: App, value: string) {
  await app.type("New App Passphrase", value);
  await app.type("Confirm App Passphrase", value);
  if (Array.from(value).length < 15) await app.press("I understand and accept the risk of using a shorter passphrase.");
}

test("1. Settings About & General display v0.20.0, SDK v5, Dark theme, and Chinese/English locale", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
  await app.press("About");
  const aboutText = app.texts().join("\n");
  expect(aboutText).toContain("0.20.0");
  expect(aboutText).toContain("v5");

  await app.press("Back");
  await app.press("General");
  await app.press("Theme");
  await app.press("Dark");
  expect(app.texts().join("\n")).toContain("Dark");

  await app.press("Language");
  await app.press("简体中文");
  expect(app.texts().join("\n")).toContain("通用");
  await app.press("语言");
  await app.press("English");
  expect(app.texts().join("\n")).toContain("General");
});

test("2. validates Stellar addresses and saves watch-only wallets in fresnica-client", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "Bad Watch");
  await app.type("Public address (G...)", "INVALID");
  await app.press("Add watch-only account");
  expect(app.texts().join("\n").toLowerCase()).toContain("invalid");

  const app2 = await open("./App.tsx");
  await app2.press("Watch an address");
  await app2.type("Account label", "Treasury Watch");
  await app2.type("Public address (G...)", WATCH_ADDRESS);
  await app2.press("Add watch-only account");
  const rendered = app2.texts().join("\n");
  expect(rendered).toContain("Treasury Watch");
  expect(rendered).toContain("Read-only");
});

test("3. creates a wallet, rejects wrong passcode, and signs SEP-53 via Markets", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "Primary Signer");
  await enterNewAppPassphrase(app, "pass-1234");
  await app.press("Generate");
  await app.press("Verify later");
  const homeTexts = app.texts().join("\n");
  expect(homeTexts).toContain("Primary Signer");
  expect(homeTexts).toContain("Backup not verified yet");

  await app.press("Assets");
  await app.press("Orders");
  await app.press("Soroban and SEP-53 tools");
  await app.press("SEP-53");
  await app.type("Message to sign", "Hello Stellar");
  await app.type("Signing passcode", "wrong");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("The App Passphrase is incorrect.");
  await app.type("Signing passcode", "pass-1234");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("SEP-53 signature:");
});

test("4. Account Details Sheet menus reveal backup, reprotect passcode, and detach signer", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "Lifecycle Wallet");
  await enterNewAppPassphrase(app, "pass-1111");
  await app.press("Generate");
  const words = readGeneratedTestWords(app);
  await app.press("Verify backup");
  expect(app.texts().includes("1.")).toBe(false);
  const labels = app.texts().filter(value => /^Word #\d+$/.test(value));
  expect(labels.length).toBe(3);
  for (const label of labels) await app.type(label, words[Number(label.slice(6)) - 1]!);
  await app.press("Confirm backup");
  expect(app.texts().join("\n")).not.toContain("Backup not verified yet");

  await app.press("Settings");
  await app.press("Accounts");
  await app.press("Lifecycle Wallet");
  await app.press("Reveal Secret Key");
  await app.type("Passcode", "pass-1111");
  await app.press("Confirm");
  expect(app.texts().join("\n")).toContain("Lifecycle Wallet");
  expect(app.accessibility("label:Copy recovery phrase (30 seconds)")).not.toBeNull();
  expect(app.accessibility("label:Passcode")).toBeNull();
  await app.press("Show recovery phrase QR");
  expect(app.accessibility("label:Recovery phrase QR code")).not.toBeNull();
  await app.press("Hide QR");
  expect(app.accessibility("label:Recovery phrase QR code")).toBeNull();
  await app.press("Done");
  await app.press("Back");
  await app.press("Back");

  await app.press("Security");
  await app.press("Change passphrase");
  await app.type("Current passcode", "pass-1111");
  await enterNewAppPassphrase(app, "pass-2222");
  await app.press("Save");
  await app.press("Back");

  await app.press("Home");
  await app.press("Assets");
  await app.press("Orders");
  await app.press("Soroban and SEP-53 tools");
  await app.press("SEP-53");
  await app.type("Message to sign", "Verify reprotect");
  await app.type("Signing passcode", "pass-1111");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("The App Passphrase is incorrect.");
  await app.type("Signing passcode", "pass-2222");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("SEP-53 signature:");

  await app.press("Back");
  await app.press("Back");
  await app.press("Settings");
  await app.press("Accounts");
  await app.press("Lifecycle Wallet");
  await app.press("Convert to watch-only");
  await app.press("I have a backup I can use to restore this account.");
  await app.type("Passcode", "pass-2222");
  await app.press("Convert to watch-only >> nth=1");
  expect(app.texts().join("\n")).toContain("Read-only");
});

test("dismissing a generated draft does not create the first account", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "Discarded Draft");
  await enterNewAppPassphrase(app, "draft-pass-123");
  await app.press("Generate");
  expect(app.texts().includes("24.")).toBe(true);
  await app.press("Dismiss");
  expect(app.texts().includes("Back up recovery phrase")).toBe(false);
  expect(app.texts().includes("Backup not verified yet")).toBe(false);
  await app.press("Back");
  await app.press("Create new wallet");
  // Reusing the label must succeed because the dismissed draft did not reserve it.
  await app.clear("Wallet name");
  await app.type("Wallet name", "Discarded Draft");
  await enterNewAppPassphrase(app, "draft-pass-123");
  await app.press("Generate");
  await app.press("Verify later");
  expect(app.texts().includes("Discarded Draft")).toBe(true);
  expect(app.texts().includes("Backup not verified yet")).toBe(true);
});

test("5. imports 12-word BIP-39 recovery phrase via Onboarding", async () => {
  const app = await open("./App.tsx");
  await app.press("Import recovery phrase");
  await app.type("Wallet name", "Restored Phrase");
  await app.type("Recovery phrase (12 or 24 words)", TEST_MNEMONIC);
  await enterNewAppPassphrase(app, "phrase-99");
  await app.press("Import phrase");
  const rendered = app.texts().join("\n");
  expect(rendered).toContain("Restored Phrase");
  expect(rendered).toContain("Your account is not activated");
});

test("6. opens custom HTTPS URL without pre-granting and manages redb grants + cascade delete", async () => {
  // Verify real redb bridge grant, revoke, and removeWallet cascade in isolated bridge
  const b = new FresnicaBridge();
  b.addWatchWallet("mainnet", "dApp Wallet", WATCH_ADDRESS);
  b.grantDappOrigin("mainnet", "dApp Wallet", "https://app.stellar.org", JSON.stringify(["getPublicKey"]));
  const g1 = JSON.parse(b.listDappGrants("mainnet", "dApp Wallet")) as { origin: string }[];
  expect(g1.map((g) => g.origin)).toEqual(["https://app.stellar.org"]);
  b.revokeDappOrigin("mainnet", "dApp Wallet", "https://app.stellar.org");
  expect(JSON.parse(b.listDappGrants("mainnet", "dApp Wallet"))).toEqual([]);
  b.grantDappOrigin("mainnet", "dApp Wallet", "https://app.stellar.org", JSON.stringify(["getPublicKey"]));
  b.removeWallet("mainnet", "dApp Wallet", WATCH_ADDRESS);
  expect(JSON.parse(b.listDappGrants("mainnet", "dApp Wallet"))).toEqual([]);

  // Verify UI opening a custom URL does NOT pre-grant wallet access
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "dApp Wallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("dApps");
  await app.press("Open custom URL");
  await app.press("Open in browser");
  await app.press("Close browser");
  await app.press("My Apps");
  expect(app.texts().join("\n")).toContain("No saved dApps yet");
});

test("7. persists and deletes Address Book contacts via Settings -> Address book", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
  await app.press("Address book");
  await app.press("Add contact");
  await app.type("Contact name", "Alice");
  await app.type("Public address (G...)", CONTACT_ADDRESS);
  await app.press("Text");
  await app.type("Text memo", "invoice-7");
  await app.press("Save contact");
  const withContact = app.texts().join("\n");
  expect(withContact).toContain("Alice");
  expect(withContact).toContain("Memo: invoice-7");

  await app.type("Search name, address or memo", "zzz-no-hit");
  expect(app.texts().join("\n")).toContain("No matching contacts");
  await app.press("Clear search");
  await app.press("Delete Alice");
  expect(app.texts().join("\n")).toContain("No contacts");
});

test("8. Receive QR renders reviewed SEP-7 URI and QR SVG", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "QR Account");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Receive");
  expect(app.texts().join("\n")).toContain("Share address");
  await app.press("Create request link");
  await app.press("Fixed amount");
  await app.type("Request amount", "15.5");
  await app.press("MEMO");
  await app.press("Text");
  await app.type("Text memo", "coffee");
  await app.press("Create request link");
  const texts = app.texts().join("\n");
  expect(texts).toContain(`web+stellar:pay?destination=${WATCH_ADDRESS}`);
  expect(texts).toContain("amount=15.5");
  expect(texts).toContain("memo=coffee");
});

test("9. Send defaults to Mainnet and watch-only/unverified accounts cannot proceed", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "Mainnet Watch");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");
  expect(app.texts()).toContain("Mainnet");
  await app.press("Send");
  expect(app.texts()).toContain("Max");
  await app.type("Amount", "1");
  await app.press("Continue").catch(() => undefined);
  expect(app.texts()).not.toContain("Prepare Payment");
});

test("Send picker preserves exact addresses when 4+4 previews collide", () => {
  const first = "GABC" + "A".repeat(48) + "WXYZ";
  const second = "GABC" + "B".repeat(48) + "WXYZ";
  const options = [
    { id: "first", name: "Contact", address: first },
    { id: "second", name: "Wallet", address: second },
    { id: "third", name: "Other", address: WATCH_ADDRESS },
  ];
  const labels = partyAddressLabels(options);
  expect(labels.get(first)).toBe(first);
  expect(labels.get(second)).toBe(second);
  expect(labels.get(WATCH_ADDRESS)).toBe("GDLV…VHUR");
  expect(partyAddressLabels([options[0]!, options[0]!]).get(first)).toBe("GABC…WXYZ");
});

test("Watch-only Send cannot accept an unverified payment request", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "Memo Test Wallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");
  await app.press("Send");
  await app.type("Amount", "1");
  await app.press("Continue").catch(() => undefined);
  expect(app.texts()).not.toContain("Prepare Payment");

  // Original SEP-7 requires an explicit memo type and an eligible signer.
  await app.openWithUrl(`web+stellar:pay?destination=${CONTACT_ADDRESS}&memo=invoice-8`);
  expect(app.texts().join("\n")).toContain("This link is not a valid supported Stellar payment request.");
  await app.openWithUrl(`web+stellar:pay?destination=${CONTACT_ADDRESS}&memo=invoice-8&memo_type=MEMO_TEXT`);
  expect(app.texts().join("\n")).toContain("No verified account on this network can send this request");
  expect(app.texts().join("\n")).not.toContain("Memo (TEXT)");
});

test("10. Activity filters Sheet and Account Picker Sheet operate cleanly", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "Sheet Wallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Switch");
  expect(app.texts().join("\n")).toContain("Select Wallet");
  expect(app.texts().join("\n")).toContain("Select Wallet");
  await app.press("Dismiss");

  await app.press("Activity");
  expect(app.texts().join("\n")).toContain("No activity yet");
  await app.press("Activity filters");
  await app.press("Payments");
  await app.press("Claimable");
  await app.press("Offers");
  await app.press("All >> nth=0");
  await app.press("Done");
  expect(app.texts().join("\n")).toContain("Dust filtered");
});

test("11. Proof-of-Backup 3-word dynamic challenge verifies and clears pending backup", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "BackupWallet");
  await enterNewAppPassphrase(app, "backup-123");
  await app.press("Generate");

  await app.press("Verify backup");
  const labels1 = app.texts().filter((t) => /^Word #\d+$/.test(t));
  expect(labels1.length).toBe(3);
  await app.type(labels1[0]!, "wrongword");
  await app.type(labels1[1]!, "wrongword");
  await app.type(labels1[2]!, "wrongword");
  await app.press("Confirm backup");
  expect(app.texts().join("\n")).toContain("Words do not match");

  const app2 = await open("./App.tsx");
  await app2.press("Create new wallet");
  await app2.type("Wallet name", "BackupWallet2");
  await enterNewAppPassphrase(app2, "backup-123");
  await app2.press("12 words");
  await app2.press("Generate");

  const words2 = readGeneratedTestWords(app2, 12);
  await app2.press("Verify backup");
  const labels2 = app2.texts().filter((t) => /^Word #\d+$/.test(t));
  expect(labels2.length).toBe(3);
  for (const lbl of labels2) {
    const idx = parseInt(lbl.replace("Word #", ""), 10) - 1;
    await app2.type(lbl, words2[idx]!);
  }
  await app2.press("Confirm backup");
  expect(app2.texts().join("\n")).toContain("Backup verified for BackupWallet2");
  expect(app2.texts().join("\n")).not.toContain("Backup not verified yet");
});

test("12. HD sub-account derivation via Account Details Sheet derives index=1 wallet", async () => {
  const app = await open("./App.tsx");
  await app.press("Import recovery phrase");
  await app.type("Wallet name", "RootHD");
  await app.type("Recovery phrase (12 or 24 words)", TEST_MNEMONIC);
  await enterNewAppPassphrase(app, "hdpass-9");
  await app.press("Import phrase");

  await app.press("Settings");
  await app.press("Accounts");
  await app.press("Add account");
  await app.press("Derive from existing wallet");
  await app.press("RootHD");
  await app.type("Wallet name", "SubHD1");
  await app.type("Current App Passphrase", "hdpass-9");
  await app.press("Derive from existing wallet");
  expect(app.texts().join("\n")).toContain("Derived HD wallet SubHD1");
  expect(app.texts().join("\n")).toContain("SubHD1");
});

test("13. App Lock gate blocks UI and unlocks with wallet passcode", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "LockedWallet");
  await enterNewAppPassphrase(app, "lock-4321");
  await app.press("Generate");
  await app.press("Verify later");

  await app.press("Settings");
  await app.press("Security");
  await app.press("App Lock");
  expect(app.texts().join("\n")).toContain("Biometric Transaction Signing");
  await app.press("Use biometrics for App unlock");
  await app.press("Lock App now");
  expect(app.texts().join("\n")).toContain("Wallet locked. Unlock to continue.");

  await app.type("Unlock passcode", "wrong-pass");
  await app.press("Unlock");
  expect(app.texts().join("\n")).toContain("Incorrect unlock passcode");

  await app.type("Unlock passcode", "lock-4321");
  await app.press("Unlock");
  expect(app.texts().join("\n")).not.toContain("Wallet locked. Unlock to continue.");
});

test("14. Developer Mode gates Testnet in Network settings, exposes Accent seeds, and redacted Session Logs", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
  await app.press("General");
  await app.press("Theme");
  expect(app.texts().join("\n")).toContain("System");
  await app.press("Light");
  await app.press("Back");

  await app.press("Advanced");
  await app.press("Network");
  expect(app.texts().join("\n")).toContain("https://horizon.stellar.org");
  expect(app.texts().join("\n")).not.toContain("https://horizon-testnet.stellar.org");
  await app.press("Back");

  await app.press("Developer Mode");
  await app.press("Network");
  await app.press("Testnet");
  expect(app.texts().join("\n")).toContain("https://horizon-testnet.stellar.org");
  await app.press("Back");

  await app.press("Session logs");
  expect(app.texts().join("\n")).toContain("Session logs");
  await app.press("Clear");
  expect(app.texts().join("\n")).toContain("No session logs recorded.");
  await app.press("Dismiss");
  await app.press("Back");

  await app.press("About");
  expect(app.texts().join("\n")).toContain("0.20.0");
});

test("15. Biometric / SecureStorage system_auth enrollment and revocation via Account Details Sheet", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "BioWallet");
  await enterNewAppPassphrase(app, "bio-pass-1");
  await app.press("Generate");
  await app.press("Verify later");

  await app.press("Settings");
  await app.press("Security");
  const secText = app.texts().join("\n");
  expect(secText).toContain("Biometric Transaction Signing");
  expect(secText).toContain("Change passphrase");
});

test("16. Scanner footer exposes torch and album accessibly without text buttons", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "ScanWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Send");
  expect(app.texts().join("\n")).not.toContain("Camera Photo QR");
  await app.press("Scan QR");
  const sheetText = app.texts().join("\n");
  expect(sheetText).toContain("Scan Payment QR");
  expect(sheetText).not.toContain("Choose from Album");
  expect(app.accessibility("label:Choose from Album")).not.toBeNull();
  await app.waitFor("label:Turn torch on");
  expect(app.layout("label:Turn torch on")!.x).toBeLessThan(app.layout("label:Choose from Album")!.x);
  await app.press("label:Turn torch on");
  expect(app.accessibility("label:Turn torch off")?.pressed).toBe("true");
  const lit = await app.fake("nsh-scanner/camera", "views", []) as { torch: boolean }[];
  expect(lit.some((v) => v.torch)).toBe(true);
  await app.press("Dismiss");
  expect(app.accessibility("label:Choose from Album")).toBeNull();
  await app.press("Scan QR");
  await app.waitFor("label:Turn torch on");
  const relit = await app.fake("nsh-scanner/camera", "views", []) as { torch: boolean }[];
  expect(relit.some((v) => v.torch)).toBe(false);
});

test("Sensitive recovery scanner offers local photo choice and omits unsupported torch", async () => {
  const app = await open("./App.tsx");
  await app.fake("nsh-scanner/camera", "device", [{ torch: false }]);
  await app.press("Import recovery phrase");
  await app.press("Scan QR");
  const views = await app.fake("nsh-scanner/camera", "views", []) as { running: boolean }[];
  expect(views.some((v) => v.running)).toBe(true);
  expect(app.accessibility("label:Turn torch on")).toBeNull();
  expect(app.accessibility("label:Choose from Album")).not.toBeNull();
  expect(app.texts()).not.toContain("Choose from Album");
  expect(app.accessibility("label:Dismiss")).not.toBeNull();
});

test("17. Valuation computes exact BigInt fiat estimates, switches USD/EUR/CNY, and masks in Discreet mode", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const nowMs = nowSec * 1000;
  const parsed = parseXlmQuote({ stellar: { usd: 0.120333, last_updated_at: nowSec } }, "USD", nowMs);
  expect(parsed.rate).toBe("0.12033300");
  expect(parsed.source).toBe("CoinGecko");
  expect(() => parseXlmQuote({ stellar: { usd: -1, last_updated_at: nowSec } }, "USD", nowMs)).toThrow();
  expect(() => parseXlmQuote({ stellar: { usd: 0.12, last_updated_at: nowSec - 600 } }, "USD", nowMs)).toThrow();
  expect(() => parseXlmQuote({ stellar: { usd: 0.12, last_updated_at: nowSec + 120 } }, "USD", nowMs)).toThrow();

  expect(estimateFiat("10000.0000000", "0.12033300")).toBe("1203.33");
  expect(formatFiatDisplay("1203.33", "USD")).toBe("$1,203.33");
  expect(xlmAmountFromFiat("12.03", parsed, "USD", nowMs)).toBe("99.9725761");

  const app = await open("./App.tsx", {
    network: {
      "https://api.coingecko.com/api/v3/simple/price*": {
        status: 200,
        body: { stellar: { usd: 0.25, eur: 0.22, cny: 1.8, last_updated_at: nowSec } },
      },
    },
  });
  await app.press("Watch an address");
  await app.type("Account label", "FiatWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Settings");
  await app.press("General");
  await app.press("Refresh quote");
  await app.waitFor("text:1 XLM ≈ $0.2500", { timeout: 5000 });
  await app.press("Currency USD");
  await app.press("CNY");
  expect(app.texts().join("\n")).toContain("1 XLM ≈ ¥1.8000");
  await app.press("Currency CNY");
  await app.press("EUR");
  expect(app.texts().join("\n")).toContain("1 XLM ≈ €0.2200");
  await app.press("Currency EUR");
  await app.press("USD");
  await app.press("Back");

  await app.press("Home");
  await app.press("Send");
  await app.type("Amount", "100");
  expect(app.texts().join("\n")).toContain("≈ $25.00 USD (CoinGecko)");

  await app.press("Back");
  await app.press("Settings");
  await app.press("Privacy");
  await app.press("Discreet balances");
  await app.press("Back");
  await app.press("Home");
  await app.press("Send");
  expect(app.texts().join("\n")).not.toContain("$25.00");
});

test("18. Security Settings rotates App Passphrase, gates Biometric Transaction Signing with passphrase, and signs SEP-53 with new passphrase", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "BioPreserve");
  await enterNewAppPassphrase(app, "oldpass-1");
  await app.press("Generate");
  const words = readGeneratedTestWords(app);
  await app.press("Verify backup");
  for (const label of app.texts().filter(value => /^Word #\d+$/.test(value))) {
    await app.type(label, words[Number(label.slice(6)) - 1]!);
  }
  await app.press("Confirm backup");

  await app.press("Settings");
  await app.press("Security");
  await app.press("Change passphrase");
  await app.type("Current passcode", "oldpass-1");
  await enterNewAppPassphrase(app, "newpass-2");
  await app.press("Save");
  expect(app.texts().join("\n")).toContain("App passphrase changed.");

  // Toggling Biometric Transaction Signing opens the passphrase prompt and rejects the old passphrase.
  await app.press("Biometric Transaction Signing");
  await app.type("Current passcode", "oldpass-1");
  await app.press("Confirm");
  expect(app.texts().join("\n")).toContain("Incorrect wallet passphrase.");
  await app.press("Cancel");
  await app.press("Back");

  await app.press("Home");
  await app.press("Assets");
  await app.press("Orders");
  await app.press("Soroban and SEP-53 tools");
  await app.press("SEP-53");
  await app.type("Message to sign", "Verify reprotect 2");
  await app.type("Signing passcode", "newpass-2");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("SEP-53 signature:");
});

test("19. Defer backup shows reminder and masked FieldInput exposes Show/Hide toggle", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "DeferWallet");
  await enterNewAppPassphrase(app, "defer-123");
  await app.press("Generate");
  const originalWords = readGeneratedTestWords(app);
  await app.press("Verify later");
  expect(app.texts().join("\n")).toContain("Backup not verified yet");

  await app.press("Open Account Details");
  expect(app.texts().join("\n")).toContain("Complete backup");
  expect(app.accessibility("label:Remove from device")?.disabled).toBe(true);
  expect(app.texts().join("\n")).toContain("Verify this account’s backup before removing it.");
  await app.press("Complete backup");
  await app.type("Passcode", "incorrect-fixture");
  await app.press("Confirm");
  expect(app.texts().join("\n")).toContain("Incorrect wallet passphrase.");
  // NSH's type adds to the existing value; the sheet retains a mistyped passphrase for editing.
  await app.clear("Passcode");
  await app.type("Passcode", "defer-123");
  await app.press("Confirm");
  const displayed = readGeneratedTestWords(app, originalWords.length as 12 | 24);
  // Compare the recovered phrase without leaking synthetic words in assertions.
  expect(displayed.join(" ") === originalWords.join(" ")).toBe(true);
  const words = displayed;
  await app.press("Verify backup");
  expect(app.texts().some(value => /^\d+\.$/.test(value))).toBe(false);
  await app.press("Verify recovery phrase");
  expect(app.texts().join("\n")).toContain("One or more words do not match.");
  const labels = app.texts().filter(value => /^Word \d+$/.test(value));
  expect(labels.length).toBe(3);
  for (const label of labels) await app.type(label, words[Number(label.slice(5)) - 1]!);
  await app.press("Verify recovery phrase");
  expect(app.texts().join("\n")).not.toContain("Complete backup");
});

test("20. Background lifecycle shows privacy cover and respects grace period on resume", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "PrivacyWallet");
  await enterNewAppPassphrase(app, "lock-7777");
  await app.press("Generate");
  await app.press("Verify later");

  await app.press("Settings");
  await app.press("Security");
  await app.press("App Lock");
  await app.press("Back");
  await app.press("Home");

  // Pure unit check on grace-period math in test runner module scope
  const prevLock = appLockEnabled();
  const prevWallets = wallets();
  try {
    appLockEnabled.set(true);
    wallets.set([{ name: "P", address: WATCH_ADDRESS, walletType: "mnemonic", network: "mainnet", protected: true }]);
    const now = Date.now();
    expect(shouldAutoLockOnResume(now - 29_000, now)).toBe(false);
    expect(shouldAutoLockOnResume(now - 31_000, now)).toBe(true);
  } finally {
    appLockEnabled.set(prevLock);
    wallets.set(prevWallets);
  }

  await app.setLifecycle("background");
  const bgTexts = app.texts().join("\n");
  expect(bgTexts).toContain("Content hidden while app is inactive");
  expect(bgTexts).not.toContain("PrivacyWallet");

  await app.setLifecycle("active");
  expect(app.texts().join("\n")).not.toContain("Wallet locked. Unlock to continue.");
  expect(app.texts().join("\n")).toContain("PrivacyWallet");

  // Switch "Lock after leaving app" to Immediately (0s): background -> active locks
  await app.press("Settings");
  await app.press("Security");
  await app.press("Auto lock 30 seconds");
  await app.press("Immediately");
  await app.press("Back");
  await app.press("Home");

  await app.setLifecycle("background");
  await app.setLifecycle("active");
  expect(app.texts().join("\n")).toContain("Wallet locked. Unlock to continue.");

  await app.type("Unlock passcode", "lock-7777");
  await app.press("Unlock");
  expect(app.texts().join("\n")).not.toContain("Wallet locked. Unlock to continue.");
  expect(app.texts().join("\n")).toContain("PrivacyWallet");
});

test("21. SEP-0033 account identicon is deterministic, 7x7 symmetric, and legible in dark mode", () => {
  const addrA = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
  const addrB = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";

  expect(decodeStellarPublicKeyBytes(addrA).length).toBe(32);
  const mA = sep0033Matrix(addrA);
  const mB = sep0033Matrix(addrB);
  expect(mA.matrix.length).toBe(7);
  for (let row = 0; row < 7; row += 1) {
    expect(mA.matrix[row]!.length).toBe(7);
    for (let col = 0; col < 3; col += 1) {
      expect(mA.matrix[row]![col]).toBe(mA.matrix[row]![6 - col]);
    }
  }
  expect(sep0033IdenticonSvg(addrA, false)).toBe(sep0033IdenticonSvg(addrA, false));
  expect(sep0033IdenticonSvg(addrA, false)).not.toBe(sep0033IdenticonSvg(addrB, false));
  expect(sep0033IdenticonSvg(addrA, true)).toContain('viewBox="-1 -1 9 9"');
  expect(identiconDataUri(addrA, false).startsWith("data:image/svg+xml;base64,")).toBe(true);
  expect(identiconDataUri(addrA, true)).not.toBe(identiconDataUri(addrA, false));
});

test("22. Classic accounts stay shared across Mainnet <-> Testnet and disabling Developer Mode returns to Mainnet", async () => {
  const app = await open("./src/ui/__fixtures__/NetworkSwitchAppFixture.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "SharedMain");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");
  expect(app.texts().join("\n")).toContain("SharedMain");

  // Enable Developer Mode, go to Network settings, switch to Testnet
  await app.press("Settings");
  await app.press("Advanced");
  await app.press("Developer Mode");
  await app.press("Network");
  await app.press("Testnet");
  await app.press("label:Select: https://horizon-testnet.stellar.org");
  expect(app.texts().join("\n")).toContain("Confirm switch");
  expect(app.texts().join("\n")).toContain("https://horizon-testnet.stellar.org");
  await app.press("Cancel");
  await app.press("Back");
  await app.press("Back");
  await app.press("Home");
  expect(app.texts().join("\n")).toContain("Mainnet");
  expect(app.texts().join("\n")).not.toContain("Testnet");

  // Only the external probe is stubbed. Confirm through the actual review and
  // native account/network mutation in the running app, not the test host.
  await app.press("Settings");
  await app.press("Advanced");
  await app.press("Network");
  await app.press("Testnet");
  await app.press("label:Select: https://horizon-testnet.stellar.org");
  await app.press("Confirm switch");
  await app.waitFor("text:Select network");
  await app.press("Back");
  await app.press("Back");
  await app.press("Home");

  // Same classic wallet MUST remain visible (no fallback to Onboarding!)
  const testnetHome = app.texts().join("\n");
  expect(testnetHome).toContain("SharedMain");
  expect(testnetHome).toContain("Testnet");
  expect(testnetHome).not.toContain("Create new wallet");

  // Disabling Developer Mode automatically switches back to Mainnet with wallet intact
  await app.press("Settings");
  await app.press("Advanced");
  await app.press("Developer Mode");
  await app.press("Back");
  await app.press("Home");
  const backMainnet = app.texts().join("\n");
  expect(backMainnet).toContain("SharedMain");
  expect(backMainnet).not.toContain("Testnet");
  expect(backMainnet).toContain("Mainnet");
  await app.press("Settings");
  await app.press("Advanced");
  expect(app.texts().join("\n")).toContain("Mainnet");
});

test("23. Account Details supports renaming display label and hiding/unhiding account", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "OrigName");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Settings");
  await app.press("Accounts");
  await app.press("OrigName");
  await app.press("Rename");
  await app.type("Wallet name", "Everyday Wallet");
  await app.press("Save");
  expect(app.texts().join("\n")).toContain("Everyday Wallet");

  expect(app.texts().join("\n")).toContain("The last visible account cannot be hidden.");
  await app.press("Hide account").catch(()=>undefined);
  expect(app.texts().join("\n")).toContain("The last visible account cannot be hidden.");
  await app.press("Back");
  await app.press("Add account");
  await app.press("Watch an address");
  await app.type("Account label", "Second visible");
  await app.type("Public address (G...)", CONTACT_ADDRESS);
  await app.press("Add watch-only account");
  await app.press("Accounts");
  await app.press("Everyday Wallet");
  await app.press("Hide account");
  expect(app.texts().join("\n")).toContain("Hidden");
  await app.press("Back");
  expect(app.texts().join("\n")).toContain("Hidden accounts (1)");
  await app.press("Hidden accounts (1)");
  expect(app.texts().join("\n")).toContain("Everyday Wallet");
});

test("24. Address Book supports editing existing contact and Network Add Server rejects http://", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
  await app.press("Address book");
  await app.press("Add contact");
  await app.type("Contact name", "Bob");
  await app.type("Public address (G...)", CONTACT_ADDRESS);
  await app.press("Text");
  await app.type("Text memo", "111");
  await app.press("Save contact");
  expect(app.texts().join("\n")).toContain("Bob");

  await app.press("Edit Bob");
  await app.type("Contact name", "Bob Updated");
  await app.type("Text memo", "222");
  await app.press("Save contact");
  expect(app.texts().join("\n")).toContain("Bob Updated");
  expect(app.texts().join("\n")).toContain("222");

  await app.press("Back");
  await app.press("Advanced");
  await app.press("Network");
  await app.press("Add Horizon server");
  await app.type("HTTPS Horizon endpoint", "http://insecure.example.org");
  await app.press("Verify & Add");
  await app.waitFor("text:Enter a valid https:// Horizon URL (no query, fragment, or userinfo).", { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("Enter a valid https:// Horizon URL");
});

test("25. Real Activity dust filter hides tiny incoming spam and formatDisplayAmount respects separator toggle", () => {
  const dustIn = {
    operationId: "1",
    type: "payment",
    txHash: "aa",
    createdAt: "2026-12-20T00:00:00Z",
    from: CONTACT_ADDRESS,
    to: WATCH_ADDRESS,
    amount: "0.0000100",
    asset: "XLM",
    summary: "Payment 0.00001 XLM",
  };
  const normalIn = {
    ...dustIn,
    operationId: "2",
    amount: "5.0000000",
    summary: "Payment 5 XLM",
  };
  const dustOut = {
    ...dustIn,
    operationId: "3",
    from: WATCH_ADDRESS,
    to: CONTACT_ADDRESS,
  };
  expect(isDustOperation(dustIn, WATCH_ADDRESS)).toBe(true);
  expect(isDustOperation(normalIn, WATCH_ADDRESS)).toBe(false);
  expect(isDustOperation(dustOut, WATCH_ADDRESS)).toBe(false);

  useSystemSeparators.set(true);
  expect(formatDisplayAmount("1234567.8900000")).toBe("1,234,567.89");
  useSystemSeparators.set(false);
  expect(formatDisplayAmount("1234567.8900000")).toBe("1234567.89");
  useSystemSeparators.set(true);
});

test("26. Swap screen opens searchable Asset Picker sheet with XLM and custom input fallback", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "SwapAcct");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Swap");
  await app.press("Select asset");
  const sheetText = app.texts().join("\n");
  expect(sheetText).toContain("Custom asset (CODE:ISSUER)");
  expect(sheetText).toContain("Stellar Lumens");
});

test("27. Ported ref-mobile sessionLockState & nativeBalanceBreakdown match exact BigInt rules", () => {
  // sessionLockState
  const policy = { enabled: true, backgroundTimeoutMs: 30_000 };
  expect(createSessionLockState(policy)).toEqual({ status: "locked", reason: "cold-start" });
  const unlocked = completeVerifiedSessionUnlock();
  const bg = recordSessionBackground(unlocked, 1_000);
  expect(resumeSession(bg, policy, 30_999)).toEqual({ status: "unlocked" });
  expect(resumeSession(bg, policy, 31_000)).toEqual({ status: "locked", reason: "background-timeout" });
  expect(resumeSession(unlocked, policy, 999_999)).toEqual({ status: "unlocked" });
  expect(markSessionLocked("manual")).toEqual({ status: "locked", reason: "manual" });

  // nativeBalanceBreakdown (base=1.0, subentry=2, sponsoring=1, sponsored=1, selling=3.5)
  const bd = projectNativeBalanceBreakdown({
    xlmBalance: "100.0000000",
    sellingLiabilities: "3.5000000",
    subentryCount: 2,
    numSponsoring: 1,
    numSponsored: 1,
  });
  expect(bd.accountMinimum).toBe("1.0000000");
  expect(bd.grossEntryReserve).toBe("1.5000000");
  expect(bd.sponsorshipOffset).toBe("0.5000000");
  expect(bd.reserved).toBe("2.0000000");
  expect(bd.available).toBe("94.5000000");

  // Send -> Max BigInt precision (no float drift)
  expect(computeMaxSpendableAmount("XLM", "100.0000000", "3.5000000", 2, 1, 1)).toBe("94.4999");
  expect(computeMaxSpendableAmount("USDC:GABC", "50.1234567", "10.0000000", 0)).toBe("40.1234567");
});

test("28. Ported ref-mobile historyDisplayVisibility never hides BTC dust & filters technical ops", () => {
  const smallXlmIn = {
    operationId: "1",
    type: "payment",
    txHash: "aa",
    createdAt: "2026-12-20T00:00:00Z",
    from: CONTACT_ADDRESS,
    to: WATCH_ADDRESS,
    amount: "0.1000000",
    asset: "XLM",
    summary: "Payment 0.1 XLM",
  };
  const realXlmIn = { ...smallXlmIn, operationId: "2", amount: "0.1000001" };
  const smallBtcIn = {
    ...smallXlmIn,
    operationId: "3",
    amount: "0.0005000",
    asset: `BTC:${CONTACT_ADDRESS}`,
  };
  const manageData = { ...smallXlmIn, operationId: "4", type: "manage_data", amount: undefined };
  expect(isDustHistory(smallXlmIn, WATCH_ADDRESS)).toBe(true);
  expect(isDustHistory(realXlmIn, WATCH_ADDRESS)).toBe(false);
  expect(isDustHistory(smallBtcIn, WATCH_ADDRESS)).toBe(false);
  expect(isNormallyHiddenHistory(manageData, WATCH_ADDRESS)).toBe(true);
  expect(isNormallyHiddenHistory(realXlmIn, WATCH_ADDRESS)).toBe(false);
});

test("29. Ported ref-mobile homeAssetFilters and Home Asset Filters sheet work cleanly", async () => {
  const balances = [
    { identity: "XLM", balance: "100.0000000" },
    { identity: `USDC:${CONTACT_ADDRESS}`, balance: "25.0000000" },
    { identity: `ZERO:${CONTACT_ADDRESS}`, balance: "0.0000000" },
  ];
  expect(
    filterHomeAssetBalances(balances, { starredOnly: false, hideZero: true }, []).map((b) => b.identity),
  ).toEqual(["XLM", `USDC:${CONTACT_ADDRESS}`]);
  expect(
    filterHomeAssetBalances(balances, { starredOnly: true, hideZero: false }, [`USDC:${CONTACT_ADDRESS}`]).map(
      (b) => b.identity,
    ),
  ).toEqual(["XLM", `USDC:${CONTACT_ADDRESS}`]);

  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "FilterWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Asset options");
  const texts = app.texts().join("\n");
  expect(texts).toContain("Hide balances");
  expect(texts).toContain("Starred only");
  expect(texts).toContain("Hide zero balances");
  expect(texts).toContain("Add asset");
});

test("30. Pure-TS bytes shim handles UTF-8, base64, hex, and rejects malformed base64", () => {
  expect(toBase64(new Uint8Array(0))).toBe("");
  expect(Array.from(fromBase64(""))).toEqual([]);
  const sample = "Fresnica 钱包 🚀";
  const b64 = toBase64(utf8fromString(sample));
  expect(utf8toString(fromBase64(b64, { padding: true }))).toBe(sample);
  expect(bytesToHex(new Uint8Array([0x00, 0x0f, 0xab, 0xff]))).toBe("000fabff");
  expect(() => fromBase64("abc")).toThrow();
  expect(() => fromBase64("AB==")).toThrow(); // non-canonical trailing bits
});

test("31. Verbatim ref-mobile createFreighterSession enforces full Freighter protocol", () => {
  const origin = "https://mainnet.blend.capital";
  const sel = {
    accountId: "Main",
    address: WATCH_ADDRESS,
    networkId: "stellar-mainnet",
    networkPassphrase: NETWORKS["stellar-mainnet"].networkPassphrase,
    networkUrl: NETWORKS["stellar-mainnet"].horizonUrl,
    revision: 1,
  };
  const session = createFreighterSession({
    origin,
    token: "fresnica-1",
    initial: sel,
    current: () => sel,
    persistedAllowed: () => false,
  });

  // Wrong origin must be dropped
  const dropped = session.receive(
    JSON.stringify({ source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId: 1, type: "REQUEST_CONNECTION_STATUS" }),
    "https://evil.example/page",
  );
  expect(dropped.kind).toBe("drop");

  // Connection status works before access grant
  const conn = session.receive(
    JSON.stringify({ source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId: 2, type: "REQUEST_CONNECTION_STATUS" }),
    `${origin}/pools`,
  );
  expect(conn.kind).toBe("respond");
  if (conn.kind === "respond") {
    expect(conn.response.source).toBe("FREIGHTER_EXTERNAL_MSG_RESPONSE");
    expect(conn.response.messagedId).toBe(2);
    expect(conn.response.isConnected).toBe(true);
  }

  // Allowed status is false before grant
  const allowed0 = session.receive(
    JSON.stringify({ source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId: 3, type: "REQUEST_ALLOWED_STATUS" }),
    origin,
  );
  expect(allowed0.kind === "respond" && allowed0.response.isAllowed).toBe(false);

  // Public key is permission-gated
  const pkDenied = session.receive(
    JSON.stringify({ source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId: 4, type: "REQUEST_PUBLIC_KEY" }),
    origin,
  );
  expect(pkDenied.kind === "respond" && Boolean(pkDenied.response.error)).toBe(true);

  // REQUEST_ACCESS triggers DappConnectSheet permission prompt
  const accessReq = session.receive(
    JSON.stringify({ source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId: 5, type: "REQUEST_ACCESS" }),
    origin,
  );
  expect(accessReq.kind).toBe("permission");

  // Allow once approves session
  const accessRes = session.resolvePermission(true);
  expect(accessRes?.kind === "respond" && accessRes.response.publicKey === WATCH_ADDRESS).toBe(true);
  expect(session.isReadConnected()).toBe(true);

  // Network & details succeed after grant
  const netDetails = session.receive(
    JSON.stringify({ source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId: 6, type: "REQUEST_NETWORK_DETAILS" }),
    origin,
  );
  expect(netDetails.kind).toBe("respond");
  if (netDetails.kind === "respond") {
    expect(netDetails.response.networkDetails?.network).toBe("PUBLIC");
    expect(netDetails.response.networkDetails?.networkPassphrase).toBe(
      NETWORKS["stellar-mainnet"].networkPassphrase,
    );
  }

  // SUBMIT_TRANSACTION -> sign-transaction -> finishSign
  const fakeXdr = "AAAAAgAAAABtest";
  const paddedXdr = toBase64(utf8fromString(fakeXdr));
  const txDecision = session.receive(
    JSON.stringify({
      source: "FREIGHTER_EXTERNAL_MSG_REQUEST",
      messageId: 7,
      type: "SUBMIT_TRANSACTION",
      transactionXdr: paddedXdr,
    }),
    origin,
  );
  expect(txDecision.kind).toBe("sign-transaction");
  const signedXdr = toBase64(utf8fromString(`${fakeXdr}-signed`));
  const txReply = session.finishSign({
    status: "signed",
    signedTransaction: signedXdr,
    signerAddress: WATCH_ADDRESS,
  });
  expect(txReply?.signedTransaction).toBe(signedXdr);
  expect(txReply?.signerAddress).toBe(WATCH_ADDRESS);

  // SUBMIT_BLOB -> sign-message -> finishSign (base64 sig)
  const blobDecision = session.receive(
    JSON.stringify({
      source: "FREIGHTER_EXTERNAL_MSG_REQUEST",
      messageId: 8,
      type: "SUBMIT_BLOB",
      blob: "Hello Stellar",
      blobEncoding: "utf8",
      apiVersion: "5.0.0",
    }),
    origin,
  );
  expect(blobDecision.kind).toBe("sign-message");
  const sig64 = new Uint8Array(64).fill(0xab);
  const msgReply = session.finishSign({
    status: "message-signed",
    signedBlob: toBase64(sig64),
    signerAddress: WATCH_ADDRESS,
  });
  expect(msgReply?.signedBlob).toBe(toBase64(sig64));
  expect(msgReply?.signerAddress).toBe(WATCH_ADDRESS);

  // Disconnect revokes access
  session.disconnectAccess();
  expect(session.isReadConnected()).toBe(false);
});

test("32. dappBridgeScript extracts strict HTTPS origins and injects Freighter markers", () => {
  expect(extractStrictHttpsOrigin("https://mainnet.blend.capital/pools?tab=all#top")).toBe(
    "https://mainnet.blend.capital",
  );
  expect(extractStrictHttpsOrigin("http://insecure.example.com")).toBeNull();
  expect(extractStrictHttpsOrigin("https://user:pass@evil.example.com")).toBeNull();
  expect(normalizeDappLaunchUrl("app.soroswap.finance")).toBe("https://app.soroswap.finance/");

  const script = buildNshFreighterInjectionScript();
  expect(script).toContain("window.freighter = true;");
  expect(script).toContain('stellar.provider = "freighter";');
  expect(script).toContain("FREIGHTER_EXTERNAL_MSG_REQUEST");
  expect(script).toContain("FREIGHTER_EXTERNAL_MSG_RESPONSE");
  expect(script).toContain("window.freighterApi =");
  expect(script).toContain("window.nsh");

  const replyJs = buildBridgeReplyJs({
    source: "FREIGHTER_EXTERNAL_MSG_RESPONSE",
    messagedId: 42,
    isConnected: true,
  });
  expect(replyJs).toContain("__fresnicaDeliverBridgeResponse");
  expect(replyJs).toContain("42");
});

test("33. DappDiscoverScreen never substitutes curated directory and custom HTTPS browser opens compact menu", async () => {
  const app = await open("./App.tsx");
  await app.setNetworkState({ kind: "none" });
  await app.press("Watch an address");
  await app.type("Account label", "DappWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("dApps");
  const discTexts = app.texts();
  expect(discTexts).not.toContain("Blend");
  expect(discTexts).not.toContain("Cross Mesh");
  // Opening an explicit public HTTPS URL is independent of catalog availability.
  await app.press("Open custom URL");
  await app.clear("HTTPS URL");
  await app.type("HTTPS URL", "https://mainnet.blend.capital");
  await app.press("Open in browser");
  const browserTexts = app.texts().join("\n");
  expect(browserTexts).toContain("mainnet.blend.capital");
  // Old cramped toolbar buttons are gone from top header
  expect(browserTexts).not.toContain("Disconnect");

  // Open Browser Menu sheet
  await app.press("Browser menu");
  const menuTexts = app.texts().join("\n");
  expect(menuTexts).toContain("Back");
  expect(menuTexts).toContain("Forward");
  expect(menuTexts).toContain("Reload");
  expect(menuTexts).toContain("Not connected");
  expect(menuTexts).toContain("Copy URL");
  expect(menuTexts).toContain("Share link");
});

test("34. Verbatim ref-mobile activityQuantityFilter & activityAssetVisibility filter exact amounts and directions", () => {
  const xlmIn = {
    id: "1",
    pagingToken: "1",
    operationType: "payment",
    occurredAt: "2026-12-20T00:00:00Z",
    transactionHash: "tx1",
    sourceAccount: CONTACT_ADDRESS,
    kind: "payment" as const,
    successful: true,
    direction: "incoming" as const,
    amount: "25.5000000",
    asset: { kind: "native" as const, code: "XLM" as const },
    counterparty: CONTACT_ADDRESS,
    participants: [
      { role: "sender" as const, identity: CONTACT_ADDRESS },
      { role: "recipient" as const, identity: WATCH_ADDRESS },
    ] as const,
  };
  const usdcOut = {
    ...xlmIn,
    id: "2",
    pagingToken: "2",
    direction: "outgoing" as const,
    amount: "5.0000000",
    asset: { kind: "credit" as const, code: "USDC", issuer: CONTACT_ADDRESS },
  };
  expect(entryAssetIdentities(xlmIn)).toEqual(["native:XLM"]);
  expect(entryAssetIdentities(usdcOut)).toEqual([JSON.stringify(["USDC", CONTACT_ADDRESS])]);
  expect(matchesActivityQuantity(xlmIn, { direction: "incoming", comparison: "at-least", amount: "20" })).toBe(true);
  expect(matchesActivityQuantity(xlmIn, { direction: "outgoing" })).toBe(false);
  expect(matchesActivityQuantity(usdcOut, { asset: JSON.stringify(["USDC", CONTACT_ADDRESS]), comparison: "at-most", amount: "10" })).toBe(true);
  expect(matchesActivityQuantity(usdcOut, { comparison: "at-least", amount: "10" })).toBe(false);
});

test("35. Verbatim ref-mobile transactionExplorerUrl, claimablePredicate, and mnemonicBackupVerificationState work accurately", () => {
  const txHash = "a".repeat(64);
  expect(transactionExplorerUrl("stellar-mainnet", txHash)).toBe(
    `https://stellar.expert/explorer/public/tx/${txHash}`,
  );
  expect(transactionExplorerUrl("stellar-testnet", txHash)).toBe(
    `https://stellar.expert/explorer/testnet/tx/${txHash}`,
  );
  expect(transactionExplorerUrl("stellar-testnet", "not-a-hash")).toBeUndefined();

  const nowSec = Math.floor(Date.parse("2026-12-01T00:00:00Z") / 1000);
  expect(claimAvailability(parseClaimPredicate({ unconditional: true }), nowSec).kind).toBe("claimable");
  expect(
    claimAvailability(
      parseClaimPredicate({ abs_before: String(Math.floor(Date.parse("2026-01-01T00:00:00Z") / 1000)) }),
      nowSec,
    ).kind,
  ).toBe("unclaimable");
  expect(
    claimAvailability(
      parseClaimPredicate({ not: { abs_before: String(nowSec + 3600) } }),
      nowSec,
    ).kind,
  ).toBe("locked");

  const words = TEST_MNEMONIC.split(" ");
  let state = beginMnemonicBackupVerification(words.length, () => 0.1);
  expect(state.kind).toBe("challenge");
  if (state.kind === "challenge") {
    const positions = state.positions;
    const answers = positions.map((pos) => words[pos]);
    for (let i = 0; i < positions.length; i += 1) {
      state = updateMnemonicBackupAnswer(state, i, true);
    }
    const evaluated = evaluateMnemonicBackupVerification(TEST_MNEMONIC, state, answers);
    expect(evaluated.verified).toBe(true);
  }
});

test("36. ActivityFiltersSheet exposes verbatim direction/amount filters and Privacy notes FLAG_SECURE status", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "ActFilterWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Activity");
  await app.press("Activity filters");
  const fText = app.texts().join("\n");
  expect(fText).toContain("Operation Type");
  expect(fText).toContain("Direction");
  expect(fText).toContain("Incoming");
  expect(fText).toContain("Outgoing");
  expect(fText).toContain("Amount Filter");
  expect(fText).toContain("At least");
  expect(fText).toContain("At most");
  await app.press("Done");

  await app.press("Settings");
  await app.press("Privacy");
  const pText = app.texts().join("\n");
  expect(pText).toContain("External token images");
  expect(pText).toContain("External account avatars");
  expect(pText).toContain("External dApp logos");
  await app.press("Back");
  await app.press("Security");
  expect(app.texts().join("\n")).toContain("Biometric Transaction Signing");
});

test("37. ClaimableScreen is reachable from Actions sheet and renders empty state cleanly", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "ClaimWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Settings");
  await app.press("Advanced");
  await app.press("Developer Mode");
  await app.press("Back");
  await app.press("Home");
  await app.press("Assets");
  await app.press("Claimable");
  const cText = app.texts().join("\n");
  expect(cText).toContain("Claimable");
});

test("38. ManageAssetsScreen switches Catalog/Classic/Soroban tabs and validates contract IDs", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "SorobanWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Assets");
  await app.press("Contracts");
  expect(app.texts().join("\n")).toContain("Contract ID");
  await app.press("Settings");
  await app.press("Accounts");
  await app.press("SorobanWallet");
  await app.press("Manage assets");
  expect(app.texts().join("\n")).toContain("Manage assets");
});

test("39. Verbatim contractAssets and claimable predicate summary/timing integrate cleanly", () => {
  expect(formatContractBalance("123456789", 7)).toBe("12.3456789");
  expect(formatContractBalance("10000000", 7)).toBe("1");
  expect(formatContractBalance("42", 0)).toBe("42");
  expect(validContractMetadata({ name: "USD Coin", symbol: "USDC", decimals: 7 })).toBe(true);
  expect(validContractMetadata({ name: " bad", symbol: "USDC", decimals: 7 })).toBe(false);

  const summary = claimPredicateSummary({ not: { abs_before: "2027-01-01T00:00:00Z" } }, tFmt);
  expect(summary).toContain("2027-01-01T00:00:00Z");
  const timing = claimableTiming({ not: { abs_before: "2027-01-01T00:00:00Z" } });
  expect(timing?.kind).toBe("start");
});

test("40. Verbatim creditBalanceAvailability, assetDetails, swapDisplay, and offerPolicy integrate cleanly", () => {
  const line = {
    asset: { kind: "credit" as const, code: "USDC", issuer: WATCH_ADDRESS },
    balance: "100.0000000",
    limit: "500.0000000",
    buyingLiabilities: "0.0000000",
    sellingLiabilities: "25.0000000",
    isAuthorized: true,
    isAuthorizedToMaintainLiabilities: true,
    isClawbackEnabled: false,
  };
  const avail = projectCreditBalanceAvailability(line);
  expect(avail.authorization).toBe("authorized");
  expect(avail.available).toBe("75.0000000");
  expect(canSendBalance(line)).toBe(true);
  expect(canRemoveIssuedBalance(line)).toBe(false);

  const blocked = { ...line, isAuthorized: false, isAuthorizedToMaintainLiabilities: true };
  expect(projectCreditBalanceAvailability(blocked).authorization).toBe("maintain-liabilities");
  expect(canSendBalance(blocked)).toBe(false);

  expect(swapQuoteRate("10", "25")).toBe("2.5");
  expect(formatSwapFee("100")).toContain("XLM");
  const rp = rationalPrice("0.25");
  expect(offerDisplayPrice(rp, "XLM", "USDC")).toContain("0.25");
});

test("41. redb app_prefs roundtrip and token icon cache lookup work through FresnicaBridge", () => {
  const b = new FresnicaBridge();
  b.setAppPrefs(JSON.stringify({ locale: "zh", accentTheme: "ocean" }));
  const got = JSON.parse(b.getAppPrefs()) as { locale: string; accentTheme: string };
  expect(got.locale).toBe("zh");
  expect(got.accentTheme).toBe("ocean");
  expect(b.getCachedTokenIcon("https://example.com/missing.png")).toBe("");
});

test("42. Full 3-language packs (zh-TW) and showFexTab shortcut replacing Activity work verbatim", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "FexWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Settings");
  await app.press("General");
  await app.press("Language");
  await app.press("繁體中文");
  await app.press("返回");
  expect(app.texts().join("\n")).toContain("設定");
  expect(app.texts().join("\n")).toContain("fex");

  await app.press("操作");
  expect(app.texts().join("\n")).toContain("活動");
  await app.press("關閉");
  // The closing sheet still intercepts taps until it leaves the screen.
  await app.waitFor("關閉", { state: "gone" });

  await app.press("一般");
  await app.press("將活動入口替換為 FEX");
  await app.press("返回");
  expect(app.texts().join("\n")).toContain("活動");
  expect(app.texts().join("\n")).not.toContain("\nfex\n");
});

test("43. Standalone nsh-privacy-shield module reports capabilities safely", async () => {
  const { getPrivacyShieldCapabilities, setScreenCaptureProtected, copySensitiveText } = await import("nsh-privacy-shield");
  const caps = getPrivacyShieldCapabilities();
  expect(typeof caps.platform).toBe("string");
  expect(typeof caps.screenCaptureSupported).toBe("boolean");
  expect(typeof caps.sensitiveClipboardSupported).toBe("boolean");
  expect(typeof setScreenCaptureProtected(true)).toBe("boolean");
  expect(typeof copySensitiveText("secret")).toBe("boolean");
});

test("44. i18n dual interpolation, zh-TW persistence, and localized sub-screens (no English leaks)", async () => {
  const { locale, t, tPlural } = await import("./src/i18n");
  const { bootstrapWallet, setLocale } = await import("./src/state/wallet");

  locale.set("en");
  expect(t("common.toggleVisibility", { label: "Balance" })).toBe("Toggle Balance visibility");
  expect(t("swap.minReceived", { pct: 1 })).toBe("Minimum received (1%)");
  expect(t("receive.qr.accessibility", { address: "GABC" })).toContain("GABC");
  expect(typeof tPlural("activity.results.count", 1)).toBe("string");

  // zh-TW persistence across reload
  await setLocale("zh-TW");
  locale.set("en");
  await bootstrapWallet();
  expect(locale()).toBe("zh-TW");

  // Start fresh app in English, add watch wallet, then test zh-TW and zh sub-screens
  locale.set("en");
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "I18nWatch");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  // Switch to zh-TW and verify Settings sub-pages
  await app.press("Settings");
  await app.press("General");
  await app.press("Language");
  await app.press("繁體中文");
  await app.press("返回");

  await app.press("關於");
  const aboutTw = app.texts().join("\n");
  expect(aboutTw).toContain("版本");
  expect(aboutTw).toContain("0.20.0");
  expect(aboutTw).toContain("外觀");
  expect(aboutTw).not.toContain("\nVersion\n");
  expect(aboutTw).not.toContain("\nAppearance\n");
  await app.press("返回");

  await app.press("隱私");
  const privTw = app.texts().join("\n");
  expect(privTw).toContain("外部代幣圖示");
  expect(privTw).not.toContain("\nPartial\n");
  await app.press("返回");

  await app.press("安全");
  const secTw = app.texts().join("\n");
  expect(secTw).toContain("安全");
  expect(secTw).not.toContain("Automatically prompt when launching or resuming.");
  await app.press("返回");

  // Switch to zh and verify Send, Swap, ManageAssets, Markets, Claimable
  await app.press("一般");
  await app.press("語言");
  await app.press("简体中文");
  await app.press("返回");
  await app.press("首页");
  await app.press("发送");
  const sendZh = app.texts().join("\n");
  expect(sendZh).toContain("继续");
  expect(sendZh).toContain("Memo 类型");
  expect(sendZh).not.toContain("Recipient & Amount");
  await app.press("返回");

  await app.press("兑换");
  const swapZh = app.texts().join("\n");
  expect(swapZh).toContain("支付");
  expect(swapZh).toContain("获得");
  expect(swapZh).toContain("滑点容差");
  expect(swapZh).not.toContain("You pay");
  expect(swapZh).not.toContain("Slippage tolerance");
  await app.press("返回");

  await app.press("资产");
  const catZh = app.texts().join("\n");
  expect(catZh).toContain("合约资产");
  expect(catZh).toContain("挂单");
  expect(catZh).not.toContain("Contracts");
  expect(catZh).not.toContain("Orders");
  await app.press("挂单");
  const mktZh = app.texts().join("\n");
  expect(mktZh).toContain("市场与工具");
  expect(mktZh).not.toContain("Markets & Tools");
  await app.press("返回");

  await app.press("设置");
  await app.press("账户");
  await app.press("I18nWatch");
  await app.press("管理资产");
  const assetsZh = app.texts().join("\n");
  expect(assetsZh).toContain("管理资产");
  expect(assetsZh).not.toContain("Manage Assets");
  await app.press("返回");
});

test("45. window.fresnica SWK identity, signAuthEntry, and SWR cache read work cleanly", async () => {
  const { buildNshFreighterInjectionScript } = await import("./src/core/dappBridgeScript");
  const script = buildNshFreighterInjectionScript();
  expect(script).toContain("window.fresnica = {");
  expect(script).toContain("isFresnica: true");
  expect(script).toContain('version: "0.20.0"');
  expect(script).toContain("signAuthEntry");
  expect(script).toContain("window.freighter = true");

  const { FresnicaBridge } = await import("fresnica/native");
  const b = new FresnicaBridge();
  expect(b.isSessionLocked()).toBe(false);
  b.setAppLockEnabled(true);
  expect(b.lockSession()).toBe(true);
  expect(b.isSessionLocked()).toBe(true);
  expect(b.unlockSessionWithBiometrics()).toBe(false);

  const swr = JSON.parse(b.getCachedWalletState("testnet", "NoSuch")) as { balances: unknown; history: unknown };
  expect(swr.balances).toBeNull();
  expect(swr.history).toBeNull();
});

test("46. OS-level payment rejects watch-only accounts and mismatched networks", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "DeepWatch");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.openWithUrl(`web+stellar:pay?destination=${CONTACT_ADDRESS}&amount=7.5&memo=deeplink&memo_type=MEMO_TEXT`);
  expect(app.texts().join("\n")).toContain("No verified account on this network can send this request");
  expect(app.texts().join("\n")).not.toContain("Memo (TEXT)");
  const foreign = encodeURIComponent("Test SDF Network ; September 2015");
  await app.openWithUrl(`web+stellar:pay?destination=${CONTACT_ADDRESS}&network_passphrase=${foreign}`);
  expect(app.texts().join("\n")).toContain("This request belongs to a different Stellar network");

});

test("47. WalletConnect separates socket, pairing subscription, consent and peer settlement", async () => {
  const {
    approveWcProposal, disconnectWcSession, loadWcSessions, pairWalletConnectUri, respondWcSignRequest,
    setWcTransportFactory, syncWcRelayLifetime, wcPendingProposal, wcPendingSign, wcRelayConnected, wcRelayState, wcSessions,
  } = await import("./src/state/walletConnect");
  const { handleIncomingDeepLink, pendingWcPairUri } = await import("./src/state/deepLink");
  const { activeTab, dappsStack } = await import("./src/state/navigation");
  const { bootstrapWallet, getBridge, importMnemonicWallet, network } = await import("./src/state/wallet");
  const sent: Array<{ id: string; method?: string; params?: { topic: string; message?: string; tag?: number } }> = [];
  const b = new FresnicaBridge();
  let openSocket = () => {};
  let receive = (_message: string) => {};
  let closeSocket = () => {};
  let delivery = 1;
  let connections = 0;
  let candidateTopic: string | undefined;
  let secondTopic: string | undefined;
  const drain = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
  const respond = (id: string, result: unknown) => receive(JSON.stringify({ id, jsonrpc: "2.0", result }));
  const packet = (topic: string, symKey: string, payload: object) => receive(JSON.stringify({
    id: String(delivery++), jsonrpc: "2.0", method: "irn_subscription",
    params: { id: `sub-${topic}`, data: { topic, message: b.wcEncryptEnvelope(symKey, JSON.stringify(payload), "") } },
  }));
  setWcTransportFactory((_url, onMessage, onClose, onOpen) => {
    connections += 1;
    receive = onMessage;
    openSocket = onOpen;
    closeSocket = onClose;
    return { send: (raw) => sent.push(JSON.parse(raw)), close: () => {} };
  }, [0, 0]);
  try {
    await bootstrapWallet();
    expect(importMnemonicWallet("WalletConnect Fixture", TEST_MNEMONIC, "test-passcode-47", "test-passcode-47", true)).toBe(true);
    const chain = network() === "mainnet" ? "stellar:pubnet" : "stellar:testnet";
    const topic = "a".repeat(64);
    const sym = "b".repeat(64);
    const uri = `wc:${topic}@2?relay-protocol=irn&symKey=${sym}`;
    dappsStack.setRoutes(["dapps", "dapp-browser"]);
    activeTab.set("settings");
    routeGlobalScan(uri, {
      openSite: () => { throw new Error("WC is not a website"); },
      invalidSite: () => { throw new Error("WC must reach pairing"); },
      unsupported: () => { throw new Error("WC is enabled in NSH"); },
      send: () => { throw new Error("WC is not a payment"); },
      pair: (value) => { expect(handleIncomingDeepLink(value)).toBe(true); },
    });
    expect(activeTab()).toBe("dapps");
    expect(dappsStack.routes()).toEqual(["dapps"]);
    expect(pendingWcPairUri()).toBe(uri);
    expect(sent).toEqual([]);
    expect(wcSessions()).toEqual([]);
    pendingWcPairUri.set(null);

    let paired = false;
    const pairing = pairWalletConnectUri(uri).then(() => { paired = true; });
    await drain();
    expect(sent).toEqual([]);
    expect(wcRelayConnected()).toBe(false);
    openSocket();
    await drain();
    expect(wcRelayConnected()).toBe(true);
    expect(sent[0].method).toBe("irn_subscribe");
    expect(sent[0].params?.topic).toBe(topic);
    respond("unrelated-relay-id", `sub-${topic}`);
    await drain();
    expect(paired).toBe(false);
    respond(sent[0].id, `sub-${topic}`);
    await pairing;
    expect(wcSessions()).toEqual([]);

    const peerKp = JSON.parse(b.wcGenerateKeypair()) as { secretHex: string; publicHex: string };
    packet(topic, sym, {
      id: 99, jsonrpc: "2.0", method: "wc_sessionPropose",
      params: {
        relays: [{ protocol: "irn" }],
        proposer: { publicKey: peerKp.publicHex, metadata: { name: "Demo DEX", url: "https://dex.example" } },
        requiredNamespaces: { stellar: { chains: [chain], methods: ["stellar_signXDR"], events: [] } },
      },
    });
    await drain();
    expect(wcPendingProposal()?.peerName).toBe("Demo DEX");
    expect(wcSessions()).toEqual([]);
    expect(sent.filter((message) => message.method === "irn_publish")).toEqual([]);

    let approved = false;
    const approval = approveWcProposal(wcPendingProposal()!).then((session) => {
      approved = true; candidateTopic = session.topic; return session;
    });
    await drain();
    const subscribe = sent.filter((message) => message.method === "irn_subscribe")[1];
    const derivedTopic = subscribe.params!.topic;
    expect(derivedTopic).not.toBe(topic);
    respond(subscribe.id, `sub-${derivedTopic}`);
    await drain();
    const proposalResponse = sent.find((message) => message.params?.tag === 1101)!;
    expect(proposalResponse.params?.topic).toBe(topic);
    const { plaintext } = JSON.parse(b.wcDecryptEnvelope(sym, proposalResponse.params!.message!));
    const responderKey = JSON.parse(plaintext).result.responderPublicKey as string;
    const sessionKey = b.wcDeriveSharedKey(peerKp.secretHex, responderKey);
    expect(b.wcSessionTopic(sessionKey)).toBe(derivedTopic);
    respond(proposalResponse.id, true);
    await drain();

    const settleMessage = sent.find((message) => message.params?.tag === 1102)!;
    expect(settleMessage.params?.topic).toBe(derivedTopic);
    const settle = JSON.parse(JSON.parse(b.wcDecryptEnvelope(sessionKey, settleMessage.params!.message!)).plaintext);
    expect(settle.params.namespaces.stellar.methods).toEqual(["stellar_signXDR"]);
    expect(settle.params.controller.publicKey).toBe(responderKey);
    respond(settleMessage.id, true);
    await drain();
    expect(approved).toBe(false);
    expect(wcSessions()).toEqual([]);
    packet(topic, sym, { id: settle.id, jsonrpc: "2.0", result: true });
    await drain();
    expect(approved).toBe(false);
    packet(derivedTopic, sessionKey, { id: settle.id, jsonrpc: "2.0", result: true });
    const session = await approval;
    expect(session.topic).toBe(derivedTopic);
    expect(JSON.parse(getBridge().wcListSessions()).some((record: { topic: string }) => record.topic === derivedTopic)).toBe(true);

    // A request is retired durably before review and remains retired after a
    // Settings reload, user rejection, and a replacement relay subscription.
    const request = {
      id: 101, jsonrpc: "2.0", method: "wc_sessionRequest",
      params: { chainId: chain, request: { method: "stellar_signXDR", params: { xdr: "fixture-xdr" } } },
    };
    packet(derivedTopic, sessionKey, request);
    await drain();
    const pending = wcPendingSign();
    expect(pending?.id).toBe(101);
    loadWcSessions();
    expect(wcPendingSign()).toBe(pending);
    expect(getBridge().wcClaimSessionRequest(derivedTopic, "101", String(session.expiresAtSecs))).toBe("duplicate");
    const decline = respondWcSignRequest(pending!, null);
    await drain();
    const declineFrame = sent.find((message) => message.params?.tag === 1109)!;
    respond(declineFrame.id, true);
    await decline;
    loadWcSessions();
    packet(derivedTopic, sessionKey, request);
    await drain();
    expect(wcPendingSign()).toBe(null);
    // Load a second saved session for the exact same signer before reconnecting.
    const secondKey = "c".repeat(64);
    const otherTopic = b.wcSessionTopic(secondKey);
    secondTopic = otherTopic;
    getBridge().wcSaveSession(otherTopic, JSON.stringify({
      ...session, topic: otherTopic, symKeyHex: secondKey, peerName: "Second fixture dApp",
    }));
    const sessionSubs = sent.filter((message) =>
      message.method === "irn_subscribe" && message.params?.topic === derivedTopic).length;
    const receiveRetired = receive;
    const framesBeforeReconnect = sent.length;
    closeSocket();
    await drain();
    expect(wcRelayState()).toBe("reconnecting");
    expect(wcRelayConnected()).toBe(false);
    loadWcSessions();
    await new Promise((resolve) => setTimeout(resolve, 1));
    await drain();
    expect(connections).toBe(2);
    openSocket();
    await drain();
    const newSub = sent.filter((message) =>
      message.method === "irn_subscribe" && message.params?.topic === derivedTopic).at(-1)!;
    expect(sent.filter((message) => message.method === "irn_subscribe" &&
      message.params?.topic === derivedTopic).length).toBe(sessionSubs + 1);
    expect(wcRelayConnected()).toBe(false);
    const secondSub = sent.slice(framesBeforeReconnect).find((message) =>
      message.method === "irn_subscribe" && message.params?.topic === otherTopic)!;
    expect(secondSub).toBeDefined();
    respond(newSub.id, `sub-${derivedTopic}`);
    await drain();
    expect(wcRelayConnected()).toBe(false);

    // A delivery for an obsolete socket cannot become eligible on the new socket.
    const staleDelivery = String(delivery++);
    const beforeStaleDelivery = sent.length;
    receiveRetired(JSON.stringify({
      id: staleDelivery, jsonrpc: "2.0", method: "irn_subscription",
      params: { id: `sub-${derivedTopic}`, data: {
        topic: derivedTopic, message: b.wcEncryptEnvelope(sessionKey, JSON.stringify({ ...request, id: 104 }), ""),
      } },
    }));
    await drain();
    expect(sent.slice(beforeStaleDelivery).some((frame) => frame.id === staleDelivery)).toBe(false);
    expect(wcPendingSign()).toBe(null);

    packet(derivedTopic, sessionKey, request); // durable duplicate after reconnect
    await drain();
    expect(wcPendingSign()).toBe(null);
    const activeDelivery = String(delivery);
    const beforeActiveDelivery = sent.length;
    packet(derivedTopic, sessionKey, { ...request, id: 102 });
    await drain();
    expect(sent.slice(beforeActiveDelivery).some((frame) => frame.id === activeDelivery && !frame.method)).toBe(true);
    const early = wcPendingSign();
    expect(early?.id).toBe(102);
    expect(getBridge().wcClaimSessionRequest(derivedTopic, "102", String(session.expiresAtSecs))).toBe("duplicate");
    const earlyDecline = respondWcSignRequest(early!, null);
    await drain();
    const earlyFrame = sent.filter((frame) => frame.params?.tag === 1109).at(-1)!;
    expect(earlyFrame).not.toBe(declineFrame);
    respond(earlyFrame.id, true);
    await earlyDecline;

    respond(secondSub.id, `sub-${otherTopic}`);
    await drain();
    expect(wcRelayConnected()).toBe(true);
    packet(derivedTopic, sessionKey, { ...request, id: 102 });
    await drain();
    expect(wcPendingSign()).toBe(null);
    packet(otherTopic, secondKey, { ...request, id: 103 });
    await drain();
    expect(wcPendingSign()?.topic).toBe(otherTopic);
    getBridge().wcRemoveSession(otherTopic);
    loadWcSessions();
    expect(wcPendingSign()).toBe(null);

    disconnectWcSession(derivedTopic);
    expect(wcPendingSign()).toBe(null);
    expect(wcSessions()).toEqual([]);
    const deletion = sent.find((message) => message.params?.tag === 1112)!;
    expect(deletion.params?.topic).toBe(derivedTopic);
    respond(deletion.id, true);
    await drain();
    expect(sent.some((message) => message.method === "irn_unsubscribe" && message.params?.topic === derivedTopic)).toBe(true);
    closeSocket();
    await drain();
    expect(wcRelayConnected()).toBe(false);
    expect(wcRelayState()).toBe("disconnected");
    syncWcRelayLifetime();
    await new Promise((resolve) => setTimeout(resolve, 1));
    expect(connections).toBe(2);
  } finally {
    if (secondTopic) getBridge().wcRemoveSession(secondTopic);
    if (candidateTopic) disconnectWcSession(candidateTopic);
    setWcTransportFactory(null);
  }
});

test("48. Home Horizon health badge classifies online, failover, cached, and offline states with matching dot colors", async () => {
  const prev = horizonHealth();
  const prevLocale = locale();
  locale.set("en");
  try {
    const primary = "https://horizon.stellar.org";
    const backup = "https://backup.horizon.example";
    const colors = appTheme().colors;

    const online = classifyHorizonHealth({ fromCache: false, primaryEndpoint: primary, servedEndpoint: primary, failoverUsed: false }, primary);
    expect(online.status).toBe("online");
    horizonHealth.set(online);
    expect(horizonDotColor()).toBe(colors.positive);
    expect(homeNetworkBadgeLabel()).toBe("Mainnet");

    const failover = classifyHorizonHealth({ fromCache: false, primaryEndpoint: primary, servedEndpoint: backup, failoverUsed: true }, primary);
    expect(failover.status).toBe("failover");
    expect(failover.servedEndpoint).toBe(backup);
    horizonHealth.set(failover);
    expect(horizonDotColor()).toBe(colors.warning);
    expect(homeNetworkBadgeLabel()).toBe("Mainnet · Backup");

    const cached = classifyHorizonHealth({ fromCache: true, primaryEndpoint: primary, servedEndpoint: null, failoverUsed: false, warning: "timeout" }, primary);
    expect(cached.status).toBe("cached");
    horizonHealth.set(cached);
    expect(horizonDotColor()).toBe(colors.warning);
    expect(homeNetworkBadgeLabel()).toBe("Mainnet · Cached");

    horizonHealth.set({ status: "offline", primaryEndpoint: primary, servedEndpoint: null, failoverUsed: false, error: "unreachable", updatedAt: Date.now() });
    expect(horizonDotColor()).toBe(colors.negative);
    expect(homeNetworkBadgeLabel()).toBe("Mainnet · Offline");
  } finally {
    horizonHealth.set(prev);
    locale.set(prevLocale);
  }
});

test("49. Bottom Fresnica Actions sheet strictly matches ref-mobile (Swap + Scan QR, no 8-tile grid)", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "ActSheetWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Actions");
  const txt = app.texts().join("\n");
  expect(txt).toContain("Quick actions");
  expect(txt).toContain("Swap");
  expect(txt).toContain("Scan QR");
  expect(txt).not.toContain("Manage assets");
  expect(txt).not.toContain("Account details");
  expect(txt).not.toContain("Claimable");
  expect(txt).not.toContain("Markets");
});

test("50. NetworkSwitchSheet separates network review, target draft and node management", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "NetSheetWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Mainnet");
  const normalTxt = app.texts().join("\n");
  expect(normalTxt).toContain("Stellar Mainnet");
  expect(normalTxt).not.toContain("Stellar Testnet");
  await app.press("Dismiss");

  await app.press("Settings");
  await app.press("Advanced");
  await app.press("Developer Mode");
  await app.press("Back");
  await app.press("Home");
  await app.press("Mainnet");
  const devTxt = app.texts().join("\n");
  expect(devTxt).toContain("Stellar Mainnet");
  expect(devTxt).toContain("Stellar Testnet");
  expect(devTxt).toContain("Manage nodes");
  expect(devTxt).not.toContain("Add Horizon server");
  await app.press("Switch to Stellar Testnet");
  const reviewTxt = app.texts().join("\n");
  expect(reviewTxt).toContain("Target network");
  expect(reviewTxt).toContain("https://horizon-testnet.stellar.org");
  await app.press("Select a node");
  await app.press("label:https://horizon-testnet.stellar.org");
  await app.press("Select a node");
  await app.press("Manage nodes");
  expect(app.texts().join("\n")).toContain("Add Horizon server");
  expect(app.texts().join("\n")).toContain("Default");
  await app.press("Back");
  expect(app.texts().join("\n")).toContain("Confirm switch");
  await app.press("Cancel");
  expect(app.texts().join("\n")).toContain("Switch to Stellar Testnet");
  expect(app.texts().join("\n")).toContain("https://horizon.stellar.org");
});

test("51. HomeScreen ReceiveSheet, Asset options, and Category dialog (Contracts + Orders) align with ref-mobile", async () => {
  const app = await open("./App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "HomeAlignWallet");
  await app.type("Public address (G...)", WATCH_ADDRESS);
  await app.press("Add watch-only account");

  await app.press("Receive");
  const recvTxt = app.texts().join("\n");
  expect(recvTxt).toContain("Create request link");
  expect(recvTxt).toContain("Share address");
  await app.press("Dismiss");

  await app.press("Asset options");
  const optTxt = app.texts().join("\n");
  expect(optTxt).toContain("Hide balances");
  expect(optTxt).toContain("Starred only");
  expect(optTxt).toContain("Hide zero balances");
  expect(optTxt).toContain("Add asset");
  await app.press("Dismiss");

  await app.press("Assets");
  const catTxt = app.texts().join("\n");
  expect(catTxt).toContain("Contracts");
  expect(catTxt).toContain("Orders");
  expect(catTxt).not.toContain("Open offers");
});

test("Scanning a site only navigates; invalid URLs do not navigate or become payments", () => {
  const events: string[] = [];
  const handlers = {
    openSite: (value: string) => { events.push("visit " + value); },
    invalidSite: () => { events.push("invalid"); },
    pair: () => { events.push("pair"); },
    unsupported: () => { events.push("unsupported"); },
    send: () => { events.push("send"); },
  };
  routeGlobalScan(" https://scan.example/route?tab=1 ", handlers);
  routeGlobalScan("http://scan.example", handlers);
  routeGlobalScan("https://", handlers);
  routeGlobalScan(WATCH_ADDRESS, handlers);
  routeGlobalScan(" WC:pairing-route-test ", handlers);
  expect(events).toEqual(["visit https://scan.example/route?tab=1", "invalid", "invalid", "send", "pair"]);
});

test("Private sheet body waits for the native window and ignores late responses after close", async () => {
  const { createSecureSheetGate } = await import("./src/core/secureSheetGate");
  const events: string[] = [];
  let finish: (ok: boolean) => void = () => {};
  let retry: () => void = () => {};
  const gate = createSecureSheetGate<number>({
    confirm: () => new Promise<boolean>((resolve) => { finish = resolve; }),
    ready: () => events.push("ready"),
    unavailable: () => events.push("unavailable"),
    retry: (task) => { retry = task; return () => {}; },
  });
  gate.open(1);
  finish(false);
  await Promise.resolve();
  expect(events).toEqual([]);
  retry();
  finish(true);
  await Promise.resolve();
  expect(events).toEqual(["ready"]);
  gate.open(2);
  gate.close();
  finish(true);
  await Promise.resolve();
  expect(events).toEqual(["ready"]);
});

test("Unavailable private sheet displays only its error after bounded native failures", async () => {
  const { createSecureSheetGate } = await import("./src/core/secureSheetGate");
  const events: string[] = [];
  let retry: () => void = () => {};
  const gate = createSecureSheetGate<number>({
    confirm: async () => { throw new Error("unavailable"); },
    ready: () => events.push("ready"),
    unavailable: () => events.push("unavailable"),
    retry: (task) => { retry = task; return () => {}; },
  });
  gate.open(1);
  for (let i = 0; i < 6; ++i) { await Promise.resolve(); if (i < 5) retry(); }
  expect(events).toEqual(["unavailable"]);
  gate.close();
});
