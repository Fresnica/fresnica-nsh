import { extractStrictHttpsOrigin } from "./dappBridgeScript";

// Like the upstream browser, scanning opens a document, never a wallet permission.
export function routeGlobalScan(raw: string, handlers: {
  openSite: (url: string) => void;
  invalidSite: () => void;
  pair: (uri: string) => void;
  send: (value: string) => void;
}): void {
  const value = raw.trim();
  if (value.startsWith("wc:")) return handlers.pair(value);
  if (/^https?:\/\//i.test(value)) {
    if (!extractStrictHttpsOrigin(value)) return handlers.invalidSite();
    return handlers.openSite(value);
  }
  handlers.send(value);
}
