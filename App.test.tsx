import { expect, open, test } from "nsh/test";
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

test("1. Settings About & General display v0.8.0, SDK v5, Dark theme, and Chinese/English locale", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
  await app.press("About");
  const aboutText = app.texts().join("\n");
  expect(aboutText).toContain("Fresnica v0.8.0 · SDK v5 · Core Client v");
  expect(aboutText).toContain("NSH 0.10.1");
  expect(aboutText).toContain("Interface Flow 1.1");

  await app.press("Back");
  await app.press("General");
  await app.press("Dark Appearance (Interface Flow 1.1)");
  expect(app.texts().join("\n")).toContain("#101312 Dark emerald");

  await app.press("简体中文");
  expect(app.texts().join("\n")).toContain("网络与外观");
  await app.press("English");
  expect(app.texts().join("\n")).toContain("Network & Appearance");
});

test("2. validates Stellar addresses and saves watch-only wallets in fresnica-client", async () => {
  const app = await open("./App.tsx");
  await app.press("Add watch-only account");
  await app.type("Wallet name", "Treasury Watch");
  await app.type("Public Stellar address", "INVALID_ADDRESS");
  await app.press("Add watch account");
  expect(
    app.texts().some((t) => {
      const l = t.toLowerCase();
      return l.includes("invalid") || l.includes("strkey") || l.includes("address");
    }),
  ).toBe(true);

  const app2 = await open("./App.tsx");
  await app2.press("Add watch-only account");
  await app2.type("Wallet name", "Treasury Watch");
  await app2.type("Public Stellar address", WATCH_ADDRESS);
  await app2.press("Add watch account");
  const rendered = app2.texts().join("\n");
  expect(rendered).toContain("Treasury Watch");
  expect(rendered).toContain("Watch-only");
});

test("3. creates 12-word wallet, rejects wrong passcode, and signs SEP-53 via Markets", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "Primary Signer");
  await app.type("Passcode", "pass-12345");
  await app.press("Generate 12-word wallet");

  const homeTexts = app.texts().join("\n");
  expect(homeTexts).toContain("Primary Signer");
  expect(homeTexts).toContain("Protected signer");
  expect(homeTexts).toContain("Backup recovery phrase");

  await app.press("Markets");
  await app.press("SEP-53");
  await app.type("Message to sign", "Fresnica auth challenge");
  await app.type("Signing passcode", "wrong-pass");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("invalid Fresnica passphrase");

  await app.type("Signing passcode", "pass-12345");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("SEP-53 signature:");
});

test("4. Account Details Sheet menus reveal backup, reprotect passcode, and detach signer", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "Lifecycle Wallet");
  await app.type("Passcode", "oldpass-1");
  await app.press("Generate 12-word wallet");

  await app.press("Details");
  await app.press("Reveal Recovery Material");
  await app.type("Reveal passcode", "oldpass-1");
  await app.press("Reveal backup");
  expect(app.texts().join("\n")).toContain("12-word Recovery Phrase");
  await app.press("Hide backup");
  expect(app.texts().join("\n")).not.toContain("12-word Recovery Phrase");
  await app.press("Close");

  await app.press("Change Wallet Passcode");
  await app.type("Current passcode", "oldpass-1");
  await app.type("New passcode", "newpass-2");
  await app.press("Update passcode");
  expect(app.texts().join("\n")).toContain("Passcode updated in WalletStorage");

  await app.press("Back");
  await app.press("Markets");
  await app.press("SEP-53");
  await app.type("Message to sign", "Post-reprotect");
  await app.type("Signing passcode", "oldpass-1");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("invalid Fresnica passphrase");

  await app.type("Signing passcode", "newpass-2");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("SEP-53 signature:");

  await app.press("Back");
  await app.press("Details");
  await app.press("Detach Signing Key");
  await app.type("Detach passcode", "newpass-2");
  await app.press("Detach signer (Watch-only)");
  expect(app.texts().join("\n")).toContain("Signer detached (watch-only)");
  expect(app.texts().join("\n")).toContain("Watch-only");
});

