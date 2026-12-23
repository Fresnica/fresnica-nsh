import { expect, test } from "nsh/test";
import { dappBrowserNetworkDot, readDappBrowserChrome } from "./dappBrowserChrome";

test("dApp chrome samples accept only solid RGB and choose readable native foregrounds", () => {
  const light = readDappBrowserChrome("#f5eee0")!;
  const dark = readDappBrowserChrome("#000000")!;
  expect(light.statusForeground).toBe("dark");
  expect(dark.statusForeground).toBe("light");
  expect(light.ink).toBe("#000000");
  expect(dark.ink).toBe("#ffffff");
  expect(dappBrowserNetworkDot(light, false) === dappBrowserNetworkDot(light, true)).toBe(false);
  expect(readDappBrowserChrome({ background: "#000000" })).toBe(null);
  expect(readDappBrowserChrome("rgba(0, 0, 0, 0.4)")).toBe(null);
  expect(readDappBrowserChrome("#fffff0\n")).toBe(null);
});
