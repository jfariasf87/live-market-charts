// Ported from DegenView src/ui/chart/canvas.rs (`CanvasStyle::resolve_with`, its size rules,
// `crisp` and `dash_pattern`) and src/ui/chart/card/mod.rs (`PRICE_AXIS_WIDTH`) (GPL-3.0-only).
// The app's palette resolved against one chart's canvas settings and up and down colours, once a
// frame, and the sizes the scale text decides. Painters read the `FrameTheme` this makes, never the
// palette or the raw settings.
import type { ResolvedCanvas, ResolvedLine } from '@md/core/chart/canvas';
import { timeAxisPoints } from '@md/core/chart/canvas';
import type { PackedColor } from '@md/protocol/base';
import type { LineDash, ScaleTextSize } from '@md/protocol/layout';
import type { ChartPalette, CssColor, FrameTheme, LineLook } from '../api/index.ts';

// MARK: Colours

/** `color` (`0xRRGGBBAA`) as CSS: `#rrggbb` when opaque, `#rrggbbaa` otherwise. */
export function packedCss(color: PackedColor): CssColor {
  const hex = (color >>> 0).toString(16).padStart(8, '0');
  return hex.endsWith('ff') ? `#${hex.slice(0, 6)}` : `#${hex}`;
}

/** A CSS colour's channels: red, green and blue 0–255, alpha 0–1. */
type Channels = readonly [number, number, number, number];

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/i;

/** The channels of a hex or `rgb()`/`rgba()` colour; `null` for any other form. */
function channels(color: CssColor): Channels | null {
  const hex = HEX.exec(color.trim());
  if (hex !== null) {
    const digits = hex[1] ?? '';
    const expanded =
      digits.length <= 4 ? [...digits].map((digit) => digit + digit).join('') : digits;
    const full = expanded.length === 6 ? `${expanded}ff` : expanded;
    const byte = (at: number): number => Number.parseInt(full.slice(at, at + 2), 16);
    return [byte(0), byte(2), byte(4), byte(6) / 255];
  }
  const rgb = RGB.exec(color.trim());
  if (rgb === null) return null;
  const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]) / (rgb[5] === '%' ? 100 : 1);
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), alpha];
}

/** A share for a colour string: three places, never `-0`. */
function share(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded === 0 ? 0 : rounded);
}

/**
 * `color` at `opacity` of its own alpha (egui's `gamma_multiply`, which scales every channel of a
 * premultiplied colour): the palette's grid colour for the vertical grid. A colour in a form this
 * does not read is mixed with transparency by the browser instead.
 */
export function withOpacity(color: CssColor, opacity: number): CssColor {
  const parsed = channels(color);
  if (parsed === null) {
    return `color-mix(in srgb, ${color} ${share(opacity * 100)}%, transparent)`;
  }
  const [red, green, blue, alpha] = parsed;
  return `rgba(${red}, ${green}, ${blue}, ${share(alpha * opacity)})`;
}

/**
 * `color` with its alpha at one (egui's `to_opaque`): a drawing's handles and tags are solid in a
 * translucent drawing's colour. A colour that cannot be read is returned as it is.
 */
export function opaque(color: CssColor): CssColor {
  const parsed = channels(color);
  if (parsed === null) return color;
  const [red, green, blue] = parsed;
  return `rgb(${red}, ${green}, ${blue})`;
}

/**
 * `color` packed (`0xRRGGBBAA`): what a colour setting holds of a colour the theme gives, for a
 * colour well to start from. `null` for a form this does not read.
 */
export function cssPacked(color: CssColor): PackedColor | null {
  const parsed = channels(color);
  if (parsed === null) return null;
  const [red, green, blue, alpha] = parsed;
  const byte = (value: number): number => Math.min(Math.max(Math.round(value), 0), 255);
  return ((byte(red) << 24) | (byte(green) << 16) | (byte(blue) << 8) | byte(alpha * 255)) >>> 0;
}

/** Whether `color` paints nothing: a fully transparent colour. */
export function isTransparent(color: CssColor): boolean {
  const parsed = channels(color);
  return parsed !== null && parsed[3] === 0;
}