test("5. imports 12-word BIP-39 recovery phrase via Onboarding", async () => {
  const app = await open("./App.tsx");
  await app.press("Import recovery phrase");
  await app.type("Wallet name", "Restored Phrase");
  await app.type("Recovery phrase (12 or 24 words)", TEST_MNEMONIC);
  await app.type("Passcode", "pass-phrase-1");
  await app.press("Import recovery phrase");

  const rendered = app.texts().join("\n");
  expect(rendered).toContain("Restored Phrase");
  expect(rendered).toContain("Protected signer");
});

test("6. manages strict https dApp grants in redb and cascades removal on Account Details delete", async () => {
  const app = await open("./App.tsx");
  await app.press("Add watch-only account");
  await app.type("Wallet name", "dApp Wallet");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("dApps");
  await app.press("Grant origin");
  expect(app.texts()).toContain("https://app.stellar.org");

  await app.press("Revoke");
  expect(app.texts()).not.toContain("https://app.stellar.org");

  await app.press("Grant origin");
  expect(app.texts()).toContain("https://app.stellar.org");

  await app.press("Home");
  await app.press("Details");
  await app.press("Remove wallet");
  await app.press("Confirm remove wallet");
  await app.press("dApps");
  expect(app.texts()).not.toContain("https://app.stellar.org");
  expect(app.texts()).toContain("No granted dApp origins for this wallet.");
});

test("7. persists and deletes Address Book contacts via Settings -> Address Book", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
  await app.press("Address Book");
  await app.type("Contact name", "Alice");
  await app.type("Contact Stellar address", CONTACT_ADDRESS);
  await app.type("Contact memo (optional)", "invoice-7");
  await app.press("Save contact");

  const withContact = app.texts().join("\n");
  expect(withContact).toContain("Alice");
  expect(withContact).toContain("memo: invoice-7");

  await app.press("Delete Alice");
  expect(app.texts()).toContain("Address book is empty.");
});

test("8. Receive QR renders live Rust-generated SEP-0007 URI and QR SVG", async () => {
  const app = await open("./App.tsx");
  await app.press("Add watch-only account");
  await app.type("Wallet name", "QR Account");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("Receive");
  await app.type("Requested amount (optional)", "15.5");
  await app.type("Requested memo (optional)", "coffee");
  const texts = app.texts().join("\n");
  expect(texts).toContain(`web+stellar:pay?destination=${WATCH_ADDRESS}`);
  expect(texts).toContain("amount=15.5");
  expect(texts).toContain("memo=coffee");
});

test("9. Send prefills SEP-0007 payment URI and enforces Mainnet safety lock", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
  await app.press("Advanced");
  await app.press("Mainnet");
  await app.press("Back");
  await app.press("Home");

  await app.press("Add watch-only account");
  await app.type("Wallet name", "Mainnet Watch");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("Send");
  const sep7 = `web+stellar:pay?destination=${CONTACT_ADDRESS}&amount=12.5&memo=dinner`;
  await app.type("Destination address", sep7);
  await app.press("Prepare Payment");

  expect(app.texts().join("\n")).toContain("Mainnet submission is locked in preview builds");
});

test("10. Activity filter chips and Account Picker Sheet operate cleanly", async () => {
  const app = await open("./App.tsx");
  await app.press("Add watch-only account");
  await app.type("Wallet name", "Sheet Wallet");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("Switch");
  expect(app.texts().join("\n")).toContain("Select Wallet");
  expect(app.texts().join("\n")).toContain("+ Add Account");
  await app.press("Close");

  await app.press("Activity");
  await app.press("Payments");
  await app.press("Claimable");
  await app.press("Offers");
  await app.press("All");
  expect(app.texts().join("\n")).toContain("No matching operations");
});

