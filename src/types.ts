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
