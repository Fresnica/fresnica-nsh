// Port of Fresnica Mobile dd4227b7; platform imports adapted only.
import { normalizeHistoryRecipientMemo } from './historyRecipientMemo';
import type { HistoryCacheRepository } from './HistoryCacheRepository';
import { enrichClaimableRecords, seedCachedClaimableProof } from './claimableEffects';
import { mapFailedHistory } from './failedHistory';
import { mapClassicControl } from './classicControlHistory';
import { mapContract } from './contractHistory';
import { mapMaintenance } from './maintenanceHistory';
import { mapTrustSponsorship } from './trustSponsorshipHistory';
import { mapClaimableClawback } from './claimableClawbackHistory';
import { mapOfferPool } from './offerPoolHistory';
import { mapPathPayment } from './pathPaymentHistory';
import type { AccountRecord } from '../ledgerRead/platformTypes';
import type { HistoryGatewayPort, HistoryOperationRecord } from './HistoryGateway';
import type {
  HistoryAsset,
  HistoryChangeTrustEntry,
  HistoryCreateAccountEntry,
  HistoryCreditAsset,
  HistoryDirection,
  HistoryEntry,
  HistoryEntryBase,
  HistoryPage,
  HistoryParticipant,
  HistoryPaymentEntry,
  HistoryUnsupportedEntry,
} from '../ref/historyTypes';

export type HistoryDependencies = Readonly<{
  cache?: Pick<HistoryCacheRepository, 'getSnapshot'>;
  gateway: HistoryGatewayPort;
  networkId: string;
}>;

export const DEFAULT_HISTORY_PAGE_SIZE = 15;

export async function loadHistoryPage(
  dependencies: HistoryDependencies,
  account: AccountRecord,
  input?: Readonly<{ cursor?: string; limit?: number }>,
): Promise<HistoryPage> {
  if (account.networkId !== dependencies.networkId) {
    throw new Error('history-network-mismatch');
  }
  if (account.identityKind !== 'classic') {
    return { status: 'unsupported-account' };
  }

  const assertCurrent = dependencies.gateway.captureHistoryReadLease?.(account.address);
  const page = await dependencies.gateway.loadAccountOperations({
    address: account.address,
    ...(input?.cursor === undefined ? {} : { cursor: input.cursor }),
    limit: input?.limit ?? DEFAULT_HISTORY_PAGE_SIZE,
  });

  if (page.status === 'inactive') {
    return { status: 'inactive' };
  }

  const records = await enrichClaimableRecords(
    dependencies.gateway,
    seedCachedClaimableProof(dependencies, page.records, account.address),
    account.address,
  );
  assertCurrent?.();
  return {
    status: 'active',
    entries: records.map(record => mapHistoryEntry(record, account.address)),
    ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
  };
}

export function mapHistoryEntry(record: HistoryOperationRecord, accountAddress: string): HistoryEntry {
  const base = mapBase(record);
  if (record.outcomeUnknown === true) return unsupportedShape(base);
  if (record.successful === false) return mapFailedHistory(record, accountAddress, base) ?? unsupportedShape(base);

  switch (record.type) {
    case 'allow_trust':
    case 'set_trust_line_flags':
    case 'begin_sponsoring_future_reserves':
    case 'end_sponsoring_future_reserves':
      return mapTrustSponsorship(record, accountAddress, base) ?? unsupportedShape(base);
    case 'account_merge':
    case 'set_options':
    case 'revoke_sponsorship':
    case 'inflation':
      return mapClassicControl(record, accountAddress, base) ?? unsupportedShape(base);
    case 'extend_footprint_ttl':
    case 'restore_footprint':
    case 'manage_data':
    case 'bump_sequence':
      return mapMaintenance(record, accountAddress, base) ?? unsupportedShape(base);
    case 'invoke_host_function':
      return mapContract(record, accountAddress, base) ?? unsupportedShape(base);
    case 'create_claimable_balance':
    case 'claim_claimable_balance':
    case 'clawback':
    case 'clawback_claimable_balance':
      return mapClaimableClawback(record, accountAddress, base) ?? unsupportedShape(base);
    case 'manage_buy_offer':
    case 'manage_sell_offer':
    case 'create_passive_sell_offer':
    case 'liquidity_pool_deposit':
    case 'liquidity_pool_withdraw':
      return mapOfferPool(record, accountAddress, base) ?? unsupportedShape(base);
    case 'path_payment_strict_send':
    case 'path_payment_strict_receive':
      return mapPathPayment(record, accountAddress, base) ?? unsupportedShape(base);
    case 'payment':
      return mapPayment(record, accountAddress, base);
    case 'create_account':
      return mapCreateAccount(record, accountAddress, base);
    case 'change_trust':
      return mapChangeTrust(record, base);
    default:
      return Object.freeze({
        ...base,
        kind: 'unsupported',
        reason: 'operation-type',
      } as HistoryUnsupportedEntry);
  }
}

