import type { BalanceAsset, BalanceLine, BalanceSnapshot } from './balanceTypes';
import { projectCreditBalanceAvailability } from './creditBalanceAvailability';
import { stroops } from './classicAmounts';

export type AssetDetailsSnapshotState =
  | Readonly<{ kind: 'ready'; line: BalanceLine }>
  | Readonly<{ kind: 'inactive' }>
  | Readonly<{ kind: 'unsupported-account' }>
  | Readonly<{ kind: 'missing' }>;

export function resolveAssetDetailsSnapshot(snapshot: BalanceSnapshot, asset: BalanceAsset): AssetDetailsSnapshotState {
  if (snapshot.status === 'inactive') {
    return { kind: 'inactive' };
  }
  if (snapshot.status === 'unsupported-account') {
    return { kind: 'unsupported-account' };
  }

  const line = snapshot.balances.find(candidate => sameBalanceAsset(candidate.asset, asset));
  return line ? { kind: 'ready', line } : { kind: 'missing' };
}

export function sameBalanceAsset(left: BalanceAsset, right: BalanceAsset): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === 'native' && right.kind === 'native') {
    return true;
  }
  return left.kind === 'credit' && right.kind === 'credit' && left.code === right.code && left.issuer === right.issuer;
}

// Display gates only; financial authority stays in the transaction capabilities.
export function canRemoveIssuedBalance(line: BalanceLine): boolean {
  return line.asset.kind === 'credit' && projectCreditBalanceAvailability(line).canRemove;
}

export function canSendBalance(line: BalanceLine): boolean {
  if (line.asset.kind === 'credit') return projectCreditBalanceAvailability(line).canSend;
  try {
    return stroops(line.balance) > 0n;
  } catch {
    return false;
  }
}
