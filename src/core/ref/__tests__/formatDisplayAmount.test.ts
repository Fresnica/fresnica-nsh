// Verbatim unit test migrated from ref-mobile/src/ui/__tests__/formatDisplayAmount.test.ts
import "nsh/test";
import { afterEach, beforeEach, describe, expect, it, jest, test } from "./jestShim";
import { stripAmountPadding } from '../formatDisplayAmount';

it.each([
  ['1000000', '1000000'], ['-1020.0300400', '-1020.03004'], ['+1.0000000', '+1'],
  ['0.0000001', '0.0000001'], ['0.0000000', '0'], ['9007199254740993.1234500', '9007199254740993.12345'],
  ['1/30', '1/30'], ['https://example.test/v1.0', 'https://example.test/v1.0'], ['—', '—'],
])('removes padding without regrouping, rounding or rewriting non-amounts: %s', (raw, display) => {
  expect(stripAmountPadding(raw)).toBe(display);
});
