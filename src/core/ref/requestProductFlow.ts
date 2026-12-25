// Original dd4227b7 Request product pure policies, projected from the already
// verified, scoped NSH ledger account result rather than another Horizon read.
import type { AccountRecord } from '../ledgerRead/platformTypes';
import type { NetworkContext } from './requestUri';
import {buildRequestUri} from './requestUri';
import type {StellarPaymentAsset,StellarPaymentMemo,StellarTrustlineBalance,StellarAccountStateResult} from './stellarTypes';
type RequestProductDependencies={gateway:{isClassicAccountAddress(address:string):boolean};network:NetworkContext};
export type RequestDraft=Readonly<{amount?:string;asset:StellarPaymentAsset;memo?:StellarPaymentMemo;message?:string}>;
const NATIVE_ASSET: StellarPaymentAsset = Object.freeze({ kind: 'native' });

export function requestAvailableForAccount(account: AccountRecord, networkId: string): boolean {
  return account.networkId === networkId && account.identityKind === 'classic' && !account.hidden;
}

export function receiveAssetChoices(
  account: AccountRecord,
  networkId:string,
  result:StellarAccountStateResult,
): readonly StellarPaymentAsset[] {
  assertRequestAccount(account, networkId);

  if (result.status === 'inactive') {
    if (result.address !== account.address) {
      throw new Error('request-account-state-mismatch');
    }
    return [NATIVE_ASSET];
  }

  if (result.account.address !== account.address) {
    throw new Error('request-account-state-mismatch');
  }

  return [
    NATIVE_ASSET,
    ...result.account.balances
      .filter((balance): balance is StellarTrustlineBalance => balance.kind === 'credit')
      .filter(isReceivableTrustline)
      .map(balance => Object.freeze({ kind: 'credit' as const, code: balance.code, issuer: balance.issuer })),
  ];
}

export function buildRequestDraftUri(
  dependencies: Pick<RequestProductDependencies, 'gateway' | 'network'>,
  account: AccountRecord,
  draft: RequestDraft,
  receivableAssets: readonly StellarPaymentAsset[],
): string {
  assertRequestAccount(account, dependencies.network.id);
  if (!receivableAssets.some(asset => requestAssetKey(asset) === requestAssetKey(draft.asset))) {
    throw new Error('request-asset-not-receivable');
  }
  return buildRequestUri(
    { isClassicAccountAddress: address => dependencies.gateway.isClassicAccountAddress(address) },
    {
      destination: account.address,
      asset: draft.asset,
      ...(draft.amount === undefined ? {} : { amount: draft.amount }),
      ...(draft.memo === undefined ? {} : { memo: draft.memo }),
      ...(draft.message === undefined ? {} : { message: draft.message }),
      network: dependencies.network,
    },
  );
}

export function requestAssetKey(asset: StellarPaymentAsset): string {
  return asset.kind === 'native' ? 'XLM' : `${asset.code}:${asset.issuer}`;
}

function assertRequestAccount(account: AccountRecord, networkId: string): void {
  if (!requestAvailableForAccount(account, networkId)) {
    throw new Error(account.networkId === networkId ? 'request-requires-classic-account' : 'request-network-mismatch');
  }
}

function isReceivableTrustline(trustline: StellarTrustlineBalance): boolean {
  if (!trustline.isAuthorized || trustline.limit === undefined) {
    return false;
  }

  try {
    const committed = parseStroops(trustline.balance) + parseStroops(trustline.buyingLiabilities);
    return parseStroops(trustline.limit) > committed;
  } catch {
    return false;
  }
}

function parseStroops(value: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(value.trim());
  if (!match) {
    throw new Error('request-invalid-ledger-amount');
  }
  const fraction = (match[2] ?? '').padEnd(7, '0');
  return BigInt(match[1]) * 10_000_000n + BigInt(fraction || '0');
}
