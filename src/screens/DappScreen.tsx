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
  network as systemNetwork,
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
import { createDappNotificationOwner, type NotificationReview } from "../core/dappNotificationOwner";
import { getNativeTrustedDappTransport, readTrustedDappMessage, replyTrustedDappMessage, type TrustedDappMessage } from "../core/dappTrustedTransport";
import {
  mapTrustlineSubmitToDappCompletion,
  reviewMatchesRequestedTrustline,
  validateDappClassicAsset,
  validateDappContractId,
} from "../core/dappAssetAdapter";
import { TrustedWebView, TrustedWebViewNative } from "nsh-trusted-webview";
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
  wcApproving,
  wcConnecting,
  wcPendingProposal,
} from "../state/walletConnect";
import {
  buildNshFreighterInjectionScript,
  extractStrictHttpsOrigin,
} from "../core/dappBridgeScript";
import { normalizeUntrustedDappUrl } from "../core/ref/externalDappUrl";
import { decodeDappDetail, filterDappRows, liveFeaturedDapps, savedCatalogDapp, savedDappListing, uniqueDappByOrigin, validDisplayIconUrl, type SavedDapp } from "../core/scopedDappDirectory";
import type { DappCatalogItem, NetworkId } from "../types";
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
  activatePrimaryTab,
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
  favoriteDappEntries,
  dappCatalogState,
  getBridge,
  hydrateDappCatalog,
  ledgerReadScopeKey,
  fetchDappCatalog,
  toggleFavoriteDapp,
  grantDapp,
  inspectAuthEntryXdr,
  inspectExternalXdr,
  prepareAuthEntryReview,
  prepareDappTxReview,
  prepareTrustlineOp,
  preflightDappTx,
  submitTrustlineOp,
  submitTrustlineWithBiometrics,
  trackContractToken,
  signReviewedAuthEntry,
  signReviewedAuthEntryWithBiometrics,
  signReviewedExternalXdr,
  signReviewedExternalXdrWithBiometrics,
  type DappTxReviewPacket,
  isDappOriginGranted,
  network,
  recentDappUrls,
  recentDappUnavailable,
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

const FREIGHTER_BRIDGE_JS = buildNshFreighterInjectionScript();

