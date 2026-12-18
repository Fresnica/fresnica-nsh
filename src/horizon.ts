import type { FresnicaStore } from "fresnica/native";
import type {
  AccountSnapshot,
  BalanceAsset,
  ClaimableBalanceRecord,
  HorizonOperation,
  NetworkId,
  OfferRecord,
} from "./types";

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
        sequence: "0",
        baseFee: 100,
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
      sequence?: string;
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
      sequence: body.sequence ?? "0",
      baseFee: 100,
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

export async function submitTransactionXdr(
  network: NetworkId,
  signedXdrB64: string,
): Promise<{ ok: boolean; hash?: string; ledger?: number; error?: string }> {
  if (network !== "testnet") {
    return { ok: false, error: "Mainnet submission is blocked in preview builds" };
  }
  try {
    const res = await fetch(`${HORIZON_URLS.testnet}/transactions`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `tx=${encodeURIComponent(signedXdrB64)}`,
    });
    const body = (await res.json()) as {
      hash?: string;
      ledger?: number;
      title?: string;
      detail?: string;
      extras?: { result_codes?: unknown };
    };
    if (!res.ok) {
      const codes = body.extras?.result_codes ? ` ${JSON.stringify(body.extras.result_codes)}` : "";
      return {
        ok: false,
        error: `${body.title ?? `Horizon HTTP ${res.status}`}: ${body.detail ?? ""}${codes}`.trim(),
      };
    }
    return { ok: true, hash: body.hash, ledger: body.ledger };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function fundWithFriendbot(address: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`);
    if (!res.ok) {
      const txt = await res.text();
      return { ok: false, error: `Friendbot HTTP ${res.status}: ${txt.slice(0, 120)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function fetchClaimableBalances(
  network: NetworkId,
  address: string,
): Promise<ClaimableBalanceRecord[]> {
  try {
    const res = await fetch(
      `${HORIZON_URLS[network]}/claimable_balances?claimant=${encodeURIComponent(address)}&limit=10`,
    );
    if (!res.ok) return [];
    const body = (await res.json()) as {
      _embedded?: { records?: Array<{ id: string; asset: string; amount: string }> };
    };
    return (body._embedded?.records ?? []).map((r) => ({
      id: r.id,
      asset: r.asset,
      amount: r.amount,
    }));
  } catch {
    return [];
  }
}

export async function fetchOffers(
  network: NetworkId,
  address: string,
): Promise<OfferRecord[]> {
  try {
    const res = await fetch(
      `${HORIZON_URLS[network]}/accounts/${encodeURIComponent(address)}/offers?limit=10`,
    );
    if (!res.ok) return [];
    const body = (await res.json()) as {
      _embedded?: {
        records?: Array<{
          id: string;
          selling: { asset_type: string; asset_code?: string };
          buying: { asset_type: string; asset_code?: string };
          amount: string;
          price: string;
        }>;
      };
    };
    return (body._embedded?.records ?? []).map((r) => ({
      id: String(r.id),
      selling: r.selling.asset_type === "native" ? "XLM" : r.selling.asset_code ?? "ASSET",
      buying: r.buying.asset_type === "native" ? "XLM" : r.buying.asset_code ?? "ASSET",
      amount: r.amount,
      price: r.price,
    }));
  } catch {
    return [];
  }
}
