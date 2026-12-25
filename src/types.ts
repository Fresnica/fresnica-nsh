import type { BalanceLine } from "./core/ref/balanceTypes";
import type { HistoryEntry } from "./core/ref/historyTypes";
import type { StellarAccountState } from "./core/ref/stellarTypes";
export type NetworkId = "testnet" | "mainnet";
export type ThemeMode = "light" | "dark";
export type TabId = "home" | "activity" | "dapps" | "settings";

export interface SdkVersionInfo {
  sdkApiVersion: number;
  coreClientApiVersion: number;
}

export interface ParsedAccount {
  kind: "classic" | "contract";
  address: string;
  publicKey: string;
}

export type PaymentMemoType = "none" | "text" | "id" | "hash" | "return";

export type NodeProbeStatus = "reachable" | "wrong-network" | "unavailable";

export interface NodeProbeResult {
  network: NetworkId;
  endpoint: string;
  status: NodeProbeStatus;
  latencyMs: number;
  checkedAt: number;
  latestLedger?: number | null;
  horizonVersion?: string | null;
  protocolVersion?: number | null;
  networkPassphrase?: string | null;
}

export interface NetworkNodeGroup {
  defaultEndpoint: string;
  activeEndpoint: string;
  customNodes: string[];
  rpcUrl?: string | null;
}

export interface NetworkNodesState {
  mainnet: NetworkNodeGroup;
  testnet: NetworkNodeGroup;
}

export interface WalletSummary {
  backupPending?: boolean;
  name: string;
  label?: string | null;
  hidden?: boolean;
  address: string;
  walletType: string;
  network: NetworkId;
  protected: boolean;
}

export interface BalanceAsset {
  identity: string;
  balance: string;
  sellingLiabilities?: string;
  buyingLiabilities?: string;
}

export interface AccountThresholdsInfo {
  low: number;
  medium: number;
  high: number;
}

export interface LedgerSignerInfo {
  key: string;
  weight: number;
  kind: string;
}

export interface BalanceSnapshot {
  lastModifiedLedger?: number;
  fetchedAtMs?: number;
  exists: boolean;
  fromCache: boolean;
  sequence: string;
  subentryCount: number;
  numSponsoring?: number;
  numSponsored?: number;
  homeDomain?: string | null;
  thresholds?: AccountThresholdsInfo;
  signers?: LedgerSignerInfo[];
  xlmBalance: string;
  assets: BalanceAsset[];
  accountState?: StellarAccountState;
  balanceLines?: BalanceLine[];
  primaryEndpoint?: string | null;
  servedEndpoint?: string | null;
  failoverUsed?: boolean;
  warning?: string;
}

export type HorizonHealthStatus = "online" | "failover" | "cached" | "offline";

export interface HorizonHealthState {
  status: HorizonHealthStatus;
  primaryEndpoint: string;
  servedEndpoint: string | null;
  failoverUsed: boolean;
  error?: string | null;
  updatedAt: number;
}

export interface HistoryOperation {
  operationId: string;
  type: string;
  txHash: string;
  createdAt: string;
  sourceAccount?: string | null;
  from?: string | null;
  to?: string | null;
  amount?: string | null;
  asset?: string | null;
  summary: string;
  entry?: HistoryEntry;
}

export interface HistorySnapshot {
  exists?: boolean;
  fetchedAtMs?: number;
  fromCache: boolean;
  operations: HistoryOperation[];
  primaryEndpoint?: string | null;
  servedEndpoint?: string | null;
  failoverUsed?: boolean;
  warning?: string;
}

export interface PendingTx {
  network: string;
  account: string;
  tx_hash: string;
  kind: string;
  submitted_at: string;
  fee_bump_eligible?: boolean;
  fee_bump_in_flight?: boolean;
}

export interface FeeBumpReview {
  network: NetworkId;
  source: string;
  originalHash: string;
  originalFeeXlm: string;
  feeXlm: string;
  expiresAtUnixSeconds: number;
}

export interface SessionSubmission {
  id: string;
  kind: string;
  status: string;
  summary: string;
  hash: string;
  ledger?: number;
}

export interface PaymentReview {
  operation: string;
  walletName: string;
  source: string;
  destination: string;
  contactName?: string | null;
  expiresAtUnixSeconds?: number | null;
  amount: string;
  asset: string;
  feeXlm: string;
  network: string;
  memo?: string | null;
  memoType?:PaymentMemoType;memoValue?:string|null;
}

export interface TrustlineReview {
  operation: string;
  asset: string;
  limit?: string | null;
  feeXlm: string;
  network: string;
  source: string;
  expiresAtUnixSeconds: number | null;
  authorization?: string | null;
  clawbackEnabled?: boolean | null;
}

export type OfferReviewDetails={kind:"trade";side:"BUY"|"SELL";base:string;counter:string;amount:string;price:string;requestedPrice?:string|null;priceN:number;priceD:number;total:string;trustlineAsset?:string|null;trustlineLimit?:string|null}|{kind:"cancel";selling:string;buying:string};
export interface OfferReview {
  details:OfferReviewDetails;
  offerId?:string|null;
  openOffer?:OpenOfferRecord;
  source: string;
  expiresAtUnixSeconds: number | null;
  action: string;
  operation: string;
  summary: string;
  feeXlm: string;
  network: string;
}

export interface OpenOfferRecord {
  seller?:string;price_n?:number;price_d?:number;lastModifiedLedger?:number;
  offerId: string;
  selling: string;
  buying: string;
  amount: string;
  price: string;
  lastModifiedTime?: string | null;
}

export interface OrderBookLevel {
  amount: string;
  price: string;
  price_n: number;
  price_d: number;
}

