// Ported from DegenView src/model/drawings/style.rs and src/model/drawings/tool.rs
// (`Tool::default_style`, GPL-3.0-only).
// Per-tool default styles, sparse style resolution over `DRAWING_STYLE_DEFAULTS`, compaction back
// to sparse protocol form, and sanitization into renderer-safe ranges.
import type { PackedColor } from '@md/protocol/base';
import {
  type BorderStyle,
  CHANNEL_DEFAULT_LEVELS,
  CHANNEL_LEVEL_COUNT,
  type ChannelLevel,
  DRAWING_STYLE_DEFAULTS,
  type Drawing,
  type DrawingStyle,
  FIB_RETRACEMENT_LEVELS,
  type FibLevel,
  type FibStyle,
  type FillStyle,
  type HorizontalAlign,
  type LineEnd,
  type LineStats,
  MAX_ACCOUNT,
  MAX_BOX_WIDTH,
  MAX_FIB_LEVELS,
  MAX_LEVEL_RATIO,
  type MeasureOptions,
  type MiddleLineStyle,
  PITCHFORK_DEFAULT_LEVELS,
  PITCHFORK_LEVEL_COUNT,
  type PositionOptions,
  STROKE_WIDTH_LIMITS,
  type StatsPosition,
  type StrokeStyle,
  TEXT_SIZE_LIMITS,
  type TextOrientation,
  type TextStyle,
  type VerticalAlign,
} from '@md/protocol/drawing';
import type { LineDash } from '@md/protocol/layout';
import type { AnyToolId } from './tool.ts';

/** Packs `[r, g, b, a]` bytes (0–255) into a protocol `PackedColor` (`0xRRGGBBAA`). */
export function packRgba(r: number, g: number, b: number, a: number): PackedColor {
  return (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)) >>> 0;
}

/** Replaces the alpha byte of a `PackedColor`. */
export function withAlpha(color: PackedColor, alpha: number): PackedColor {
  return ((color & 0xffff_ff00) | (alpha & 0xff)) >>> 0;
}

/** The blue the generic style is drawn in (`BLUE`, `[41, 98, 255, 255]`). */
export const STYLE_BLUE: PackedColor = 0x2962ffff;
/** The blue a trend line is drawn in (`TREND_LINE_COLOR`, `[10, 132, 255, 255]`). */
export const TREND_LINE_COLOR: PackedColor = 0x0a84ffff;
/** The width a trend line is drawn at (`TREND_LINE_WIDTH`). */
export const TREND_LINE_WIDTH = 1.5;
/** The orange the Brush has always drawn in (`BRUSH_ORANGE`, `[255, 159, 10, 255]`). */
export const BRUSH_ORANGE: PackedColor = 0xff9f0aff;
/** Default 20% fill alpha (`FILL_ALPHA = 51`). */
export const DEFAULT_FILL_ALPHA = 51;
/** Narrowest wrapping text box width (`MIN_BOX_WIDTH`). */
export const MIN_BOX_WIDTH = 60;
/** Default wrapping text box width when `boxWidth === 0` (`DEFAULT_BOX_WIDTH`). */
export const DEFAULT_BOX_WIDTH = 200;

export type ResolvedStrokeStyle = {
  color: PackedColor;
  width: number;
  dash: LineDash;
};

export type ResolvedFillStyle = {
  enabled: boolean;
  color: PackedColor;
};

export type ResolvedTextStyle = {
  color: PackedColor;
  size: number;
  bold: boolean;
  italic: boolean;
  align: HorizontalAlign;
  valign: VerticalAlign;
  orientation: TextOrientation;
};

export type ResolvedMiddleLineStyle = {
  enabled: boolean;
  color: PackedColor;
  width: number;
  dash: LineDash;
};

export type ResolvedLineStats = {
  priceRange: boolean;
  percent: boolean;
  bars: boolean;
  time: boolean;
  distance: boolean;
  angle: boolean;
  position: StatsPosition;
  alwaysShow: boolean;
};

export type ResolvedBorderStyle = {
  enabled: boolean;
  color: PackedColor;
  width: number;
  dash: LineDash;
};

export type ResolvedFibStyle = {
  levels: FibLevel[];
  reverse: boolean;
  logLevels: boolean;
  showLabels: boolean;
  showPrices: boolean;
  asPercent: boolean;
  labelH: HorizontalAlign;
  labelV: VerticalAlign;
  trendLine: boolean;
};

export type ResolvedPositionOptions = {
  account: number;
  lot: number;
  risk: number;
  riskPercent: boolean;
  leverage: number;
  qtyPrecision: number;
  compact: boolean;
  alwaysStats: boolean;
  profit: PackedColor;
  stop: PackedColor;
  success: PackedColor;
  failure: PackedColor;
  label: PackedColor;
};

export type ResolvedMeasureOptions = {
  price: boolean;
  percent: boolean;
  ticks: boolean;
  bars: boolean;
  time: boolean;
  volume: boolean;
  label: PackedColor;
};

