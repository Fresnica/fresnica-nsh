export function stripAmountPadding(value: string): string {
  // Only decimal amounts: leave placeholders, ratios and non-numeric strings untouched.
  return /^[+-]?\d+\.\d+$/.test(value) ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}

// Display only: keep every significant decimal digit and the original value for actions.
export function formatDisplayAmount(value: string): string {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return value;
  const [integer, fraction = ''] = stripAmountPadding(value).split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction ? `${grouped}.${fraction}` : grouped;
}
