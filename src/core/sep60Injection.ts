// Stellar SEP-0060 (Draft v0.1.0) discovery; SEP-43 methods travel through the
// existing Freighter request/response path and its native approval policy.
import { FRESNICA_MARK_URI } from "../ui/brandAssets";

// The published NSH application ID in nsh.json is already a stable reverse-DNS
// identity; its domain is used by the app's FEX host (fex.fresnica.com).
// This is display/discovery metadata only, not proof of ownership or authority.
export const FRESNICA_SEP60_RDNS = "com.fresnica.app";

// Embedded in the existing top-level HTTPS document closure. sendFreighter,
// doc, and nativeBridge are provided by buildNshFreighterInjectionScript.
export function buildSep60AnnouncementScript(): string {
  return `
  (function() {
    var uuid;
    try {
      var crypto = window.crypto;
      if (!crypto) return;
      if (typeof crypto.randomUUID === "function") {
        uuid = crypto.randomUUID();
      } else if (typeof crypto.getRandomValues === "function") {
        var bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 15) | 64;
        bytes[8] = (bytes[8] & 63) | 128;
        var hex = Array.from(bytes, function(byte) { return ("0" + byte.toString(16)).slice(-2); }).join("");
        uuid = hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
      }
      if (!uuid || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid)) return;
    } catch (_error) { return; }
    var origin = window.location.origin;
    var sequence = 0;
    function currentDocument() {
      // Defensive page-scoping only. This is NOT native origin/main-frame
      // proof; the host must still validate the source document and approval.
      return window.document === doc && window.top === window.self &&
        window.location.protocol === "https:" && window.location.origin === origin &&
        (window.__fresnicaTrusted ? window.__fresnicaTrusted === nativeBridge : window.nsh === nativeBridge);
    }
    function fail(code, message) { return { code: code, message: message }; }
    function bridgeError(reply) {
      switch (reply && reply.error) {
        case "user-declined": return fail(-4, "The user declined the request.");
        case "wrong-account": return fail(-3, "The requested account is not active.");
        case "wrong-network": return fail(-3, "The requested Stellar network is not active.");
        case "not-authorized": return fail(-3, "Connect to Fresnica before requesting this operation.");
        case "invalid-transaction":
        case "invalid-message":
        case "invalid-authorization":
        case "unsupported":
        case "unsupported-network":
        case "unsupported-signer": return fail(-3, "Fresnica cannot complete this request.");
        case "request-too-large": return fail(-3, "The wallet request is too large.");
        case "request-timeout": return fail(-1, "Fresnica did not reply. Check the wallet before retrying.");
        default: return fail(-1, "Fresnica could not complete this request. Check the wallet.");
      }
    }
    async function request(type, extra) {
      if (!currentDocument()) throw fail(-1, "The wallet document is no longer active.");
      // Independent string IDs cannot collide with legacy numeric request IDs.
      // The native document request limit remains authoritative.
      if (sequence >= 128) throw fail(-1, "The wallet request limit has been reached. Reopen the page.");
      var id = "fresnica-sep60:" + uuid + ":" + (++sequence);
      var reply;
      try {
        reply = await sendFreighter(type, extra, id, 125000);
      } catch (_error) {
        throw fail(-1, "Fresnica could not complete this request. Check the wallet.");
      }
      if (!currentDocument()) throw fail(-1, "The wallet document is no longer active.");
      if (!reply || reply.error || reply.apiError) throw bridgeError(reply);
      return reply;
    }
    function requireText(value, field) {
      if (typeof value !== "string" || !value.trim()) throw fail(-1, "Fresnica did not return " + field + ".");
      return value;
    }
    function readAddress(value) {
      if (typeof value !== "string" || !/^G[A-Z2-7]{55}$/.test(value)) throw fail(-1, "Fresnica did not return a public account address.");
      return value;
    }
    function signOptions(opts) {
      if (opts === undefined) return {};
      if (!opts || typeof opts !== "object" || Array.isArray(opts)) throw fail(-3, "Invalid signing options.");
      if ((opts.submit !== undefined && opts.submit !== false) || opts.submitUrl !== undefined) {
        throw fail(-3, "Fresnica supports signing only, not automatic transaction submission.");
      }
      var fields = {};
      if (opts.networkPassphrase !== undefined) {
        if (typeof opts.networkPassphrase !== "string" || !opts.networkPassphrase.trim() || opts.networkPassphrase.length > 256) throw fail(-3, "Invalid Stellar network passphrase.");
        fields.networkPassphrase = opts.networkPassphrase;
      }
      if (opts.address !== undefined) {
        if (typeof opts.address !== "string" || !/^G[A-Z2-7]{55}$/.test(opts.address)) throw fail(-3, "Invalid Stellar account address.");
        fields.address = opts.address;
      }
      return fields;
    }
    function xdrText(value) {
      return typeof value === "string" && value.length > 0 &&
        value.length % 4 === 0 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value);
    }
    function signer(reply, expected) {
      var actual = readAddress(reply.signerAddress);
      if (expected !== undefined && actual !== expected) throw fail(-1, "Fresnica signed with a different account than requested.");
      return actual;
    }
    var provider = Object.freeze({
      getAddress: async function() {
        // SEP-43 has no requestAccess method. Selecting this provider calls
        // the existing explicit, origin/account/network-scoped access flow.
        var reply = await request("REQUEST_ACCESS");
        return { address: readAddress(reply.publicKey) };
      },
      getNetwork: async function() {
        // REQUEST_NETWORK_DETAILS includes the passphrase; REQUEST_NETWORK does not.
        var reply = await request("REQUEST_NETWORK_DETAILS");
        var details = reply.networkDetails || {};
        return { network: requireText(details.network, "a network"), networkPassphrase: requireText(details.networkPassphrase, "a network passphrase") };
      },
      signTransaction: async function(xdr, opts) {
        if (!xdrText(xdr) || xdr.length > 200000) throw fail(-3, "Invalid transaction XDR.");
        var fields = signOptions(opts);
        var reply = await request("SUBMIT_TRANSACTION", Object.assign({ transactionXdr: xdr }, fields));
        if (!xdrText(reply.signedTransaction) || reply.signedTransaction === xdr) throw fail(-1, "Fresnica did not return signed transaction XDR.");
        return { signedTxXdr: reply.signedTransaction, signerAddress: signer(reply, fields.address) };
      },
      signMessage: async function(message, opts) {
        if (typeof message !== "string" || !message.trim() || message.length > 4096) throw fail(-3, "Invalid message.");
        var fields = signOptions(opts);
        // The existing bridge selects hex for API version < 4 and its native
        // review validates the exact Unicode string (no coercion or decoding).
        // SEP-43 requires hex; retain the original legacy API's v5/base64 path.
        var reply = await request("SUBMIT_BLOB", Object.assign({ blob: message, apiVersion: "3.0.0" }, fields));
        if (typeof reply.signedBlob !== "string" || !/^[0-9a-f]{128}$/.test(reply.signedBlob)) throw fail(-1, "Fresnica did not return a hex signature.");
        return { signedMessage: reply.signedBlob, signerAddress: signer(reply, fields.address) };
      },
      signAuthEntry: async function() {
        // Do not pretend the legacy protocol-1 shim supplies a verified
        // SEP-43 authorization-entry contract. No bridge request is emitted.
        throw fail(-3, "Fresnica does not support SEP-43 authorization-entry signing on this bridge.");
      }
    });
    var detail = Object.freeze({
      info: Object.freeze({
        uuid: uuid,
        name: "Fresnica",
        icon: ${JSON.stringify(FRESNICA_MARK_URI)},
        rdns: ${JSON.stringify(FRESNICA_SEP60_RDNS)},
        version: "0.20.0"
      }),
      provider: provider
    });
    function announce() {
      if (!currentDocument()) return;
      window.dispatchEvent(new window.CustomEvent("sep0060:announceProvider", { detail: detail }));
    }
    // Install the listener first. Handles both wallet-first and dApp-first
    // initialization and repeats the same frozen detail for this document.
    // Discovery itself sends no request to native, and grants no access.
    window.addEventListener("sep0060:requestProvider", announce);
    announce();
  })();`;
}
