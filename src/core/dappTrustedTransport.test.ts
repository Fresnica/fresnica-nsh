import { expect, open, test } from "nsh/test";
import { getNativeTrustedDappTransport, readTrustedDappMessage, replyTrustedDappMessage } from "./dappTrustedTransport";
import { TrustedWebViewNative } from "nsh-trusted-webview";

test("NSH 0.10.1 raw postMessage cannot advertise native caller proof even with spoofed fields", () => {
  const origin = "https://example.org";
  for (const fields of [
    { type: "REQUEST_ACCESS" },
    { type: "REQUEST_PUBLIC_KEY" },
    { type: "SUBMIT_BLOB", blob: "unsafe" },
    { type: "SUBMIT_TRANSACTION", transactionXdr: "unsafe" },
    { type: "SUBMIT_TOKEN", assetType: "classic", assetCode: "USD", issuer: "fixture" },
    { type: "SUBMIT_TOKEN", assetType: "soroban", contractId: "fixture" },
    { type: "SHOW_SYSTEM_NOTIFICATION", clock: "android-elapsed-realtime", expiresAt: 500 },
  ]) {
    const fake = {
      data: JSON.stringify({ source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId: 1, ...fields }),
      sourceOrigin: origin,
      isMainFrame: true,
      documentId: "trusted",
      deadlineMonotonicMs: 1000,
    };
    expect(readTrustedDappMessage(getNativeTrustedDappTransport(), fake, origin, 1)).toBe(undefined);
  }
});

test("native reply handle is usable only for verified current origin and deadline", () => {
  let live = true;
  let replies = 0;
  const origin = "https://example.org";
  const event = {};
  const message = {
    origin,
    raw: "{}",
    deadlineMonotonicMs: 100,
    isCurrent: () => live,
    reply: () => {
      if (replies) throw new Error("native handle consumed");
      replies++;
    },
  };
  const port = { verifyNativeEvent: (value: unknown) => (value === event ? message : undefined) };
  expect(readTrustedDappMessage(port, {}, origin, 1)).toBe(undefined);
  expect(readTrustedDappMessage(port, event, "https://other.example.org", 1)).toBe(undefined);
  const accepted = readTrustedDappMessage(port, event, origin, 1);
  const reply = { source: "FREIGHTER_EXTERNAL_MSG_RESPONSE" as const, messagedId: 1 };
  expect(replyTrustedDappMessage(accepted, reply, 99)).toBe(true);
  expect(replyTrustedDappMessage(accepted, reply, 99)).toBe(false);
  expect(replyTrustedDappMessage(accepted, reply, 100)).toBe(false);
  live = false;
  expect(replyTrustedDappMessage(accepted, reply, 5)).toBe(false);
  expect(replies).toBe(1);
});

test("TrustedWebViewNative fake enforces main-frame, canonical HTTPS, one-shot reply, retirement, and monotonic expiry", async () => {
  const app = await open("../../App.tsx");
  try {
    // 1. Unsupported provider fails closed
    expect(await app.fake("nsh-trusted-webview/transport", "setAvailable", [false])).toBe(false);
    expect(TrustedWebViewNative.available()).toBe(false);
    expect(getNativeTrustedDappTransport()).toBe(undefined);

    // 2. Enable native trusted provider
    expect(await app.fake("nsh-trusted-webview/transport", "setAvailable", [true])).toBe(true);
    expect(await app.fake("nsh-trusted-webview/transport", "setMonotonicMs", [10_000])).toBe(10_000);
    const port = getNativeTrustedDappTransport();
    expect(port).not.toBe(undefined);

    const origin = "https://app.blend.capital";
    const reqJson = JSON.stringify({ source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId: 42, type: "REQUEST_ACCESS" });

    // 3. Subframe and non-HTTPS are rejected natively
    expect(await app.fake("nsh-trusted-webview/transport", "issueLease", [1, origin, false, reqJson])).toBe(null);
    expect(await app.fake("nsh-trusted-webview/transport", "issueLease", [1, "http://app.blend.capital", true, reqJson])).toBe(null);
    expect(await app.fake("nsh-trusted-webview/transport", "issueLease", [1, "file:///index.html", true, reqJson])).toBe(null);

    // 4. Spoofed event with fabricated leaseId is rejected even when provider is available
    const spoofed = {
      viewId: 1,
      leaseId: "v1:g1:n9999",
      documentGeneration: 1,
      origin,
      isMainFrame: true,
      data: reqJson,
      monotonicMs: 10_000,
    };
    expect(readTrustedDappMessage(port, spoofed, origin)).toBe(undefined);

    // 5. Valid main-frame HTTPS message succeeds once and rejects replay & wrong origin
    const validEvent = await app.fake("nsh-trusted-webview/transport", "issueLease", [1, "https://App.Blend.Capital:443", true, reqJson]);
    expect(validEvent).not.toBe(null);
    expect(readTrustedDappMessage(port, validEvent, "https://evil.example")).toBe(undefined);
    const accepted = readTrustedDappMessage(port, validEvent, origin);
    expect(accepted).not.toBe(undefined);
    expect(accepted!.origin).toBe(origin);
    expect(accepted!.isCurrent()).toBe(true);

    const reply = { source: "FREIGHTER_EXTERNAL_MSG_RESPONSE" as const, messagedId: 42, isAllowed: true };
    expect(replyTrustedDappMessage(accepted, reply)).toBe(true);
    // Second reply on same lease must fail (strictly one-shot)
    expect(replyTrustedDappMessage(accepted, reply)).toBe(false);
    expect(accepted!.isCurrent()).toBe(false);

    // 6. Reload / navigation retires outstanding lease; late reply fails and never delivers
    const evBeforeReload = await app.fake("nsh-trusted-webview/transport", "issueLease", [1, origin, true, reqJson]);
    const msgBeforeReload = readTrustedDappMessage(port, evBeforeReload, origin);
    expect(msgBeforeReload).not.toBe(undefined);
    await app.fake("nsh-trusted-webview/transport", "retire", [1]);
    expect(msgBeforeReload!.isCurrent()).toBe(false);
    expect(replyTrustedDappMessage(msgBeforeReload, reply)).toBe(false);

    // 7. Native monotonic clock advancing past 125s expires lease even without reload
    const evExpiring = await app.fake("nsh-trusted-webview/transport", "issueLease", [1, origin, true, reqJson]);
    const msgExpiring = readTrustedDappMessage(port, evExpiring, origin);
    expect(msgExpiring).not.toBe(undefined);
    await app.fake("nsh-trusted-webview/transport", "setMonotonicMs", [10_000 + 130_000]);
    expect(msgExpiring!.isCurrent()).toBe(false);
    expect(replyTrustedDappMessage(msgExpiring, reply)).toBe(false);

    // Only the single valid reply was delivered
    const delivered = (await app.fake("nsh-trusted-webview/transport", "delivered", [1])) as Array<{ leaseId: string; payload: string }>;
    expect(delivered.length).toBe(1);
    expect(delivered[0].payload).toContain('"isAllowed":true');
  } finally {
    await app.fake("nsh-trusted-webview/transport", "setAvailable", [false]);
  }
});

