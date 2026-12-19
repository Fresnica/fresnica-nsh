import { Text, View, WebView, signal, type WebViewRef } from "nsh";
import {
  appTheme,
  canUseBiometricTxSigning,
  dappCatalog,
  dappGrants,
  fetchDappCatalog,
  grantDapp,
  inspectExternalXdr,
  network,
  revokeDapp,
  selectedWallet,
  shortAddress,
  signExternalXdr,
  signExternalXdrWithBiometrics,
  signSep53Message,
  signSep53WithBiometrics,
} from "../state/wallet";
import {
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ListRow,
  SectionTitle,
  SelectableChip,
  StateView,
} from "../ui/components";

const CURATED_DAPPS = [
  "https://app.stellar.org",
  "https://stellar.expert",
  "https://soroswap.finance",
];

const BRIDGE_JS = `
(function() {
  if (window.fresnica) return;
  const pending = new Map();
  let seq = 1;
  window.__fresnicaReply = function(id, ok, payload) {
    const entry = pending.get(String(id));
    if (!entry) return;
    pending.delete(String(id));
    if (ok) entry.resolve(payload);
    else entry.reject(new Error(String(payload || "Request rejected")));
  };
  function sendReq(method, extra) {
    const id = String(seq++);
    return new Promise(function(resolve, reject) {
      pending.set(id, { resolve, reject });
      window.nsh && window.nsh.postMessage(JSON.stringify(Object.assign({ id: id, method: method }, extra || {})));
    });
  }
  window.fresnica = {
    request: function(payload) {
      return sendReq(payload.method, { message: payload.message || "", xdr: payload.xdr || "" });
    }
  };
  window.freighterApi = {
    isConnected: function() { return sendReq("isConnected"); },
    getPublicKey: function() { return sendReq("getPublicKey"); },
    getAddress: function() { return sendReq("getAddress"); },
    getNetwork: function() { return sendReq("getNetwork"); },
    signMessage: function(message) { return sendReq("signMessage", { message: String(message || "") }); },
    signTransaction: function(xdr) { return sendReq("signTransaction", { xdr: String(xdr || "") }); }
  };
})();
true;
`;

interface PendingRequest {
  id: string;
  origin: string;
  method: "getPublicKey" | "getAddress" | "signMessage" | "signTransaction";
  message: string;
  xdr: string;
  decodedSummary?: string;
}

