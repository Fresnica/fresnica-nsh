// Phase 2 P2-7: WalletConnect v2 Sign client over NSH native WebSocket + Rust crypto core.
import { lifecycle, signal } from "nsh";
import { reviewAuthorizationRemaining, stampReviewAuthorization, type ReviewAuthorizationStamp } from "../core/reviewAuthorization";
import { WALLET_CONNECT_ENABLED, requireWalletConnectEnabled } from "../core/walletConnectPolicy";
import { defaultWcRelayConnect, WcRelay, type WcRelayFactory } from "../core/walletConnectRelay";
import { t } from "../i18n";
import { appLocked, getBridge, mainnetWriteEnabled, network, selectedWallet, statusBanner, walletSigningEpoch } from "./wallet";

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
  readonly id: number;
  readonly topic: string;
  readonly xdr: string;
  readonly peerName: string;
  readonly peerUrl: string;
  readonly walletName: string;
  readonly walletAddress: string;
  readonly network: "mainnet" | "testnet";
  readonly authorization: ReviewAuthorizationStamp;
}

const REQUEST_REVIEW_TTL_MS = 120_000;
const MAX_XDR_BASE64_LENGTH = 128_000;
const requestBindings = new WeakMap<WcPendingSignRequest, {
  session: WcSession;
  relay: WcRelay;
  epoch: number;
}>();

function wcChain(net: WcSession["network"]): string {
  return net === "mainnet" ? "stellar:pubnet" : "stellar:testnet";
}

function wcSignerMatches(session: WcSession): boolean {
  const signer = selectedWallet();
  return !appLocked() && lifecycle() !== "background" &&
    network() === session.network && (session.network !== "mainnet" || mainnetWriteEnabled()) &&
    signer?.protected === true && !signer.hidden && signer.network === session.network &&
    signer.name === session.walletName && signer.address === session.walletAddress;
}

// Aggregate relay status is for display/backoff. An already acknowledged
// session remains usable while another authorized topic is resubscribing.
function canUseWcSignSession(session: WcSession, relay: WcRelay): boolean {
  return activeTransport === relay && relay.hasAcknowledgedSubscription(session.topic) &&
    wcSessions().includes(session) && session.expiresAtSecs > nowSecs() && wcSignerMatches(session);
}

export function isWcSignRequestCurrent(req: WcPendingSignRequest): boolean {
  const bound = requestBindings.get(req);
  return !!bound && wcPendingSign() === req && bound.epoch === walletSigningEpoch() &&
    canUseWcSignSession(bound.session, bound.relay) &&
    reviewAuthorizationRemaining(req.authorization, Date.now(), performance.now()) > 0;
}

function publishWcSignOutcome(
  session: WcSession,
  relay: WcRelay,
  id: number,
  outcome: { result: { signedXDR: string } } | { error: { code: number; message: string } },
): Promise<void> {
  if (!canUseWcSignSession(session, relay)) {
    return Promise.resolve();
  }
  try {
    const ttl = Math.min(300, session.expiresAtSecs - Math.floor(Date.now() / 1000));
    if (ttl <= 0) return Promise.resolve();
    const env = getBridge().wcEncryptEnvelope(session.symKeyHex, JSON.stringify({ id, jsonrpc: "2.0", ...outcome }), "");
    return publishWcEnvelope(session.topic, env, 1109, ttl, relay);
  } catch (error) {
    return Promise.reject(error);
  }
}

