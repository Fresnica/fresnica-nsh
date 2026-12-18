import type { ThemeMode } from "./types";

export interface Palette {
  background: string;
  surface: string;
  surfaceRaised: string;
  primary: string;
  onPrimary: string;
  accentBlue: string;
  accentBlueContainer: string;
  accentOrange: string;
  accentOrangeContainer: string;
  contentPrimary: string;
  contentBody: string;
  contentSecondary: string;
  contentMuted: string;
  border: string;
  positive: string;
  negative: string;
  warning: string;
  onDanger: string;
}

export const LIGHT_PALETTE: Palette = {
  background: "#f9f9fb",
  surface: "#ffffff",
  surfaceRaised: "#ffffff",
  primary: "#0f7954",
  onPrimary: "#ffffff",
  accentBlue: "#356ae6",
  accentBlueContainer: "#e9efff",
  accentOrange: "#c96a16",
  accentOrangeContainer: "#fff0df",
  contentPrimary: "#1a1c1d",
  contentBody: "#1a1c1d",
  contentSecondary: "#3f4942",
  contentMuted: "#8a948e",
  border: "#e3e3e5",
  positive: "#00a875",
  negative: "#c73945",
  warning: "#a87500",
  onDanger: "#ffffff",
};

export const DARK_PALETTE: Palette = {
  background: "#101312",
  surface: "#171b19",
  surfaceRaised: "#202623",
  primary: "#00ca8a",
  onPrimary: "#101312",
  accentBlue: "#8eaeff",
  accentBlueContainer: "#1e2d52",
  accentOrange: "#ffb86b",
  accentOrangeContainer: "#4a2f1a",
  contentPrimary: "#f4f7f5",
  contentBody: "#e8efeb",
  contentSecondary: "#c5cec8",
  contentMuted: "#8e9a93",
  border: "#303934",
  positive: "#00ca8a",
  negative: "#c73945",
  warning: "#f59e0b",
  onDanger: "#ffffff",
};

export function paletteOf(mode: ThemeMode): Palette {
  return mode === "dark" ? DARK_PALETTE : LIGHT_PALETTE;
}
