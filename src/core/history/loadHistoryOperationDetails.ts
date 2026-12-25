// Port of Fresnica Mobile dd4227b7; platform imports adapted only.
import { enrichClaimableRecords, seedCachedClaimableProof } from './claimableEffects';
import { mapFailedHistory } from './failedHistory';
import { isClassicControlType, classicControlAssociated } from './classicControlHistory';
import { contractAssociated } from './contractHistory';
import { isMaintenanceType } from './maintenanceHistory';
import { isTrustSponsorshipType, trustSponsorshipAssociated } from './trustSponsorshipHistory';
import { isClaimableClawbackType, claimableClawbackAssociated } from './claimableClawbackHistory';
import { isOfferType, isPoolType } from './offerPoolHistory';
import type { AccountRecord } from '../ledgerRead/platformTypes';
import type { HistoryOperationRecord } from './HistoryGateway';
import { mapHistoryEntry } from './loadHistoryPage';
import type { HistoryDependencies } from './loadHistoryPage';
import type { HistoryEntry } from '../ref/historyTypes';

export type HistoryOperationDetails =
  | Readonly<{ status: 'ready'; entry: HistoryEntry }>
  | Readonly<{ status: 'not-found' }>
  | Readonly<{ status: 'not-associated' }>
  | Readonly<{ status: 'unsupported-account' }>;

export async function loadHistoryOperationDetails(
  dependencies: HistoryDependencies,
  account: AccountRecord,
  operationIdInput: string,
): Promise<HistoryOperationDetails> {
  if (account.networkId !== dependencies.networkId) {
    throw new Error('history-network-mismatch');
  }
  if (account.identityKind !== 'classic') {
    return { status: 'unsupported-account' };
  }

  const operationId = operationIdInput.trim();
  if (!operationId) {
    throw new Error('invalid-history-operation-id');
  }

  const assertCurrent = dependencies.gateway.captureHistoryReadLease?.(account.address);
  const result = await dependencies.gateway.loadOperation({ operationId, accountAddress: account.address });
  if (result.status === 'not-found') {
    return { status: 'not-found' };
  }
  if (result.record.id !== operationId) {
    throw new Error('history-operation-id-mismatch');
  }
  if (!isOperationAssociatedWithAccount(result.record, account.address)) {
    return { status: 'not-associated' };
  }

  const records = await enrichClaimableRecords(dependencies.gateway, seedCachedClaimableProof(dependencies, [result.record], account.address), account.address);
  assertCurrent?.();
  return {
    status: 'ready',
    entry: mapHistoryEntry(records[0], account.address),
  };
}

function isOperationAssociatedWithAccount(record: HistoryOperationRecord, address: string): boolean {
  if (record.successful === false) return !!mapFailedHistory(record, address, { id: record.id, pagingToken: record.pagingToken, operationType: record.type, occurredAt: record.occurredAt, transactionHash: record.transactionHash, sourceAccount: record.sourceAccount });
  if (isClassicControlType(record.type)) return classicControlAssociated(record, address);
  if (isTrustSponsorshipType(record.type)) return trustSponsorshipAssociated(record, address);
  if (isMaintenanceType(record.type)) return record.sourceAccount === address;
  if (record.type === 'invoke_host_function') return contractAssociated(record, address);
  if (isClaimableClawbackType(record.type)) return claimableClawbackAssociated(record, address);
  if (isOfferType(record.type) || isPoolType(record.type)) return record.sourceAccount === address;
  if (
    [record.sourceAccount, record.from, record.to, record.funder, record.account].some(
      candidate => candidate === address,
    )
  ) {
    return true;
  }

  if (record.type !== 'change_trust') {
    return false;
  }

  const issuer = record.asset?.kind === 'credit' ? record.asset.issuer : undefined;
  return [record.trustor, record.trustee, issuer].some(candidate => candidate === address);
}
