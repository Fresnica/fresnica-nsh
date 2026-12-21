import type { AppTheme as UiNshTheme } from "fresnica-ui-nsh";
import type { FresnicaAppTheme } from "./theme";

// Fresnica remains the theme authority while fresnica-ui-nsh enforces exact
// reviewed dimensions, radii, typography, and component contracts.
export function toUiNshTheme(theme: FresnicaAppTheme, base: UiNshTheme): UiNshTheme {
  const barStyle = theme.statusBarContent === "dark" ? "dark-content" : "light-content";
  return {
    ...base,
    colors: {
      ...base.colors,
      background: theme.colors.background,
      surface: theme.colors.surface,
      surfaceRaised: theme.colors.surfaceMuted,
      primary: theme.colors.actionPrimary,
      primaryPressed: theme.colors.actionPrimaryPressed,
      onPrimary: theme.colors.onActionPrimary,
      onDanger: theme.colors.onDanger,
      contentPrimary: theme.colors.textPrimary,
      contentSecondary: theme.colors.textSecondary,
      contentMuted: theme.colors.textTertiary,
      border: theme.colors.border,
      separator: theme.colors.separatorSubtle,
      positive: theme.colors.positive,
      negative: theme.colors.negative,
      warning: theme.colors.warning,
      overlay: theme.colors.overlayBackdrop,
      statusBar: theme.colors.background,
      navigationBar: theme.colors.background,
    },
    systemBars: {
      ...base.systemBars,
      statusBarStyle: barStyle,
      navigationBarStyle: barStyle,
    },
  };
}