function mapBase(record: HistoryOperationRecord): HistoryEntryBase {
  const id = nonEmpty(record.id) ?? nonEmpty(record.pagingToken);
  const pagingToken = nonEmpty(record.pagingToken);
  const operationType = nonEmpty(record.type);
  const occurredAt = nonEmpty(record.occurredAt);
  const transactionHash = nonEmpty(record.transactionHash);
  const sourceAccount = nonEmpty(record.sourceAccount);

  if (
    !id ||
    !pagingToken ||
    !operationType ||
    !occurredAt ||
    !transactionHash ||
    !sourceAccount ||
    !Number.isFinite(Date.parse(occurredAt))
  ) {
    throw new Error('invalid-history-operation-common-fields');
  }

  return Object.freeze({
    id,
    pagingToken,
    operationType,
    occurredAt,
    transactionHash,
    sourceAccount,
    ...(record.recipientMemo ? { recipientMemo: normalizeHistoryRecipientMemo(record.recipientMemo) } : {}),
    ...(typeof record.successful === 'boolean' ? { successful: record.successful } : {}),
  });
}

function mapPayment(record: HistoryOperationRecord, accountAddress: string, base: HistoryEntryBase): HistoryEntry {
  const sender = nonEmpty(record.from) ?? base.sourceAccount;
  const recipientBase = nonEmpty(record.to);
  const recipientDisplay = nonEmpty(record.toMuxed) ?? recipientBase;
  const amount = nonEmpty(record.amount);
  const asset = mapAsset(record);

  if (!sender || !recipientBase || !recipientDisplay || !amount || !asset) {
    return unsupportedShape(base);
  }

  return Object.freeze({
    ...base,
    kind: 'payment',
    direction: paymentDirection(accountAddress, sender, recipientBase),
    amount,
    asset: Object.freeze(asset),
    counterparty:
      sender === accountAddress && recipientBase === accountAddress
        ? recipientDisplay
        : sender === accountAddress
          ? recipientDisplay
          : sender,
    participants: participantPair(
      participant('sender', sender),
      participant('recipient', recipientDisplay, recipientDisplay === recipientBase ? undefined : recipientBase),
    ),
  } as HistoryPaymentEntry);
}

function mapCreateAccount(
  record: HistoryOperationRecord,
  accountAddress: string,
  base: HistoryEntryBase,
): HistoryEntry {
  const funder = nonEmpty(record.funder) ?? base.sourceAccount;
  const createdAccount = nonEmpty(record.account);
  const startingBalance = nonEmpty(record.startingBalance);
  if (!funder || !createdAccount || !startingBalance) {
    return unsupportedShape(base);
  }

  return Object.freeze({
    ...base,
    kind: 'create-account',
    direction: flowDirection(accountAddress, funder, createdAccount),
    startingBalance,
    counterparty: funder === accountAddress ? createdAccount : funder,
    participants: participantPair(participant('funder', funder), participant('created-account', createdAccount)),
  } as HistoryCreateAccountEntry);
}

function mapChangeTrust(record: HistoryOperationRecord, base: HistoryEntryBase): HistoryEntry {
  const trustor = nonEmpty(record.trustor);
  const trustee = nonEmpty(record.trustee);
  const limit = nonEmpty(record.limit);
  const asset = mapCreditAsset(record);

  if (
    !trustor ||
    trustor !== base.sourceAccount ||
    !limit ||
    !asset ||
    (trustee !== undefined && trustee !== asset.issuer)
  ) {
    return unsupportedShape(base);
  }

  return Object.freeze({
    ...base,
    kind: 'change-trust',
    asset: Object.freeze(asset),
    limit,
    participants: participantPair(participant('trustor', trustor), participant('issuer', asset.issuer)),
  } as HistoryChangeTrustEntry);
}

function mapAsset(record: HistoryOperationRecord): HistoryAsset | undefined {
  if (record.asset?.kind === 'native') {
    return { kind: 'native', code: 'XLM' };
  }

  if (record.asset?.kind === 'credit' && nonEmpty(record.asset.code) && nonEmpty(record.asset.issuer)) {
    return {
      kind: 'credit',
      code: record.asset.code!,
      issuer: record.asset.issuer!,
    };
  }

  return undefined;
}

function mapCreditAsset(record: HistoryOperationRecord): HistoryCreditAsset | undefined {
  const asset = mapAsset(record);
  return asset?.kind === 'credit' ? asset : undefined;
}

function participant(role: HistoryParticipant['role'], identity: string, baseAccount?: string): HistoryParticipant {
  return Object.freeze({
    role,
    identity,
    ...(baseAccount === undefined ? {} : { baseAccount }),
  });
}

function participantPair(
  first: HistoryParticipant,
  second: HistoryParticipant,
): readonly [HistoryParticipant, HistoryParticipant] {
  return Object.freeze([first, second]) as readonly [HistoryParticipant, HistoryParticipant];
}

function paymentDirection(accountAddress: string, sender: string, recipientBase: string): HistoryDirection {
  return flowDirection(accountAddress, sender, recipientBase);
}

function flowDirection(accountAddress: string, source: string, destination: string): HistoryDirection {
  const fromSelf = source === accountAddress;
  const toSelf = destination === accountAddress;
  if (fromSelf && toSelf) {
    return 'self';
  }
  if (fromSelf) {
    return 'outgoing';
  }
  if (toSelf) {
    return 'incoming';
  }
  return 'neutral';
}

function unsupportedShape(base: HistoryEntryBase): HistoryUnsupportedEntry {
  const safeBase = { ...base };
  delete safeBase.recipientMemo;
  return Object.freeze({
    ...safeBase,
    kind: 'unsupported',
    reason: 'operation-shape',
  });
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
