import { Text, View, effect, mount, signal } from "nsh";
import { activeTab } from "../../state/navigation";
import { addWatchOnlyWallet, appLocked, getBridge, importSecretWallet, network, selectWallet } from "../../state/wallet";
import { disconnectWcSession, loadWcSessions, setWcTransportFactory, syncWcRelayLifetime, wcPendingSign, wcRelayConnected } from "../../state/walletConnect";
import { FresnicaButton } from "../components";
import { createWalletConnectReviewEntry, WalletConnectPendingReviewBanner, WalletConnectSigningSheet }
  from "../WalletConnectSigningSheet";

// Public, deterministic local test fixture. Never funded or broadcast.
const TEST_SECRET = "SACAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAINUQ";
const ADDRESS = "GDFJHLAXAUMHA4OWPOB4P7YO72AQR2HMIUYFOXLXE2DZGM633K7HZDQP";
const RECIPIENT = "GBXHUHG5FGYLPD6RHL2MKWMP572O6KUXCZXDZJXS4T57ZTMAKBN7DWXN";
const PAYMENT = "AAAAAgAAAADKk6wXBRhwcdZ7g8f/Dv6BCOjsRTBXXXcmh5Mz29q+fAAAAGQAAAAAAAAAfAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAxObyBicm9hZGNhc3QAAAABAAAAAAAAAAEAAAAAbnoc3Smwt4/ROvTFWY/v9O8qlxZuPKby5Pv8zYBQW/EAAAAAAAAAAAF9eEAAAAAAAAAAAA==";

function Fixture() {
  const entry = createWalletConnectReviewEntry();
  const key = "b".repeat(64);
  const b = getBridge();
  const results = signal("");
  const topic = b.wcSessionTopic(key);
  let receive = (_raw: string) => {};
  let retiredReceive: ((raw: string) => void) | null = null;
  const retiredDelivery = signal(false);
  const acknowledged = signal<number[]>([]);
  const replies: { id: number; result?: { signedXDR: string }; error?: { code: number } }[] = [];
  const drain = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  setWcTransportFactory((_url, onMessage, _onClose, opened) => {
    receive = onMessage;
    queueMicrotask(opened);
    return {
      send(raw) {
        const frame = JSON.parse(raw);
        if (frame.method === "irn_subscribe") {
          queueMicrotask(() => onMessage(JSON.stringify({ id: frame.id, jsonrpc: "2.0", result: "authorized-test-sub" })));
        }
        if (!frame.method && frame.result === true) acknowledged.set([...acknowledged(), Number(frame.id) - 500]);
        if (frame.method === "irn_publish" && frame.params.topic === topic && frame.params.tag === 1109) {
          replies.push(JSON.parse(JSON.parse(b.wcDecryptEnvelope(key, frame.params.message)).plaintext));
          results.set(replies.map((reply) => `${reply.id}:${reply.error?.code ?? (reply.result?.signedXDR && reply.result.signedXDR !== PAYMENT ? "signed" : "unexpected")}`).join(", "));
          queueMicrotask(() => onMessage(JSON.stringify({ id: frame.id, jsonrpc: "2.0", result: true })));
        }
      },
      close() { retiredReceive = onMessage; },
    };
  });
  const expiry = Math.floor(Date.now() / 1000) + 600;
  const chainId = network() === "mainnet" ? "stellar:pubnet" : "stellar:testnet";
  function push(id: number, override: { chainId?: string; expiry?: number; address?: string; method?: string } = {}, deliver = receive) {
    const payload = { id, jsonrpc: "2.0", method: "wc_sessionRequest", params: {
      chainId: override.chainId ?? chainId,
      request: {
        method: override.method ?? "stellar_signXDR",
        expiry: override.expiry ?? expiry,
        params: { xdr: PAYMENT, address: override.address ?? ADDRESS },
      },
    } };
    deliver(JSON.stringify({
      id: String(id + 500), jsonrpc: "2.0", method: "irn_subscription",
      params: {
        id: "authorized-test-sub",
        data: { topic, message: b.wcEncryptEnvelope(key, JSON.stringify(payload), "") },
      },
    }));
  }

  // Exercise the same scope-based transport lifetime as the production app shell.
  effect(() => { syncWcRelayLifetime(); });
  const ready = signal(false);
  return (
    <View style={{ flex: 1 }}>
      <FresnicaButton label="Start mock relay" onPress={async () => {
        if (!importSecretWallet("WC synthetic signer", TEST_SECRET, "fixture-pass-2026", "fixture-pass-2026")) throw new Error("fixture import failed");
        b.wcSaveSession(topic, JSON.stringify({
          topic, symKeyHex: key, peerName: "Mock Stellar dApp", peerUrl: "https://walletconnect-fixture.example",
          walletName: "WC synthetic signer", walletAddress: ADDRESS, network: network(),
          createdAtMs: Date.now(), expiresAtSecs: expiry,
        }));
        loadWcSessions();
        await drain();
        activeTab.set("home");
        ready.set(true);
      }} />
      <Text>{ready() && wcRelayConnected() ? "Mock relay ready" : "Mock relay idle"}</Text>
      <Text>{`Page: ${activeTab()}`}</Text>
      <WalletConnectPendingReviewBanner entry={entry} />
      <FresnicaButton label="Next wallet page" onPress={() =>
        activeTab.set(activeTab() === "home" ? "settings" : "activity")} />
      <Text>{results()}</Text>
      <Text>{wcPendingSign()?.id ? `Pending ${wcPendingSign()!.id}` : "No request"}</Text>
      <FresnicaButton label="Invalid requests" onPress={() => {
        push(1, { chainId: chainId === "stellar:pubnet" ? "stellar:testnet" : "stellar:pubnet" });
        push(2, { expiry: Math.floor(Date.now() / 1000) - 1 });
        push(3, { address: RECIPIENT });
        push(4, { method: "stellar_signAndSubmitXDR" });
      }} />
      <FresnicaButton label="Request payment" onPress={() => push(5)} />
      <FresnicaButton label="Request another payment" onPress={() => push(6)} />
      <FresnicaButton label="Switch fixture signer" onPress={() => {
        addWatchOnlyWallet(RECIPIENT, "Other WC account");
        selectWallet("Other WC account");
      }} />
      <FresnicaButton compact label="Request after reconnect" onPress={() => push(8)} />
      <FresnicaButton compact label="Late message on retired relay" onPress={async () => {
        if (!retiredReceive) throw new Error("fixture relay did not retire");
        push(7, {}, retiredReceive);
        await drain();
        retiredDelivery.set(true);
      }} />
      <If when={retiredDelivery()}><Text>{acknowledged().includes(7) ? "Retired relay acknowledged" : "Retired relay ignored"}</Text></If>
      <FresnicaButton compact label="Toggle fixture lock" onPress={() => appLocked.set(!appLocked())} />
      <FresnicaButton compact label="Revoke fixture session" onPress={() => disconnectWcSession(topic)} />
      <WalletConnectSigningSheet entry={entry} />
    </View>
  );
}
mount(() => <Fixture />);
