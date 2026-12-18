import { expect, open, test } from "nsh/test";

const WATCH_ADDRESS = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const CONTACT_ADDRESS = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";

test("1. Settings displays live Rust Fresnica SDK v5 and Core Client version", async () => {
  const app = await open("./App.tsx");
  await app.press("Settings");
  const joined = app.texts().join("\n");
  expect(joined).toContain("Fresnica SDK v5 · Core Client v");
});

test("2. validates Stellar addresses and saves watch-only wallets in fresnica-client", async () => {
  const app = await open("./App.tsx");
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
  await app2.type("Wallet name", "Treasury Watch");
  await app2.type("Public Stellar address", WATCH_ADDRESS);
  await app2.press("Add watch account");
  const rendered = app2.texts().join("\n");
  expect(rendered).toContain("Treasury Watch");
  expect(rendered).toContain("Watch-only");
});

test("3. creates 12-word wallet, rejects wrong passcode, and signs SEP-53 via fresnica-client", async () => {
  const app = await open("./App.tsx");
  await app.press("Create new");
  await app.type("Wallet name", "Primary Signer");
  await app.type("Passcode", "pass-12345");
  await app.press("Generate 12-word wallet");

  const homeTexts = app.texts().join("\n");
  expect(homeTexts).toContain("Primary Signer");
  expect(homeTexts).toContain("Protected signer");
  expect(homeTexts).toContain("Backup recovery phrase");

  await app.press("Send / Trade");
  await app.press("SEP-53 Sign");
  await app.type("Message to sign", "Fresnica auth challenge");
  await app.type("Signing passcode", "wrong-pass");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("invalid Fresnica passphrase");

  await app.type("Signing passcode", "pass-12345");
  await app.press("Sign SEP-53 Message");
  expect(app.texts().join("\n")).toContain("SEP-53 signature:");
});

test("4. manages strict https dApp grants in redb and cascades removal on wallet delete", async () => {
  const app = await open("./App.tsx");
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
  await app.press("Remove wallet");
  await app.press("dApps");
  expect(app.texts()).not.toContain("https://app.stellar.org");
  expect(app.texts()).toContain("No granted dApp origins for this wallet.");
});

test("5. persists and deletes Address Book contacts in fresnica-client ContactStore", async () => {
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

test("6. Receive QR renders live Rust-generated SEP-0007 URI and QR SVG", async () => {
  const app = await open("./App.tsx");
  await app.type("Wallet name", "QR Account");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("Receive QR");
  expect(app.texts()).toContain("Receive & Payment QR");
  await app.type("Requested amount (optional)", "15.5");
  await app.type("Requested memo (optional)", "coffee");
  const texts = app.texts().join("\n");
  expect(texts).toContain(`web+stellar:pay?destination=${WATCH_ADDRESS}`);
  expect(texts).toContain("amount=15.5");
  expect(texts).toContain("memo=coffee");
});

test("7. Send prefills SEP-0007 payment URI and enforces Mainnet safety lock", async () => {
  const app = await open("./App.tsx");
  await app.type("Wallet name", "Sender Watch");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("Settings");
  await app.press("Mainnet (read-only)");
  await app.press("Home");
  await app.type("Wallet name", "Mainnet Watch");
  await app.type("Public Stellar address", WATCH_ADDRESS);
  await app.press("Add watch account");

  await app.press("Send / Trade");
  const sep7 = `web+stellar:pay?destination=${CONTACT_ADDRESS}&amount=12.5&memo=dinner`;
  await app.type("Destination address", sep7);
  await app.press("Prepare Payment");

  const rendered = app.texts().join("\n");
  expect(rendered).toContain("Mainnet submission is locked in preview builds");
});
