import {exactDappGrant} from "../core/dappGrantIdentity";
import { createDappRecentHistory } from "../core/ref/dappRecentHistory";
import { DAPP_DETAIL_RETRY_MS,DAPP_ICON_FAILURE_TTL_MS,DAPP_ICON_WINNER_TTL_MS } from "../core/ref/dappDetails";
import { createScopedCatalogOwner,emptyCatalogView,emptyDappFavorites,emptyDappRecents,normalizeFavorites,normalizeRecents,
  migrateLegacyFavorites,migrateLegacyOrigins,toggleSavedDapp,validDisplayIconUrl,validatedDappDataUri,
  type DappFavorites,type DappRecents,type SavedDapp,type CatalogView } from "../core/scopedDappDirectory";
import {createHistoryWindowOwner,enrichHistorySnapshot,projectHistoryDetail,type RawPage,type TimelineState,type HistoryDetailResult} from "../core/history/historyWindow";
import type {HistoryOperationEffects} from "../core/history/HistoryGateway";
import {createQuoteLifecycle} from "../core/quoteLifecycle";
import {syncAccountAvatars,stopAccountAvatars} from "./accountAvatars";
import { appendWalletOrder, chosenWallet, exactWallet, moveWalletOrder, orderedWallets, removeWalletDefault, walletIdentity, type WalletDefaults, type WalletTarget } from "../core/accountManagement";
import { Storage, computed, lifecycle, network as systemNetwork, setColorScheme, setTheme, signal } from "nsh";
import { createWalletLedgerCoordinator } from "../core/ledgerRead/walletLedgerCoordinator";
import { ledgerAccountId, ledgerScopeKey, type LedgerScope, type ReadTicket } from "../core/ledgerRead/readOwnership";
import { NodeReadError } from "../core/ledgerRead/NodeReadError";
import type { NativeLedgerTransport } from "../core/ledgerRead/nativeAccountEffects";
import type { AccountSyncMode } from "../core/ledgerRead/AccountEffects";
import type { NodeReadSession } from "../core/ledgerRead/createNodeReadSession";
import { nodeReadError } from "../core/ledgerRead/nativeAccountEffects";
import type { SubmissionAccount, SubmissionJournalTransport } from "../core/submission/bindSubmissionRecovery";
import { decodeJournal, blockingSubmission, journalRow, type SubmissionJournalRow } from "../core/submission/journal";
import type { LedgerObservation } from "../core/submission/startPostSubmitReadConvergence";
import { assertNewProtectionPassphrase } from "../core/ref/newPassphrasePolicy";
import { createProtectionMutex, DEFAULT_SECURITY_PREFERENCES, isAllowedAutoLockTimeoutSec, securityCodeError } from "../core/securityPolicy";
import { derivePathPaymentProtection, selectBestPathPaymentQuote } from "../core/ref/quotePolicy";
import type { PathPaymentQuoteRequest, PathPaymentQuote } from "../core/ref/pathPaymentTypes";
import type { StellarPaymentAsset } from "../core/ref/stellarTypes";
import { activityRowsForScope, recordScopedSubmission, type ActivityScope, type ScopedSessionSubmission } from "../core/activityScope";
import { FresnicaBridge, FresnicaQr } from "fresnica/native";
import { clearSensitiveClipboard, copySensitiveText, getPrivacyShieldCapabilities, setScreenCaptureProtected } from "nsh-privacy-shield";
import { prefersActivityFexShortcut } from "../core/ref/generalPreferences";
import { LocalAuth } from "nsh-biometrics";
import { SecureStorage } from "nsh-secure-storage";
import { rustBackend } from "nsh-secure-storage/rust";
import { locale, t, type LocaleId } from "../i18n";
import { appThemeOf, toNshTheme, type ThemeAccentId } from "../ui/theme";
import {
  NETWORKS,
  normalizeHorizonEndpoint,
} from "../core/ref/networkPreferences";
import {
  type MnemonicBackupVerificationState,
} from "../core/ref/mnemonicBackupVerificationState";
import {
  formatHomeAmount,
} from "../core/formatHomeAmount";
import {
  defaultHomeAssetFilters,
  type HomeAssetFilters,
} from "../core/homeAssetFilters";
import {
  projectNativeBalanceBreakdown,
  type NativeBalanceBreakdown,
} from "../core/nativeBalanceBreakdown";
import {
  completeVerifiedSessionUnlock,
  createSessionLockState,
  markSessionLocked,
  recordSessionBackground,
  resumeSession,
  type SessionLockState,
} from "../core/sessionLockState";
import { logEvent } from "./logger";
import { activeTab, dappsStack, homeStack, settingsStack, resetAllStacks, activeDappUrl, addAssetSheetOpen } from "./navigation";

export { activeTab };
import {
  clearXlmQuoteCache,
  estimateFiat,
  fetchCoinGeckoXlmQuote,
  formatFiatDisplay,
  formatUnitRate,
  hasCustomXlmQuoteFetcher,
  isQuoteFresh,
  setXlmQuoteFetcher,
  type FiatCurrency,
  type XlmQuote,
} from "./valuation";

export {
  clearXlmQuoteCache,
  estimateFiat,
  formatFiatDisplay,
  formatUnitRate,
  setXlmQuoteFetcher,
  type FiatCurrency,
  type XlmQuote,
};
import type {
  AnchorDiscoveryInfo,
  AssetCatalogEntry,
  BalanceSnapshot,
  ClaimableBalanceRecord,
  ContractTokenRecord,
  DappTxPreflightResult,
  ContactRecord,
  ContractInterfaceInfo,
  CustomTxReview,
  FeeBumpReview,
  DappCatalogItem,
  DappGrant,
  HistoryOperation,
  HistorySnapshot,
  HorizonHealthState,
  AuthEntrySignatureResult,
  InspectedAuthEntry,
  InspectedExternalXdr,
  LiquidityPoolRecord,
  NetworkConfigInfo,
  NetworkId,
  NetworkNodesState,
  NodeProbeResult,
  OfferReview,
  OpenOfferRecord,
  OrderBookSnapshot,
  PairTradesSnapshot,
  ParsedSep7Uri,
  PaymentMemoType,
  PaymentReview,
  PendingTx,
  RevealedBackup,
  SdkVersionInfo,
  Sep53SignatureResult,
  SessionSubmission,
  SubmitResult,
  SwapQuoteResult,
  ThemeMode,
  TrustlineReview,
  WalletSummary,
} from "../types";

let _bridge: FresnicaBridge | null = null;
export function getBridge(): FresnicaBridge {
  if (!_bridge) _bridge = new FresnicaBridge();
  return _bridge;
}

const localAuth = new LocalAuth();
const reviewedLocalAuth = new LocalAuth();
type LocalAuthLike = Pick<LocalAuth, "isDeviceSupported" | "canCheckBiometrics" | "authenticate" | "stopAuthentication">;
type SecureStoreLike = Pick<SecureStorage, "read" | "write" | "delete" | "containsKey">;
let _localAuthOverride: LocalAuthLike | null = null;
let _secureStoreOverride: SecureStoreLike | null = null;
let _screenCaptureOverride: ((enabled: boolean) => boolean) | null = null;
let _privacyCapsOverride: ReturnType<typeof getPrivacyShieldCapabilities> | null = null;
let _prefsWriterOverride: ((payload: string) => void) | null = null;

function activeLocalAuth(): LocalAuthLike {
  return _localAuthOverride ?? localAuth;
}
function readPrivacyShieldCaps() {
  return _privacyCapsOverride ?? getPrivacyShieldCapabilities();
}
function applyNativeScreenCapture(enabled: boolean): boolean {
  if (_screenCaptureOverride) return _screenCaptureOverride(enabled) === true;
  return setScreenCaptureProtected(enabled) === true;
}

export function setSecureStoreForTest(store: SecureStoreLike | null): void {
  _secureStoreOverride = store;
}
export function setLocalAuthForTest(auth: LocalAuthLike | null): void {
  _localAuthOverride = auth;
}
export function setScreenCaptureNativeAdapterForTest(
  fn: ((enabled: boolean) => boolean) | null,
  caps?: ReturnType<typeof getPrivacyShieldCapabilities> | null,
): void {
  _screenCaptureOverride = fn;
  if (caps !== undefined) {
    _privacyCapsOverride = caps;
    privacyShieldCaps.set(readPrivacyShieldCaps());
  }
}
export function setPrefsWriterForTest(fn: ((payload: string) => void) | null): void {
  _prefsWriterOverride = fn;
}

let _secureStore: SecureStorage | null = null;
function getSecureStore(): SecureStoreLike {
  if (_secureStoreOverride) return _secureStoreOverride;
  if (!_secureStore) {
    _secureStore = getBridge().persistent
      ? new SecureStorage({ backend: rustBackend })
      : SecureStorage.memory();
  }
  return _secureStore;
}

function sysAuthKeyName(walletName: string): string {
  return `fresnica:sysauth:v2:${walletName}`;
}

function sysAuthReceiptName(walletName: string): string {
  return `fresnica:sysauth-receipt:v1:${walletName}`;
}

function legacySysAuthKeyName(net: NetworkId, walletName: string): string {
  return `fresnica:sysauth:${net}:${walletName}`;
}

const PREFS_KEY = "fresnica:prefs:v4";

export const accountPickerOpen = signal<boolean>(false);
export const network = signal<NetworkId>("mainnet");
export const themeMode = signal<ThemeMode>("light");
export const accentTheme = signal<ThemeAccentId>("emerald");
export const discreetMode = signal<boolean>(false);
export const developerMode = signal<boolean>(false);
export const mainnetWriteEnabled = signal<boolean>(true);
export const appLockEnabled = signal<boolean>(false);
export const biometricAppUnlockEnabled = signal<boolean>(true);
export const appLocked = signal<boolean>(false);
export const biometricsAvailable = signal<boolean>(false);
export const biometricEnrolledNames = signal<string[]>([]);
export const appTheme = computed(() => appThemeOf(themeMode(), accentTheme()));

export const networkConfig = signal<NetworkConfigInfo | null>(null);
export const networkNodes = signal<NetworkNodesState | null>(null);
export const nodeProbeResults = signal<Record<string, NodeProbeResult>>({});
export const wallets = signal<WalletSummary[]>([]);
export const visibleWallets = computed(() => wallets().filter((w) => !w.hidden));
export const hiddenWallets = computed(() => wallets().filter((w) => !!w.hidden));
const walletOrder = signal<string[]>([]);
const walletDefaults = signal<WalletDefaults>({});
let legacySelectedName: { network: NetworkId; name: string } | null = null;
export const selectedWallet = computed(() => chosenWallet(wallets(), network(), walletDefaults()[network()]));
export const selectedWalletName = computed(() => selectedWallet()?.name ?? null);
function setWalletDefault(w: WalletSummary) {
  walletDefaults.set({ ...walletDefaults(), [network()]: walletIdentity(w) });
}
function managedWallet(target?: WalletTarget): WalletSummary {
  const w = target ? exactWallet(wallets(), target, network()) : selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  return w;
}

export function walletDisplayName(w: WalletSummary | null | undefined): string {
  if (!w) return "";
  return w.label?.trim() || w.name;
}

export const balanceSnapshot = signal<BalanceSnapshot | null>(null);
export const balanceLoading = signal<boolean>(false);
export const nativeBalanceBreakdown = computed<NativeBalanceBreakdown | null>(() => {
  const snap = balanceSnapshot();
  if (!snap || !snap.exists) return null;
  const nativeAsset = snap.assets.find((a) => a.identity === "XLM");
  return projectNativeBalanceBreakdown({
    xlmBalance: snap.xlmBalance,
    sellingLiabilities: nativeAsset?.sellingLiabilities,
    subentryCount: snap.subentryCount,
    numSponsoring: snap.numSponsoring,
    numSponsored: snap.numSponsored,
  });
});
export const historyOps = signal<HistoryOperation[]>([]);
export const historyTimeline=signal<TimelineState>({scope:"",source:"empty",operations:[],stale:false,refreshFailed:false,headLoading:false,loadingOlder:false,olderError:false,backfilling:false});
const historyOwner=createHistoryWindowOwner(state=>{historyTimeline.set(state);historyOps.set(state.operations);});
type ListReadState={status:"idle"|"loading"|"fresh"|"cached"|"failed";fetchedAtMs?:number;everSeen?:boolean};
export const openOffersReadState=signal<ListReadState>({status:"idle"});
export const claimableReadState=signal<ListReadState>({status:"idle"});
const claimableSpam=signal<Record<string,boolean>>({});
const claimableKey=(id:string)=>JSON.stringify([network(),selectedWallet()?.address,id]);
export function getClaimableSpam(id:string){return claimableSpam()[claimableKey(id)];}
export function setClaimableSpam(id:string,spam:boolean){if(!selectedWallet())return;claimableSpam.set({...claimableSpam(),[claimableKey(id)]:spam});void savePrefs();}
function resetMarketReads(){openOffersReadState.set({status:"idle"});claimableReadState.set({status:"idle"});}

export const openOffers = signal<OpenOfferRecord[]>([]);
export const claimableBalances = signal<ClaimableBalanceRecord[]>([]);
export const contractTokens = signal<ContractTokenRecord[]>([]);
export const liquidityPools = signal<LiquidityPoolRecord[]>([]);
export const assetCatalog = signal<AssetCatalogEntry[]>([]);
export const dappCatalogState=signal<CatalogView>(emptyCatalogView("",network()));
export const dappCatalog=computed(()=>dappCatalogState().network===network()?dappCatalogState().entries:[]);
export const dappIconCache = signal<Record<string, string>>({});
export const tokenIconCache = signal<Record<string, string>>({});
const durableSubmissionRows=signal<readonly SubmissionJournalRow[]>([]);
function reloadSubmissionJournal(net:NetworkId,rows?:readonly SubmissionJournalRow[]) {
  if(network()!==net)return;
  try {
    // One atomic native snapshot projects both Activity sections. Reading the
    // pending-only list separately could combine two different CAS outcomes.
    durableSubmissionRows.set(rows??decodeJournal(ledgerTransport().listSubmissionJournal(net),net));
  } catch {
    // Keep known rows visible after a transient storage failure, but never
    // accelerate based on stale eligibility. Native remains write authority.
    durableSubmissionRows.set(durableSubmissionRows().filter(row=>row.network===net).map(row=>({...row,fee_bump_eligible:false})));
  }
}

const submissionRows = signal<ScopedSessionSubmission[]>([]);
function currentActivityScope(): ActivityScope | null {
  const wallet = selectedWallet();
  return wallet ? { network: network(), account: wallet.address } : null;
}
export const submissionJournalRows=computed(()=>activityRowsForScope(durableSubmissionRows(),currentActivityScope()));
export const pendingTxs = computed<PendingTx[]>(()=>activityRowsForScope(durableSubmissionRows().filter(blockingSubmission),currentActivityScope())
  .map(row=>({network:row.network,account:row.account,tx_hash:row.tx_hash,kind:row.kind,submitted_at:row.submitted_at,
    fee_bump_eligible:row.fee_bump_eligible===true,fee_bump_in_flight:row.fee_bump_in_flight===true})));
export const sessionSubmissions = computed(()=>{
  const scope=currentActivityScope();
  const local=activityRowsForScope(submissionRows(),scope);
  if(!scope)return [];
  const durable=activityRowsForScope(durableSubmissionRows().filter(row=>row.network===scope.network),scope);
  const historyHashes=new Set(historyOps().map(op=>op.txHash));
  const terminal=durable.filter(row=>!blockingSubmission(row)&&!historyHashes.has(row.tx_hash)).map(row=>{
    const old=local.find(item=>item.hash===row.tx_hash);
    return {id:row.tx_hash,kind:row.kind,summary:old?.summary??row.kind,hash:row.tx_hash,
      status:row.state==="confirmed"?(row.ledger!=null?t("activity.detail.status.successful"):t("activity.detail.status.unconfirmed")):t("activity.detail.status.rejected"),
      ledger:row.ledger??undefined,...scope};
  });
  // A local signing export is not a submission. Locally returned POST results
  // cannot mask an unresolved durable row or duplicate confirmed history.
  return [...terminal,...local.filter(row=>row.status==="signed-local" ||
    !ledgerPersistent() && !durable.some(stored=>stored.tx_hash===row.hash) && !historyHashes.has(row.hash))].slice(0,20);
});
export const dappGrants = signal<DappGrant[]>([]);
export const contacts = signal<ContactRecord[]>([]);
export const sdkVersion = signal<SdkVersionInfo>({ sdkApiVersion: 5, coreClientApiVersion: 1 });
export const storagePersistent = signal<boolean>(false);
export const fiatCurrency = signal<FiatCurrency>("USD");
export const xlmQuote = signal<XlmQuote | null>(null);
export const xlmQuoteBusy = signal<boolean>(false);
export const xlmQuoteError = signal<string | null>(null);
export const freshXlmQuote = computed<XlmQuote | null>(() => {
  const q = xlmQuote();
  return isQuoteFresh(q, fiatCurrency()) ? q : null;
});

export const biometricTxSigningEnabled = signal<boolean>(DEFAULT_SECURITY_PREFERENCES.biometricTransactionSigning);
export const remoteDappIconsEnabled = signal<boolean>(true);
export const externalTokenImagesEnabled = signal<boolean>(true);
export const externalAccountAvatarsEnabled = signal<boolean>(false);
export const avatarConsentAccepted = signal<boolean>(false);
export const hideHomeBalances = signal<boolean>(false);
export const themeModePref = signal<"system" | "light" | "dark">("light");
const favoriteDappsByNetwork=signal<DappFavorites>(emptyDappFavorites());
export const favoriteDappEntries=computed(()=>favoriteDappsByNetwork()[network()]);
export const favoriteDappUrls=computed(()=>favoriteDappEntries().map(row=>row.launchUrl));
export const activityFexShortcut = signal<boolean | undefined>(undefined);
export type ScreenCaptureWindowState = "protected" | "unprotected" | "unknown";
export const screenCaptureProtectionEnabled = signal<boolean>(true);
export const screenCaptureWindowState = signal<ScreenCaptureWindowState>("unknown");
export const screenCaptureProtectionApplied = computed<boolean>(() => screenCaptureWindowState() === "protected");
let pendingRevocationOpSeq = 0;
let pendingRevocationOps = new Map<string, number>();
export const pendingBiometricRevocations = signal<string[]>([]);
function syncPendingRevocationsSignal(): void {
  pendingBiometricRevocations.set(Array.from(pendingRevocationOps.keys()));
}
function loadPersistedPendingRevocations(names: readonly string[]): void {
  pendingRevocationOps = new Map();
  for (const name of names) {
    if (typeof name === "string" && name.length > 0 && !pendingRevocationOps.has(name)) {
      pendingRevocationOps.set(name, ++pendingRevocationOpSeq);
    }
  }
  syncPendingRevocationsSignal();
}
function stagePendingRevocations(
  targets: readonly string[],
  extraStateCommit?: () => void,
  extraStateRollback?: () => void,
): Map<string, number> {
  const clean = Array.from(new Set(targets.filter((n) => n.length > 0)));
  const prevEntries = new Map<string, number | undefined>();
  const staged = new Map<string, number>();
  for (const name of clean) {
    prevEntries.set(name, pendingRevocationOps.get(name));
    const opId = ++pendingRevocationOpSeq;
    pendingRevocationOps.set(name, opId);
    staged.set(name, opId);
  }
  extraStateCommit?.();
  syncPendingRevocationsSignal();
  try {
    writePrefsStrict();
  } catch (err) {
    extraStateRollback?.();
    for (const [name, opId] of staged) {
      if (pendingRevocationOps.get(name) === opId) {
        const prev = prevEntries.get(name);
        if (prev === undefined) pendingRevocationOps.delete(name);
        else pendingRevocationOps.set(name, prev);
      }
    }
    syncPendingRevocationsSignal();
    throw err;
  }
  return staged;
}
function commitClearedRevocations(
  ownedTokens: ReadonlyMap<string, number>,
  extraStateCommit?: () => void,
  extraStateRollback?: () => void,
): void {
  const removed: Array<[string, number]> = [];
  for (const [name, opId] of ownedTokens) {
    if (pendingRevocationOps.get(name) === opId) {
      pendingRevocationOps.delete(name);
      removed.push([name, opId]);
    }
  }
  extraStateCommit?.();
  syncPendingRevocationsSignal();
  try {
    writePrefsStrict();
  } catch (err) {
    extraStateRollback?.();
    for (const [name, opId] of removed) {
      if (!pendingRevocationOps.has(name)) {
        pendingRevocationOps.set(name, opId);
      }
    }
    syncPendingRevocationsSignal();
    throw err;
  }
}
export const privacyShieldCaps = signal(getPrivacyShieldCapabilities());
export const showFexTab = computed(() => Boolean(selectedWallet()) && prefersActivityFexShortcut(locale(), activityFexShortcut()));

/** Only expose network badges when Developer Mode is enabled or actively on Testnet. */
export const showNetworkBadge = computed(() => developerMode() || network() !== "mainnet");

export function networkBadgeLabel(): string {
  return network() === "mainnet" ? t("network.mainnet") : t("network.testnet");
}

export const horizonHealth = signal<HorizonHealthState>({
  status: "online",
  primaryEndpoint: "https://horizon.stellar.org",
  servedEndpoint: null,
  failoverUsed: false,
  error: null,
  updatedAt: 0,
});

