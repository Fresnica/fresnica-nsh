// Port of Fresnica Mobile dd4227b7; platform imports adapted only.
import {historyJoinedMemo} from './historyJoinedMemo';
import type {HistoryOperationRecord} from './HistoryGateway';
import type {HorizonOperationLike} from './horizonOperationLike';
export function mapHistoryOperationRecord(input: HorizonOperationLike): HistoryOperationRecord {
  const asset =
    input.type === 'create_claimable_balance'
      ? canonicalHistoryAsset(input.asset)
      : mapHistoryAsset(input.asset_type, input.asset_code, input.asset_issuer);
  const sourceAsset = mapHistoryAsset(input.source_asset_type, input.source_asset_code, input.source_asset_issuer);

  return Object.freeze({
    id: input.id,
    pagingToken: input.paging_token,
    type: input.type,
    occurredAt: input.created_at,
    transactionHash: input.transaction_hash,
    sourceAccount: input.source_account,
    ...(historyJoinedMemo(input) ? { recipientMemo: historyJoinedMemo(input) } : {}),
    ...(typeof input.transaction_successful === 'boolean'
      ? { successful: input.transaction_successful }
      : { outcomeUnknown: true as const }),
    ...(input.claimableEffects===undefined?{}:{claimableEffects:input.claimableEffects}),
    ...mapOfferPoolFields(input),
    ...mapContractFields(input),
    ...mapClassicControlFields(input),
    ...(input.authorize === undefined ? {} : { authorize: input.authorize }),
    ...(input.authorize_to_maintain_liabilities === undefined
      ? {}
      : { authorizeToMaintainLiabilities: input.authorize_to_maintain_liabilities }),
    ...(input.set_flags === undefined ? {} : { setFlags: input.set_flags }),
    ...(input.clear_flags === undefined ? {} : { clearFlags: input.clear_flags }),
    ...(input.sponsored_id === undefined ? {} : { sponsoredId: input.sponsored_id }),
    ...(input.begin_sponsor === undefined ? {} : { beginSponsor: input.begin_sponsor }),
    ...(input.extend_to === undefined ? {} : { extendTo: input.extend_to }),
    ...(input.bump_to === undefined ? {} : { bumpTo: input.bump_to }),
    ...(input.type !== 'manage_data' || input.name === undefined ? {} : { dataName: input.name }),
    ...(input.claimants === undefined ? {} : { claimants: input.claimants }),
    ...(input.claimant === undefined ? {} : { claimant: input.claimant }),
    ...(input.balance_id === undefined ? {} : { balanceId: input.balance_id }),
    ...(typeof input.source_amount === 'string' ? { sourceAmount: input.source_amount } : {}),
    ...(sourceAsset === undefined ? {} : { sourceAsset }),
    ...(input.from_muxed === undefined ? {} : { fromMuxed: input.from_muxed }),
    ...(input.from === undefined ? {} : { from: input.from }),
    ...(input.to === undefined ? {} : { to: input.to }),
    ...(input.to_muxed === undefined ? {} : { toMuxed: input.to_muxed }),
    ...(input.amount === undefined ? {} : { amount: input.amount }),
    ...(asset === undefined ? {} : { asset: Object.freeze(asset) }),
    ...(input.funder === undefined ? {} : { funder: input.funder }),
    ...(input.account === undefined ? {} : { account: input.account }),
    ...(input.starting_balance === undefined ? {} : { startingBalance: input.starting_balance }),
    ...(input.trustor === undefined ? {} : { trustor: input.trustor }),
    ...(input.trustee === undefined ? {} : { trustee: input.trustee }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  });
}

function mapContractFields(input: HorizonOperationLike): Partial<HistoryOperationRecord> {
  if (input.type !== 'invoke_host_function') return {};
  // Native decodes canonical XDR and supplies the validated contract identity; no JS SDK dependency.
  const contractId=typeof input.decodedContractId==='string'&&/^C[A-Z2-7]{55}$/.test(input.decodedContractId)?input.decodedContractId:undefined;
  const functionName=contractId&&typeof input.decodedFunctionName==='string'?input.decodedFunctionName:undefined;
  const raw = input.asset_balance_changes;
  const events =
    Array.isArray(raw) && raw.length <= 128
      ? raw.map(value => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
          const event = value as Record<string, unknown>;
          return {
            type: event.type,
            amount: event.amount,
            asset: mapHistoryAsset(event.asset_type, event.asset_code, event.asset_issuer),
            ...(event.from === undefined ? {} : { from: event.from }),
            ...(event.to === undefined ? {} : { to: event.to }),
            ...(event.destination_muxed_id === undefined ? {} : { destinationMuxedId: event.destination_muxed_id }),
          };
        })
      : raw;
  return {
    hostFunction: input.function,
    ...(['HostFunctionTypeHostFunctionTypeCreateContract', 'HostFunctionTypeHostFunctionTypeCreateContractV2'].some(
      kind => kind === input.function,
    )
      ? {
          creationOrigin: input.from,
          ...(input.from === 'address' &&
          typeof input.address === 'string' &&
          input.decodedDeployer === input.address
            ? { deployer: input.address }
            : {}),
          ...(input.from === 'asset' ? { creationAsset: canonicalHistoryAsset(input.asset) } : {}),
        }
      : {}),
    ...(contractId === undefined ? {} : { contractId }),
    ...(functionName === undefined ? {} : { functionName }),
    ...(events === undefined ? {} : { assetBalanceChanges: events }),
  };
}

