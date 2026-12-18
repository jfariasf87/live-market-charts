// Ported from DegenView src/ui/theme/mod.rs (`AppTheme`, the palettes) and src/ui/chart/canvas.rs
// (`ThemeColors`, the default gradient's tint) (GPL-3.0-only).
// The app theme: the `theme` setting (system, light, dark or VHS) on <html data-theme>, which the
// stylesheet's palettes follow; remembered in the browser too, so the next start opens in it before
// the settings arrive. Charts get the same palette as a `ChartPalette`, and the up, down and line
// colours a chart left on its defaults draws in. VHS is the look of Chartrooms' landing, a tape
// found in a hallway: a dark theme of its own, warm, and never blue.
import type { ChartPalette } from '@md/chart/api';
import type { PackedColor } from '@md/protocol/base';
import { type CandleSettings, CHART_STYLE_DEFAULTS, type ChartStyle } from '@md/protocol/layout';
import { SETTINGS_DEFAULTS, type Settings, THEMES } from '@md/protocol/settings';

export type ThemeChoice = Required<Settings>['theme'];
export const THEME_CHOICES: readonly ThemeChoice[] = THEMES;

/** Where the browser remembers the last choice. */
export const THEME_STORAGE_KEY = 'md.theme';

/** The theme the page shows: a choice of system resolved by the operating system's. */
export type ResolvedTheme = Exclude<ThemeChoice, 'system'>;

function isChoice(value: unknown): value is ThemeChoice {
  return THEME_CHOICES.includes(value as ThemeChoice);
}

/** The choice the browser remembered, or the settings' default. */
export function rememberedTheme(storage: Pick<Storage, 'getItem'> | null): ThemeChoice {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY);
    return isChoice(value) ? value : SETTINGS_DEFAULTS.theme;
  } catch {
    return SETTINGS_DEFAULTS.theme;
  }
}

/** Shows `choice` on `root` and remembers it in `storage`. */
export function applyTheme(
  choice: ThemeChoice,
  root: HTMLElement,
  storage: Pick<Storage, 'setItem'> | null,
): void {
  root.dataset.theme = choice;
  try {
    storage?.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // A browser that keeps nothing (a private window) opens in the default next time.
  }
}

/** The theme `choice` shows when the operating system prefers dark or not. */
export function resolveTheme(choice: ThemeChoice, prefersDark: boolean): ResolvedTheme {
  if (choice === 'system') return prefersDark ? 'dark' : 'light';
  return choice;
}

type Rgb = readonly [number, number, number];

/** The system accent DegenView's gradients lean to, in Dark and Light. */
const ACCENT: Rgb = [10, 132, 255];
/** The hallway's lamplight, which the tape's gradient leans to instead. */
const LAMPLIGHT: Rgb = [226, 168, 60];

/** `surface` leaning towards `accent` by `tint`: the default gradient's bottom (`mix`). */
function leaned(surface: Rgb, accent: Rgb, tint: number): string {
  const channel = (index: 0 | 1 | 2) =>
    Math.min(
      Math.max(Math.round(surface[index] + (accent[index] - surface[index]) * tint), 0),
      255,
    );
  return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
}

export const CHART_FONT =
  "'Inter Variable', system-ui, 'Noto Sans', 'Segoe UI', 'Microsoft YaHei', 'Nirmala UI', Tahoma, sans-serif";