export function classifyHorizonHealth(
  snap: Pick<BalanceSnapshot, "fromCache" | "failoverUsed" | "servedEndpoint" | "primaryEndpoint" | "warning" | "fetchedAtMs">,
  fallbackPrimary: string,
): HorizonHealthState {
  const primaryEndpoint = snap.primaryEndpoint?.trim() || fallbackPrimary;
  if (snap.fromCache) {
    return {
      status: "cached",
      primaryEndpoint,
      servedEndpoint: null,
      failoverUsed: false,
      error: snap.warning ?? null,
      updatedAt: snap.fetchedAtMs ?? 0,
    };
  }
  if (snap.failoverUsed) {
    return {
      status: "failover",
      primaryEndpoint,
      servedEndpoint: snap.servedEndpoint ?? null,
      failoverUsed: true,
      error: null,
      updatedAt: snap.fetchedAtMs ?? 0,
    };
  }
  return {
    status: "online",
    primaryEndpoint,
    servedEndpoint: snap.servedEndpoint ?? primaryEndpoint,
    failoverUsed: false,
    error: null,
    updatedAt: snap.fetchedAtMs ?? 0,
  };
}

function resetHorizonHealth(): void {
  horizonHealth.set({
    status: "online",
    primaryEndpoint: activeHorizonUrl(),
    servedEndpoint: null,
    failoverUsed: false,
    error: null,
    updatedAt: 0,
  });
}

export function horizonDotColor(): string {
  const status = horizonHealth().status;
  if (status === "offline") return appTheme().colors.negative;
  if (status === "failover" || status === "cached") return appTheme().colors.warning;
  return appTheme().colors.positive;
}

export function homeNetworkBadgeLabel(): string {
  const status = horizonHealth().status;
  const net = networkBadgeLabel();
  if (status === "failover") return t("network.badgeFailover", { net });
  if (status === "cached") return t("network.badgeCached", { net });
  if (status === "offline") return t("network.badgeOffline", { net });
  return net;
}
export const hapticsEnabled = signal<boolean>(true);
export const useSystemSeparators = signal<boolean>(true);
export const showReserveValue = signal<boolean>(true);
export const dustFiltered = signal<boolean>(true);
export const showTechnicalActivity = signal<boolean>(false);
export const favoriteAssetKeys = signal<string[]>([]);
export const homeAssetFilters = signal<HomeAssetFilters>(defaultHomeAssetFilters);
const recentDappsByNetwork=signal<DappRecents>(emptyDappRecents());
export const recentDappUrls=computed(()=>recentDappsByNetwork()[network()]);
export const recentDappUnavailable=signal(false);
export const autoLockTimeoutSec = signal<number>(30);
export const deferredBackupWalletNames = signal<string[]>([]);
let scopeEpoch = 0;
export const walletSigningEpoch = () => scopeEpoch;
let lockState: SessionLockState = { status: "unlocked" };

// One ledger-read owner for all routes. The scope includes the public account
// address, local name, network and selected node; it is not a screen-local key.
export const ledgerReadRevision = signal(0);
export const ledgerRetirement = signal(0);
export function sendLedgerReadable():boolean {
  const connection=systemNetwork();
  return (connection.online || connection.kind==="unknown") && ledgerCoordinator.canRead();
}
export const accountSyncMode = signal<AccountSyncMode>("paused");
export const ledgerReadScopeKey = computed(() => ledgerScopeKey(currentLedgerScope()));
const requestedResources = new Set<string>();
export type LedgerReadTransport = NativeLedgerTransport & SubmissionJournalTransport & Pick<FresnicaBridge,"fetchBalances"|"fetchHistory"|"fetchOpenOffers"|"fetchClaimableBalances"|"fetchLiquidityPools"|"fetchAssetCatalog"|"fetchOrderBook"|"fetchPairTrades"|"refreshContractToken"|"getCachedWalletState"|"listPendingTransactions"> & Partial<Pick<FresnicaBridge,"fetchHistoryPage"|"fetchHistoryOperation"|"fetchHistoryOperationEffects"|"getCachedClaimableBalances"|"getCachedOpenOffers"|"fetchClaimableBalanceById"|"fetchOpenOffersSnapshot"|"fetchClaimableBalancesSnapshot"|"getClaimableEverSeen"|"checkRequestPayer"|"fetchSendAvailability"|"quoteSwap"|"prepareSwap">>;
let headlessLedgerTransport:(LedgerReadTransport & Partial<Pick<FresnicaBridge,"submitPreparedPayment"|"preparePayment">>)|null=null;
let headlessNodeProbe:((net:NetworkId,endpoint:string)=>Promise<string>)|null=null;
export function installHeadlessNetworkProbe(probe:(net:NetworkId,endpoint:string)=>Promise<string>){
  if(getBridge().persistent)throw new Error(t("wallet.errNoWallet"));
  headlessNodeProbe=probe;
}
let ledgerReady=false, ledgerBootstrapGeneration=0;
function ledgerTransport():LedgerReadTransport{return headlessLedgerTransport??getBridge();}
function ledgerPersistent():boolean{return ledgerReady && (storagePersistent() || !!headlessLedgerTransport);}
// Headless fixtures exercise the real wallet read pipeline without real Horizon
// requests or user data. A persistent bridge can never replace its transport.
export function installHeadlessLedgerTransport(transport:LedgerReadTransport & Partial<Pick<FresnicaBridge,"submitPreparedPayment"|"preparePayment">>){
  if(getBridge().persistent) throw new Error(t("wallet.errNoWallet"));
  ledgerCoordinator.close();
  headlessLedgerTransport=transport;ledgerReady=true;
  syncLedgerReadLifecycle();
}

let lastRefreshAtMs = -Infinity;
let lastRefreshScopeKey = "";
let horizonRefreshSerial=0;
let lastInvalidationTask:Promise<void> | undefined;
function currentLedgerScope(): LedgerScope | null {
  const w=selectedWallet();
  return w && !w.hidden ? {network:network(),wallet:w.name,address:w.address,endpoint:activeHorizonUrl().replace(/\/$/, "")}:null;
}
function clearScopedLedgerData() {
  retirePreparedAuthority();
  scopeEpoch += 1;
  balanceSnapshot.set(null);
  historyOwner.reset();resetMarketReads();
  openOffers.set([]);
  claimableBalances.set([]);
  liquidityPools.set([]);
  assetCatalog.set([]);
  requestedResources.clear();
  ledgerReadRevision.set(ledgerReadRevision()+1);
}
const ledgerCoordinator=createWalletLedgerCoordinator({
  native:ledgerTransport,
  onScopeChanged:clearScopedLedgerData,
  onRetired:()=>{
    ledgerRetirement.set(ledgerRetirement()+1);
    lastRefreshAtMs=-Infinity;lastRefreshScopeKey="";horizonRefreshSerial++;
    historyOwner.retire();
    for(const state of [openOffersReadState,claimableReadState])state.set({...state(),status:state().fetchedAtMs!==undefined?"cached":"idle"});
    balanceLoading.set(false);
    // Existing observations remain visible but are no longer fresh authority.
    const snapshot=balanceSnapshot();
    if(snapshot && !snapshot.fromCache) balanceSnapshot.set({...snapshot,fromCache:true});
  },
  onInvalidate:()=>{
    ledgerReadRevision.set(ledgerReadRevision()+1);
    lastInvalidationTask=refreshLiveLedgerModels();
  },
  onNodeState(status){
    if(status.endpoint!==activeHorizonUrl().replace(/\/$/, "")) return;
    if(status.phase==="healthy") return;
    if(status.phase==="paused" && lifecycle()!=="active") return;
    horizonHealth.set({
      status:balanceSnapshot()?"cached":"offline",primaryEndpoint:status.endpoint,
      servedEndpoint:null,failoverUsed:false,error:status.failure ?? null,
      updatedAt:balanceSnapshot()?.fetchedAtMs ?? 0,
    });
  },
  onSyncMode:mode=>accountSyncMode.set(mode),
  onFailure:error=>{ if(!(error instanceof NodeReadError && error.kind==="superseded")) logEvent("horizon","Ledger read unavailable","warn"); },
  journal:ledgerTransport,
  onJournalUpdate:(net,rows)=>reloadSubmissionJournal(net as NetworkId,rows),
  readSubmissionObservation,
  accounts:()=>wallets().map(w=>({walletName:w.name,id:ledgerAccountId({network:network(),wallet:w.name,address:w.address,endpoint:activeHorizonUrl()}),
    address:w.address,networkId:network(),identityKind:"classic" as const,hidden:w.hidden})),
});
function restartSameLedgerScope(previousKey:string){
  if(previousKey===ledgerScopeKey(currentLedgerScope()) && !appLocked() && lifecycle()==="active") ledgerCoordinator.restartCurrent();
}
function syncLedgerSelection() {
  const scope=currentLedgerScope();
  ledgerCoordinator.configure(scope,ledgerPersistent());
  if (scope && !balanceSnapshot()) hydrateCachedWalletState();
}
export function syncLedgerReadLifecycle() {
  const state=lifecycle(), connection=systemNetwork();
  const foreground=state==="active" && !appLocked() ? "active":"background";
  ledgerCoordinator.updateLifecycle(foreground,connection.kind==="unknown"?"unknown":connection.online?"online":"offline");
  syncLedgerSelection();syncDisplayMediaLifecycle();
}
export function retireLedgerReads() { ledgerCoordinator.retire(); }
export function stopLedgerReadLifecycle() { ++ledgerBootstrapGeneration; ledgerReady=false; ledgerCoordinator.close(); headlessLedgerTransport=null;headlessNodeProbe=null;quoteOwner.close();headlessQuoteRequested=false;stopAccountAvatars(); }
export function isSupersededLedgerRead(error:unknown) { return error instanceof NodeReadError && (error.kind==="superseded" || error.kind==="paused"); }
function readScope(): LedgerScope {
  const scope=currentLedgerScope();
  if(!scope || appLocked() || lifecycle()!=="active") throw new NodeReadError("paused");
  syncLedgerSelection();
  return scope;
}
function isOwnedCurrent(ticket:ReadTicket) {
  return ledgerCoordinator.owned(ticket) && ledgerScopeKey(currentLedgerScope())===ticket.key && !appLocked() && lifecycle()==="active";
}
async function scopedLedgerRead<T>(resource:string,fn:(scope:LedgerScope)=>Promise<T>,commit?:(value:T)=>void):Promise<T> {
  const scope=readScope();
  const ticket=ledgerCoordinator.begin(resource,scope);
  try{
    const result=await ledgerCoordinator.load(ticket,()=>fn(scope));
    if(!isOwnedCurrent(ticket)) throw new NodeReadError("superseded");
    commit?.(result);
    return result;
  }finally{ledgerCoordinator.finish(ticket);}
}


function syncLockState(next: SessionLockState): void {
  lockState = next;
  const locked = next.status === "locked";
  if (appLocked() !== locked) {
    if (locked) { retirePreparedAuthority();scopeEpoch++;retireLedgerReads();discardBackupScreen();dappGrants.set([]); }
    appLocked.set(locked);
    if (_bridge) {
      try {
        if (locked) {
          _bridge.setAppLockEnabled(true);
          _bridge.lockSession();
        } else {
          _bridge.unlockSessionWithBiometrics();
        }
      } catch {
        // Ignore if bridge not yet opened during early boot
      }
    }
    if(!locked)reloadDappGrants();
    queueMicrotask(syncLedgerReadLifecycle);
  }
}

/** Reactive alias exposing the app/Rust session-lock state. */
export const sessionLocked = appLocked;

// Expiry and ownership checks live with the platform clipboard.
export function copySecretWithAutoClear(text: string): void {
  if (!text || !copySensitiveText(text)) throw new Error(t("recovery.error"));
}

export function clearSensitiveClipboardNow(): void {
  clearSensitiveClipboard();
}

function currentLockPolicy() {
  return {
    enabled: appLockEnabled() && wallets().some((w) => w.protected),
    backgroundTimeoutMs: Math.max(0, autoLockTimeoutSec()) * 1000,
  };
}

export function recordAppBackground(atMs: number = Date.now()): void {
  retirePreparedAuthority();
  retireLedgerReads();
  discardBackupScreen();
  clearSensitiveClipboardNow();
  syncLockState(recordSessionBackground(lockState, atMs));
}

export function resumeAppFromBackground(atMs: number = Date.now()): void {
  syncScreenCaptureWindowState();
  if (lockState.status === "locked" || lockState.backgroundedAt === undefined) return;
  const prevStatus = lockState.status;
  const next = resumeSession(lockState, currentLockPolicy(), atMs);
  syncLockState(next);
  if (prevStatus === "unlocked" && next.status === "locked") {
    logEvent("security", `App auto-locked after ${autoLockTimeoutSec()}s in background`);
  }
}

/** Pure helper delegating to official `ref-mobile` `sessionLockState` reducer. */
export function shouldAutoLockOnResume(
  backgroundedAtMs: number | null,
  nowMs: number = Date.now(),
): boolean {
  if (backgroundedAtMs === null) return false;
  const started = recordSessionBackground({ status: "unlocked" }, backgroundedAtMs);
  return resumeSession(started, currentLockPolicy(), nowMs).status === "locked";
}

export function formatDisplayAmount(raw: string | number, _maxDecimals = 7): string {
  return formatHomeAmount(raw, useSystemSeparators());
}

export function nodeProbeKey(net: NetworkId, endpoint: string): string {
  return `${net}|${endpoint}`;
}

export const statusBanner = signal<string | null>(null);
export const errorBanner = signal<string | null>(null);
type NewWalletDraft = Readonly<{
  draftId: string;
  wordCount: number;
  phrase: string;
  network: NetworkId;
}>;

export const newWalletDraft = signal<NewWalletDraft | null>(null);

// Epoch invalidates sensitive sheet drafts even if the app returns within its lock grace period.
export const backupScreenEpoch = signal(0);

export function discardNewWalletDraft(draftId: string): void {
  if (newWalletDraft()?.draftId !== draftId) return;
  newWalletDraft.set(null);
  try { _bridge?.discardMnemonicWalletDraft(draftId); } catch { /* no draft may be saved on discard */ }
}

function discardBackupScreen(): void {
  const id = newWalletDraft()?.draftId;
  if (id) discardNewWalletDraft(id);
  backupScreenEpoch.set(backupScreenEpoch() + 1);
}

export function canUseBiometricTxSigning(walletName?: string): boolean {
  const target = walletName ?? selectedWallet()?.name;
  if (!target) return false;
  if (!biometricTxSigningEnabled()) return false;
  if (pendingBiometricRevocations().includes(target)) return false;
  return isWalletBiometricEnrolled(target);
}

export function isWalletBackupDeferred(walletName?: string): boolean {
  const target = walletName ?? selectedWallet()?.name;
  if (!target) return false;
  const wallet = wallets().find((candidate) => candidate.name === target);
  return !!wallet && (wallet.backupPending === true ||
    (wallet.backupPending === undefined && deferredBackupWalletNames().includes(target)));
}

function clearDeferredBackupFor(walletName: string): void {
  const prev = deferredBackupWalletNames();
  if (prev.includes(walletName)) {
    deferredBackupWalletNames.set(prev.filter((n) => n !== walletName));
    void savePrefs();
  }
}

export function shortAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function syncNshTheme(): void {
  try {
    setColorScheme(themeMode());
  } catch {
    // Host may not support runtime setColorScheme
  }
  try {
    setTheme(toNshTheme(themeMode(), accentTheme()));
  } catch {
    // Host may not support runtime setTheme
  }
}

function writePrefs(): void {
    const payload = JSON.stringify({
        network: network(),
        themeMode: themeMode(),
        accentTheme: accentTheme(),
        discreetMode: discreetMode(),
        developerMode: developerMode(),
        appLockEnabled: appLockEnabled(),
        biometricAppUnlockEnabled: biometricAppUnlockEnabled(),
        selectedWalletName: selectedWalletName(),
        walletDefaults: walletDefaults(),
        claimableSpam:claimableSpam(),
        walletOrder: walletOrder(),
        locale: locale(),
        fiatCurrency: fiatCurrency(),
        biometricTxSigningEnabled: biometricTxSigningEnabled(),
        remoteDappIconsEnabled: remoteDappIconsEnabled(),
        externalTokenImagesEnabled: externalTokenImagesEnabled(),
        externalAccountAvatarsEnabled: externalAccountAvatarsEnabled(),
        avatarConsentAccepted: avatarConsentAccepted(),
        hideHomeBalances: hideHomeBalances(),
        themeModePref: themeModePref(),
        favoriteDappsByNetwork: favoriteDappsByNetwork(),
        activityFexShortcut: activityFexShortcut(),
        screenCaptureProtectionEnabled: screenCaptureProtectionEnabled(),
        hapticsEnabled: hapticsEnabled(),
        useSystemSeparators: useSystemSeparators(),
        showReserveValue: showReserveValue(),
        dustFiltered: dustFiltered(),
        showTechnicalActivity: showTechnicalActivity(),
        favoriteAssetKeys: favoriteAssetKeys(),
        homeAssetFilters: homeAssetFilters(),
        autoLockTimeoutSec: autoLockTimeoutSec(),
        recentDappsByNetwork: recentDappsByNetwork(),
        deferredBackups: deferredBackupWalletNames(),
        pendingBiometricRevocations: pendingBiometricRevocations(),
      });
    if (_prefsWriterOverride) _prefsWriterOverride(payload);
    else getBridge().setAppPrefs(payload);
}
async function savePrefs(): Promise<void> {
  try { writePrefs(); } catch {
    // Non-fatal in restricted environments for non-security display preferences
  }
}
function writePrefsStrict(): void {
  try {
    writePrefs();
  } catch {
    throw securityCodeError("security-preferences-save-failed");
  }
}
async function savePrefsStrict(): Promise<void> {
  writePrefsStrict();
}
export function syncScreenCaptureWindowState(
  required = !developerMode() || screenCaptureProtectionEnabled(),
): boolean {
  const caps = readPrivacyShieldCaps();
  privacyShieldCaps.set(caps);
  if (!caps.screenCaptureSupported) {
    screenCaptureWindowState.set("unknown");
    return false;
  }
  const confirmed = applyNativeScreenCapture(required);
  if (confirmed) {
    screenCaptureWindowState.set(required ? "protected" : "unprotected");
    return true;
  }
  // Never retain stale "protected" or guess window flags after any unconfirmed response.
  screenCaptureWindowState.set("unknown");
  return false;
}

export function refreshNetworkNodes(): void {
  try {
    const parsed = JSON.parse(getBridge().getNetworkNodes()) as NetworkNodesState;
    networkNodes.set(parsed);
  } catch {
    // Ignore transient node list read failure
  }
}

export function refreshNetworkConfig(): void {
  try {
    const cfg = JSON.parse(getBridge().getNetworkConfig(network())) as NetworkConfigInfo;
    networkConfig.set(cfg);
    mainnetWriteEnabled.set(cfg.mainnetWriteEnabled);
  } catch {
    // Ignore transient config read failure
  }
  refreshNetworkNodes();
}

export async function probeHorizonNode(
  net: NetworkId,
  endpoint: string,
): Promise<NodeProbeResult> {
  const raw = await (headlessNodeProbe?headlessNodeProbe(net,endpoint.trim()):getBridge().probeHorizonNode(net,endpoint.trim()));
  const res = JSON.parse(raw) as NodeProbeResult;
  nodeProbeResults.set({
    ...nodeProbeResults(),
    [nodeProbeKey(net, res.endpoint)]: res,
  });
  return res;
}

export function activeHorizonUrl(): string {
  const cfgUrl = networkConfig()?.horizonUrl?.trim();
  if (cfgUrl) return cfgUrl;
  const nodes = networkNodes();
  const net = network();
  const netId = net === "mainnet" ? "stellar-mainnet" : "stellar-testnet";
  if (nodes) {
    const selected = net === "mainnet" ? nodes.mainnet.activeEndpoint : nodes.testnet.activeEndpoint;
    if (selected?.trim()) return selected.trim();
  }
  return NETWORKS[netId].horizonUrl;
}

export function isDappOriginGranted(origin:string):boolean {
 return exactDappGrant(dappGrants(),selectedWallet(),network(),origin);
}

export async function addHorizonNode(
  net: NetworkId,
  endpoint: string,
): Promise<{ nodes: NetworkNodesState; probe: NodeProbeResult; endpoint: string }> {
  const normalized = normalizeHorizonEndpoint(endpoint);
  const raw = await getBridge().addHorizonNode(net, normalized);
  const res = JSON.parse(raw) as {
    nodes: NetworkNodesState;
    probe: NodeProbeResult;
    endpoint: string;
  };
  networkNodes.set(res.nodes);
  nodeProbeResults.set({
    ...nodeProbeResults(),
    [nodeProbeKey(net, res.endpoint)]: res.probe,
  });
  logEvent("network", `Added custom Horizon node for ${net}: ${res.endpoint}`);
  return res;
}

export async function editHorizonNode(
  net: NetworkId,
  existing: string,
  endpoint: string,
): Promise<{ nodes: NetworkNodesState; probe: NodeProbeResult; endpoint: string }> {
  const replacement = normalizeHorizonEndpoint(endpoint);
  const raw = await getBridge().editHorizonNode(net, existing, replacement);
  const res = JSON.parse(raw) as {
    nodes: NetworkNodesState;
    probe: NodeProbeResult;
    endpoint: string;
  };
  networkNodes.set(res.nodes);
  const probes = { ...nodeProbeResults() };
  delete probes[nodeProbeKey(net, existing)];
  probes[nodeProbeKey(net, res.endpoint)] = res.probe;
  nodeProbeResults.set(probes);
  return res;
}

