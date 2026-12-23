import {
  Clipboard,
  Image,
  Scroll,
  Text,
  View,
  WebView,
  cleanup,
  computed,
  effect,
  lifecycle,
  signal,
  type WebViewNavigation,
  type WebViewRef,
} from "nsh";
import { Share } from "nsh-extra";
import { BackHandler } from "nsh/mobile";
import { t } from "../i18n";
import { pendingWcPairUri } from "../state/deepLink";
import { WALLET_CONNECT_ENABLED, isWalletConnectUri } from "../core/walletConnectPolicy";
import { createDappBackNavigation } from "../core/dappBackNavigation";
import { createDappSigningLifetime } from "../core/dappSigningLifetime";
import {
  DAPP_BROWSER_BACKGROUND_SAMPLE,
  dappBrowserNetworkDot,
  readDappBrowserChrome,
  type DappBrowserChrome,
} from "../core/dappBrowserChrome";
import {
  approveWcProposal,
  pairWalletConnectUri,
  rejectWcProposal,
  respondWcSignRequest,
  wcApproving,
  wcConnecting,
  wcPendingProposal,
  wcPendingSign,
} from "../state/walletConnect";
import {
  buildBridgeReplyJs,
  buildNshFreighterInjectionScript,
  extractStrictHttpsOrigin,
  normalizeDappLaunchUrl,
} from "../core/dappBridgeScript";
import { bytesToHex, fromBase64 } from "../core/ref/bytes";
import {
  createFreighterSession,
  type BridgeDecision,
  type BridgeResponse,
  type DappPublicSelection,
} from "../core/ref/freighterSession";
import { NETWORKS } from "../core/ref/networkPreferences";
import {
  activeDappUrl,
  FEX_BROWSER_URL,
  activeTab,
  dappsStack,
  fexReturnTab,
  openDappInBrowser,
} from "../state/navigation";
import {
  activeHorizonUrl,
  appLocked,
  appTheme,
  canUseBiometricTxSigning,
  dappCatalog,
  dappGrants,
  dappIconCache,
  clearRecentDappUrls,
  ensureDappIcon,
  favoriteDappUrls,
  fetchDappCatalog,
  toggleFavoriteDappUrl,
  grantDapp,
  inspectAuthEntryXdr,
  inspectExternalXdr,
  prepareAuthEntryReview,
  prepareDappTxReview,
  preflightDappTx,
  signReviewedAuthEntry,
  signReviewedAuthEntryWithBiometrics,
  signReviewedExternalXdr,
  signReviewedExternalXdrWithBiometrics,
  type DappTxReviewPacket,
  isDappOriginGranted,
  network,
  recentDappUrls,
  recordRecentDapp,
  remoteDappIconsEnabled,
  revokeDapp,
  selectWallet,
  selectedWallet,
  shortAddress,
  signExternalXdr,
  signAuthEntry,
  signAuthEntryWithBiometrics,
  signExternalXdrWithBiometrics,
  signSep53Message,
  signSep53WithBiometrics,
  statusBanner,
  visibleWallets,
  walletDisplayName,
} from "../state/wallet";
import { QrScannerSheet } from "../ui/QrScannerSheet";
import {
  AccountAvatar,
  AppIcon,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  GroupedCard,
  IconButton,
  ListRow,
  PrimaryTabHeader,
  ReviewDetails,
  SearchBar,
  SegmentedControl,
  SelectableChip,
  StateView,
} from "../ui/components";

interface CuratedDappMeta {
  id: string;
  name: string;
  category: string;
  origin: string;
  url: string;
  description: string;
  color: string;
  iconUrl?: string;
}

const CURATED_LIST: CuratedDappMeta[] = [
  {
    id: "blend",
    name: "Blend",
    category: "defi",
    origin: "https://mainnet.blend.capital",
    url: "https://mainnet.blend.capital",
    description: "dapps.descBlend",
    color: "#1B8A5A",
  },
  {
    id: "crossmesh",
    name: "Cross Mesh",
    category: "bridge",
    origin: "https://app.stellar.org",
    url: "https://app.stellar.org",
    description: "dapps.descCrossMesh",
    color: "#2563EB",
  },
  {
    id: "soroswap",
    name: "Soroswap",
    category: "defi",
    origin: "https://app.soroswap.finance",
    url: "https://app.soroswap.finance",
    description: "dapps.descSoroswap",
    color: "#6956C8",
  },
];

const FREIGHTER_BRIDGE_JS = buildNshFreighterInjectionScript();

