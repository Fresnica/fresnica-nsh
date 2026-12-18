import type { FresnicaStore } from "fresnica/native";
import type { AccountSnapshot, BalanceAsset, HorizonOperation, NetworkId } from "./types";

const HORIZON_URLS: Record<NetworkId, string> = {
  testnet: "https://horizon-testnet.stellar.org",
  mainnet: "https://horizon.stellar.org",
};

export function networkPassphrase(network: NetworkId): string {
  return network === "testnet"
    ? "Test SDF Network ; September 2015"
    : "Public Global Stellar Network ; September 2015";
}

export async function fetchAccountSnapshot(
  store: FresnicaStore,
  network: NetworkId,
  accountId: string,
  address: string,
): Promise<{ snapshot: AccountSnapshot | null; error?: string }> {
  const cacheKey = `horizon:${network}:${accountId}:snapshot`;
  const url = `${HORIZON_URLS[network]}/accounts/${encodeURIComponent(address)}`;

  try {
    const res = await fetch(url);
    if (res.status === 404) {
      const empty: AccountSnapshot = {
        address,
        exists: false,
        xlmBalance: "0",
        assets: [],
        subentryCount: 0,
        updatedAt: new Date().toISOString(),
      };
      store.setCache(cacheKey, JSON.stringify(empty));
      return { snapshot: empty };
    }
    if (!res.ok) {
      throw new Error(`Horizon HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      subentry_count?: number;
      balances?: Array<{
        asset_type: string;
        asset_code?: string;
        asset_issuer?: string;
        balance: string;
      }>;
    };
    const assets: BalanceAsset[] = (body.balances ?? []).map((b) => ({
      code: b.asset_type === "native" ? "XLM" : b.asset_code ?? "ASSET",
      issuer: b.asset_type === "native" ? null : b.asset_issuer ?? null,
      balance: b.balance ?? "0",
      isNative: b.asset_type === "native",
    }));
    const xlm = assets.find((a) => a.isNative)?.balance ?? "0";
    const snapshot: AccountSnapshot = {
      address,
      exists: true,
      xlmBalance: xlm,
      assets,
      subentryCount: body.subentry_count ?? 0,
      updatedAt: new Date().toISOString(),
    };
    store.setCache(cacheKey, JSON.stringify(snapshot));
    return { snapshot };
  } catch (err) {
    const cachedRaw = store.getCache(cacheKey);
    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw) as AccountSnapshot;
        return {
          snapshot: { ...parsed, fromCache: true },
          error: `Offline / cached snapshot (${err instanceof Error ? err.message : String(err)})`,
        };
      } catch {
        // Ignore malformed cache
      }
    }
    return {
      snapshot: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchOperations(
  store: FresnicaStore,
  network: NetworkId,
  accountId: string,
  address: string,
): Promise<{ operations: HorizonOperation[]; fromCache: boolean; error?: string }> {
  const cacheKey = `horizon:${network}:${accountId}:ops`;
  const url = `${HORIZON_URLS[network]}/accounts/${encodeURIComponent(address)}/operations?order=desc&limit=20`;

  try {
    const res = await fetch(url);
    if (res.status === 404) {
      return { operations: [], fromCache: false };
    }
    if (!res.ok) {
      throw new Error(`Horizon HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      _embedded?: {
        records?: Array<{
          id: string;
          type: string;
          created_at: string;
          transaction_hash: string;
          transaction_successful?: boolean;
          amount?: string;
          asset_code?: string;
          to?: string;
          from?: string;
        }>;
      };
    };
    const ops: HorizonOperation[] = (body._embedded?.records ?? []).map((r) => ({
      id: r.id,
      type: r.type,
      createdAt: r.created_at,
      txHash: r.transaction_hash,
      successful: r.transaction_successful !== false,
      summary: r.amount
        ? `${r.amount} ${r.asset_code ?? "XLM"} -> ${(r.to ?? r.from ?? "").slice(0, 8)}`
        : r.type,
    }));
    store.setCache(cacheKey, JSON.stringify(ops));
    return { operations: ops, fromCache: false };
  } catch (err) {
    const cachedRaw = store.getCache(cacheKey);
    if (cachedRaw) {
      try {
        return {
          operations: JSON.parse(cachedRaw) as HorizonOperation[],
          fromCache: true,
          error: `Cached activity (${err instanceof Error ? err.message : String(err)})`,
        };
      } catch {
        // Ignore malformed cache
      }
    }
    return {
      operations: [],
      fromCache: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
