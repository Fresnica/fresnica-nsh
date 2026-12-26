import { Platform, StyleSheet } from '../../../../../ui/refHostAdapter';
import { surfaceGroupChrome } from '../../../ui/components/Card/surfaceGroupStyles';
import type { AppTheme } from '../../../ui/theme';
export function createStyles(theme: AppTheme) {
  return StyleSheet.create({
    content: { gap: 13 },
    title: { ...theme.typography.title, color: theme.colors.textPrimary },
    body: { fontSize: 13, lineHeight: 20, color: theme.colors.textSecondary },
    warningCard: { ...surfaceGroupChrome(theme).card, padding: 13 },
    fieldsCard: { ...surfaceGroupChrome(theme).card, gap: 13, padding: 13 },
    field: { gap: 7 },
    label: { fontSize: 12, lineHeight: 17, fontWeight: '600', color: theme.colors.textSecondary },
    error: { fontSize: 13, lineHeight: 20, color: theme.colors.negativeStrong, paddingHorizontal: 12, paddingVertical: 11, borderWidth: 1, borderColor: theme.colors.negativeStrong, borderRadius: 11 },
    input: {
      ...theme.typography.body,
      color: theme.colors.textPrimary,
      backgroundColor: theme.colors.background,
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderRadius: 11,
      borderWidth: 1,
      borderColor: theme.colors.border,
      fontSize: 14,
      minHeight: 48,
    },
    material: {
      ...theme.typography.body,
      color: theme.colors.textPrimary,
      backgroundColor: theme.colors.background,
      fontSize: 13,
      lineHeight: 22,
      fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
      padding: 13,
      borderRadius: 13,
      borderWidth: 1,
      borderColor: theme.colors.border,
      minHeight: 168,
      textAlignVertical: 'top',
    },
  });
}