test("11. Proof-of-Backup word-position challenge verifies and clears pending backup", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "BackupWallet");
  await app.type("Passcode", "backup-123");
  await app.press("Generate 12-word wallet");

  await app.type("Word #3", "wrongword");
  await app.type("Word #9", "wrongword");
  await app.press("Confirm backup");
  expect(app.texts().join("\n")).toContain("Words do not match");

  const app2 = await open("./App.tsx");
  await app2.press("Create new wallet");
  await app2.type("Wallet name", "BackupWallet2");
  await app2.type("Passcode", "backup-123");
  await app2.press("Generate 12-word wallet");

  const phraseLine2 = app2
    .texts()
    .find((line) => /^[a-z]+(\s+[a-z]+){11}$/.test(line.trim()));
  const words2 = phraseLine2!.trim().split(/\s+/);
  await app2.type("Word #3", words2[2]!);
  await app2.type("Word #9", words2[8]!);
  await app2.press("Confirm backup");
  expect(app2.texts().join("\n")).toContain("Backup verified for BackupWallet2");
  expect(app2.texts().join("\n")).not.toContain("Verify Backup (Proof-of-Backup)");
});

test("12. HD sub-account derivation via Account Details Sheet derives index=1 wallet", async () => {
  const app = await open("./App.tsx");
  await app.press("Import recovery phrase");
  await app.type("Wallet name", "RootHD");
  await app.type("Recovery phrase (12 or 24 words)", TEST_MNEMONIC);
  await app.type("Passcode", "hdpass-9");
  await app.press("Import recovery phrase");

  await app.press("Details");
  await app.press("Derive HD Sub-Account");
  await app.type("Derived wallet name", "SubHD1");
  await app.type("Source passcode", "hdpass-9");
  await app.press("Derive HD account");
  expect(app.texts().join("\n")).toContain("Derived SubHD1");
  expect(app.texts().join("\n")).toContain("SubHD1");
});

test("13. App Lock gate blocks UI and unlocks with wallet passcode", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "LockedWallet");
  await app.type("Passcode", "lock-4321");
  await app.press("Generate 12-word wallet");

  await app.press("Settings");
  await app.press("Security");
  await app.press("App Lock");
  await app.press("Lock App now");
  expect(app.texts().join("\n")).toContain("Fresnica Locked");

  await app.type("Unlock passcode", "wrong-pass");
  await app.press("Unlock");
  expect(app.texts().join("\n")).toContain("Incorrect unlock passcode");

  await app.type("Unlock passcode", "lock-4321");
  await app.press("Unlock");
  expect(app.texts().join("\n")).not.toContain("Fresnica Locked");
});

test("14. Developer Mode exposes Accent seeds, Mainnet unlock gate, and redacted Session Logs", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
  await app.press("General");
  await app.press("Ocean");
  await app.press("Back");

  await app.press("Advanced");
  await app.press("Mainnet");
  await app.press("Allow Mainnet Signing");
  await app.press("Developer Mode (Custom Nodes & Logs)");
  await app.press("Open Session Logs");
  expect(app.texts().join("\n")).toContain("Session Logs (Redacted)");
  await app.press("Clear logs");
  expect(app.texts().join("\n")).toContain("No session logs recorded.");
  await app.press("Close");
  await app.press("Back");

  await app.press("About");
  expect(app.texts().join("\n")).toContain("(ocean)");
});

test("15. Biometric / SecureStorage system_auth enrollment and revocation via Account Details Sheet", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "BioWallet");
  await app.type("Passcode", "bio-pass-1");
  await app.press("Generate 12-word wallet");

  await app.press("Details");
  await app.press("Biometric Signing");
  await app.type("Biometric enroll passcode", "bio-pass-1");
  await app.press("Enroll Biometric Signing");
  expect(app.texts().join("\n")).toContain("Biometric signing enrolled");

  await app.press("Disable Biometric Signing");
  expect(app.texts().join("\n")).toContain("Enroll Biometric Signing");
  expect(app.texts().join("\n")).not.toContain("Biometric signing enrolled");
});

