import { Storage, computed, setTheme, signal } from "nsh";
import { FresnicaBridge, FresnicaQr } from "fresnica/native";
import { locale, type LocaleId } from "../i18n";
import { appThemeOf, toNshTheme } from "../ui/theme";
import type {
  AnchorDiscoveryInfo,
  AssetCatalogEntry,
  BalanceSnapshot,
  ContactRecord,
  ContractInterfaceInfo,
  DappGrant,
  HistoryOperation,
  HistorySnapshot,
  InspectedExternalXdr,
  NetworkId,
  OfferReview,
  OpenOfferRecord,
  OrderBookSnapshot,
  PairTradesSnapshot,
  ParsedSep7Uri,
  PaymentReview,
  PendingTx,
  RevealedBackup,
  SdkVersionInfo,
  Sep53SignatureResult,
  SessionSubmission,
  SubmitResult,
  TabId,
  ThemeMode,
  TrustlineReview,
  WalletSummary,
} from "../types";

let _bridge: FresnicaBridge | null = null;
export function getBridge(): FresnicaBridge {
  if (!_bridge) _bridge = new FresnicaBridge();
  return _bridge;
}

const PREFS_KEY = "fresnica:prefs:v3";

export const activeTab = signal<TabId>("home");
export const sendMode = signal<boolean>(false);
export const receiveMode = signal<boolean>(false);
export const accountDetailsMode = signal<boolean>(false);
export const accountPickerOpen = signal<boolean>(false);
export const network = signal<NetworkId>("testnet");
export const themeMode = signal<ThemeMode>("light");
export const discreetMode = signal<boolean>(false);
export const appTheme = computed(() => appThemeOf(themeMode()));

export const wallets = signal<WalletSummary[]>([]);
export const selectedWalletName = signal<string | null>(null);
export const selectedWallet = computed(
  () => wallets().find((w) => w.name === selectedWalletName()) ?? wallets()[0] ?? null,
);

export const balanceSnapshot = signal<BalanceSnapshot | null>(null);
export const historyOps = signal<HistoryOperation[]>([]);
export const openOffers = signal<OpenOfferRecord[]>([]);
export const assetCatalog = signal<AssetCatalogEntry[]>([]);
export const pendingTxs = signal<PendingTx[]>([]);
export const sessionSubmissions = signal<SessionSubmission[]>([]);
export const dappGrants = signal<DappGrant[]>([]);
export const contacts = signal<ContactRecord[]>([]);
export const sdkVersion = signal<SdkVersionInfo>({ sdkApiVersion: 5, coreClientApiVersion: 1 });
export const storagePersistent = signal<boolean>(false);

export const statusBanner = signal<string | null>(null);
export const errorBanner = signal<string | null>(null);
export const lastCreatedMnemonic = signal<{ name: string; address: string; phrase: string } | null>(null);

export function shortAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function syncNshTheme(): void {
  try {
    setTheme(toNshTheme(themeMode()));
  } catch {
    // Headless or host without dynamic setTheme support
  }
}

async function savePrefs(): Promise<void> {
  try {
    await Storage.setItem(
      PREFS_KEY,
      JSON.stringify({
        network: network(),
        themeMode: themeMode(),
        discreetMode: discreetMode(),
        selectedWalletName: selectedWalletName(),
        locale: locale(),
      }),
    );
  } catch {
    // Non-fatal in restricted environments
  }
}

export function reloadWalletScopedState(): void {
  const b = getBridge();
  const net = network();
  const list = JSON.parse(b.listWallets(net)) as WalletSummary[];
  wallets.set(list);
  const current = list.find((w) => w.name === selectedWalletName()) ?? list[0] ?? null;
  selectedWalletName.set(current ? current.name : null);

  pendingTxs.set(JSON.parse(b.listPendingTransactions(net)) as PendingTx[]);
  if (current) {
    dappGrants.set(JSON.parse(b.listDappGrants(net, current.name)) as DappGrant[]);
  } else {
    dappGrants.set([]);
    balanceSnapshot.set(null);
    historyOps.set([]);
    openOffers.set([]);
  }
}