/** Fully populated `DrawingStyle` with every known field resolved against `DRAWING_STYLE_DEFAULTS`. */
export type ResolvedDrawingStyle = {
  stroke: ResolvedStrokeStyle;
  fill: ResolvedFillStyle;
  text: ResolvedTextStyle;
  extendLeft: boolean;
  extendRight: boolean;
  middleLine: ResolvedMiddleLineStyle;
  headStart: LineEnd;
  headEnd: LineEnd;
  middlePoint: boolean;
  priceLabels: boolean;
  stats: ResolvedLineStats;
  pitchforkLevels: ChannelLevel[];
  channelLevels: ChannelLevel[];
  useOneColor: boolean;
  timeLabel: boolean;
  hideText: boolean;
  border: ResolvedBorderStyle;
  wrap: boolean;
  boxWidth: number;
  fib: ResolvedFibStyle;
  position: ResolvedPositionOptions;
  measure: ResolvedMeasureOptions;
};

// Copies keep the fields a newer version wrote on a level, as everything in a style does.
function cloneChannelLevels(levels: readonly ChannelLevel[]): ChannelLevel[] {
  return levels.map((level) => ({ ...level, line: { ...level.line } }));
}

function cloneFibLevels(levels: readonly FibLevel[]): FibLevel[] {
  return levels.map((level) => ({ ...level }));
}

/** Fresh deep copy of `DRAWING_STYLE_DEFAULTS`. */
export function baseStyleDefaults(): ResolvedDrawingStyle {
  return {
    stroke: { ...DRAWING_STYLE_DEFAULTS.stroke },
    fill: { ...DRAWING_STYLE_DEFAULTS.fill },
    text: { ...DRAWING_STYLE_DEFAULTS.text },
    extendLeft: DRAWING_STYLE_DEFAULTS.extendLeft,
    extendRight: DRAWING_STYLE_DEFAULTS.extendRight,
    middleLine: { ...DRAWING_STYLE_DEFAULTS.middleLine },
    headStart: DRAWING_STYLE_DEFAULTS.headStart,
    headEnd: DRAWING_STYLE_DEFAULTS.headEnd,
    middlePoint: DRAWING_STYLE_DEFAULTS.middlePoint,
    priceLabels: DRAWING_STYLE_DEFAULTS.priceLabels,
    stats: { ...DRAWING_STYLE_DEFAULTS.stats },
    pitchforkLevels: cloneChannelLevels(DRAWING_STYLE_DEFAULTS.pitchforkLevels),
    channelLevels: cloneChannelLevels(DRAWING_STYLE_DEFAULTS.channelLevels),
    useOneColor: DRAWING_STYLE_DEFAULTS.useOneColor,
    timeLabel: DRAWING_STYLE_DEFAULTS.timeLabel,
    hideText: DRAWING_STYLE_DEFAULTS.hideText,
    border: { ...DRAWING_STYLE_DEFAULTS.border },
    wrap: DRAWING_STYLE_DEFAULTS.wrap,
    boxWidth: DRAWING_STYLE_DEFAULTS.boxWidth,
    fib: {
      ...DRAWING_STYLE_DEFAULTS.fib,
      levels: cloneFibLevels(DRAWING_STYLE_DEFAULTS.fib.levels),
    },
    position: { ...DRAWING_STYLE_DEFAULTS.position },
    measure: { ...DRAWING_STYLE_DEFAULTS.measure },
  };
}

/** Whether any line/arrow statistic is turned on (`ArrowStats::any`). */
export function lineStatsAny(stats: LineStats | undefined): boolean {
  if (!stats) return false;
  return Boolean(
    stats.priceRange || stats.percent || stats.bars || stats.time || stats.distance || stats.angle,
  );
}

/** The outer width of a wrapping text box (`DrawingStyle::wrapped_width`). */
export function wrappedWidth(style: Pick<DrawingStyle, 'boxWidth'>): number {
  const width = style.boxWidth ?? 0;
  return width > 0 ? Math.max(width, MIN_BOX_WIDTH) : DEFAULT_BOX_WIDTH;
}

/**
 * A trend line's own look (`DrawingStyle::trend_line`): a solid blue 1.5 px segment, its text in
 * the same blue and below the line.
 */
export function trendLineStyle(): ResolvedDrawingStyle {
  const style = baseStyleDefaults();
  style.stroke.color = TREND_LINE_COLOR;
  style.stroke.width = TREND_LINE_WIDTH;
  style.text.color = TREND_LINE_COLOR;
  style.text.valign = 'bottom';
  return style;
}

/**
 * A style with `color` for the stroke, text and middle line, and `color` at `fillAlpha` for the
 * fill (`DrawingStyle::colored`).
 */
export function coloredStyle(
  color: PackedColor,
  fillAlpha: number,
  fillEnabled: boolean,
): ResolvedDrawingStyle {
  const style = baseStyleDefaults();
  style.stroke.color = color;
  style.text.color = color;
  style.middleLine.color = color;
  style.fill = {
    enabled: fillEnabled,
    color: withAlpha(color, fillAlpha),
  };
  return style;
}