function receiveWcSignRequest(session: WcSession, id: number, params: Record<string, unknown> | undefined): void {
  const relay = activeTransport;
  if (!relay || !canUseWcSignSession(session, relay) || !Number.isSafeInteger(id) || id < 0) return;
  const now = Date.now();
  const sessionExpiryMs = session.expiresAtSecs * 1000;
  if (!Number.isSafeInteger(sessionExpiryMs) || sessionExpiryMs <= now) return;

  const fail = (code: number, message: string) => {
    void publishWcSignOutcome(session, relay, id, { error: { code, message } }).catch(() => undefined);
  };
  const req = params?.request as { method?: unknown; params?: { xdr?: unknown; address?: unknown; account?: unknown }; expiry?: unknown } | undefined;
  const rawExpiry = req?.expiry;
  const requestExpiryMs = rawExpiry === undefined
    ? sessionExpiryMs
    : typeof rawExpiry === "number" && Number.isSafeInteger(rawExpiry) ? rawExpiry * 1000 : NaN;
  const validExpiry = Number.isSafeInteger(requestExpiryMs) && requestExpiryMs > now
    && (rawExpiry === undefined || requestExpiryMs <= now + 604_800_000);
  // An indefinite request may be replayed until its session expires. An
  // explicitly expiring request must also remain retired across relay redelivery.
  const retainUntil = Math.min(session.expiresAtSecs, Math.ceil(Math.max(
    now + 300_000, validExpiry ? requestExpiryMs : 0,
  ) / 1000));
  try {
    const claimed = getBridge().wcClaimSessionRequest(session.topic, String(id), String(retainUntil));
    if (claimed === "duplicate") return;
    if (claimed !== "recorded") { fail(-32000, "WalletConnect request limit reached"); return; }
  } catch {
    fail(-32000, "Unable to record WalletConnect request");
    return;
  }
  if (params?.chainId !== wcChain(session.network)) { fail(3005, "Unauthorized chain"); return; }
  if (req?.method !== "stellar_signXDR") { fail(3001, "Unauthorized method"); return; }
  if (!validExpiry) { fail(8000, "Request expired or has an invalid deadline"); return; }
  const xdr = req.params?.xdr;
  if (typeof xdr !== "string" || xdr.length === 0 || xdr.length > MAX_XDR_BASE64_LENGTH) {
    fail(-32602, "Invalid request parameters");
    return;
  }
  if ((req.params?.address !== undefined && req.params.address !== session.walletAddress) ||
      (req.params?.account !== undefined && req.params.account !== session.walletAddress) ||
      !wcSignerMatches(session)) {
    fail(3001, "Authorized wallet account is not active");
    return;
  }
  const existing = wcPendingSign();
  if (existing && isWcSignRequestCurrent(existing)) {
    fail(-32000, "Another transaction awaits review");
    return;
  }

  const scope = JSON.stringify([session.network, session.walletName, session.walletAddress, walletSigningEpoch()]);
  const deadline = Math.floor(Math.min(sessionExpiryMs, requestExpiryMs, now + REQUEST_REVIEW_TTL_MS) / 1000);
  const authorization = stampReviewAuthorization(scope, deadline, now, performance.now());
  if (!authorization) { fail(8000, "Request expired"); return; }
  Object.freeze(authorization);
  const pending = Object.freeze({
    id, topic: session.topic, xdr, peerName: session.peerName, peerUrl: session.peerUrl,
    walletName: session.walletName, walletAddress: session.walletAddress, network: session.network, authorization,
  });
  requestBindings.set(pending, { session, relay, epoch: walletSigningEpoch() });
  wcPendingSign.set(pending);
}

export type { WcRelayTransport } from "../core/walletConnectRelay";

export const wcSessions = signal<WcSession[]>([]);
export const wcPendingProposal = signal<WcPendingProposal | null>(null);
export const wcPendingSign = signal<WcPendingSignRequest | null>(null);
export const wcConnecting = signal(false);
export type WcRelayState = "disconnected" | "connecting" | "reconnecting" | "connected";
export const wcRelayState = signal<WcRelayState>("disconnected");
export const wcRelayConnected = signal(false);
export const wcApproving = signal(false);

const DEFAULT_RELAY_URL = "wss://relay.walletconnect.org";
let activeTransport: WcRelay | null = null;
let rpcSeq = Date.now() * 1000;
type WcPairing = { symKeyHex: string; expiresAtSecs: number; timer?: ReturnType<typeof setTimeout> };
const pairingKeys = new Map<string, WcPairing>();
const PEER_ACK_MS = 300_000;
const isHexKey = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const nowSecs = () => Math.floor(Date.now() / 1000);
let transportFactory: WcRelayFactory | null = null;
let settling: { topic: string; key: string; id: number; finish: (accepted: boolean) => void } | null = null;

