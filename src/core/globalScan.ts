import { extractStrictHttpsOrigin } from "./dappBridgeScript";
import { WALLET_CONNECT_ENABLED, isWalletConnectUri } from "./walletConnectPolicy";

// Like the upstream browser, scanning opens a document, never a wallet permission.
export function routeGlobalScan(raw: string, handlers: {
  openSite: (url: string) => void;
  invalidSite: () => void;
  pair: (uri: string) => void;
  unsupported: () => void;
  send: (value: string) => void;
}): void {
  const value = raw.trim();
  if (isWalletConnectUri(value)) {
    return WALLET_CONNECT_ENABLED ? handlers.pair(value) : handlers.unsupported();
  }
  if (/^https?:\/\//i.test(value)) {
    if (!extractStrictHttpsOrigin(value)) return handlers.invalidSite();
    return handlers.openSite(value);
  }
  handlers.send(value);
}