function directoryMeta(row: DappCatalogItem): CuratedDappMeta {
  return {id:row.id,name:row.name,category:row.category,origin:row.origin,url:row.url,
    description:row.description,color:"#0F7954",iconUrl:row.iconUrl??undefined};
}
function resolveCatalogMeta(rawUrl:string):CuratedDappMeta|undefined {
 const origin=extractStrictHttpsOrigin(rawUrl);
 const row=origin&&uniqueDappByOrigin(dappCatalog(),origin);
 return row?directoryMeta(row):undefined;
}
function directoryLaunch(raw:string):string|undefined {
 try{return normalizeUntrustedDappUrl(raw).url;}catch{return;}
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
    remoteDappIconsEnabled() && validDisplayIconUrl(props.iconUrl) ? dappIconCache()[validDisplayIconUrl(props.iconUrl)!] : undefined;
  effect(() => {
    const url = validDisplayIconUrl(props.iconUrl);
    ledgerReadScopeKey(); lifecycle();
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

export function DappDiscoverScreen() {
  const segment = signal<DappTab>("discover");
  const query = signal("");
  const category = signal("All");
  const showAllPopular=signal(false);
  const popularQuery=signal("");
  const addOpen = signal(false);
  const scannerOpen = signal(false);
  const scanningWc = signal(false);
  const originInput = signal("https://app.stellar.org");
  const originError = signal<string | null>(null);
  const wcOpen = signal(false);
  const clearRecentOpen = signal(false);
  const wcUriInput = signal("");
  const wcError = signal<string | null>(null);
  const dirBusy = signal(false);
  const scopeKey=()=>JSON.stringify([network(),ledgerReadScopeKey(),lifecycle(),appLocked()]);
  let seenScope="";
  let refreshTicket=0;
  const detailView=signal<ReturnType<typeof decodeDappDetail>>(undefined);
  const detailFailed=signal(false);
  const detailPending=signal(false);
  const detailRefresh=signal(0);
  let lastDetailRefresh=0;
  let detailEpoch=0;
  const menuTarget = signal<{
    name: string;
    origin: string;
    url: string;
    description: string;
    color: string;
    iconUrl?: string;
    favorite?: SavedDapp;
    scope:string; net:NetworkId; listing?:DappCatalogItem;
  } | null>(null);

  const handleLoadDirectory = async () => {
    const mine=++refreshTicket,scope=scopeKey();
    dirBusy.set(true);
    try { await fetchDappCatalog(true); }
    catch { /* directory view reports unavailable, never substitutes another network */ }
    finally { if(mine===refreshTicket&&scope===scopeKey())dirBusy.set(false); }
  };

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
    const scope=scopeKey(),visible=activeTab()==="dapps";
    if(seenScope!==scope){
      seenScope=scope;refreshTicket++;dirBusy.set(false);menuTarget.set(null);clearRecentOpen.set(false);
      category.set("All");showAllPopular.set(false);popularQuery.set("");
      hydrateDappCatalog();
    }
    if(visible&&lifecycle()==="active"&&!appLocked())
      void Promise.resolve().then(()=>fetchDappCatalog(false)).catch(()=>{});
  });

  const catalogItems=computed(()=>dappCatalog().map(directoryMeta));
  const discoverItems=computed(()=>filterDappRows(dappCatalog(),category()==="All"?undefined:category(),query()).map(directoryMeta));
  const featuredRows=computed(()=>liveFeaturedDapps(dappCatalogState(),systemNetwork().online));
  const popularPreview=computed(()=>query().trim()?[]:featuredRows().filter(row=>discoverItems().some(item=>item.id===row.id)).slice(0,4).map(directoryMeta));
  const popularList=computed(()=>filterDappRows(featuredRows(),undefined,popularQuery()).map(directoryMeta));

  // Preserve catalog category ordering (All, defi, bridge, ...) matching ref-mobile
  const availableCategories = computed(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const item of catalogItems()) {
      const key = item.category?.trim();
      if (key && !seen.has(key)) {
        seen.add(key);
        ordered.push(key);
      }
    }
    return ["All", ...ordered];
  });

  const openApp=(rawUrl:string)=>{
    const normalized=directoryLaunch(rawUrl);
    if(!normalized){originError.set(t("dapps.invalidHttpsUrl"));return;}
    originError.set(null);
    // Only a successful browser load records a recent origin.
    openDappInBrowser(normalized);
  };
  const openDetailFor=(rawUrl:string,fallbackName?:string,fallbackDesc?:string,catalogId?:string,saved?:SavedDapp)=>{
    const url=directoryLaunch(rawUrl);if(!url)return;
    const origin=extractStrictHttpsOrigin(url);if(!origin)return;
    const row=saved?savedDappListing(saved,dappCatalog()):catalogId?
      dappCatalog().find(item=>item.id===catalogId&&item.origin===origin):
      uniqueDappByOrigin(dappCatalog(),origin);
    const meta=row?directoryMeta(row):undefined;
    menuTarget.set({name:meta?.name??fallbackName??originHost(url),origin,url,
      description:meta?.description??fallbackDesc??originHost(url),color:meta?.color??"#0F7954",
      iconUrl:meta?.iconUrl,favorite:saved??(row?savedCatalogDapp(row):undefined),scope:scopeKey(),net:network(),listing:row});
  };
  const menuCurrent=()=>{const x=menuTarget();return x&&x.net===network()&&x.scope===scopeKey()?x:undefined;};
  effect(()=>{
    const refresh=detailRefresh(),force=refresh!==lastDetailRefresh;lastDetailRefresh=refresh;
    const target=menuTarget(),ticket=++detailEpoch;
    detailView.set(undefined);detailFailed.set(false);detailPending.set(false);
    if(!target?.listing||!menuCurrent()||appLocked()||lifecycle()!=="active")return;
    const row=target.listing,net=target.net;
    const same=()=>ticket===detailEpoch&&menuCurrent()===target&&dappCatalog().some(item=>item.id===row.id&&item.url===row.url&&item.origin===row.origin);
    try{
      const cached=decodeDappDetail(JSON.parse(getBridge().getCachedDappPublicDetail(net,row.id)),net,row);
      if(cached&&same())detailView.set(cached);
    }catch{}
    if(!systemNetwork().online&&systemNetwork().kind!=="unknown"){detailFailed.set(!detailView());return;}
    detailPending.set(true);
    void Promise.resolve().then(async()=>{
      if(!same())return;
      try{
        const response=force?await getBridge().refreshDappPublicDetail(net,row.id):await getBridge().fetchDappPublicDetail(net,row.id);
        const value=decodeDappDetail(JSON.parse(response),net,row);
        if(same()){if(value)detailView.set(value);else detailFailed.set(true);}
      }catch{if(same())detailFailed.set(true);}
      finally{if(same())detailPending.set(false);}
    });
  });
  const matches=(fields:string[])=>query().normalize("NFKC").trim().toLowerCase().split(/\s+/).every(
    word=>fields.some(field=>field.normalize("NFKC").toLowerCase().includes(word)));
  const myAppsItems=computed(()=>favoriteDappEntries().map(saved=>{
    const row=savedDappListing(saved,dappCatalog()),meta=row?directoryMeta(row):undefined;
    return {key:saved.key,name:meta?.name??saved.title??originHost(saved.origin),origin:saved.origin,url:saved.launchUrl,
      description:meta?.description??originHost(saved.origin),color:meta?.color??"#0F7954",iconUrl:meta?.iconUrl,saved};
  }).filter(item=>matches([item.name,item.origin])));
  const recentItems=computed(()=>recentDappUrls().map(url=>{
    const meta=resolveCatalogMeta(url);
    return {url,name:meta?.name??originHost(url),origin:extractStrictHttpsOrigin(url)??url,
      description:meta?.description??originHost(url),color:meta?.color??"#0F7954",iconUrl:meta?.iconUrl};
  }).filter(item=>matches([item.name,item.origin])));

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
            onSelect={(id) => {showAllPopular.set(false);popularQuery.set("");segment.set(id);}}
          />

          <SearchBar
            value={showAllPopular()?popularQuery():query()}
            placeholder={showAllPopular()?t("dapps.catalog.searchPopular"):t("dapps.search")}
            onChange={(v) => showAllPopular()?popularQuery.set(v):query.set(v)}
          />

          <If when={segment() === "discover"}>
            <View style={{ gap: 14 }}>
              <If when={showAllPopular()}>
                <View style={{flexDirection:"row",alignItems:"center",gap:8}}>
                  <IconButton icon="arrowLeft" accessibilityLabel={t("common.back")} onPress={()=>{showAllPopular.set(false);popularQuery.set("");}}/>
                  <Text style={{fontSize:16,fontWeight:"700",color:appTheme().colors.textPrimary}}>{t("dapps.catalog.popular")}</Text>
                </View>
              </If>
              <If when={!showAllPopular()}>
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

              </If>
              <If when={!showAllPopular()&&popularPreview().length>0}>
                <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between"}}>
                  <Text style={{fontSize:16,fontWeight:"700",color:appTheme().colors.textPrimary}}>{t("dapps.catalog.popular")}</Text>
                  <If when={featuredRows().length>4}>
                    <FresnicaButton label={t("dapps.catalog.viewAll")} variant="secondary" compact={true} onPress={()=>{popularQuery.set("");showAllPopular.set(true);}}/>
                  </If>
                </View>
                <View style={{flexDirection:"row",flexWrap:"wrap",justifyContent:"space-between",rowGap:8}}>
                  <Each of={popularPreview()} key={item=>item.id}>
                    {(item)=><View style={{width:"49%"}}><GroupedCard>
                      <ListRow leading={<DappIconTile name={item().name} color={item().color} iconUrl={item().iconUrl} size={36} radius={10}/>}
                        title={item().name} subtitle={originHost(item().origin)} onPress={()=>openApp(item().url)}/>
                    </GroupedCard></View>}
                  </Each>
                </View>
                <Text style={{fontSize:16,fontWeight:"700",color:appTheme().colors.textPrimary}}>{t("dapps.catalog.allApps")}</Text>
              </If>
              <If when={dappCatalogState().status==="cached"}>
                <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("dapps.catalog.stale")}</Text>
              </If>
              <If when={dappCatalogState().status==="failed"}>
                <StateView icon="link2" title={t("dapps.catalog.unavailable")} message={t("dapps.catalog.refresh")}/>
              </If>
              <If when={dappCatalogState().status==="fresh"&&(showAllPopular()?popularList():discoverItems()).length===0}>
                <Text style={{fontSize:13,color:appTheme().colors.textSecondary}}>{t(query().trim()||category()!=="All"||showAllPopular()?"dapps.catalog.noMatch":"dapps.catalog.empty")}</Text>
              </If>
              <GroupedCard>
                <Each of={showAllPopular()?popularList():discoverItems()} key={(item) => item.id}>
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
                          onPress={() => openDetailFor(item().url, item().name, item().description,item().id)}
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
                          onPress={() => openDetailFor(grant().url, grant().name, grant().description,grant().saved.catalogId,grant().saved)}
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
            <If when={recentDappUnavailable()}><Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("dapps.website.recentUnavailable")}</Text></If>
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
                const normalized = directoryLaunch(originInput());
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
            void clearRecentDappUrls(network());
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

      {/* Official-style DappDetailSheet */}
      <BottomSheet
        open={menuTarget() !== null}
        title={menuTarget()?.name ?? t("dapps.manage")}
        headerTrailing={menuTarget()?.listing?<IconButton icon="refreshCw" accessibilityLabel={t("dapps.details.retry")} disabled={detailPending()} onPress={()=>detailRefresh.set(detailRefresh()+1)}/>:undefined}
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
              <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("dapps.details.untrusted")}</Text>
              <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("dapps.permission.network")}: {t(target().net==="mainnet"?"networkManage.name.stellar-mainnet":"networkManage.name.stellar-testnet")}</Text>
              <Text style={{ fontSize: 13, lineHeight: 19, color: appTheme().colors.textSecondary }}>
                {detailView()?.detail.longDescription??(target().description.startsWith("dapps.desc")?t(target().description):target().description)}
              </Text>
              <If when={detailView()}>
                {(info)=><View style={{gap:4}}>
                  <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("dapps.details.developer")}</Text>
                  <Text style={{fontSize:13,color:appTheme().colors.textPrimary}}>{info().detail.developerName}</Text>
                  <Each of={[
                    {translationKey:"dapps.details.website" as const,url:info().detail.developerWebsite},
                    {translationKey:"dapps.details.terms" as const,url:info().detail.termsUrl},
                    {translationKey:"dapps.details.privacy" as const,url:info().detail.privacyUrl},
                    {translationKey:"dapps.details.support" as const,url:info().detail.supportUrl},
                  ].filter(row=>!!row.url)} key={row=>row.translationKey}>
                    {(row)=><View style={{gap:4}}>
                      <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t(row().translationKey)}</Text>
                      <ListRow title={row().url??""} trailing={<IconButton icon="copy" size={16} accessibilityLabel={t("dapps.copyUrl")} onPress={()=>{if(menuCurrent()&&row().url)void Clipboard.writeText(row().url!);}}/>}/>
                    </View>}
                  </Each>
                  <If when={!!info().detail.supportedNetworks?.length}>
                    <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("dapps.details.networks")}: {info().detail.supportedNetworks?.map(id=>t(id==="stellar-mainnet"?"networkManage.name.stellar-mainnet":"networkManage.name.stellar-testnet")).join(" / ")}</Text>
                  </If>
                  <If when={info().stale}><Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("dapps.details.cached")}</Text></If>
                </View>}
              </If>
              <If when={detailPending()&&!detailView()}><Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("dapps.details.loading")}</Text></If>
              <If when={detailFailed()&&!detailView()}>
                <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("dapps.details.unavailable")}</Text>
              </If>
              <FresnicaButton
                label={t("dapps.openInBrowser")}
                onPress={() => {
                  const x=menuCurrent();if(!x)return;
                  menuTarget.set(null);
                  openApp(x.url);
                }}
              />
              <If when={target().favorite}>
                <FresnicaButton
                  label={favoriteDappEntries().some(row=>row.key===target().favorite?.key)?t("dapps.removeFavorite"):t("dapps.addFavorite")}
                  variant="secondary" icon="star"
                  onPress={()=>{const x=menuCurrent();if(x?.favorite)void toggleFavoriteDapp(x.favorite,x.net);}}
                />
              </If>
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
                    const x=menuCurrent();if(!x)return;revokeDapp(x.origin);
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
  target: TrustedDappMessage;
  messageId: string | number;
  origin: string;
}