const RELAY_BACKOFF_MS = [1000, 2000, 4000, 8000] as const;
let relayBackoff: readonly number[] = RELAY_BACKOFF_MS;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let stableTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
let signerScope: string | null = null;
let subscriptionSync: { relay: WcRelay; topics: string[] } | null = null;

function setRelayState(value: WcRelayState): void {
  wcRelayState.set(value);
  wcRelayConnected.set(value === "connected");
}

function walletRelayScope(): string | null {
  const signer = selectedWallet();
  const net = network();
  if (!WALLET_CONNECT_ENABLED || appLocked() || lifecycle() === "background" ||
      !signer?.protected || signer.hidden || signer.network !== net ||
      (net === "mainnet" && !mainnetWriteEnabled())) return null;
  return JSON.stringify([net, signer.name, signer.address]);
}

function desiredRelaySessions(): WcSession[] {
  const scope = walletRelayScope();
  if (!scope) return [];
  const now = nowSecs();
  return wcSessions().filter((s) => s.expiresAtSecs > now &&
    JSON.stringify([s.network, s.walletName, s.walletAddress]) === scope);
}

function pauseRelay(): void {
  if (retryTimer !== null) clearTimeout(retryTimer);
  if (expiryTimer !== null) clearTimeout(expiryTimer);
  if (stableTimer !== null) clearTimeout(stableTimer);
  retryTimer = expiryTimer = stableTimer = null;
  const relay = activeTransport;
  activeTransport = null;
  subscriptionSync = null;
  for (const topic of pairingKeys.keys()) clearPairing(topic);
  settling?.finish(false);
  wcPendingSign.set(null);
  relay?.close();
  setRelayState("disconnected");
}

function retryRelay(): void {
  if (retryTimer !== null || activeTransport || !desiredRelaySessions().length) return;
  const delay = relayBackoff[retries];
  if (delay === undefined) { setRelayState("disconnected"); return; }
  retries += 1;
  setRelayState("reconnecting");
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!desiredRelaySessions().length) { setRelayState("disconnected"); return; }
    try { ensureRelayConnected(); }
    catch { setRelayState("disconnected"); } // Missing project ID cannot recover via retries.
  }, delay);
}

function syncRelaySubscriptions(relay: WcRelay): void {
  if (activeTransport !== relay) return;
  const targets = desiredRelaySessions().map((s) => s.topic).sort();
  const prior = subscriptionSync;
  if (prior?.relay === relay && prior.topics.join(",") === targets.join(",")) {
    if (!targets.length && relay.isOpen) setRelayState("connected");
    return;
  }
  if (prior?.relay === relay) {
    for (const topic of prior.topics) if (!targets.includes(topic)) void relay.unsubscribe(topic).catch(() => {});
  }
  const sync = { relay, topics: targets };
  subscriptionSync = sync;
  if (!targets.length) {
    if (relay.isOpen) setRelayState("connected");
    return;
  }
  const markConnected = () => {
    if (activeTransport !== relay || subscriptionSync !== sync || !relay.isOpen ||
        !walletRelayScope() || !desiredRelaySessions().length) return;
    setRelayState("connected");
    // A flapping socket cannot reset the bounded retry sequence merely by ACKing.
    if (retries > 0 && stableTimer === null) {
      stableTimer = setTimeout(() => {
        stableTimer = null;
        if (activeTransport === relay && relay.isOpen && wcRelayConnected()) retries = 0;
      }, 30_000);
    }
  };
  // An entitled topic may have already been subscribed during user-approved
  // settlement. Refreshing Settings must not suspend a live signing request.
  if (targets.every((topic) => relay.hasAcknowledgedSubscription(topic))) {
    markConnected();
    return;
  }
  setRelayState(retries ? "reconnecting" : "connecting");
  void Promise.all(targets.map((topic) => relay.subscribe(topic))).then(markConnected).catch(() => {
    if (activeTransport === relay && subscriptionSync === sync) relay.close();
  });
}