export async function bootstrapWallet(): Promise<void> {
  const b = getBridge();
  sdkVersion.set(JSON.parse(b.sdkVersion()) as SdkVersionInfo);
  storagePersistent.set(b.persistent);
  try {
    const raw = await Storage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        network?: NetworkId;
        themeMode?: ThemeMode;
        discreetMode?: boolean;
        selectedWalletName?: string | null;
        locale?: LocaleId;
      };
      if (parsed.network === "testnet" || parsed.network === "mainnet") {
        network.set(parsed.network);
      }
      if (parsed.themeMode === "light" || parsed.themeMode === "dark") {
        themeMode.set(parsed.themeMode);
      }
      if (typeof parsed.discreetMode === "boolean") {
        discreetMode.set(parsed.discreetMode);
      }
      if (typeof parsed.selectedWalletName === "string") {
        selectedWalletName.set(parsed.selectedWalletName);
      }
      if (parsed.locale === "en" || parsed.locale === "zh") {
        locale.set(parsed.locale);
      }
    }
  } catch {
    // Ignore corrupt prefs
  }
  syncNshTheme();
  contacts.set(JSON.parse(b.listContacts()) as ContactRecord[]);
  reloadWalletScopedState();
}

export function clearHomeSubModes(): void {
  sendMode.set(false);
  receiveMode.set(false);
  accountDetailsMode.set(false);
}

export function selectWallet(name: string): void {
  selectedWalletName.set(name);
  clearHomeSubModes();
  accountPickerOpen.set(false);
  balanceSnapshot.set(null);
  historyOps.set([]);
  openOffers.set([]);
  reloadWalletScopedState();
  void savePrefs();
}

export async function setNetwork(next: NetworkId): Promise<void> {
  if (network() === next) return;
  network.set(next);
  selectedWalletName.set(null);
  clearHomeSubModes();
  balanceSnapshot.set(null);
  historyOps.set([]);
  openOffers.set([]);
  errorBanner.set(null);
  statusBanner.set(`Switched to ${next}`);
  reloadWalletScopedState();
  await savePrefs();
}

export async function setThemeMode(next: ThemeMode): Promise<void> {
  themeMode.set(next);
  syncNshTheme();
  await savePrefs();
}

export async function toggleTheme(): Promise<void> {
  await setThemeMode(themeMode() === "light" ? "dark" : "light");
}

export async function setDiscreet(next: boolean): Promise<void> {
  discreetMode.set(next);
  await savePrefs();
}

