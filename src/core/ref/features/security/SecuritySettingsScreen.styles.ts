import { StyleSheet } from '../../../../ui/refHostAdapter';

import { surfaceGroupChrome } from '../../ui/components/Card/surfaceGroupStyles';
import type { AppTheme } from '../../ui/theme';

export function createStyles(theme: AppTheme) {
  return StyleSheet.create({
    card: surfaceGroupChrome(theme).card,
    recoveryLinks: { marginTop: 12 },
    dialogActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    dialogAction: { flexGrow: 1, flexBasis: 115, minWidth: 0 },
    rowIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: theme.colors.background, alignItems: 'center', justifyContent: 'center' },
    timeout: { paddingHorizontal: 13, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border },
    modalContent: { gap: 14, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10 },
    body: { fontSize: 13, lineHeight: 20, color: theme.colors.textSecondary },
    error: { fontSize: 13, lineHeight: 20, color: theme.colors.negativeStrong, paddingHorizontal: 12, paddingVertical: 11, borderWidth: 1, borderColor: theme.colors.negativeStrong, borderRadius: 11 },
  });
}
