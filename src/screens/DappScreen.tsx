import { Text, View, WebView, signal } from "nsh";
import {
  appTheme,
  dappGrants,
  grantDapp,
  inspectExternalXdr,
  revokeDapp,
  selectedWallet,
  shortAddress,
  signExternalXdr,
  signSep53Message,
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
  window.fresnica = {
    request: function(payload) {
      const id = String(seq++);
      return new Promise(function(resolve, reject) {
        pending.set(id, { resolve, reject });
        window.nsh && window.nsh.postMessage(JSON.stringify({
          id: id,
          method: payload.method,
          message: payload.message || "",
          xdr: payload.xdr || ""
        }));
      });
    }
  };
})();
true;
`;

interface PendingRequest {
  id: string;
  origin: string;
  method: "getPublicKey" | "signMessage" | "signTransaction";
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

  const isGranted = (origin: string): boolean =>
    dappGrants().some((g) => g.origin.toLowerCase() === origin.toLowerCase());

  const handleGrant = () => {
    grantDapp(originInput());
  };

  const handleWebViewMessage = (raw: string) => {
    const active = openedOrigin();
    if (!active || !isGranted(active)) return;
    try {
      const msg = JSON.parse(raw) as { id?: string; method?: string; message?: string; xdr?: string };
      if (
        !msg.id ||
        (msg.method !== "getPublicKey" &&
          msg.method !== "signMessage" &&
          msg.method !== "signTransaction")
      ) {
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
    if (req.method === "getPublicKey") {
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
        bridgeMessage.set(`Signed tx for ${req.origin}: ${signedXdr.slice(0, 32)}...`);
      } else {
        const res = signSep53Message(req.message, dappPasscode());
        bridgeMessage.set(`Signed SEP-53 message for ${req.origin}: ${res.signature}`);
      }
      dappPasscode.set("");
      pendingReq.set(null);
    } catch (err) {
      dappPasscode.set("");
      bridgeMessage.set(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <FresnicaCard gap={10}>
        <SectionTitle
          eyebrow="Origin Isolation"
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
        </View>

        <FieldInput
          label="dApp HTTPS origin"
          placeholder="https://example.com"
          value={originInput()}
          onChange={(v) => originInput.set(v)}
        />
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <FresnicaButton label="Grant origin" compact={true} onPress={handleGrant} />
          <If when={openedOrigin()}>
            <FresnicaButton
              label="Close browser"
              variant="secondary"
              compact={true}
              onPress={() => openedOrigin.set(null)}
            />
          </If>
        </View>
      </FresnicaCard>

      <If when={pendingReq()}>
        {(req) => (
          <FresnicaCard gap={8}>
            <SectionTitle
              title={`Approve ${req().method}?`}
              subtitle={`Origin: ${req().origin}`}
            />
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
            <View style={{ flexDirection: "row", gap: 8 }}>
              <FresnicaButton label="Approve request" compact={true} onPress={handleApprovePending} />
              <FresnicaButton
                label="Reject"
                variant="secondary"
                compact={true}
                onPress={() => {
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
              <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                {`Isolated NSH WebView · ${origin()}`}
              </Text>
              <WebView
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
            <StateView
              title="No connected dApps"
              message="No granted dApp origins for this wallet."
            />
          }
        >
          <Each of={dappGrants()} key={(g) => `${g.walletName}:${g.origin}`}>
            {(grant) => (
              <ListRow
                title={grant().origin}
                subtitle={grant().scopes.join(", ")}
                actionButton={
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <FresnicaButton
                      label="Open"
                      variant="secondary"
                      compact={true}
                      onPress={() => openedOrigin.set(grant().origin)}
                    />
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
