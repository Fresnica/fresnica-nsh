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

export interface WalletSummary {
  name: string;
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

export interface BalanceSnapshot {
  exists: boolean;
  fromCache: boolean;
  sequence: string;
  subentryCount: number;
  xlmBalance: string;
  assets: BalanceAsset[];
  warning?: string;
}

export interface HistoryOperation {
  operationId: string;
  type: string;
  txHash: string;
  createdAt: string;
  summary: string;
}

export interface HistorySnapshot {
  fromCache: boolean;
  operations: HistoryOperation[];
  warning?: string;
}

export interface PendingTx {
  network: string;
  account: string;
  tx_hash: string;
  kind: string;
  submitted_at: string;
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
  amount: string;
  asset: string;
  feeXlm: string;
  network: string;
  memo?: string | null;
}

export interface TrustlineReview {
  operation: string;
  asset: string;
  limit?: string | null;
  feeXlm: string;
  network: string;
}

export interface OfferReview {
  action: string;
  operation: string;
  summary: string;
  feeXlm: string;
  network: string;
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

export interface ContractInterfaceInfo {
  contractId: string;
  functions: Array<{ name: string; outputs: string[] }>;
}

export interface ContactRecord {
  name: string;
  address: string;
  memo?: string | null;
}

export interface DappGrant {
  network: NetworkId;
  walletName: string;
  origin: string;
  scopes: string[];
  grantedAt: number;
}

export interface ParsedSep7Uri {
  kind: string;
  destination: string;
  amount?: string | null;
  memo?: string | null;
  memoType?: string | null;
  message?: string | null;
}

export interface InspectedExternalXdr {
  txHashHex: string;
  feeStroops: number;
  sequence: number;
  signatureCount: number;
  operations: string[];
}

export interface Sep53SignatureResult {
  walletName: string;
  signerPublicKey: string;
  signature: string;
}

export interface SubmitResult {
  hash: string;
  ledger?: number;
}
