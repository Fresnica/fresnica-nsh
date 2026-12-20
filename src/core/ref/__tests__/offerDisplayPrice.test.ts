// Verbatim unit test migrated from ref-mobile/src/features/markets/__tests__/offerDisplayPrice.test.ts
import "nsh/test";
import { afterEach, beforeEach, describe, expect, it, jest, test } from "./jestShim";
import { offerDisplayPrice } from '../offerDisplayPrice';

it('marks exact quotes and rounds only the displayed unit price', () => {
  expect(offerDisplayPrice({ n: 5, d: 2 }, 'XLM', 'USDC')).toBe('1 XLM = 2.5 USDC');
  expect(offerDisplayPrice({ n: 1, d: 3 }, 'XLM', 'USDC')).toBe('1 XLM ≈ 0.333333333 USDC');
  expect(offerDisplayPrice({ n: 1, d: 2147483647 }, 'XLM', 'USDC')).toMatch(/^1 XLM ≈ 0\.0+[1-9]\d* USDC$/);
  expect(offerDisplayPrice({ n: 1, d: 2 }, 'XLM', 'USDC', text => text.replace('.', ',')))
    .toBe('1 XLM = 0,5 USDC');
});
