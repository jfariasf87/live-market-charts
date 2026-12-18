// Converters from PineTS run-context values to @md/protocol/pine output values (docs/pine-ts.md §4.d).
import {
  DISPLAY,
  type LabelStyle,
  type LineExtend,
  type LineStyle,
  type MarkerLocation,
  type MarkerShape,
  NAMED_SIZES,
  type PlotOutput,
  type PlotStyle,
  type Size,
  TABLE_POSITIONS,
  type TablePosition,
  TEXT_ALIGNS,
  type TextAlign,
  type YLocation,
} from '@md/protocol/pine';

/** DegenView's default colour (Material Blue 500, opaque) when PineTS omits a colour. */
export const DEFAULT_COLOR = 0x2196_f3ff;
/** Opaque black, used as default text colour for labels, boxes and table cells. */
export const OPAQUE_BLACK = 0x0000_00ff;
/** Default down-arrow red (`#F23645FF`). */
export const DEFAULT_RED = 0xf236_45ff;
/** Default bullish candle colour (`#26A69AFF`). */
export const CANDLE_UP = 0x26a6_9aff;
/** Default bearish candle colour (`#EF5350FF`). */
export const CANDLE_DOWN = 0xef53_50ff;

/** PineTS / TradingView named palette, packed as `0xRRGGBBFF`. */
export const NAMED_COLORS: Readonly<Record<string, number>> = {
  aqua: 0x00bc_d4ff,
  black: 0x363a_45ff,
  blue: 0x2962_ffff,
  fuchsia: 0xe040_fbff,
  gray: 0x787b_86ff,
  green: 0x4caf_50ff,
  lime: 0x00e6_76ff,
  maroon: 0x880e_4fff,
  navy: 0x311b_92ff,
  olive: 0x8080_00ff,
  orange: 0xff98_00ff,
  purple: 0x9c27_b0ff,
  red: 0xf236_45ff,
  silver: 0xb2b5_beff,
  teal: 0x0899_81ff,
  white: 0xffff_ffff,
  yellow: 0xfdd8_35ff,
};

// Maps keep lookups immune to Object.prototype keys (`constructor`, `toString`, …) on untrusted inputs.
const NAMED_COLOR_MAP: ReadonlyMap<string, number> = new Map(Object.entries(NAMED_COLORS));

const HEX_COLOR = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i;
const RGB_CALL = /^(rgba?)\(([^)]*)\)$/i;
const DECIMAL_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

const PLOT_STYLE_MAP: ReadonlyMap<string, PlotStyle> = new Map([
  ['style_line', 'line'],
  ['style_linebr', 'line'],
  ['style_stepline', 'stepline'],
  ['style_steplinebr', 'stepline'],
  ['style_stepline_diamond', 'stepline_diamond'],
  ['style_histogram', 'histogram'],
  ['style_columns', 'columns'],
  ['style_area', 'area'],
  ['style_areabr', 'area'],
  ['style_circles', 'circles'],
  ['style_cross', 'cross'],
]);

const MARKER_SHAPE_MAP: ReadonlyMap<string, MarkerShape> = new Map([
  ['shape_xcross', 'xcross'],
  ['shape_cross', 'cross'],
  ['shape_circle', 'circle'],
  ['shape_triangle_up', 'triangle_up'],
  ['shape_triangle_down', 'triangle_down'],
  ['shape_flag', 'flag'],
  ['shape_arrow_up', 'arrow_up'],
  ['shape_arrow_down', 'arrow_down'],
  ['shape_label_up', 'label_up'],
  ['shape_label_down', 'label_down'],
  ['shape_square', 'square'],
  ['shape_diamond', 'diamond'],
]);

const MARKER_LOCATION_MAP: ReadonlyMap<string, MarkerLocation> = new Map([
  ['AboveBar', 'above_bar'],
  ['BelowBar', 'below_bar'],
  ['Top', 'top'],
  ['Bottom', 'bottom'],
  ['Absolute', 'absolute'],
]);

const NAMED_SIZE_MAP: ReadonlyMap<string, Size> = new Map(NAMED_SIZES.map((s) => [s, s]));

const DISPLAY_TOKENS: readonly (readonly [string, number])[] = [
  ['none', 0],
  ['pane', DISPLAY.pane],
  ['data_window', DISPLAY.dataWindow],
  ['price_scale', DISPLAY.priceScale],
  ['status_line', DISPLAY.statusLine],
];

const Y_LOCATION_MAP: ReadonlyMap<string, YLocation> = new Map([
  ['pr', 'price'],
  ['ab', 'above_bar'],
  ['bl', 'below_bar'],
]);

const TEXT_ALIGN_MAP: ReadonlyMap<string, TextAlign> = new Map(TEXT_ALIGNS.map((a) => [a, a]));