/** Call from the app shell when signer, lock, foreground, or saved sessions change. */
export function syncWcRelayLifetime(): void {
  const scope = walletRelayScope();
  if (scope !== signerScope) {
    pauseRelay();
    retries = 0;
    signerScope = scope;
  }
  if (expiryTimer !== null) clearTimeout(expiryTimer);
  expiryTimer = null;
  const live = desiredRelaySessions();
  if (!scope || !live.length) {
    if (!scope || !pairingKeys.size) pauseRelay();
    if (!live.length) retries = 0;
    return;
  }
  expiryTimer = setTimeout(loadWcSessions, Math.max(1, Math.min(
    2_147_483_647, Math.min(...live.map((s) => s.expiresAtSecs * 1000)) - Date.now(),
  )));
  if (activeTransport) { syncRelaySubscriptions(activeTransport); return; }
  if (retryTimer !== null || retries > 0) return;
  try { ensureRelayConnected(); }
  catch { setRelayState("disconnected"); }
}

export function stopWcRelayLifetime(): void {
  pauseRelay();
  signerScope = null;
  retries = 0;
}

export function setWcTransportFactory(factory: WcRelayFactory | null, backoff = RELAY_BACKOFF_MS as readonly number[]): void {
  pauseRelay();
  retries = 0;
  transportFactory = factory;
  relayBackoff = backoff;
}

function sameSession(a: WcSession, b: WcSession): boolean {
  return a.topic === b.topic && a.symKeyHex === b.symKeyHex && a.network === b.network &&
    a.walletName === b.walletName && a.walletAddress === b.walletAddress &&
    a.peerName === b.peerName && a.peerUrl === b.peerUrl &&
    a.createdAtMs === b.createdAtMs && a.expiresAtSecs === b.expiresAtSecs;
}

export function loadWcSessions(): void {
  if (!WALLET_CONNECT_ENABLED) return;
  const current = wcSessions();
  const next: WcSession[] = [];
  try {
    const b = getBridge();
    const loaded = JSON.parse(b.wcListSessions()) as WcSession[];
    const unique = new Set<string>();
    for (const session of loaded) {
      if (!session || !isHexKey(session.topic) || !isHexKey(session.symKeyHex) ||
          b.wcSessionTopic(session.symKeyHex) !== session.topic ||
          !Number.isSafeInteger(session.expiresAtSecs) || session.expiresAtSecs <= nowSecs() ||
          (session.network !== "mainnet" && session.network !== "testnet") ||
          typeof session.walletName !== "string" || typeof session.walletAddress !== "string" ||
          typeof session.peerName !== "string" || typeof session.peerUrl !== "string" ||
          !Number.isSafeInteger(session.createdAtMs) || unique.has(session.topic)) continue;
      unique.add(session.topic);
      // Only copy the session metadata. Request IDs/deadlines remain in redb.
      const { topic, peerName, peerUrl, walletName, walletAddress, network, symKeyHex, createdAtMs, expiresAtSecs } = session;
      const clean = { topic, peerName, peerUrl, walletName, walletAddress, network, symKeyHex, createdAtMs, expiresAtSecs };
      next.push(current.find((saved) => sameSession(saved, clean)) ?? clean);
    }
  } catch {
    // Unreadable persisted state must not keep using potentially revoked approvals.
    next.length = 0;
    pauseRelay();
  }
  if (current.length !== next.length || next.some((session, index) => session !== current[index])) wcSessions.set(next);
  const pending = wcPendingSign();
  if (pending) {
    const boundSession = requestBindings.get(pending)?.session;
    if (!boundSession || !next.includes(boundSession)) wcPendingSign.set(null);
  }
  syncWcRelayLifetime();
}

