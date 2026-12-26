import type { LockGlassPalette } from '../../../lockGlass';
import { StyleSheet } from '../../../../../ui/refHostAdapter';
import type { AppTheme } from '../../../ui/theme';
export function createStyles(theme: AppTheme) {
  return StyleSheet.create({
    content: { gap: theme.spacing.lg, padding: theme.spacing.lg },
    modalContent: { gap: theme.spacing.md },
    field: { gap: theme.spacing.sm },
    title: { ...theme.typography.sectionTitle, color: theme.colors.textPrimary },
    body: { ...theme.typography.body, color: theme.colors.textSecondary },
    input: {
      ...theme.typography.body,
      color: theme.colors.textPrimary,
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radii.md,
      padding: theme.spacing.md,
    },
  });
}

export const lockStyles = StyleSheet.create({
  root: { flex: 1 },
  backdrop: StyleSheet.absoluteFill,
  content: { flexGrow: 1 },
  hero: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', minHeight: 160, paddingBottom: 108 },
  title: { marginTop: -2, fontSize: 25, lineHeight: 33, fontWeight: '500', textAlign: 'center' },
  subtitle: { fontSize: 13, lineHeight: 20, textAlign: 'center', marginTop: 50 },
  actions: { width: '100%' },
  action: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  actionFeedback: { opacity: 0.65 },
  actionLabel: { fontSize: 16, lineHeight: 24, fontWeight: '500', textAlign: 'center' },
});

export function createLockColors(palette: LockGlassPalette) {
  return StyleSheet.create({
    background: { backgroundColor: palette.background },
    veil: { backgroundColor: palette.veil, opacity: palette.veilOpacity },
    primary: { color: palette.text },
    subtitle: { color: palette.subtitle },
  });
}
