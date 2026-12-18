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

export interface WalletAccount {
  id: string;
  network: NetworkId;
  label: string;
  address: string;
  kind: "classic" | "contract";
  protected: boolean;
  envelopeJson?: string;
  createdAt: number;
}

export interface DappGrant {
  network: NetworkId;
  accountId: string;
  origin: string;
  scopes: string[];
  grantedAt: number;
}

export interface ContactRecord {
  id: string;
  name: string;
  address: string;
  memoType?: string | null;
  memoValue?: string | null;
  network: NetworkId;
}

export interface SubmissionEntry {
  txHash: string;
  network: NetworkId;
  accountId: string;
  kind: string;
  status: string;
  summary: string;
  createdAt: number;
  updatedAt: number;
}

export interface BalanceAsset {
  code: string;
  issuer: string | null;
  balance: string;
  isNative: boolean;
}

export interface AccountSnapshot {
  address: string;
  exists: boolean;
  sequence: string;
  baseFee: number;
  xlmBalance: string;
  assets: BalanceAsset[];
  subentryCount: number;
  updatedAt: string;
  fromCache?: boolean;
}

export interface HorizonOperation {
  id: string;
  type: string;
  createdAt: string;
  txHash: string;
  successful: boolean;
  summary: string;
}

export interface TxBuildResult {
  unsignedXdr: string;
  txHashHex: string;
  summary: string;
}

export interface InspectedTransaction {
  txHashHex: string;
  sourceAccount: string;
  feeStroops: number;
  sequence: number;
  memo: string;
  signatureCount: number;
  operations: Array<{ kind: string; summary: string }>;
}

export interface ParsedSep7Uri {
  kind: string;
  destination: string;
  amount?: string | null;
  memo?: string | null;
  memoType?: string | null;
  message?: string | null;
}

export interface ClaimableBalanceRecord {
  id: string;
  asset: string;
  amount: string;
}

export interface OfferRecord {
  id: string;
  selling: string;
  buying: string;
  amount: string;
  price: string;
}
