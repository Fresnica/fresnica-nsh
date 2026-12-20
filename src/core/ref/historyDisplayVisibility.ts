import { isPathAmount } from './pathPaymentHistory';
export type ClaimRisk = 'SAFE' | 'SUSPICIOUS' | 'SPAM' | 'UNKNOWN';
import type { HistoryEntry } from './historyTypes';

// Reversible display policy, never a risk assessment or a change to ledger data.
export function isNormallyHiddenHistory(
  entry: HistoryEntry,
  accountAddress: string,
  claimableRisk?: ReadonlyMap<string, ClaimRisk>,
): boolean {
  if (entry.kind === 'failed' || entry.kind === 'unsupported') return false;
  if (entry.kind === 'claimable-create' || entry.kind === 'claimable-reference') {
    const risk = entry.balanceId ? claimableRisk?.get(entry.balanceId.toLowerCase()) : undefined;
    if (risk !== undefined) return risk === 'SPAM';
    // Preserve our own creation and the historical claim/clawback. An
    // unmatched incoming creation is low relevance, not a confirmed spam item.
    return entry.kind === 'claimable-create' && entry.sourceAccount !== accountAddress;
  }
  if (
    [
      'manage_data',
      'bump_sequence',
      'begin_sponsoring_future_reserves',
      'end_sponsoring_future_reserves',
      'revoke_sponsorship',
      'extend_footprint_ttl',
      'restore_footprint',
    ].includes(entry.operationType)
  )
    return true;
  if (entry.kind === 'trust-authorization' || entry.kind === 'trust-flags') {
    return entry.sourceAccount !== accountAddress && entry.trustor !== accountAddress;
  }
  return false;
}

export function isDustHistory(entry: HistoryEntry): boolean {
  if (entry.successful !== true || (entry.kind !== 'payment' && entry.kind !== 'path-payment')) return false;
  // Only actual incoming/self destination legs are known receipts; failed attempts have no applied money.
  if (entry.direction !== 'incoming' && entry.direction !== 'self') return false;
  const asset = entry.kind === 'payment' ? entry.asset : entry.destinationAsset;
  const amount = entry.kind === 'payment' ? entry.amount : entry.destinationAmount;
  if (asset.kind !== 'native' || !isPathAmount(amount)) return false;
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, '0')) <= 1_000_000n;
}