/**
 * Resolves a sparse `DrawingStyle` over `DRAWING_STYLE_DEFAULTS`.
 * Objects merge field by field; level lists are replaced whole (falling back to defaults if a
 * fixed-length list has the wrong length). Fields this version does not know (a newer version's,
 * or a reserved tool's own) are kept on every object, so a style resolved, edited and compacted
 * back loses nothing.
 */
export function resolveDrawingStyle(style?: DrawingStyle): ResolvedDrawingStyle {
  const base = baseStyleDefaults();
  if (!style) return base;

  const stroke: ResolvedStrokeStyle = {
    ...style.stroke,
    color: style.stroke?.color ?? base.stroke.color,
    width: style.stroke?.width ?? base.stroke.width,
    dash: style.stroke?.dash ?? base.stroke.dash,
  };
  const fill: ResolvedFillStyle = {
    ...style.fill,
    enabled: style.fill?.enabled ?? base.fill.enabled,
    color: style.fill?.color ?? base.fill.color,
  };
  const text: ResolvedTextStyle = {
    ...style.text,
    color: style.text?.color ?? base.text.color,
    size: style.text?.size ?? base.text.size,
    bold: style.text?.bold ?? base.text.bold,
    italic: style.text?.italic ?? base.text.italic,
    align: style.text?.align ?? base.text.align,
    valign: style.text?.valign ?? base.text.valign,
    orientation: style.text?.orientation ?? base.text.orientation,
  };
  const middleLine: ResolvedMiddleLineStyle = {
    ...style.middleLine,
    enabled: style.middleLine?.enabled ?? base.middleLine.enabled,
    color: style.middleLine?.color ?? base.middleLine.color,
    width: style.middleLine?.width ?? base.middleLine.width,
    dash: style.middleLine?.dash ?? base.middleLine.dash,
  };
  const stats: ResolvedLineStats = {
    ...style.stats,
    priceRange: style.stats?.priceRange ?? base.stats.priceRange,
    percent: style.stats?.percent ?? base.stats.percent,
    bars: style.stats?.bars ?? base.stats.bars,
    time: style.stats?.time ?? base.stats.time,
    distance: style.stats?.distance ?? base.stats.distance,
    angle: style.stats?.angle ?? base.stats.angle,
    position: style.stats?.position ?? base.stats.position,
    alwaysShow: style.stats?.alwaysShow ?? base.stats.alwaysShow,
  };
  const border: ResolvedBorderStyle = {
    ...style.border,
    enabled: style.border?.enabled ?? base.border.enabled,
    color: style.border?.color ?? base.border.color,
    width: style.border?.width ?? base.border.width,
    dash: style.border?.dash ?? base.border.dash,
  };
  const fib: ResolvedFibStyle = {
    ...style.fib,
    levels: style.fib?.levels ? cloneFibLevels(style.fib.levels) : base.fib.levels,
    reverse: style.fib?.reverse ?? base.fib.reverse,
    logLevels: style.fib?.logLevels ?? base.fib.logLevels,
    showLabels: style.fib?.showLabels ?? base.fib.showLabels,
    showPrices: style.fib?.showPrices ?? base.fib.showPrices,
    asPercent: style.fib?.asPercent ?? base.fib.asPercent,
    labelH: style.fib?.labelH ?? base.fib.labelH,
    labelV: style.fib?.labelV ?? base.fib.labelV,
    trendLine: style.fib?.trendLine ?? base.fib.trendLine,
  };
  const position: ResolvedPositionOptions = {
    ...style.position,
    account: style.position?.account ?? base.position.account,
    lot: style.position?.lot ?? base.position.lot,
    risk: style.position?.risk ?? base.position.risk,
    riskPercent: style.position?.riskPercent ?? base.position.riskPercent,
    leverage: style.position?.leverage ?? base.position.leverage,
    qtyPrecision: style.position?.qtyPrecision ?? base.position.qtyPrecision,
    compact: style.position?.compact ?? base.position.compact,
    alwaysStats: style.position?.alwaysStats ?? base.position.alwaysStats,
    profit: style.position?.profit ?? base.position.profit,
    stop: style.position?.stop ?? base.position.stop,
    success: style.position?.success ?? base.position.success,
    failure: style.position?.failure ?? base.position.failure,
    label: style.position?.label ?? base.position.label,
  };
  const measure: ResolvedMeasureOptions = {
    ...style.measure,
    price: style.measure?.price ?? base.measure.price,
    percent: style.measure?.percent ?? base.measure.percent,
    ticks: style.measure?.ticks ?? base.measure.ticks,
    bars: style.measure?.bars ?? base.measure.bars,
    time: style.measure?.time ?? base.measure.time,
    volume: style.measure?.volume ?? base.measure.volume,
    label: style.measure?.label ?? base.measure.label,
  };

  return {
    ...style,
    stroke,
    fill,
    text,
    extendLeft: style.extendLeft ?? base.extendLeft,
    extendRight: style.extendRight ?? base.extendRight,
    middleLine,
    headStart: style.headStart ?? base.headStart,
    headEnd: style.headEnd ?? base.headEnd,
    middlePoint: style.middlePoint ?? base.middlePoint,
    priceLabels: style.priceLabels ?? base.priceLabels,
    stats,
    pitchforkLevels:
      style.pitchforkLevels?.length === PITCHFORK_LEVEL_COUNT
        ? cloneChannelLevels(style.pitchforkLevels)
        : base.pitchforkLevels,
    channelLevels:
      style.channelLevels?.length === CHANNEL_LEVEL_COUNT
        ? cloneChannelLevels(style.channelLevels)
        : base.channelLevels,
    useOneColor: style.useOneColor ?? base.useOneColor,
    timeLabel: style.timeLabel ?? base.timeLabel,
    hideText: style.hideText ?? base.hideText,
    border,
    wrap: style.wrap ?? base.wrap,
    boxWidth: style.boxWidth ?? base.boxWidth,
    fib,
    position,
    measure,
  };
}

