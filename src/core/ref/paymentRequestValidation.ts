// Exact pure payment validators from original dd4227b7 preparePayment.ts.
import type {StellarPaymentAsset as PaymentReviewAsset,StellarPaymentMemo} from './stellarTypes';
const MAX_STELLAR_AMOUNT_STROOPS = 9_223_372_036_854_775_807n;
const MAX_TEXT_MEMO_BYTES = 28;
const MAX_MEMO_ID = 18_446_744_073_709_551_615n;
export function validateClassicDestination(
  value: string,
  isClassicAccountAddress: (address: string) => boolean,
): string {
  const destination = value.trim();
  if (!isClassicAccountAddress(destination)) {
    throw new Error('invalid-stellar-destination');
  }
  return destination;
}

export function validatePaymentAmount(value: string): string {
  const amount = value.trim();
  parsePositiveStroops(amount);
  return amount;
}

export function validatePaymentAsset(
  asset: PaymentReviewAsset,
  isClassicAccountAddress: (address: string) => boolean,
): PaymentReviewAsset {
  if (asset.kind === 'native') {
    return asset;
  }
  if (!/^[A-Za-z0-9]{1,12}$/.test(asset.code)) {
    throw new Error('invalid-stellar-asset-code');
  }
  if (!isClassicAccountAddress(asset.issuer)) {
    throw new Error('invalid-stellar-asset-issuer');
  }
  return asset;
}

export function validatePaymentTextMemo(value: string): string | undefined {
  if (value.length === 0) {
    return undefined;
  }
  if (utf8ByteLength(value) > MAX_TEXT_MEMO_BYTES) {
    throw new Error('payment-memo-too-long');
  }
  return value;
}

export function validatePaymentMemo(memo?: StellarPaymentMemo): StellarPaymentMemo | undefined {
  if (memo === undefined) {
    return undefined;
  }

  switch (memo.type) {
    case 'text': {
      const value = validatePaymentTextMemo(memo.value);
      return value === undefined ? undefined : Object.freeze({ type: 'text', value });
    }
    case 'id': {
      const value = memo.value.trim();
      if (!/^[0-9]+$/.test(value)) {
        throw new Error('payment-memo-id-invalid');
      }
      const canonical = BigInt(value);
      if (canonical > MAX_MEMO_ID) {
        throw new Error('payment-memo-id-invalid');
      }
      return Object.freeze({ type: 'id', value: canonical.toString() });
    }
    case 'hash':
    case 'return': {
      const value = memo.value.trim();
      if (!/^[0-9a-fA-F]{64}$/.test(value)) {
        throw new Error(memo.type === 'return' ? 'payment-memo-return-invalid' : 'payment-memo-hash-invalid');
      }
      return Object.freeze({ type: memo.type, value: value.toLowerCase() });
    }
    default:
      throw new Error('payment-memo-unsupported');
  }
}

function parsePositiveStroops(value: string): bigint {
  const stroops = parseStroops(value);
  if (stroops <= 0n) {
    throw new Error('invalid-stellar-amount');
  }
  return stroops;
}

function parseStroops(value: string): bigint {
  const normalized = value.trim();
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,7}))?$/.exec(normalized);
  if (!match) {
    throw new Error('invalid-stellar-amount');
  }
  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] ?? '').padEnd(7, '0') || '0');
  const stroops = whole * 10_000_000n + fraction;
  if (stroops > MAX_STELLAR_AMOUNT_STROOPS) {
    throw new Error('invalid-stellar-amount');
  }
  return stroops;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return bytes;
}
