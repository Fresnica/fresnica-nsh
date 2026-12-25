// Solid lock fallback and the theme veil over an ordinary page’s native blur.
export const lockGlass = {
  light: {
    background: '#FBFCFB',
    veil: '#FFFFFF',
    veilOpacity: 0.20,
    text: '#17221E',
    subtitle: '#4A5651',
  },
  dark: {
    background: '#121212',
    veil: '#000000',
    veilOpacity: 0.62,
    text: '#FFFFFF',
    subtitle: 'rgba(255, 255, 255, 0.68)',
  },
} as const;

export type LockGlassPalette = (typeof lockGlass)[keyof typeof lockGlass];

export const lockMark = { green: '#0FEC9C', white: '#FFFFFF', mint: '#8BF99F' } as const;
