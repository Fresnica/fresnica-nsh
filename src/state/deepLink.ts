// Phase 2 P2-8: OS-level deep link router for `web+stellar:`, `fresnica:`, and `wc:` URIs.
import { signal, UrlScheme } from "nsh";
import { WALLET_CONNECT_ENABLED, isWalletConnectUri } from "../core/walletConnectPolicy";
import { t } from "../i18n";
import {
  activeTab,
  dappsStack,
  homeStack,
  sendPrefillUri,
  settingsStack,
} from "./navigation";
import {
  errorBanner,
  getBridge,
  network,
  parseSep7Uri,
  selectedWallet,
  sessionLocked,
  statusBanner,
} from "./wallet";

export type IncomingTxRequest = {
  xdr: string;
  network?: "mainnet" | "testnet";
  originDomain?: string;
  message?: string;
};

export const pendingDeepLinkTx = signal<IncomingTxRequest | null>(null);
export const pendingWcPairUri = signal<string | null>(null);

const ALLOWED_FRESNICA_ROUTES = new Set(["send", "receive", "swap", "dapps", "settings", "home", "activity"]);
let queuedUrls: string[] = [];
let listenerStop: (() => void) | null = null;

/** Bring the proposal review into view without granting access. */
export function showWalletConnectApprovalRoute(): void {
  dappsStack.popToRoot();
  activeTab.set("dapps");
}

/** Processes a single untrusted OS link (`web+stellar:`, `wc:`, `fresnica://`). */
export function handleIncomingDeepLink(rawUrl: string): boolean {
  const url = (rawUrl || "").trim();
  if (!url) return false;
  if (isWalletConnectUri(url) && !WALLET_CONNECT_ENABLED) {
    // Never store a disabled pairing URI, including while the wallet is locked.
    if (!sessionLocked()) errorBanner.set(t("deeplink.unsupported"));
    return false;
  }

  // Defer sensitive routing while locked so cold-start/background links never leak before unlock
  if (sessionLocked()) {
    if (queuedUrls.length < 16) queuedUrls.push(url);
    statusBanner.set(t("deeplink.queuedLocked"));
    return true;
  }

  const lower = url.toLowerCase();
  if (isWalletConnectUri(url)) {
    pendingWcPairUri.set(url);
    showWalletConnectApprovalRoute();
    return true;
  }

  if (lower.startsWith("web+stellar:pay?") || lower.startsWith("web+stellar:tx?")) {
    try {
      const parsed = (lower.startsWith("web+stellar:pay?") ? parseSep7Uri(url) : JSON.parse(getBridge().parseSep7Uri(url))) as {
        kind: "pay" | "tx" | "address";
        xdr?: string;
        network?: "mainnet" | "testnet";
        originDomain?: string;
        message?: string;
      };
      if (parsed.kind === "pay") {
        // A valid payment must never route an ineligible payer to a payment draft.
        if (!selectedWallet()?.protected || selectedWallet()?.hidden) {
          errorBanner.set(t("request.deepLink.blocked.account-ineligible"));
          return true;
        }
        sendPrefillUri.set(url);
        activeTab.set("home");
        homeStack.setRoutes(["home", "send-form"]);
        return true;
      }
      if (parsed.kind === "tx" && parsed.xdr) {
        if (!selectedWallet()) {
          errorBanner.set(t("wallet.errNoWallet"));
          return true;
        }
        pendingDeepLinkTx.set({
          xdr: parsed.xdr,
          network: parsed.network ?? network(),
          originDomain: parsed.originDomain,
          message: parsed.message,
        });
        activeTab.set("dapps");
        return true;
      }
    } catch (err) {
      errorBanner.set(err instanceof Error ? err.message : String(err));
      return true;
    }
  }

  if (lower.startsWith("fresnica://")) {
    const path = url.slice("fresnica://".length).split(/[/?#]/)[0]?.toLowerCase() ?? "";
    if (!ALLOWED_FRESNICA_ROUTES.has(path)) {
      errorBanner.set(t("deeplink.unsupported"));
      return false;
    }
    if (path === "send" || path === "receive" || path === "swap") {
      if (selectedWallet()) {
        activeTab.set("home");
        homeStack.setRoutes(["home", path === "send" ? "send-form" : path === "receive" ? "request" : "swap"]);
      }
      return true;
    }
    if (path === "settings") {
      activeTab.set("settings");
      settingsStack.popToRoot();
      return true;
    }
    activeTab.set(path === "home" ? "home" : path === "activity" ? "activity" : "dapps");
    return true;
  }

  errorBanner.set(t("deeplink.unsupported"));
  return false;
}

/** Drains any deeplinks that arrived while the wallet was locked. */
export function flushQueuedDeepLinks(): void {
  if (sessionLocked() || queuedUrls.length === 0) return;
  const batch = queuedUrls;
  queuedUrls = [];
  for (const u of batch) {
    handleIncomingDeepLink(u);
  }
}

/** Starts listening for OS `UrlScheme` events (idempotent). */
export function initDeepLinkListener(): () => void {
  if (listenerStop) return listenerStop;
  const initial = UrlScheme.url();
  if (initial) {
    handleIncomingDeepLink(initial);
  }
  const stop = UrlScheme.on("open", (ev) => {
    handleIncomingDeepLink(ev.url);
  });
  listenerStop = () => {
    stop();
    listenerStop = null;
  };
  return listenerStop;
}
