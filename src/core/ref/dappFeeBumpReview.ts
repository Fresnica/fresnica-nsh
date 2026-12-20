import { amount, assetKey, lineFor, nativeAvailable, stroops } from './classicAmounts';
import type { StellarAccountState, StellarLedgerParameters, StellarPaymentAsset } from './stellarTypes';
import type { DappPathAsset, DappTransactionIntent } from './dappTransactionIntent';

export type DappFeeBumpDebit = Readonly<{ asset: DappPathAsset; amount: string }>;

export type DappFeeBumpReview = Readonly<{
  feePayer: string;
  maxOuterFeeStroops: string;
  maxOuterFeeXlm: string;
  outerHash: string;
  inner: DappTransactionIntent;
  innerSignatureCount: 1;
  innerDebitCaps: readonly DappFeeBumpDebit[];
}>;

function ledgerAsset(asset: DappPathAsset): StellarPaymentAsset {
  return asset.issuer ? { kind: 'credit', code: asset.code, issuer: asset.issuer } : { kind: 'native' };
}

// The caps deliberately never count another inner credit as available to cover a later debit.
export function readDappFeeBumpDebitCaps(inner: DappTransactionIntent): readonly DappFeeBumpDebit[] | undefined {
  const totals = new Map<string, { asset: DappPathAsset; quantity: bigint }>();
  for (const operation of inner.operations) {
    const source =
      operation.type === 'payment'
        ? {
            amount: operation.amount,
            asset: Object.freeze({ code: operation.assetCode, issuer: operation.assetIssuer }),
          }
        : 'sendAsset' in operation
          ? { amount: operation.sendAmount, asset: operation.sendAsset }
          : undefined;
    if (!source) return undefined;
    const key = assetKey(ledgerAsset(source.asset));
    totals.set(key, { asset: source.asset, quantity: (totals.get(key)?.quantity ?? 0n) + stroops(source.amount) });
  }
  return Object.freeze(
    [...totals.values()].map(({ asset, quantity }) => Object.freeze({ asset, amount: amount(quantity) })),
  );
}

// Candidate economic preflight, not a proof that the signed inner transaction will settle.
// Reads must be fresh and provided by the selected network's read port.
export function feeBumpDebitBoundsPass(
  review: DappFeeBumpReview,
  payer: StellarAccountState,
  innerSource: StellarAccountState,
  ledger: StellarLedgerParameters,
): boolean {
  try {
    if (
      payer.address !== review.feePayer ||
      innerSource.address !== review.inner.source ||
      !Number.isSafeInteger(ledger.baseFeeStroops) ||
      !Number.isSafeInteger(ledger.baseReserveStroops) ||
      ledger.baseFeeStroops <= 0 ||
      ledger.baseReserveStroops <= 0
    )
      return false;
    const fee = BigInt(review.maxOuterFeeStroops);
    if (fee < BigInt(ledger.baseFeeStroops) * BigInt(review.inner.operations.length + 1)) return false;
    const payerAvailable = nativeAvailable(payer, ledger, fee);
    // An equal payer and inner source must use one account snapshot, never two independent budgets.
    const inner = payer.address === innerSource.address ? payer : innerSource;
    const innerAvailable = payer === inner ? payerAvailable : nativeAvailable(inner, ledger, 0n);
    return review.innerDebitCaps.every(cap => {
      const asset = ledgerAsset(cap.asset);
      const maximum = stroops(cap.amount);
      if (asset.kind === 'native') return maximum <= innerAvailable;
      if (asset.issuer === inner.address) return false; // No issuer-mint/burn scope in this candidate.
      const line = lineFor(inner, asset);
      return (
        line?.kind === 'credit' &&
        line.isAuthorized &&
        maximum <= stroops(line.balance) - stroops(line.sellingLiabilities)
      );
    });
  } catch {
    return false;
  }
}
