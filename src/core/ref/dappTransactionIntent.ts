import type { Offer } from './marketsTypes';

export type DappPaymentIntent = Readonly<{
  type: 'payment';
  source: string;
  destination: string;
  amount: string;
  assetCode: string;
  assetIssuer?: string;
}>;

export type DappSorobanIntent = Readonly<{
  type:
    | 'soroban-transfer'
    | 'soroban-supply-collateral'
    | 'soroban-withdraw-collateral'
    | 'soroban-borrow'
    | 'soroban-repay'
    | 'soroban-supply'
    | 'soroban-withdraw';
  contract: string;
  destination: string;
  amount: string;
  assetCode: string;
  assetIssuer?: string;
  blendAuthorization?: Readonly<{
    account: string;
    assetContract: string;
    requestType: number;
    transfersXlmToPool: boolean;
  }>;
}>;

export type DappBlendIntent = DappSorobanIntent &
  Readonly<{
    type: Exclude<DappSorobanIntent['type'], 'soroban-transfer'>;
    blendAuthorization: NonNullable<DappSorobanIntent['blendAuthorization']>;
  }>;

export type DappPathAsset = Readonly<{ code: string; issuer?: string }>;

export type DappPathPaymentIntent = Readonly<{
  type: 'path-payment-strict-send' | 'path-payment-strict-receive';
  destination: string;
  sendAsset: DappPathAsset;
  destinationAsset: DappPathAsset;
  sendAmount: string;
  destinationAmount: string;
  path: readonly DappPathAsset[];
}>;

export type DappOfferIntent = Readonly<{
  type: 'create-offer' | 'update-offer' | 'cancel-offer';
  offerId?: string;
  side: 'buy' | 'sell';
  passive?: true;
  buying: DappPathAsset;
  selling: DappPathAsset;
  amount: string;
  price: Readonly<{ n: number; d: number }>;
}>;

export type DappPoolIntent = Readonly<{
  poolId: string;
  assets?: readonly [DappPathAsset, DappPathAsset];
}> &
  (
    | Readonly<{ type: 'pool-deposit'; maxA: string; maxB: string; minPrice: string; maxPrice: string }>
    | Readonly<{ type: 'pool-withdraw'; shares: string; minA: string; minB: string }>
    | Readonly<{
        type: 'pool-trustline';
        removing: boolean;
        limit: string;
        assets: readonly [DappPathAsset, DappPathAsset];
      }>
  );

export type DappClaimIntent = Readonly<{
  type: 'claim-balance';
  balanceId: string;
  credit?: Readonly<{ amount: string; asset: DappPathAsset }>;
}>;

export type DappOperationIntent =
  | DappPaymentIntent
  | DappPathPaymentIntent
  | DappOfferIntent
  | DappSorobanIntent
  | DappPoolIntent
  | DappClaimIntent
  | Readonly<{
      type: 'create-claimable-balance';
      amount: string;
      asset: DappPathAsset;
      claimants: readonly string[];
      // The sender may reclaim only if the balance remains unclaimed after the exclusive cutoff.
      refundWindow?: Readonly<{ recipient: string; refundAccount: string; cutoffUtc: string }>;
      reserveXlm?: string;
    }>
  | Readonly<{ type: 'manage-data'; name: string; valueHex: string | null }>
  | Readonly<{ type: 'bump-sequence'; nextSequence: string }>
  | Readonly<{ type: 'create-account'; destination: string; amount: string; assetCode: 'XLM'; assetIssuer?: never }>
  | Readonly<{ type: 'change-trust'; assetCode: string; assetIssuer: string; limit: string }>
  | Readonly<{ type: 'remove-trust'; assetCode: string; assetIssuer: string; limit: string }>;

export type DappClassicCombinationReview = Readonly<
  { maxDebitedXlm: string } & (
    | { kind: 'account-funding'; fundingReservePerAccountXlm: string }
    | { kind: 'new-trustline-swap'; lockedReserveXlm: string; issuerCanClawBack: boolean }
    | { kind: 'order-cancel-batch'; canceledOffers: readonly Offer[]; latestLedger: number }
  )
>;

export type DappMemoCheck = Readonly<{
  required: readonly string[];
  unchecked: readonly string[];
}>;

export type DappTransactionIntent = Readonly<{
  hash: string;
  source: string;
  sequence: string;
  fee: string;
  memo: string | null;
  memoType?: 'id' | 'hash' | 'return';
  memoCheck?: DappMemoCheck;
  reviewedOffer?: Offer;
  classicCombination?: DappClassicCombinationReview;
  timeBounds?: Readonly<{ minTime: string; maxTime: string }>;
  operations: readonly DappOperationIntent[];
}>;

export function isDappOfferIntent(op: DappOperationIntent): op is DappOfferIntent {
  return op.type === 'create-offer' || op.type === 'update-offer' || op.type === 'cancel-offer';
}

export function dappTransactionReviewExpiryMs(intent: DappTransactionIntent): number | undefined {
  const maxTime = Number(intent.timeBounds?.maxTime);
  const deadline = maxTime * 1000;
  // Stellar uses zero for no upper bound. Values outside the safe millisecond
  // range are farther in the future than a device wall clock can represent.
  return maxTime > 0 && Number.isSafeInteger(deadline) ? deadline : undefined;
}
