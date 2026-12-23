export type DappBrowserChrome = Readonly<{
  background: string;
  ink: "#000000" | "#ffffff";
  statusForeground: "dark" | "light";
  border: string;
}>;

// A single synchronous sample on the committed page. Return only RGB paint
// from the canvas or a full-page shell, never page text or bridge commands.
export const DAPP_BROWSER_BACKGROUND_SAMPLE = String.raw`
(function () {
  if (window.top !== window.self || location.protocol !== "https:") return null;
  var shell = document.querySelector("#root, #__next, #app");
  if (shell) {
    var r = shell.getBoundingClientRect();
    if (r.width < innerWidth * .85 || r.height < innerHeight * .85 || r.left > 16 || r.top > 16) shell = null;
  }

  var elements = [shell, document.body, document.documentElement];
  for (var i = 0; i < elements.length; i++) {
    var element = elements[i];
    if (!element) continue;
    var style = getComputedStyle(element);
    var opacity = Number(style.opacity);
    if (style.display === "none" || style.visibility !== "visible" || opacity === 0) continue;
    if (style.backgroundImage !== "none") return null;
    if (style.backgroundColor === "transparent") continue;
    var rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d*\.?\d+))?\s*\)$/i.exec(style.backgroundColor);
    if (!rgb) return null;
    var alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
    if (alpha === 0) continue;
    if (opacity !== 1 || alpha !== 1) return null;
    var channels = rgb.slice(1, 4).map(Number);
    if (channels.some(function (c) { return !Number.isFinite(c) || c < 0 || c > 255; })) return null;
    return "#" + channels.map(function (c) { return ("0" + Math.round(c).toString(16)).slice(-2); }).join("");
  }
  return null;
})()`;

function luminance(rgb: string): number {
  const linear = (offset: number) => {
    const x = Number.parseInt(rgb.slice(offset, offset + 2), 16) / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

export function readDappBrowserChrome(value: unknown): DappBrowserChrome | null {
  if (typeof value !== "string" || value.length !== 7 || !/^#[0-9a-f]{6}$/.test(value)) return null;
  const darkText = luminance(value) >= 0.179;
  return {
    background: value,
    ink: darkText ? "#000000" : "#ffffff",
    statusForeground: darkText ? "dark" : "light",
    border: darkText ? "rgba(0,0,0,0.18)" : "rgba(255,255,255,0.24)",
  };
}

export function dappBrowserNetworkDot(chrome: DappBrowserChrome, testnet: boolean): string {
  const color = chrome.statusForeground === "dark"
    ? (testnet ? "#8a5000" : "#086446")
    : (testnet ? "#ffc05e" : "#6eedb5");
  const foreground = luminance(color);
  const background = luminance(chrome.background);
  return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05) >= 3
    ? color
    : chrome.ink;
}
