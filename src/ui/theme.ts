import type { Theme } from "nsh";
import { themes as uiThemes } from "fresnica-ui-nsh";
import type { ThemeMode } from "../types";

export type ThemeAccentId = "emerald" | "ocean" | "violet" | "amber";

const ACCENTS: Record<
  ThemeAccentId,
  {
    light: { primary: string; pressed: string; subtle: string; onSubtle: string };
    dark: { primary: string; pressed: string; subtle: string; onSubtle: string };
  }
> = {
  emerald: {
    light: { primary: "#0F7954", pressed: "#0C6748", subtle: "#E6F2EC", onSubtle: "#075C43" },
    dark: { primary: "#00CA8A", pressed: "#00A875", subtle: "#1A2B24", onSubtle: "#B2F5DC" },
  },
  ocean: {
    light: { primary: "#0D6EFD", pressed: "#0A58CA", subtle: "#E7F1FF", onSubtle: "#084298" },
    dark: { primary: "#3B82F6", pressed: "#2563EB", subtle: "#172554", onSubtle: "#BFDBFE" },
  },
  violet: {
    light: { primary: "#6D28D9", pressed: "#5B21B6", subtle: "#F3E8FF", onSubtle: "#4C1D95" },
    dark: { primary: "#A78BFA", pressed: "#8B5CF6", subtle: "#2E1065", onSubtle: "#DDD6FE" },
  },
  amber: {
    light: { primary: "#B45309", pressed: "#92400E", subtle: "#FEF3C7", onSubtle: "#78350F" },
    dark: { primary: "#F59E0B", pressed: "#D97706", subtle: "#451A03", onSubtle: "#FDE68A" },
  },
};

export interface ThemeColors {
  primary: string;
  secondary: string;
  background: string;
  surface: string;
  surfaceMuted: string;
  surfaceStrong: string;
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  border: string;
  separatorSubtle: string;
  actionPrimary: string;
  actionPrimaryPressed: string;
  actionPrimarySubtle: string;
  actionPrimarySoft: string;
  actionPrimaryMuted: string;
  actionPrimaryOutline: string;
  onActionPrimary: string;
  onActionPrimarySubtle: string;
  onSurfaceStrong: string;
  onSurfaceStrongMuted: string;
  overlayBackdrop: string;
  negative: string;
  negativeStrong: string;
  negativeMuted: string;
  onDanger: string;
  incoming: string;
  positive: string;
  positiveMuted: string;
  warning: string;
  warningMuted: string;
  disabledPrimary: string;
  disabledPrimaryText: string;
}

export interface FresnicaAppTheme {
  colors: ThemeColors;
  spacing: { xs: number; sm: number; md: number; lg: number; xl: number; xxl: number };
  radii: { sm: number; md: number; lg: number; xl: number; pill: number };
  typography: {
    eyebrow: { fontSize: number; lineHeight: number; fontWeight: "700" };
    title: { fontSize: number; lineHeight: number; fontWeight: "700" };
    sectionTitle: { fontSize: number; lineHeight: number; fontWeight: "700" };
    body: { fontSize: number; lineHeight: number; fontWeight: "400" };
    label: { fontSize: number; lineHeight: number; fontWeight: "600" };
    caption: { fontSize: number; lineHeight: number; fontWeight: "400" };
    button: { fontSize: number; lineHeight: number; fontWeight: "700" };
  };
  statusBarContent: "dark" | "light";
}

const SHARED_METRICS = {
  spacing: { xs: 4, sm: 8, md: 16, lg: 20, xl: 28, xxl: 40 },
  radii: { sm: 6, md: 12, lg: 16, xl: 20, pill: 999 },
  typography: {
    eyebrow: { fontSize: 11, lineHeight: 14, fontWeight: "700" as const },
    title: { fontSize: 28, lineHeight: 34, fontWeight: "700" as const },
    sectionTitle: { fontSize: 18, lineHeight: 22, fontWeight: "700" as const },
    body: { fontSize: 15, lineHeight: 21, fontWeight: "400" as const },
    label: { fontSize: 15, lineHeight: 20, fontWeight: "600" as const },
    caption: { fontSize: 12, lineHeight: 16, fontWeight: "400" as const },
    button: { fontSize: 15, lineHeight: 19, fontWeight: "700" as const },
  },
};

