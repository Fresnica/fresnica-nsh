// Phase 2 P2-7: WalletConnect v2 Sign client over NSH native WebSocket + Rust crypto core.
import { signal } from "nsh";
import { WALLET_CONNECT_ENABLED, requireWalletConnectEnabled } from "../core/walletConnectPolicy";
import { t } from "../i18n";
import { getBridge, network, selectedWallet, statusBanner } from "./wallet";

export interface WcSession {
  topic: string;
  peerName: string;
  peerUrl: string;
  walletName: string;
  walletAddress: string;
  network: "mainnet" | "testnet";
  symKeyHex: string;
  createdAtMs: number;
  expiresAtSecs: number;
}

export interface WcPendingProposal {
  id: number;
  topic: string;
  symKeyHex: string;
  peerName: string;
  peerUrl: string;
  peerPublicKey: string;
  requiredChains: string[];
}

export interface WcPendingSignRequest {
  id: number;
  topic: string;
  method: "stellar_signXDR" | "stellar_signAndSubmitXDR";
  xdr: string;
  peerName: string;
  peerUrl: string;
}

export interface WcRelayTransport {
  send(payloadJson: string): void;
  close(): void;
}

export const wcSessions = signal<WcSession[]>([]);
export const wcPendingProposal = signal<WcPendingProposal | null>(null);
export const wcPendingSign = signal<WcPendingSignRequest | null>(null);
export const wcConnecting = signal(false);
export const wcRelayConnected = signal(false);

const DEFAULT_RELAY_URL = "wss://relay.walletconnect.org";
let activeTransport: WcRelayTransport | null = null;
let rpcSeq = 1;
const pairingKeys = new Map<string, { symKeyHex: string; secretHex: string; publicHex: string }>();
let transportFactory: ((url: string, onMessage: (data: string) => void, onClose: () => void) => WcRelayTransport) | null = null;

/** Injectable relay transport hook used in headless unit tests. */
export function setWcTransportFactory(
  factory: ((url: string, onMessage: (data: string) => void, onClose: () => void) => WcRelayTransport) | null,
): void {
  transportFactory = factory;
}

export function loadWcSessions(): void {
  if (!WALLET_CONNECT_ENABLED) return;
  try {
    const raw = getBridge().wcListSessions();
    wcSessions.set(JSON.parse(raw) as WcSession[]);
  } catch {
    wcSessions.set([]);
  }
}

function defaultConnect(url: string, onMessage: (data: string) => void, onClose: () => void): WcRelayTransport {
  const ws = new WebSocket(url);
  ws.onmessage = (ev) => {
    if (typeof ev.data === "string") onMessage(ev.data);
  };
  ws.onclose = () => onClose();
  ws.onerror = () => onClose();
  return {
    send(payloadJson: string) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payloadJson);
      }
    },
    close() {
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
    },
  };
}

function ensureRelayConnected(relayUrl = DEFAULT_RELAY_URL): WcRelayTransport {
  requireWalletConnectEnabled();
  if (activeTransport) return activeTransport;
  const jwt = getBridge().wcBuildRelayAuthJwt(relayUrl);
  const fullUrl = `${relayUrl.replace(/\/$/, "")}/?auth=${encodeURIComponent(jwt)}`;
  const connect = transportFactory ?? defaultConnect;
  activeTransport = connect(
    fullUrl,
    (msg) => handleRelayFrame(msg),
    () => {
      activeTransport = null;
      wcRelayConnected.set(false);
    },
  );
  wcRelayConnected.set(true);
  return activeTransport;
}

function sendIrn(method: string, params: Record<string, unknown>): void {
  const tr = ensureRelayConnected();
  tr.send(JSON.stringify({ id: rpcSeq++, jsonrpc: "2.0", method, params }));
}

export function handleRelayFrame(raw: string): void {
  if (!WALLET_CONNECT_ENABLED) return;
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return;
  }
  if (msg.method !== "irn_subscription") return;
  const params = msg.params as { data?: { topic?: string; message?: string } } | undefined;
  const topic = params?.data?.topic;
  const envelope = params?.data?.message;
  if (!topic || !envelope) return;

  const pairing = pairingKeys.get(topic);
  const session = wcSessions().find((s) => s.topic === topic);
  const symKey = pairing?.symKeyHex ?? session?.symKeyHex;
  if (!symKey) return;

  let decoded: { plaintext: string; senderPublicKey?: string };
  try {
    decoded = JSON.parse(getBridge().wcDecryptEnvelope(symKey, envelope)) as {
      plaintext: string;
      senderPublicKey?: string;
    };
  } catch {
    return;
  }

  let inner: { id?: number; method?: string; params?: Record<string, unknown> };
  try {
    inner = JSON.parse(decoded.plaintext) as typeof inner;
  } catch {
    return;
  }

  if (inner.method === "wc_sessionPropose" && typeof inner.id === "number") {
    const proposer = (inner.params?.proposer as { publicKey?: string; metadata?: { name?: string; url?: string } }) ?? {};
    const reqNs = (inner.params?.requiredNamespaces as { stellar?: { chains?: string[] } }) ?? {};
    wcPendingProposal.set({
      id: inner.id,
      topic,
      symKeyHex: symKey,
      peerName: proposer.metadata?.name ?? "Stellar dApp",
      peerUrl: proposer.metadata?.url ?? "",
      peerPublicKey: proposer.publicKey ?? decoded.senderPublicKey ?? "",
      requiredChains: reqNs.stellar?.chains ?? ["stellar:testnet"],
    });
    return;
  }

  if (inner.method === "wc_sessionRequest" && typeof inner.id === "number" && session) {
    const req = (inner.params?.request as { method?: string; params?: { xdr?: string } }) ?? {};
    if ((req.method === "stellar_signXDR" || req.method === "stellar_signAndSubmitXDR") && typeof req.params?.xdr === "string") {
      wcPendingSign.set({
        id: inner.id,
        topic,
        method: req.method,
        xdr: req.params.xdr,
        peerName: session.peerName,
        peerUrl: session.peerUrl,
      });
    }
    return;
  }

  if (inner.method === "wc_sessionDelete" && session) {
    void disconnectWcSession(topic);
  }
}