/**
 * Resolves a stored drawing's sparse `style` over `DRAWING_STYLE_DEFAULTS`.
 * Every absent field takes its value in `DRAWING_STYLE_DEFAULTS`, as `@md/protocol/drawing`
 * specifies.
 */
export function resolveStyle(drawing: Pick<Drawing, 'style'>): ResolvedDrawingStyle {
  return resolveDrawingStyle(drawing.style);
}

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function sanitizeWidth(value: number, fallback: number): number {
  return clampFinite(value, STROKE_WIDTH_LIMITS.min, STROKE_WIDTH_LIMITS.max, fallback);
}

function sanitizeRatio(value: number, fallback: number): number {
  return clampFinite(value, -MAX_LEVEL_RATIO, MAX_LEVEL_RATIO, fallback);
}

function sanitizeFibLevels(levels: readonly FibLevel[]): FibLevel[] {
  const clean: FibLevel[] = [];
  for (const level of levels) {
    if (clean.length >= MAX_FIB_LEVELS) break;
    if (!Number.isFinite(level.ratio)) continue;
    const ratio = Math.max(-MAX_LEVEL_RATIO, Math.min(MAX_LEVEL_RATIO, level.ratio));
    const width = sanitizeWidth(level.width, 2);
    // A Gann arc's `alt` (a field the protocol does not model yet) tells two arcs of one ratio
    // apart, so only a level with the same ratio and the same `alt` (absent is `false`, as in
    // Rust) is a repeat.
    const alt = (level as { alt?: unknown }).alt ?? false;
    if (
      clean.some(
        (kept) => kept.ratio === ratio && ((kept as { alt?: unknown }).alt ?? false) === alt,
      )
    ) {
      continue;
    }
    clean.push({ ...level, ratio, width });
  }
  return clean;
}

/**
 * Returns `style` resolved and brought into renderer-safe ranges (`DrawingStyle::sanitized`):
 * finite clamped widths, font sizes, level ratios, box width, fib levels and position sizing.
 */
export function sanitizeStyle(style: DrawingStyle): ResolvedDrawingStyle {
  const resolved = resolveDrawingStyle(style);
  resolved.stroke.width = sanitizeWidth(resolved.stroke.width, 2);
  resolved.middleLine.width = sanitizeWidth(resolved.middleLine.width, 1);
  resolved.border.width = sanitizeWidth(resolved.border.width, 1);

  resolved.pitchforkLevels = resolved.pitchforkLevels.map((level, index) => ({
    ...level,
    ratio: sanitizeRatio(level.ratio, PITCHFORK_DEFAULT_LEVELS[index]?.ratio ?? 1),
    line: { ...level.line, width: sanitizeWidth(level.line.width, 2) },
  }));
  resolved.channelLevels = resolved.channelLevels.map((level, index) => ({
    ...level,
    ratio: sanitizeRatio(level.ratio, CHANNEL_DEFAULT_LEVELS[index]?.ratio ?? 0.25),
    line: { ...level.line, width: sanitizeWidth(level.line.width, 1) },
  }));

  resolved.boxWidth = clampFinite(resolved.boxWidth, 0, MAX_BOX_WIDTH, 0);
  resolved.text.size = clampFinite(
    resolved.text.size,
    TEXT_SIZE_LIMITS.min,
    TEXT_SIZE_LIMITS.max,
    14,
  );

  const posDefaults = DRAWING_STYLE_DEFAULTS.position;
  resolved.position.account = clampFinite(
    resolved.position.account,
    0,
    MAX_ACCOUNT,
    posDefaults.account,
  );
  resolved.position.lot = clampFinite(resolved.position.lot, 1e-9, 1e9, posDefaults.lot);
  const riskLimit = resolved.position.riskPercent ? 100 : MAX_ACCOUNT;
  resolved.position.risk = clampFinite(resolved.position.risk, 0, riskLimit, posDefaults.risk);
  resolved.position.leverage = clampFinite(
    resolved.position.leverage,
    0.01,
    1_000,
    posDefaults.leverage,
  );
  resolved.position.qtyPrecision = Math.max(
    0,
    Math.min(
      8,
      Number.isFinite(resolved.position.qtyPrecision)
        ? Math.trunc(resolved.position.qtyPrecision)
        : posDefaults.qtyPrecision,
    ),
  );

  resolved.fib.levels = sanitizeFibLevels(resolved.fib.levels);
  return resolved;
}