test("16. Unified Scan QR Sheet opens from Send with Album fallback and zero Camera Photo QR duplicate", async () => {
  const app = await open("./App.tsx");
  await app.press("Add watch-only account");
  await app.type("Wallet name", "ScanWallet");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("Send");
  expect(app.texts().join("\n")).not.toContain("Camera Photo QR");
  await app.press("Scan QR");
  const sheetText = app.texts().join("\n");
  expect(sheetText).toContain("Scan Payment QR");
  expect(sheetText).toContain("Choose from Album");
  await app.press("Close");
  expect(app.texts().join("\n")).not.toContain("Choose from Album");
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
  await app.press("Add watch-only account");
  await app.type("Wallet name", "FiatWallet");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("Settings");
  await app.press("General");
  await app.press("Refresh quote");
  await app.waitFor("text:1 XLM ≈ $0.2500 USD · CoinGecko", { timeout: 5000 });
  await app.press("CNY");
  expect(app.texts().join("\n")).toContain("1 XLM ≈ ¥1.8000 CNY · CoinGecko");
  await app.press("EUR");
  expect(app.texts().join("\n")).toContain("1 XLM ≈ €0.2200 EUR · CoinGecko");
  await app.press("USD");
  await app.press("Back");

  await app.press("Home");
  await app.press("Send");
  await app.type("Amount", "100");
  expect(app.texts().join("\n")).toContain("≈ $25.00 USD (CoinGecko)");

  await app.press("Back");
  await app.press("Settings");
  await app.press("Privacy");
  await app.press("Discreet Balances");
  await app.press("Back");
  await app.press("Home");
  await app.press("Send");
  expect(app.texts().join("\n")).not.toContain("$25.00");
});

test("18. Reprotect preserves biometric enrollment and Biometric Transaction Signing toggle applies immediately", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "BioPreserve");
  await app.type("Passcode", "oldpass-1");
  await app.press("Generate 12-word wallet");

  await app.press("Details");
  await app.press("Biometric Signing");
  await app.type("Biometric enroll passcode", "oldpass-1");
  await app.press("Enroll Biometric Signing");
  expect(app.texts().join("\n")).toContain("Biometric signing enrolled");
  await app.press("Close");

  await app.press("Change Wallet Passcode");
  await app.type("Current passcode", "oldpass-1");
  await app.type("New passcode", "newpass-2");
  await app.press("Update passcode");
  const afterReprotect = app.texts().join("\n");
  expect(afterReprotect).toContain("Passcode updated in WalletStorage");
  expect(afterReprotect).toContain("Biometric signing enrolled");

  await app.press("Back");
  await app.press("Markets");
  await app.press("SEP-53");
  expect(app.texts().join("\n")).toContain("Sign SEP-53 with Biometrics");

  await app.press("Back");
  await app.press("Settings");
  await app.press("Security");
  await app.press("Biometric Transaction Signing");
  await app.press("Back");
  await app.press("Home");
  await app.press("Markets");
  await app.press("SEP-53");
  expect(app.texts().join("\n")).not.toContain("Sign SEP-53 with Biometrics");
});

test("19. Defer backup shows reminder and masked FieldInput exposes Show/Hide toggle", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "DeferWallet");
  await app.type("Passcode", "defer-123");
  await app.press("Generate 12-word wallet");

  await app.press("Backup later");
  expect(app.texts().join("\n")).toContain("Backup not verified yet");

  await app.press("Open Account Details");
  await app.press("Reveal Recovery Material");
  await app.press("Toggle Reveal passcode visibility");
  expect(app.texts().join("\n")).toContain("Hide");
});

test("20. Background lifecycle shows privacy cover and auto-locks on resume when App Lock is enabled", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new wallet");
  await app.type("Wallet name", "PrivacyWallet");
  await app.type("Passcode", "lock-7777");
  await app.press("Generate 12-word wallet");

  await app.press("Settings");
  await app.press("Security");
  await app.press("App Lock");
  await app.press("Back");
  await app.press("Home");

  await app.setLifecycle("background");
  const bgTexts = app.texts().join("\n");
  expect(bgTexts).toContain("Content hidden while app is inactive");
  expect(bgTexts).not.toContain("PrivacyWallet");

  await app.setLifecycle("active");
  expect(app.texts().join("\n")).toContain("Fresnica Locked");

  await app.type("Unlock passcode", "lock-7777");
  await app.press("Unlock");
  expect(app.texts().join("\n")).not.toContain("Fresnica Locked");
  expect(app.texts().join("\n")).toContain("PrivacyWallet");
});
