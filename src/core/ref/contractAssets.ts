// Verbatim pure validation & formatting subset from ref-mobile/src/capabilities/assets/contractAssets.ts
// Realm/AccountSignerRepository store orchestration is handled in Rust (ext/fresnica-native/src/store.rs).
export type ContractTokenMetadata = Readonly<{ name: string; symbol: string; decimals: number }>;
export type ContractBalanceObservation = Readonly<{ baseUnits: string; ledger: number; observedAt: number }>;
export type ContractTokenRecord = Readonly<{
  networkId: 'stellar-mainnet' | 'stellar-testnet';
  accountAddress: string;
  contractId: string;
  metadata: ContractTokenMetadata;
  trackedAt: number;
  attemptedAt: number;
  balance?: ContractBalanceObservation;
  balanceUnavailable: boolean;
}>;

const MAX_CONTRACT_BALANCE = 2n ** 127n - 1n;
const MAX_TRACKED = 50;
const safeText = (value: string, max: number) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  value.trim() === value &&
  !/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(value) &&
  Array.from(value).every(character => {
    const point = character.codePointAt(0)!;
    return point >= 32 && (point < 127 || point > 159);
  });

export function validContractMetadata(value: ContractTokenMetadata): boolean {
  return (
    !!value &&
    safeText(value.name, 128) &&
    safeText(value.symbol, 32) &&
    Number.isInteger(value.decimals) &&
    value.decimals >= 0 &&
    value.decimals <= 38
  );
}
export function validContractBaseUnits(value: string): boolean {
  return typeof value === 'string' && /^(0|[1-9]\d{0,38})$/.test(value) && BigInt(value) <= MAX_CONTRACT_BALANCE;
}
function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
function validLedger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export function validContractTokenRecord(record: ContractTokenRecord): boolean {
  return (
    (record.networkId === 'stellar-mainnet' || record.networkId === 'stellar-testnet') &&
    /^G[A-Z2-7]{55}$/.test(record.accountAddress) &&
    /^C[A-Z2-7]{55}$/.test(record.contractId) &&
    validContractMetadata(record.metadata) &&
    validTime(record.trackedAt) &&
    validTime(record.attemptedAt) &&
    record.trackedAt <= record.attemptedAt &&
    typeof record.balanceUnavailable === 'boolean' &&
    (record.balance
      ? validContractBaseUnits(record.balance.baseUnits) &&
        validLedger(record.balance.ledger) &&
        validTime(record.balance.observedAt) &&
        record.balance.observedAt >= record.trackedAt &&
        record.balance.observedAt <= record.attemptedAt
      : record.balanceUnavailable)
  );
}

export function formatContractBalance(baseUnits: string, decimals: number): string | undefined {
  if (!validContractBaseUnits(baseUnits) || !Number.isInteger(decimals) || decimals < 0 || decimals > 38) return;
  if (decimals === 0) return baseUnits;
  const padded = baseUnits.padStart(decimals + 1, '0');
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return padded.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}

