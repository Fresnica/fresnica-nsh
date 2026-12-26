import { StyleSheet } from '../../../../ui/refHostAdapter';

import type { AppTheme } from '../../ui/theme';

export const ACCOUNT_PICKER_AVATAR_SIZE = 32;
const rowGap = 12;

export function createStyles(theme: AppTheme) {
  return StyleSheet.create({
    scroll: { flexGrow: 0, flexShrink: 1 },
    content: {
      paddingLeft: theme.spacing.md,
      paddingRight: theme.spacing.md,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.sm,
    },
    row: {
      minHeight: 62,
      flexDirection: 'row',
      alignItems: 'center',
      gap: rowGap,
      paddingVertical: theme.spacing.sm,
    },
    divider: {
      position: 'absolute',
      bottom: 0,
      start: 0,
      end: 0,
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.colors.separatorSubtle,
    },
    rowDisabled: {
      opacity: 0.55,
    },
    rowPressed: {
      opacity: 0.7,
    },
    identity: {
      flex: 1,
      minWidth: 0,
      gap: 4,
    },
    nameRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5 },
    label: {
      flexShrink: 1,
      minWidth: 0,
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '600',
      color: theme.colors.textPrimary,
    },
    address: {
      fontSize: 11,
      lineHeight: 15,
      color: theme.colors.textSecondary,
    },
    kind: {
      fontSize: 10,
      lineHeight: 14,
      color: theme.colors.textSecondary,
      borderColor: theme.colors.separatorSubtle,
      borderWidth: 1,
      borderRadius: 8,
      paddingHorizontal: 4,
      paddingVertical: 1,
    },
    checkSlot: { width: 44, flexShrink: 0, alignItems: 'center' },
    error: {
      marginTop: 12,
      paddingHorizontal: 12,
      paddingVertical: 11,
      borderWidth: 1,
      borderColor: theme.colors.negativeStrong,
      borderRadius: 11,
      fontSize: 13,
      lineHeight: 20,
      color: theme.colors.negativeStrong,
    },
  });
}