function resolveCatalogMeta(rawUrl: string): CuratedDappMeta | undefined {
  const origin = extractStrictHttpsOrigin(rawUrl) ?? rawUrl.trim().replace(/\/+$/, "");
  const lower = origin.toLowerCase();
  const liveMatch = dappCatalog().find(
    (d) => (extractStrictHttpsOrigin(d.origin) ?? d.origin).toLowerCase() === lower,
  );
  if (liveMatch) {
    return {
      id: liveMatch.id,
      name: liveMatch.name,
      category: liveMatch.category || "defi",
      origin: extractStrictHttpsOrigin(liveMatch.origin) ?? liveMatch.origin,
      url: liveMatch.url || liveMatch.origin,
      description: liveMatch.description || origin.replace(/^https:\/\//, ""),
      color: "#0F7954",
      iconUrl: liveMatch.iconUrl ?? undefined,
    };
  }
  return CURATED_LIST.find((d) => d.origin.toLowerCase() === lower);
}

function originHost(rawUrl: string): string {
  const origin = extractStrictHttpsOrigin(rawUrl);
  if (origin) return origin.replace(/^https:\/\//, "");
  return rawUrl.replace(/^https?:\/\//, "").split("/")[0] || rawUrl;
}

function isReadOnlyWallet(w: { walletType: string } | null | undefined): boolean {
  return !w || w.walletType.toLowerCase().includes("watch");
}

function networkDisplayLabel(net: "mainnet" | "testnet"): string {
  return net === "mainnet" ? t("network.mainnet") : t("network.testnet");
}

function buildDappSelection(revision: number): DappPublicSelection | undefined {
  const w = selectedWallet();
  if (!w) return undefined;
  const netId = network() === "mainnet" ? "stellar-mainnet" : "stellar-testnet";
  return {
    accountId: w.name,
    address: w.address,
    networkId: netId,
    networkPassphrase: NETWORKS[netId].networkPassphrase,
    networkUrl: activeHorizonUrl(),
    revision,
  };
}

async function shareTextOrCopy(text: string, copiedLabel: string): Promise<void> {
  try {
    await Share.show({ title: t("dapps.shareTitle"), text });
  } catch {
    await Clipboard.writeText(text);
    statusBanner.set(copiedLabel);
  }
}

type DappTab = "discover" | "myApps" | "recent";

function DappIconTile(props: {
  name: string;
  color: string;
  iconUrl?: string;
  size?: number;
  radius?: number;
}) {
  const size = () => props.size ?? 44;
  const radius = () => props.radius ?? 12;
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
            width: size(),
            height: size(),
            borderRadius: radius(),
            backgroundColor: props.color,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text
            style={{
              fontSize: Math.max(11, Math.round(size() * 0.38)),
              fontWeight: "700",
              color: "#FFFFFF",
            }}
          >
            {props.name.slice(0, 1).toUpperCase()}
          </Text>
        </View>
      }
    >
      <View
        style={{
          width: size(),
          height: size(),
          borderRadius: radius(),
          backgroundColor: "#FFFFFF",
          borderWidth: 1,
          borderColor: appTheme().colors.separatorSubtle,
          padding: 2,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        <Image
          src={cachedUri() ?? ""}
          style={{ width: size() - 6, height: size() - 6, borderRadius: Math.max(6, radius() - 3) }}
        />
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
  const scanningWc = signal(false);
  const originInput = signal("https://app.stellar.org");
  const originError = signal<string | null>(null);
  const wcOpen = signal(false);
  const clearRecentOpen = signal(false);
  const wcUriInput = signal("");
  const wcError = signal<string | null>(null);
  const wcSignPasscode = signal("");
  const wcSignError = signal<string | null>(null);
  const wcSignReview = signal<DappTxReviewPacket | null>(null);
  const dirBusy = signal(false);
  const menuTarget = signal<{
    name: string;
    origin: string;
    url: string;
    description: string;
    color: string;
    iconUrl?: string;
  } | null>(null);

  const handleLoadDirectory = async () => {
    dirBusy.set(true);
    try {
      const list = await fetchDappCatalog();
      statusBanner.set(t("dapps.loadedCount", { count: list.length }));
    } catch {
      statusBanner.set(t("dapps.directoryFallback"));
    } finally {
      dirBusy.set(false);
    }
  };

  effect(() => {
    if (!WALLET_CONNECT_ENABLED) return;
    const req = wcPendingSign();
    if (!req) return;
    queueMicrotask(() => {
      wcSignPasscode.set("");
      wcSignError.set(null);
      wcSignReview.set(null);
      void prepareDappTxReview(req.xdr, req.peerUrl || req.peerName)
        .then((pkt) => wcSignReview.set(pkt))
        .catch((err) => wcSignError.set(err instanceof Error ? err.message : String(err)));
    });
  });

  effect(() => {
    if (!WALLET_CONNECT_ENABLED) return;
    const incomingWc = pendingWcPairUri();
    if (!incomingWc) return;
    queueMicrotask(() => {
      pendingWcPairUri.set(null);
      wcUriInput.set(incomingWc);
      wcError.set(null);
      wcOpen.set(true);
    });
  });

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

  const catalogItems = computed<CuratedDappMeta[]>(() => {
    const live = dappCatalog().map((d) => ({
      id: d.id,
      name: d.name,
      category: d.category || "defi",
      origin: extractStrictHttpsOrigin(d.origin) ?? d.origin,
      url: d.url || d.origin,
      description: d.description.startsWith("dapps.desc") ? t(d.description) : (d.description || originHost(d.origin)),
      color: "#0F7954",
      iconUrl: d.iconUrl ?? undefined,
    }));
    return live.length > 0 ? live : CURATED_LIST;
  });

  const discoverItems = computed(() => {
    const source = catalogItems();
    const cat = category();
    const q = query().trim().toLowerCase();
    return source.filter((item) => {
      if (cat !== "All" && item.category.toLowerCase() !== cat.toLowerCase()) return false;
      if (
        q &&
        !item.name.toLowerCase().includes(q) &&
        !item.description.toLowerCase().includes(q) &&
        !item.origin.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  });

  // Preserve catalog category ordering (All, defi, bridge, ...) matching ref-mobile
  const availableCategories = computed(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const item of catalogItems()) {
      const key = item.category?.trim().toLowerCase();
      if (key && !seen.has(key)) {
        seen.add(key);
        ordered.push(key);
      }
    }
    return ["All", ...ordered];
  });

  const openApp = (rawUrl: string) => {
    const normalized = normalizeDappLaunchUrl(rawUrl);
    if (!normalized) {
      originError.set(t("dapps.invalidHttpsUrl"));
      return;
    }
    originError.set(null);
    void recordRecentDapp(normalized);
    openDappInBrowser(normalized);
  };

  const openDetailFor = (rawUrl: string, fallbackName?: string, fallbackDesc?: string) => {
    const meta = resolveCatalogMeta(rawUrl);
    const origin = extractStrictHttpsOrigin(rawUrl) ?? rawUrl;
    menuTarget.set({
      name: meta?.name ?? fallbackName ?? originHost(rawUrl),
      origin,
      url: meta?.url ?? rawUrl,
      description: meta?.description ?? fallbackDesc ?? originHost(rawUrl),
      color: meta?.color ?? "#0F7954",
      iconUrl: meta?.iconUrl,
    });
  };

  const myAppsItems = computed(() => {
    const q = query().trim().toLowerCase();
    return favoriteDappUrls()
      .map((url) => {
        const meta = resolveCatalogMeta(url);
        const origin = extractStrictHttpsOrigin(url) ?? url;
        return {
          key: `fav:${url}`,
          name: meta?.name ?? originHost(url),
          origin,
          url: meta?.url ?? url,
          description: meta?.description ?? originHost(url),
          color: meta?.color ?? "#0F7954",
          iconUrl: meta?.iconUrl,
        };
      })
      .filter(
        (item) =>
          !q ||
          item.name.toLowerCase().includes(q) ||
          item.origin.toLowerCase().includes(q),
      );
  });

  const recentItems = computed(() => {
    const q = query().trim().toLowerCase();
    return recentDappUrls()
      .map((url) => {
        const meta = resolveCatalogMeta(url);
        return {
          url,
          name: meta?.name ?? originHost(url),
          origin: extractStrictHttpsOrigin(url) ?? url,
          description: meta?.description ?? originHost(url),
          color: meta?.color ?? "#0F7954",
          iconUrl: meta?.iconUrl,
        };
      })
      .filter(
        (item) =>
          !q ||
          item.name.toLowerCase().includes(q) ||
          item.url.toLowerCase().includes(q),
      );
  });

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
              onPress={() => {
                originError.set(null);
                addOpen.set(true);
              }}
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
                      subtitle={item().description.startsWith("dapps.desc") ? t(item().description) : item().description}
                      trailing={
                        <IconButton
                          icon="ellipsis"
                          size={19}
                          color={appTheme().colors.textSecondary}
                          accessibilityLabel={t("dapps.moreFor", { name: item().name })}
                          onPress={() => openDetailFor(item().url, item().name, item().description)}
                        />
                      }
                      onPress={() => openApp(item().url)}
                    />
                  )}
                </Each>
              </GroupedCard>
            </View>
          </If>

          <If when={segment() === "myApps"}>
            <If
              when={myAppsItems().length > 0}
              else={
                <StateView
                  icon="link2"
                  title={t("dapps.emptyFavorites")}
                  message={t("dapps.connectHint")}
                />
              }
            >
              <GroupedCard>
                <Each of={myAppsItems()} key={(g) => g.key}>
                  {(grant) => (
                    <ListRow
                      leading={
                        <DappIconTile
                          name={grant().name}
                          color={grant().color}
                          iconUrl={grant().iconUrl}
                        />
                      }
                      title={grant().name}
                      subtitle={originHost(grant().origin)}
                      trailing={
                        <IconButton
                          icon="ellipsis"
                          size={19}
                          color={appTheme().colors.textSecondary}
                          accessibilityLabel={t("dapps.moreFor", { name: grant().name })}
                          onPress={() => openDetailFor(grant().origin, grant().name, grant().description)}
                        />
                      }
                      onPress={() => openApp(grant().url)}
                    />
                  )}
                </Each>
              </GroupedCard>
            </If>
          </If>

          <If when={segment() === "recent"}>
            <If
              when={recentItems().length > 0}
              else={
                <StateView
                  icon="clock"
                  title={t("dapps.emptyRecent")}
                  message={t("dapps.recentHint")}
                />
              }
            >
              <View style={{ gap: 10 }}>
                <FresnicaButton
                  label={t("dapps.clearRecent")}
                  variant="secondary"
                  compact={true}
                  onPress={() => clearRecentOpen.set(true)}
                />
                <GroupedCard>
                  <Each of={recentItems()} key={(item) => item.url}>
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
                      subtitle={originHost(item().origin)}
                      trailing={
                        <IconButton
                          icon="ellipsis"
                          size={19}
                          color={appTheme().colors.textSecondary}
                          accessibilityLabel={t("dapps.moreFor", { name: item().name })}
                          onPress={() => openDetailFor(item().url, item().name, item().description)}
                        />
                      }
                      onPress={() => openApp(item().url)}
                    />
                  )}
                </Each>
                </GroupedCard>
              </View>
            </If>
          </If>
        </View>
      </Scroll>

      {/* Open custom HTTPS URL Sheet (does NOT pre-grant wallet access) */}
      <BottomSheet
        open={addOpen()}
        title={t("dapps.customUrl")}
        onClose={() => addOpen.set(false)}
      >
        <FieldInput
          label={t("dapps.httpsUrl")}
          placeholder="https://app.stellar.org"
          value={originInput()}
          onChange={(v) => {
            originInput.set(v);
            if (originError()) originError.set(null);
          }}
        />
        <If when={originError()}>
          {(err) => (
            <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>
          )}
        </If>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <FresnicaButton
              label={t("dapps.openInBrowser")}
              onPress={() => {
                const normalized = normalizeDappLaunchUrl(originInput());
                if (!normalized) {
                  originError.set(t("dapps.invalidHttpsUrl"));
                  return;
                }
                addOpen.set(false);
                openApp(normalized);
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

      <BottomSheet
        open={clearRecentOpen()}
        title={t("dapps.clearRecent")}
        onClose={() => clearRecentOpen.set(false)}
      >
        <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
          {t("dapps.clearRecentConfirm")}
        </Text>
        <FresnicaButton
          label={t("dapps.clearRecent")}
          variant="danger"
          onPress={() => {
            void clearRecentDappUrls();
            clearRecentOpen.set(false);
          }}
        />
        <FresnicaButton
          label={t("common.cancel")}
          variant="secondary"
          onPress={() => clearRecentOpen.set(false)}
        />
      </BottomSheet>

      <BottomSheet open={WALLET_CONNECT_ENABLED && wcOpen()} title={t("wc.title")} onClose={() => wcOpen.set(false)}>
        <FieldInput
          label={t("wc.pairUriLabel")}
          placeholder={t("wc.pairPlaceholder")}
          value={wcUriInput()}
          onChange={(v) => { wcUriInput.set(v); if (wcError()) wcError.set(null); }}
        />
        <If when={wcError()}>
          {(err) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>}
        </If>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <FresnicaButton
              label={wcConnecting() ? t("wc.pairing") : t("wc.pairAction")}
              disabled={wcConnecting()}
              onPress={() => {
                void pairWalletConnectUri(wcUriInput())
                  .then(() => { wcOpen.set(false); wcUriInput.set(""); })
                  .catch((error: unknown) => wcError.set(error instanceof Error ? error.message : t("wc.relayError")));
              }}
            />
          </View>
          <View style={{ flex: 1 }}>
            <FresnicaButton
              label={t("wc.pairScanQr")}
              variant="secondary"
              icon="scanLine"
              onPress={() => {
                wcOpen.set(false);
                scanningWc.set(true);
                scannerOpen.set(true);
              }}
            />
          </View>
        </View>
      </BottomSheet>

      <BottomSheet
        open={WALLET_CONNECT_ENABLED && wcPendingProposal() !== null}
        title={t("wc.proposalTitle")}
        onClose={() => {
          const prop = wcPendingProposal();
          if (prop) void rejectWcProposal(prop).catch(() => statusBanner.set(t("wc.relayError")));
        }}
      >
        <If when={wcPendingProposal()}>
          {(prop) => (
            <View style={{ gap: 10 }}>
              <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                {prop().peerName}
              </Text>
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                {prop().peerUrl || prop().requiredChains.join(", ")}
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <FresnicaButton label={t("wc.reject")} variant="secondary" disabled={wcApproving()} onPress={() => {
                    void rejectWcProposal(prop()).catch(() => statusBanner.set(t("wc.relayError")));
                  }} />
                </View>
                <View style={{ flex: 1 }}>
                  <FresnicaButton label={t("wc.approve")} disabled={wcApproving()} onPress={() => {
                    void approveWcProposal(prop()).catch((error: unknown) =>
                      statusBanner.set(error instanceof Error ? error.message : t("wc.relayError")),
                    );
                  }} />
                </View>
              </View>
            </View>
          )}
        </If>
      </BottomSheet>

      <BottomSheet
        sensitive={true}
        open={WALLET_CONNECT_ENABLED && wcPendingSign() !== null}
        title={t("dapps.sign.txTitle")}
        onClose={() => {
          const req = wcPendingSign();
          wcSignPasscode.set("");
          wcSignReview.set(null);
          if (req) respondWcSignRequest(req, null);
        }}
      >
        <If when={wcPendingSign()}>
          {(req) => (
            <View style={{ gap: 10 }}>
              <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                {req().peerName}
              </Text>
              <If when={wcSignReview()}>
                {(pkt) => (
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 12, fontWeight: "600", color: pkt().riskLevel === "critical" || pkt().riskLevel === "high" ? appTheme().colors.negative : appTheme().colors.textSecondary }}>
                      {`${t("dapps.sign.riskTitle")}: ${t(`risk.level.${pkt().riskLevel}`)}`}
                    </Text>
                    <Each of={pkt().riskCodes} key={(c) => c}>
                      {(code) => (
                        <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>
                          {t(`risk.${code()}`)}
                        </Text>
                      )}
                    </Each>
                  </View>
                )}
              </If>
              <FieldInput
                label={t("dapps.sign.passcode")}
                placeholder={t("common.enterWalletPasscode")}
                value={wcSignPasscode()}
                masked={true}
                onChange={(v) => wcSignPasscode.set(v)}
              />
              <If when={wcSignError()}>
                {(err) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>}
              </If>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <FresnicaButton
                    label={t("dapps.permission.reject")}
                    variant="secondary"
                    onPress={() => {
                      wcSignPasscode.set("");
                      wcSignReview.set(null);
                      respondWcSignRequest(req(), null);
                    }}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <FresnicaButton
                    label={t("dapps.sign.approve")}
                    onPress={() => {
                      const pkt = wcSignReview();
                      if (!pkt?.reviewId) {
                        wcSignError.set(t("dapps.sign.reviewExpired"));
                        return;
                      }
                      const pass = wcSignPasscode();
                      if (!pass.trim()) {
                        wcSignError.set(t("common.enterWalletPasscode"));
                        return;
                      }
                      try {
                        const signed = signReviewedExternalXdr(pkt.reviewId, pass, req().xdr).signedXdr;
                        wcSignPasscode.set("");
                        wcSignReview.set(null);
                        respondWcSignRequest(req(), signed);
                      } catch (err) {
                        wcSignPasscode.set("");
                        wcSignError.set(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  />
                </View>
              </View>
            </View>
          )}
        </If>
      </BottomSheet>

      {/* Official-style DappDetailSheet */}
      <BottomSheet
        open={menuTarget() !== null}
        title={menuTarget()?.name ?? t("dapps.manage")}
        onClose={() => menuTarget.set(null)}
      >
        <If when={menuTarget()}>
          {(target) => (
            <View style={{ gap: 14 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <DappIconTile
                  name={target().name}
                  color={target().color}
                  iconUrl={target().iconUrl}
                  size={48}
                  radius={12}
                />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text
                    style={{
                      fontSize: 16,
                      fontWeight: "700",
                      color: appTheme().colors.textPrimary,
                    }}
                  >
                    {target().name}
                  </Text>
                  <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                    {target().origin}
                  </Text>
                </View>
              </View>
              <Text style={{ fontSize: 13, lineHeight: 19, color: appTheme().colors.textSecondary }}>
                {target().description.startsWith("dapps.desc") ? t(target().description) : target().description}
              </Text>
              <FresnicaButton
                label={t("dapps.openInBrowser")}
                onPress={() => {
                  const url = target().url;
                  menuTarget.set(null);
                  openApp(url);
                }}
              />
              <FresnicaButton
                label={
                  favoriteDappUrls().includes(target().url)
                    ? t("dapps.removeFavorite")
                    : t("dapps.addFavorite")
                }
                variant="secondary"
                icon="star"
                onPress={() => void toggleFavoriteDappUrl(target().url)}
              />
              <View style={{ flexDirection: "row", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <FresnicaButton
                    label={t("dapps.copyUrl")}
                    variant="secondary"
                    icon="copy"
                    onPress={() => {
                      void Clipboard.writeText(target().url);
                      statusBanner.set(t("dapps.copiedDappUrl"));
                      menuTarget.set(null);
                    }}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <FresnicaButton
                    label={t("dapps.shareUrl")}
                    variant="secondary"
                    icon="share2"
                    onPress={() => {
                      const url = target().url;
                      menuTarget.set(null);
                      void shareTextOrCopy(url, t("dapps.copiedDappUrl"));
                    }}
                  />
                </View>
              </View>
              <If when={isDappOriginGranted(target().origin)}>
                <FresnicaButton
                  label={t("dapps.disconnect")}
                  variant="danger"
                  onPress={() => {
                    revokeDapp(target().origin);
                    menuTarget.set(null);
                  }}
                />
              </If>
            </View>
          )}
        </If>
      </BottomSheet>

      <QrScannerSheet
        open={scannerOpen()}
        title={t(scanningWc() ? "wc.pairScanQr" : "dapps.scanQrTitle")}
        onClose={() => {
          scannerOpen.set(false);
          if (scanningWc()) {
            scanningWc.set(false);
            wcOpen.set(true);
          }
        }}
        onDecoded={(raw: string) => {
          const pairingUri = WALLET_CONNECT_ENABLED && isWalletConnectUri(raw);
          if (pairingUri || scanningWc()) {
            wcUriInput.set(pairingUri ? raw.trim() : "");
            wcError.set(pairingUri ? null : t("wc.invalidUri"));
            wcOpen.set(true);
            return;
          }
          originInput.set(raw);
          addOpen.set(true);
        }}
      />
    </View>
  );
}

interface PendingPermissionUi {
  revision: number;
  messageId: string | number;
  origin: string;
}

interface PendingSignUi {
  kind: "transaction" | "message" | "authorization";
  origin: string;
  transactionXdr?: string;
  messageId?: string | number;
  authEntryXdr?: string;
  decoded?: {
    isFeeBump?: boolean;
    feeSource?: string;
    innerFeeStroops?: number;
    feeStroops: number;
    sequence: number;
    operations: string[];
    operationSummaries?: string[];
  };
  authDecoded?: {
    kind: string;
    contractId?: string;
    functionName?: string;
    nonce?: string;
    signatureExpirationLedger?: number;
  };
  message?: string;
  encoding?: "base64" | "hex";
}

export function DappBrowserScreen(props: { onChromeChange: (value: DappBrowserChrome | null) => void }) {
  const launchUrl = activeDappUrl() ?? "";
  const strictOrigin = extractStrictHttpsOrigin(launchUrl) ?? "";
  const isFexPage = launchUrl === FEX_BROWSER_URL;
  const currentUrl = signal(launchUrl);
  const pageTitle = signal("");
  const navLoading = signal(true);
  const pageChrome = signal<DappBrowserChrome | null>(null);
  const canGoBack = signal(false);
  const canGoForward = signal(false);
  const menuOpen = signal(false);
  const accountPickerOpen = signal(false);
  const pendingPermission = signal<PendingPermissionUi | null>(null);
  const pendingSign = signal<PendingSignUi | null>(null);
  const dappPasscode = signal("");
  const txPreflightWarnings = signal<string[]>([]);
  const txReviewPacket = signal<DappTxReviewPacket | null>(null);
  const txPreflightNote = signal<string>("");
  const signError = signal<string | null>(null);
  const signBusy = signal(false);
  const bridgeStatus = signal<string | null>(null);
  const connectedFlag = signal(isDappOriginGranted(strictOrigin));

  let webViewRef: WebViewRef | null = null;
  let appearanceRequest = 0;
  const clearChrome = () => {
    appearanceRequest++;
    pageChrome.set(null);
    props.onChromeChange(null);
  };
  const sampleChrome = async (url: string) => {
    const target = webViewRef;
    if (!target || !strictOrigin || extractStrictHttpsOrigin(url) !== strictOrigin) return;
    const request = ++appearanceRequest;
    try {
      const result = await target.evaluate(DAPP_BROWSER_BACKGROUND_SAMPLE, { timeout: 1200 });
      if (appearanceRequest !== request || webViewRef !== target || currentUrl() !== url || navLoading()) return;
      const value = readDappBrowserChrome(result.value);
      pageChrome.set(value);
      props.onChromeChange(value);
    } catch {
      // No evaluated paint, or WebView navigated while evaluating: keep app theme.
    }
  };
  effect(() => () => {
    appearanceRequest++;
    props.onChromeChange(null);
  });
  let selectionRevision = 1;
  let session: ReturnType<typeof createFreighterSession> | null = null;
  let documentOrigin = strictOrigin;
  let disposed = false;
  const signLifetime = createDappSigningLifetime();

  const browserUsable = () => !disposed && !appLocked() && lifecycle() !== "background" &&
    activeTab() === "dapps" && dappsStack.routes().at(-1) === "dapp-browser" && activeDappUrl() === launchUrl;

  const retirePendingSign = () => {
    signLifetime.retire();
    pendingSign.set(null);
    dappPasscode.set("");
    txReviewPacket.set(null);
    txPreflightWarnings.set([]);
    txPreflightNote.set("");
    signError.set(null);
    signBusy.set(false);
  };

  const captureSigning = (req: PendingSignUi) => {
    const signingSession = session;
    const view = webViewRef;
    const url = currentUrl();
    const stillCurrent = signLifetime.capture(() => browserUsable() && pendingSign() === req &&
      view !== null && webViewRef === view && signingSession !== null && signingSession === session &&
      currentUrl() === url && extractStrictHttpsOrigin(url) === req.origin &&
      signingSession.isLive() && signingSession.isReadConnected());
    const sendCompletion = (result: Parameters<NonNullable<typeof signingSession>["finishSign"]>[0]) => {
      if (!stillCurrent()) return;
      const reply = signingSession?.finishSign(result);
      if (reply && (req.messageId === undefined || reply.messagedId === req.messageId)) sendReply(reply);
    };
    return { stillCurrent, sendCompletion };
  };

  cleanup(() => {
    disposed = true;
    signLifetime.retire();
    session?.revoke();
    session = null;
  });

  effect(() => {
    if (browserUsable()) return;
    signLifetime.retire();
    queueMicrotask(() => {
      if (disposed || browserUsable()) return;
      session?.reset();
      retirePendingSign();
    });
  });

  const catalogMeta = computed(() => resolveCatalogMeta(strictOrigin || launchUrl));
  const displayTitle = computed(() => {
    const meta = catalogMeta();
    if (meta?.name) return meta.name;
    const title = pageTitle().trim();
    if (title && title !== launchUrl) return title;
    return originHost(strictOrigin || launchUrl);
  });
  const displayOrigin = computed(() => strictOrigin || launchUrl);

  const sendReply = (response: BridgeResponse) => {
    if (!webViewRef) return;
    webViewRef.injectJavaScript(buildBridgeReplyJs(response));
  };

  const ensureSession = () => {
    const sel = buildDappSelection(selectionRevision);
    if (!sel || !strictOrigin) {
      session = null;
      return null;
    }
    if (session && session.isLive()) {
      return session;
    }
    session?.revoke();
    session = createFreighterSession({
      origin: strictOrigin,
      token: `fresnica-${selectionRevision}`,
      initial: sel,
      current: () => buildDappSelection(selectionRevision),
      persistedAllowed: () => isDappOriginGranted(strictOrigin),
      persistedNotificationAllowed: () => false,
    });
    return session;
  };

  // Initialize session on mount and recreate if wallet or network changes (no signal writes inside effect)
  let lastWalletKey = JSON.stringify([network(), selectedWallet()?.name, selectedWallet()?.address, activeHorizonUrl()]);
  ensureSession();
  effect(() => {
    const w = selectedWallet();
    const net = network();
    const key = JSON.stringify([net, w?.name, w?.address, activeHorizonUrl()]);
    if (key !== lastWalletKey) {
      selectionRevision += 1;
      lastWalletKey = key;
      signLifetime.retire();
      const retired = pendingSign();
      queueMicrotask(() => {
        if (!disposed && pendingSign() === retired) retirePendingSign();
      });
      session?.revoke();
      session = null;
      ensureSession();
    }
  });

  const handleDecision = (decision: BridgeDecision) => {
    if (decision.kind === "drop") return;
    if (decision.kind === "respond") {
      sendReply(decision.response);
      if (session) connectedFlag.set(session.isReadConnected());
      return;
    }
    if (decision.kind === "permission") {
      pendingPermission.set({
        revision: selectionRevision,
        messageId: decision.messageId,
        origin: decision.origin,
      });
      return;
    }
    if (decision.kind === "sign-transaction") {
      signError.set(null);
      dappPasscode.set("");
      txPreflightWarnings.set([]);
      txPreflightNote.set("");
      txReviewPacket.set(null);
      try {
        const info = inspectExternalXdr(decision.transactionXdrBase64);
        const request: PendingSignUi = {
          kind: "transaction",
          origin: decision.origin,
          messageId: decision.messageId,
          transactionXdr: decision.transactionXdrBase64,
          decoded: {
            isFeeBump: info.isFeeBump,
            feeSource: info.feeSource,
            innerFeeStroops: info.innerFeeStroops,
            feeStroops: info.feeStroops,
            sequence: info.sequence,
            operations: info.operations,
            operationSummaries: (info.operationDetails ?? []).map((d) => d.summary),
          },
        };
        pendingSign.set(request);
        const { stillCurrent } = captureSigning(request);
        void prepareDappTxReview(decision.transactionXdrBase64, decision.origin).then((pkt) => {
          if (!stillCurrent()) return;
          txReviewPacket.set(pkt);
          const mappedWarnings = (pkt.riskCodes ?? []).map((code) => t(`risk.${code}`));
          if (pkt.simulation?.status === "ok") {
            mappedWarnings.push(t("dapps.sign.simulationOk", { events: pkt.simulation.eventsCount ?? 0, auth: pkt.simulation.authCount ?? 0 }));
          } else if (pkt.simulation?.status && pkt.simulation.error) {
            mappedWarnings.push(t("dapps.sign.simulationFailed", { reason: pkt.simulation.error }));
          }
          txPreflightWarnings.set(mappedWarnings);
          if (pkt.cancelOfferCount > 0) {
            txPreflightNote.set(t("dapps.preflightCancel", { verified: pkt.verifiedCancelOfferIds.length, total: pkt.cancelOfferCount }));
          }
        }).catch(() => {
          if (!stillCurrent()) return;
          void preflightDappTx(decision.transactionXdrBase64).then((pf) => {
            if (!pf || !stillCurrent()) return;
            txPreflightWarnings.set(pf.warnings ?? []);
          });
        });
      } catch (err) {
        const reply = session?.finishSign({ status: "failed", error: "invalid-transaction" });
        if (reply) sendReply(reply);
        bridgeStatus.set(t("dapps.invalidTx", { message: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }
    if (decision.kind === "sign-message") {
      signError.set(null);
      dappPasscode.set("");
      pendingSign.set({
        kind: "message",
        origin: decision.origin,
        message: decision.message,
        encoding: decision.encoding,
      });
      return;
    }
    if (decision.kind === "sign-authorization") {
      signError.set(null);
      dappPasscode.set("");
      txReviewPacket.set(null);
      txPreflightWarnings.set([]);
      try {
        const pkt = prepareAuthEntryReview(decision.preimage, decision.origin);
        txReviewPacket.set(pkt);
        txPreflightWarnings.set((pkt.riskCodes ?? []).map((code) => t(`risk.${code}`)));
      } catch {
        // Fallback info inspection continues below
      }
      try {
        const authInfo = inspectAuthEntryXdr(decision.preimage);
        pendingSign.set({
          kind: "authorization",
          origin: decision.origin,
          authEntryXdr: decision.preimage,
          authDecoded: {
            kind: authInfo.kind,
            contractId: authInfo.contractId,
            functionName: authInfo.functionName,
            nonce: authInfo.nonce,
            signatureExpirationLedger: authInfo.signatureExpirationLedger,
          },
        });
      } catch (err) {
        const reply = session?.finishSign({ status: "failed", error: "invalid-authorization" });
        if (reply) sendReply(reply);
        bridgeStatus.set(t("dapps.invalidAuth", { message: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }
    // Cleanly decline unsupported advanced requests so the dApp never hangs waiting for a reply
    const reply = session?.finishSign({ status: "declined" });
    if (reply) sendReply(reply);
  };

  const handleWebViewMessage = (raw: string) => {
    if (!browserUsable()) return;
    const s = ensureSession();
    if (!s) return;
    const msgUrl = currentUrl() || launchUrl;
    const decision = s.receive(raw, msgUrl);
    handleDecision(decision);
  };

  const updateNav = (e: WebViewNavigation) => {
    if (e.url) currentUrl.set(e.url);
    if (e.title) pageTitle.set(e.title);
    canGoBack.set(Boolean(e.canGoBack));
    canGoForward.set(Boolean(e.canGoForward));
    const nextOrigin = extractStrictHttpsOrigin(e.url);
    if (nextOrigin && session && nextOrigin !== documentOrigin) {
      documentOrigin = nextOrigin;
      session.activateDocument(nextOrigin);
    }
    if (session) connectedFlag.set(session.isReadConnected());
  };

  const navigateBrowser = (action: "back" | "forward" | "reload") => {
    if (!webViewRef) return;
    retirePendingSign();
    session?.reset();
    if (action === "back") webViewRef.goBack();
    if (action === "forward") webViewRef.goForward();
    if (action === "reload") webViewRef.reload();
  };

  const closeBrowser = () => {
    clearChrome();
    session?.revoke();
    session = null;
    pendingPermission.set(null);
    retirePendingSign();
    menuOpen.set(false);
    const ret = fexReturnTab();
    fexReturnTab.set(null);
    dappsStack.pop();
    if (isFexPage && ret && ret !== "dapps") {
      activeTab.set(ret);
    }
  };

  effect(() => {
    const back = createDappBackNavigation();
    let stopProgress: (() => void) | undefined;
    try {
      stopProgress = BackHandler.on("progress", back.record);
    } catch {
      // Older hosts still handle ordinary Back with the "press" callback.
    }
    try {
      const stopPress = BackHandler.on("press", () => {
        const action = back.consume(Boolean(webViewRef && canGoBack()), Boolean(webViewRef && canGoForward()));
        if (pendingSign()) {
          handleRejectSign();
          return true;
        }
        if (pendingPermission()) {
          const dec = session?.resolvePermission(false);
          if (dec && dec.kind === "respond") sendReply(dec.response);
          pendingPermission.set(null);
          return true;
        }
        if (accountPickerOpen()) {
          accountPickerOpen.set(false);
          return true;
        }
        if (menuOpen()) {
          menuOpen.set(false);
          return true;
        }
        if (action === "forward") navigateBrowser("forward");
        if (action === "back") navigateBrowser("back");
        if (action === "close") closeBrowser();
        return true;
      });
      return () => {
        stopPress();
        stopProgress?.();
      };
    } catch {
      stopProgress?.();
      return undefined;
    }
  });

  const allowPermission = (persist: boolean) => {
    const perm = pendingPermission();
    pendingPermission.set(null);
    if (!perm || !session || !session.isLive() || perm.revision !== selectionRevision ||
        perm.origin !== extractStrictHttpsOrigin(currentUrl())) return;
    // Resolve the live request before touching durable permissions. A reset/closed
    // session or an old sheet must never grant the newly selected wallet access.
    const decision = session.resolvePermission(true);
    if (decision?.kind !== "respond") return;
    if (decision.response.messagedId !== perm.messageId) {
      session.disconnectAccess();
      connectedFlag.set(false);
      return;
    }
    if (persist && !grantDapp(perm.origin)) {
      session.disconnectAccess();
      sendReply({source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: perm.messageId, error: "permission-not-saved"});
    } else sendReply(decision.response);
    connectedFlag.set(session.isReadConnected());
  };

  const handleRejectPermission = () => {
    const dec = session?.resolvePermission(false);
    pendingPermission.set(null);
    if (dec && dec.kind === "respond") sendReply(dec.response);
    if (session) connectedFlag.set(session.isReadConnected());
  };

  const handleApproveSign = () => {
    const req = pendingSign();
    const w = selectedWallet();
    if (!req || !w || signBusy()) return;
    const { stillCurrent, sendCompletion } = captureSigning(req);
    if (!stillCurrent()) return;
    if (isReadOnlyWallet(w)) {
      signError.set(t("dapps.sign.readOnlyBlocked"));
      return;
    }
    const pass = dappPasscode();
    if (!pass.trim()) {
      signError.set(t("common.enterWalletPasscode"));
      return;
    }
    signBusy.set(true);
    signError.set(null);
    try {
      if (req.kind === "transaction" && req.transactionXdr) {
        const pkt = txReviewPacket();
        if (!pkt?.reviewId || pkt.origin !== req.origin || pkt.wallet !== w.name || pkt.network !== network()) {
          signError.set(t("dapps.sign.reviewExpired"));
          return;
        }
        const signedXdr = signReviewedExternalXdr(pkt.reviewId, pass, req.transactionXdr).signedXdr;
        sendCompletion({ status: "signed", signedTransaction: signedXdr, signerAddress: w.address });
      } else if (req.kind === "message" && req.message !== undefined) {
        const res = signSep53Message(req.message, pass);
        const signedBlob = req.encoding === "hex" ? bytesToHex(fromBase64(res.signature)) : res.signature;
        sendCompletion({ status: "message-signed", signedBlob, signerAddress: res.signerPublicKey });
      } else if (req.kind === "authorization" && req.authEntryXdr) {
        const pkt = txReviewPacket();
        if (!pkt?.reviewId) {
          signError.set(t("dapps.sign.reviewExpired"));
          return;
        }
        const res = signReviewedAuthEntry(pkt.reviewId, pass, req.authEntryXdr);
        sendCompletion({ status: "authorization-signed", signature: res.signature, signerAddress: res.signerAddress });
      }
      if (stillCurrent()) retirePendingSign();
    } catch (err) {
      if (stillCurrent()) signError.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (stillCurrent()) signBusy.set(false);
    }
  };

  const handleApproveSignBio = async () => {
    const req = pendingSign();
    const w = selectedWallet();
    if (!req || !w || signBusy() || isReadOnlyWallet(w)) return;
    const { stillCurrent, sendCompletion } = captureSigning(req);
    const attempt = signLifetime.attempt(stillCurrent);
    if (!attempt) return;
    signBusy.set(true);
    signError.set(null);
    try {
      if (req.kind === "transaction" && req.transactionXdr) {
        const pkt = txReviewPacket();
        if (!pkt?.reviewId || pkt.origin !== req.origin || pkt.wallet !== w.name || pkt.network !== network()) {
          signError.set(t("dapps.sign.reviewExpired"));
          return;
        }
        const summary = req.decoded?.operations.join(", ") || req.origin;
        const signedXdr = (await signReviewedExternalXdrWithBiometrics(
          pkt.reviewId, req.transactionXdr, summary, attempt,
        )).signedXdr;
        sendCompletion({ status: "signed", signedTransaction: signedXdr, signerAddress: w.address });
      } else if (req.kind === "message" && req.message !== undefined) {
        const res = await signSep53WithBiometrics(req.message);
        if (!attempt.isCurrent()) return;
        const signedBlob = req.encoding === "hex" ? bytesToHex(fromBase64(res.signature)) : res.signature;
        sendCompletion({ status: "message-signed", signedBlob, signerAddress: res.signerPublicKey });
      } else if (req.kind === "authorization" && req.authEntryXdr) {
        const pkt = txReviewPacket();
        if (!pkt?.reviewId) {
          signError.set(t("dapps.sign.reviewExpired"));
          return;
        }
        const summary = req.authDecoded?.functionName ? `Auth ${req.authDecoded.functionName}` : req.origin;
        const res = await signReviewedAuthEntryWithBiometrics(pkt.reviewId, req.authEntryXdr, summary);
        sendCompletion({ status: "authorization-signed", signature: res.signature, signerAddress: res.signerAddress });
      }
      if (attempt.isCurrent()) retirePendingSign();
    } catch (err) {
      if (attempt.isCurrent()) signError.set(err instanceof Error ? err.message : String(err));
    } finally {
      attempt.finish();
      if (attempt.isCurrent()) signBusy.set(false);
    }
  };

  const handleRejectSign = () => {
    const req = pendingSign();
    if (req) captureSigning(req).sendCompletion({ status: "declined" });
    retirePendingSign();
  };

  const handleDisconnect = () => {
    retirePendingSign();
    session?.disconnectAccess();
    if (strictOrigin) revokeDapp(strictOrigin);
    connectedFlag.set(false);
    menuOpen.set(false);
    bridgeStatus.set(t("dapps.disconnected"));
  };

  const netDotColor = () =>
    network() === "mainnet" ? appTheme().colors.positive : "#D97706";

  const chromeDot = () => {
    const chrome = pageChrome();
    return chrome ? dappBrowserNetworkDot(chrome, network() === "testnet") : netDotColor();
  };

  return (
    <View style={{ flex: 1, backgroundColor: pageChrome()?.background ?? appTheme().colors.background }}>
      {/* Official ref-mobile compact browser header: icon + title + origin on left; [dot + ellipsis] & [x] on right */}
      <View
        style={{
          paddingHorizontal: 10,
          paddingVertical: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          backgroundColor: pageChrome()?.background ?? appTheme().colors.surface,
          borderBottomWidth: 1,
          borderBottomColor: pageChrome()?.border ?? appTheme().colors.separatorSubtle,
        }}
      >
        <DappIconTile
          name={displayTitle()}
          color={catalogMeta()?.color ?? "#0F7954"}
          iconUrl={catalogMeta()?.iconUrl}
          size={32}
          radius={10}
        />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text
            style={{
              fontSize: 14,
              fontWeight: "700",
              color: pageChrome()?.ink ?? appTheme().colors.textPrimary,
            }}
          >
            {displayTitle()}
          </Text>
          <Text
            style={{
              fontSize: 11,
              color: pageChrome()?.ink ?? appTheme().colors.textSecondary,
            }}
          >
            {displayOrigin()}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <View
            accessibilityLabel={t("dapps.browserMenu")}
            onPress={() => menuOpen.set(true)}
            style={{
              minWidth: 40,
              height: 36,
              borderRadius: 10,
              paddingHorizontal: 8,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
            }}
          >
            <View
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: chromeDot(),
              }}
            />
            <AppIcon name="ellipsis" size={19} color={pageChrome()?.ink ?? appTheme().colors.textPrimary} />
          </View>
          <IconButton
            icon="x"
            size={20}
            color={pageChrome()?.ink}
            accessibilityLabel={t("dapps.closeBrowser")}
            onPress={closeBrowser}
          />
        </View>
      </View>

      {/* Subtle loading indicator bar */}
      <If when={navLoading()}>
        <View style={{ height: 2, backgroundColor: appTheme().colors.actionPrimary }} />
      </If>

      <If when={bridgeStatus()}>
        {(msg) => (
          <View
            style={{
              paddingHorizontal: 12,
              paddingVertical: 6,
              backgroundColor: appTheme().colors.surfaceMuted,
            }}
          >
            <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{msg()}</Text>
          </View>
        )}
      </If>

      {/* WebView loads immediately with strict HTTPS origin — NO pre-grant gate */}
      <If
        when={Boolean(strictOrigin && launchUrl)}
        else={
          <View style={{ flex: 1, padding: 24, justifyContent: "center" }}>
            <StateView
              icon="circleAlert"
              title={t("dapps.invalidUrlTitle")}
              message={t("dapps.invalidUrlMsg")}
            />
          </View>
        }
      >
        <WebView
          ref={(node) => {
            webViewRef = node;
          }}
          src={launchUrl}
          allowOrigin={strictOrigin}
          incognito={!isFexPage}
          injectedJavaScriptBeforeContentLoaded={FREIGHTER_BRIDGE_JS}
          injectedJavaScript={FREIGHTER_BRIDGE_JS}
          onLoadStart={(e) => {
            retirePendingSign();
            clearChrome();
            navLoading.set(true);
            updateNav(e);
            pendingPermission.set(null);
            session?.reset();
            if (extractStrictHttpsOrigin(e.url)) {
              webViewRef?.injectJavaScript(FREIGHTER_BRIDGE_JS);
            }
          }}
          onLoad={(e) => {
            navLoading.set(false);
            updateNav(e);
            if (extractStrictHttpsOrigin(e.url)) {
              webViewRef?.injectJavaScript(FREIGHTER_BRIDGE_JS);
              void sampleChrome(e.url);
            }
          }}
          onNavigationStateChange={(e) => {
            const urlChanged = Boolean(e.url) && currentUrl() !== e.url;
            if (urlChanged) {
              retirePendingSign();
              session?.reset();
              clearChrome();
            }
            updateNav(e);
            if (urlChanged && !e.loading && !navLoading()) void sampleChrome(e.url);
          }}
          onMessage={(e) => handleWebViewMessage(e.data)}
          onError={(e) => {
            retirePendingSign();
            session?.reset();
            clearChrome();
            navLoading.set(false);
            bridgeStatus.set(t("dapps.webviewError", { code: e.code ?? "err", message: e.message }));
          }}
          style={{ flex: 1 }}
        />
      </If>

      {/* Browser Menu Sheet matching ref-mobile */}
      <BottomSheet
        open={menuOpen()}
        title={displayTitle()}
        onClose={() => menuOpen.set(false)}
      >
        <View style={{ gap: 12 }}>
          {/* Identity + Connection Status */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <DappIconTile
              name={displayTitle()}
              color={catalogMeta()?.color ?? "#0F7954"}
              iconUrl={catalogMeta()?.iconUrl}
              size={42}
              radius={10}
            />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                style={{
                  fontSize: 15,
                  fontWeight: "700",
                  color: appTheme().colors.textPrimary,
                }}
                  >
                {displayTitle()}
              </Text>
              <Text
                style={{ fontSize: 12, color: appTheme().colors.textSecondary }}
                  >
                {displayOrigin()}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 }}>
                <View
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 4,
                    backgroundColor: connectedFlag()
                      ? appTheme().colors.positive
                      : appTheme().colors.textTertiary,
                  }}
                />
                <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                  {connectedFlag() ? t("dapps.connected") : t("dapps.notConnected")}
                </Text>
              </View>
            </View>
          </View>

          {/* 3-tile navigation grid: Back / Forward / Reload */}
          <View
            style={{
              flexDirection: "row",
              gap: 6,
              padding: 4,
              borderRadius: 12,
              backgroundColor: appTheme().colors.surfaceMuted,
            }}
          >
            <View
              disabled={!canGoBack()}
              onPress={() => {
                menuOpen.set(false);
                navigateBrowser("back");
              }}
              style={{
                flex: 1,
                minHeight: 54,
                borderRadius: 10,
                alignItems: "center",
                justifyContent: "center",
                gap: 4,
                opacity: canGoBack() ? 1 : 0.35,
              }}
            >
              <AppIcon name="chevronLeft" size={20} color={appTheme().colors.textPrimary} />
              <Text style={{ fontSize: 11, color: appTheme().colors.textPrimary }}>
                {t("dapps.back")}
              </Text>
            </View>
            <View
              disabled={!canGoForward()}
              onPress={() => {
                menuOpen.set(false);
                navigateBrowser("forward");
              }}
              style={{
                flex: 1,
                minHeight: 54,
                borderRadius: 10,
                alignItems: "center",
                justifyContent: "center",
                gap: 4,
                opacity: canGoForward() ? 1 : 0.35,
              }}
            >
              <AppIcon name="chevronRight" size={20} color={appTheme().colors.textPrimary} />
              <Text style={{ fontSize: 11, color: appTheme().colors.textPrimary }}>
                {t("dapps.forward")}
              </Text>
            </View>
            <View
              onPress={() => {
                menuOpen.set(false);
                navigateBrowser("reload");
              }}
              style={{
                flex: 1,
                minHeight: 54,
                borderRadius: 10,
                alignItems: "center",
                justifyContent: "center",
                gap: 4,
              }}
            >
              <AppIcon name="refreshCw" size={18} color={appTheme().colors.textPrimary} />
              <Text style={{ fontSize: 11, color: appTheme().colors.textPrimary }}>
                {t("dapps.reload")}
              </Text>
            </View>
          </View>

          <GroupedCard>
            <ListRow
              leading={<AccountAvatar address={selectedWallet()?.address ?? ""} size={32} />}
              title={walletDisplayName(selectedWallet())}
              subtitle={selectedWallet() ? shortAddress(selectedWallet()!.address) : ""}
              navigation={visibleWallets().length > 1}
              onPress={() => {
                if (visibleWallets().length > 1) {
                  menuOpen.set(false);
                  accountPickerOpen.set(true);
                }
              }}
            />
            <ListRow
              leading={
                <View
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: 5,
                    backgroundColor: netDotColor(),
                  }}
                />
              }
              title={networkDisplayLabel(network())}
              subtitle={originHost(activeHorizonUrl())}
            />
            <ListRow
              leading={<AppIcon name="copy" size={18} color={appTheme().colors.textSecondary} />}
              title={t("dapps.copyUrl")}
              onPress={() => {
                void Clipboard.writeText(currentUrl() || launchUrl);
                statusBanner.set(t("dapps.copiedUrl"));
                menuOpen.set(false);
              }}
            />
            <ListRow
              leading={<AppIcon name="share2" size={18} color={appTheme().colors.textSecondary} />}
              title={t("dapps.shareUrl")}
              onPress={() => {
                const url = currentUrl() || launchUrl;
                menuOpen.set(false);
                void shareTextOrCopy(url, t("dapps.copiedUrl"));
              }}
            />
          </GroupedCard>

          <If when={connectedFlag() || isDappOriginGranted(strictOrigin)}>
            <FresnicaButton
              label={t("dapps.disconnect")}
              variant="danger"
              onPress={handleDisconnect}
            />
          </If>
        </View>
      </BottomSheet>

      {/* Account switcher sheet inside browser */}
      <BottomSheet
        open={accountPickerOpen()}
        title={t("dapps.switchAccount")}
        onClose={() => accountPickerOpen.set(false)}
      >
        <GroupedCard>
          <Each of={visibleWallets()} key={(w) => w.name}>
            {(w) => (
              <ListRow
                leading={<AccountAvatar address={w().address} size={34} />}
                title={walletDisplayName(w())}
                subtitle={shortAddress(w().address)}
                trailing={
                  selectedWallet()?.name === w().name ? (
                    <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} />
                  ) : undefined
                }
                onPress={() => {
                  selectWallet(w().name);
                  accountPickerOpen.set(false);
                  navigateBrowser("reload");
                }}
              />
            )}
          </Each>
        </GroupedCard>
      </BottomSheet>

      {/* Official-style DappConnectSheet: Allow once / Allow always / Reject */}
      <BottomSheet
        open={pendingPermission() !== null}
        title={t("dapps.permission.connectTitle")}
        onClose={handleRejectPermission}
      >
        <If when={pendingPermission()}>
          {(perm) => (
            <View style={{ gap: 14 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <DappIconTile
                  name={resolveCatalogMeta(perm().origin)?.name ?? originHost(perm().origin)}
                  color={resolveCatalogMeta(perm().origin)?.color ?? "#0F7954"}
                  iconUrl={resolveCatalogMeta(perm().origin)?.iconUrl}
                  size={44}
                  radius={12}
                />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text
                    style={{
                      fontSize: 15,
                      fontWeight: "700",
                      color: appTheme().colors.textPrimary,
                    }}
                          >
                    {resolveCatalogMeta(perm().origin)?.name ?? originHost(perm().origin)}
                  </Text>
                  <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                    {perm().origin}
                  </Text>
                </View>
              </View>

              <Text style={{ fontSize: 13, lineHeight: 19, color: appTheme().colors.textSecondary }}>
                {t("dapps.permission.connectMessage")}
              </Text>

              <GroupedCard>
                <View style={{ padding: 12, gap: 10 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <AccountAvatar address={selectedWallet()?.address ?? ""} size={38} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text
                        style={{
                          fontSize: 14,
                          fontWeight: "700",
                          color: appTheme().colors.textPrimary,
                        }}
                      >
                        {walletDisplayName(selectedWallet())}
                      </Text>
                      <Text
                        style={{
                          fontSize: 11,
                          color: appTheme().colors.textSecondary,
                        }}
                      >
                        {selectedWallet()?.address ?? ""}
                      </Text>
                    </View>
                  </View>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingTop: 8,
                      borderTopWidth: 1,
                      borderTopColor: appTheme().colors.separatorSubtle,
                    }}
                  >
                    <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                      {t("dapps.permission.network")}
                    </Text>
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: "600",
                        color: appTheme().colors.textPrimary,
                      }}
                    >
                      {networkDisplayLabel(network())}
                    </Text>
                  </View>
                </View>
              </GroupedCard>

              <Text style={{ fontSize: 12, lineHeight: 17, color: appTheme().colors.textTertiary }}>
                {t("dapps.permission.manageHint")}
              </Text>

              <View style={{ flexDirection: "row", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <FresnicaButton
                    label={t("dapps.permission.allowOnce")}
                    variant="secondary"
                    onPress={() => allowPermission(false)}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <FresnicaButton
                    label={t("dapps.permission.allowAlways")}
                    onPress={() => allowPermission(true)}
                  />
                </View>
              </View>
            </View>
          )}
        </If>
      </BottomSheet>

      {/* Official-style DappSignSheet */}
      <BottomSheet
        sensitive={true}
        open={pendingSign() !== null}
        title={
          pendingSign()?.kind === "transaction"
            ? t("dapps.sign.txTitle")
            : pendingSign()?.kind === "authorization"
              ? t("dapps.sign.authTitle")
              : t("dapps.sign.msgTitle")
        }
        onClose={handleRejectSign}
      >
        <If when={pendingSign()}>
          {(req) => (
            <View style={{ gap: 12 }}>
              <ReviewDetails
                title={
                  req().kind === "transaction"
                    ? req().decoded?.isFeeBump
                      ? t("dapps.sign.feeBumpDetails")
                      : t("dapps.sign.txDetails")
                    : req().kind === "authorization"
                      ? t("dapps.sign.authDetails")
                      : t("dapps.sign.msgDetails")
                }
                rows={
                  req().kind === "transaction"
                    ? [
                        { label: t("dapps.sign.origin"), value: req().origin },
                        { label: t("dapps.network"), value: networkDisplayLabel(network()) },
                        {
                          label: t("dapps.account"),
                          value: `${walletDisplayName(selectedWallet())} (${shortAddress(selectedWallet()?.address ?? "")})`,
                        },
                        ...(req().decoded?.isFeeBump && req().decoded?.feeSource
                          ? [{ label: t("dapps.sign.feePayer"), value: shortAddress(req().decoded!.feeSource!) }]
                          : []),
                        {
                          label: t("dapps.sign.operations"),
                          value:
                            (req().decoded?.operationSummaries?.length
                              ? req().decoded!.operationSummaries!.join(" · ")
                              : (req().decoded?.operations ?? []).join(", ")) || "1",
                        },
                        {
                          label: req().decoded?.isFeeBump ? t("dapps.sign.outerFee") : t("dapps.sign.fee"),
                          value: String(req().decoded?.feeStroops ?? 0),
                        },
                        ...(req().decoded?.isFeeBump && req().decoded?.innerFeeStroops !== undefined
                          ? [{ label: t("dapps.sign.innerFee"), value: String(req().decoded!.innerFeeStroops) }]
                          : []),
                        ...(txPreflightNote()
                          ? [{ label: t("dapps.sign.preflight"), value: txPreflightNote() }]
                          : []),
                        {
                          label: t("dapps.sign.sequence"),
                          value: String(req().decoded?.sequence ?? 0),
                        },
                      ]
                    : req().kind === "authorization"
                      ? [
                          { label: t("dapps.sign.origin"), value: req().origin },
                          { label: t("dapps.network"), value: networkDisplayLabel(network()) },
                          { label: t("dapps.sign.kind"), value: req().authDecoded?.kind ?? "soroban-auth" },
                          ...(req().authDecoded?.contractId
                            ? [{ label: t("dapps.sign.contract"), value: shortAddress(req().authDecoded!.contractId!) }]
                            : []),
                          ...(req().authDecoded?.functionName
                            ? [{ label: t("dapps.sign.function"), value: req().authDecoded!.functionName! }]
                            : []),
                          ...(req().authDecoded?.signatureExpirationLedger !== undefined
                            ? [{ label: t("dapps.sign.expiresLedger"), value: String(req().authDecoded!.signatureExpirationLedger) }]
                            : []),
                        ]
                      : [
                          { label: t("dapps.sign.origin"), value: req().origin },
                          { label: t("dapps.network"), value: networkDisplayLabel(network()) },
                          {
                            label: t("dapps.account"),
                            value: `${walletDisplayName(selectedWallet())} (${shortAddress(selectedWallet()?.address ?? "")})`,
                          },
                          { label: t("dapps.sign.message"), value: req().message ?? "" },
                        ]
                }
              />

              <If when={isReadOnlyWallet(selectedWallet())}>
                <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>
                  {t("dapps.sign.readOnlyBlocked")}
                </Text>
              </If>

              <If when={!isReadOnlyWallet(selectedWallet())}>
                <FieldInput
                  label={t("dapps.sign.passcode")}
                  placeholder={t("common.enterWalletPasscode")}
                  value={dappPasscode()}
                  masked={true}
                  onChange={(v) => dappPasscode.set(v)}
                />
              </If>

              <If when={txPreflightWarnings().length > 0}>
                <View style={{ padding: 10, borderRadius: 10, backgroundColor: appTheme().colors.surfaceMuted, gap: 4 }}>
                  <Each of={txPreflightWarnings()} key={(w) => w}>
                    {(w) => (
                      <Text style={{ fontSize: 12, color: appTheme().colors.warning }}>
                        {w()}
                      </Text>
                    )}
                  </Each>
                </View>
              </If>
              <If when={signError()}>
                {(err) => (
                  <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>
                )}
              </If>

              <View style={{ gap: 8 }}>
                <FresnicaButton
                  label={t("dapps.sign.approve")}
                  disabled={signBusy() || isReadOnlyWallet(selectedWallet())}
                  onPress={handleApproveSign}
                />
                <If when={canUseBiometricTxSigning() && !isReadOnlyWallet(selectedWallet())}>
                  <FresnicaButton
                    label={t("dapps.sign.biometric")}
                    variant="secondary"
                    disabled={signBusy()}
                    onPress={() => void handleApproveSignBio()}
                  />
                </If>
                <FresnicaButton
                  label={t("dapps.permission.reject")}
                  variant="ghost"
                  disabled={signBusy()}
                  onPress={handleRejectSign}
                />
              </View>
            </View>
          )}
        </If>
      </BottomSheet>
    </View>
  );
}