export async function setLocale(next: LocaleId): Promise<void> {
  locale.set(next);
  await savePrefs();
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
    selectedWalletName.set(saved.name);
    reloadWalletScopedState();
    void savePrefs();
    statusBanner.set(`Added watch-only wallet ${saved.name} (${shortAddress(saved.address)})`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function createProtectedWallet(nameInput: string, passcode: string): boolean {
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    const label = nameInput.trim() || defaultWalletName("Wallet");
    const res = JSON.parse(
      getBridge().createMnemonicWallet(network(), label, passcode),
    ) as { wallet: WalletSummary; phrase: string };
    lastCreatedMnemonic.set({
      name: res.wallet.name,
      address: res.wallet.address,
      phrase: res.phrase,
    });
    selectedWalletName.set(res.wallet.name);
    reloadWalletScopedState();
    void savePrefs();
    statusBanner.set(`Created protected wallet ${res.wallet.name}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function importMnemonicWallet(
  nameInput: string,
  phrase: string,
  passcode: string,
): boolean {
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    const label = nameInput.trim() || defaultWalletName("Phrase");
    const saved = JSON.parse(
      getBridge().importMnemonicWallet(network(), label, phrase.trim(), passcode),
    ) as WalletSummary;
    selectedWalletName.set(saved.name);
    reloadWalletScopedState();
    void savePrefs();
    statusBanner.set(`Imported protected wallet ${saved.name}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function importSecretWallet(
  nameInput: string,
  secret: string,
  passcode: string,
): boolean {
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    const label = nameInput.trim() || defaultWalletName("Imported");
    const saved = JSON.parse(
      getBridge().importSecretWallet(network(), label, secret.trim(), passcode),
    ) as WalletSummary;
    selectedWalletName.set(saved.name);
    reloadWalletScopedState();
    void savePrefs();
    statusBanner.set(`Imported protected wallet ${saved.name}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function attachWalletSecret(secret: string, passcode: string): WalletSummary {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const updated = JSON.parse(
    getBridge().attachWalletSecret(network(), w.name, secret.trim(), passcode),
  ) as WalletSummary;
  reloadWalletScopedState();
  statusBanner.set(`Attached secret signer to ${updated.name}`);
  return updated;
}

export function attachWalletMnemonic(phrase: string, passcode: string): WalletSummary {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const updated = JSON.parse(
    getBridge().attachWalletMnemonic(network(), w.name, phrase.trim(), passcode),
  ) as WalletSummary;
  reloadWalletScopedState();
  statusBanner.set(`Attached recovery phrase signer to ${updated.name}`);
  return updated;
}

export function detachWalletSigner(passcode: string): WalletSummary {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const updated = JSON.parse(
    getBridge().detachWalletSigner(network(), w.name, passcode),
  ) as WalletSummary;
  reloadWalletScopedState();
  statusBanner.set(`Detached signer from ${updated.name} (now watch-only)`);
  return updated;
}

export function revealWalletBackup(passcode: string): RevealedBackup {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  return JSON.parse(
    getBridge().revealWalletBackup(network(), w.name, passcode),
  ) as RevealedBackup;
}

export function reprotectWalletPasscode(
  currentPasscode: string,
  newPasscode: string,
): boolean {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const ok = getBridge().reprotectWalletPasscode(
    network(),
    w.name,
    currentPasscode,
    newPasscode,
  );
  if (ok) {
    statusBanner.set(`Updated passcode for ${w.name}`);
  }
  return ok;
}

export function removeSelectedWallet(): void {
  const w = selectedWallet();
  if (!w) return;
  errorBanner.set(null);
  try {
    getBridge().removeWallet(network(), w.name);
    if (lastCreatedMnemonic()?.name === w.name) {
      lastCreatedMnemonic.set(null);
    }
    selectedWalletName.set(null);
    clearHomeSubModes();
    balanceSnapshot.set(null);
    historyOps.set([]);
    openOffers.set([]);
    reloadWalletScopedState();
    void savePrefs();
    statusBanner.set(`Removed wallet ${w.name}`);
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
  }
}

export async function refreshHorizon(): Promise<void> {
  const w = selectedWallet();
  if (!w) {
    errorBanner.set("Add or select a wallet before refreshing");
    return;
  }
  errorBanner.set(null);
  statusBanner.set(`Syncing ${w.name} on ${network()}...`);
  const b = getBridge();
  try {
    const balRaw = await b.fetchBalances(network(), w.name);
    const bal = JSON.parse(balRaw) as BalanceSnapshot;
    balanceSnapshot.set(bal);
    if (bal.fromCache && bal.warning) {
      statusBanner.set(`Offline cache loaded (${bal.warning})`);
    } else {
      statusBanner.set(`Synced ${bal.xlmBalance} XLM · Seq ${bal.sequence}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const lower = msg.toLowerCase();
    if (lower.includes("404") || lower.includes("not found") || lower.includes("does not exist")) {
      balanceSnapshot.set({
        exists: false,
        fromCache: false,
        sequence: "0",
        subentryCount: 0,
        xlmBalance: "0",
        assets: [],
      });
      statusBanner.set(`Account ${shortAddress(w.address)} is unfunded on ${network()}`);
    } else {
      errorBanner.set(msg);
      statusBanner.set(null);
      return;
    }
  }

  try {
    const histRaw = await b.fetchHistory(network(), w.name, 20);
    const hist = JSON.parse(histRaw) as HistorySnapshot;
    historyOps.set(hist.operations);
  } catch {
    historyOps.set([]);
  }
  pendingTxs.set(JSON.parse(b.listPendingTransactions(network())) as PendingTx[]);
}

export async function fetchOpenOffers(): Promise<OpenOfferRecord[]> {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const raw = await getBridge().fetchOpenOffers(network(), w.name, 20);
  const rows = JSON.parse(raw) as OpenOfferRecord[];
  openOffers.set(rows);
  return rows;
}

export async function fundSelectedTestnetAccount(): Promise<void> {
  const w = selectedWallet();
  if (!w) return;
  if (network() !== "testnet") {
    errorBanner.set("Friendbot funding is available on Testnet only");
    return;
  }
  errorBanner.set(null);
  statusBanner.set(`Funding ${shortAddress(w.address)} via Friendbot...`);
  try {
    await getBridge().fundTestnetFriendbot(w.address);
    await refreshHorizon();
    statusBanner.set(`Funded ${w.name} on Testnet`);
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
  }
}

export function pushSessionSubmission(entry: SessionSubmission): void {
  sessionSubmissions.set([entry, ...sessionSubmissions()].slice(0, 20));
}

export async function preparePaymentOp(
  destination: string,
  amount: string,
  asset: string,
  memo: string,
): Promise<{ prepId: string; review: PaymentReview }> {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const raw = await getBridge().preparePayment(
    network(),
    w.name,
    destination.trim(),
    amount.trim(),
    asset.trim() || "XLM",
    memo.trim(),
  );
  return JSON.parse(raw) as { prepId: string; review: PaymentReview };
}

export async function submitPaymentOp(
  prepId: string,
  passcode: string,
  summary: string,
): Promise<SubmitResult> {
  const raw = await getBridge().submitPreparedPayment(network(), prepId, passcode);
  const res = JSON.parse(raw) as SubmitResult;
  pushSessionSubmission({
    id: `pay-${Date.now()}`,
    kind: "payment",
    status: "submitted",
    summary,
    hash: res.hash,
    ledger: res.ledger,
  });
  reloadWalletScopedState();
  await refreshHorizon();
  return res;
}

export async function prepareTrustlineOp(
  asset: string,
  actionKind: "add" | "limit" | "remove",
  limit: string,
): Promise<{ prepId: string; review: TrustlineReview }> {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const raw = await getBridge().prepareTrustline(
    network(),
    w.name,
    asset.trim(),
    actionKind,
    limit.trim(),
  );
  return JSON.parse(raw) as { prepId: string; review: TrustlineReview };
}

export async function submitTrustlineOp(
  prepId: string,
  passcode: string,
  summary: string,
): Promise<SubmitResult> {
  const raw = await getBridge().submitPreparedTrustline(network(), prepId, passcode);
  const res = JSON.parse(raw) as SubmitResult;
  pushSessionSubmission({
    id: `trust-${Date.now()}`,
    kind: "change_trust",
    status: "submitted",
    summary,
    hash: res.hash,
    ledger: res.ledger,
  });
  reloadWalletScopedState();
  await refreshHorizon();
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
  if (!w) throw new Error("No wallet selected");
  const raw = await getBridge().prepareOffer(
    network(),
    w.name,
    side,
    base.trim(),
    counter.trim(),
    amount.trim(),
    price.trim(),
  );
  return JSON.parse(raw) as { prepId: string; review: OfferReview };
}

export async function prepareCancelOfferOp(
  offerId: string,
): Promise<{ prepId: string; review: OfferReview }> {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const raw = await getBridge().prepareCancelOffer(network(), w.name, offerId);
  return JSON.parse(raw) as { prepId: string; review: OfferReview };
}

export async function submitOfferOp(
  prepId: string,
  passcode: string,
  summary: string,
): Promise<SubmitResult> {
  const raw = await getBridge().submitPreparedOffer(network(), prepId, passcode);
  const res = JSON.parse(raw) as SubmitResult;
  pushSessionSubmission({
    id: `offer-${Date.now()}`,
    kind: "offer",
    status: "submitted",
    summary,
    hash: res.hash,
    ledger: res.ledger,
  });
  reloadWalletScopedState();
  await refreshHorizon();
  return res;
}

export async function loadOrderBook(base: string, counter: string): Promise<OrderBookSnapshot> {
  const raw = await getBridge().fetchOrderBook(network(), base.trim(), counter.trim());
  return JSON.parse(raw) as OrderBookSnapshot;
}

export async function fetchPairTrades(base: string, counter: string): Promise<PairTradesSnapshot> {
  const raw = await getBridge().fetchPairTrades(network(), base.trim(), counter.trim(), 12);
  return JSON.parse(raw) as PairTradesSnapshot;
}

export async function fetchAssetCatalog(refresh: boolean): Promise<AssetCatalogEntry[]> {
  const raw = await getBridge().fetchAssetCatalog(network(), 20, refresh);
  const parsed = JSON.parse(raw) as { refreshed: boolean; entries: AssetCatalogEntry[] };
  assetCatalog.set(parsed.entries);
  return parsed.entries;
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
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const raw = getBridge().signSep53Message(network(), w.name, passcode, message);
  const res = JSON.parse(raw) as Sep53SignatureResult;
  pushSessionSubmission({
    id: `sep53-${Date.now()}`,
    kind: "sep53-message",
    status: "signed-local",
    summary: `SEP-53 signed (${message.slice(0, 28)})`,
    hash: res.signature.slice(0, 20),
  });
  return res;
}

export function inspectExternalXdr(txXdrB64: string): InspectedExternalXdr {
  return JSON.parse(getBridge().inspectExternalXdr(txXdrB64, network())) as InspectedExternalXdr;
}

export function signExternalXdr(
  txXdrB64: string,
  passcode: string,
  summary: string,
): string {
  const w = selectedWallet();
  if (!w) throw new Error("No wallet selected");
  const res = JSON.parse(
    getBridge().signExternalXdr(network(), w.name, passcode, txXdrB64),
  ) as { signedXdr: string };
  pushSessionSubmission({
    id: `dapp-tx-${Date.now()}`,
    kind: "dapp-xdr",
    status: "signed-local",
    summary,
    hash: res.signedXdr.slice(0, 20),
  });
  return res.signedXdr;
}

export function parseSep7Uri(raw: string): ParsedSep7Uri {
  return JSON.parse(getBridge().parseSep7Uri(raw)) as ParsedSep7Uri;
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
    errorBanner.set("Select or create a wallet before granting dApp access");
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
    statusBanner.set(`Granted ${originInput} to ${w.name}`);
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
  statusBanner.set(`Revoked ${origin}`);
}

export function addContact(name: string, addressInput: string, memoValue: string): boolean {
  errorBanner.set(null);
  try {
    const saved = JSON.parse(
      getBridge().addContact(name.trim(), addressInput.trim(), memoValue.trim()),
    ) as ContactRecord;
    contacts.set(JSON.parse(getBridge().listContacts()) as ContactRecord[]);
    statusBanner.set(`Saved contact ${saved.name}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function removeContact(name: string): void {
  getBridge().removeContact(name);
  contacts.set(JSON.parse(getBridge().listContacts()) as ContactRecord[]);
  statusBanner.set(`Removed contact ${name}`);
}