export interface OrderBookSnapshot {
  base: string;
  counter: string;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

export interface PairTradeRecord {
  id?: string;
  ledger_close_time?: string;
  base_amount?: string;
  counter_amount?: string;
  price?: string;
}

export interface PairTradesSnapshot {
  base: string;
  counter: string;
  trades: PairTradeRecord[];
}

export interface AssetCatalogEntry {
  identity: string;
  domain?: string | null;
  name?: string | null;
  organization?: string | null;
  image?: string | null;
  source: string;
}

export interface AnchorCapabilitiesInfo {
  domain: string;
  sep6_url?: string | null;
  sep24_url?: string | null;
  web_auth_url?: string | null;
  signing_key?: string | null;
  kyc_url?: string | null;
  sep6_deposit?: boolean;
  sep6_withdraw?: boolean;
  sep24_deposit?: boolean;
  sep24_withdraw?: boolean;
  warnings: string[];
}

export interface AnchorDiscoveryInfo {
  asset: { code?: string; issuer?: string; identity?: string };
  home_domain: string;
  capabilities: AnchorCapabilitiesInfo;
}

export interface ContractInterfaceInfo {
  contractId: string;
  functions: Array<{ name: string; outputs: string[] }>;
}

export interface ContactRecord {
  memo_type?:PaymentMemoType;
  name: string;
  address: string;
  memo?: string | null;
}

export interface DappGrant {
  walletAddress?:string|null; // legacy name-only rows cannot authorize a new identity
  network: NetworkId;
  walletName: string;
  origin: string;
  scopes: string[];
  grantedAt: number;
}

export interface ParsedSep7Uri {
  kind: string;
  asset?: string;
  network?: NetworkId;
  networkPassphrase?: string;
  destination: string;
  amount?: string | null;
  memo?: string | null;
  memoType?: string | null;
  message?: string | null;
}

export interface InspectedOperationDetail {
  kind: string;
  summary: string;
  destination?: string;
  amount?: string;
  asset?: string;
  contractId?: string;
  functionName?: string;
  argCount?: number;
  offerId?: string;
  selling?: string;
  buying?: string;
  isCancellation?: boolean;
}

export interface InspectedExternalXdr {
  txHashHex: string;
  isFeeBump?: boolean;
  memoType?: string;
  feeSource?: string;
  outerMaxFeeStroops?: number;
  innerFeeStroops?: number;
  sourceAccount?: string;
  feeStroops: number;
  sequence: number;
  signatureCount: number;
  operations: string[];
  operationDetails?: InspectedOperationDetail[];
}

export interface InspectedAuthEntry {
  kind: string;
  networkIdHex?: string;
  networkMatches: boolean;
  authorizer?: string;
  nonce?: string;
  signatureExpirationLedger?: number;
  contractId?: string;
  functionName?: string;
}

export interface AuthEntrySignatureResult {
  signature: string;
  signerAddress: string;
  signedAuthEntryXdr: string;
}

export interface Sep53SignatureResult {
  walletName: string;
  signerPublicKey: string;
  signature: string;
}

export interface RevealedBackup {
  kind: "mnemonic" | "secret";
  mnemonic?: string;
  mnemonicPassphrase?: string;
  secret?: string;
  index?: number;
  language?: string;
}

export interface SubmitResult {
  account?: string;
  status?: "uncertain";
  network?: NetworkId;
  hash: string;
  ledger?: number;
}

export interface SwapQuotePath {
  destinationAmount: string;
  destMin: string;
  path: string[];
}

export interface SwapQuoteResult {
  quoteId: string;
  quotedAtUnixMs: number;
  expiresAtUnixMs: number;
  quotedAtMonotonicMs: number;
  walletName: string;
  sourceAddress: string;
  network: NetworkId;
  horizonUrl: string;
  sourceAsset: string;
  sourceAmount: string;
  destAsset: string;
  slippageBps: number;
  quotes: SwapQuotePath[];
}

export interface ClaimableBalanceRecord {
  claimant?:string;ledgerTime?:string;
  risk?: "SAFE"|"SUSPECT"|"SPAM";riskFlags?: import("./core/ref/claimableRecords").ClaimableRecord["riskFlags"];
  id: string;
  asset: string;
  amount: string;
  sponsor?: string | null;
  claimantsCount: number;
  predicate?: unknown;
  lastModifiedTime?: string | null;
}

export interface LiquidityPoolReserve {
  asset: string;
  amount: string;
}

export interface LiquidityPoolRecord {
  poolId: string;
  shares: string;
  totalShares: string;
  feeBp?: number;
  totalTrustlines?: number;
  lastModifiedLedger?: number;
  reserves: LiquidityPoolReserve[];
}

export interface DappTxPreflightResult {
  memoType: string;
  memoRequiredDestinations: string[];
  cancelOfferCount: number;
  verifiedCancelOfferIds: string[];
  missingCancelOfferIds: string[];
  warnings: string[];
}

export interface CustomTxReview {
  balanceId?:string;id?:string;asset?:string;amount?:string;sponsor?:string|null;predicate?:unknown;
  source?: string;
  expiresAtUnixSeconds?: number | null;
  operation: string;
  summary: string;
  feeXlm: string;
  network: string;
}

export interface DappCatalogItem {
  id: string;
  name: string;
  description: string;
  category: string;
  origin: string;
  url: string;
  iconUrl?: string | null;
}

export interface NetworkConfigInfo {
  network: NetworkId;
  horizonUrl: string;
  rpcUrl?: string | null;
  customHorizonUrl?: string | null;
  customRpcUrl?: string | null;
  mainnetWriteEnabled: boolean;
}

export type {
  ContractBalanceObservation,
  ContractTokenMetadata,
  ContractTokenRecord,
} from "./core/ref/contractAssets";
