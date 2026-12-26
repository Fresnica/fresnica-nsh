import { StyleSheet } from '../../../../../ui/refHostAdapter';

import type { AppTheme } from '../../theme';

// Static cards and independently rendered list rows use the same Settings outline.
export function surfaceGroupChrome(theme: AppTheme) {
  const edge = StyleSheet.hairlineWidth;
  const radius = 16;
  const paint = { borderColor: theme.colors.border, backgroundColor: theme.colors.surface };
  return {
    card: { ...paint, borderWidth: edge, borderRadius: radius },
    row: { ...paint, borderLeftWidth: edge, borderRightWidth: edge, borderBottomWidth: edge, overflow: 'hidden' },
    first: { borderTopWidth: edge, borderTopLeftRadius: radius, borderTopRightRadius: radius },
    last: { borderBottomLeftRadius: radius, borderBottomRightRadius: radius },
  } as const;
}
