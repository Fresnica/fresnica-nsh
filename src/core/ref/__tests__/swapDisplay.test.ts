// Verbatim unit test migrated from ref-mobile/src/features/swap/__tests__/swapDisplay.test.ts
import "nsh/test";
import { afterEach, beforeEach, describe, expect, it, jest, test } from "./jestShim";
import type { StellarPaymentAsset } from '../stellarTypes';
import { formatSwapFee, swapQuoteRate, swapRouteLabels } from '../swapDisplay';

it('uses exact decimal math for the displayed quote rate and XLM fees only', () => {
  expect(swapQuoteRate('2', '3')).toBe('1.5');
  expect(swapQuoteRate('3', '1')).toBe('0.3333333');
  expect(swapQuoteRate('0', '1')).toBeUndefined();
  expect(swapQuoteRate('100', '0.0000001')).toBeUndefined();
  expect(formatSwapFee('100')).toBe('0.00001 XLM');
  expect(formatSwapFee('1')).toBe('0.0000001 XLM');
});


it('distinguishes native XLM from issued XLM but keeps repeated identical assets concise', () => {
  const native = { kind: 'native' } as const;
  const issuer = 'GABC' + 'A'.repeat(48) + 'DEFG';
  const usd = { kind: 'credit', code: 'USD', issuer: 'GISSUER' } as const;
  const route = (path: StellarPaymentAsset[]) => ({ path, request: { sourceAsset: native, destinationAsset: usd } });
  const direct = route([]);
  expect(swapRouteLabels([direct, direct])).toEqual(['XLM → USD', 'XLM → USD']);
  expect(swapRouteLabels([direct, route([{ kind: 'credit', code: 'XLM', issuer }])]))
    .toEqual(['XLM → USD', 'XLM → XLM · GABC...DEFG → USD']);
});
