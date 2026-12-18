// Theme colours for the composed layout image, matching `apps/web/src/styles/app.css`.
import { CHART_FONT, type ResolvedTheme } from '../../app/theme.ts';

/** Colours and typography used to paint the layout frame, headers, separators and footer. */
export interface SharePalette {
  readonly background: string;
  readonly chrome: string;
  readonly surface: string;
  readonly separator: string;
  readonly text: string;
  readonly textSecondary: string;
  readonly textTertiary: string;
  readonly fontFamily: string;
}

const SHARE_PALETTES: Readonly<Record<ResolvedTheme, SharePalette>> = {
  dark: {
    background: 'rgb(18, 22, 25)',
    chrome: 'rgb(24, 29, 32)',
    surface: 'rgb(20, 26, 28)',
    separator: 'rgb(44, 53, 57)',
    text: 'rgb(235, 235, 240)',
    textSecondary: 'rgb(152, 152, 157)',
    textTertiary: 'rgb(98, 98, 102)',
    fontFamily: CHART_FONT,
  },
  light: {
    background: 'rgb(246, 246, 247)',
    chrome: 'rgb(236, 236, 238)',
    surface: 'rgb(255, 255, 255)',
    separator: 'rgb(218, 219, 222)',
    text: 'rgb(29, 29, 31)',
    textSecondary: 'rgb(110, 110, 115)',
    textTertiary: 'rgb(170, 170, 175)',
    fontFamily: CHART_FONT,
  },
  // The tape's (the VHS tokens in `apps/web/src/styles/app.css`).
  vhs: {
    background: 'rgb(12, 10, 6)',
    chrome: 'rgb(18, 15, 8)',
    surface: 'rgb(22, 19, 11)',
    separator: 'rgb(50, 43, 27)',
    text: 'rgb(241, 236, 212)',
    textSecondary: 'rgb(184, 174, 136)',
    textTertiary: 'rgb(125, 116, 87)',
    fontFamily: CHART_FONT,
  },
};

/** Returns the surface and text colours for `theme` (never blue). */
export function sharePalette(theme: ResolvedTheme): SharePalette {
  return SHARE_PALETTES[theme];
}
