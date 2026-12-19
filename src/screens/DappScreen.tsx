import { Text, View, WebView, effect, signal, type WebViewRef } from "nsh";
import { BackHandler } from "nsh/mobile";
import {
  activeDappUrl,
  dappsStack,
  openDappInBrowser,
} from "../state/navigation";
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
import { QrScannerSheet } from "../ui/QrScannerSheet";
import {
  BottomSheet,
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

export function DappDiscoverScreen() {
  const originInput = signal("https://app.stellar.org");
  const scannerOpen = signal(false);
  const dirBusy = signal(false);
  const msg = signal<string | null>(null);

  const handleLoadDirectory = async () => {
    msg.set(null);
    dirBusy.set(true);
    try {
      const list = await fetchDappCatalog();
      msg.set(`Loaded ${list.length} dApps from dapp.fchain.io`);
    } catch (err) {
      msg.set(`Directory offline (using curated defaults): ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      dirBusy.set(false);
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={{ ...appTheme().typography.title, color: appTheme().colors.textPrimary }}>
          dApps
        </Text>
        <FresnicaButton label="Scan QR" variant="secondary" compact={true} onPress={() => scannerOpen.set(true)} />
      </View>

      <FresnicaCard gap={10}>
        <SectionTitle
          eyebrow="Origin Isolation · Freighter Bridge"
          title="Connect HTTPS dApp"
          subtitle={
            selectedWallet()
              ? `Active wallet: ${selectedWallet()!.name} (${shortAddress(selectedWallet()!.address)})`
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
        <FieldInput
          label="dApp HTTPS origin"
          placeholder="https://example.com"
          value={originInput()}
          onChange={(v) => originInput.set(v)}
        />
        <FresnicaButton label="Grant origin" compact={true} onPress={() => grantDapp(originInput())} />
        <If when={msg()}>
          {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{m()}</Text>}
        </If>
      </FresnicaCard>

      <If when={dappCatalog().length > 0}>
        <FresnicaCard gap={6}>
          <SectionTitle title="fchain Directory" subtitle="Live curated ecosystem apps" />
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
        </FresnicaCard>
      </If>

      <FresnicaCard gap={8}>
        <SectionTitle title="Connected dApps (redb)" />
        <If
          when={dappGrants().length > 0}
          else={<StateView title="No connected dApps" message="No granted dApp origins for this wallet." />}
        >
          <Each of={dappGrants()} key={(g) => `${g.walletName}:${g.origin}`}>
            {(grant) => (
              <ListRow
                title={grant().origin}
                subtitle={grant().scopes.join(", ")}
                actionButton={
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <FresnicaButton label="Open" variant="secondary" compact={true} onPress={() => openDappInBrowser(grant().origin)} />
                    <FresnicaButton label="Revoke" variant="danger" compact={true} onPress={() => revokeDapp(grant().origin)} />
                  </View>
                }
              />
            )}
          </Each>
        </If>
      </FresnicaCard>

      <QrScannerSheet
        open={scannerOpen()}
        title="Scan dApp QR"
        onClose={() => scannerOpen.set(false)}
        onDecoded={(raw) => {
          if (raw.startsWith("https://")) {
            originInput.set(raw);
          } else {
            msg.set(`Scanned non-HTTPS value: ${raw}`);
          }
        }}
      />
    </View>
  );
}

export function DappBrowserScreen() {
  const pendingReq = signal<PendingRequest | null>(null);
  const dappPasscode = signal("");
  const bridgeMessage = signal<string | null>(null);
  let webViewRef: WebViewRef | null = null;

  const isGranted = (origin: string): boolean =>
    dappGrants().some((g) => g.origin.toLowerCase() === origin.toLowerCase());

  const replyToPage = (id: string, ok: boolean, payload: unknown) => {
    const js = `window.__fresnicaReply && window.__fresnicaReply(${JSON.stringify(id)}, ${ok ? "true" : "false"}, ${JSON.stringify(payload)});`;
    webViewRef?.injectJavaScript(js);
  };

  effect(() => {
    try {
      return BackHandler.on("press", () => {
        if (pendingReq()) {
          pendingReq.set(null);
          return true;
        }
        if (webViewRef) {
          webViewRef.goBack();
          return true;
        }
        dappsStack.pop();
        return true;
      });
    } catch {
      // Headless/non-Android fallback
      return undefined;
    }
  });

  const handleWebViewMessage = (raw: string) => {
    const active = activeDappUrl();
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
      bridgeMessage.set(`Rejected invalid dApp request: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleApprovePending = () => {
    const req = pendingReq();
    const w = selectedWallet();
    if (!req || !w) return;
    if (req.method === "getPublicKey" || req.method === "getAddress") {
      replyToPage(req.id, true, req.method === "getAddress" ? { address: w.address } : w.address);
      bridgeMessage.set(`Shared ${shortAddress(w.address)} with ${req.origin}`);
      pendingReq.set(null);
      return;
    }
    try {
      if (req.method === "signTransaction") {
        const signedXdr = signExternalXdr(req.xdr, dappPasscode(), req.decodedSummary ?? req.origin);
        replyToPage(req.id, true, { signedTxXdr: signedXdr, signerAddress: w.address });
        bridgeMessage.set(`Signed tx for ${req.origin}`);
      } else {
        const res = signSep53Message(req.message, dappPasscode());
        replyToPage(req.id, true, { signedMessage: res.signature, signerAddress: res.signerPublicKey });
        bridgeMessage.set(`Signed SEP-53 message for ${req.origin}`);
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
        const signedXdr = await signExternalXdrWithBiometrics(req.xdr, req.decodedSummary ?? req.origin);
        replyToPage(req.id, true, { signedTxXdr: signedXdr, signerAddress: w.address });
        bridgeMessage.set(`Biometrically signed tx for ${req.origin}`);
      } else if (req.method === "signMessage") {
        const res = await signSep53WithBiometrics(req.message);
        replyToPage(req.id, true, { signedMessage: res.signature, signerAddress: res.signerPublicKey });
        bridgeMessage.set(`Biometrically signed SEP-53 message for ${req.origin}`);
      }
      pendingReq.set(null);
    } catch (err) {
      bridgeMessage.set(
        `Biometric approval cancelled — retry or use passcode (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  };

  return (
    <View style={{ flex: 1, gap: 6, padding: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <FresnicaButton label="Close" variant="ghost" compact={true} onPress={() => dappsStack.pop()} />
        <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textPrimary, flex: 1 }}>
          {activeDappUrl() ?? ""}
        </Text>
        <FresnicaButton label="Back" variant="secondary" compact={true} onPress={() => webViewRef?.goBack()} />
        <FresnicaButton label="Reload" variant="secondary" compact={true} onPress={() => webViewRef?.reload()} />
        <FresnicaButton
          label="Disconnect"
          variant="danger"
          compact={true}
          onPress={() => {
            const origin = activeDappUrl();
            if (origin) revokeDapp(origin);
            pendingReq.set(null);
            dappsStack.pop();
          }}
        />
      </View>

      <If when={bridgeMessage()}>
        {(msg) => <Text style={{ color: appTheme().colors.incoming, fontSize: 12 }}>{msg()}</Text>}
      </If>

      <If when={activeDappUrl()}>
        {(origin) => (
          <If when={isGranted(origin())}>
            <WebView
              ref={(node) => { webViewRef = node; }}
              src={origin()}
              allowOrigin={origin()}
              incognito={true}
              injectedJavaScriptBeforeContentLoaded={BRIDGE_JS}
              onMessage={(e) => handleWebViewMessage(e.data)}
              onError={(e) => bridgeMessage.set(`WebView error (${e.code ?? "err"}): ${e.message}`)}
              style={{ flex: 1, minHeight: 460, borderRadius: 8 }}
            />
          </If>
        )}
      </If>

      <BottomSheet
        open={pendingReq() !== null}
        title={pendingReq() ? `Approve ${pendingReq()!.method}?` : "Approve Request"}
        onClose={() => {
          const req = pendingReq();
          if (req) replyToPage(req.id, false, "User rejected request");
          pendingReq.set(null);
        }}
      >
        <If when={pendingReq()}>
          {(req) => (
            <View style={{ gap: 10 }}>
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                {`Origin: ${req().origin}`}
              </Text>
              <If when={req().method === "signMessage" || req().method === "signTransaction"}>
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 12, color: appTheme().colors.textPrimary }}>
                    {req().method === "signTransaction"
                      ? `Decoded Rust XDR: ${req().decodedSummary ?? ""}`
                      : `Message: ${req().message}`}
                  </Text>
                  <FieldInput label="dApp signing passcode" placeholder="Enter wallet passcode" value={dappPasscode()} masked={true} onChange={(v) => dappPasscode.set(v)} />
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
            </View>
          )}
        </If>
      </BottomSheet>
    </View>
  );
}