const LINE_EXTEND_MAP: ReadonlyMap<string, LineExtend> = new Map([
  ['n', 'none'],
  ['none', 'none'],
  ['l', 'left'],
  ['r', 'right'],
  ['b', 'both'],
]);

const LINE_STYLE_MAP: ReadonlyMap<string, LineStyle> = new Map([
  ['style_solid', 'solid'],
  ['style_dotted', 'dotted'],
  ['style_dashed', 'dashed'],
  ['style_arrow_left', 'arrow_left'],
  ['style_arrow_right', 'arrow_right'],
  ['style_arrow_both', 'arrow_both'],
]);

const HLINE_STYLE_MAP: ReadonlyMap<string, LineStyle> = new Map([
  ['solid', 'solid'],
  ['dotted', 'dotted'],
  ['dashed', 'dashed'],
]);

const LABEL_STYLE_MAP: ReadonlyMap<string, LabelStyle> = new Map([
  ['style_none', 'none'],
  ['style_label_down', 'label_down'],
  ['style_label_up', 'label_up'],
  ['style_label_left', 'label_left'],
  ['style_label_right', 'label_right'],
  ['style_label_center', 'label_center'],
  ['style_label_lower_left', 'label_lower_left'],
  ['style_label_lower_right', 'label_lower_right'],
  ['style_label_upper_left', 'label_upper_left'],
  ['style_label_upper_right', 'label_upper_right'],
  ['style_circle', 'circle'],
  ['style_square', 'square'],
  ['style_diamond', 'diamond'],
  ['style_cross', 'cross'],
  ['style_xcross', 'xcross'],
  ['style_flag', 'flag'],
  ['style_triangleup', 'triangle_up'],
  ['style_triangledown', 'triangle_down'],
  ['style_arrowup', 'arrow_up'],
  ['style_arrowdown', 'arrow_down'],
  ['style_text_outline', 'text_outline'],
]);

const TABLE_POSITION_MAP: ReadonlyMap<string, TablePosition> = new Map(
  TABLE_POSITIONS.map((p) => [p, p]),
);

function packRgba(r: number, g: number, b: number, a: number): number {
  return (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)) >>> 0;
}

function clampChannel(n: number): number {
  const truncated = Math.trunc(n);
  if (truncated <= 0) return 0;
  if (truncated >= 255) return 255;
  return truncated;
}

function parseFiniteDecimal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!DECIMAL_NUMBER.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * Packs a PineTS colour value into `0xRRGGBBAA`.
 * `''` and `undefined` represent an omitted colour argument and return `fallback`;
 * `null`, `NaN`, numbers, and unreadable values represent `na` (no colour) and return `null`.
 */
