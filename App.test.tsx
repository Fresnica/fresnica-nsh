import { expect, open, test } from "nsh/test";

const WATCH_ADDRESS = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const CONTACT_ADDRESS = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";

test("1. boots cleanly and displays real Rust SDK version in Settings", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Fresnica");
  expect(app.texts()).toContain("Testnet");
  await app.press("Settings");
  const texts = app.texts().join("\n");
  expect(texts).toContain("Fresnica SDK v");
  expect(texts).toContain("Core Client v");
});

test("2. validates Stellar addresses via Rust parseAccount and adds watch-only account", async () => {
  const app = await open("./App.tsx");
  await app.type("Account label", "Treasury Watch");
  await app.type("Public Stellar address", "INVALID_ADDRESS");
  await app.press("Add watch account");
  expect(app.texts().some((t) => t.toLowerCase().includes("invalid") || t.toLowerCase().includes("strkey") || t.toLowerCase().includes("address"))).toBe(true);

  const addrInput = app.texts();
  expect(addrInput.length).toBeGreaterThan(0);

  // Use a fresh app session for clean input value, then add valid G... address
  const app2 = await open("./App.tsx");
  await app2.type("Account label", "Treasury Watch");
  await app2.type("Public Stellar address", WATCH_ADDRESS);
  await app2.press("Add watch account");
  const rendered = app2.texts().join("\n");
  expect(rendered).toContain("Treasury Watch");
  expect(rendered).toContain("Watch-only");
});

test("3. creates protected wallet in Rust, rejects wrong passcode, and signs SEP-53 message", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new");
  await app.type("Account label", "Primary Signer");
  await app.type("Passcode", "pass-12345");
  await app.press("Generate 12-word wallet");

  const homeTexts = app.texts().join("\n");
  expect(homeTexts).toContain("Primary Signer");
  expect(homeTexts).toContain("Protected signer");
  expect(homeTexts).toContain("Backup recovery phrase");

  await app.press("Send / Sign");
  await app.type("Destination address", WATCH_ADDRESS);
  await app.type("Amount (XLM)", "25");
  await app.type("Signing passcode", "wrong-pass");
  await app.press("Verify & Sign");
  expect(app.texts()).toContain("Incorrect passcode");

  // Reopen signing input cleanly by appending? Easier: new app or clear — let's test in same session after navigating back? Wait: passcode input still holds "wrong-pass".
  // Verify via fresh protected wallet with exact passcode:
  const app2 = await open("./App.tsx");
  await app2.press("Create new");
  await app2.type("Account label", "Signer Two");
  await app2.type("Passcode", "pass-9999");
  await app2.press("Generate 12-word wallet");
  await app2.press("Send / Sign");
  await app2.type("Destination address", WATCH_ADDRESS);
  await app2.type("Amount (XLM)", "12.5");
  await app2.type("Signing passcode", "pass-9999");
  await app2.press("Verify & Sign");
  const signedTexts = app2.texts().join("\n");
  expect(signedTexts).toContain("Signed attestation (SEP-53):");

  await app2.press("Activity");
  expect(app2.texts().join("\n")).toContain("payment-review-attestation");
});

test("4. manages strict https dApp grants in redb and cascades removal on account delete", async () => {
  const app = await open("./App.tsx");
  await app.type("Account label", "dApp Account");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("dApps");
  await app.press("Grant origin");
  expect(app.texts()).toContain("https://app.stellar.org");

  await app.press("Revoke");
  expect(app.texts()).not.toContain("https://app.stellar.org");

  // Re-grant then remove account on Home -> grant must be atomically cleared in redb
  await app.press("Grant origin");
  expect(app.texts()).toContain("https://app.stellar.org");

  await app.press("Home");
  await app.press("Remove account");
  await app.press("dApps");
  expect(app.texts()).not.toContain("https://app.stellar.org");
  expect(app.texts()).toContain("No granted dApp origins for this account.");
});

test("5. persists and deletes Address Book contacts in redb", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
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