function clearPairing(topic: string): void {
  const pairing = pairingKeys.get(topic);
  if (pairing?.timer !== undefined) clearTimeout(pairing.timer);
  pairingKeys.delete(topic);
  if (wcPendingProposal()?.topic === topic) wcPendingProposal.set(null);
}

function ensureRelayConnected(): WcRelay {
  requireWalletConnectEnabled();
  if (!walletRelayScope()) throw new Error(t("wc.relayError"));
  if (activeTransport) return activeTransport;
  const b = getBridge();
  const projectId = b.wcRelayProjectId();
  if (!transportFactory && !/^[0-9a-f]{32}$/i.test(projectId)) throw new Error(t("wc.relayConfig"));
  if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
  const auth = b.wcBuildRelayAuthJwt(DEFAULT_RELAY_URL);
  const url = `${DEFAULT_RELAY_URL}/?auth=${encodeURIComponent(auth)}&projectId=${encodeURIComponent(projectId)}`;
  const connect = transportFactory ?? defaultWcRelayConnect;
  setRelayState(retries ? "reconnecting" : "connecting");
  const relay = new WcRelay(url, connect, (topic, body) => {
    if (activeTransport === relay && walletRelayScope()) handleRelayMessage(topic, body);
  }, (connected) => {
    void Promise.resolve().then(() => {
      if (activeTransport !== relay) return;
      if (connected && relay.isOpen) {
        syncRelaySubscriptions(relay);
      } else {
        activeTransport = null;
        subscriptionSync = null;
        if (stableTimer !== null) clearTimeout(stableTimer);
        stableTimer = null;
        for (const topic of pairingKeys.keys()) clearPairing(topic);
        settling?.finish(false);
        wcPendingSign.set(null);
        setRelayState("disconnected");
        retryRelay();
      }
    });
  });
  activeTransport = relay;
  syncRelaySubscriptions(relay);
  return relay;
}

export async function publishWcEnvelope(
  topic: string,
  message: string,
  tag: number,
  ttl = 300,
  boundRelay?: WcRelay,
): Promise<void> {
  if (boundRelay && (boundRelay !== activeTransport || !boundRelay.isOpen)) {
    throw new Error(t("wc.relayError"));
  }
  const relay = boundRelay ?? ensureRelayConnected();
  if (await relay.request("irn_publish", { topic, message, ttl, tag }) !== true) {
    throw new Error(t("wc.relayError"));
  }
}

