// Verbatim unit test migrated from ref-mobile/src/features/home/__tests__/formatHomeAmount.test.ts
import "nsh/test";
import { afterEach, beforeEach, describe, expect, it, jest, test } from "./jestShim";
import { stripAmountPadding } from '../formatDisplayAmount';
import { formatHomeAmount } from '../formatHomeAmount';

it.each([
  ['0.0000000', '0'],
  ['12.0000000', '12'],
  ['1234567.1234000', '1,234,567.1234'],
  ['0.0000001', '0.0000001'],
  ['-1234.0000100', '-1,234.00001'],
  ['9007199254740993.1234567', '9,007,199,254,740,993.1234567'],
  ['0.000000000000000000001', '0.000000000000000000001'],
  ['—', '—'],
  ['1e-7', '1e-7'],
])('formats %s without losing a significant decimal digit', (value, expected) => {
  expect(formatHomeAmount(value)).toBe(expected);
});

it.each([
  ['1000000', '1000000'], ['-1020.0300400', '-1020.03004'], ['+1.0000000', '+1'],
  ['0.0000001', '0.0000001'], ['0.0000000', '0'], ['9007199254740993.1234500', '9007199254740993.12345'],
  ['1/30', '1/30'], ['https://example.test/v1.0', 'https://example.test/v1.0'], ['—', '—'],
])('removes padding without regrouping, rounding or rewriting non-amounts: %s', (raw, display) => {
  expect(stripAmountPadding(raw)).toBe(display);
});
