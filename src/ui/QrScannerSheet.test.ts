import { expect, open, test } from "nsh/test";

const a = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const b = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";

test("Send camera ignores ambiguous frames and fills only the unique destination", async () => {
  const app = await open("../../App.tsx");
  await app.press("Watch an address");
  await app.type("Account label", "Scanner check");
  await app.type("Public address (G...)", a);
  await app.press("Add watch-only account");
  await app.press("Send");
  await app.press("Scan QR");
  await app.waitFor("Choose from Album");

  await app.fake("nsh-scanner/camera", "show", [[{ rawValue: a }, { rawValue: b }]]);
  expect(app.texts().join("\n")).toContain("Choose from Album");
  await app.fake("nsh-scanner/camera", "show", [[]]);
  await app.fake("nsh-scanner/camera", "show", [[{ rawValue: b }]]);
  await app.press("Continue");
  await app.waitFor("Destination address");
  expect(app.value("Destination address")).toBe(b);
});
