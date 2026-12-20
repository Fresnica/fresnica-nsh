import { Clipboard, Image, Scroll, Text, View, WebView, computed, effect, signal, type WebViewRef } from "nsh";
import { BackHandler } from "nsh/mobile";
import { t } from "../i18n";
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
  dappIconCache,
  ensureDappIcon,
  fetchDappCatalog,
  grantDapp,
  inspectExternalXdr,
  network,
  recentDappUrls,
  recordRecentDapp,
  remoteDappIconsEnabled,
  revokeDapp,
  selectedWallet,
  shortAddress,
  signExternalXdr,
  signExternalXdrWithBiometrics,
  signSep53Message,
  signSep53WithBiometrics,
  statusBanner,
} from "../state/wallet";
import { QrScannerSheet } from "../ui/QrScannerSheet";
import {
  AppIcon,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  IconButton,
  ListRow,
  PrimaryTabHeader,
  SearchBar,
  SegmentedControl,
  SelectableChip,
  StateView,
  SubpageHeader,
} from "../ui/components";

const CURATED_LIST = [
  {
    id: "blend",
    name: "Blend",
    category: "defi",
    origin: "https://mainnet.blend.capital",
    description: "A universal liquidity protocol primitive",
    color: "#1B8A5A",
  },
  {
    id: "crossmesh",
    name: "Cross Mesh",
    category: "bridge",
    origin: "https://app.stellar.org",
    description: "Bridge native USDC across supported blockchains",
    color: "#2563EB",
  },
  {
    id: "soroswap",
    name: "Soroswap",
    category: "defi",
    origin: "https://app.soroswap.finance",
    description: "Decentralized token swap protocol on Soroban",
    color: "#6956C8",
  },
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

type DappTab = "discover" | "myApps" | "recent";

function DappIconTile(props: { name: string; color: string; iconUrl?: string }) {
  const cachedUri = () =>
    remoteDappIconsEnabled() && props.iconUrl ? dappIconCache()[props.iconUrl] : undefined;
  effect(() => {
    const url = props.iconUrl;
    if (remoteDappIconsEnabled() && url && !dappIconCache()[url]) {
      void Promise.resolve().then(() => ensureDappIcon(url));
    }
  });
  return (
    <If
      when={Boolean(cachedUri())}
      else={
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 12,
            backgroundColor: props.color,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ fontSize: 18, fontWeight: "700", color: "#FFFFFF" }}>
            {props.name.slice(0, 1).toUpperCase()}
          </Text>
        </View>
      }
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 12,
          backgroundColor: "#FFFFFF",
          borderWidth: 1,
          borderColor: appTheme().colors.separatorSubtle,
          padding: 3,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        <Image src={cachedUri() ?? ""} style={{ width: 38, height: 38, borderRadius: 9 }} />
      </View>
    </If>
  );
}

const autoLoadedNetworks = new Set<string>();