export function packColor(value: unknown, fallback: number | null): number | null {
  if (value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (trimmed === '') return null;

  const hexMatch = HEX_COLOR.exec(trimmed);
  if (hexMatch !== null) {
    const rgb = Number.parseInt(hexMatch[1] ?? '0', 16);
    const alpha = hexMatch[2] !== undefined ? Number.parseInt(hexMatch[2], 16) : 0xff;
    return ((rgb << 8) | alpha) >>> 0;
  }

  const rgbMatch = RGB_CALL.exec(trimmed);
  if (rgbMatch !== null) {
    const fn = rgbMatch[1]?.toLowerCase();
    const parts = (rgbMatch[2] ?? '').split(',');
    const expected = fn === 'rgba' ? 4 : 3;
    if (parts.length !== expected) return null;
    const r = parseFiniteDecimal(parts[0] ?? '');
    const g = parseFiniteDecimal(parts[1] ?? '');
    const b = parseFiniteDecimal(parts[2] ?? '');
    if (r === null || g === null || b === null) return null;
    if (fn === 'rgb') {
      return packRgba(clampChannel(r), clampChannel(g), clampChannel(b), 0xff);
    }
    const a = parseFiniteDecimal(parts[3] ?? '');
    if (a === null) return null;
    const alpha = Math.round(Math.min(1, Math.max(0, a)) * 255);
    return packRgba(clampChannel(r), clampChannel(g), clampChannel(b), alpha);
  }

  const name = trimmed.startsWith('color.') ? trimmed.slice(6) : trimmed;
  return NAMED_COLOR_MAP.get(name) ?? null;
}

/** Converts a PineTS plot style string to a protocol `PlotStyle` (default `'line'`). */
export function plotStyle(value: unknown): PlotStyle {
  return typeof value === 'string' ? (PLOT_STYLE_MAP.get(value) ?? 'line') : 'line';
}

/** Converts a PineTS `plotshape` shape string to a protocol `MarkerShape` (default `'triangle_up'`). */
export function markerShape(value: unknown): MarkerShape {
  return typeof value === 'string' ? (MARKER_SHAPE_MAP.get(value) ?? 'triangle_up') : 'triangle_up';
}

/** Converts a PineTS marker location string to a protocol `MarkerLocation` (default `'above_bar'`). */
export function markerLocation(value: unknown): MarkerLocation {
  return typeof value === 'string' ? (MARKER_LOCATION_MAP.get(value) ?? 'above_bar') : 'above_bar';
}

/**
 * Converts a PineTS size (named size string or numeric point size) to a protocol `Size`,
 * falling back to `fallback` for anything else.
 */
export function size(value: unknown, fallback: Size): Size {
  if (typeof value === 'string') {
    return NAMED_SIZE_MAP.get(value) ?? fallback;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const points = Math.min(0xffff, Math.max(1, Math.round(value)));
    return { points };
  }
  return fallback;
}

/**
 * Scans a PineTS display string left-to-right into a protocol `DisplayMask`.
 * Non-string values default to `DISPLAY.all` (15); an unknown remainder stops scanning.
 */
export function displayMask(value: unknown): PlotOutput['display'] {
  if (typeof value !== 'string') return DISPLAY.all;
  let mask = 0;
  let offset = 0;
  while (offset < value.length) {
    if (value.startsWith('all', offset)) return DISPLAY.all;
    let matched = false;
    for (const [token, bit] of DISPLAY_TOKENS) {
      if (value.startsWith(token, offset)) {
        mask |= bit;
        offset += token.length;
        matched = true;
        break;
      }
    }
    if (!matched) break;
  }
  return mask;
}

/** Returns `true` when PineTS's `xloc` is bar-time (`'bt'`), `false` otherwise. */
export function timeAnchored(xloc: unknown): boolean {
  return xloc === 'bt';
}

/** Converts a PineTS `yloc` string to a protocol `YLocation` (default `'price'`). */
export function yLocation(value: unknown): YLocation {
  return typeof value === 'string' ? (Y_LOCATION_MAP.get(value) ?? 'price') : 'price';
}

/** Converts a PineTS text alignment string to a protocol `TextAlign`, else `fallback`. */
export function textAlign(value: unknown, fallback: TextAlign): TextAlign {
  return typeof value === 'string' ? (TEXT_ALIGN_MAP.get(value) ?? fallback) : fallback;
}

/** Converts a PineTS extend string to a protocol `LineExtend` (default `'none'`). */
export function lineExtend(value: unknown): LineExtend {
  return typeof value === 'string' ? (LINE_EXTEND_MAP.get(value) ?? 'none') : 'none';
}

/** Converts a PineTS line/box/polyline style string to a protocol `LineStyle` (default `'solid'`). */
export function lineStyle(value: unknown): LineStyle {
  return typeof value === 'string' ? (LINE_STYLE_MAP.get(value) ?? 'solid') : 'solid';
}

/** Converts a PineTS `hline` style string (`'solid'`, `'dotted'`, `'dashed'`), default `'dashed'`. */
export function hlineStyle(value: unknown): LineStyle {
  return typeof value === 'string' ? (HLINE_STYLE_MAP.get(value) ?? 'dashed') : 'dashed';
}

/** Converts a PineTS label style string to a protocol `LabelStyle` (default `'label_down'`). */
export function labelStyle(value: unknown): LabelStyle {
  return typeof value === 'string' ? (LABEL_STYLE_MAP.get(value) ?? 'label_down') : 'label_down';
}

/** Converts a PineTS table position string to a protocol `TablePosition` (default `'top_right'`). */
export function tablePosition(value: unknown): TablePosition {
  return typeof value === 'string' ? (TABLE_POSITION_MAP.get(value) ?? 'top_right') : 'top_right';
}

/** Returns `value` when it is a finite number, otherwise `null` (Pine `na`). */
export function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Truncates a finite number to a safe integer bar coordinate, or returns `null`.
 * Values outside IEEE-754 safe-integer bounds saturate so `BarCoordinate` (`z.int()`) always accepts them.
 */
export function barIndex(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const truncated = Math.trunc(value);
  if (truncated > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER;
  if (truncated < Number.MIN_SAFE_INTEGER) return Number.MIN_SAFE_INTEGER;
  return truncated === 0 ? 0 : truncated;
}

/**
 * Truncates a finite number and floors it at 0 (for `linewidth`, `width`, `border_width`, …),
 * returning `fallback` when `value` is not a finite number.
 * Saturates at `Number.MAX_SAFE_INTEGER` so protocol `z.int().min(0)` fields always accept it.
 */
export function flooredInt(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const truncated = Math.trunc(value);
  if (truncated <= 0) return 0;
  if (truncated > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER;
  return truncated;
}