test("TrustedWebViewNative notification port enforces 5s monotonic window, 10s cooldown, strict HTTPS, and enabled gate", async () => {
  const app = await open("../../App.tsx");
  try {
    await app.fake("nsh-trusted-webview/transport", "setAvailable", [true]);
    await app.fake("nsh-trusted-webview/transport", "setMonotonicMs", [20_000]);
    await app.fake("nsh-trusted-webview/transport", "setNotificationsEnabled", [true]);

    const transport = getNativeTrustedDappTransport();
    expect(transport?.notification).toBeDefined();
    const notif = transport!.notification!;
    expect(notif.now()).toBe(20_000);

    // Reject expired, >5s window, non-HTTPS, blank/overlong text
    expect(notif.show("https://mainnet.blend.capital", "Title", "Body", 20_000)).toBe(false);
    expect(notif.show("https://mainnet.blend.capital", "Title", "Body", 25_001)).toBe(false);
    expect(notif.show("http://mainnet.blend.capital", "Title", "Body", 24_000)).toBe(false);
    expect(notif.show("https://mainnet.blend.capital", "   ", "Body", 24_000)).toBe(false);
    expect(notif.show("https://mainnet.blend.capital", "A".repeat(65), "Body", 24_000)).toBe(false);

    // Valid delivery inside 5s monotonic window succeeds
    expect(notif.show("https://Mainnet.Blend.Capital:443", "Order filled", "10 USDC swapped", 24_500)).toBe(true);

    // 10s cooldown rejects immediate second notification
    await app.fake("nsh-trusted-webview/transport", "setMonotonicMs", [25_000]);
    expect(notif.show("https://mainnet.blend.capital", "Second", "Too soon", 29_000)).toBe(false);

    // After 10s cooldown, disabled OS notifications fail closed
    await app.fake("nsh-trusted-webview/transport", "setMonotonicMs", [31_000]);
    await app.fake("nsh-trusted-webview/transport", "setNotificationsEnabled", [false]);
    expect(notif.show("https://mainnet.blend.capital", "Blocked", "OS disabled", 35_000)).toBe(false);

    // Re-enabled after cooldown delivers second notification
    await app.fake("nsh-trusted-webview/transport", "setNotificationsEnabled", [true]);
    expect(notif.show("https://mainnet.blend.capital", "Ready", "Position updated", 35_000)).toBe(true);

    const delivered = (await app.fake("nsh-trusted-webview/transport", "deliveredNotifications", [])) as Array<{
      origin: string;
      title: string;
      body: string;
    }>;
    expect(delivered.length).toBe(2);
    expect(delivered[0].origin).toBe("https://mainnet.blend.capital");
    expect(delivered[0].title).toBe("Order filled");
    expect(delivered[1].title).toBe("Ready");
  } finally {
    await app.fake("nsh-trusted-webview/transport", "setAvailable", [false]);
  }
});
