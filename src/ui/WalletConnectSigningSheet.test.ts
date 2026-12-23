import { expect, open, test } from "nsh/test";

test("WalletConnect signing reviews decoded payment and rejects stale, wrong-wallet, wrong-chain and submit requests", async () => {
  const app = await open("./__fixtures__/WalletConnectSigningFixture.tsx");
  await app.press("Start mock relay");
  await app.waitFor("text:Mock relay ready");
  await app.press("Invalid requests");
  await app.waitFor("text:1:3005, 2:8000, 3:3001, 4:3001");
  expect(app.texts().includes("No request")).toBe(true);

  await app.press("Request payment");
  await app.waitFor("WalletConnect signing request");
  expect(app.texts().includes("Page: home")).toBe(true);
  const banner = app.texts().join("\n");
  expect(banner).not.toContain("Mock Stellar dApp");
  expect(banner).not.toContain("walletconnect-fixture.example");
  expect(banner).not.toContain("No broadcast");
  expect(banner).not.toContain("Sign Transaction");
  await app.press("Next wallet page");
  expect(app.texts().includes("Page: settings")).toBe(true);
  await app.press("WalletConnect signing request");
  await app.waitFor("text:Mock Stellar dApp");
  const review = app.texts().join("\n");
  expect(review).toContain("GDFJHLAXAUMHA4OWPOB4P7YO72AQR2HMIUYFOXLXE2DZGM633K7HZDQP");
  expect(review).toContain("GBXHUHG5FGYLPD6RHL2MKWMP572O6KUXCZXDZJXS4T57ZTMAKBN7DWXN");
  expect(review).toContain("2.5 XLM");
  expect(review).toContain("No broadcast");
  expect(review).toContain("walletconnect-fixture.example");
  expect(review).not.toContain("App Passphrase");

  await app.press("Dismiss");
  expect(app.texts().includes("Page: settings")).toBe(true);
  expect(app.texts().includes("Pending 5")).toBe(true);
  expect(app.texts().includes("Sign Transaction")).toBe(false);
  await app.press("Next wallet page");
  expect(app.texts().includes("Page: activity")).toBe(true);
  await app.press("WalletConnect signing request");
  await app.waitFor("text:Mock Stellar dApp");
  await app.press("Approve & Sign");
  await app.type("App Passphrase", "fixture-pass-2026");
  await app.press("Confirm and sign");
  await app.waitFor("text:1:3005, 2:8000, 3:3001, 4:3001, 5:signed");
  expect(app.texts().includes("No request")).toBe(true);

  await app.press("Request payment");
  expect(app.texts().includes("No request")).toBe(true);
  await app.press("Request another payment");
  await app.press("WalletConnect signing request");
  await app.waitFor("text:Mock Stellar dApp");
  await app.press("Approve & Sign");
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.waitFor("text:No request");
  expect(app.texts().join("\n")).not.toContain("6:signed");
  await app.waitFor("text:Mock relay ready");
  await app.press("Request after reconnect");
  await app.waitFor("WalletConnect signing request");
  await app.press("WalletConnect signing request");
  await app.waitFor("text:Mock Stellar dApp");
  await app.press("Reject");
  await app.waitFor("text:1:3005, 2:8000, 3:3001, 4:3001, 5:signed, 8:5000");

  await app.press("Switch fixture signer");
  await app.waitFor("text:Mock relay idle");
  await app.press("Late message on retired relay");
  await app.waitFor("text:Retired relay ignored");
  const afterSwitch = app.texts().join("\n");
  expect(afterSwitch).toContain("No request");
  expect(afterSwitch).not.toContain("WalletConnect signing request");
  expect(afterSwitch).not.toContain("7:");

});


test("WalletConnect global review banner expires unused requests and retires on lock or revoke", async () => {
  const app = await open("./__fixtures__/WalletConnectSigningFixture.tsx", { clock: {} });
  await app.press("Start mock relay");
  await app.waitFor("text:Mock relay ready");
  await app.press("Request payment");
  await app.waitFor("WalletConnect signing request");
  await app.clock!.fastForward(125_000);
  await app.waitFor("text:No request");
  expect(app.texts().includes("WalletConnect signing request")).toBe(false);
  expect(app.texts().includes("Sign Transaction")).toBe(false);

  await app.press("Request another payment");
  await app.waitFor("WalletConnect signing request");
  await app.press("Toggle fixture lock");
  await app.waitFor("text:No request");
  await app.press("Toggle fixture lock");
  expect(app.texts().includes("WalletConnect signing request")).toBe(false);
  await app.waitFor("text:Mock relay ready");
  await app.press("Request after reconnect");
  await app.waitFor("WalletConnect signing request");
  await app.press("Revoke fixture session");
  await app.waitFor("text:No request");
  expect(app.texts().includes("WalletConnect signing request")).toBe(false);
});