// Palette values synced from Fresnica UI platform-token-source.json v1.1.1
export function appThemeOf(mode: ThemeMode, accent: ThemeAccentId = "emerald"): FresnicaAppTheme {
  const a = ACCENTS[accent][mode];
  if (mode === "dark") {
    const dk = uiThemes.dark.colors;
    return {
      colors: {
        primary: a.primary,
        secondary: "#181D41",
        background: dk.background,
        surface: dk.surface,
        surfaceMuted: dk.surfaceRaised,
        surfaceStrong: dk.surface,
        textPrimary: dk.contentPrimary,
        textSecondary: dk.contentSecondary,
        textTertiary: dk.contentMuted,
        border: dk.border,
        separatorSubtle: dk.separator,
        actionPrimary: a.primary,
        actionPrimaryPressed: a.pressed,
        actionPrimarySubtle: a.subtle,
        actionPrimarySoft: a.subtle,
        actionPrimaryMuted: a.subtle,
        actionPrimaryOutline: a.primary,
        onActionPrimary: dk.onPrimary,
        onActionPrimarySubtle: a.onSubtle,
        onSurfaceStrong: dk.contentPrimary,
        onSurfaceStrongMuted: dk.contentMuted,
        overlayBackdrop: dk.overlay,
        negative: dk.negative,
        negativeStrong: dk.negative,
        negativeMuted: "#331A1D",
        onDanger: dk.onDanger ?? "#FFFFFF",
        incoming: dk.accentBlue,
        positive: dk.positive,
        positiveMuted: a.subtle,
        warning: dk.warning,
        warningMuted: "#33260F",
        disabledPrimary: "#14533F",
        disabledPrimaryText: "#538B77",
      },
      ...SHARED_METRICS,
      statusBarContent: "light",
    };
  }
  const lt = uiThemes.light.colors;
  return {
    colors: {
      primary: a.primary,
      secondary: "#181D41",
      background: lt.background,
      surface: lt.surface,
      surfaceMuted: "#F5F6F7",
      surfaceStrong: "#101312",
      textPrimary: lt.contentPrimary,
      textSecondary: lt.contentSecondary,
      textTertiary: lt.contentMuted,
      border: lt.border,
      separatorSubtle: lt.separator,
      actionPrimary: a.primary,
      actionPrimaryPressed: a.pressed,
      actionPrimarySubtle: a.subtle,
      actionPrimarySoft: a.subtle,
      actionPrimaryMuted: a.subtle,
      actionPrimaryOutline: a.primary,
      onActionPrimary: lt.onPrimary,
      onActionPrimarySubtle: a.onSubtle,
      onSurfaceStrong: "#FFFFFF",
      onSurfaceStrongMuted: "#C5CEC8",
      overlayBackdrop: lt.overlay,
      negative: lt.negative,
      negativeStrong: lt.negative,
      negativeMuted: "#FCEBEC",
      onDanger: lt.onDanger ?? "#FFFFFF",
      incoming: lt.accentBlue,
      positive: lt.positive,
      positiveMuted: a.subtle,
      warning: lt.warning,
      warningMuted: lt.accentYellowContainer,
      disabledPrimary: "#87BCAE",
      disabledPrimaryText: "#D4ECE5",
    },
    ...SHARED_METRICS,
    statusBarContent: "dark",
  };
}

export function toNshTheme(mode: ThemeMode, accent: ThemeAccentId = "emerald"): Theme {
  const lt = appThemeOf("light", accent).colors;
  const dk = appThemeOf("dark", accent).colors;
  void mode;
  return {
    cssVars: {
      theme: { radius: "10px" },
      light: {
        background: lt.background,
        foreground: lt.textPrimary,
        card: lt.surface,
        "card-foreground": lt.textPrimary,
        primary: lt.actionPrimary,
        "primary-foreground": lt.onActionPrimary,
        secondary: lt.actionPrimarySubtle,
        "secondary-foreground": lt.onActionPrimarySubtle,
        destructive: lt.negative,
        "destructive-foreground": lt.onDanger,
        border: lt.border,
      },
      dark: {
        background: dk.background,
        foreground: dk.textPrimary,
        card: dk.surface,
        "card-foreground": dk.textPrimary,
        primary: dk.actionPrimary,
        "primary-foreground": dk.onActionPrimary,
        secondary: dk.actionPrimarySubtle,
        "secondary-foreground": dk.onActionPrimarySubtle,
        destructive: dk.negative,
        "destructive-foreground": dk.onDanger,
        border: dk.border,
      },
    },
  };
}

const IDENTICON_ROW_COLORS = [
  "e53935", "ffb300", "1e88e5", "546e7a", "6d4c41", "00acc1", "f4511e",
  "5e35b1", "43a047", "757575", "3949ab", "039be5", "7cb342", "c0ca33",
  "fb8c00", "d81b60", "8e24aa", "00897b", "fdd835",
];

function parseHexColor(color: string): readonly [number, number, number] | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color.trim());
  if (!m) return null;
  return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
}

function linearize(c: number): number {
  const n = c / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: readonly [number, number, number]): number {
  return linearize(rgb[0]) * 0.2126 + linearize(rgb[1]) * 0.7152 + linearize(rgb[2]) * 0.0722;
}

export function accountIdenticonColor(address: string, surfaceHex: string): string {
  let hash = 0;
  for (let i = 0; i < address.length; i++) {
    hash = (hash * 31 + address.charCodeAt(i)) >>> 0;
  }
  const baseHex = IDENTICON_ROW_COLORS[hash % IDENTICON_ROW_COLORS.length]!;
  const tile = parseHexColor(surfaceHex);
  const rgb = parseHexColor("#" + baseHex);
  if (!tile || !rgb) return "#" + baseHex;
  const lumTile = luminance(tile);
  const endpoint = lumTile > 0.179 ? 0 : 255;
  for (let step = 0; step <= 10; step++) {
    const cand: readonly [number, number, number] = [
      Math.round(rgb[0] + ((endpoint - rgb[0]) * step) / 10),
      Math.round(rgb[1] + ((endpoint - rgb[1]) * step) / 10),
      Math.round(rgb[2] + ((endpoint - rgb[2]) * step) / 10),
    ];
    const lumCand = luminance(cand);
    if ((Math.max(lumCand, lumTile) + 0.05) / (Math.min(lumCand, lumTile) + 0.05) >= 4.5) {
      return "#" + cand.map((v) => v.toString(16).padStart(2, "0")).join("");
    }
  }
  return endpoint === 0 ? "#000000" : "#ffffff";
}