const CHART_PALETTES: Readonly<Record<ResolvedTheme, ChartPalette>> = {
  dark: {
    surface: 'rgb(20, 26, 28)',
    grid: 'rgb(36, 44, 48)',
    text: 'rgb(235, 235, 240)',
    textSecondary: 'rgb(152, 152, 157)',
    border: 'rgb(44, 53, 57)',
    watermark: 'rgba(255, 255, 255, 0.086)',
    crosshair: 'rgba(135, 135, 135, 0.6)',
    gradientBottom: leaned([20, 26, 28], ACCENT, 0.16),
    fontFamily: CHART_FONT,
    // The surface's own colour: 8.7:1 on the up tag's green, where white is 2:1.
    tagInk: 'rgb(20, 26, 28)',
  },
  light: {
    surface: 'rgb(255, 255, 255)',
    grid: 'rgb(236, 237, 240)',
    text: 'rgb(29, 29, 31)',
    textSecondary: 'rgb(110, 110, 115)',
    border: 'rgb(208, 209, 213)',
    watermark: 'rgba(0, 0, 0, 0.086)',
    crosshair: 'rgba(135, 135, 135, 0.6)',
    gradientBottom: leaned([255, 255, 255], ACCENT, 0.1),
    fontFamily: CHART_FONT,
    // The text's own colour: the tags are filled with the same bright up and down as Dark's.
    tagInk: 'rgb(29, 29, 31)',
  },
  // The tape's (the VHS tokens in styles/app.css): its surface, ink and borders, a grid a step
  // above the surface, the crosshair in lamplight, and dark print on the tags its yellow fills
  // (as Dark and Light print theirs).
  vhs: {
    surface: 'rgb(22, 19, 11)',
    grid: 'rgb(45, 39, 24)',
    text: 'rgb(241, 236, 212)',
    textSecondary: 'rgb(184, 174, 136)',
    border: 'rgb(59, 51, 33)',
    watermark: 'rgba(255, 244, 205, 0.086)',
    crosshair: 'rgba(226, 207, 138, 0.55)',
    gradientBottom: leaned([22, 19, 11], LAMPLIGHT, 0.16),
    fontFamily: CHART_FONT,
    tagInk: 'rgb(22, 19, 11)',
    crosshairTag: 'rgb(77, 66, 42)',
  },
};

/** The colours a chart paints with in `theme` (`ThemeColors::current`). */
export function chartPalette(theme: ResolvedTheme): ChartPalette {
  return CHART_PALETTES[theme];
}

/** What a chart left on its default colours draws its series in. */
export interface SeriesColors {
  /** Up and down, every chart type's fallback (`ChartStyle.bullish` and `bearish`). */
  readonly up: PackedColor;
  readonly down: PackedColor;
  /**
   * The line family's (line, line with markers, step line, area); `null` for the chart's own
   * default on the theme's surface (`lineDefaultColor`).
   */
  readonly line: PackedColor | null;
}

/**
 * The tape's: the recorder's yellow for up and a red near its fringe's for down, as far apart in
 * lightness as in hue, so they stay apart for every colour vision (`styles/themes.test.ts` checks
 * it); and the hallway's lamplight for a line.
 */
const TAPE_SERIES = { up: 0xfadc64ff, down: 0xff6040ff, line: 0xecdca0ff } as const;

/** The series colours of `theme`: DegenView's in Dark and Light, the tape's in VHS. */
export function seriesColors(theme: ResolvedTheme): SeriesColors {
  if (theme === 'vhs') return TAPE_SERIES;
  return { up: CHART_STYLE_DEFAULTS.bullish, down: CHART_STYLE_DEFAULTS.bearish, line: null };
}

/**
 * The tape's colours for a compared market's line, in the order new ones take them: a rose, the
 * lamplight's apricot and orange, gold, peach, tan, cream and taupe; never blue, and none of them
 * the up, down or line colour the chart itself is drawn in.
 */
const TAPE_COMPARE = [
  0xe57a9aff, 0xf2c49bff, 0xff9f43ff, 0xb8a05cff, 0xffb3a0ff, 0xc9a16bff, 0xe8d5a6ff, 0xa8957aff,
] as const;

/**
 * The colours a newly compared market's line takes in `theme`; `null` for the chart's own
 * (DegenView's `OVERLAY_PALETTE`), which Dark and Light keep.
 */
export function comparePalette(theme: ResolvedTheme): readonly PackedColor[] | null {
  return theme === 'vhs' ? TAPE_COMPARE : null;
}

/** How much darker than its candle's body a wick is by default in each theme, in percent. */
export const WICK_SHADE: Readonly<Record<ResolvedTheme, number>> = { dark: 20, light: 30, vhs: 20 };