/**
 * Whether two level lists are the same, unknown fields included: a list that differs from the
 * defaults only in a field a newer version wrote must still be written, or that field is lost.
 */
function levelsEqual(a: readonly object[], b: readonly object[]): boolean {
  return a.length === b.length && a.every((level, index) => sameValue(level, b[index]));
}

/** Structural equality of the plain values a level holds (numbers, strings, flags, objects). */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && levelsEqual(a, b);
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x).filter((key) => x[key] !== undefined);
  return (
    keys.length === Object.keys(y).filter((key) => y[key] !== undefined).length &&
    keys.every((key) => sameValue(x[key], y[key]))
  );
}

function compactObject<T extends Record<string, unknown>>(
  value: T | undefined,
  defaults: Record<string, unknown>,
): Partial<T> | undefined {
  if (!value) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    if (Object.hasOwn(defaults, key)) {
      if (entry !== defaults[key]) {
        out[key] = entry;
      }
    } else {
      // Preserve unknown fields from newer versions.
      out[key] = entry;
    }
  }
  return Object.keys(out).length > 0 ? (out as Partial<T>) : undefined;
}

const KNOWN_STYLE_KEYS = new Set([
  'stroke',
  'fill',
  'text',
  'extendLeft',
  'extendRight',
  'middleLine',
  'headStart',
  'headEnd',
  'middlePoint',
  'priceLabels',
  'stats',
  'pitchforkLevels',
  'channelLevels',
  'useOneColor',
  'timeLabel',
  'hideText',
  'border',
  'wrap',
  'boxWidth',
  'fib',
  'position',
  'measure',
]);

/**
 * Strips every known field of `style` that equals `DRAWING_STYLE_DEFAULTS`, producing the minimal
 * sparse `DrawingStyle` that writers persist. Any unknown fields on the style or its nested
 * objects are preserved verbatim.
 */
export function compactStyle(style: DrawingStyle): DrawingStyle {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(style)) {
    if (!KNOWN_STYLE_KEYS.has(key) && value !== undefined) {
      out[key] = value;
    }
  }

  const stroke = compactObject<StrokeStyle>(style.stroke, DRAWING_STYLE_DEFAULTS.stroke);
  if (stroke) out.stroke = stroke;
  const fill = compactObject<FillStyle>(style.fill, DRAWING_STYLE_DEFAULTS.fill);
  if (fill) out.fill = fill;
  const text = compactObject<TextStyle>(style.text, DRAWING_STYLE_DEFAULTS.text);
  if (text) out.text = text;
  if (style.extendLeft !== undefined && style.extendLeft !== DRAWING_STYLE_DEFAULTS.extendLeft) {
    out.extendLeft = style.extendLeft;
  }
  if (style.extendRight !== undefined && style.extendRight !== DRAWING_STYLE_DEFAULTS.extendRight) {
    out.extendRight = style.extendRight;
  }
  const middleLine = compactObject<MiddleLineStyle>(
    style.middleLine,
    DRAWING_STYLE_DEFAULTS.middleLine,
  );
  if (middleLine) out.middleLine = middleLine;
  if (style.headStart !== undefined && style.headStart !== DRAWING_STYLE_DEFAULTS.headStart) {
    out.headStart = style.headStart;
  }
  if (style.headEnd !== undefined && style.headEnd !== DRAWING_STYLE_DEFAULTS.headEnd) {
    out.headEnd = style.headEnd;
  }
  if (style.middlePoint !== undefined && style.middlePoint !== DRAWING_STYLE_DEFAULTS.middlePoint) {
    out.middlePoint = style.middlePoint;
  }
  if (style.priceLabels !== undefined && style.priceLabels !== DRAWING_STYLE_DEFAULTS.priceLabels) {
    out.priceLabels = style.priceLabels;
  }
  const stats = compactObject<LineStats>(style.stats, DRAWING_STYLE_DEFAULTS.stats);
  if (stats) out.stats = stats;
  if (
    style.pitchforkLevels &&
    !levelsEqual(style.pitchforkLevels, DRAWING_STYLE_DEFAULTS.pitchforkLevels)
  ) {
    out.pitchforkLevels = cloneChannelLevels(style.pitchforkLevels);
  }
  if (
    style.channelLevels &&
    !levelsEqual(style.channelLevels, DRAWING_STYLE_DEFAULTS.channelLevels)
  ) {
    out.channelLevels = cloneChannelLevels(style.channelLevels);
  }
  if (style.useOneColor !== undefined && style.useOneColor !== DRAWING_STYLE_DEFAULTS.useOneColor) {
    out.useOneColor = style.useOneColor;
  }
  if (style.timeLabel !== undefined && style.timeLabel !== DRAWING_STYLE_DEFAULTS.timeLabel) {
    out.timeLabel = style.timeLabel;
  }
  if (style.hideText !== undefined && style.hideText !== DRAWING_STYLE_DEFAULTS.hideText) {
    out.hideText = style.hideText;
  }
  const border = compactObject<BorderStyle>(style.border, DRAWING_STYLE_DEFAULTS.border);
  if (border) out.border = border;
  if (style.wrap !== undefined && style.wrap !== DRAWING_STYLE_DEFAULTS.wrap) {
    out.wrap = style.wrap;
  }
  if (style.boxWidth !== undefined && style.boxWidth !== DRAWING_STYLE_DEFAULTS.boxWidth) {
    out.boxWidth = style.boxWidth;
  }
  if (style.fib) {
    const fibOut: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(style.fib)) {
      if (value === undefined) continue;
      if (key === 'levels') {
        if (!levelsEqual(value as FibLevel[], FIB_RETRACEMENT_LEVELS)) {
          fibOut.levels = cloneFibLevels(value as FibLevel[]);
        }
      } else if (Object.hasOwn(DRAWING_STYLE_DEFAULTS.fib, key)) {
        const defVal = DRAWING_STYLE_DEFAULTS.fib[key as keyof typeof DRAWING_STYLE_DEFAULTS.fib];
        if (value !== defVal) {
          fibOut[key] = value;
        }
      } else {
        fibOut[key] = value;
      }
    }
    if (Object.keys(fibOut).length > 0) {
      out.fib = fibOut as FibStyle;
    }
  }
  const position = compactObject<PositionOptions>(style.position, DRAWING_STYLE_DEFAULTS.position);
  if (position) out.position = position;
  const measure = compactObject<MeasureOptions>(style.measure, DRAWING_STYLE_DEFAULTS.measure);
  if (measure) out.measure = measure;

  return out as DrawingStyle;
}

