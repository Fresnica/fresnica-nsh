// Adapted directly from ref-mobile/src/platform/dapp-browser/freighterInjection.ts
// for NSH WebView's `window.nsh.postMessage` + `injectJavaScript` channel.
import {
  MAX_BRIDGE_MESSAGE_LENGTH,
  type BridgeResponse,
  type DappNotificationResponse,
} from "./ref/freighterSession";
import { buildSep60AnnouncementScript } from "./sep60Injection";

/** Extracts strict `https://host[:port]` origin (no path/query/credentials) required by NSH `<WebView allowOrigin>`. */
export function extractStrictHttpsOrigin(rawUrl: string): string | null {
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Normalizes a user-entered dApp URL to a valid HTTPS URL (adds `https://` if scheme omitted). */
export function normalizeDappLaunchUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Safely serializes a Freighter bridge response for injection back into the WebView page. */
export function buildBridgeReplyJs(
  response: BridgeResponse | DappNotificationResponse,
): string {
  const encoded = JSON.stringify(JSON.stringify(response));
  return `window.__fresnicaDeliverBridgeResponse&&window.__fresnicaDeliverBridgeResponse(${encoded});true;`;
}

/**
 * Injected before page scripts so `@stellar/freighter-api`, Stellar Wallets Kit,
 * Blend, Cross Mesh, Soroswap, and legacy `window.freighterApi` callers all detect
 * Freighter and route through the single verbatim `createFreighterSession` engine.
 */
export function buildNshFreighterInjectionScript(): string {
  return [
    "(function() {",
    '  if (window.top !== window.self || !window.location || window.location.protocol !== "https:") return true;',
    "  if (window.__fresnicaBridgeInstalled === true && (!window.document || window.__fresnicaBridgeDoc === window.document)) return true;",
    '  var trustedBridge = window.__fresnicaTrusted && typeof window.__fresnicaTrusted.postMessage === "function" ? window.__fresnicaTrusted : null;',
    '  var nativeBridge = trustedBridge || (window.nsh && typeof window.nsh.postMessage === "function" ? window.nsh : null);',
    '  if (!nativeBridge) return true;',
    "  window.__fresnicaBridgeInstalled = true;",
    "  window.__fresnicaBridgeDoc = window.document;",
    "  var doc = window.document;",
    "  window.__fresnicaDeliverBridgeResponse = function(data) {",
    "    try {",
    "      if (doc && window.document !== doc) return;",
    "      var reply = typeof data === \"string\" ? JSON.parse(data) : data;",
    '      if (reply && (reply.source === "FREIGHTER_EXTERNAL_MSG_RESPONSE" || reply.source === "FRESNICA_DAPP_MSG_RESPONSE")) {',
    "        window.postMessage(reply, window.location.origin);",
    "      }",
    "    } catch (_error) {}",
    "  };",
    "  if (trustedBridge) {",
    "    var onTrustedReply = function(ev) {",
    "      window.__fresnicaDeliverBridgeResponse(ev && ev.data !== undefined ? ev.data : ev);",
    "    };",
    '    if (typeof trustedBridge.addEventListener === "function") trustedBridge.addEventListener("message", onTrustedReply);',
    "    else trustedBridge.onmessage = onTrustedReply;",
    "  }",
    // Exact Freighter detection markers expected by @stellar/freighter-api & Stellar Wallets Kit
    "  window.freighter = true;",
    '  var stellar = window.stellar && typeof window.stellar === "object" ? window.stellar : {};',
    '  stellar.provider = "freighter";',
    '  stellar.platform = "desktop";',
    '  stellar.wallet = "fresnica";',
    '  stellar.bridgeVersion = "1";',
    "  var clock = window.FresnicaNotificationClock;",
    '  if (clock && typeof clock.now === "function") stellar.notificationNow = function() { return clock.now(); };',
    "  window.stellar = stellar;",
    // Forward Freighter postMessage envelopes to NSH native host
    '  window.addEventListener("message", function(event) {',
    "    try {",
    "      if (event.source !== window || event.origin !== window.location.origin) return;",
    "      var payload = event.data;",
    '      if (!payload || (payload.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST" && payload.source !== "FRESNICA_DAPP_MSG_REQUEST")) return;',
    "      var serialized = JSON.stringify(payload);",
    `      if (!serialized || serialized.length > ${String(MAX_BRIDGE_MESSAGE_LENGTH)}) return;`,
    "      nativeBridge.postMessage(serialized);",
    "    } catch (_error) {}",
    "  });",
    // Compatibility shim on `window.freighterApi` forwarding into the SAME Freighter postMessage pipeline
    "  var seq = 1;",
    "  var pending = new Map();",
    '  window.addEventListener("message", function(event) {',
    "    try {",
    "      if (event.source !== window || event.origin !== window.location.origin) return;",
    "      var data = event.data;",
    '      if (!data || data.source !== "FREIGHTER_EXTERNAL_MSG_RESPONSE") return;',
    "      var key = String(data.messagedId);",
    "      var entry = pending.get(key);",
    "      if (!entry) return;",
    "      pending.delete(key);",
    "      if (entry.timer !== undefined) window.clearTimeout(entry.timer);",
    "      entry.resolve(data);",
    "    } catch (_error) {}",
    "  });",
    "  function sendFreighter(type, extra, scopedId, timeoutMs) {",
    "    var messageId = scopedId === undefined ? seq++ : scopedId;",
    "    return new Promise(function(resolve) {",
    '      var msg = Object.assign({ source: "FREIGHTER_EXTERNAL_MSG_REQUEST", messageId: messageId, type: type }, extra || {});',
    "      var key = String(messageId);",
    "      var entry = { resolve: resolve };",
    "      if (scopedId !== undefined) {",
    `        if (JSON.stringify(msg).length > ${String(MAX_BRIDGE_MESSAGE_LENGTH)}) { resolve({ error: "request-too-large" }); return; }`,
    "        entry.timer = window.setTimeout(function() {",
    "          if (pending.get(key) !== entry) return;",
    "          pending.delete(key);",
    '          resolve({ error: "request-timeout" });',
    "        }, timeoutMs);",
    "      }",
    "      pending.set(key, entry);",
    "      try { window.postMessage(msg, window.location.origin); } catch (error) {",
    "        pending.delete(key);",
    "        if (entry.timer !== undefined) window.clearTimeout(entry.timer);",
    "        throw error;",
    "      }",
    "    });",
    "  }",
    "  window.freighterApi = {",
    '    isConnected: function() { return sendFreighter("REQUEST_CONNECTION_STATUS").then(function(r) { return { isConnected: Boolean(r.isConnected), error: r.apiError || r.error }; }); },',
    '    isAllowed: function() { return sendFreighter("REQUEST_ALLOWED_STATUS").then(function(r) { return { isAllowed: Boolean(r.isAllowed), error: r.apiError || r.error }; }); },',
    '    setAllowed: function() { return sendFreighter("SET_ALLOWED_STATUS").then(function(r) { return { isAllowed: Boolean(r.isAllowed), error: r.apiError || r.error }; }); },',
    '    requestAccess: function() { return sendFreighter("REQUEST_ACCESS").then(function(r) { return { address: r.publicKey || "", error: r.apiError || r.error }; }); },',
    '    getAddress: function() { return sendFreighter("REQUEST_PUBLIC_KEY").then(function(r) { return { address: r.publicKey || "", error: r.apiError || r.error }; }); },',
    '    getPublicKey: function() { return sendFreighter("REQUEST_PUBLIC_KEY").then(function(r) { return r.publicKey || ""; }); },',
    '    getNetwork: function() { return sendFreighter("REQUEST_NETWORK").then(function(r) { return { network: r.network || "", networkPassphrase: r.networkDetails ? r.networkDetails.networkPassphrase : "", error: r.apiError || r.error }; }); },',
    '    getNetworkDetails: function() { return sendFreighter("REQUEST_NETWORK_DETAILS").then(function(r) { return Object.assign({}, r.networkDetails || {}, r.apiError || r.error ? { error: r.apiError || r.error } : {}); }); },',
    '    signTransaction: function(xdr, opts) {',
    "      var extra = { transactionXdr: String(xdr || \"\") };",
    "      if (opts && opts.networkPassphrase) extra.networkPassphrase = String(opts.networkPassphrase);",
    "      if (opts && opts.address) extra.address = String(opts.address);",
    '      return sendFreighter("SUBMIT_TRANSACTION", extra).then(function(r) { return { signedTxXdr: r.signedTransaction || "", signerAddress: r.signerAddress || "", error: r.apiError || r.error }; });',
    "    },",
    '    signAuthEntry: function(entryXdr, opts) {',
    "      var extra = { entryXdr: String(entryXdr || \"\") };",
    "      if (opts && opts.address) extra.address = String(opts.address);",
    '      return sendFreighter("SUBMIT_AUTH_ENTRY", extra).then(function(r) { return { signedAuthEntry: r.signedAuthEntry || "", signerAddress: r.signerAddress || "", error: r.apiError || r.error }; });',
    "    },",
    '    signMessage: function(message, opts) {',
    "      var extra = { blob: String(message || \"\"), apiVersion: \"5.0.0\" };",
    "      if (opts && opts.networkPassphrase) extra.networkPassphrase = String(opts.networkPassphrase);",
    "      if (opts && opts.address) extra.address = String(opts.address);",
    '      return sendFreighter("SUBMIT_BLOB", extra).then(function(r) { return { signedMessage: r.signedBlob || "", signerAddress: r.signerAddress || "", error: r.apiError || r.error }; });',
    "    }",
    "  };",
    // Dedicated Fresnica identity namespace for @creit.tech/stellar-wallets-kit FresnicaModule
    "  window.fresnica = {",
    '    isFresnica: true,',
    '    name: "Fresnica",',
    '    version: "0.20.0",',
    '    protocolVersion: "1",',
    "    isConnected: window.freighterApi.isConnected,",
    "    isAllowed: window.freighterApi.isAllowed,",
    "    requestAccess: window.freighterApi.requestAccess,",
    "    getAddress: window.freighterApi.getAddress,",
    "    getNetwork: window.freighterApi.getNetwork,",
    "    getNetworkDetails: window.freighterApi.getNetworkDetails,",
    "    signTransaction: window.freighterApi.signTransaction,",
    "    signAuthEntry: window.freighterApi.signAuthEntry,",
    "    signMessage: window.freighterApi.signMessage,",
    "  };",
    buildSep60AnnouncementScript(),
    "  return true;",
    "})();",
    "true;",
  ].join("\n");
}