function canonicalHistoryAsset(value: unknown): HistoryOperationRecord['asset'] {
  if (value === 'native') return Object.freeze({ kind: 'native' });
  if (typeof value !== 'string') return undefined;
  const parts = value.split(':');
  return parts.length === 2 ? Object.freeze({ kind: 'credit', code: parts[0], issuer: parts[1] }) : undefined;
}

function mapOfferPoolFields(input: HorizonOperationLike): Partial<HistoryOperationRecord> {
  const buyingAsset = mapHistoryAsset(input.buying_asset_type, input.buying_asset_code, input.buying_asset_issuer);
  const sellingAsset = mapHistoryAsset(input.selling_asset_type, input.selling_asset_code, input.selling_asset_issuer);
  const price = input.price_r;
  const rawReserves = input.type === 'liquidity_pool_deposit' ? input.reserves_deposited : input.reserves_received;
  const shares = input.type === 'liquidity_pool_deposit' ? input.shares_received : input.shares;
  const reserves =
    Array.isArray(rawReserves) && rawReserves.length === 2
      ? rawReserves.map(value => {
          if (!value || typeof value !== 'object') return undefined;
          const leg = value as Record<string, unknown>;
          if (typeof leg.asset !== 'string' || typeof leg.amount !== 'string') return undefined;
          const parts = leg.asset.split(':');
          const asset =
            leg.asset === 'native'
              ? { kind: 'native' as const }
              : parts.length === 2
                ? { kind: 'credit' as const, code: parts[0], issuer: parts[1] }
                : undefined;
          return asset ? Object.freeze({ asset: Object.freeze(asset), amount: leg.amount }) : undefined;
        })
      : undefined;
  return {
    ...(buyingAsset ? { buyingAsset } : {}),
    ...(sellingAsset ? { sellingAsset } : {}),
    ...(input.offer_id === undefined ? {} : { offerId: typeof input.offer_id === 'string' ? input.offer_id : '' }),
    ...(price &&
    typeof price === 'object' &&
    'n' in price &&
    'd' in price &&
    typeof price.n === 'number' &&
    typeof price.d === 'number'
      ? { price: Object.freeze({ n: price.n, d: price.d }) }
      : {}),
    ...(typeof input.liquidity_pool_id === 'string' ? { poolId: input.liquidity_pool_id } : {}),
    ...(reserves && reserves.every((leg): leg is NonNullable<typeof leg> => leg !== undefined)
      ? { reserves: Object.freeze(reserves) }
      : {}),
    ...(typeof shares === 'string' ? { shares } : {}),
  };
}

function mapHistoryAsset(type: unknown, code: unknown, issuer: unknown): HistoryOperationRecord['asset'] {
  if (type === undefined) return undefined;
  if (type === 'native') return Object.freeze({ kind: 'native' });
  if (type === 'credit_alphanum4' || type === 'credit_alphanum12') {
    return Object.freeze({
      kind: 'credit',
      ...(typeof code === 'string' ? { code } : {}),
      ...(typeof issuer === 'string' ? { issuer } : {}),
    });
  }
  return Object.freeze({ kind: 'unsupported' });
}

function mapClassicControlFields(input: HorizonOperationLike): Partial<HistoryOperationRecord> {
  if (!['account_merge', 'set_options', 'revoke_sponsorship', 'inflation'].includes(input.type)) return {};
  const keys = [
    'account',
    'into',
    'inflation_dest',
    'home_domain',
    'master_key_weight',
    'low_threshold',
    'med_threshold',
    'high_threshold',
    'signer_key',
    'signer_weight',
    'set_flags',
    'clear_flags',
    'account_id',
    'claimable_balance_id',
    'data_account_id',
    'data_name',
    'offer_id',
    'trustline_account_id',
    'trustline_asset',
    'trustline_liquidity_pool_id',
    'signer_account_id',
  ] as const;
  return {
    controlParameters: Object.fromEntries(keys.filter(key => input[key] !== undefined).map(key => [key, input[key]])),
  };
}
