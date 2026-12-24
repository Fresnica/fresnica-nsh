// Port of Fresnica Mobile dd4227b7; platform imports adapted only.
import type {StellarPaymentMemo} from '../ref/stellarTypes';
const MAX_TEXT_MEMO_BYTES=28, MAX_MEMO_ID=(1n<<64n)-1n;
function utf8ByteLength(value:string):number{
  let bytes=0;for(const char of value){const code=char.codePointAt(0)!;bytes+=code<128?1:code<2048?2:code<65536?3:4;}return bytes;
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

export function validateContactMemo(memo: unknown): StellarPaymentMemo | undefined {
  if (memo === undefined) return undefined;
  if (
    memo === null ||
    typeof memo !== 'object' ||
    !('type' in memo) ||
    !('value' in memo) ||
    typeof memo.value !== 'string' ||
    (memo.type !== 'text' && memo.type !== 'id' && memo.type !== 'hash' && memo.type !== 'return')
  ) {
    throw new Error('contact-memo-invalid');
  }
  const normalized = validatePaymentMemo({ type: memo.type, value: memo.value });
  if (!normalized) throw new Error('contact-memo-invalid');
  return normalized;
}
