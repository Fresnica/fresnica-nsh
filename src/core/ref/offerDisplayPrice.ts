import type { Price } from './marketsTypes';

const decimalFormat = new Intl.NumberFormat('en-US', {
  maximumSignificantDigits: 9,
  useGrouping: false,
});

export function offerDisplayPrice(
  price: Price,
  selling: string,
  buying: string,
  localize: (value: string, precision: number) => string = value => value,
): string {
  if (!Number.isSafeInteger(price.n) || !Number.isSafeInteger(price.d) || price.n <= 0 || price.d <= 0)
    return '—';
  // Round presentation only. Check equality against the original rational
  // before displaying "=", and never send this text to the order editor.
  const decimal = decimalFormat.format(price.n / price.d);
  const [whole, digits = ''] = decimal.split('.');
  const denominator = 10n ** BigInt(digits.length);
  const exact = BigInt(whole + digits) * BigInt(price.d) === BigInt(price.n) * denominator;
  return `1 ${selling} ${exact ? '=' : '≈'} ${localize(decimal, digits.length)} ${buying}`;
}
