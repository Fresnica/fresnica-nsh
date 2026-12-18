import { Text, View, WebView, signal } from "nsh";
import { FresnicaTx } from "fresnica/native";
import { Card, FieldInput, PrimaryButton, SecondaryButton, SectionTitle } from "../components/Ui";
import { networkPassphrase } from "../horizon";
import {
  dappGrants,
  grantDapp,
  network,
  palette,
  revokeDapp,
  selectedAccount,
  shortAddress,
  signAndJournalMessage,
  signAndSubmitTestnetXdr,
} from "../state/wallet";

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
        const rev = JSON.parse(
          FresnicaTx.inspectTransactionXdr(msg.xdr ?? "", networkPassphrase(network())),
        ) as { feeStroops: number; operations: Array<{ summary: string }> };
        decodedSummary = `${rev.operations.map((o) => o.summary).join("; ")} (fee ${rev.feeStroops} stroops)`;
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

  const handleApprovePending = async () => {
    const req = pendingReq();
    const acct = selectedAccount();
    if (!req || !acct) return;
    if (req.method === "getPublicKey") {
      bridgeMessage.set(`Shared ${shortAddress(acct.address)} with ${req.origin}`);
      pendingReq.set(null);
      return;
    }
    if (req.method === "signTransaction") {
      const res = await signAndSubmitTestnetXdr(
        req.xdr,
        dappPasscode(),
        "dapp-tx",
        req.decodedSummary ?? req.origin,
        false,
      );
      if (!res.ok) {
        bridgeMessage.set(res.error ?? "Transaction rejected");
        return;
      }
      bridgeMessage.set(`Signed tx for ${req.origin}: ${res.signedXdr?.slice(0, 32)}...`);
      dappPasscode.set("");
      pendingReq.set(null);
      return;
    }
    const res = signAndJournalMessage(req.message, dappPasscode(), "dapp-sep53");
    if (!res.ok) {
      bridgeMessage.set(res.error ?? "Signature rejected");
      return;
    }
    bridgeMessage.set(`Signed SEP-53 message for ${req.origin}: ${res.signature}`);
    dappPasscode.set("");
    pendingReq.set(null);
  };

  return (
    <View style={{ gap: 14 }}>
      <Card gap={10}>
        <SectionTitle
          title="Controlled dApp Browser"
          subtitle={
            selectedAccount()
              ? `Exact HTTPS origin isolation for ${shortAddress(selectedAccount()!.address)}`
              : "Select or create an account first"
          }
        />
        <FieldInput
          label="dApp HTTPS origin"
          placeholder="https://example.com"
          value={originInput()}
          onChange={(v) => originInput.set(v)}
        />
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <PrimaryButton label="Grant origin" onPress={handleGrant} />
          <If when={openedOrigin()}>
            <SecondaryButton label="Close browser" onPress={() => openedOrigin.set(null)} />
          </If>
        </View>
      </Card>

      <If when={pendingReq()}>
        {(req) => (
          <Card gap={8}>
            <SectionTitle
              title={`Approve ${req().method}?`}
              subtitle={`Origin: ${req().origin}`}
            />
            <If when={req().method === "signMessage" || req().method === "signTransaction"}>
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: 12, color: palette().contentBody }}>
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
              <PrimaryButton label="Approve request" onPress={() => void handleApprovePending()} />
              <SecondaryButton
                label="Reject"
                onPress={() => {
                  bridgeMessage.set(`Rejected ${req().method} from ${req().origin}`);
                  pendingReq.set(null);
                }}
              />
            </View>
          </Card>
        )}
      </If>

      <If when={bridgeMessage()}>
        {(msg) => (
          <Card>
            <Text style={{ color: palette().accentBlue, fontSize: 12 }}>{msg()}</Text>
          </Card>
        )}
      </If>

      <If when={openedOrigin()}>
        {(origin) => (
          <If when={isGranted(origin())}>
            <Card gap={8}>
              <Text style={{ fontSize: 12, fontWeight: "600", color: palette().contentSecondary }}>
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
            </Card>
          </If>
        )}
      </If>

      <Card gap={8}>
        <SectionTitle title="Connected dApps (redb)" />
        <If
          when={dappGrants().length > 0}
          else={
            <Text style={{ fontSize: 13, color: palette().contentMuted }}>
              No granted dApp origins for this account.
            </Text>
          }
        >
          <Each of={dappGrants()} key={(g) => `${g.accountId}:${g.origin}`}>
            {(grant) => (
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  borderTopWidth: 1,
                  borderColor: palette().border,
                  paddingTop: 8,
                  gap: 8,
                }}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontWeight: "600", color: palette().contentPrimary }}>
                    {grant().origin}
                  </Text>
                  <Text style={{ fontSize: 11, color: palette().contentSecondary }}>
                    {grant().scopes.join(", ")}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <SecondaryButton
                    label="Open"
                    onPress={() => openedOrigin.set(grant().origin)}
                  />
                  <SecondaryButton
                    label="Revoke"
                    danger={true}
                    onPress={() => {
                      if (openedOrigin() === grant().origin) openedOrigin.set(null);
                      revokeDapp(grant().origin);
                    }}
                  />
                </View>
              </View>
            )}
          </Each>
        </If>
      </Card>
    </View>
  );
}