export function DappDiscoverScreen() {
  const segment = signal<DappTab>("discover");
  const query = signal("");
  const category = signal("All");
  const addOpen = signal(false);
  const scannerOpen = signal(false);
  const originInput = signal("https://app.stellar.org");
  const dirBusy = signal(false);
  const menuTarget = signal<{ name: string; origin: string } | null>(null);

  const handleLoadDirectory = async () => {
    dirBusy.set(true);
    try {
      const list = await fetchDappCatalog();
      statusBanner.set(`Loaded ${list.length} dApps`);
    } catch {
      statusBanner.set("Directory unavailable; showing default apps");
    } finally {
      dirBusy.set(false);
    }
  };

  effect(() => {
    const net = network();
    if (dappCatalog().length === 0 && !autoLoadedNetworks.has(net)) {
      autoLoadedNetworks.add(net);
      void Promise.resolve()
        .then(() => fetchDappCatalog())
        .catch(() => {
          // Offline fallback uses curated default list silently
        });
    }
  });

  const discoverItems = computed(() => {
    const live = dappCatalog().map((d) => ({
      id: d.id,
      name: d.name,
      category: d.category || "defi",
      origin: d.origin,
      description: d.description || d.origin.replace("https://", ""),
      color: "#0F7954",
      iconUrl: d.iconUrl ?? undefined,
    }));
    const source = live.length > 0
      ? live
      : CURATED_LIST.map((item) => ({ ...item, iconUrl: undefined as string | undefined }));
    const cat = category();
    const q = query().trim().toLowerCase();
    return source.filter((item) => {
      if (cat !== "All" && item.category.toLowerCase() !== cat.toLowerCase()) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.description.toLowerCase().includes(q)) return false;
      return true;
    });
  });

  const availableCategories = computed(() => {
    const live = dappCatalog();
    const cats = new Set<string>();
    const list = live.length > 0 ? live : CURATED_LIST;
    for (const item of list) {
      if (item.category?.trim()) cats.add(item.category.trim().toLowerCase());
    }
    return ["All", ...Array.from(cats).sort()];
  });

  const openApp = (origin: string) => {
    grantDapp(origin);
    void recordRecentDapp(origin);
    openDappInBrowser(origin);
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <PrimaryTabHeader
        title={t("dapps.title")}
        trailing={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            <IconButton
              icon="refreshCw"
              accessibilityLabel={t("common.refresh")}
              disabled={dirBusy()}
              onPress={() => void handleLoadDirectory()}
            />
            <IconButton
              icon="plus"
              accessibilityLabel={t("dapps.customUrl")}
              onPress={() => addOpen.set(true)}
            />
          </View>
        }
      />

      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 14 }}>
          <SegmentedControl<DappTab>
            options={[
              { id: "discover", label: t("dapps.discover") },
              { id: "myApps", label: t("dapps.myApps") },
              { id: "recent", label: t("dapps.recent") },
            ]}
            selected={segment()}
            onSelect={(id) => segment.set(id)}
          />

          <SearchBar
            value={query()}
            placeholder={t("dapps.search")}
            onChange={(v) => query.set(v)}
          />

          <If when={segment() === "discover"}>
            <View style={{ gap: 14 }}>
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Each of={availableCategories()} key={(c) => c}>
                  {(cat) => (
                    <SelectableChip
                      label={cat() === "All" ? t("common.all") : cat()}
                      selected={category() === cat()}
                      onPress={() => category.set(cat())}
                    />
                  )}
                </Each>
              </View>

              <GroupedCard>
                <Each of={discoverItems()} key={(item) => item.id}>
                  {(item) => (
                    <ListRow
                      leading={
                        <DappIconTile
                          name={item().name}
                          color={item().color}
                          iconUrl={item().iconUrl}
                        />
                      }
                      title={item().name}
                      subtitle={item().description}
                      trailing={
                        <IconButton
                          icon="ellipsis"
                          size={19}
                          color={appTheme().colors.textSecondary}
                          accessibilityLabel={`More for ${item().name}`}
                          onPress={() => menuTarget.set({ name: item().name, origin: item().origin })}
                        />
                      }
                      onPress={() => openApp(item().origin)}
                    />
                  )}
                </Each>
              </GroupedCard>
            </View>
          </If>

          <If when={segment() === "myApps"}>
            <If
              when={dappGrants().length > 0}
              else={
                <StateView
                  icon="link2"
                  title={t("dapps.emptyMyApps")}
                  message="Tap + to connect an HTTPS dApp origin."
                />
              }
            >
              <GroupedCard>
                <Each of={dappGrants()} key={(g) => `${g.walletName}:${g.origin}`}>
                  {(grant) => (
                    <ListRow
                      title={grant().origin.replace("https://", "")}
                      subtitle={grant().scopes.join(", ")}
                      trailing={
                        <IconButton
                          icon="ellipsis"
                          size={19}
                          color={appTheme().colors.textSecondary}
                          accessibilityLabel={`More for ${grant().origin}`}
                          onPress={() =>
                            menuTarget.set({
                              name: grant().origin.replace("https://", ""),
                              origin: grant().origin,
                            })
                          }
                        />
                      }
                      onPress={() => openApp(grant().origin)}
                    />
                  )}
                </Each>
              </GroupedCard>
            </If>
          </If>

          <If when={segment() === "recent"}>
            <If
              when={recentDappUrls().length > 0}
              else={
                <StateView
                  icon="clock"
                  title={t("dapps.emptyRecent")}
                  message="Apps you open will appear here for quick access."
                />
              }
            >
              <GroupedCard>
                <Each of={recentDappUrls()} key={(u) => u}>
                  {(url) => (
                    <ListRow
                      title={url().replace("https://", "")}
                      subtitle={url()}
                      navigation={true}
                      onPress={() => openApp(url())}
                    />
                  )}
                </Each>
              </GroupedCard>
            </If>
          </If>
        </View>
      </Scroll>

      {/* Add / Grant custom HTTPS origin Sheet */}
      <BottomSheet open={addOpen()} title={t("dapps.customUrl")} onClose={() => addOpen.set(false)}>
        <FieldInput
          label="HTTPS origin"
          placeholder="https://app.stellar.org"
          value={originInput()}
          onChange={(v) => originInput.set(v)}
        />
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <FresnicaButton
              label={t("dapps.grantOrigin")}
              onPress={() => {
                if (grantDapp(originInput())) addOpen.set(false);
              }}
            />
          </View>
          <View style={{ flex: 1 }}>
            <FresnicaButton
              label={t("common.scanQr")}
              variant="secondary"
              icon="scanLine"
              onPress={() => {
                addOpen.set(false);
                scannerOpen.set(true);
              }}
            />
          </View>
        </View>
      </BottomSheet>

      {/* dApp item quick menu Sheet */}
      <BottomSheet
        open={menuTarget() !== null}
        title={menuTarget()?.name ?? t("dapps.manage")}
        onClose={() => menuTarget.set(null)}
      >
        <If when={menuTarget()}>
          {(target) => (
            <View style={{ gap: 10 }}>
              <FresnicaButton
                label={t("common.open")}
                onPress={() => {
                  const orig = target().origin;
                  menuTarget.set(null);
                  openApp(orig);
                }}
              />
              <FresnicaButton
                label={t("common.copy")}
                variant="secondary"
                icon="copy"
                onPress={() => {
                  void Clipboard.writeText(target().origin);
                  statusBanner.set("Copied dApp URL");
                  menuTarget.set(null);
                }}
              />
              <FresnicaButton
                label={t("dapps.disconnect")}
                variant="danger"
                onPress={() => {
                  revokeDapp(target().origin);
                  menuTarget.set(null);
                }}
              />
            </View>
          )}
        </If>
      </BottomSheet>

      <QrScannerSheet
        open={scannerOpen()}
        title="Scan dApp QR"
        onClose={() => scannerOpen.set(false)}
        onDecoded={(raw) => {
          if (raw.startsWith("https://")) {
            originInput.set(raw);
            grantDapp(raw);
          } else {
            statusBanner.set("Scanned non-HTTPS QR value");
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
