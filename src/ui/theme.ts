import type { Theme } from "nsh";
import type { ThemeMode } from "../types";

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
  negativeMuted: string;
  onDanger: string;
  incoming: string;
  positive: string;
  positiveMuted: string;
  warning: string;
  warningMuted: string;
}

export interface FresnicaAppTheme {
  colors: ThemeColors;
  spacing: {
    xs: number;
    sm: number;
    md: number;
    lg: number;
    xl: number;
    xxl: number;
  };
  radii: {
    sm: number;
    md: number;
    lg: number;
    pill: number;
  };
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

const LIGHT_COLORS: ThemeColors = {
  primary: "#0F7954",
  secondary: "#181D41",
  background: "#F9F9FB",
  surface: "#FFFFFF",
  surfaceMuted: "#F3F6FA",
  surfaceStrong: "#181D41",
  textPrimary: "#1A1C1D",
  textSecondary: "#3F4942",
  textTertiary: "#8A948E",
  border: "#E3E3E5",
  separatorSubtle: "#EDEEF0",
  actionPrimary: "#0F7954",
  actionPrimaryPressed: "#0C6748",
  actionPrimarySubtle: "#E6F2EC",
  actionPrimarySoft: "#E6F2EC",
  actionPrimaryMuted: "#E6F2EC",
  actionPrimaryOutline: "#0F7954",
  onActionPrimary: "#FFFFFF",
  onActionPrimarySubtle: "#075C43",
  onSurfaceStrong: "#FFFFFF",
  onSurfaceStrongMuted: "#D7D9E3",
  overlayBackdrop: "rgba(24, 29, 65, 0.42)",
  negative: "#8F4238",
  negativeMuted: "#F9EDEB",
  onDanger: "#FFFFFF",
  incoming: "#2563EB",
  positive: "#075C43",
  positiveMuted: "#E6F2EC",
  warning: "#C98500",
  warningMuted: "#FEF7E6",
};

const DARK_COLORS: ThemeColors = {
  primary: "#00CA8A",
  secondary: "#181D41",
  background: "#101312",
  surface: "#171B19",
  surfaceMuted: "#202623",
  surfaceStrong: "#181D41",
  textPrimary: "#F4F7F5",
  textSecondary: "#C5CEC8",
  textTertiary: "#8E9A93",
  border: "#303934",
  separatorSubtle: "#252C28",
  actionPrimary: "#00CA8A",
  actionPrimaryPressed: "#00A875",
  actionPrimarySubtle: "#20372D",
  actionPrimarySoft: "#20372D",
  actionPrimaryMuted: "#20372D",
  actionPrimaryOutline: "#00CA8A",
  onActionPrimary: "#101312",
  onActionPrimarySubtle: "#B2F5DC",
  onSurfaceStrong: "#FFFFFF",
  onSurfaceStrongMuted: "#D7D9E3",
  overlayBackdrop: "rgba(24, 29, 65, 0.58)",
  negative: "#E07A6E",
  negativeMuted: "#331D1A",
  onDanger: "#FFFFFF",
  incoming: "#60A5FA",
  positive: "#B2F5DC",
  positiveMuted: "#20372D",
  warning: "#F8BF4C",
  warningMuted: "#2E2614",
};

const SHARED_METRICS = {
  spacing: { xs: 4, sm: 8, md: 16, lg: 20, xl: 28, xxl: 40 },
  radii: { sm: 6, md: 10, lg: 14, pill: 999 },
  typography: {
    eyebrow: { fontSize: 11, lineHeight: 14, fontWeight: "700" as const },
    title: { fontSize: 28, lineHeight: 34, fontWeight: "700" as const },
    sectionTitle: { fontSize: 18, lineHeight: 22, fontWeight: "700" as const },
    body: { fontSize: 16, lineHeight: 22, fontWeight: "400" as const },
    label: { fontSize: 14, lineHeight: 18, fontWeight: "600" as const },
    caption: { fontSize: 12, lineHeight: 16, fontWeight: "400" as const },
    button: { fontSize: 15, lineHeight: 19, fontWeight: "700" as const },
  },
};

export const fresnicaLightTheme: FresnicaAppTheme = {
  colors: LIGHT_COLORS,
  ...SHARED_METRICS,
  statusBarContent: "dark",
};

export const fresnicaDarkTheme: FresnicaAppTheme = {
  colors: DARK_COLORS,
  ...SHARED_METRICS,
  statusBarContent: "light",
};

export function appThemeOf(mode: ThemeMode): FresnicaAppTheme {
  return mode === "dark" ? fresnicaDarkTheme : fresnicaLightTheme;
}

export function toNshTheme(mode: ThemeMode): Theme {
  const c = mode === "dark" ? DARK_COLORS : LIGHT_COLORS;
  return {
    cssVars: {
      theme: { radius: "10px" },
      light: {
        background: LIGHT_COLORS.background,
        foreground: LIGHT_COLORS.textPrimary,
        card: LIGHT_COLORS.surface,
        "card-foreground": LIGHT_COLORS.textPrimary,
        primary: LIGHT_COLORS.actionPrimary,
        "primary-foreground": LIGHT_COLORS.onActionPrimary,
        secondary: LIGHT_COLORS.actionPrimarySubtle,
        "secondary-foreground": LIGHT_COLORS.onActionPrimarySubtle,
        destructive: LIGHT_COLORS.negative,
        "destructive-foreground": LIGHT_COLORS.onDanger,
        border: LIGHT_COLORS.border,
      },
      dark: {
        background: DARK_COLORS.background,
        foreground: DARK_COLORS.textPrimary,
        card: DARK_COLORS.surface,
        "card-foreground": DARK_COLORS.textPrimary,
        primary: DARK_COLORS.actionPrimary,
        "primary-foreground": DARK_COLORS.onActionPrimary,
        secondary: DARK_COLORS.actionPrimarySubtle,
        "secondary-foreground": DARK_COLORS.onActionPrimarySubtle,
        destructive: DARK_COLORS.negative,
        "destructive-foreground": DARK_COLORS.onDanger,
        border: DARK_COLORS.border,
      },
    },
  };
}

// Preserves DiceBear 9.4.3 identicon hue order with WCAG 4.5 contrast clamping on tile surface.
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