function handleRelayMessage(topic: string, envelope: string): void {
  if (!WALLET_CONNECT_ENABLED || envelope.length > 200_000) return;
  const pairing = pairingKeys.get(topic);
  const session = desiredRelaySessions().find((s) => s.topic === topic);
  const settlingSession = settling?.topic === topic ? settling : null;
  const symKey = session?.symKeyHex ?? settlingSession?.key ??
    (pairing && pairing.expiresAtSecs > nowSecs() ? pairing.symKeyHex : undefined);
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

  let inner: { jsonrpc?: string; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
  try {
    inner = JSON.parse(decoded.plaintext) as typeof inner;
  } catch {
    return;
  }
  if (!inner || inner.jsonrpc !== "2.0" || !Number.isSafeInteger(inner.id)) return;
  if (settlingSession && settlingSession.id === inner.id && inner.method === undefined) {
    settlingSession.finish(inner.result === true);
    return;
  }

  if (inner.method === "wc_sessionPropose" && typeof inner.id === "number" && pairing &&
      pairing.expiresAtSecs > nowSecs() && !wcPendingProposal() && !wcApproving()) {
    const proposer = (inner.params?.proposer as { publicKey?: string; metadata?: { name?: string; url?: string } }) ?? {};
    const reqNs = inner.params?.requiredNamespaces as Record<string, unknown> | undefined;
    const stellar = reqNs?.stellar as { chains?: unknown; methods?: unknown; events?: unknown } | undefined;
    const relays = inner.params?.relays;
    const supportsIrn = Array.isArray(relays) && relays.some((candidate) => candidate?.protocol === "irn");
    if (!reqNs || typeof reqNs !== "object" || Object.keys(reqNs).some((key) => key !== "stellar") || !supportsIrn ||
        !isHexKey(proposer.publicKey) || !Array.isArray(stellar?.chains) || !stellar.chains.length ||
        !stellar.chains.every((chain) => chain === "stellar:pubnet" || chain === "stellar:testnet") ||
        !Array.isArray(stellar.methods) || !stellar.methods.includes("stellar_signXDR") ||
        !stellar.methods.every((method) => method === "stellar_signXDR") ||
        !Array.isArray(stellar.events) || stellar.events.length !== 0) {
      void rejectOnPairing(topic, pairing, inner.id, 5100, "Unsupported session namespaces", 1121).catch(() => {});
      return;
    }
    wcPendingProposal.set({
      id: inner.id,
      topic,
      symKeyHex: symKey,
      peerName: typeof proposer.metadata?.name === "string" ? proposer.metadata.name.slice(0, 128) : "Stellar dApp",
      peerUrl: typeof proposer.metadata?.url === "string" ? proposer.metadata.url.slice(0, 2048) : "",
      peerPublicKey: proposer.publicKey,
      requiredChains: stellar.chains as string[],
    });
    return;
  }

  if (inner.method === "wc_sessionRequest" && typeof inner.id === "number" && session) {
    receiveWcSignRequest(session, inner.id, inner.params);
    return;
  }

  if (inner.method === "wc_sessionPing" && session && activeTransport?.isOpen) {
    const payload = JSON.stringify({ id: inner.id, jsonrpc: "2.0", result: true });
    const encoded = getBridge().wcEncryptEnvelope(session.symKeyHex, payload, "");
    void publishWcEnvelope(topic, encoded, 1115, 30, activeTransport).catch(() => {});
    return;
  }
  if (inner.method === "wc_sessionDelete" && session) {
    const relay = activeTransport;
    try {
      removeWcSession(session.topic);
      if (relay) {
        const payload = JSON.stringify({ id: inner.id, jsonrpc: "2.0", result: true });
        const encoded = getBridge().wcEncryptEnvelope(session.symKeyHex, payload, "");
        void publishWcEnvelope(topic, encoded, 1113, 86_400, relay).catch(() => {})
          .finally(async () => {
            await relay.unsubscribe(topic).catch(() => {});
            if (activeTransport === relay) syncWcRelayLifetime();
          });
      }
    } catch {
      statusBanner.set(t("wc.relayError"));
    }
  }
}

export async function pairWalletConnectUri(rawUri: string): Promise<void> {
  requireWalletConnectEnabled();
  const b = getBridge();
  let parsed: { topic: string; symKeyHex: string; relayProtocol: string; expiryUnix?: number };
  try {
    parsed = JSON.parse(b.wcParseUri(rawUri.trim())) as typeof parsed;
    if (parsed.relayProtocol !== "irn" || !isHexKey(parsed.topic) || !isHexKey(parsed.symKeyHex) ||
        (parsed.expiryUnix != null && (!Number.isSafeInteger(parsed.expiryUnix) || parsed.expiryUnix <= nowSecs()))) {
      throw new Error("Invalid pairing");
    }
  } catch {
    throw new Error(t("wc.invalidUri"));
  }
  if (wcConnecting() || wcApproving() || wcPendingProposal() || pairingKeys.size > 0 ||
      wcSessions().some((session) => session.topic === parsed.topic)) throw new Error(t("wc.relayError"));
  const scope = walletRelayScope();
  if (scope !== signerScope) syncWcRelayLifetime();
  const relay = ensureRelayConnected();
  wcConnecting.set(true);
  const pairing: WcPairing = {
    symKeyHex: parsed.symKeyHex,
    expiresAtSecs: Math.min(parsed.expiryUnix ?? nowSecs() + 300, nowSecs() + 300),
  };
  pairingKeys.set(parsed.topic, pairing);
  pairing.timer = setTimeout(() => {
    clearPairing(parsed.topic);
    settling?.finish(false);
    void relay.unsubscribe(parsed.topic).catch(() => {});
  }, Math.max(0, pairing.expiresAtSecs - nowSecs()) * 1000);
  try {
    await relay.subscribe(parsed.topic);
    if (!relay.isOpen || pairingKeys.get(parsed.topic) !== pairing) throw new Error(t("wc.relayError"));
    statusBanner.set(t("wc.paired"));
  } catch {
    clearPairing(parsed.topic);
    void relay.unsubscribe(parsed.topic).catch(() => {});
    throw new Error(t("wc.relayError"));
  } finally {
    wcConnecting.set(false);
  }
}

function isCurrentProposal(proposal: WcPendingProposal): boolean {
  return wcPendingProposal() === proposal && pairingKeys.has(proposal.topic);
}

export async function approveWcProposal(proposal: WcPendingProposal): Promise<WcSession> {
  requireWalletConnectEnabled();
  const w = selectedWallet();
  const net = network();
  if (!w || appLocked() || w.walletType.toLowerCase().includes("watch")) throw new Error(t("wallet.errNoWallet"));
  const chain = net === "mainnet" ? "stellar:pubnet" : "stellar:testnet";
  if (wcApproving() || !isCurrentProposal(proposal)) throw new Error(t("wc.relayError"));
  if (proposal.requiredChains.some((candidate) => candidate !== chain)) throw new Error(t("wc.unsupportedChain"));
  const pairing = pairingKeys.get(proposal.topic);
  const relay = activeTransport;
  if (!pairing || pairing.expiresAtSecs <= nowSecs() || !relay?.isOpen) throw new Error(t("wc.relayError"));

  const b = getBridge();
  const kp = JSON.parse(b.wcGenerateKeypair()) as { secretHex: string; publicHex: string };
  const sessionSym = b.wcDeriveSharedKey(kp.secretHex, proposal.peerPublicKey);
  const topic = b.wcSessionTopic(sessionSym);
  if (!isHexKey(topic) || topic === proposal.topic || wcSessions().some((item) => item.topic === topic)) {
    throw new Error(t("wc.relayError"));
  }
  const record: WcSession = {
    topic,
    peerName: proposal.peerName,
    peerUrl: proposal.peerUrl,
    walletName: w.name,
    walletAddress: w.address,
    network: net,
    symKeyHex: sessionSym,
    createdAtMs: Date.now(),
    expiresAtSecs: nowSecs() + 7 * 86_400,
  };
  const refreshContext = () => {
    if (relay !== activeTransport || !relay.isOpen || !isCurrentProposal(proposal) ||
        pairing.expiresAtSecs <= nowSecs() || appLocked() || selectedWallet()?.name !== w.name ||
        selectedWallet()?.address !== w.address || network() !== net) {
      throw new Error(t("wc.relayError"));
    }
  };
  wcApproving.set(true);
  let stored = false;
  try {
    await relay.subscribe(topic);
    refreshContext();
    const result = JSON.stringify({
      id: proposal.id, jsonrpc: "2.0",
      result: { relay: { protocol: "irn" }, responderPublicKey: kp.publicHex },
    });
    await publishWcEnvelope(proposal.topic, b.wcEncryptEnvelope(pairing.symKeyHex, result, ""), 1101, 300, relay);
    refreshContext();

    const id = ++rpcSeq;
    const payload = JSON.stringify({
      id, jsonrpc: "2.0", method: "wc_sessionSettle",
      params: {
        relay: { protocol: "irn" },
        controller: { publicKey: kp.publicHex, metadata: {
          name: "Fresnica", description: "", url: "https://github.com/Fresnica/fresnica-nsh", icons: [],
        } },
        namespaces: { stellar: { chains: [chain], accounts: [`${chain}:${w.address}`], methods: ["stellar_signXDR"], events: [] } },
        expiry: record.expiresAtSecs,
      },
    });
    const peerAck = new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => settling?.topic === topic && settling.finish(false), PEER_ACK_MS);
      settling = { topic, key: sessionSym, id, finish: (result) => { clearTimeout(timeout); resolve(result); } };
    });
    await publishWcEnvelope(topic, b.wcEncryptEnvelope(sessionSym, payload, ""), 1102, 300, relay);
    if (!await peerAck) throw new Error(t("wc.relayError"));
    refreshContext();
    b.wcSaveSession(topic, JSON.stringify(record));
    stored = true;
    wcSessions.set([...wcSessions(), record]);
    statusBanner.set(t("wc.sessionConnected"));
    return record;
  } finally {
    settling?.finish(false);
    settling = null;
    wcApproving.set(false);
    clearPairing(proposal.topic);
    void relay.unsubscribe(proposal.topic).catch(() => {});
    if (!stored) void relay.unsubscribe(topic).catch(() => {});
  }
}