export function DappScreen() {
  const originInput = signal("https://app.stellar.org");
  const openedOrigin = signal<string | null>(null);
  const pendingReq = signal<PendingRequest | null>(null);
  const dappPasscode = signal("");
  const bridgeMessage = signal<string | null>(null);
  const dirBusy = signal(false);
  let webViewRef: WebViewRef | null = null;

  const isGranted = (origin: string): boolean =>
    dappGrants().some((g) => g.origin.toLowerCase() === origin.toLowerCase());

  const replyToPage = (id: string, ok: boolean, payload: unknown) => {
    const js = `window.__fresnicaReply && window.__fresnicaReply(${JSON.stringify(id)}, ${ok ? "true" : "false"}, ${JSON.stringify(payload)});`;
    webViewRef?.injectJavaScript(js);
  };

  const handleLoadDirectory = async () => {
    bridgeMessage.set(null);
    dirBusy.set(true);
    try {
      const list = await fetchDappCatalog();
      bridgeMessage.set(`Loaded ${list.length} dApps from dapp.fchain.io`);
    } catch (err) {
      bridgeMessage.set(`Directory offline (using curated defaults): ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      dirBusy.set(false);
    }
  };

  const handleWebViewMessage = (raw: string) => {
    const active = openedOrigin();
    if (!active || !isGranted(active)) return;
    try {
      const msg = JSON.parse(raw) as { id?: string; method?: string; message?: string; xdr?: string };
      if (!msg.id || !msg.method) return;
      if (msg.method === "isConnected") {
        replyToPage(msg.id, true, { isConnected: Boolean(selectedWallet()) });
        return;
      }
      if (msg.method === "getNetwork") {
        replyToPage(msg.id, true, {
          network: network() === "mainnet" ? "PUBLIC" : "TESTNET",
          networkPassphrase:
            network() === "mainnet"
              ? "Public Global Stellar Network ; September 2015"
              : "Test SDF Network ; September 2015",
        });
        return;
      }
      if (
        msg.method !== "getPublicKey" &&
        msg.method !== "getAddress" &&
        msg.method !== "signMessage" &&
        msg.method !== "signTransaction"
      ) {
        replyToPage(msg.id, false, `Unsupported method: ${msg.method}`);
        return;
      }
      let decodedSummary: string | undefined;
      if (msg.method === "signTransaction") {
        const rev = inspectExternalXdr(msg.xdr ?? "");
        decodedSummary = `${rev.operations.join(", ")} (fee ${rev.feeStroops} stroops, seq ${rev.sequence})`;
      }
      pendingReq.set({
        id: msg.id,
        origin: active,
        method: msg.method,
        message: msg.message ?? "",
        xdr: msg.xdr ?? "",
        decodedSummary,
      });
      bridgeMessage.set(null);
    } catch (err) {
      bridgeMessage.set(
        `Rejected invalid dApp request: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleApprovePending = () => {
    const req = pendingReq();
    const w = selectedWallet();
    if (!req || !w) return;
    if (req.method === "getPublicKey" || req.method === "getAddress") {
      replyToPage(
        req.id,
        true,
        req.method === "getAddress" ? { address: w.address } : w.address,
      );
      bridgeMessage.set(`Shared ${shortAddress(w.address)} with ${req.origin}`);
      pendingReq.set(null);
      return;
    }
    try {
      if (req.method === "signTransaction") {
        const signedXdr = signExternalXdr(
          req.xdr,
          dappPasscode(),
          req.decodedSummary ?? req.origin,
        );
        replyToPage(req.id, true, { signedTxXdr: signedXdr, signerAddress: w.address });
        bridgeMessage.set(`Signed tx for ${req.origin}: ${signedXdr.slice(0, 32)}...`);
      } else {
        const res = signSep53Message(req.message, dappPasscode());
        replyToPage(req.id, true, {
          signedMessage: res.signature,
          signerAddress: res.signerPublicKey,
        });
        bridgeMessage.set(`Signed SEP-53 message for ${req.origin}: ${res.signature}`);
      }
      dappPasscode.set("");
      pendingReq.set(null);
    } catch (err) {
      dappPasscode.set("");
      const errMsg = err instanceof Error ? err.message : String(err);
      replyToPage(req.id, false, errMsg);
      bridgeMessage.set(errMsg);
    }
  };

  const handleApprovePendingBio = async () => {
    const req = pendingReq();
    const w = selectedWallet();
    if (!req || !w) return;
    try {
      if (req.method === "signTransaction") {
        const signedXdr = await signExternalXdrWithBiometrics(
          req.xdr,
          req.decodedSummary ?? req.origin,
        );
        replyToPage(req.id, true, { signedTxXdr: signedXdr, signerAddress: w.address });
        bridgeMessage.set(`Biometrically signed tx for ${req.origin}`);
      } else if (req.method === "signMessage") {
        const res = await signSep53WithBiometrics(req.message);
        replyToPage(req.id, true, {
          signedMessage: res.signature,
          signerAddress: res.signerPublicKey,
        });
        bridgeMessage.set(`Biometrically signed SEP-53 message for ${req.origin}`);
      }
      pendingReq.set(null);
    } catch (err) {
      // Keep pendingReq open on biometric cancellation so user can retry or fall back to passcode (PR #341).
      bridgeMessage.set(
        `Biometric approval cancelled — retry or use passcode (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <FresnicaCard gap={10}>
        <SectionTitle
          eyebrow="Origin Isolation · Freighter Bridge"
          title="Controlled dApp Browser"
          subtitle={
            selectedWallet()
              ? `Exact HTTPS origin isolation for ${selectedWallet()!.name} (${shortAddress(selectedWallet()!.address)})`
              : "Select or create a wallet first"
          }
        />

        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
          <Each of={CURATED_DAPPS} key={(u) => u}>
            {(url) => (
              <SelectableChip
                label={url().replace("https://", "")}
                selected={originInput() === url()}
                onPress={() => originInput.set(url())}
              />
            )}
          </Each>
          <FresnicaButton
            label={dirBusy() ? "Loading..." : "Refresh directory"}
            variant="secondary"
            compact={true}
            onPress={() => void handleLoadDirectory()}
          />
        </View>

        <If when={dappCatalog().length > 0}>
          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
              Live fchain Directory
            </Text>
            <Each of={dappCatalog().slice(0, 6)} key={(d) => d.id}>
              {(item) => (
                <ListRow
                  title={item().name}
                  subtitle={`${item().category} · ${item().origin}`}
                  actionButton={
                    <FresnicaButton
                      label="Use"
                      variant="secondary"
                      compact={true}
                      onPress={() => originInput.set(item().origin)}
                    />
                  }
                />
              )}
            </Each>
          </View>
        </If>

        <FieldInput
          label="dApp HTTPS origin"
          placeholder="https://example.com"
          value={originInput()}
          onChange={(v) => originInput.set(v)}
        />
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <FresnicaButton label="Grant origin" compact={true} onPress={() => grantDapp(originInput())} />
          <If when={openedOrigin()}>
            <FresnicaButton label="Close browser" variant="secondary" compact={true} onPress={() => openedOrigin.set(null)} />
          </If>
        </View>
      </FresnicaCard>

      <If when={pendingReq()}>
        {(req) => (
          <FresnicaCard gap={8}>
            <SectionTitle title={`Approve ${req().method}?`} subtitle={`Origin: ${req().origin}`} />
            <If when={req().method === "signMessage" || req().method === "signTransaction"}>
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                  {req().method === "signTransaction"
                    ? `Decoded Rust XDR: ${req().decodedSummary ?? ""}`
                    : `Message: ${req().message}`}
                </Text>
                <FieldInput
                  label="dApp signing passcode"
                  placeholder="Enter wallet passcode"
                  value={dappPasscode()}
                  masked={true}
                  onChange={(v) => dappPasscode.set(v)}
                />
              </View>
            </If>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <FresnicaButton label="Approve request" compact={true} onPress={handleApprovePending} />
              <If when={canUseBiometricTxSigning() && (req().method === "signMessage" || req().method === "signTransaction")}>
                <FresnicaButton label="Approve with Biometrics" variant="secondary" compact={true} onPress={() => void handleApprovePendingBio()} />
              </If>
              <FresnicaButton
                label="Reject"
                variant="secondary"
                compact={true}
                onPress={() => {
                  replyToPage(req().id, false, "User rejected request");
                  bridgeMessage.set(`Rejected ${req().method} from ${req().origin}`);
                  pendingReq.set(null);
                }}
              />
            </View>
          </FresnicaCard>
        )}
      </If>

      <If when={bridgeMessage()}>
        {(msg) => (
          <FresnicaCard>
            <Text style={{ color: appTheme().colors.incoming, fontSize: 12 }}>{msg()}</Text>
          </FresnicaCard>
        )}
      </If>

      <If when={openedOrigin()}>
        {(origin) => (
          <If when={isGranted(origin())}>
            <FresnicaCard gap={8}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary, flex: 1 }}>
                  {`Isolated WebView · ${origin()}`}
                </Text>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <FresnicaButton label="Back" variant="secondary" compact={true} onPress={() => webViewRef?.goBack()} />
                  <FresnicaButton label="Reload" variant="secondary" compact={true} onPress={() => webViewRef?.reload()} />
                  <FresnicaButton
                    label="Disconnect"
                    variant="danger"
                    compact={true}
                    onPress={() => {
                      revokeDapp(origin());
                      if (pendingReq()?.origin === origin()) pendingReq.set(null);
                      openedOrigin.set(null);
                      bridgeMessage.set(`Disconnected ${origin()}`);
                    }}
                  />
                </View>
              </View>
              <WebView
                ref={(node) => { webViewRef = node; }}
                src={origin()}
                allowOrigin={origin()}
                incognito={true}
                injectedJavaScriptBeforeContentLoaded={BRIDGE_JS}
                onMessage={(e) => handleWebViewMessage(e.data)}
                onError={(e) => bridgeMessage.set(`WebView error (${e.code ?? "err"}): ${e.message}`)}
                style={{ height: 320, borderRadius: 8 }}
              />
            </FresnicaCard>
          </If>
        )}
      </If>

      <FresnicaCard gap={8}>
        <SectionTitle title="Connected dApps (redb)" />
        <If
          when={dappGrants().length > 0}
          else={
            <StateView title="No connected dApps" message="No granted dApp origins for this wallet." />
          }
        >
          <Each of={dappGrants()} key={(g) => `${g.walletName}:${g.origin}`}>
            {(grant) => (
              <ListRow
                title={grant().origin}
                subtitle={grant().scopes.join(", ")}
                actionButton={
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <FresnicaButton label="Open" variant="secondary" compact={true} onPress={() => openedOrigin.set(grant().origin)} />
                    <FresnicaButton
                      label="Revoke"
                      variant="danger"
                      compact={true}
                      onPress={() => {
                        if (openedOrigin() === grant().origin) openedOrigin.set(null);
                        revokeDapp(grant().origin);
                      }}
                    />
                  </View>
                }
              />
            )}
          </Each>
        </If>
      </FresnicaCard>
    </View>
  );
}