interface PendingSignUi {
  kind: "transaction" | "message" | "authorization" | "track-contract" | "add-asset";
  target: TrustedDappMessage;
  deadline: number;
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
  contractId?: string;
  assetRequest?: {
    code: string;
    issuer: string;
    canonicalAsset: string;
    resultContractId: string;
    prepId?: string;
    feeXlm?: string;
    limit?: string | null;
    clawbackEnabled?: boolean | null;
    loading: boolean;
  };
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
  const nativeTransport = getNativeTrustedDappTransport();
  const pendingNotification = signal<NotificationReview|null>(null);
  const notificationOwner = createDappNotificationOwner({native:nativeTransport?.notification,publish:value=>pendingNotification.set(value)});
  // Saved connection is still manageable in Settings, but it cannot indicate a
  // live privileged connection on an unverified embedded transport.
  const connectedFlag = signal(false);
  let signTimer: ReturnType<typeof setTimeout>|undefined;
  let permissionTimer: ReturnType<typeof setTimeout>|undefined;
  const targetLive=(target:TrustedDappMessage)=>{
    try{return target.isCurrent()&&target.deadlineMonotonicMs>performance.now();}catch{return false;}
  };
  const clearPermission=()=>{if(permissionTimer!==undefined)clearTimeout(permissionTimer);permissionTimer=undefined;pendingPermission.set(null);};