/** Parses a `wc:<topic>@2?...` URI, subscribes on the relay, and awaits `wc_sessionPropose`. */
export async function pairWalletConnectUri(rawUri: string): Promise<void> {
  requireWalletConnectEnabled();
  const b = getBridge();
  const parsed = JSON.parse(b.wcParseUri(rawUri.trim())) as {
    topic: string;
    symKeyHex: string;
  };
  wcConnecting.set(true);
  try {
    const kp = JSON.parse(b.wcGenerateKeypair()) as { secretHex: string; publicHex: string };
    pairingKeys.set(parsed.topic, {
      symKeyHex: parsed.symKeyHex,
      secretHex: kp.secretHex,
      publicHex: kp.publicHex,
    });
    sendIrn("irn_subscribe", { topic: parsed.topic });
    statusBanner.set(t("wc.paired"));
  } finally {
    wcConnecting.set(false);
  }
}

/** Approves a pending WalletConnect v2 proposal, deriving session symKey and persisting to `redb`. */
export function approveWcProposal(proposal: WcPendingProposal): WcSession {
  requireWalletConnectEnabled();
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const b = getBridge();
  const pairing = pairingKeys.get(proposal.topic);
  const net = network();
  const namespaces = JSON.parse(b.wcBuildNamespaces(net, w.address)) as Record<string, unknown>;

  let sessionTopic = proposal.topic;
  let sessionSym = proposal.symKeyHex;
  if (pairing && proposal.peerPublicKey) {
    sessionSym = b.wcDeriveSharedKey(pairing.secretHex, proposal.peerPublicKey);
    const respPayload = JSON.stringify({
      id: proposal.id,
      jsonrpc: "2.0",
      result: {
        relay: { protocol: "irn" },
        responderPublicKey: pairing.publicHex,
      },
    });
    const env = b.wcEncryptEnvelope(proposal.symKeyHex, respPayload, pairing.publicHex);
    sendIrn("irn_publish", { topic: proposal.topic, message: env, ttl: 300, tag: 1101 });
    sessionTopic = proposal.topic;
  }

  const record: WcSession = {
    topic: sessionTopic,
    peerName: proposal.peerName,
    peerUrl: proposal.peerUrl,
    walletName: w.name,
    walletAddress: w.address,
    network: net,
    symKeyHex: sessionSym,
    createdAtMs: Date.now(),
    expiresAtSecs: Math.floor(Date.now() / 1000) + 7 * 86_400,
  };
  b.wcSaveSession(record.topic, JSON.stringify(record));
  wcSessions.set([...wcSessions().filter((s) => s.topic !== record.topic), record]);

  const settlePayload = JSON.stringify({
    id: rpcSeq++,
    jsonrpc: "2.0",
    method: "wc_sessionSettle",
    params: {
      relay: { protocol: "irn" },
      namespaces,
      expiry: record.expiresAtSecs,
    },
  });
  const settleEnv = b.wcEncryptEnvelope(record.symKeyHex, settlePayload, "");
  sendIrn("irn_publish", { topic: record.topic, message: settleEnv, ttl: 300, tag: 1102 });
  wcPendingProposal.set(null);
  return record;
}

export function rejectWcProposal(proposal: WcPendingProposal): void {
  if (!WALLET_CONNECT_ENABLED) return;
  const b = getBridge();
  const payload = JSON.stringify({
    id: proposal.id,
    jsonrpc: "2.0",
    error: { code: 5000, message: "User rejected session" },
  });
  const env = b.wcEncryptEnvelope(proposal.symKeyHex, payload, "");
  sendIrn("irn_publish", { topic: proposal.topic, message: env, ttl: 300, tag: 1101 });
  wcPendingProposal.set(null);
}

/** Sends a signed XDR result (or rejection error) back to the paired dApp over Relay. */
export function respondWcSignRequest(req: WcPendingSignRequest, signedXdr: string | null): void {
  if (!WALLET_CONNECT_ENABLED) return;
  const sess = wcSessions().find((s) => s.topic === req.topic);
  if (sess) {
    const b = getBridge();
    const payload = signedXdr
      ? JSON.stringify({
          id: req.id,
          jsonrpc: "2.0",
          result: { signedXDR: signedXdr },
        })
      : JSON.stringify({
          id: req.id,
          jsonrpc: "2.0",
          error: { code: 5000, message: "User declined transaction" },
        });
    const env = b.wcEncryptEnvelope(sess.symKeyHex, payload, "");
    sendIrn("irn_publish", { topic: req.topic, message: env, ttl: 300, tag: 1109 });
  }
  wcPendingSign.set(null);
}

export function disconnectWcSession(topic: string): void {
  if (!WALLET_CONNECT_ENABLED) return;
  const b = getBridge();
  b.wcRemoveSession(topic);
  wcSessions.set(wcSessions().filter((s) => s.topic !== topic));
  pairingKeys.delete(topic);
  statusBanner.set(t("wc.disconnected"));
}
