import { expect, open, test } from "nsh/test";

test("WalletConnect signing reviews decoded payment and rejects stale, wrong-wallet, wrong-chain and submit requests", async () => {
  const app = await open("./__fixtures__/WalletConnectSigningFixture.tsx");
  await app.press("Start mock relay");
  await app.waitFor("text:Mock relay ready");
  await app.press("Invalid requests");
  await app.waitFor("text:1:3005, 2:8000, 3:3001, 4:3001");
  expect(app.texts().includes("No request")).toBe(true);

  await app.press("Request payment");
  await app.waitFor("text:Mock Stellar dApp");
  const review = app.texts().join("\n");
  expect(review).toContain("GDFJHLAXAUMHA4OWPOB4P7YO72AQR2HMIUYFOXLXE2DZGM633K7HZDQP");
  expect(review).toContain("GBXHUHG5FGYLPD6RHL2MKWMP572O6KUXCZXDZJXS4T57ZTMAKBN7DWXN");
  expect(review).toContain("2.5 XLM");
  expect(review).toContain("No broadcast");
  expect(review).toContain("walletconnect-fixture.example");
  expect(review).not.toContain("App Passphrase");

  await app.press("Approve & Sign");
  await app.type("App Passphrase", "fixture-pass-2026");
  await app.press("Confirm and sign");
  await app.waitFor("text:1:3005, 2:8000, 3:3001, 4:3001, 5:signed");
  expect(app.texts().includes("No request")).toBe(true);

  await app.press("Request payment");
  expect(app.texts().includes("No request")).toBe(true);
  await app.press("Request another payment");
  await app.waitFor("text:Mock Stellar dApp");
  await app.press("Approve & Sign");
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.waitFor("text:No request");
  await app.press("Switch fixture signer");
  expect(app.texts().join("\n")).not.toContain("6:signed");

  await app.press("Request wrong selected account");
  await app.waitFor("text:1:3005, 2:8000, 3:3001, 4:3001, 5:signed, 7:3001");
  expect(app.texts().includes("No request")).toBe(true);
});