async function rejectOnPairing(
  topic: string, pairing: WcPairing, id: number, code: number, message: string, tag: number,
): Promise<void> {
  const relay = activeTransport;
  try {
    if (!relay?.isOpen) return;
    const payload = JSON.stringify({ id, jsonrpc: "2.0", error: { code, message } });
    const env = getBridge().wcEncryptEnvelope(pairing.symKeyHex, payload, "");
    await publishWcEnvelope(topic, env, tag, 300, relay);
  } finally {
    clearPairing(topic);
    if (relay) void relay.unsubscribe(topic).catch(() => {});
  }
}

export async function rejectWcProposal(proposal: WcPendingProposal): Promise<void> {
  if (!WALLET_CONNECT_ENABLED || wcApproving() || !isCurrentProposal(proposal)) return;
  const pairing = pairingKeys.get(proposal.topic);
  if (!pairing) return;
  // Remove the proposal immediately so reopening a stale sheet cannot approve it.
  wcPendingProposal.set(null);
  await rejectOnPairing(proposal.topic, pairing, proposal.id, 5000, "User rejected session", 1120);
}

/** Retire exactly this request, never a newer request. Stale results are dropped rather than queued. */
export async function respondWcSignRequest(req: WcPendingSignRequest, signedXdr: string | null): Promise<void> {
  if (wcPendingSign() !== req) return;
  const eligible = isWcSignRequestCurrent(req);
  const bound = requestBindings.get(req);
  wcPendingSign.set(null);
  if (!eligible || !bound) return;
  await publishWcSignOutcome(bound.session, bound.relay, req.id, signedXdr
    ? { result: { signedXDR: signedXdr } }
    : { error: { code: 5000, message: "User declined transaction" } });
}

function removeWcSession(topic: string): void {
  getBridge().wcRemoveSession(topic);
  wcSessions.set(wcSessions().filter((s) => s.topic !== topic));
  if (wcPendingSign()?.topic === topic) wcPendingSign.set(null);
  statusBanner.set(t("wc.disconnected"));
}

export function disconnectWcSession(topic: string): void {
  if (!WALLET_CONNECT_ENABLED) return;
  const session = wcSessions().find((candidate) => candidate.topic === topic);
  if (!session) return;
  removeWcSession(topic);
  const relay = activeTransport;
  if (relay?.isOpen) {
    const payload = JSON.stringify({
      id: ++rpcSeq, jsonrpc: "2.0", method: "wc_sessionDelete",
      params: { code: 6000, message: "User disconnected" },
    });
    const envelope = getBridge().wcEncryptEnvelope(session.symKeyHex, payload, "");
    void publishWcEnvelope(topic, envelope, 1112, 86_400, relay).catch(() => {})
      .finally(async () => {
        await relay.unsubscribe(topic).catch(() => {});
        if (activeTransport === relay) syncWcRelayLifetime();
      });
  } else {
    syncWcRelayLifetime();
  }
}