  let webViewRef: WebViewRef | null = null;
  let trustedViewId: number | null = null;
  const useTrustedWebView = Boolean(nativeTransport);
  const retireNativeView = () => {
    if (trustedViewId !== null) {
      try {
        TrustedWebViewNative.retire(trustedViewId);
      } catch {
        // Ignore if native view already torn down
      }
    }
  };
  let appearanceRequest = 0;
  const clearChrome = () => {
    appearanceRequest++;
    pageChrome.set(null);
    props.onChromeChange(null);
  };
  const sampleChrome = async (url: string) => {
    const target = webViewRef;
    if (!target || lifecycle()!=="active" || !browserUsable() || !strictOrigin || extractStrictHttpsOrigin(url) !== strictOrigin) return;
    const request = ++appearanceRequest;
    try {
      const result = await target.evaluate(DAPP_BROWSER_BACKGROUND_SAMPLE, { timeout: 1200 });
      if (appearanceRequest !== request || webViewRef !== target || currentUrl() !== url || navLoading() || lifecycle()!=="active" || !browserUsable()) return;
      const value = readDappBrowserChrome(result.value);
      if(pageChrome()?.background!==value?.background){
        pageChrome.set(value);
        props.onChromeChange(value);
      }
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

  // NSH 0.10.1 has no trusted frame/document-bound appearance message.
  // Use the real WebView evaluation API for cosmetic-only sampling while
  // focused, serial and bounded; no page message grants any privilege.
  effect(()=>{
    const url=currentUrl(),usable=browserUsable()&&lifecycle()==="active",loading=navLoading();
    if(!usable||loading||extractStrictHttpsOrigin(url)!==strictOrigin)return;
    let closed=false;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const later=()=>{
      timer=setTimeout(async()=>{
        if(closed||lifecycle()!=="active"||!browserUsable()||navLoading()||currentUrl()!==url)return;
        await sampleChrome(url);
        if(!closed)later();
      },1200);
    };
    later();
    return ()=>{closed=true;if(timer!==undefined)clearTimeout(timer);appearanceRequest++;};
  });

  const retirePendingSign = () => {
    signLifetime.retire();
    if(signTimer!==undefined)clearTimeout(signTimer);signTimer=undefined;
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
    const tView = trustedViewId;
    const url = currentUrl();
    const stillCurrent = signLifetime.capture(() => browserUsable() && pendingSign() === req && targetLive(req.target) && req.deadline>performance.now() &&
      (useTrustedWebView ? (tView !== null && trustedViewId === tView) : (view !== null && webViewRef === view)) && signingSession !== null && signingSession === session &&
      currentUrl() === url && extractStrictHttpsOrigin(url) === req.origin &&
      signingSession.isLive() && signingSession.isReadConnected());
    const sendCompletion = (result: Parameters<NonNullable<typeof signingSession>["finishSign"]>[0]) => {
      if (!stillCurrent()) return;
      const reply = signingSession?.finishSign(result);
      if (reply && (req.messageId === undefined || reply.messagedId === req.messageId)) sendReply(reply,req.target);
    };
    return { stillCurrent, sendCompletion };
  };

  cleanup(() => {
    disposed = true;
    retireNativeView();
    notificationOwner.retire();clearPermission();retirePendingSign();
    session?.revoke();
    session = null;
  });

  effect(() => {
    if (browserUsable()) return;
    // Retire the native session synchronously, even if foreground resumes
    // before the next microtask. UI teardown never restores old authority.
    retireNativeView();
    signLifetime.retire();session?.revoke();session=null;
    const oldNotification=pendingNotification(),oldPermission=pendingPermission(),oldSign=pendingSign();
    queueMicrotask(() => {
      if(disposed)return;
      if(pendingNotification()===oldNotification)notificationOwner.retire();
      if(pendingPermission()===oldPermission)clearPermission();
      if(pendingSign()===oldSign)retirePendingSign();
      if(!session)connectedFlag.set(false);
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

  const sendReply = (response: BridgeResponse,target:TrustedDappMessage) => {
    if(!browserUsable())return;
    replyTrustedDappMessage(target,response);
  };
  const startSign = (request:PendingSignUi) => {
    if(signTimer!==undefined)clearTimeout(signTimer);
    pendingSign.set(request);
    const expire=()=>{
      if(pendingSign()!==request)return;
      const remaining=request.deadline-performance.now();
      if(remaining>0&&targetLive(request.target)){signTimer=setTimeout(expire,remaining);return;}
      const reply=session?.finishSign({status:"failed",error:"request-expired"});
      if(reply)sendReply(reply,request.target);
      retirePendingSign();bridgeStatus.set(t("dapps.signMessage.expired"));
    };
    expire();
  };

  const ensureSession = () => {
    const sel = buildDappSelection(selectionRevision);
    if (!nativeTransport || !sel || !strictOrigin) {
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
      persistedNotificationAllowed: () => isDappOriginGranted(strictOrigin),
      notificationNow: nativeTransport.notification?.now,
    });
    return session;
  };

  // Initialize session on mount and recreate if wallet or network changes (no signal writes inside effect)
  let lastWalletKey = JSON.stringify([network(), selectedWallet()?.name, selectedWallet()?.address, activeHorizonUrl()]);
  let lastRememberedGrant=isDappOriginGranted(strictOrigin);
  ensureSession();
  effect(() => {
    const w = selectedWallet();
    const net = network();
    const key = JSON.stringify([net, w?.name, w?.address, activeHorizonUrl()]);
    const remembered=isDappOriginGranted(strictOrigin),revoked=lastRememberedGrant&&!remembered;
    lastRememberedGrant=remembered;
    if (key !== lastWalletKey || revoked) {
      selectionRevision += 1;
      lastWalletKey = key;
      signLifetime.retire();
      const retired=pendingSign(),oldNotification=pendingNotification(),oldPermission=pendingPermission();
      queueMicrotask(() => {
        if(disposed)return;
        if(pendingSign()===retired)retirePendingSign();
        if(pendingNotification()===oldNotification)notificationOwner.retire();
        if(pendingPermission()===oldPermission)clearPermission();
        connectedFlag.set(Boolean(session?.isReadConnected()));
      });
      session?.revoke();
      session = null;
      ensureSession();
    }
  });

  const handleDecision = (decision: BridgeDecision,target:TrustedDappMessage) => {
    if (decision.kind === "drop" || !targetLive(target)) return;
    if(decision.kind==="notification"){
      const currentSession=session;
      notificationOwner.receive(decision,{
        origin:target.origin,
        isCurrent:()=>browserUsable()&&targetLive(target)&&session===currentSession&&currentUrl()!==""&&extractStrictHttpsOrigin(currentUrl())===target.origin&&Boolean(currentSession?.isLive()),
        allowed:()=>Boolean(currentSession?.notificationAllowed()),
        reply:response=>{replyTrustedDappMessage(target,response);},
      });
      return;
    }
    if (decision.kind === "respond") {
      sendReply(decision.response,target);
      if (session) connectedFlag.set(session.isReadConnected());
      return;
    }
    if (decision.kind === "permission") {
      const permission={revision:selectionRevision,messageId:decision.messageId,origin:decision.origin,target};
      clearPermission();pendingPermission.set(permission);
      const expire=()=>{
        if(pendingPermission()!==permission)return;
        const remaining=target.deadlineMonotonicMs-performance.now();
        if(remaining>0&&targetLive(target)){permissionTimer=setTimeout(expire,remaining);return;}
        session?.resolvePermission(false);clearPermission();
      };expire();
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
          kind: "transaction",target,deadline:Math.min(target.deadlineMonotonicMs,performance.now()+120_000),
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
        startSign(request);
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
        if (reply) sendReply(reply,target);
        bridgeStatus.set(t("dapps.invalidTx", { message: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }
    if (decision.kind === "sign-message") {
      signError.set(null);
      dappPasscode.set("");
      startSign({
        kind: "message",target,deadline:target.deadlineMonotonicMs,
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
        startSign({
          kind: "authorization",target,deadline:Math.min(target.deadlineMonotonicMs,performance.now()+120_000),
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
        if (reply) sendReply(reply,target);
        bridgeStatus.set(t("dapps.invalidAuth", { message: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }
    if (decision.kind === "track-contract") {
      signError.set(null);
      dappPasscode.set("");
      txPreflightWarnings.set([]);
      txPreflightNote.set("");
      txReviewPacket.set(null);
      const cid = validateDappContractId(decision.contractId);
      if (!cid || !selectedWallet()) {
        const reply = session?.finishSign({ status: "failed", error: "asset-failed" });
        if (reply) sendReply(reply, target);
        return;
      }
      startSign({
        kind: "track-contract",
        target,
        deadline: Math.min(target.deadlineMonotonicMs, performance.now() + 120_000),
        origin: decision.origin,
        contractId: cid,
      });
      return;
    }
    if (decision.kind === "add-asset") {
      signError.set(null);
      dappPasscode.set("");
      txPreflightWarnings.set([]);
      txPreflightNote.set("");
      txReviewPacket.set(null);
      const w = selectedWallet();
      const validated = validateDappClassicAsset(decision.code, decision.issuer, decision.contractId);
      if (!w || isReadOnlyWallet(w) || !validated) {
        const reply = session?.finishSign({ status: "failed", error: "asset-failed" });
        if (reply) sendReply(reply, target);
        return;
      }
      const request: PendingSignUi = {
        kind: "add-asset",
        target,
        deadline: Math.min(target.deadlineMonotonicMs, performance.now() + 120_000),
        origin: decision.origin,
        assetRequest: {
          code: validated.code,
          issuer: validated.issuer,
          canonicalAsset: validated.canonicalAsset,
          resultContractId: validated.resultContractId,
          loading: true,
        },
      };
      startSign(request);
      const { stillCurrent, sendCompletion } = captureSigning(request);
      void prepareTrustlineOp(validated.canonicalAsset, "add", "").then((prepared) => {
        if (!stillCurrent()) return;
        if (!prepared.prepId || !reviewMatchesRequestedTrustline(prepared.review, validated)) {
          sendCompletion({ status: "failed", error: "asset-failed" });
          retirePendingSign();
          return;
        }
        const updated: PendingSignUi = {
          ...request,
          assetRequest: {
            code: validated.code,
            issuer: validated.issuer,
            canonicalAsset: validated.canonicalAsset,
            resultContractId: validated.resultContractId,
            prepId: prepared.prepId,
            feeXlm: prepared.review.feeXlm,
            limit: prepared.review.limit,
            clawbackEnabled: prepared.review.clawbackEnabled,
            loading: false,
          },
        };
        pendingSign.set(updated);
      }).catch(() => {
        if (!stillCurrent()) return;
        sendCompletion({ status: "failed", error: "asset-failed" });
        retirePendingSign();
      });
      return;
    }
    const reply = session?.finishSign({ status: "failed", error: "asset-failed" });
    if (reply) sendReply(reply, target);
  };

  const handleWebViewMessage = (event: unknown) => {
    if (!browserUsable() || navLoading()) return;
    const origin=extractStrictHttpsOrigin(currentUrl());
    if(!origin||origin!==strictOrigin)return;
    const target=readTrustedDappMessage(nativeTransport,event,origin);
    if(!target)return;
    const s=ensureSession();if(!s)return;
    handleDecision(s.receive(target.raw,target.origin),target);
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
    if (useTrustedWebView) {
      if (trustedViewId === null) return;
      retireNativeView();
      notificationOwner.retire();clearPermission();retirePendingSign();
      session?.reset();
      TrustedWebViewNative.navigate(trustedViewId, action, "");
      return;
    }
    if (!webViewRef) return;
    notificationOwner.retire();clearPermission();retirePendingSign();
    session?.reset();
    if (action === "back") webViewRef.goBack();
    if (action === "forward") webViewRef.goForward();
    if (action === "reload") webViewRef.reload();
  };

  const closeBrowser = () => {
    retireNativeView();
    clearChrome();
    session?.revoke();
    session = null;
    notificationOwner.retire();clearPermission();retirePendingSign();
    menuOpen.set(false);
    const ret = fexReturnTab();
    fexReturnTab.set(null);
    dappsStack.pop();
    if (isFexPage && ret && ret !== "dapps") {
      activatePrimaryTab(ret);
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
        const hasView = useTrustedWebView ? trustedViewId !== null : Boolean(webViewRef);
        const action = back.consume(Boolean(hasView && canGoBack()), Boolean(hasView && canGoForward()));
        if (pendingSign()) {
          handleRejectSign();
          return true;
        }
        if(pendingNotification()){notificationOwner.answer(pendingNotification()!,false);return true;}
        if (pendingPermission()) {
          const perm=pendingPermission()!;
          const dec = session?.resolvePermission(false);
          if (dec && dec.kind === "respond") sendReply(dec.response,perm.target);
          clearPermission();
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
    clearPermission();
    if (!perm || !browserUsable() || !targetLive(perm.target) || !session || !session.isLive() || perm.revision !== selectionRevision ||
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
      sendReply({source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: perm.messageId, error: "permission-not-saved"},perm.target);
    } else sendReply(decision.response,perm.target);
    connectedFlag.set(session.isReadConnected());
  };

  const handleRejectPermission = () => {
    const perm=pendingPermission();const dec = session?.resolvePermission(false);
    clearPermission();
    if (perm && dec && dec.kind === "respond") sendReply(dec.response,perm.target);
    if (session) connectedFlag.set(session.isReadConnected());
  };

  const handleApproveSign = async () => {
    const req = pendingSign();
    const w = selectedWallet();
    if (!req || !w || signBusy()) return;
    const { stillCurrent, sendCompletion } = captureSigning(req);
    if (!stillCurrent()) return;
    if (req.kind === "track-contract" && req.contractId) {
      signBusy.set(true);
      signError.set(null);
      try {
        const rec = await trackContractToken(req.contractId);
        if (!stillCurrent()) return;
        if (rec.contractId === req.contractId) {
          sendCompletion({ status: "asset-added", contractId: rec.contractId });
        } else {
          sendCompletion({ status: "failed", error: "asset-failed" });
        }
        retirePendingSign();
      } catch (err) {
        if (stillCurrent()) {
          signError.set(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (stillCurrent()) signBusy.set(false);
      }
      return;
    }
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
      } else if (req.kind === "add-asset" && req.assetRequest) {
        if (req.assetRequest.loading || !req.assetRequest.prepId) {
          signError.set(t("dapps.sign.reviewExpired"));
          return;
        }
        const res = await submitTrustlineOp(
          req.assetRequest.prepId,
          pass,
          `Add ${req.assetRequest.code}`,
        );
        if (!stillCurrent()) return;
        sendCompletion(mapTrustlineSubmitToDappCompletion(res, req.assetRequest.resultContractId));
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
        const res = await signSep53WithBiometrics(req.message, attempt);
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
        const res = await signReviewedAuthEntryWithBiometrics(pkt.reviewId, req.authEntryXdr, summary, attempt);
        sendCompletion({ status: "authorization-signed", signature: res.signature, signerAddress: res.signerAddress });
      } else if (req.kind === "add-asset" && req.assetRequest) {
        if (req.assetRequest.loading || !req.assetRequest.prepId) {
          signError.set(t("dapps.sign.reviewExpired"));
          return;
        }
        const res = await submitTrustlineWithBiometrics(
          req.assetRequest.prepId,
          `Add ${req.assetRequest.code}`,
          attempt,
        );
        if (!attempt.isCurrent()) return;
        sendCompletion(mapTrustlineSubmitToDappCompletion(res, req.assetRequest.resultContractId));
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
    notificationOwner.retire();clearPermission();retirePendingSign();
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
        <If
          when={useTrustedWebView}
          else={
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
            notificationOwner.retire();clearPermission();retirePendingSign();
            clearChrome();
            navLoading.set(true);
            updateNav(e);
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
              if(extractStrictHttpsOrigin(e.url)===strictOrigin)void recordRecentDapp(e.url);
            }
          }}
          onNavigationStateChange={(e) => {
            const urlChanged = Boolean(e.url) && currentUrl() !== e.url;
            if (urlChanged) {
              notificationOwner.retire();clearPermission();retirePendingSign();
              session?.reset();
              clearChrome();
            }
            updateNav(e);
            if (urlChanged && !e.loading && !navLoading()) void sampleChrome(e.url);
          }}
          onMessage={handleWebViewMessage}
          onError={(e) => {
            notificationOwner.retire();clearPermission();retirePendingSign();
            session?.reset();
            clearChrome();
            navLoading.set(false);
            bridgeStatus.set(t("dapps.webviewError", { code: e.code ?? "err", message: e.message }));
          }}
          style={{ flex: 1 }}
        />
          }
        >
          <TrustedWebView
            allowedOrigin={strictOrigin}
            injectedJavaScript={FREIGHTER_BRIDGE_JS}
            url={launchUrl}
            onReady={(e) => {
              trustedViewId = e.viewId;
            }}
            onLoadStart={(e) => {
              trustedViewId = e.viewId;
              notificationOwner.retire();clearPermission();retirePendingSign();
              clearChrome();
              navLoading.set(true);
              if (e.url) currentUrl.set(e.url);
              session?.reset();
            }}
            onLoadEnd={(e) => {
              trustedViewId = e.viewId;
              navLoading.set(false);
              if (e.url) {
                currentUrl.set(e.url);
                if (extractStrictHttpsOrigin(e.url) === strictOrigin) void recordRecentDapp(e.url);
              }
            }}
            onNavigation={(e) => {
              trustedViewId = e.viewId;
              const urlChanged = Boolean(e.url) && currentUrl() !== e.url;
              if (urlChanged) {
                notificationOwner.retire();clearPermission();retirePendingSign();
                session?.reset();
                clearChrome();
              }
              navLoading.set(Boolean(e.loading));
              updateNav({
                url: e.url,
                title: e.title,
                canGoBack: e.canGoBack,
                canGoForward: e.canGoForward,
                loading: e.loading,
              });
            }}
            onTrustedMessage={handleWebViewMessage}
            onError={(e) => {
              trustedViewId = e.viewId;
              notificationOwner.retire();clearPermission();retirePendingSign();
              session?.reset();
              clearChrome();
              navLoading.set(false);
              bridgeStatus.set(t("dapps.webviewError", { code: e.code ?? "err", message: e.message }));
            }}
            style={{ flex: 1 }}
          />
        </If>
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

      <BottomSheet open={pendingNotification()!==null} title={t("dapps.notification.title")} onClose={()=>{const request=pendingNotification();if(request)notificationOwner.answer(request,false);}}>
        <If when={pendingNotification()}>{request=><View style={{gap:12}}>
          <Text style={{color:appTheme().colors.textPrimary}}>{request().origin}</Text>
          <Text style={{color:appTheme().colors.textPrimary}}>{request().title}</Text>
          <Text style={{color:appTheme().colors.textSecondary}}>{request().body}</Text>
          <FresnicaButton label={t("dapps.notification.allow")} onPress={()=>notificationOwner.answer(request(),true)}/>
          <FresnicaButton label={t("common.cancel")} variant="secondary" onPress={()=>notificationOwner.answer(request(),false)}/>
        </View>}</If>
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
              : pendingSign()?.kind === "track-contract"
                ? t("dapps.contract.title")
                : pendingSign()?.kind === "add-asset"
                  ? t("home.addAsset")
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
                      : req().kind === "track-contract"
                        ? t("dapps.contract.title")
                        : req().kind === "add-asset"
                          ? t("home.addAsset")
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
                      : req().kind === "track-contract"
                        ? [
                            { label: t("dapps.sign.origin"), value: req().origin },
                            { label: t("dapps.network"), value: networkDisplayLabel(network()) },
                            {
                              label: t("dapps.account"),
                              value: `${walletDisplayName(selectedWallet())} (${shortAddress(selectedWallet()?.address ?? "")})`,
                            },
                            { label: t("dapps.sign.contract"), value: shortAddress(req().contractId ?? "") },
                          ]
                        : req().kind === "add-asset"
                          ? [
                              { label: t("dapps.sign.origin"), value: req().origin },
                              { label: t("dapps.network"), value: networkDisplayLabel(network()) },
                              {
                                label: t("dapps.account"),
                                value: `${walletDisplayName(selectedWallet())} (${shortAddress(selectedWallet()?.address ?? "")})`,
                              },
                              { label: t("assets.code"), value: req().assetRequest?.code ?? "" },
                              { label: t("assets.issuer"), value: shortAddress(req().assetRequest?.issuer ?? "") },
                              {
                                label: t("common.fee"),
                                value: req().assetRequest?.loading
                                  ? t("common.loading")
                                  : `${req().assetRequest?.feeXlm ?? "0.00001"} XLM`,
                              },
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

              <If when={req().kind !== "track-contract" && isReadOnlyWallet(selectedWallet())}>
                <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>
                  {t("dapps.sign.readOnlyBlocked")}
                </Text>
              </If>

              <If when={req().kind !== "track-contract" && !isReadOnlyWallet(selectedWallet())}>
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
                  label={req().kind === "track-contract" ? t("dapps.contract.confirm") : t("dapps.sign.approve")}
                  disabled={
                    signBusy() ||
                    (req().kind !== "track-contract" && isReadOnlyWallet(selectedWallet())) ||
                    (req().kind === "add-asset" && Boolean(req().assetRequest?.loading || !req().assetRequest?.prepId))
                  }
                  onPress={() => void handleApproveSign()}
                />
                <If when={req().kind !== "track-contract" && canUseBiometricTxSigning() && !isReadOnlyWallet(selectedWallet())}>
                  <FresnicaButton
                    label={t("dapps.sign.biometric")}
                    variant="secondary"
                    disabled={
                      signBusy() ||
                      (req().kind === "add-asset" && Boolean(req().assetRequest?.loading || !req().assetRequest?.prepId))
                    }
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
