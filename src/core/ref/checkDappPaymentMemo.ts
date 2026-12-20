import type { StellarAccountStateResult } from './stellarTypes';
import type { DappMemoCheck, DappTransactionIntent } from './dappTransactionIntent';

export type LoadDappMemoAccount = (address: string) => Promise<StellarAccountStateResult>;

const MEMO_LOOKUP_TIMEOUT_MS = 4_000;

async function readMemoRequirement(destination: string, loadAccount: LoadDappMemoAccount) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const state = await Promise.race([
      loadAccount(destination),
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), MEMO_LOOKUP_TIMEOUT_MS);
      }),
    ]);
    if (state?.status === 'inactive' && state.address === destination) return 'clear';
    if (state?.status === 'active' && state.account.address === destination) {
      return state.account.memoRequired ? 'required' : 'clear';
    }
  } catch {
    // An unavailable Horizon response does not prove that a memo is unnecessary.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  return 'unchecked';
}

export async function checkDappPaymentMemo(
  intent: DappTransactionIntent,
  loadAccount: LoadDappMemoAccount,
): Promise<DappMemoCheck | undefined> {
  // SEP-29 requires a present memo, not a particular type. The parser
  // validates typed values; the existing blank-text guard still applies.
  if (intent.memo?.trim()) return undefined;
  const destinations = new Set<string>();
  for (const operation of intent.operations) {
    if (
      (operation.type === 'payment' ||
        operation.type === 'path-payment-strict-send' ||
        operation.type === 'path-payment-strict-receive') &&
      operation.destination.startsWith('G')
    ) {
      destinations.add(operation.destination);
    }
  }
  const required: string[] = [];
  const unchecked: string[] = [];
  const results = await Promise.all(
    [...destinations].map(async destination => ({
      destination,
      status: await readMemoRequirement(destination, loadAccount),
    })),
  );
  for (const { destination, status } of results) {
    if (status === 'required') required.push(destination);
    if (status === 'unchecked') unchecked.push(destination);
  }
  return required.length || unchecked.length ? { required, unchecked } : undefined;
}