export async function selectHorizonNode(net: NetworkId, endpoint: string): Promise<void> {
  const before=ledgerScopeKey(currentLedgerScope());
  retireLedgerReads();
  let raw:string;
  try{raw=getBridge().selectHorizonNode(net,endpoint.trim());}
  catch(error){restartSameLedgerScope(before);throw error;}
  const updated = JSON.parse(raw) as NetworkNodesState;
  networkNodes.set(updated);
  const switchingNetwork = network() !== net;
  if (switchingNetwork) discardBackupScreen();
  retirePreparedAuthority();
  scopeEpoch += 1;
  network.set(net);
  if (switchingNetwork) {
    activeDappUrl.set(null);
    dappsStack.popToRoot();
    balanceSnapshot.set(null);
    historyOwner.reset();resetMarketReads();
    openOffers.set([]);
    claimableBalances.set([]);
    contractTokens.set([]);
    liquidityPools.set([]);
  } else {
    balanceSnapshot.set(null);
    historyOwner.reset();resetMarketReads();
    openOffers.set([]);
    claimableBalances.set([]);
    contractTokens.set([]);
    liquidityPools.set([]);
  }
  refreshNetworkConfig();
  resetHorizonHealth();
  reloadWalletScopedState();
  restartSameLedgerScope(before);
  errorBanner.set(null);
  statusBanner.set(t("wallet.statusSwitchedNode", { net, host: endpoint.replace(/^https:\/\//, "") }));
  logEvent("network", `Selected ${net} Horizon node: ${endpoint}`);
  await savePrefs();
  if (selectedWallet()) {
    void refreshHorizon();
  }
}

export function removeHorizonNode(net: NetworkId, endpoint: string): NetworkNodesState {
  const before=ledgerScopeKey(currentLedgerScope());
  const raw = getBridge().removeHorizonNode(net, endpoint.trim());
  const updated = JSON.parse(raw) as NetworkNodesState;
  networkNodes.set(updated);
  refreshNetworkConfig();
  retireLedgerReads();
  syncLedgerSelection();
  restartSameLedgerScope(before);
  logEvent("network", `Removed custom Horizon node for ${net}: ${endpoint}`);
  return updated;
}

function reloadDappGrants(){
 const current=selectedWallet();
 if(!current||current.hidden||appLocked()){dappGrants.set([]);return;}
 try{
   const rows=JSON.parse(getBridge().listDappGrants(network(),current.name)) as DappGrant[];
   dappGrants.set(Array.isArray(rows)?rows.filter(grant=>grant.network===network()&&grant.walletName===current.name&&grant.walletAddress===current.address):[]);
 }catch{dappGrants.set([]);}
}
export function reloadWalletScopedState(): void {
  const b = getBridge();
  const net = network();
  const list = JSON.parse(b.listWallets(net)) as WalletSummary[];
  walletOrder.set(appendWalletOrder(walletOrder(), list));
  const ordered = orderedWallets(list, walletOrder());
  if (legacySelectedName?.network === net) {
    const legacy = ordered.find(w => !w.hidden && w.name === legacySelectedName?.name);
    if (legacy && !walletDefaults()[net]) setWalletDefault(legacy);
    legacySelectedName = null;
  }
  const current = chosenWallet(ordered, net, walletDefaults()[net]);
  if (current) setWalletDefault(current);
  else if (walletDefaults()[net]) walletDefaults.set({ ...walletDefaults(), [net]: undefined });
  wallets.set(ordered);
  syncLedgerSelection();

  reloadSubmissionJournal(net);
  if (current) {
    reloadDappGrants();
    try {
      contractTokens.set(JSON.parse(b.listContractTokens(net, current.name)) as ContractTokenRecord[]);
    } catch {
      contractTokens.set([]);
    }
  } else {
    dappGrants.set([]);
    contractTokens.set([]);
    balanceSnapshot.set(null);
    historyOwner.reset();resetMarketReads();
    openOffers.set([]);
    claimableBalances.set([]);
    liquidityPools.set([]);
  }
}

export async function bootstrapWallet(): Promise<void> {
  const startupGeneration=++ledgerBootstrapGeneration;
  ledgerReady=false;headlessQuoteRequested=false;
  const b = getBridge();
  sdkVersion.set(JSON.parse(b.sdkVersion()) as SdkVersionInfo);
  storagePersistent.set(b.persistent);
  try {
    let raw: string | null = null;
    try {
      const fromRedb = b.getAppPrefs();
      if (fromRedb) raw = fromRedb;
    } catch {
      raw = null;
    }
    if (!raw) {
      raw = await Storage.getItem(PREFS_KEY);
      if (raw) {
        try {
          b.setAppPrefs(raw);
        } catch {
          // Non-fatal legacy migration failure
        }
      }
    }
    if (raw) {
      const parsed = JSON.parse(raw) as {
        network?: NetworkId;
        themeMode?: ThemeMode;
        accentTheme?: ThemeAccentId;
        discreetMode?: boolean;
        developerMode?: boolean;
        appLockEnabled?: boolean;
        biometricAppUnlockEnabled?: boolean;
        selectedWalletName?: string | null;
        walletDefaults?: WalletDefaults;
        claimableSpam?:Record<string,boolean>;
        walletOrder?: string[];
        locale?: LocaleId;
        fiatCurrency?: FiatCurrency;
        biometricTxSigningEnabled?: boolean;
        remoteDappIconsEnabled?: boolean;
        externalTokenImagesEnabled?: boolean;
        externalAccountAvatarsEnabled?: boolean;
        avatarConsentAccepted?: boolean;
        hideHomeBalances?: boolean;
        themeModePref?: "system" | "light" | "dark";
        favoriteDappUrls?: string[];
        favoriteDappsByNetwork?: unknown;
        activityFexShortcut?: boolean;
        screenCaptureProtectionEnabled?: boolean;
        hapticsEnabled?: boolean;
        useSystemSeparators?: boolean;
        showReserveValue?: boolean;
        dustFiltered?: boolean;
        showTechnicalActivity?: boolean;
        favoriteAssetKeys?: string[];
        homeAssetFilters?: Partial<HomeAssetFilters>;
        autoLockTimeoutSec?: number;
        recentDappUrls?: string[];
        recentDappsByNetwork?: unknown;
        deferredBackups?: string[];
        pendingBiometricRevocations?: string[];
      };
      if (parsed.network === "testnet" || parsed.network === "mainnet") {
        network.set(parsed.developerMode ? parsed.network : "mainnet");
      }
      if (parsed.themeMode === "light" || parsed.themeMode === "dark") themeMode.set(parsed.themeMode);
      if (
        parsed.accentTheme === "emerald" ||
        parsed.accentTheme === "ocean" ||
        parsed.accentTheme === "violet" ||
        parsed.accentTheme === "amber"
      ) {
        accentTheme.set(parsed.accentTheme);
      }
      if (typeof parsed.discreetMode === "boolean") discreetMode.set(parsed.discreetMode);
      if (typeof parsed.developerMode === "boolean") developerMode.set(parsed.developerMode);
      if (typeof parsed.appLockEnabled === "boolean") appLockEnabled.set(parsed.appLockEnabled);
      if (typeof parsed.biometricAppUnlockEnabled === "boolean") {
        biometricAppUnlockEnabled.set(parsed.biometricAppUnlockEnabled);
      }
      if (parsed.walletDefaults && typeof parsed.walletDefaults === "object") {
        walletDefaults.set(Object.fromEntries(["mainnet", "testnet"].filter(k => typeof parsed.walletDefaults?.[k as NetworkId] === "string").map(k => [k, parsed.walletDefaults?.[k as NetworkId]])));
      } else if (typeof parsed.selectedWalletName === "string") {
        legacySelectedName = {network:parsed.network==="testnet"?"testnet":"mainnet",name:parsed.selectedWalletName};
        try{const prior=(JSON.parse(b.listWallets(legacySelectedName.network)) as WalletSummary[]).find(w=>!w.hidden&&w.name===legacySelectedName?.name);if(prior){walletDefaults.set({[legacySelectedName.network]:walletIdentity(prior)});legacySelectedName=null;}}catch{/* old selection remains pending until its network is loaded */}
      }
      if(parsed.claimableSpam&&typeof parsed.claimableSpam==="object")claimableSpam.set(Object.fromEntries(Object.entries(parsed.claimableSpam).filter(([,v])=>typeof v==="boolean")));
      if (Array.isArray(parsed.walletOrder)) walletOrder.set(parsed.walletOrder.filter(x => typeof x === "string"));
      if (parsed.locale === "en" || parsed.locale === "zh" || parsed.locale === "zh-TW") locale.set(parsed.locale);
      if (parsed.fiatCurrency === "USD" || parsed.fiatCurrency === "EUR" || parsed.fiatCurrency === "CNY") {
        fiatCurrency.set(parsed.fiatCurrency);
      }
      if (typeof parsed.biometricTxSigningEnabled === "boolean") {
        biometricTxSigningEnabled.set(parsed.biometricTxSigningEnabled);
      }
      if (typeof parsed.remoteDappIconsEnabled === "boolean") {
        remoteDappIconsEnabled.set(parsed.remoteDappIconsEnabled);
      }
      if (typeof parsed.externalTokenImagesEnabled === "boolean") {
        externalTokenImagesEnabled.set(parsed.externalTokenImagesEnabled);
      }
      if (typeof parsed.externalAccountAvatarsEnabled === "boolean") {
        externalAccountAvatarsEnabled.set(parsed.externalAccountAvatarsEnabled);
      }
      if (typeof parsed.avatarConsentAccepted === "boolean") {
        avatarConsentAccepted.set(parsed.avatarConsentAccepted);
      }
      if (typeof parsed.hideHomeBalances === "boolean") {
        hideHomeBalances.set(parsed.hideHomeBalances);
      }
      if (parsed.themeModePref === "system" || parsed.themeModePref === "light" || parsed.themeModePref === "dark") {
        themeModePref.set(parsed.themeModePref);
      }
      if(parsed.favoriteDappsByNetwork!==undefined) favoriteDappsByNetwork.set(normalizeFavorites(parsed.favoriteDappsByNetwork));
      else if(Array.isArray(parsed.favoriteDappUrls)){
        const migrationNet=parsed.network==="testnet"?"testnet":"mainnet";
        favoriteDappsByNetwork.set({...emptyDappFavorites(),[migrationNet]:migrateLegacyFavorites(parsed.favoriteDappUrls)});
      }
      if (typeof parsed.hapticsEnabled === "boolean") {
        hapticsEnabled.set(parsed.hapticsEnabled);
      }
      if (typeof parsed.useSystemSeparators === "boolean") {
        useSystemSeparators.set(parsed.useSystemSeparators);
      }
      if (typeof parsed.showReserveValue === "boolean") {
        showReserveValue.set(parsed.showReserveValue);
      }
      if (typeof parsed.dustFiltered === "boolean") {
        dustFiltered.set(parsed.dustFiltered);
      }
      if (typeof parsed.showTechnicalActivity === "boolean") {
        showTechnicalActivity.set(parsed.showTechnicalActivity);
      }
      if (Array.isArray(parsed.favoriteAssetKeys)) {
        favoriteAssetKeys.set(
          parsed.favoriteAssetKeys.filter((x): x is string => typeof x === "string"),
        );
      }
      if (parsed.homeAssetFilters && typeof parsed.homeAssetFilters === "object") {
        homeAssetFilters.set({
          starredOnly: parsed.homeAssetFilters.starredOnly === true,
          hideZero: parsed.homeAssetFilters.hideZero === true,
        });
      }
      if (typeof parsed.autoLockTimeoutSec === "number" && isAllowedAutoLockTimeoutSec(parsed.autoLockTimeoutSec)) {
        autoLockTimeoutSec.set(parsed.autoLockTimeoutSec);
      }
      if (typeof parsed.screenCaptureProtectionEnabled === "boolean") {
        screenCaptureProtectionEnabled.set(developerMode() ? parsed.screenCaptureProtectionEnabled : true);
      } else {
        screenCaptureProtectionEnabled.set(true);
      }
      if(parsed.recentDappsByNetwork!==undefined)recentDappsByNetwork.set(normalizeRecents(parsed.recentDappsByNetwork));
      else if(Array.isArray(parsed.recentDappUrls)){
        const migrationNet=parsed.network==="testnet"?"testnet":"mainnet";
        recentDappsByNetwork.set({...emptyDappRecents(),[migrationNet]:migrateLegacyOrigins(parsed.recentDappUrls)});
      }
      if (Array.isArray(parsed.deferredBackups)) {
        deferredBackupWalletNames.set(
          parsed.deferredBackups.filter((x): x is string => typeof x === "string"),
        );
      }
      if (Array.isArray(parsed.pendingBiometricRevocations)) {
        loadPersistedPendingRevocations(parsed.pendingBiometricRevocations);
      } else {
        loadPersistedPendingRevocations([]);
      }
    }
  } catch {
    // Ignore corrupt prefs
  }
  syncNshTheme();
  syncScreenCaptureWindowState(!developerMode() || screenCaptureProtectionEnabled());
  refreshNetworkConfig();
  contacts.set(JSON.parse(b.listContacts()) as ContactRecord[]);
  reloadWalletScopedState();
  syncLockState(createSessionLockState(currentLockPolicy()));
  if(startupGeneration!==ledgerBootstrapGeneration)return;
  ledgerReady=true;
  void refreshBiometricsCapability();
  void reconcilePendingBiometricRevocations().catch(() => undefined).finally(() => refreshBiometricEnrollments());
  syncLedgerReadLifecycle();
  logEvent("boot", `Initialized ${network()} (persistent=${b.persistent})`);
}

export async function refreshBiometricsCapability(): Promise<void> {
  try {
    const supported = await localAuth.isDeviceSupported();
    biometricsAvailable.set(supported);
  } catch {
    biometricsAvailable.set(false);
  }
}

export async function refreshBiometricEnrollments(): Promise<void> {
  const net = network();
  const list = wallets();
  const enrolled: string[] = [];
  for (const w of list) {
    if (!w.protected) continue;
    try {
      const store = getSecureStore();
      const expected = getBridge().systemAuthSlotId(net, w.name);
      const receipt = await store.read({ key: sysAuthReceiptName(w.name) });
      // Legacy V2 entries have no receipt. Their envelope binding is checked
      // after biometric authorization, never by releasing key material during
      // a passive refresh. A known mismatched receipt is always invalid.
      const valid = receipt === expected
        ? await store.containsKey({ key: sysAuthKeyName(w.name) })
        : (!receipt || receipt === `legacy-slot:${expected}`) && ((await store.containsKey({ key: sysAuthKeyName(w.name) })) ||
          (await store.containsKey({ key: legacySysAuthKeyName(net, w.name) })) ||
          (await store.containsKey({ key: legacySysAuthKeyName(net === "mainnet" ? "testnet" : "mainnet", w.name) })));
      if (valid) enrolled.push(w.name);
    } catch {
      // Ignore secure storage unavailability in restricted contexts
    }
  }
  if (network() === net && wallets() === list) biometricEnrolledNames.set(enrolled);
}

const protectionMutex = createProtectionMutex();

async function deleteAndVerifyTargetKeys(target: string): Promise<boolean> {
  const store = getSecureStore();
  const keys = [
    sysAuthReceiptName(target),
    sysAuthKeyName(target),
    legacySysAuthKeyName("testnet", target),
    legacySysAuthKeyName("mainnet", target),
  ];
  let allGone = true;
  for (const key of keys) {
    try {
      if (await store.containsKey({ key })) {
        await store.delete({ key });
      }
      if (await store.containsKey({ key })) {
        allGone = false;
      }
    } catch {
      allGone = false;
    }
  }
  return allGone;
}

async function enrollTargetsDurable(
  targets: readonly WalletSummary[],
  passcode: string,
): Promise<void> {
  const names = targets.map((w) => w.name);
  const prevEnabled = biometricTxSigningEnabled();
  // Write-ahead durable tentative intent BEFORE writing any SecureStorage key.
  // Each target receives a monotonic opId; commit/rollback ONLY touches its own opIds.
  const staged = stagePendingRevocations(names);

  const store = getSecureStore();
  const net = network();
  const bridge = getBridge();
  const written: string[] = [];
  const compensate = async () => {
    const clearedTokens = new Map<string, number>();
    for (const name of written) {
      const opId = staged.get(name);
      if (opId !== undefined && (await deleteAndVerifyTargetKeys(name))) {
        clearedTokens.set(name, opId);
      }
    }
    if (clearedTokens.size > 0) {
      try { commitClearedRevocations(clearedTokens); } catch { /* durable pending stays on disk */ }
    }
    await refreshBiometricEnrollments();
  };

  try {
    for (const w of targets) {
      const raw = bridge.prepareSystemAuthKey(net, w.name, passcode);
      written.push(w.name);
      await store.write({ key: sysAuthKeyName(w.name), value: raw });
      await store.write({ key: sysAuthReceiptName(w.name), value: JSON.parse(raw).slotId });
    }
  } catch (err) {
    await compensate();
    throw err;
  }

  // If any target's opId was superseded concurrently (e.g., detached/removed/revoked mid-enroll),
  // abort commit and compensate written credentials without clobbering the newer intent.
  for (const [name, opId] of staged) {
    if (pendingRevocationOps.get(name) !== opId) {
      await compensate();
      throw securityCodeError("authorization-context-changed");
    }
  }

  try {
    commitClearedRevocations(
      staged,
      () => biometricTxSigningEnabled.set(true),
      () => biometricTxSigningEnabled.set(prevEnabled),
    );
  } catch (err) {
    await compensate();
    throw err;
  }
  await refreshBiometricEnrollments();
}

async function revokeTargetsDurableUnlocked(targets: readonly string[]): Promise<void> {
  const cleanTargets = Array.from(new Set(targets.filter((n) => n.length > 0)));
  if (!cleanTargets.length) return;
  // Write-ahead durable revocation intent with per-target opIds BEFORE touching SecureStorage.
  const staged = stagePendingRevocations(cleanTargets);

  const confirmedTokens = new Map<string, number>();
  const failed: string[] = [];
  for (const [name, opId] of staged) {
    if (await deleteAndVerifyTargetKeys(name)) {
      confirmedTokens.set(name, opId);
      logEvent("security", `Revoked system_auth key for ${name}`);
    } else {
      failed.push(name);
    }
  }

  try {
    // Commit ONLY our confirmed opIds; concurrent intents for other wallets (or newer opIds
    // for the same wallet) remain untouched in pendingRevocationOps and disk prefs.
    commitClearedRevocations(confirmedTokens);
  } catch (err) {
    await refreshBiometricEnrollments();
    throw err;
  }
  await refreshBiometricEnrollments();
  if (failed.length > 0) {
    throw securityCodeError("system-auth-revoke-failed");
  }
}

export async function enrollWalletBiometrics(passcode: string): Promise<void> {
  return protectionMutex.runRegister(async () => {
    const w = selectedWallet();
    if (!w) throw new Error(t("wallet.errNoWallet"));
    await enrollTargetsDurable([w], passcode);
    statusBanner.set(t("wallet.statusBioEnabled", { name: w.name }));
    logEvent("security", `Enrolled system_auth key in SecureStorage for ${w.name}`);
  });
}

async function revokeWalletBiometricsUnlocked(target: string): Promise<void> {
  await revokeTargetsDurableUnlocked([target]);
}

export async function revokeWalletBiometrics(walletName?: string): Promise<void> {
  const target = walletName ?? selectedWallet()?.name;
  if (!target) return;
  return protectionMutex.runRegister(async () => {
    await revokeTargetsDurableUnlocked([target]);
  });
}

export async function reconcilePendingBiometricRevocations(): Promise<string[]> {
  if (pendingRevocationOps.size === 0) return [];
  return protectionMutex.runRegister(async () => {
    const snapshot = new Map(pendingRevocationOps);
    if (snapshot.size === 0) return [];
    const confirmedTokens = new Map<string, number>();
    for (const [name, opId] of snapshot) {
      if (await deleteAndVerifyTargetKeys(name)) {
        confirmedTokens.set(name, opId);
        logEvent("security", `Reconciled system_auth revocation for ${name}`);
      }
    }
    try {
      // Only remove opIds that we confirmed AND that were not superseded during deletion.
      commitClearedRevocations(confirmedTokens);
    } catch (err) {
      await refreshBiometricEnrollments();
      throw err;
    }
    await refreshBiometricEnrollments();
    return pendingBiometricRevocations();
  });
}

export function isWalletBiometricEnrolled(walletName?: string): boolean {
  const target = walletName ?? selectedWallet()?.name;
  if (!target) return false;
  return biometricEnrolledNames().includes(target);
}

export function isBiometricTxSigningUnavailable(): boolean {
  if (!biometricTxSigningEnabled() || !requiresExistingAppPassphrase()) return false;
  if (pendingBiometricRevocations().length > 0) return true;
  const enrolled = biometricEnrolledNames();
  return wallets().some((w) => w.protected && !enrolled.includes(w.name));
}

export function canLockSession(): boolean {
  return appLockEnabled() && requiresExistingAppPassphrase();
}

export function protectedSignerVerificationIdentity(): string {
  return wallets()
    .filter(w => w.protected)
    .map(w => `${w.name}:${w.address}`)
    .sort()
    .join("|");
}

export function stopSessionBiometrics(): void {
  void activeLocalAuth().stopAuthentication().catch(() => undefined);
}

export async function unlockAppWithBiometrics(
  isCurrent: () => boolean,
): Promise<"unlocked" | "unavailable" | "dismissed"> {
  if (!isCurrent()) return "dismissed";
  if (!biometricAppUnlockEnabled() || !(await activeLocalAuth().canCheckBiometrics())) return "unavailable";
  if (!isCurrent() || lifecycle() !== "active") return "dismissed";
  const ok = await activeLocalAuth().authenticate({
    localizedReason: t("wallet.bioUnlock"),
    options: {
      biometricOnly: true,
      biometricStrength: "strong",
      cancelTitle: t("common.cancel"),
      negativeButton: t("common.cancel"),
    },
  });
  if (!ok || !isCurrent()) return "dismissed";
  syncLockState(completeVerifiedSessionUnlock());
  logEvent("security", "Unlocked app via system biometrics");
  return "unlocked";
}

let bioUnlockSettingBusy = false;
export async function setBiometricAppUnlockEnabled(next: boolean): Promise<void> {
  if (bioUnlockSettingBusy) throw securityCodeError("security-setting-busy");
  if (appLocked() || lifecycle() !== "active") throw securityCodeError("security-setting-retired");
  bioUnlockSettingBusy = true;
  const prev = biometricAppUnlockEnabled();
  try {
    if (next && !prev) {
      if (!(await activeLocalAuth().canCheckBiometrics())) {
        throw securityCodeError("session-auth-unavailable");
      }
      const ok = await activeLocalAuth().authenticate({
        localizedReason: t("security.settings.biometric"),
        options: {
          biometricOnly: true,
          biometricStrength: "strong",
          cancelTitle: t("common.cancel"),
          negativeButton: t("common.cancel"),
        },
      });
      if (!ok) {
        throw securityCodeError("session-auth-cancelled");
      }
      if (appLocked() || lifecycle() !== "active") {
        throw securityCodeError("security-setting-retired");
      }
    }
    biometricAppUnlockEnabled.set(next);
    try {
      await savePrefsStrict();
    } catch (err) {
      biometricAppUnlockEnabled.set(prev);
      throw err;
    }
  } finally {
    bioUnlockSettingBusy = false;
  }
}

export async function setBiometricTxSigningEnabled(next: boolean, passcode?: string): Promise<void> {
  if (appLocked() || lifecycle() !== "active") {
    throw securityCodeError("security-setting-retired");
  }
  const needsPass = requiresExistingAppPassphrase();
  if (next && !needsPass) {
    throw securityCodeError("protected-signer-required");
  }
  const beforeIdentity = protectedSignerVerificationIdentity();
  if (needsPass) {
    if (!passcode || !getBridge().verifyAppPassphrase(passcode)) {
      throw securityCodeError("invalid-passcode");
    }
    if (appLocked() || lifecycle() !== "active") {
      throw securityCodeError("security-setting-retired");
    }
    if (protectedSignerVerificationIdentity() !== beforeIdentity) {
      throw securityCodeError("authorization-context-changed");
    }
  }
  if (next) {
    if (!(await activeLocalAuth().canCheckBiometrics())) {
      throw securityCodeError("session-auth-unavailable");
    }
    const ok = await activeLocalAuth().authenticate({
      localizedReason: t("settings.bioTxSigning"),
      options: {
        biometricOnly: true,
        biometricStrength: "strong",
        sensitiveTransaction: true,
        cancelTitle: t("common.cancel"),
        negativeButton: t("common.cancel"),
      },
    });
    if (!ok) {
      throw securityCodeError("user-cancel");
    }
    if (appLocked() || lifecycle() !== "active") {
      throw securityCodeError("security-setting-retired");
    }
    if (protectedSignerVerificationIdentity() !== beforeIdentity) {
      throw securityCodeError("authorization-context-changed");
    }
    const protectedList = wallets().filter(w => w.protected);
    if (!protectedList.length || !passcode) {
      throw securityCodeError("protected-signer-required");
    }
    await protectionMutex.runRegister(async () => {
      await enrollTargetsDurable(protectedList, passcode);
    });
    logEvent("security", `Biometric tx signing -> true (${protectedList.length} signers enrolled)`);
    return;
  }

  // Disable path: atomically persist feature-off + durable pending revocations FIRST,
  // then execute verified deletion + durable clear through reconcilePendingBiometricRevocations().
  const targets = Array.from(
    new Set([
      ...wallets().filter((w) => w.protected).map((w) => w.name),
      ...biometricEnrolledNames(),
      ...pendingBiometricRevocations(),
    ]),
  );
  const prevEnabled = biometricTxSigningEnabled();
  stagePendingRevocations(
    targets,
    () => biometricTxSigningEnabled.set(false),
    () => biometricTxSigningEnabled.set(prevEnabled),
  );

  const remaining = await reconcilePendingBiometricRevocations();
  if (remaining.length > 0) {
    logEvent("security", `Biometric tx signing disabled; pending revocation remains for: ${remaining.join(", ")}`, "warn");
    throw securityCodeError("system-auth-revoke-failed");
  }
  logEvent("security", "Biometric tx signing -> false (all credentials revoked and verified)");
}

interface ReviewedBiometricAttempt {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

async function releaseBiometricUnlockKeyUnlocked(
  reason: string,
  reviewAttempt?: ReviewedBiometricAttempt,
  strongBiometricsOnly = true,
): Promise<{ walletName: string; unlockKeyB64: string }> {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const net = network();
  const epoch = scopeEpoch;
  const ensureReviewCurrent = () => {
    if (!canUseBiometricTxSigning(w.name)) {
      throw new Error(t("wallet.errBioDisabled"));
    }
    if (epoch !== scopeEpoch || lifecycle() === "background" || appLocked() || network() !== net ||
        selectedWallet()?.name !== w.name || selectedWallet()?.address !== w.address) {
      throw new Error(t("wallet.errBioCancelled"));
    }
    if (reviewAttempt && (reviewAttempt.signal.aborted || !reviewAttempt.isCurrent())) {
      throw new Error(t("wallet.errBioCancelled"));
    }
  };
  ensureReviewCurrent();
  const auth = _localAuthOverride ?? (reviewAttempt ? reviewedLocalAuth : localAuth);
  const request = auth.authenticate({
    localizedReason: reason,
    options: reviewAttempt && strongBiometricsOnly
      ? { biometricOnly: true, biometricStrength: "strong", sensitiveTransaction: true }
      : { sensitiveTransaction: true },
  });
  const cancel = () => { void auth.stopAuthentication().catch(() => undefined); };
  reviewAttempt?.signal.addEventListener("abort", cancel, { once: true });
  let ok: boolean;
  try {
    ok = await request;
  } finally {
    reviewAttempt?.signal.removeEventListener("abort", cancel);
  }
  if (!ok) {
    const error = new Error(t("wallet.errBioCancelled"));
    if (reviewAttempt) throw Object.assign(error, { code: "ERR_BIOMETRICS_CANCELLED" });
    throw error;
  }
  ensureReviewCurrent();
  const store = getSecureStore();
  let stored = await store.read({ key: sysAuthKeyName(w.name) });
  if (!stored) {
    stored = await store.read({ key: legacySysAuthKeyName(net, w.name) });
  }
  if (!stored) {
    stored = await store.read({
      key: legacySysAuthKeyName(net === "mainnet" ? "testnet" : "mainnet", w.name),
    });
  }
  ensureReviewCurrent();
  if (!stored) {
    const error = new Error(t("wallet.errBioNotEnrolled"));
    if (reviewAttempt) throw Object.assign(error, { code: "ERR_BIOMETRICS_NOT_ENROLLED" });
    throw error;
  }
  const { slotId, unlockKeyB64 } = JSON.parse(stored) as { slotId: string; unlockKeyB64: string };
  if (slotId !== getBridge().systemAuthSlotId(net, w.name)) {
    const error = new Error(t("wallet.errBioNotEnrolled"));
    if (reviewAttempt) throw Object.assign(error, { code: "ERR_BIOMETRICS_NOT_ENROLLED" });
    throw error;
  }
  // Only after user authorization and native envelope binding.
  await store.write({ key: sysAuthKeyName(w.name), value: stored });
  ensureReviewCurrent();
  await store.write({ key: sysAuthReceiptName(w.name), value: slotId });
  ensureReviewCurrent();
  return { walletName: w.name, unlockKeyB64 };
}

async function withBiometricUnlockKey<T>(
  reason: string,
  operation: (ctx: { walletName: string; unlockKeyB64: string }) => Promise<T> | T,
  reviewAttempt?: ReviewedBiometricAttempt,
  strongBiometricsOnly = true,
): Promise<T> {
  return protectionMutex.runBiometricSign(async () => {
    const ctx = await releaseBiometricUnlockKeyUnlocked(reason, reviewAttempt, strongBiometricsOnly);
    return await operation(ctx);
  });
}

export async function signSep53WithBiometrics(message: string, attempt: ReviewedBiometricAttempt): Promise<Sep53SignatureResult> {
  const activityScope = currentActivityScope();
  return withBiometricUnlockKey(t("wallet.bioSignSep53"), ({ walletName, unlockKeyB64 }) => {
    if (attempt.signal.aborted || !attempt.isCurrent()) throw new Error(t("wallet.errBioCancelled"));
    const raw = getBridge().signSep53WithSystemAuthKey(network(), walletName, unlockKeyB64, message);
    const res = JSON.parse(raw) as Sep53SignatureResult;
    pushSessionSubmission(activityScope, {
      id: `sep53-bio-${Date.now()}`,
      kind: "sep53-biometric",
      status: "signed-local",
      summary: "SEP-53 signed",
      hash: res.signature.slice(0, 20),
    });
    return res;
  }, attempt);
}

export async function submitPaymentWithBiometrics(
  prepId: string,
  summary: string,
  reviewAttempt?: ReviewedBiometricAttempt,
): Promise<SubmitResult> {
  assertPreparedOwner(prepId);
  const activityScope = currentActivityScope();
  return withBiometricUnlockKey(t("wallet.bioAuthPayment"), async ({ unlockKeyB64 }) => {
    if (reviewAttempt && (reviewAttempt.signal.aborted || !reviewAttempt.isCurrent())) {
      throw new Error(t("wallet.errBioCancelled"));
    }
    const res = await journaledSubmit(activityScope,()=>getBridge().submitPreparedPaymentWithSystemAuthKey(
      network(),
      prepId,
      unlockKeyB64,
    ),prepId);
    pushSessionSubmission(activityScope, {
      id: `pay-bio-${Date.now()}`,
      kind: "payment-biometric",
      status: res.status??"submitted",
      summary,
      hash: res.hash,
      ledger: res.ledger,
    });
    logEvent("tx", `Biometric payment ${res.status??"submitted"}: ${res.hash.slice(0, 12)}`);
    reloadWalletScopedState();
    return res;
  }, reviewAttempt);
}

export async function submitTrustlineWithBiometrics(
  prepId: string,
  summary: string,
  reviewAttempt?: ReviewedBiometricAttempt,
): Promise<SubmitResult> {
  assertPreparedOwner(prepId);
  const activityScope = currentActivityScope();
  return withBiometricUnlockKey(t("wallet.bioAuthTrustline"), async ({ unlockKeyB64 }) => {
    if(reviewAttempt&&(reviewAttempt.signal.aborted||!reviewAttempt.isCurrent()))throw new Error(t("wallet.errBioCancelled"));
    const res = await journaledSubmit(activityScope,()=>getBridge().submitPreparedTrustlineWithSystemAuthKey(
      network(),
      prepId,
      unlockKeyB64,
    ),prepId);
    pushSessionSubmission(activityScope, {
      id: `trust-bio-${Date.now()}`,
      kind: "trustline-biometric",
      status: res.status??"submitted",
      summary,
      hash: res.hash,
      ledger: res.ledger,
    });
    logEvent("tx", `Biometric trustline ${res.status??"submitted"}: ${res.hash.slice(0, 12)}`);
    reloadWalletScopedState();
    return res;
  }, reviewAttempt);
}

export async function submitOfferWithBiometrics(
  prepId: string,
  summary: string,
  reviewAttempt: ReviewedBiometricAttempt,
): Promise<SubmitResult> {
  assertPreparedOwner(prepId);
  const activityScope = currentActivityScope();
  return withBiometricUnlockKey(t("wallet.bioAuthOffer"), async ({ unlockKeyB64 }) => {
    if (reviewAttempt.signal.aborted || !reviewAttempt.isCurrent()) {
      throw new Error(t("wallet.errBioCancelled"));
    }
    const res = await journaledSubmit(activityScope,()=>getBridge().submitPreparedOfferWithSystemAuthKey(
      network(),
      prepId,
      unlockKeyB64,
    ),prepId);
    pushSessionSubmission(activityScope, {
      id: `offer-bio-${Date.now()}`,
      kind: "offer-biometric",
      status: res.status??"submitted",
      summary,
      hash: res.hash,
      ledger: res.ledger,
    });
    logEvent("tx", `Biometric offer ${res.status??"submitted"}: ${res.hash.slice(0, 12)}`);
    reloadWalletScopedState();
    return res;
  }, reviewAttempt);
}

export async function submitCustomTxWithBiometrics(
  prepId: string,
  kind: string,
  summary: string,
  reviewAttempt?: ReviewedBiometricAttempt,
): Promise<SubmitResult> {
  assertPreparedOwner(prepId);
  const activityScope = currentActivityScope();
  return withBiometricUnlockKey(t("wallet.bioAuthKind", { kind }), async ({ unlockKeyB64 }) => {
    if (reviewAttempt && (reviewAttempt.signal.aborted || !reviewAttempt.isCurrent())) {
      throw new Error(t("wallet.errBioCancelled"));
    }
    const res = await journaledSubmit(activityScope,()=>getBridge().submitPreparedCustomTxWithSystemAuthKey(
      network(),
      prepId,
      unlockKeyB64,
    ),prepId);
    pushSessionSubmission(activityScope, {
      id: `${kind}-bio-${Date.now()}`,
      kind: `${kind}-biometric`,
      status: res.status??"submitted",
      summary,
      hash: res.hash,
      ledger: res.ledger,
    });
    logEvent("tx", `Biometric ${kind} ${res.status??"submitted"}: ${res.hash.slice(0, 12)}`);
    reloadWalletScopedState();
    return res;
  }, reviewAttempt);
}

export async function signExternalXdrWithBiometrics(
  txXdrB64: string,
  summary: string,
): Promise<string> {
  const activityScope = currentActivityScope();
  return withBiometricUnlockKey(t("wallet.bioAuthDapp"), ({ walletName, unlockKeyB64 }) => {
    const raw = getBridge().signExternalXdrWithSystemAuthKey(
      network(),
      walletName,
      unlockKeyB64,
      txXdrB64,
    );
    const { signedXdr } = JSON.parse(raw) as { signedXdr: string };
    pushSessionSubmission(activityScope, {
      id: `dapp-bio-${Date.now()}`,
      kind: "dapp-xdr-biometric",
      status: "signed-local",
      summary: `dApp XDR signed via biometrics (${summary.slice(0, 32)})`,
      hash: signedXdr.slice(0, 20),
    });
    logEvent("dapp", "Biometric external XDR signed");
    return signedXdr;
  });
}

export function clearHomeSubModes(): void {
  resetAllStacks();
}

export function selectWallet(name: string): void {
  const target = visibleWallets().find(w => w.name === name && w.network === network());
  if (!target) return;
  const before=ledgerScopeKey(currentLedgerScope());
  retireLedgerReads();
  if (name !== selectedWalletName()) discardBackupScreen();
  retirePreparedAuthority();
  scopeEpoch += 1;
  setWalletDefault(target);
  clearHomeSubModes();
  accountPickerOpen.set(false);
  balanceSnapshot.set(null);
  historyOwner.reset();resetMarketReads();
  openOffers.set([]);
  claimableBalances.set([]);
  contractTokens.set([]);
  liquidityPools.set([]);
  reloadWalletScopedState();
  restartSameLedgerScope(before);
  void savePrefs();
  if (storagePersistent()) {
    void refreshHorizon();
  }
  logEvent("wallet", `Selected wallet ${name}`);
}

export async function setNetwork(next: NetworkId): Promise<void> {
  if (network() === next) return;
  retireLedgerReads();
  discardBackupScreen();
  retirePreparedAuthority();
  scopeEpoch += 1;
  network.set(next);
  dappDirectoryOwner.retire();resetDappIconDisplay();recentDappUnavailable.set(false);
  dappsStack.popToRoot();
  activeDappUrl.set(null);
  balanceSnapshot.set(null);
  historyOwner.reset();resetMarketReads();
  openOffers.set([]);
  claimableBalances.set([]);
  contractTokens.set([]);
  liquidityPools.set([]);
  errorBanner.set(null);
  statusBanner.set(t("wallet.statusSwitchedNet", { net: next }));
  refreshNetworkConfig();
  resetHorizonHealth();
  reloadWalletScopedState();
  logEvent("network", `Switched network to ${next}`);
  await savePrefs();
  if (selectedWallet()) {
    void refreshHorizon();
  }
}

export async function setThemeMode(next: ThemeMode): Promise<void> {
  themeMode.set(next);
  syncNshTheme();
  await savePrefs();
}

export async function setAccentTheme(next: ThemeAccentId): Promise<void> {
  accentTheme.set(next);
  syncNshTheme();
  logEvent("ui", `Accent seed -> ${next}`);
  await savePrefs();
}

export async function setDiscreet(next: boolean): Promise<void> {
  discreetMode.set(next);
  await savePrefs();
}

export async function setDeveloperMode(next: boolean): Promise<void> {
  const prevDev = developerMode();
  const prevDesired = screenCaptureProtectionEnabled();
  const prevRequired = !prevDev || prevDesired;
  if (!next) {
    const caps = readPrivacyShieldCaps();
    privacyShieldCaps.set(caps);
    if (caps.screenCaptureSupported && !syncScreenCaptureWindowState(true)) {
      throw securityCodeError("screen-capture-protection-failed");
    }
    screenCaptureProtectionEnabled.set(true);
  }
  developerMode.set(next);
  try {
    await savePrefsStrict();
  } catch (err) {
    developerMode.set(prevDev);
    screenCaptureProtectionEnabled.set(prevDesired);
    if (!next && readPrivacyShieldCaps().screenCaptureSupported) {
      // Never guess "protected" when rollback fails: syncScreenCaptureWindowState marks "unknown".
      syncScreenCaptureWindowState(prevRequired);
    }
    throw err;
  }
  logEvent("settings", `Developer mode -> ${next}`);
  if (!next && network() === "testnet") {
    await setNetwork("mainnet");
  }
}

export async function setRemoteDappIconsEnabled(next: boolean): Promise<void> {
  remoteDappIconsEnabled.set(next);
  if(!next)resetDappIconDisplay();
  logEvent("privacy", `Remote dApp icons -> ${next}`);
  await savePrefs();
}

export async function setHapticsEnabled(next: boolean): Promise<void> {
  hapticsEnabled.set(next);
  await savePrefs();
}

export async function setUseSystemSeparators(next: boolean): Promise<void> {
  useSystemSeparators.set(next);
  await savePrefs();
}

export async function setShowReserveValue(next: boolean): Promise<void> {
  showReserveValue.set(next);
  await savePrefs();
}

export async function setDustFiltered(next: boolean): Promise<void> {
  dustFiltered.set(next);
  await savePrefs();
}

export async function setShowTechnicalActivity(next: boolean): Promise<void> {
  showTechnicalActivity.set(next);
  await savePrefs();
}

export async function toggleFavoriteAsset(identity: string): Promise<void> {
  const clean = identity.trim();
  if (!clean || clean === "XLM") return;
  const cur = favoriteAssetKeys();
  const next = cur.includes(clean) ? cur.filter((x) => x !== clean) : [...cur, clean];
  favoriteAssetKeys.set(next);
  await savePrefs();
}

export async function setHomeAssetFilters(patch: Partial<HomeAssetFilters>): Promise<void> {
  homeAssetFilters.set({ ...homeAssetFilters(), ...patch });
  await savePrefs();
}

export async function setAutoLockTimeoutSec(seconds: number): Promise<void> {
  if (!isAllowedAutoLockTimeoutSec(seconds)) {
    throw securityCodeError("invalid-security-preferences");
  }
  const prev = autoLockTimeoutSec();
  autoLockTimeoutSec.set(seconds);
  try {
    await savePrefsStrict();
  } catch (err) {
    autoLockTimeoutSec.set(prev);
    throw err;
  }
}

// The original recent-history state machine owns validation, MRU ordering,
// cap, and failure behavior. The prefs adapter rolls back a failed write.
function mutateRecentDapp(net:NetworkId,change:(owner:ReturnType<typeof createDappRecentHistory>)=>void){
  if(net!==network())return;
  const owner=createDappRecentHistory({
    read:()=>recentDappsByNetwork()[net],
    replace:(_network,origins)=>{
      if(net!==network())throw new Error(t("dapps.website.recentUnavailable"));
      const old=recentDappsByNetwork();
      recentDappsByNetwork.set({...old,[net]:origins});
      try{writePrefs();}catch(error){recentDappsByNetwork.set(old);throw error;}
    }
  },net);
  try{change(owner);recentDappUnavailable.set(owner.getSnapshot().unavailable);}finally{owner.close();}
}
export async function recordRecentDapp(url:string,net:NetworkId=network()):Promise<void>{
  mutateRecentDapp(net,owner=>owner.record(url));
}
export async function removeRecentDapp(origin:string,net:NetworkId=network()):Promise<void>{
  mutateRecentDapp(net,owner=>owner.remove(origin));
}

export function renameWallet(name: string, label: string, target?: WalletTarget): WalletSummary {
  if (target && managedWallet(target).name !== name) throw new Error(t("wallet.errNoWallet"));
  const updated = JSON.parse(getBridge().renameWallet(name, label)) as WalletSummary;
  reloadWalletScopedState();
  statusBanner.set(t("wallet.statusUpdatedLabel", { name: walletDisplayName(updated) }));
  logEvent("wallet", `Renamed wallet ${name} -> ${label}`);
  return updated;
}

export function moveWallet(name: string, address: string, direction: -1 | 1): void {
  const target = managedWallet({ name, address, network: network() });
  const previous = walletOrder();
  walletOrder.set(moveWalletOrder(previous, wallets(), walletIdentity(target), direction));
  try { writePrefs(); } catch (err) { walletOrder.set(previous); throw err; }
  wallets.set(orderedWallets(wallets(), walletOrder()));
}
export function setWalletHidden(name: string, hidden: boolean, target?: WalletTarget): WalletSummary {
  const w = target ? managedWallet(target) : wallets().find(item => item.name === name && item.network === network());
  if (!w || w.name !== name) throw new Error(t("wallet.errNoWallet"));
  if (!!w.hidden === hidden) return w;
  if (hidden && visibleWallets().length <= 1) throw new Error(t("accounts.visibility.lastVisible"));
  const before=ledgerScopeKey(currentLedgerScope());
  const updated=JSON.parse(getBridge().setWalletHiddenForAccount(network(), name, w.address, hidden)) as WalletSummary;
  if (hidden) walletDefaults.set(removeWalletDefault(walletDefaults(), walletIdentity(w)));
  retireLedgerReads();
  reloadWalletScopedState();
  restartSameLedgerScope(before);
  void savePrefs();
  if (storagePersistent()) void refreshHorizon();
  statusBanner.set(hidden ? t("wallet.statusHidden", { name: walletDisplayName(updated) }) : t("wallet.statusRestored", { name: walletDisplayName(updated) }));
  return updated;
}

export async function setAppLockEnabled(next: boolean): Promise<void> {
  const prev = appLockEnabled();
  getBridge().setAppLockEnabled(next);
  appLockEnabled.set(next);
  try {
    await savePrefsStrict();
  } catch (err) {
    appLockEnabled.set(prev);
    try { getBridge().setAppLockEnabled(prev); } catch { /* best-effort rollback */ }
    throw err;
  }
  if (!next) syncLockState(completeVerifiedSessionUnlock());
  logEvent("security", `App Lock -> ${next}`);
}

export function lockAppNow(): void {
  if (wallets().some((w) => w.protected)) {
    syncLockState(markSessionLocked("manual"));
    logEvent("security", "App locked manually");
  } else {
    errorBanner.set(t("wallet.errLockNoWallet"));
  }
}

export function unlockAppWithPasscode(passcode: string): boolean {
  try {
    if (getBridge().unlockSessionWithPasscode(network(), selectedWallet()?.name ?? "", passcode)) {
      syncLockState(completeVerifiedSessionUnlock());
      logEvent("security", "Unlocked app with unified passphrase");
      return true;
    }
  } catch { /* keep locked */ }
  logEvent("security", "App unlock failed (invalid passphrase)", "warn");
  return false;
}
export function unlockAppWithLegacyPasscodes(entries: readonly (readonly [string, string])[]): boolean {
  try {
    if (getBridge().unlockSessionWithLegacyPasscodes(JSON.stringify(entries))) {
      syncLockState(completeVerifiedSessionUnlock());
      return true;
    }
  } catch { /* keep locked */ }
  return false;
}

export function setCustomEndpoints(horizonUrl: string, rpcUrl: string): NetworkConfigInfo {
  const before=ledgerScopeKey(currentLedgerScope());
  const cfg = JSON.parse(
    getBridge().setCustomEndpoints(network(), horizonUrl.trim(), rpcUrl.trim()),
  ) as NetworkConfigInfo;
  retirePreparedAuthority();scopeEpoch++;
  networkConfig.set(cfg);
  logEvent("network", `Custom endpoints updated for ${network()}`);
  retireLedgerReads();
  syncLedgerSelection();
  restartSameLedgerScope(before);
  return cfg;
}

export function setMainnetWriteAllowed(enabled: boolean): boolean {
  const previous=mainnetWriteEnabled();
  const ok = getBridge().setMainnetWriteEnabled(enabled);
  if(previous!==ok){retirePreparedAuthority();scopeEpoch++;}
  mainnetWriteEnabled.set(ok);
  refreshNetworkConfig();
  logEvent("security", `Mainnet write gate -> ${ok}`, ok ? "warn" : "info");
  return ok;
}

export async function setLocale(next: LocaleId): Promise<void> {
  locale.set(next);
  await savePrefs();
}

export const requestFiatQuoteActive=signal(false);
let headlessQuoteRequested=false;
const quoteOwner=createQuoteLifecycle({load:fetchCoinGeckoXlmQuote,publish:state=>{xlmQuote.set(state.quote);xlmQuoteBusy.set(state.busy);xlmQuoteError.set(state.error?t("preferences.quoteUnavailable"):null);}});
export function syncDisplayMediaLifecycle(){
 if(!ledgerReady)return;
 const fg=lifecycle()==="active"&&!appLocked(),conn=systemNetwork(),route=homeStack.routes().at(-1);
 const inSettings=activeTab()==="settings"&&settingsStack.routes().at(-1)==="general-settings";
 const onHome=activeTab()==="home"&&network()==="mainnet"&&!!selectedWallet()&&(route==="home"||route==="asset-details"||route==="send-form"||route==="request"&&requestFiatQuoteActive());
 quoteOwner.update({currency:fiatCurrency(),foreground:fg,active:inSettings||onHome,available:(storagePersistent()||hasCustomXlmQuoteFetcher()||headlessQuoteRequested)&&(conn.online||conn.kind==="unknown"),clearOnError:inSettings});
 hydrateDappCatalog();
 syncAccountAvatars({network:network(),enabled:externalAccountAvatarsEnabled()&&avatarConsentAccepted(),readable:fg&&(conn.online||conn.kind==="unknown"),foreground:fg,available:storagePersistent(),bridge:getBridge});
}
export async function refreshXlmQuote(force=false){if(!storagePersistent()&&activeTab()==="settings"&&settingsStack.routes().at(-1)==="general-settings")headlessQuoteRequested=true;syncDisplayMediaLifecycle();return quoteOwner.refresh(force);}
export async function setFiatCurrency(next:FiatCurrency){fiatCurrency.set(next);syncDisplayMediaLifecycle();await savePrefs();await quoteOwner.refresh(false);}

function activateSavedWallet(saved: WalletSummary): void {
  const before = ledgerScopeKey(currentLedgerScope());
  retireLedgerReads();
  clearScopedLedgerData();
  contractTokens.set([]);
  dappGrants.set([]);
  setWalletDefault(saved);
  reloadWalletScopedState();
  restartSameLedgerScope(before);
  void savePrefs();
  if (storagePersistent()) void refreshHorizon();
}
function defaultWalletName(prefix: string): string {
  return `${prefix}-${wallets().length + 1}`;
}

export function addWatchOnlyWallet(addressInput: string, nameInput: string): boolean {
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    const label = nameInput.trim() || defaultWalletName("Watch");
    const saved = JSON.parse(
      getBridge().addWatchWallet(network(), label, addressInput.trim()),
    ) as WalletSummary;
    activateSavedWallet(saved);
    statusBanner.set(t("wallet.statusAddedWatch", { name: saved.name, addr: shortAddress(saved.address) }));
    logEvent("wallet", `Added watch-only ${saved.name}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function requiresExistingAppPassphrase(): boolean {
  return wallets().some(w => w.protected);
}
function assertProvisionPolicy(passcode: string, confirmation: string, risk: boolean): void {
  if (requiresExistingAppPassphrase()) return;
  assertNewProtectionPassphrase(passcode, risk);
  if (passcode !== confirmation) throw new Error(t("accounts.add.import.passphraseMismatch"));
}
export function protectionErrorText(error: unknown): string {
  const message = String(error);
  if (message.includes("app-passphrase-numeric-only")) return t("passphrase.policy.numeric-only");
  if (message.includes("app-passphrase-predictable")) return t("passphrase.policy.predictable");
  if (message.includes("app-passphrase-short-risk-required")) return t("passphrase.policy.shortRisk");
  if (message.includes("app-passphrase-confirmation-mismatch") || message.includes("passphrase-confirmation-invalid"))
    return t("accounts.add.import.passphraseMismatch");
  if (message.includes("invalid-passcode")) return t("accounts.add.import.invalidPassphrase");
  if (message.includes("developer-mode-required")) return t("wallet.errCaptureDevMode");
  if (message.includes("screen-capture-protection-failed") || message.includes("system-auth-revoke-failed") ||
      message.includes("security-setting-busy") || message.includes("security-setting-retired") ||
      message.includes("authorization-context-changed") || message.includes("protected-signer-required"))
    return t("security.settings.error");
  if (message.includes("session-auth-unavailable") || message.includes("session-auth-cancelled") ||
      message.includes("security-preferences-save-failed"))
    return t("security.settings.preferenceError");
  if (message.includes("protection-rotation-recovery-required")) return t("security.appPassphraseRecoveryRequired");
  if (message.includes("protection-")) return t("recovery.changeError");
  return error instanceof Error ? error.message : String(error);
}

export type NewMnemonicWordCount = "24" | "12";
export const DEFAULT_NEW_MNEMONIC_WORD_COUNT: NewMnemonicWordCount = "24";

export function createProtectedWallet(
  nameInput: string,
  passcode: string,
  wordCount: NewMnemonicWordCount = DEFAULT_NEW_MNEMONIC_WORD_COUNT,
  confirmation = "", shortRiskAccepted = false,
): string | null {
  if (appLocked()) return null;
  const oldDraftId = newWalletDraft()?.draftId;
  if (oldDraftId) discardNewWalletDraft(oldDraftId);
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    assertProvisionPolicy(passcode, confirmation, shortRiskAccepted);
    const net = network();
    const label = nameInput.trim() || defaultWalletName("Wallet");
    const res = JSON.parse(
      getBridge().beginMnemonicWalletDraft(net, label, passcode, Number(wordCount), confirmation, shortRiskAccepted),
    ) as Omit<NewWalletDraft, "network">;
    newWalletDraft.set({ ...res, network: net });
    return res.draftId;
  } catch (err) {
    errorBanner.set(protectionErrorText(err));
    return null;
  }
}

export function saveGeneratedWallet(
  draftId: string,
  proof: Readonly<{ state: MnemonicBackupVerificationState; answers: readonly string[] }> | null,
): boolean {
  const draft = newWalletDraft();
  if (!draft || draft.draftId !== draftId || draft.network !== network() || appLocked()) return false;
  if (proof && proof.state.kind !== "challenge") return false;
  const pairs = proof?.state.kind === "challenge"
    ? proof.state.positions.map((position, index) => [position, proof.answers[index] ?? ""])
    : null;
  let wallet: WalletSummary;
  try {
    wallet = JSON.parse(getBridge().saveMnemonicWalletDraft(draftId, draft.network, JSON.stringify(pairs))) as WalletSummary;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
  newWalletDraft.set(null);
  activateSavedWallet(wallet);
  statusBanner.set(t(proof ? "wallet.statusBackupVerified" : "wallet.statusBackupDeferred", { name: wallet.name }));
  logEvent("wallet", `Saved generated wallet ${wallet.name}`);
  return true;
}

export function finishVerifiedBackup(walletName: string, address: string): void {
  if (!getBridge().finishWalletBackup(walletName, address)) throw new Error(t("accounts.backup.unverified"));
  // The record is authoritative; prefs are only a legacy compatibility cache.
  clearDeferredBackupFor(walletName);
  wallets.set(wallets().map((w) => w.name === walletName && w.address === address
    ? { ...w, backupPending: false } : w));
  statusBanner.set(t("wallet.statusBackupVerified", { name: walletName }));
}

export function deriveHdWallet(
  newName: string,
  accountIndex: number,
  passcode: string,
): WalletSummary {
  const src = selectedWallet();
  if (!src) throw new Error(t("wallet.errNoSourceWallet"));
  const label = newName.trim() || `${src.name}-HD${accountIndex}`;
  const derived = JSON.parse(
    getBridge().deriveHdWallet(network(), src.name, label, accountIndex, passcode),
  ) as WalletSummary;
  activateSavedWallet(derived);
  statusBanner.set(t("wallet.statusDerivedHd", { name: derived.name, index: accountIndex }));
  logEvent("wallet", `Derived HD wallet ${derived.name} idx=${accountIndex}`);
  return derived;
}

export function importMnemonicWallet(
  nameInput: string,
  phrase: string,
  passcode: string,
  confirmation = "", shortRiskAccepted = false,
): boolean {
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    assertProvisionPolicy(passcode, confirmation, shortRiskAccepted);
    const label = nameInput.trim() || defaultWalletName("Phrase");
    const saved = JSON.parse(
      getBridge().importMnemonicWallet(network(), label, phrase.trim(), passcode, confirmation, shortRiskAccepted),
    ) as WalletSummary;
    activateSavedWallet(saved);
    statusBanner.set(t("wallet.statusImported", { name: saved.name }));
    logEvent("wallet", `Imported mnemonic wallet ${saved.name}`);
    return true;
  } catch (err) {
    errorBanner.set(protectionErrorText(err));
    return false;
  }
}

export function importSecretWallet(
  nameInput: string,
  secret: string,
  passcode: string,
  confirmation = "", shortRiskAccepted = false,
): boolean {
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    assertProvisionPolicy(passcode, confirmation, shortRiskAccepted);
    const label = nameInput.trim() || defaultWalletName("Imported");
    const saved = JSON.parse(
      getBridge().importSecretWallet(network(), label, secret.trim(), passcode, confirmation, shortRiskAccepted),
    ) as WalletSummary;
    activateSavedWallet(saved);
    statusBanner.set(t("wallet.statusImported", { name: saved.name }));
    logEvent("wallet", `Imported secret wallet ${saved.name}`);
    return true;
  } catch (err) {
    errorBanner.set(protectionErrorText(err));
    return false;
  }
}

export function attachWalletSecret(secret: string, passcode: string, confirmation = "", shortRiskAccepted = false, target?: WalletTarget): WalletSummary {
  const w = managedWallet(target);
  if (!w) throw new Error(t("wallet.errNoWallet"));
  assertProvisionPolicy(passcode, confirmation, shortRiskAccepted);
  const updated = JSON.parse(
    getBridge().attachWalletSecret(network(), w.name, secret.trim(), passcode, confirmation, shortRiskAccepted),
  ) as WalletSummary;
  reloadWalletScopedState();
  statusBanner.set(t("wallet.statusAttachedSecret", { name: updated.name }));
  return updated;
}

export function attachWalletMnemonic(phrase: string, passcode: string, confirmation = "", shortRiskAccepted = false, target?: WalletTarget): WalletSummary {
  const w = managedWallet(target);
  if (!w) throw new Error(t("wallet.errNoWallet"));
  assertProvisionPolicy(passcode, confirmation, shortRiskAccepted);
  const updated = JSON.parse(
    getBridge().attachWalletMnemonic(network(), w.name, phrase.trim(), passcode, confirmation, shortRiskAccepted),
  ) as WalletSummary;
  reloadWalletScopedState();
  statusBanner.set(t("wallet.statusAttachedPhrase", { name: updated.name }));
  return updated;
}

export function detachWalletSigner(passcode: string, target?: WalletTarget): WalletSummary {
  const w = managedWallet(target);
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const alreadyPending = pendingRevocationOps.has(w.name);
  const stagedTokens = w.protected ? stagePendingRevocations([w.name]) : null;
  const rollbackTokens = stagedTokens && !alreadyPending ? stagedTokens : null;
  let updated: WalletSummary;
  try {
    updated = JSON.parse(
      getBridge().detachWalletSigner(network(), w.name, passcode),
    ) as WalletSummary;
  } catch (err) {
    if (rollbackTokens) {
      try { commitClearedRevocations(rollbackTokens); } catch { /* leave durable pending intent if rollback fails */ }
    }
    throw err;
  }
  void reconcilePendingBiometricRevocations().catch(() => undefined);
  clearDeferredBackupFor(updated.name);
  reloadWalletScopedState();
  statusBanner.set(t("wallet.statusDetached", { name: updated.name }));
  return updated;
}

export function revealWalletBackup(passcode: string, target?: WalletTarget): RevealedBackup {
  const w = managedWallet(target);
  if (!w) throw new Error(t("wallet.errNoWallet"));
  return JSON.parse(
    getBridge().revealWalletBackup(network(), w.name, passcode),
  ) as RevealedBackup;
}

async function changeProtection(
  current: string | readonly (readonly [string, string])[],
  next: string, confirmation: string, shortRiskAccepted: boolean,
): Promise<boolean> {
  if (appLocked() || protectionMutex.isBusy() || protectionMutex.isAuthenticating()) {
    throw new Error(t("recovery.changeError"));
  }
  assertNewProtectionPassphrase(next, shortRiskAccepted);
  if (next !== confirmation) throw new Error(t("accounts.add.import.passphraseMismatch"));
  if (typeof current === "string" && (!current || next === current)) {
    throw new Error(t("recovery.changeError"));
  }
  const inventory = wallets().filter(w => w.protected);
  const enrolled = inventory.filter(w => isWalletBiometricEnrolled(w.name));
  const net = network();
  const initialEpoch = scopeEpoch;
  return protectionMutex.runExclusive(async () => {
    const bridge = getBridge();
    // Existing installs may have a biometric entry predating receipt metadata.
    // Record only the non-secret old slot before the native journal is committed.
    // A failed/cancelled rotation leaves the original slot intact; an interrupted
    // successful rotation makes the marker mismatch and requires re-enrollment.
    const beforeStore = getSecureStore();
    for (const w of enrolled) {
      if (!await beforeStore.read({ key: sysAuthReceiptName(w.name) })) {
        const oldSlot = bridge.systemAuthSlotId(net, w.name);
        await beforeStore.write({ key: sysAuthReceiptName(w.name), value: `legacy-slot:${oldSlot}` });
      }
    }
    // The async storage step must not authorize a different session.
    if (network() !== net || scopeEpoch !== initialEpoch || lifecycle() !== "active" || appLocked() ||
        wallets().filter(w => w.protected).length !== inventory.length ||
        inventory.some(w => !wallets().some(x => x.name === w.name && x.address === w.address && x.protected))) {
      throw new Error(t("recovery.changeError"));
    }
    const ok = typeof current === "string"
      ? bridge.reprotectWalletPasscode(net, selectedWallet()?.name ?? "", current, next, confirmation, shortRiskAccepted)
      : bridge.migrateLegacyAppPassphrase(JSON.stringify(current), next, confirmation, shortRiskAccepted);
    if (!ok) return false;
    retirePreparedAuthority();
    scopeEpoch += 1;
    const oldDraft = newWalletDraft()?.draftId;
    if (oldDraft) discardNewWalletDraft(oldDraft);
    const unchanged = (w: WalletSummary) => wallets().some(x => x.name === w.name && x.address === w.address && x.protected);
    // Restore every enrolled signer only against its new envelope. Never
    // leave old unlock keys advertised as usable if the renewal failed.
    for (const w of enrolled) {
      if (!unchanged(w)) continue;
      let stagedRenew: Map<string, number> | null = null;
      try {
        stagedRenew = stagePendingRevocations([w.name]);
        const raw = bridge.prepareSystemAuthKey(net, w.name, next);
        const store = getSecureStore();
        await store.write({ key: sysAuthKeyName(w.name), value: raw });
        await store.write({ key: sysAuthReceiptName(w.name), value: JSON.parse(raw).slotId });
        if (unchanged(w)) {
          for (const old of ["testnet","mainnet"] as const) {
            if (await store.containsKey({ key: legacySysAuthKeyName(old, w.name) })) {
              await store.delete({ key: legacySysAuthKeyName(old, w.name) });
            }
          }
          commitClearedRevocations(stagedRenew);
        }
      } catch {
        if (stagedRenew) {
          if (await deleteAndVerifyTargetKeys(w.name)) {
            try { commitClearedRevocations(stagedRenew); } catch { /* durable pending stays on disk */ }
          }
        } else if (unchanged(w)) {
          await revokeTargetsDurableUnlocked([w.name]).catch(() => undefined);
        }
      }
    }
    reloadWalletScopedState();
    await refreshBiometricEnrollments();
    statusBanner.set(t("security.appPassphraseChanged"));
    logEvent("security", "Reprotected all protected signers");
    return true;
  });
}
export function reprotectWalletPasscode(
  current: string, next: string, confirmation: string, shortRiskAccepted = false,
): Promise<boolean> {
  return changeProtection(current, next, confirmation, shortRiskAccepted);
}
export function migrateLegacyAppPassphrase(
  entries: readonly (readonly [string, string])[], next: string, confirmation: string, shortRiskAccepted = false,
): Promise<boolean> {
  return changeProtection(entries, next, confirmation, shortRiskAccepted);
}

export function removeSelectedWallet(expected: Pick<WalletSummary, "name" | "address"> & { network?: NetworkId }): boolean {
  const w = wallets().find((item) => item.name === expected.name && item.address === expected.address && item.network === network() && (!expected.network || expected.network === network()));
  if (!w) { errorBanner.set(t("accounts.delete.error")); return false; }
  errorBanner.set(null);
  const alreadyPending = pendingRevocationOps.has(w.name);
  let rollbackTokens: Map<string, number> | null = null;
  try {
    const before=ledgerScopeKey(currentLedgerScope());
    if (w.protected) {
      const staged = stagePendingRevocations([w.name]);
      if (!alreadyPending) rollbackTokens = staged;
    }
    // Do not revoke authorization or discard reminders if native deletion is refused.
    if (!getBridge().removeWallet(network(), w.name, expected.address)) {
      if (rollbackTokens) {
        try { commitClearedRevocations(rollbackTokens); } catch { /* leave durable pending intent */ }
      }
      throw new Error(t("accounts.delete.error"));
    }
    retireLedgerReads();
    void reconcilePendingBiometricRevocations().catch(() => undefined);
    clearDeferredBackupFor(w.name);
    walletDefaults.set(removeWalletDefault(walletDefaults(), walletIdentity(w)));
    walletOrder.set(walletOrder().filter(id => id !== walletIdentity(w)));
    clearHomeSubModes();
    balanceSnapshot.set(null);
    historyOwner.reset();resetMarketReads();
    openOffers.set([]);
    claimableBalances.set([]);
    liquidityPools.set([]);
    reloadWalletScopedState();
    restartSameLedgerScope(before);
    void savePrefs();
    if (storagePersistent()) void refreshHorizon();
    statusBanner.set(t("wallet.statusRemovedWallet", { name: w.name }));
    logEvent("wallet", `Removed wallet ${w.name}`);
    return true;
  } catch (err) {
    if (rollbackTokens && wallets().some((x) => x.name === w.name && x.address === w.address)) {
      try { commitClearedRevocations(rollbackTokens); } catch { /* preserve durable intent if rollback fails */ }
    }
    const code = String(err);
    errorBanner.set(t(code.includes("account-delete-requires-verified-backup") ? "accounts.backup.beforeDelete"
      : code.includes("account-delete-blocked-by-pending-submission") ? "accounts.delete.pendingError"
      : code.includes("account-delete-requires-visible-account") ? "accounts.delete.visibleRequired"
      : "accounts.delete.error"));
    return false;
  }
}

/** Synchronously hydrates only the exact current scope, and only on first paint.
 * A persistent cache read never becomes a fresh network observation. */
export function hydrateCachedWalletState(net?:NetworkId,walletName?:string):boolean {
  const scope=currentLedgerScope();
  if(!scope || (net && net!==scope.network) || (walletName && walletName!==scope.wallet)) return false;
  try {
    const parsed=JSON.parse(ledgerTransport().getCachedWalletState(scope.network as NetworkId,scope.wallet)) as
      {balances?:BalanceSnapshot|null;history?:RawPage|null};
    let hit=false;
    if(parsed.balances && !balanceSnapshot()){
      balanceSnapshot.set({...parsed.balances,fromCache:true});
      for(const a of parsed.balances.assets??[]) if(a.identity && a.identity!=="XLM") requestTokenIcon(a.identity);
      hit=true;
    }
    if(parsed.history?.operations && historyTimeline().source==="empty"){historyOwner.hydrate(ledgerScopeKey(scope),parsed.history,scope.address);hit=true;}
    return hit;
  }catch{return false;}
}

/** Request payer suitability reads the exact alternate account through the
 * current network/node lease. It never selects the candidate or paints its
 * balance. The original sequential resolver rechecks before selection. */
export async function checkRequestPayer(wallet:WalletSummary,intent:ParsedSep7Uri,isCurrent:()=>boolean=()=>true):Promise<"eligible"|"ineligible"|"lookup-failed"> {
  const exact=()=>isCurrent()&&!appLocked()&&lifecycle()==="active"&&wallet.network===network()&&
    intent.kind==="pay"&&intent.network===network()&&intent.networkPassphrase===NETWORKS[network()==="mainnet"?"stellar-mainnet":"stellar-testnet"].networkPassphrase&&
    wallets().some(row=>row.network===wallet.network&&row.name===wallet.name&&row.address===wallet.address&&!row.hidden&&row.protected);
  if(!exact()||!intent.asset)return "ineligible";
  const scope=currentLedgerScope();
  if(!scope)return "lookup-failed";
  const key=ledgerScopeKey(scope),resource="request-payer:"+JSON.stringify([wallet.name,wallet.address]);
  try{
    syncLedgerSelection();
    const ticket=ledgerCoordinator.begin(resource,scope);
    try{
      const b=ledgerTransport();
      if(!b.checkRequestPayer)return "lookup-failed";
      const status=await ledgerCoordinator.load(ticket,()=>b.checkRequestPayer!(wallet.network,wallet.name,wallet.address,intent.asset!,intent.amount??""));
      if(!exact()||!isOwnedCurrent(ticket)||key!==ledgerScopeKey(currentLedgerScope()))return "lookup-failed";
      return status==="eligible"||status==="ineligible"?status:"lookup-failed";
    }finally{ledgerCoordinator.finish(ticket);}
  }catch{return "lookup-failed";}
}


export type SendAvailability=Readonly<{fallback?:string|null;maxAmount:string;canPayFee:boolean;feeStroops:number;baseReserveStroops:number;fetchedAtMs:number;network:NetworkId;source:string;asset:string}>;
/** Fresh exact payer/asset/node availability. Never advertise cached/estimated
 * fees or a balance returned after account, node or form selection changed. */
export async function fetchSendAvailability(asset:string,isCurrent:()=>boolean=()=>true):Promise<SendAvailability>{
  const requested=asset.trim();
  return scopedLedgerRead("send-availability",async scope=>{
    const b=ledgerTransport();
    if(!isCurrent()||!b.fetchSendAvailability)throw new NodeReadError("superseded");
    const raw=await b.fetchSendAvailability(scope.network as NetworkId,scope.wallet,scope.address,requested);
    const v=JSON.parse(raw) as SendAvailability;
    if(!isCurrent())throw new NodeReadError("superseded");
    if(v.network!==scope.network||v.source!==scope.address||v.asset!==requested||
       !/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(v.maxAmount)||typeof v.canPayFee!=="boolean"||
       !Number.isSafeInteger(v.feeStroops)||v.feeStroops<=0||!Number.isSafeInteger(v.baseReserveStroops)||v.baseReserveStroops<=0||
       !Number.isSafeInteger(v.fetchedAtMs)||v.fetchedAtMs<=0)throw new NodeReadError("superseded");
    return Object.freeze(v);
  });
}

export async function refreshHorizon(opts?:{force?:boolean}):Promise<void>{
  const scope=currentLedgerScope();const observation=await readHorizonSnapshot(opts);if(scope&&(opts?.force||observation))await refreshOtherLedgerModels(scope);
  // Explicit user/flow refresh can reconcile older unresolved transactions.
  // Invalidation-triggered reads use readHorizonSnapshot directly (no loop).
  void ledgerCoordinator.reconcile("manual-refresh").catch(()=>{});
}
async function readHorizonSnapshot(opts?:{force?:boolean}):Promise<LedgerObservation|undefined>{
  const scope=currentLedgerScope();
  if(!scope || appLocked() || lifecycle()!=="active") return;
  syncLedgerSelection();
  if(!ledgerCoordinator.canRead()){ledgerCoordinator.retry();return;}
  const scopeKey=ledgerScopeKey(scope);
  const now=performance.now();
  if(!opts?.force && scopeKey===lastRefreshScopeKey && now-lastRefreshAtMs<15000) return;
  lastRefreshScopeKey=scopeKey;lastRefreshAtMs=now;
  const requestSerial=++horizonRefreshSerial;
  let observedBalance:BalanceSnapshot|undefined, observedHistory:HistorySnapshot|undefined;
  if(!balanceSnapshot()) hydrateCachedWalletState();
  let balanceTicket:ReadTicket, historyTicket:ReadTicket;
  try{
    balanceTicket=ledgerCoordinator.begin("balance",scope);
    historyTicket=ledgerCoordinator.begin("history",scope);
  }catch{return;}
  balanceLoading.set(true);
  errorBanner.set(null);
  statusBanner.set(t("wallet.statusSyncing",{name:scope.wallet,net:scope.network}));
  const b=ledgerTransport();
  const settleBalance=async()=>{
    try{
      const raw=await ledgerCoordinator.load(balanceTicket,()=>b.fetchBalances(scope.network as NetworkId,scope.wallet));
      if(!isOwnedCurrent(balanceTicket)) return;
      const bal=JSON.parse(raw) as BalanceSnapshot;
      observedBalance=bal;balanceSnapshot.set(bal);
      for(const a of bal.assets??[]) if(a.identity && a.identity!=="XLM") requestTokenIcon(a.identity);
      horizonHealth.set(classifyHorizonHealth(bal,scope.endpoint));
      if(!bal.exists){
        statusBanner.set(t("wallet.statusUnfunded",{addr:shortAddress(scope.address),net:scope.network}));
      }else{
        statusBanner.set(t("wallet.statusSyncedXlm",{amount:bal.xlmBalance}));
      }
    }catch(err){
      if(!isOwnedCurrent(balanceTicket)) return;
      // An unavailable node is not evidence of account absence. Preserve old
      // data but mark it cached; typed authoritative 404 is a successful response.
      const old=balanceSnapshot();
      if(old) balanceSnapshot.set({...old,fromCache:true});
      horizonHealth.set({status:old?"cached":"offline",primaryEndpoint:scope.endpoint,servedEndpoint:null,
        failoverUsed:false,error:err instanceof NodeReadError?err.kind:null,updatedAt:old?.fetchedAtMs??0});
      statusBanner.set(null);
    }finally{
      if(ledgerCoordinator.finish(balanceTicket)) balanceLoading.set(false);
    }
  };
  const settleHistory=async()=>{
    try{
      const hist=await historyOwner.readHead(historyContext(scope,historyTicket),historyLoader(scope,historyTicket));
      if(!hist||!isOwnedCurrent(historyTicket))return;
      observedHistory=hist;
      reloadSubmissionJournal(scope.network as NetworkId);
    }catch{/* Never clear a previously observed history for a transport failure. */}
    finally{ledgerCoordinator.finish(historyTicket);}
  };
  await Promise.all([settleBalance(),settleHistory()]);
  if(requestSerial!==horizonRefreshSerial || ledgerScopeKey(currentLedgerScope())!==scopeKey)return;
  return ledgerObservation(observedBalance,observedHistory);
}

function ledgerObservation(bal?:BalanceSnapshot,hist?:HistorySnapshot):LedgerObservation|undefined {
  if(!bal||!hist||bal.fromCache||hist.fromCache)return;
  return {
    balances:{status:bal.exists?"active":"inactive",lastModifiedLedger:bal.lastModifiedLedger},
    history:{status:hist.exists===false?"inactive":"active",hashes:hist.operations.map(op=>op.txHash)},
  };
}

async function readSubmissionObservation(account:SubmissionAccount,node:NodeReadSession,current:()=>boolean):Promise<LedgerObservation|undefined> {
  if(!current() || network()!==account.networkId)return;
  const scope=currentLedgerScope();
  if(scope && scope.wallet===account.walletName && scope.address===account.address) {
    const observation=await readHorizonSnapshot({force:true});
    return current()?observation:undefined;
  }
  // Owner can reconcile/read another visible account on this same verified
  // endpoint without painting it into the selected account's UI. Native
  // per-resource lease handles retirement and disk write ordering.
  const net=account.networkId as NetworkId;
  const transport=ledgerTransport();
  try {
    const [bal,hist]=await Promise.all([
      node.run(async(signal)=>{try{
        const result=JSON.parse(await transport.fetchBalances(net,account.walletName)) as BalanceSnapshot;
        if(signal.aborted)throw new NodeReadError("superseded");return result;
      }catch(error){throw nodeReadError(error);}}),
      node.run(async(signal)=>{try{
        const result=JSON.parse(await transport.fetchHistory(net,account.walletName,20)) as HistorySnapshot;
        if(signal.aborted)throw new NodeReadError("superseded");return result;
      }catch(error){throw nodeReadError(error);}}),
    ]);
    return current()?ledgerObservation(bal,hist):undefined;
  } catch{return undefined;}
}

function historyContext(scope:LedgerScope,ticket:ReadTicket){return {key:ticket.key,address:scope.address,current:()=>isOwnedCurrent(ticket)};}
function historyEffects(scope:LedgerScope,ticket:ReadTicket){
 return async(id:string,signal?:AbortSignal):Promise<HistoryOperationEffects>=>{
   const b=ledgerTransport();if(!b.fetchHistoryOperationEffects||signal?.aborted||!isOwnedCurrent(ticket))throw new NodeReadError("superseded");
   const raw=await ledgerCoordinator.load(ticket,()=>b.fetchHistoryOperationEffects!(scope.network as NetworkId,scope.wallet,id));
   if(signal?.aborted||!isOwnedCurrent(ticket))throw new NodeReadError("superseded");
   return JSON.parse(raw) as HistoryOperationEffects;
 };
}
function historyLoader(scope:LedgerScope,ticket:ReadTicket){
 return async(cursor:string,limit:number):Promise<RawPage>=>{
   const b=ledgerTransport();
   const raw=await ledgerCoordinator.load(ticket,()=>{
     if(b.fetchHistoryPage)return b.fetchHistoryPage(scope.network as NetworkId,scope.wallet,limit,cursor);
     if(cursor)throw new NodeReadError("protocol");
     return b.fetchHistory(scope.network as NetworkId,scope.wallet,limit);
   });
   if(!isOwnedCurrent(ticket))throw new NodeReadError("superseded");
   return enrichHistorySnapshot(JSON.parse(raw) as RawPage,scope.address,scope.network,historyEffects(scope,ticket),historyOps());
 };
}
async function withHistoryTail(automatic:boolean){
 const scope=readScope(),ticket=ledgerCoordinator.begin("history-older",scope);
 try{if(automatic)await historyOwner.backfill(historyContext(scope,ticket),historyLoader(scope,ticket));else return await historyOwner.loadOlder(historyContext(scope,ticket),historyLoader(scope,ticket));}
 finally{ledgerCoordinator.finish(ticket);}
}
export async function loadOlderHistory(){return withHistoryTail(false).catch(()=>false);}
export async function backfillHistory(){return withHistoryTail(true).catch(()=>undefined);}
export async function retryHistoryHead(){return refreshHorizon({force:true});}
export async function loadHistoryOperationDetails(id:string):Promise<HistoryDetailResult>{
 const scope=readScope(),ticket=ledgerCoordinator.begin("history-detail:"+id,scope);
 try{
   const b=ledgerTransport();if(!b.fetchHistoryOperation)throw new NodeReadError("protocol");
   const raw=await ledgerCoordinator.load(ticket,()=>b.fetchHistoryOperation!(scope.network as NetworkId,scope.wallet,id));
   const result=await projectHistoryDetail(JSON.parse(raw),id,scope.address,scope.network,historyEffects(scope,ticket),historyOps());
   if(!isOwnedCurrent(ticket))throw new NodeReadError("superseded");return result;
 }finally{ledgerCoordinator.finish(ticket);}
}
async function refreshLiveLedgerModels() {
 const scope=currentLedgerScope();if(!scope)return;
 await readHorizonSnapshot({force:true});await refreshOtherLedgerModels(scope);
}
async function refreshOtherLedgerModels(scope:LedgerScope){
  if(ledgerScopeKey(currentLedgerScope())!==ledgerScopeKey(scope) || !ledgerCoordinator.canRead()) return;
  const loaders:Promise<unknown>[]=[fetchClaimableBalances(),fetchOpenOffers()];
  if(requestedResources.has("pools")) loaders.push(fetchLiquidityPools());
  if(requestedResources.has("catalog") && (addAssetSheetOpen() || homeStack.routes().at(-1)==="swap")) loaders.push(fetchAssetCatalog(false));
  for(const id of new Set([...contractTokens().map(token=>token.contractId),...[...requestedResources].filter(cid=>cid.startsWith("contract:")).map(cid=>cid.slice(9))]))loaders.push(refreshContractToken(id));
  await Promise.allSettled(loaders);
}

export async function invalidateLedgerAfterSubmit(scope:ActivityScope|null,hash?:string):Promise<void>{
  const current=currentLedgerScope();
  if(!scope)return;
  if(network()===scope.network)reloadSubmissionJournal(scope.network as NetworkId);
  const announced=!!hash&&ledgerCoordinator.announceSubmission(scope.network,scope.account,hash);
  if(!current || current.network!==scope.network || current.address!==scope.account){
    // A result belongs to the submitting signer, not whichever screen is now
    // visible. Preserve its scoped revision for future reads without touching
    // the new account's balance/history/loading state.
    if(!announced)for(const w of wallets().filter(w=>w.address===scope.account))
      ledgerCoordinator.invalidation.refresh({networkId:scope.network,accountId:ledgerAccountId({network:scope.network,
        address:w.address,wallet:w.name,endpoint:""}),reason:"post-submit"});
    return;
  }
  if(!ledgerPersistent()){await readHorizonSnapshot({force:true});return;}
  if(!announced)ledgerCoordinator.refresh("post-submit");
  await lastInvalidationTask;
}

async function readMarketList<T>(kind:"offers"|"claimable",state:typeof openOffersReadState,rows:{set:(value:T[])=>void}):Promise<T[]>{
 requestedResources.add(kind);const scope=readScope(),ticket=ledgerCoordinator.begin(kind,scope),b=ledgerTransport();
 const net=scope.network as NetworkId, field=kind==="offers"?"offers":"balances";
 const parse=(raw:string)=>JSON.parse(raw) as {offers?:T[];balances?:T[];fromCache:boolean;fetchedAtMs:number;everSeen?:boolean}|null;
 const valid=(value:ReturnType<typeof parse>)=>value&&Array.isArray(value[field])&&Number.isSafeInteger(value.fetchedAtMs)&&value.fetchedAtMs>=0&&value.fetchedAtMs<=Date.now();
 try{
   if(kind==="claimable")try{if(b.getClaimableEverSeen?.(net,scope.wallet)&&isOwnedCurrent(ticket))state.set({...state(),everSeen:true});}catch{}
   if(state().fetchedAtMs===undefined)try{
     const cache=kind==="offers"?b.getCachedOpenOffers?.(net,scope.wallet):b.getCachedClaimableBalances?.(net,scope.wallet);
     const parsed=cache?parse(cache):null;
     if(valid(parsed)&&parsed!.fromCache===true&&isOwnedCurrent(ticket)){rows.set(parsed![field]!);state.set({status:"cached",fetchedAtMs:parsed!.fetchedAtMs,everSeen:state().everSeen||parsed!.everSeen});}
   }catch{/* Cache corruption cannot block authoritative live read. */}
   state.set({...state(),status:"loading"});
   const readSnapshot=kind==="offers"?b.fetchOpenOffersSnapshot:b.fetchClaimableBalancesSnapshot;
   const raw=await ledgerCoordinator.load(ticket,()=>readSnapshot?readSnapshot.call(b,net,scope.wallet,20):kind==="offers"?b.fetchOpenOffers(net,scope.wallet,20):b.fetchClaimableBalances(net,scope.wallet,20));
   if(!isOwnedCurrent(ticket))throw new NodeReadError("superseded");
   const parsed=readSnapshot?parse(raw):{[field]:JSON.parse(raw),fromCache:false,fetchedAtMs:Date.now()};
   if(!valid(parsed)||parsed!.fromCache!==false)throw new NodeReadError("protocol");
   const value=parsed![field]!;rows.set(value);state.set({status:"fresh",fetchedAtMs:parsed!.fetchedAtMs,everSeen:state().everSeen||parsed!.everSeen||value.length>0});return value;
 }catch(error){if(isOwnedCurrent(ticket))state.set({...state(),status:state().fetchedAtMs!==undefined?"cached":"failed"});throw error;}
 finally{ledgerCoordinator.finish(ticket);}
}
export async function fetchOpenOffers(){return readMarketList<OpenOfferRecord>("offers",openOffersReadState,openOffers);}
export async function fetchClaimableBalances(){return readMarketList<ClaimableBalanceRecord>("claimable",claimableReadState,claimableBalances);}
export async function fetchClaimableBalanceById(id:string):Promise<ClaimableBalanceRecord|null>{
 return scopedLedgerRead("claimable:"+id,async scope=>{const b=ledgerTransport();if(!b.fetchClaimableBalanceById)throw new NodeReadError("protocol");return JSON.parse(await b.fetchClaimableBalanceById(scope.network as NetworkId,scope.wallet,id));});
}

export async function trackContractToken(contractId: string): Promise<ContractTokenRecord> {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const cid = contractId.trim().toUpperCase();
  if (!/^C[A-Z2-7]{55}$/.test(cid)) {
    throw new Error(t("wallet.errInvalidContractId"));
  }
  const scope = readScope();
  const ticket = ledgerCoordinator.begin("contract:"+cid,scope);
  const reqNet = network();
  const reqName = w.name;
  try {
  const raw = await ledgerCoordinator.load(ticket,()=>getBridge().trackContractToken(reqNet, reqName, cid));
  const rec = JSON.parse(raw) as ContractTokenRecord;
  if (!isOwnedCurrent(ticket)) throw new NodeReadError("superseded");
  {
    contractTokens.set(JSON.parse(getBridge().listContractTokens(reqNet, reqName)) as ContractTokenRecord[]);
  }
  statusBanner.set(t("wallet.statusTrackedToken", { symbol: rec.metadata.symbol }));
  logEvent("assets", `Tracked Soroban token ${rec.metadata.symbol} (${cid.slice(0, 6)}…)`);
  return rec;
  }finally{ledgerCoordinator.finish(ticket);}
}

export async function refreshContractToken(contractId:string):Promise<ContractTokenRecord>{
  const cid=contractId.trim();
  requestedResources.add("contract:"+cid);
  return scopedLedgerRead("contract:"+cid,async scope=>JSON.parse(await ledgerTransport().refreshContractToken(scope.network as NetworkId,scope.wallet,cid)) as ContractTokenRecord,
    ()=>{const scope=currentLedgerScope();if(scope) contractTokens.set(JSON.parse(getBridge().listContractTokens(scope.network as NetworkId,scope.wallet)) as ContractTokenRecord[]);});
}

export function removeContractToken(contractId: string): void {
  const w = selectedWallet();
  if (!w) return;
  const reqNet = network();
  retireLedgerReads();
  requestedResources.delete("contract:"+contractId.trim());
  getBridge().removeContractToken(reqNet, w.name, contractId.trim());
  ledgerCoordinator.restartCurrent();
  contractTokens.set(JSON.parse(getBridge().listContractTokens(reqNet, w.name)) as ContractTokenRecord[]);
  statusBanner.set(t("wallet.statusRemovedToken"));
}

export async function fetchLiquidityPools():Promise<LiquidityPoolRecord[]>{
  requestedResources.add("pools");
  return scopedLedgerRead("pools",async scope=>JSON.parse(await ledgerTransport().fetchLiquidityPools(scope.network as NetworkId,scope.wallet)) as LiquidityPoolRecord[],
    rows=>liquidityPools.set(rows));
}

export async function fundSelectedTestnetAccount(): Promise<void> {
  const w = selectedWallet();
  if (!w) return;
  if (network() !== "testnet") {
    errorBanner.set(t("wallet.errFriendbotTestnet"));
    return;
  }
  errorBanner.set(null);
  statusBanner.set(t("wallet.statusFunding", { addr: shortAddress(w.address) }));
  try {
    await getBridge().fundTestnetFriendbot(w.address);
    await refreshHorizon();
    statusBanner.set(t("wallet.statusFunded", { name: w.name }));
    logEvent("horizon", `Friendbot funded ${w.name}`);
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
  }
}

// Product-owned binding for every prepared native ID, including older simple
// Claimable/Trustline/LP screens. Native binds its own exact envelope and
// source; the UI must not accidentally authorize an old account's ID.
type PreparationOwner=Readonly<{scope:LedgerScope;key:string;epoch:number}>;
const preparationOwners=new Map<string,PreparationOwner>();
/** A real background/lock/scope/protection transition is distinct from
 * an inactive OS authentication window. Retire both UI and native authority. */
function retirePreparedAuthority(){
  preparationOwners.clear();
  try{_bridge?.retirePreparedAuthority();}catch{/* no bridge in pre-bootstrap/headless */}
}
function capturePreparationOwner():PreparationOwner {
  const scope=currentLedgerScope();
  if(!scope||appLocked()||lifecycle()==="background")throw new Error(t("passphrase.review.expired"));
  return {scope,key:ledgerScopeKey(scope),epoch:scopeEpoch};
}
function ownsPreparation(owner:PreparationOwner) {
  return !appLocked()&&lifecycle()!=="background"&&owner.epoch===scopeEpoch&&owner.key===ledgerScopeKey(currentLedgerScope());
}
function registerPreparation<T extends {prepId:string;review:{network:string;source?:string;walletName?:string}}>(owner:PreparationOwner,value:T):T {
  if(!ownsPreparation(owner)||value.review.network!==owner.scope.network||
    value.review.source!==undefined&&value.review.source!==owner.scope.address||
    value.review.walletName!==undefined&&value.review.walletName!==owner.scope.wallet)
    throw new Error(t("passphrase.review.expired"));
  if(preparationOwners.size>=32)preparationOwners.delete(preparationOwners.keys().next().value!);
  preparationOwners.set(value.prepId,owner);
  return value;
}
function assertPreparedOwner(prepId:string) {
  const owner=preparationOwners.get(prepId);
  if(!owner||!ownsPreparation(owner)){
    preparationOwners.delete(prepId);throw new Error(t("passphrase.review.expired"));
  }
}
async function journaledSubmit(scope:ActivityScope|null,invoke:()=>Promise<string>,prepId?:string):Promise<SubmitResult> {
  if(prepId)assertPreparedOwner(prepId);
  const current=currentActivityScope();
  if(!scope||!current||scope.network!==current.network||scope.account!==current.account||appLocked())
    throw new Error(t("passphrase.review.expired"));
  try {
    const result=JSON.parse(await invoke()) as SubmitResult;
    if(prepId)preparationOwners.delete(prepId);
    void invalidateLedgerAfterSubmit(scope,result.hash).catch(()=>{});
    return {...result,account:scope.account,network:scope.network as NetworkId};
  }catch(error){
    // A thrown native submission may have reached Horizon. Its durable record
    // is the only authority; check original hashes, never infer rejection.
    const message=String(error);
    const hash=/(?:Transaction submission status is uncertain for |fee-bump-status-unknown )([a-f0-9]{64})(?![a-f0-9])/u.exec(message)?.[1];
    if(network()===scope.network)reloadSubmissionJournal(scope.network as NetworkId);
    ledgerCoordinator.announceSubmission(scope.network,scope.account,hash);
    if(hash) {
      if(prepId)preparationOwners.delete(prepId);
      // The native submission path emits this hash only after durable claim.
      // A failed follow-up journal read is still uncertain, never permission
      // to send again. A concurrently finalized durable result wins.
      let stored:SubmissionJournalRow|undefined;
      try{stored=journalRow(decodeJournal(ledgerTransport().listSubmissionJournal(scope.network),scope.network),scope.network,scope.account,hash);}
      catch{/* preserve uncertainty */}
      if(stored?.state==="confirmed")return {hash,ledger:stored.ledger??undefined,account:scope.account,network:scope.network as NetworkId};
      if(stored?.state==="rejected")throw new Error(t("activity.detail.status.rejected")+": "+hash);
      return {hash,status:"uncertain",account:scope.account,network:scope.network as NetworkId};
    }
    throw error;
  }
}

function pushSessionSubmission(scope: ActivityScope | null, entry: SessionSubmission): void {
  submissionRows.set(recordScopedSubmission(submissionRows(), scope, entry));
}

export async function preparePaymentOp(
  destination: string,
  amount: string,
  asset: string,
  memoTypeOrValue: PaymentMemoType | string,
  memoValue?: string,
): Promise<{ prepId: string; review: PaymentReview }> {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const owner=capturePreparationOwner();
  let mType: string;
  let mVal: string;
  if (memoValue === undefined) {
    mType = memoTypeOrValue.trim() ? "text" : "none";
    mVal = memoTypeOrValue.trim();
  } else {
    mType = memoTypeOrValue.trim() || "none";
    mVal = mType === "text" ? memoValue : memoValue.trim();
  }
  const args=[
    owner.scope.network as NetworkId,
    w.name,
    destination.trim(),
    amount.trim(),
    asset.trim() || "XLM",
    mType,
    mVal,
  ] as const;
  const raw=await (headlessLedgerTransport?.preparePayment?.(...args)??getBridge().preparePayment(...args));
  return registerPreparation(owner,JSON.parse(raw) as {prepId:string;review:PaymentReview});
}

export async function submitPaymentOp(
  prepId: string,
  passcode: string,
  summary: string,
): Promise<SubmitResult> {
  assertPreparedOwner(prepId);
  const activityScope = currentActivityScope();
  const res = await journaledSubmit(activityScope,()=>
    headlessLedgerTransport?.submitPreparedPayment?.(network(),prepId,passcode)
      ?? getBridge().submitPreparedPayment(network(), prepId, passcode),prepId);
  pushSessionSubmission(activityScope, {
    id: `pay-${Date.now()}`,
    kind: "payment",
    status: res.status??"submitted",
    summary,
    hash: res.hash,
    ledger: res.ledger,
  });
  logEvent("tx", `Payment ${res.status??"submitted"}: ${res.hash.slice(0, 12)}`);
  reloadWalletScopedState();
  return res;
}

function quoteAsset(identity: string): StellarPaymentAsset {
  if (identity === "XLM") return { kind: "native" };
  const [code, issuer] = identity.split(":");
  if (!code || !issuer || !/^[A-Za-z0-9]{1,12}$/.test(code)) throw new Error(t("swap.error.session"));
  return { kind: "credit", code, issuer };
}

export async function quoteSwapOp(
  sourceAsset: string,
  sourceAmount: string,
  destAsset: string,
  slippageBps: number,
): Promise<SwapQuoteResult> {
  const w = selectedWallet();
  const net = network();
  const endpoint = networkConfig()?.horizonUrl;
  const epoch = scopeEpoch;
  if (!w?.protected || appLocked()) throw new Error(t("wallet.errNoWallet"));
  const b=ledgerTransport();if(!b.quoteSwap)throw new Error(t("swap.error.general"));
  const raw = await b.quoteSwap(
    net,
    w.name,
    sourceAsset.trim(),
    sourceAmount.trim(),
    destAsset.trim(),
    slippageBps,
  );
  const res = { ...JSON.parse(raw), quotedAtMonotonicMs: performance.now() } as SwapQuoteResult;
  if (scopeEpoch !== epoch || selectedWallet()?.address !== w.address || selectedWallet()?.name !== w.name ||
      network() !== net || lifecycle() !== "active" || appLocked() || networkConfig()?.horizonUrl !== endpoint ||
      res.network !== net || res.sourceAddress !== w.address || res.walletName !== w.name ||
      res.sourceAsset !== sourceAsset.trim() || res.sourceAmount !== sourceAmount.trim() ||
      res.destAsset !== destAsset.trim() || res.slippageBps !== slippageBps) throw new Error(t("swap.error.session"));
  if (!res.quotes.length) return res;
  const request: PathPaymentQuoteRequest = {
    network: {networkId: net === "mainnet" ? "stellar-mainnet" : "stellar-testnet",
      networkPassphrase: net === "mainnet" ? "Public Global Stellar Network ; September 2015" : "Test SDF Network ; September 2015",
      horizonUrl: res.horizonUrl},
    source: w.address, destination: w.address, sourceAsset: quoteAsset(res.sourceAsset),
    destinationAsset: quoteAsset(res.destAsset), mode: "strict_send", fixedAmount: res.sourceAmount,
  };
  const quotes: PathPaymentQuote[] = res.quotes.map((q) => ({ request,
    sourceAmount: res.sourceAmount, destinationAmount: q.destinationAmount, path: q.path.map(quoteAsset),
    quotedAtUnixMs: res.quotedAtUnixMs, expiresAtUnixMs: res.expiresAtUnixMs,
    quotedAtMonotonicMs: res.quotedAtMonotonicMs,
  }));
  const best = selectBestPathPaymentQuote(quotes);
  const protection = derivePathPaymentProtection(best, slippageBps, { nowUnixMs: Date.now, nowMonotonicMs: () => performance.now() });
  if (protection.mode !== "strict_send") throw new Error(t("swap.error.session"));
  const index = quotes.indexOf(best);
  const chosen = res.quotes[index]!;
  // The native lease independently ranks routes. The reviewed amount comes
  // from the original TS policy, not a trusted provider's supplied limit.
  return { ...res, quotes: [{ ...chosen, destMin: protection.destinationMinimum },
    ...res.quotes.filter((_, i) => i !== index)] };
}

export async function prepareSwapOp(
  sendAsset: string,
  sendAmount: string,
  destAsset: string,
  destMin: string,
  path: string[],
  quoteId: string,
): Promise<{ prepId: string; review: CustomTxReview }> {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const owner=capturePreparationOwner();
  const b=ledgerTransport();if(!b.prepareSwap)throw new Error(t("swap.error.general"));
  const raw = await b.prepareSwap(
    owner.scope.network as NetworkId,
    w.name,
    sendAsset.trim(),
    sendAmount.trim(),
    destAsset.trim(),
    destMin.trim(),
    JSON.stringify(path),
    quoteId,
  );
  return registerPreparation(owner,JSON.parse(raw) as {prepId:string;review:CustomTxReview});
}

export async function prepareClaimBalanceOp(
  balanceId: string,
): Promise<{ prepId: string; review: CustomTxReview }> {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const owner=capturePreparationOwner();
  const raw = await getBridge().prepareClaimBalance(owner.scope.network as NetworkId, w.name, balanceId.trim());
  return registerPreparation(owner,JSON.parse(raw) as {prepId:string;review:CustomTxReview});
}

export async function prepareLpWithdrawOp(
  poolId: string,
  amount: string,
  minA: string,
  minB: string,
): Promise<{ prepId: string; review: CustomTxReview }> {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const owner=capturePreparationOwner();
  const raw = await getBridge().prepareLpWithdraw(
    owner.scope.network as NetworkId,
    w.name,
    poolId.trim(),
    amount.trim(),
    minA.trim(),
    minB.trim(),
  );
  return registerPreparation(owner,JSON.parse(raw) as {prepId:string;review:CustomTxReview});
}

export async function submitCustomTxOp(
  prepId: string,
  passcode: string,
  kind: string,
  summary: string,
): Promise<SubmitResult> {
  assertPreparedOwner(prepId);
  const activityScope = currentActivityScope();
  const res = await journaledSubmit(activityScope,()=>getBridge().submitPreparedCustomTx(network(), prepId, passcode),prepId);
  pushSessionSubmission(activityScope, {
    id: `${kind}-${Date.now()}`,
    kind,
    status: res.status??"submitted",
    summary,
    hash: res.hash,
    ledger: res.ledger,
  });
  logEvent("tx", `${kind} ${res.status??"submitted"}: ${res.hash.slice(0, 12)}`);
  reloadWalletScopedState();
  return res;
}

export async function prepareTrustlineOp(
  asset: string,
  actionKind: "add" | "limit" | "remove",
  limit: string,
): Promise<{ prepId: string; review: TrustlineReview }> {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const owner=capturePreparationOwner();
  const raw = await getBridge().prepareTrustline(
    owner.scope.network as NetworkId,
    w.name,
    asset.trim(),
    actionKind,
    limit.trim(),
  );
  return registerPreparation(owner,JSON.parse(raw) as {prepId:string;review:TrustlineReview});
}

export async function submitTrustlineOp(
  prepId: string,
  passcode: string,
  summary: string,
): Promise<SubmitResult> {
  assertPreparedOwner(prepId);
  const activityScope = currentActivityScope();
  const res = await journaledSubmit(activityScope,()=>getBridge().submitPreparedTrustline(network(), prepId, passcode),prepId);
  pushSessionSubmission(activityScope, {
    id: `trust-${Date.now()}`,
    kind: "change_trust",
    status: res.status??"submitted",
    summary,
    hash: res.hash,
    ledger: res.ledger,
  });
  reloadWalletScopedState();
  return res;
}

export async function prepareOfferOp(
  side: "buy" | "sell",
  base: string,
  counter: string,
  amount: string,
  price: string,
): Promise<{ prepId: string; review: OfferReview }> {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const owner=capturePreparationOwner();
  const raw = await getBridge().prepareOffer(
    owner.scope.network as NetworkId,
    w.name,
    side,
    base.trim(),
    counter.trim(),
    amount.trim(),
    price.trim(),
  );
  return registerPreparation(owner,JSON.parse(raw) as {prepId:string;review:OfferReview});
}

export async function prepareCancelOfferOp(
  offerId: string,
): Promise<{ prepId: string; review: OfferReview }> {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const owner=capturePreparationOwner();
  const raw = await getBridge().prepareCancelOffer(owner.scope.network as NetworkId, w.name, offerId);
  return registerPreparation(owner,JSON.parse(raw) as {prepId:string;review:OfferReview});
}

export async function submitOfferOp(
  prepId: string,
  passcode: string,
  summary: string,
): Promise<SubmitResult> {
  assertPreparedOwner(prepId);
  const activityScope = currentActivityScope();
  const res = await journaledSubmit(activityScope,()=>getBridge().submitPreparedOffer(network(), prepId, passcode),prepId);
  pushSessionSubmission(activityScope, {
    id: `offer-${Date.now()}`,
    kind: "offer",
    status: res.status??"submitted",
    summary,
    hash: res.hash,
    ledger: res.ledger,
  });
  reloadWalletScopedState();
  return res;
}

export async function loadOrderBook(base:string,counter:string):Promise<OrderBookSnapshot>{
  return scopedLedgerRead("orderbook",async scope=>JSON.parse(await ledgerTransport().fetchOrderBook(scope.network as NetworkId,base.trim(),counter.trim())) as OrderBookSnapshot);
}
export async function fetchPairTrades(base:string,counter:string):Promise<PairTradesSnapshot>{
  return scopedLedgerRead("trades",async scope=>JSON.parse(await ledgerTransport().fetchPairTrades(scope.network as NetworkId,base.trim(),counter.trim(),12)) as PairTradesSnapshot);
}
export async function fetchAssetCatalog(refresh:boolean):Promise<AssetCatalogEntry[]>{
  requestedResources.add("catalog");
  return scopedLedgerRead("catalog",async scope=>(JSON.parse(await ledgerTransport().fetchAssetCatalog(scope.network as NetworkId,20,refresh)) as {entries:AssetCatalogEntry[]}).entries,
    rows=>assetCatalog.set(rows));
}

// Directory responses are network/account/node-generation scoped. Old
// asynchronous results cannot populate the directory after A→B→A.
function dappDisplayScope(){return JSON.stringify([network(),selectedWallet()?.name,selectedWallet()?.address,activeHorizonUrl(),scopeEpoch,lifecycle(),appLocked(),systemNetwork().online,systemNetwork().kind]);}
const dappDirectoryOwner=createScopedCatalogOwner({
  scope:dappDisplayScope,network,now:Date.now,
  readCached:net=>JSON.parse(getBridge().getCachedDappCatalog(net)),
  load:async net=>JSON.parse(await getBridge().fetchDappCatalogSnapshot(net)),
  publish:view=>dappCatalogState.set(view),
});
export function hydrateDappCatalog(){dappDirectoryOwner.sync();syncDappIconScope();}
export async function fetchDappCatalog(force=false):Promise<readonly DappCatalogItem[]>{
  hydrateDappCatalog();
  const connection=systemNetwork();
  if(appLocked()||lifecycle()!=="active"||(!connection.online&&connection.kind!=="unknown"))return dappCatalog();
  return dappDirectoryOwner.load(force);
}
// Native validates public media before returning a URI; JS additionally
// enforces consent, exact scope ownership, bounded memory and retry timing.
let iconEpoch=0;
const dappIconInFlight=new Map<string,Promise<string|undefined>>();
const dappIconFailures=new Map<string,number>();
const dappIconTimes=new Map<string,number>();
function resetDappIconDisplay(){
  iconEpoch++;dappIconInFlight.clear();dappIconFailures.clear();dappIconTimes.clear();dappIconCache.set({});
}
let iconScope="";
function syncDappIconScope(){
  const scope=dappDisplayScope();
  if(scope!==iconScope){iconScope=scope;resetDappIconDisplay();}
  return scope;
}
function rememberDappIcon(url:string,uri:string){
  const next={...dappIconCache()};delete next[url];dappIconTimes.delete(url);
  next[url]=uri;dappIconTimes.set(url,Date.now());
  while(dappIconTimes.size>24){const oldest=dappIconTimes.keys().next().value!;dappIconTimes.delete(oldest);delete next[oldest];}
  dappIconCache.set(next);
}
/** Legacy batch entry is display-only; no network prefetch. */
export function hydrateCachedDappIcons(urls:string[]):void {
  syncDappIconScope();
  if(!remoteDappIconsEnabled()||appLocked())return;
  const requested=[...new Set(urls.map(validDisplayIconUrl).filter((v):v is string=>!!v))].slice(0,24);
  if(!requested.length)return;
  try{const hits=JSON.parse(getBridge().getCachedDappIcons(JSON.stringify(requested))) as Record<string,unknown>;
    for(const url of requested){const uri=validatedDappDataUri(hits[url]);if(uri)rememberDappIcon(url,uri);}
  }catch{}
}
export async function ensureDappIcon(candidate:string):Promise<string|undefined>{
  const url=validDisplayIconUrl(candidate),scope=syncDappIconScope();
  if(!url||!remoteDappIconsEnabled()||appLocked())return;
  const memory=dappIconCache()[url],timestamp=dappIconTimes.get(url);
  if(memory&&timestamp!==undefined&&Date.now()>=timestamp&&Date.now()-timestamp<DAPP_ICON_WINNER_TTL_MS)return memory;
  const pending=dappIconInFlight.get(url);
  if(pending)return pending;
  if((dappIconFailures.get(url)??0)>Date.now())return memory;
  const epoch=iconEpoch;
  const current=()=>epoch===iconEpoch&&scope===dappDisplayScope()&&remoteDappIconsEnabled()&&!appLocked();
  const request=(async()=>{
    try{
      const local=validatedDappDataUri(getBridge().getCachedDappIcon(url));
      if(local&&current()){rememberDappIcon(url,local);return local;}
    }catch{}
    const connection=systemNetwork();
    if(!current()||lifecycle()!=="active"||(!connection.online&&connection.kind!=="unknown"))return memory;
    try{
      const uri=validatedDappDataUri(await getBridge().fetchDappIcon(url));
      if(!current())return;
      if(!uri){dappIconFailures.set(url,Date.now()+DAPP_ICON_FAILURE_TTL_MS);return memory;}
      rememberDappIcon(url,uri);dappIconFailures.delete(url);return uri;
    }catch{if(current())dappIconFailures.set(url,Date.now()+DAPP_DETAIL_RETRY_MS);return memory;}
  })();
  dappIconInFlight.set(url,request);
  try{return await request;}finally{if(dappIconInFlight.get(url)===request)dappIconInFlight.delete(url);}
}

export async function discoverAnchor(assetText: string): Promise<AnchorDiscoveryInfo> {
  const raw = await getBridge().discoverAnchor(network(), assetText.trim());
  return JSON.parse(raw) as AnchorDiscoveryInfo;
}

export async function inspectContractAbi(contractId: string): Promise<ContractInterfaceInfo> {
  const raw = await getBridge().inspectContract(network(), contractId.trim());
  return JSON.parse(raw) as ContractInterfaceInfo;
}

export function signSep53Message(message: string, passcode: string): Sep53SignatureResult {
  const activityScope = currentActivityScope();
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const raw = getBridge().signSep53Message(network(), w.name, passcode, message);
  const res = JSON.parse(raw) as Sep53SignatureResult;
  pushSessionSubmission(activityScope, {
    id: `sep53-${Date.now()}`,
    kind: "sep53-message",
    status: "signed-local",
    summary: "SEP-53 signed",
    hash: res.signature.slice(0, 20),
  });
  logEvent("tx", `Signed SEP-53 message for ${w.name}`);
  return res;
}

export function inspectExternalXdr(txXdrB64: string): InspectedExternalXdr {
  return JSON.parse(getBridge().inspectExternalXdr(txXdrB64, network())) as InspectedExternalXdr;
}

export function inspectAuthEntryXdr(entryXdrB64: string): InspectedAuthEntry {
  return JSON.parse(getBridge().inspectAuthEntryXdr(entryXdrB64, network())) as InspectedAuthEntry;
}

export function signAuthEntry(
  entryXdrB64: string,
  passcode: string,
  summary: string,
): AuthEntrySignatureResult {
  const activityScope = currentActivityScope();
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const res = JSON.parse(
    getBridge().signAuthEntry(network(), w.name, passcode, entryXdrB64),
  ) as AuthEntrySignatureResult;
  pushSessionSubmission(activityScope, {
    id: `dapp-auth-${Date.now()}`,
    kind: "dapp-auth",
    status: "signed-local",
    summary,
    hash: res.signature.slice(0, 20),
  });
  logEvent("dapp", `Signed Soroban auth entry for ${w.name}`);
  return res;
}

export async function signAuthEntryWithBiometrics(
  entryXdrB64: string,
  summary: string,
): Promise<AuthEntrySignatureResult> {
  const activityScope = currentActivityScope();
  return withBiometricUnlockKey(t("wallet.bioAuthSummary", { summary }), ({ walletName, unlockKeyB64 }) => {
    const res = JSON.parse(
      getBridge().signAuthEntryWithSystemAuthKey(network(), walletName, unlockKeyB64, entryXdrB64),
    ) as AuthEntrySignatureResult;
    pushSessionSubmission(activityScope, {
      id: `dapp-auth-${Date.now()}`,
      kind: "dapp-auth",
      status: "signed-local",
      summary,
      hash: res.signature.slice(0, 20),
    });
    logEvent("dapp", `Biometrically signed Soroban auth entry for ${walletName}`);
    return res;
  });
}

export function signExternalXdr(
  txXdrB64: string,
  passcode: string,
  summary: string,
): string {
  const activityScope = currentActivityScope();
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  const res = JSON.parse(
    getBridge().signExternalXdr(network(), w.name, passcode, txXdrB64),
  ) as { signedXdr: string };
  pushSessionSubmission(activityScope, {
    id: `dapp-tx-${Date.now()}`,
    kind: "dapp-xdr",
    status: "signed-local",
    summary,
    hash: res.signedXdr.slice(0, 20),
  });
  logEvent("dapp", `Signed external XDR for ${w.name}`);
  return res.signedXdr;
}

export function parseSep7Uri(raw: string): ParsedSep7Uri {
  let parsed: ParsedSep7Uri;
  try {
    parsed = JSON.parse(getBridge().parseSep7Uri(raw)) as ParsedSep7Uri;
  } catch (err) {
    const message = String(err);
    throw new Error(t(message.includes("request-network-mismatch") ? "request.ingress.rejected.network"
      : message.includes("request-sensitive-input") ? "request.ingress.rejected.sensitive"
      : message.includes("request-unsupported") ? "request.ingress.unsupported.body"
      : "request.ingress.rejected.invalid"));
  }
  if (parsed.kind === "pay" && parsed.network !== network()) throw new Error(t("request.ingress.rejected.network"));
  return parsed;
}

export function buildSep7PayUri(params: {
  destination: string;
  amount?: string;
  memo?: string;
  network?: NetworkId;
}): string {
  return getBridge().buildSep7PayUri(JSON.stringify(params));
}

export async function decodeQrFromPickedFile(
  file: File,
): Promise<{ raw: string; parsed?: ParsedSep7Uri | null }> {
  const buf = await file.arrayBuffer();
  const b64 = Buffer.from(new Uint8Array(buf)).toString("base64");
  return JSON.parse(FresnicaQr.decodeImageBase64(b64)) as {
    raw: string;
    parsed?: ParsedSep7Uri | null;
  };
}

export function grantDapp(originInput: string): boolean {
  const w = selectedWallet();
  if (!w) {
    errorBanner.set(t("wallet.errGrantNoWallet"));
    return false;
  }
  errorBanner.set(null);
  try {
    getBridge().grantDappOrigin(
      network(),
      w.name,
      originInput,
      JSON.stringify(["getPublicKey", "signMessage", "signTransaction"]),
    );
    reloadWalletScopedState();
    statusBanner.set(t("wallet.statusGranted", { origin: originInput, name: w.name }));
    logEvent("dapp", `Granted ${originInput} to ${w.name}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function revokeDapp(origin: string): void {
  const w = selectedWallet();
  if (!w) return;
  getBridge().revokeDappOrigin(network(), w.name, origin);
  reloadWalletScopedState();
  statusBanner.set(t("wallet.statusRevoked", { origin }));
  logEvent("dapp", `Revoked ${origin} from ${w.name}`);
}

export function addContact(name:string,addressInput:string,memoValue:string,memoType:PaymentMemoType=memoValue?"text":"none"):boolean {
  errorBanner.set(null);
  try {
    const saved = JSON.parse(
      getBridge().addContactTyped(name.trim(),addressInput.trim(),memoType,memoValue),
    ) as ContactRecord;
    contacts.set(JSON.parse(getBridge().listContacts()) as ContactRecord[]);
    statusBanner.set(t("wallet.statusSavedContact", { name: saved.name }));
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function updateContact(
  oldName: string,
  newName: string,
  addressInput: string,
  memoValue:string,
  memoType:PaymentMemoType=memoValue?"text":"none",
):boolean {
  errorBanner.set(null);
  try {
    const saved = JSON.parse(
      getBridge().updateContactTyped(
        oldName.trim(),
        newName.trim(),
        addressInput.trim(),
        memoType,memoValue,
      ),
    ) as ContactRecord;
    contacts.set(JSON.parse(getBridge().listContacts()) as ContactRecord[]);
    statusBanner.set(t("wallet.statusUpdatedContact", { name: saved.name }));
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function removeContact(name: string): void {
  getBridge().removeContact(name);
  contacts.set(JSON.parse(getBridge().listContacts()) as ContactRecord[]);
  statusBanner.set(t("wallet.statusRemovedContact", { name }));
}

const inFlightTokenIcons = new Set<string>();

/** Automatically resolves a token icon via explicit URL, redb cache, curated catalog, or issuer stellar.toml. */
export function requestTokenIcon(identity: string, explicitImageUrl?: string | null): void {
  if (!identity || identity === "XLM" || identity === "native:XLM") return;
  if (!externalTokenImagesEnabled()) return;
  if (tokenIconCache()[identity]) return;
  if (explicitImageUrl && explicitImageUrl.startsWith("https://")) {
    void ensureTokenIcon(identity, explicitImageUrl);
    return;
  }
  const colonIdx = identity.indexOf(":");
  if (colonIdx <= 0) return;
  const code = identity.slice(0, colonIdx).trim();
  const issuer = identity.slice(colonIdx + 1).trim();
  if (!code || !issuer.startsWith("G") || issuer.length !== 56) return;
  if (inFlightTokenIcons.has(identity)) return;
  try {
    const cached = getBridge().getCachedResolvedTokenIcon(network(), code, issuer);
    if (cached && cached.startsWith("data:image/")) {
      tokenIconCache.set({ ...tokenIconCache(), [identity]: cached });
      return;
    }
  } catch {
    // Ignore cache read miss
  }
  inFlightTokenIcons.add(identity);
  const net = network();
  void getBridge()
    .resolveTokenIcon(net, code, issuer)
    .then((uri) => {
      if (uri && uri.startsWith("data:image/")) {
        tokenIconCache.set({ ...tokenIconCache(), [identity]: uri });
      }
    })
    .catch(() => {})
    .finally(() => {
      inFlightTokenIcons.delete(identity);
    });
}

/** Fetches, sanitizes, and caches a remote token icon in redb (R5). */
export async function ensureTokenIcon(identity: string, imageUrl?: string | null): Promise<string | null> {
  if (!identity || identity === "XLM" || !imageUrl || !imageUrl.startsWith("https://")) return null;
  if (!externalTokenImagesEnabled()) return null;
  const existing = tokenIconCache()[identity];
  if (existing) return existing;
  if (inFlightTokenIcons.has(identity)) return null;
  try {
    const cached = getBridge().getCachedTokenIcon(imageUrl);
    if (cached && cached.startsWith("data:image/")) {
      tokenIconCache.set({ ...tokenIconCache(), [identity]: cached });
      return cached;
    }
  } catch {
    // Ignore cache read miss
  }
  inFlightTokenIcons.add(identity);
  try {
    const uri = await getBridge().fetchTokenIcon(imageUrl);
    if (uri && uri.startsWith("data:image/")) {
      tokenIconCache.set({ ...tokenIconCache(), [identity]: uri });
      return uri;
    }
    return null;
  } catch {
    return null;
  } finally {
    inFlightTokenIcons.delete(identity);
  }
}

/** Preflights an external dApp transaction for SEP-0029 memo rules and Classic offer cancellations (R6). */
export async function preflightDappTx(xdrBase64: string): Promise<DappTxPreflightResult | null> {
  const w = selectedWallet();
  if (!w) return null;
  try {
    const raw = await getBridge().preflightDappTx(network(), w.name, xdrBase64);
    return JSON.parse(raw) as DappTxPreflightResult;
  } catch {
    return null;
  }
}

export async function setActivityFexShortcut(enabled: boolean): Promise<void> {
  activityFexShortcut.set(enabled);
  await savePrefs();
}

export async function setExternalTokenImagesEnabled(enabled: boolean): Promise<void> {
  externalTokenImagesEnabled.set(enabled);
  await savePrefs();
}

export async function setExternalAccountAvatarsEnabled(enabled: boolean, consentAccepted = false): Promise<void> {
  if (consentAccepted) avatarConsentAccepted.set(true);
  externalAccountAvatarsEnabled.set(enabled&&avatarConsentAccepted());
  syncDisplayMediaLifecycle();await savePrefs();
}

export async function setHideHomeBalances(hidden: boolean): Promise<void> {
  hideHomeBalances.set(hidden);
  await savePrefs();
}

export async function setThemeModePref(next: "system" | "light" | "dark"): Promise<void> {
  themeModePref.set(next);
  const resolved: ThemeMode = next === "system" ? "light" : next;
  themeMode.set(resolved);
  accentTheme.set("emerald");
  syncNshTheme();
  await savePrefs();
}

export async function toggleFavoriteDapp(item:SavedDapp,net:NetworkId=network()):Promise<void>{
  if(net!==network())return;
  const previous=favoriteDappsByNetwork();
  const next=toggleSavedDapp(previous[net],item);
  if(next===previous[net])return;
  favoriteDappsByNetwork.set({...previous,[net]:next});
  try{writePrefs();}catch{favoriteDappsByNetwork.set(previous);errorBanner.set(t("dapps.website.recentUnavailable"));}
}
export async function clearRecentDappUrls(net:NetworkId=network()):Promise<void>{
  mutateRecentDapp(net,owner=>owner.clear());
}

export async function setScreenCaptureProtection(enabled: boolean): Promise<void> {
  if (!enabled && !developerMode()) {
    errorBanner.set(t("wallet.errCaptureDevMode"));
    throw securityCodeError("developer-mode-required");
  }
  const caps = readPrivacyShieldCaps();
  privacyShieldCaps.set(caps);
  const prevDesired = screenCaptureProtectionEnabled();
  const prevRequired = !developerMode() || prevDesired;
  const required = enabled || !developerMode();
  if (caps.screenCaptureSupported && !syncScreenCaptureWindowState(required)) {
    throw securityCodeError("screen-capture-protection-failed");
  }
  if (!enabled && !developerMode()) {
    if (caps.screenCaptureSupported) syncScreenCaptureWindowState(true);
    throw securityCodeError("developer-mode-required");
  }
  screenCaptureProtectionEnabled.set(enabled);
  try {
    await savePrefsStrict();
  } catch (err) {
    screenCaptureProtectionEnabled.set(prevDesired);
    if (caps.screenCaptureSupported) {
      // Never guess "protected" or "required" on rollback failure: syncScreenCaptureWindowState marks "unknown".
      syncScreenCaptureWindowState(prevRequired);
    }
    throw err;
  }
}


// ---------------------------------------------------------------------------
// Phase 2: Anti-Blind-Signing Review Gate, Dynamic Fee & Fee-Bump Wrappers
// ---------------------------------------------------------------------------

export interface DappTxReviewPacket {
  reviewId: string;
  origin: string;
  network: string;
  wallet: string;
  riskLevel: "low" | "medium" | "high" | "critical";
  riskCodes: string[];
  memoMissingRequired: boolean;
  cancelOfferCount: number;
  verifiedCancelOfferIds: string[];
  simulation?: {
    status: "ok" | "failed" | "unavailable";
    error?: string;
    minResourceFee?: string;
    eventsCount?: number;
    authCount?: number;
  } | null;
  inspected: Record<string, unknown>;
}

interface ExternalSigningWallet {
  readonly network: NetworkId;
  readonly walletName: string;
  readonly walletAddress: string;
}
function externalSigningWallet(expected?: ExternalSigningWallet) {
  const w = selectedWallet();
  if (!w || (expected && (appLocked() || !w.protected || network() !== expected.network ||
      w.network !== expected.network || w.name !== expected.walletName || w.address !== expected.walletAddress))) {
    throw new Error(t("wallet.errNoWallet"));
  }
  return expected ? { network: expected.network, name: expected.walletName } : { network: network(), name: w.name };
}
export async function prepareDappTxReview(
  xdrBase64: string, origin: string, expected?: ExternalSigningWallet,
): Promise<DappTxReviewPacket> {
  const w = externalSigningWallet(expected);
  const raw = await getBridge().prepareDappTxReview(w.network, w.name, xdrBase64, origin);
  return JSON.parse(raw) as DappTxReviewPacket;
}

export function signReviewedExternalXdr(
  reviewId: string,
  passcode: string,
  txXdrBase64: string,
  expected?: ExternalSigningWallet,
): { signedXdr: string } {
  const w = externalSigningWallet(expected);
  return JSON.parse(
    getBridge().signReviewedExternalXdr(reviewId, w.network, w.name, passcode, txXdrBase64),
  ) as { signedXdr: string };
}

export async function signReviewedExternalXdrWithBiometrics(
  reviewId: string,
  txXdrBase64: string,
  summary: string,
  attempt: ReviewedBiometricAttempt,
  expected?: ExternalSigningWallet,
): Promise<{ signedXdr: string }> {
  const w = externalSigningWallet(expected);
  // WalletConnect uses strong biometric-only authorization. Preserve the existing WebView policy.
  return withBiometricUnlockKey(
    t("wallet.bioAuthSummary", { summary }),
    ({ walletName, unlockKeyB64 }) => {
      if (!attempt.isCurrent() || attempt.signal.aborted || network() !== w.network ||
          (expected && walletName !== w.name)) {
        throw new Error(t("wallet.errBioCancelled"));
      }
      return JSON.parse(
        getBridge().signReviewedExternalXdrWithSystemAuthKey(reviewId, w.network, walletName, unlockKeyB64, txXdrBase64),
      ) as { signedXdr: string };
    },
    attempt,
    expected !== undefined,
  );
}

export function prepareAuthEntryReview(entryXdrBase64: string, origin: string): DappTxReviewPacket {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  return JSON.parse(
    getBridge().prepareAuthEntryReview(network(), w.name, entryXdrBase64, origin),
  ) as DappTxReviewPacket;
}

export function signReviewedAuthEntry(
  reviewId: string,
  passcode: string,
  entryXdrBase64: string,
): AuthEntrySignatureResult {
  const w = selectedWallet();
  if (!w) throw new Error(t("wallet.errNoWallet"));
  return JSON.parse(
    getBridge().signReviewedAuthEntry(reviewId, network(), w.name, passcode, entryXdrBase64),
  ) as AuthEntrySignatureResult;
}

export async function signReviewedAuthEntryWithBiometrics(
  reviewId: string,
  entryXdrBase64: string,
  summary: string,
  attempt: ReviewedBiometricAttempt,
): Promise<AuthEntrySignatureResult> {
  return withBiometricUnlockKey(t("wallet.bioAuthSummary", { summary }), ({ walletName, unlockKeyB64 }) => {
    if(attempt.signal.aborted || !attempt.isCurrent()) throw new Error(t("wallet.errBioCancelled"));
    return JSON.parse(
      getBridge().signReviewedAuthEntryWithSystemAuthKey(reviewId, network(), walletName, unlockKeyB64, entryXdrBase64),
    ) as AuthEntrySignatureResult;
  }, attempt);
}

export async function fetchRecommendedFee(): Promise<number> {
  return getBridge().fetchRecommendedFee(network());
}

export function canAcceleratePendingTx(row: PendingTx): boolean {
  const wallet = selectedWallet();
  return Boolean(wallet?.protected && wallet.address === row.account && row.network === network() &&
    !appLocked() && (row.network !== "mainnet" || mainnetWriteEnabled()) &&
    row.fee_bump_eligible === true && row.fee_bump_in_flight !== true);
}

export interface PreparedFeeBump {
  prepId: string;
  walletName: string;
  review: FeeBumpReview;
}

export function discardFeeBump(prepId: string): void {
  try { getBridge().discardFeeBump(prepId); } catch { /* Rust enforces its own short deadline. */ }
}

export async function prepareFeeBump(row: PendingTx): Promise<PreparedFeeBump> {
  const wallet = selectedWallet();
  if (!wallet || !canAcceleratePendingTx(row)) throw new Error(FEE_BUMP_UNAVAILABLE);
  const prepared = JSON.parse(
    await getBridge().prepareFeeBump(row.network, wallet.name, row.account, row.tx_hash),
  ) as Omit<PreparedFeeBump, "walletName">;
  if (prepared.review.network !== row.network || prepared.review.source !== row.account ||
      prepared.review.originalHash !== row.tx_hash) {
    discardFeeBump(prepared.prepId);
    throw new Error(FEE_BUMP_UNAVAILABLE);
  }
  return { ...prepared, walletName: wallet.name };
}

export type FeeBumpAuthorization = { passphrase: string } | { attempt: ReviewedBiometricAttempt };
const FEE_BUMP_UNAVAILABLE = "fee-bump-unavailable";

export async function submitFeeBump(
  prep: PreparedFeeBump,
  auth: FeeBumpAuthorization,
): Promise<SubmitResult> {
  const { network: net, source } = prep.review;
  function ensureScope() {
    if (appLocked() || lifecycle() === "background" || activeTab() !== "activity" ||
        network() !== net || selectedWallet()?.name !== prep.walletName ||
        selectedWallet()?.address !== source || (net === "mainnet" && !mainnetWriteEnabled())) {
      throw new Error(FEE_BUMP_UNAVAILABLE);
    }
  }
  ensureScope();
  try {
    if ("passphrase" in auth) {
      return await journaledSubmit({network:net,account:source},()=>getBridge().submitFeeBump(
        net, prep.walletName, source, prep.prepId, auth.passphrase,
      ));
    }
    return await withBiometricUnlockKey(
      t("activity.feeBumpTitle"),
      async ({ unlockKeyB64 }) => {
        ensureScope();
        if (!auth.attempt.isCurrent() || auth.attempt.signal.aborted) throw new Error(t("wallet.errBioCancelled"));
        return await journaledSubmit({network:net,account:source},()=>getBridge().submitFeeBumpWithSystemAuthKey(
          net, prep.walletName, source, prep.prepId, unlockKeyB64,
        ));
      },
      auth.attempt,
    );
  } finally {
    if (network() === net) reloadSubmissionJournal(net);
  }
}