/** How light a colour's channels are to the eye (WCAG 2's relative luminance): 0 to 1. */
function luminance([red, green, blue]: Channels): number {
  const linear = (channel: number): number => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** How far apart two luminances read (WCAG 2's contrast ratio): 1 to 21. */
function contrast(first: number, second: number): number {
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

const WHITE = '#ffffff';

/**
 * What a tag filled with `fill` is printed in: white, or the palette's `tagInk` where that reads
 * better on the fill. A colour this does not read is printed white.
 */
export function tagInk(palette: ChartPalette, fill: CssColor): CssColor {
  const own = palette.tagInk;
  const ink = own === undefined ? null : channels(own);
  const back = channels(fill);
  if (own === undefined || ink === null || back === null) return WHITE;
  const behind = luminance(back);
  return contrast(behind, luminance(ink)) > contrast(behind, 1) ? own : WHITE;
}

/** The least contrast small text has with what is behind it (WCAG 2 AA). */
export const TEXT_CONTRAST = 4.5;
/** The steps `readableOn` takes from a colour to black or white. */
const INK_STEPS = 20;

/**
 * `color` as text on `surfaces` (a background's colours: both ends of a gradient): itself where it
 * reads at `TEXT_CONTRAST` or better on each, else the nearest step from it towards black (on
 * light surfaces) or white (on dark ones) that does. The up and down colours are chosen to fill
 * candles on any theme; as text on Light's white, DegenView's green is 2:1. A colour or a surface
 * in a form this does not read leaves the colour as it is.
 */
export function readableOn(color: CssColor, ...surfaces: readonly CssColor[]): CssColor {
  const ink = channels(color);
  const behind = surfaces.map(channels);
  if (ink === null || behind.length === 0 || behind.some((surface) => surface === null)) {
    return color;
  }
  const backs = behind.filter((surface) => surface !== null).map(luminance);
  const reads = (shade: Channels): boolean =>
    backs.every((back) => contrast(back, luminance(shade)) >= TEXT_CONTRAST);
  if (reads(ink)) return color;
  // The end that the lightest or the darkest surface is further from.
  const pole = backs.every((back) => contrast(back, 0) >= contrast(back, 1)) ? 0 : 255;
  for (let step = 1; step < INK_STEPS; step += 1) {
    const toward = (channel: number): number =>
      Math.round(channel + ((pole - channel) * step) / INK_STEPS);
    const shade: Channels = [toward(ink[0]), toward(ink[1]), toward(ink[2]), 1];
    if (reads(shade)) return `rgb(${shade[0]}, ${shade[1]}, ${shade[2]})`;
  }
  // The end itself: the most any ink can read there.
  return pole === 0 ? '#000000' : WHITE;
}

// MARK: Sizes from the scale text

/** The least the price axis is wide at the default text size, before its labels ask for more. */
export const PRICE_AXIS_WIDTH = 44;
/** The most the price axis grows to at the default text size, whatever its labels. */
const MAX_PRICE_AXIS_WIDTH = 148;

/** What the scale text size decides of a chart's geometry (`CanvasStyle`'s size rules). */
export interface ScaleMetrics {
  /** The price axis' text, in CSS pixels; the time axis reads one smaller. */
  readonly priceSize: number;
  readonly timeSize: number;
  /** The time axis: the label with room around it, 24 at the default size. */
  readonly timeAxisHeight: number;
  /** Half a price tag's height on the axis: the label with a margin, 9 at the default size. */
  readonly tagHalfHeight: number;
  /** The price axis' least and most width before and whatever its labels ask. */
  readonly minAxisWidth: number;
  readonly maxAxisWidth: number;
  /** The spacing the price axis' labels and the horizontal grid share. */
  readonly priceTickSpacing: number;
  /** The label spacing in a script pane, which is short: closer than the price chart's. */
  readonly paneTickSpacing: number;
}

/** The geometry a scale text of `size` points gives a chart. */
export function scaleMetrics(size: ScaleTextSize | number): ScaleMetrics {
  const priceSize = size;
  const timeSize = timeAxisPoints(size as ScaleTextSize);
  const grow = Math.max(priceSize / 10, 1);
  return {
    priceSize,
    timeSize,
    timeAxisHeight: Math.max(timeSize * 2 + 6, 24),
    tagHalfHeight: (priceSize + 8) / 2,
    minAxisWidth: PRICE_AXIS_WIDTH * grow,
    maxAxisWidth: MAX_PRICE_AXIS_WIDTH * grow,
    priceTickSpacing: Math.max(priceSize * 5.6, 52),
    paneTickSpacing: Math.max(priceSize * 2.8, 28),
  };
}

/** The pixel size a CSS font is set at: the first `<number>px` in it. */
export function fontPixels(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  return match === null ? Number.NaN : Number(match[1]);
}

/** The metrics of the scale text `theme` was resolved with, for a painter that needs them. */
export function themeMetrics(theme: FrameTheme): ScaleMetrics {
  return scaleMetrics(fontPixels(theme.priceFont));
}

// MARK: Lines

/** The dash and gap a line of `width` is broken into (`dash_pattern`); `null` for a solid line. */
export function dashPattern(dash: LineDash, width: number): readonly [number, number] | null {
  switch (dash) {
    case 'solid':
      return null;
    case 'dashed':
      return [6 + width, 4];
    case 'dotted':
      return [Math.max(width, 1), 2 + width];
  }
}

/**
 * `coordinate` moved to the pixel centre a `width`-pixel line needs to stay one crisp row or column
 * of device pixels at `dpr` (`crisp`).
 */
export function crisp(coordinate: number, width: number, dpr: number): number {
  const scale = Math.max(dpr, 0.5);
  const pixels = coordinate * scale;
  const thick = Math.max(Math.round(width * scale), 1);
  const snapped = thick % 2 === 1 ? Math.floor(pixels) + 0.5 : Math.round(pixels);
  return snapped / scale;
}

// MARK: The frame theme

/** What a frame's theme is resolved from. */
export interface ThemeInput {
  readonly palette: ChartPalette;
  /** The chart's canvas settings, every field filled (`resolveCanvas`). */
  readonly canvas: ResolvedCanvas;
  /** The chart's up and down colours (`ChartStyle.bullish`, `bearish`, resolved). */
  readonly up: PackedColor;
  readonly down: PackedColor;
}

/** The vertical grid is the palette's grid colour at this much of its opacity. */
const VERTICAL_GRID_OPACITY = 0.65;

function look(appearance: ResolvedLine, themeColor: CssColor): LineLook {
  return {
    color: appearance.color === null ? themeColor : packedCss(appearance.color),
    width: appearance.width,
    dash: appearance.dash,
  };
}

/** A canvas line as it is drawn; `null` while it is switched off. */
function line(appearance: ResolvedLine, themeColor: CssColor): LineLook | null {
  return appearance.visible ? look(appearance, themeColor) : null;
}

/** `canvas` against `palette` (`CanvasStyle::resolve_with`): a colour the canvas sets wins. */
export function resolveFrameTheme(input: ThemeInput): FrameTheme {
  const { palette, canvas } = input;
  const own = (color: PackedColor | null, fallback: CssColor): CssColor =>
    color === null ? fallback : packedCss(color);
  const { background } = canvas;
  const solid = own(background.solid, palette.surface);
  const metrics = scaleMetrics(canvas.scales.textSize);
  return {
    palette,
    background:
      background.mode === 'solid'
        ? { top: solid, bottom: solid }
        : {
            top: own(background.top, palette.surface),
            bottom: own(background.bottom, palette.gradientBottom),
          },
    verticalGrid: line(canvas.verticalGrid, withOpacity(palette.grid, VERTICAL_GRID_OPACITY)),
    horizontalGrid: line(canvas.horizontalGrid, palette.grid),
    paneSeparator: line(canvas.paneSeparator, palette.grid),
    // The crosshair is drawn whatever its `visible` says: the cursor decides whether it shows.
    crosshair: look(canvas.crosshair, palette.crosshair),
    watermark: {
      mode: canvas.watermark.mode,
      color: own(canvas.watermark.color, palette.watermark),
    },
    scaleText: own(canvas.scales.textColor, palette.textSecondary),
    scaleLine: own(canvas.scales.lineColor, palette.border),
    priceFont: `${metrics.priceSize}px ${palette.fontFamily}`,
    timeFont: `${metrics.timeSize}px ${palette.fontFamily}`,
    up: packedCss(input.up),
    down: packedCss(input.down),
    buttons: { navigation: canvas.buttons.navigation, pane: canvas.buttons.pane },
    ohlcReadout: canvas.ohlcReadout,
  };
}
