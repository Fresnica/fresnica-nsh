import { expect, open, test } from "nsh/test";

const a = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const b = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";

test("Send camera ignores ambiguous frames and fills only the unique destination", async () => {
  const app = await open("./__fixtures__/FundedSendFixture.tsx", { clock: {}, height: 2400, width: 390 });
  await app.press("Open funded Send");
  await app.clock!.fastForward(1000);
  await app.type("Amount", "1");
  await app.press("Scan QR");
  await app.waitFor("Scan Payment QR");
  expect(app.accessibility("label:Choose from Album")).not.toBeNull();

  await app.fake("nsh-scanner/camera", "show", [[{ rawValue: a }, { rawValue: b }]]);
  expect(app.accessibility("label:Choose from Album")).not.toBeNull();
  await app.fake("nsh-scanner/camera", "show", [[]]);
  await app.fake("nsh-scanner/camera", "show", [[{ rawValue: b }]]);
  await app.press("Continue");
  await app.waitFor("Destination address");
  expect(app.value("Destination address")).toBe(b);
});

test("Sensitive import scanner allows local photo choice and never auto-imports", async () => {
  const app = await open("../../App.tsx");
  await app.press("Import recovery phrase");
  await app.press("Scan QR");
  await app.waitFor("Dismiss");
  expect(app.accessibility("label:Choose from Album")).not.toBeNull();
  await app.fake("nsh-scanner/camera", "show", [[{ rawValue: "https://example.test/" }]]);
  await app.waitFor("Enter 12, 15, 18, 21 or 24 recovery words, separated by spaces.");
  expect(app.value("Recovery phrase (12 or 24 words)")).toBe("");

  await app.fake("nsh-scanner/camera", "show", [[]]);
  await app.press("Scan QR");
  await app.waitFor("Dismiss");
  const synthetic = Array(12).fill("alpha").join(" ");
  await app.fake("nsh-scanner/camera", "show", [[{ rawValue: synthetic }]]);
  await app.waitFor("Import phrase");
  expect(app.value("Recovery phrase (12 or 24 words)") === synthetic).toBe(true);
  expect(app.texts().join("\n")).not.toContain("Wallet created");
});