/** `color` (`0xRRGGBBAA`) with red, green and blue `percent` closer to black; its alpha kept. */
export function darker(color: PackedColor, percent: number): PackedColor {
  const clamped = Math.min(Math.max(percent, 0), 100);
  const keep = 100 - clamped;
  const r = Math.round((((color >>> 24) & 0xff) * keep) / 100);
  const g = Math.round((((color >>> 16) & 0xff) * keep) / 100);
  const b = Math.round((((color >>> 8) & 0xff) * keep) / 100);
  const a = color & 0xff;
  return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

/** A candle group's up and down body colours in `theme`: its own, else the chart's, else the theme's. */
function bodyColors(
  style: ChartStyle,
  candle: CandleSettings | undefined,
  theme: ResolvedTheme,
): { readonly up: PackedColor; readonly down: PackedColor } {
  const series = seriesColors(theme);
  return {
    up: candle?.upBody ?? style.bullish ?? series.up,
    down: candle?.downBody ?? style.bearish ?? series.down,
  };
}

/**
 * The border colours a candle group left on its defaults draws in `theme`: its body colours, as the
 * chart draws a border with no colour of its own.
 */
export function defaultBorders(
  style: ChartStyle,
  candle: CandleSettings | undefined,
  theme: ResolvedTheme,
): { readonly up: PackedColor; readonly down: PackedColor } {
  return bodyColors(style, candle, theme);
}

/**
 * The wick colours a candle group left on its defaults draws in `theme`: a darker shade of the
 * group's up and down body colours.
 */
export function defaultWicks(
  style: ChartStyle,
  candle: CandleSettings | undefined,
  theme: ResolvedTheme,
): { readonly up: PackedColor; readonly down: PackedColor } {
  const shade = WICK_SHADE[theme];
  const bodies = bodyColors(style, candle, theme);
  return { up: darker(bodies.up, shade), down: darker(bodies.down, shade) };
}

function withDefaultWicks(
  style: ChartStyle,
  candle: CandleSettings | undefined,
  theme: ResolvedTheme,
): CandleSettings {
  const defaults = defaultWicks(style, candle, theme);
  return {
    ...candle,
    upWick: candle?.upWick ?? defaults.up,
    downWick: candle?.downWick ?? defaults.down,
  };
}

/**
 * `style` as a chart draws it in `theme`: a colour the person chose kept, each candle group's
 * unset wicks filled with a darker shade of its body colour, and in VHS the tape's series colours
 * where the chart leaves one to its defaults. Never changes `style`.
 */
export function themedStyle(style: ChartStyle, theme: ResolvedTheme): ChartStyle {
  const wicks: Pick<
    ChartStyle,
    'candles' | 'hollow' | 'volumeCandles' | 'heikinAshi' | 'renko' | 'lineBreak' | 'range'
  > = {
    candles: withDefaultWicks(style, style.candles, theme),
    hollow: withDefaultWicks(style, style.hollow, theme),
    volumeCandles: withDefaultWicks(style, style.volumeCandles, theme),
    heikinAshi: withDefaultWicks(style, style.heikinAshi, theme),
    renko: { ...style.renko, candle: withDefaultWicks(style, style.renko?.candle, theme) },
    lineBreak: {
      ...style.lineBreak,
      candle: withDefaultWicks(style, style.lineBreak?.candle, theme),
    },
    range: { ...style.range, candle: withDefaultWicks(style, style.range?.candle, theme) },
  };
  if (theme !== 'vhs') return { ...style, ...wicks };
  const { up, down, line } = TAPE_SERIES;
  return {
    ...style,
    ...wicks,
    bullish: style.bullish ?? up,
    bearish: style.bearish ?? down,
    line: { ...style.line, color: style.line?.color ?? line },
    lineMarkers: { ...style.lineMarkers, color: style.lineMarkers?.color ?? line },
    stepLine: { ...style.stepLine, color: style.stepLine?.color ?? line },
    area: { ...style.area, line: style.area?.line ?? line },
  };
}