/**
 * Each tool's own look before the user changes it (`Tool::default_style`).
 * Returns a fully resolved `ResolvedDrawingStyle` (which satisfies `DrawingStyle`); pass through
 * `compactStyle` when persisting a new drawing in sparse protocol form.
 */
export function defaultStyle(tool: AnyToolId): ResolvedDrawingStyle {
  const tinted = (color: PackedColor, fill: boolean): ResolvedDrawingStyle =>
    coloredStyle(color, DEFAULT_FILL_ALPHA, fill);

  const textBox = (
    fill: PackedColor,
    border: PackedColor,
    bordered: boolean,
  ): ResolvedDrawingStyle => {
    const style = coloredStyle(fill, fill & 0xff, true);
    style.text.color = 0xffffffff;
    style.border.color = border;
    style.border.enabled = bordered;
    return style;
  };

  const fibStyle = (
    target: AnyToolId,
    trend: PackedColor,
    dash: LineDash,
  ): ResolvedDrawingStyle => {
    const style = tinted(trend, true);
    style.stroke.dash = dash;
    style.text.size = 12;
    switch (target) {
      case 'fib_channel':
        style.fib.labelV = 'middle';
        break;
      case 'fib_time_zone':
      case 'fib_trend_time':
        style.fib.labelH = 'right';
        style.fib.showPrices = false;
        break;
      case 'fib_spiral':
        style.fib.levels = [];
        break;
      case 'gann_square_fixed':
        style.fib.showLabels = false;
        break;
      default:
        break;
    }
    return style;
  };

  const lineStyle = (change: (style: ResolvedDrawingStyle) => void): ResolvedDrawingStyle => {
    const style = tinted(STYLE_BLUE, false);
    style.text.valign = 'bottom';
    change(style);
    return style;
  };

  const patternStyle = (color: PackedColor, fillAlpha: number): ResolvedDrawingStyle => {
    const style = coloredStyle(color, fillAlpha, fillAlpha > 0);
    style.stroke.width = 2;
    style.text.color = 0xffffffff;
    style.text.size = 12;
    return style;
  };

  const waveStyle = (color: PackedColor): ResolvedDrawingStyle => {
    const style = coloredStyle(color, 0, false);
    style.stroke.width = 2;
    style.text.size = 14;
    style.text.bold = true;
    return style;
  };

  let style: ResolvedDrawingStyle;
  switch (tool) {
    case 'brush':
      style = tinted(BRUSH_ORANGE, false);
      break;
    case 'highlighter':
      style = tinted(packRgba(242, 54, 69, DEFAULT_FILL_ALPHA), false);
      style.stroke.width = 20;
      break;
    case 'arrow_marker':
      style = tinted(packRgba(30, 83, 229, 255), false);
      style.text.size = 16;
      style.text.bold = true;
      break;
    case 'arrow':
      style = tinted(STYLE_BLUE, false);
      style.headEnd = 'arrow';
      break;
    case 'arrow_mark_up':
      style = tinted(packRgba(8, 153, 129, 255), false);
      break;
    case 'arrow_mark_down':
      style = tinted(packRgba(204, 47, 60, 255), false);
      break;
    case 'rectangle':
      style = tinted(packRgba(156, 39, 176, 255), true);
      style.middleLine.dash = 'dashed';
      break;
    case 'rotated_rectangle':
      style = tinted(packRgba(76, 175, 80, 255), true);
      break;
    case 'path':
      style = tinted(STYLE_BLUE, false);
      style.headEnd = 'arrow';
      break;
    case 'circle':
      style = tinted(packRgba(255, 152, 0, 255), true);
      break;
    case 'ellipse':
      style = tinted(packRgba(242, 54, 69, 255), true);
      break;
    case 'polyline':
      style = tinted(packRgba(0, 188, 212, 255), true);
      break;
    case 'triangle':
      style = tinted(packRgba(8, 153, 129, 255), true);
      break;
    case 'arc':
      style = tinted(packRgba(233, 30, 99, 255), true);
      break;
    case 'curve':
      style = tinted(STYLE_BLUE, false);
      break;
    case 'double_curve':
      style = tinted(packRgba(103, 58, 183, 255), false);
      break;
    case 'trend_line':
      style = trendLineStyle();
      break;
    case 'ray':
      style = lineStyle((s) => {
        s.extendRight = true;
        s.stats.position = 'right';
      });
      break;
    case 'extended_line':
      style = lineStyle((s) => {
        s.extendLeft = true;
        s.extendRight = true;
        s.stats.position = 'right';
      });
      break;
    case 'info_line':
      style = lineStyle((s) => {
        s.stats = {
          priceRange: true,
          percent: true,
          bars: true,
          time: true,
          distance: true,
          angle: true,
          position: 'center',
          alwaysShow: true,
        };
      });
      break;
    case 'trend_angle':
      style = lineStyle((s) => {
        s.text.size = 12;
        s.stats.position = 'right';
      });
      break;
    case 'horizontal_line':
    case 'horizontal_ray':
      style = lineStyle((s) => {
        s.text.size = 12;
        s.text.valign = 'top';
        s.priceLabels = true;
      });
      break;
    case 'vertical_line':
      style = lineStyle((s) => {
        s.text.align = 'right';
        s.text.valign = 'top';
        s.text.orientation = 'vertical';
        s.timeLabel = true;
      });
      break;
    case 'crossline':
      style = lineStyle((s) => {
        s.priceLabels = true;
        s.timeLabel = true;
      });
      break;
    case 'parallel_channel':
      style = tinted(STYLE_BLUE, true);
      style.middleLine.enabled = true;
      style.middleLine.width = 1;
      style.middleLine.dash = 'dashed';
      style.text.align = 'left';
      style.text.valign = 'bottom';
      break;
    case 'flat_channel':
    case 'disjoint_channel': {
      const color =
        tool === 'flat_channel' ? packRgba(255, 152, 0, 255) : packRgba(8, 153, 129, 255);
      style = tinted(color, true);
      style.text.align = 'left';
      style.text.valign = 'bottom';
      break;
    }
    case 'regression_trend':
      style = tinted(STYLE_BLUE, true);
      style.fill.color = packRgba(41, 98, 255, 77);
      break;
    case 'pitchfork':
    case 'schiff_pitchfork':
    case 'modified_schiff_pitchfork':
    case 'inside_pitchfork':
      style = tinted(packRgba(242, 54, 69, 255), true);
      style.fill.color = packRgba(242, 54, 69, DEFAULT_FILL_ALPHA);
      break;
    case 'text':
      style = tinted(STYLE_BLUE, false);
      style.fill.color = packRgba(41, 98, 255, 64);
      style.border.color = packRgba(112, 112, 112, 255);
      style.boxWidth = 200;
      style.text.align = 'left';
      break;
    case 'comment':
      style = textBox(STYLE_BLUE, STYLE_BLUE, true);
      style.text.size = 16;
      break;
    case 'price_label':
      style = textBox(STYLE_BLUE, STYLE_BLUE, true);
      style.text.bold = true;
      break;
    case 'flag_mark':
      style = tinted(STYLE_BLUE, false);
      break;
    case 'note':
      style = textBox(packRgba(41, 98, 255, 179), STYLE_BLUE, true);
      style.stroke.color = STYLE_BLUE;
      style.stroke.width = 1.5;
      break;
    case 'price_note':
      style = textBox(STYLE_BLUE, STYLE_BLUE, true);
      style.stroke.color = STYLE_BLUE;
      style.stroke.width = 1.5;
      style.text.bold = true;
      break;
    case 'table':
      style = tinted(packRgba(230, 234, 242, 255), true);
      style.fill.color = packRgba(38, 43, 56, 235);
      style.border.enabled = true;
      style.border.color = packRgba(112, 125, 150, 255);
      style.text.size = 13;
      style.text.align = 'left';
      break;
    case 'callout':
      style = textBox(packRgba(0, 151, 167, 179), packRgba(0, 151, 167, 255), true);
      style.border.width = 2;
      style.boxWidth = 200;
      break;
    case 'signpost':
      style = textBox(STYLE_BLUE, STYLE_BLUE, false);
      style.stroke.color = STYLE_BLUE;
      style.stroke.width = 1.5;
      style.text.size = 12;
      break;
    case 'pin':
      style = textBox(packRgba(41, 98, 255, 179), STYLE_BLUE, false);
      style.stroke.color = STYLE_BLUE;
      style.wrap = true;
      style.boxWidth = 220;
      style.text.align = 'left';
      style.text.valign = 'top';
      break;
    case 'xabcd_pattern':
      style = patternStyle(packRgba(8, 153, 129, 255), 38);
      break;
    case 'cypher_pattern':
      style = patternStyle(STYLE_BLUE, 38);
      break;
    case 'head_and_shoulders':
      style = patternStyle(packRgba(8, 153, 129, 255), 38);
      break;
    case 'abcd_pattern':
      style = patternStyle(packRgba(8, 153, 129, 255), 0);
      break;
    case 'triangle_pattern':
      style = patternStyle(packRgba(103, 58, 183, 255), 38);
      break;
    case 'three_drives_pattern':
      style = patternStyle(packRgba(103, 58, 183, 255), 128);
      style.fill.color = packRgba(149, 40, 204, 128);
      break;
    case 'elliott_impulse':
    case 'elliott_correction':
      style = waveStyle(packRgba(61, 133, 198, 255));
      break;
    case 'elliott_triangle':
      style = waveStyle(packRgba(255, 152, 0, 255));
      break;
    case 'elliott_double_combo':
    case 'elliott_triple_combo':
      style = waveStyle(packRgba(106, 168, 79, 255));
      break;
    case 'cyclic_lines':
      style = tinted(packRgba(128, 204, 219, 255), false);
      style.stroke.width = 1;
      break;
    case 'time_cycles':
      style = tinted(packRgba(21, 153, 128, 255), true);
      style.fill.color = packRgba(106, 168, 79, 128);
      break;
    case 'sine_line':
      style = tinted(packRgba(21, 153, 128, 255), false);
      break;
    case 'long_position':
    case 'short_position':
      style = tinted(packRgba(128, 128, 128, 255), false);
      style.stroke.width = 1;
      style.text.color = 0xffffffff;
      style.text.size = 12;
      style.priceLabels = true;
      break;
    case 'position_forecast':
      style = tinted(STYLE_BLUE, false);
      style.stroke.width = 2;
      style.text.color = 0xffffffff;
      style.text.size = 12;
      break;
    case 'bars_pattern':
      style = tinted(STYLE_BLUE, false);
      break;
    case 'ghost_feed':
      style = baseStyleDefaults();
      break;
    case 'sector':
      style = tinted(STYLE_BLUE, true);
      break;
    case 'anchored_vwap':
      style = tinted(packRgba(30, 136, 229, 255), false);
      style.stroke.width = 1;
      break;
    case 'fixed_range_volume_profile':
    case 'anchored_volume_profile':
      style = baseStyleDefaults();
      break;
    case 'price_range':
    case 'date_range':
    case 'date_and_price_range':
      style = tinted(STYLE_BLUE, true);
      style.stroke.width = 2;
      style.fill.color = packRgba(41, 98, 255, 102);
      style.text.size = 12;
      break;
    case 'fib_retracement':
    case 'fib_extension':
    case 'fib_trend_time':
    case 'fib_circles':
    case 'fib_speed_arcs':
      style = fibStyle(tool, packRgba(120, 123, 134, 255), 'dashed');
      break;
    case 'fib_speed_fan':
    case 'fib_channel':
      style = fibStyle(tool, packRgba(120, 123, 134, 255), 'solid');
      break;
    case 'fib_spiral':
      style = fibStyle(tool, packRgba(0, 188, 212, 255), 'solid');
      style.stroke.width = 1;
      style.fill.enabled = false;
      break;
    case 'fib_wedge':
      style = fibStyle(tool, packRgba(128, 128, 128, 255), 'solid');
      break;
    case 'gann_box':
    case 'gann_square_fixed':
    case 'gann_square':
    case 'gann_fan':
      style = fibStyle(tool, packRgba(120, 123, 134, 255), 'solid');
      style.fill.enabled = tool === 'gann_fan' || tool === 'gann_box';
      style.text.color = packRgba(120, 123, 134, 255);
      break;
    case 'pitchfan':
      style = fibStyle(tool, packRgba(242, 54, 69, 255), 'solid');
      break;
    case 'fib_time_zone':
      style = fibStyle(tool, packRgba(128, 128, 128, 255), 'dashed');
      style.stroke.width = 1;
      style.fill.enabled = false;
      break;
    case 'cursor':
    case 'ruler':
    case 'image':
    case 'post':
      style = baseStyleDefaults();
      break;
  }
  return style;
}

/** Convenience: `compactStyle(defaultStyle(tool))` for storing a freshly placed drawing. */
export function defaultSparseStyle(tool: AnyToolId): DrawingStyle {
  return compactStyle(defaultStyle(tool));
}
