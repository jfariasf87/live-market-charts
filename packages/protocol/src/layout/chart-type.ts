// Ported from DegenView src/model/chart/{kind,appearance,price_format}.rs (GPL-3.0-only).
// How a chart draws its bars: the chart type, every type's own settings and the chart's colours.
// A chart keeps the settings of every type, so switching away and back finds them as they were.
import { z } from 'zod';
import { PackedColor } from '../base/index.ts';
import type { Known } from './known.ts';

/**
 * How a chart draws its bars: DegenView's `ChartType` in its stored spelling (`ChartType::slug`),
 * in the order of the chart-type menu (`ChartType::ALL`). Closed: a name outside it is refused.
 */
export const CHART_TYPES = [
  'candles',
  'hollow_candles',
  'bars',
  'high_low_bars',
  'volume_candles',
  'line',
  'line_with_markers',
  'step_line',
  'area',
  'hlc_area',
  'baseline',
  'columns',
  'heikin_ashi',
  'renko',
  'line_break',
  'kagi',
  'point_and_figure',
  'range',
] as const;
export const ChartType = z.enum(CHART_TYPES);
export type ChartType = z.infer<typeof ChartType>;

/** The types v1 draws. The others are valid, and the app lists them as "not available yet". */
export const V1_CHART_TYPES = [
  'candles',
  'hollow_candles',
  'bars',
  'line',
  'area',
  'baseline',
  'columns',
  'heikin_ashi',
  'renko',
  'line_break',
] as const satisfies readonly ChartType[];

/** The sections of the chart-type menu, in order (DegenView's `ChartGroup::ALL`). */
export const CHART_GROUPS = ['standard', 'lines_and_areas', 'price_based'] as const;
export type ChartGroup = (typeof CHART_GROUPS)[number];

/**
 * The menu section of every type (`ChartType::group`). The price-based types build their own bars
 * from the provider's (`model::chart::synthetic`), and scripts run over those; their slots are
 * price moves, not time, so they neither link to other charts nor take compared markets.
 */
export const CHART_TYPE_GROUP = {
  candles: 'standard',
  hollow_candles: 'standard',
  bars: 'standard',
  high_low_bars: 'standard',
  volume_candles: 'standard',
  line: 'lines_and_areas',
  line_with_markers: 'lines_and_areas',
  step_line: 'lines_and_areas',
  area: 'lines_and_areas',
  hlc_area: 'lines_and_areas',
  baseline: 'lines_and_areas',
  columns: 'lines_and_areas',
  heikin_ashi: 'price_based',
  renko: 'price_based',
  line_break: 'price_based',
  kagi: 'price_based',
  point_and_figure: 'price_based',
  range: 'price_based',
} as const satisfies Record<ChartType, ChartGroup>;

/** The value of a bar a line, area, baseline, column or compared-market line follows. */
export const PRICE_SOURCES = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4'] as const;
export const PriceSource = z.enum(PRICE_SOURCES);
export type PriceSource = z.infer<typeof PriceSource>;

/** A line's pattern (DegenView's `LineDash`), shared by charts, the canvas, overlays and drawings. */
export const LINE_DASHES = ['solid', 'dashed', 'dotted'] as const;
export const LineDash = z.enum(LINE_DASHES);
export type LineDash = z.infer<typeof LineDash>;

/** A line width of the chart's own series, in points (DegenView clamps them to `1..=4`). */
const SeriesWidth = z.number().int().min(1).max(4);

/**
 * Colours and switches of a candle body, its border and its wick (`CandleSettings`). A colour that
 * is absent follows the chart's palette (`ChartStyle.bullish` / `bearish`) for the body, and the
 * body colour for the border and the wick.
 */
export const CandleSettings = z.looseObject({
  /** Draw the body. Default `true`. */
  body: z.boolean().optional(),
  /** Draw the border. Default `true`. A hollow candle keeps its outline either way. */
  border: z.boolean().optional(),
  /** Draw the wick. Default `true`. */
  wick: z.boolean().optional(),
  upBody: PackedColor.optional(),
  downBody: PackedColor.optional(),
  upBorder: PackedColor.optional(),
  downBorder: PackedColor.optional(),
  upWick: PackedColor.optional(),
  downWick: PackedColor.optional(),
  /** Colour a bar by its close against the previous close instead of its open. Default `false`. */
  colorByPreviousClose: z.boolean().optional(),
});
export type CandleSettings = Known<z.infer<typeof CandleSettings>>;

/** OHLC and high-low bars (`BarSettings`). An absent colour follows the chart's palette. */
export const BarSettings = z.looseObject({
  /** Draw the stem one pixel wide whatever the zoom. Default `false`. */
  thin: z.boolean().optional(),
  /** The open tick on the left and the close tick on the right. Default `true`. */
  ticks: z.boolean().optional(),
  up: PackedColor.optional(),
  down: PackedColor.optional(),
  /** Default `false`. */
  colorByPreviousClose: z.boolean().optional(),
  /** High-low bars only: label the highest high and the lowest low on screen. Default `false`. */
  labels: z.boolean().optional(),
});
export type BarSettings = Known<z.infer<typeof BarSettings>>;

/** Line, line with markers and step line (`LineSettings`). */
export const LineSettings = z.looseObject({
  /** Default `close`. */
  source: PriceSource.optional(),
  /** Absent follows the theme's line colour. */
  color: PackedColor.optional(),
  /** In points, 1 to 4. Default `2`. */
  width: SeriesWidth.optional(),
  /** Default `solid`. */
  dash: LineDash.optional(),
  /** Radius of the markers of a line with markers, in points, 1 to 8. Default `3`. */
  markerSize: z.number().int().min(1).max(8).optional(),
});
export type LineSettings = Known<z.infer<typeof LineSettings>>;

/** Area (`AreaSettings`): the line, and a fill from `top` at the line to `bottom` at the foot. */
export const AreaSettings = z.looseObject({
  /** Default `close`. */
  source: PriceSource.optional(),
  /** Absent follows the theme's line colour. */
  line: PackedColor.optional(),
  /** Default `2`. */
  width: SeriesWidth.optional(),
  /** Absent is the line's colour at 38 % opacity. */
  top: PackedColor.optional(),
  /** Absent is the line's colour, fully transparent. */
  bottom: PackedColor.optional(),
});
export type AreaSettings = Known<z.infer<typeof AreaSettings>>;

/** HLC area (`HlcAreaSettings`). */
export const HlcAreaSettings = z.looseObject({
  /** Absent follows the chart's up colour. */
  highLine: PackedColor.optional(),
  /** Absent follows the chart's down colour. */
  lowLine: PackedColor.optional(),
  /** Absent is the theme's neutral grey. */
  closeLine: PackedColor.optional(),
  /** The fill between the high and close lines; absent is the high line at 18 % opacity. */
  highFill: PackedColor.optional(),
  /** The fill between the close and low lines; absent is the low line at 18 % opacity. */
  lowFill: PackedColor.optional(),
  /** Default `2`. */
  width: SeriesWidth.optional(),
});
export type HlcAreaSettings = Known<z.infer<typeof HlcAreaSettings>>;

/** Baseline (`BaselineSettings`). */
export const BaselineSettings = z.looseObject({
  /** Default `close`. */
  source: PriceSource.optional(),
  /** Where the baseline sits, in percent of the plot's height from its bottom. Default `50`. */
  levelPercent: z.number().min(0).max(100).optional(),
  /** The line above the baseline; absent follows the chart's up colour. */
  topLine: PackedColor.optional(),
  /** The line below the baseline; absent follows the chart's down colour. */
  bottomLine: PackedColor.optional(),
  /** Absent is the top line's colour at 30 % opacity. */
  topFill: PackedColor.optional(),
  /** Absent is the bottom line's colour at 30 % opacity. */
  bottomFill: PackedColor.optional(),
  /** Default `2`. */
  width: SeriesWidth.optional(),
});
export type BaselineSettings = Known<z.infer<typeof BaselineSettings>>;

/** Columns (`ColumnSettings`). An absent colour follows the chart's palette. */
export const ColumnSettings = z.looseObject({
  /** Default `close`. */
  source: PriceSource.optional(),
  up: PackedColor.optional(),
  down: PackedColor.optional(),
  /** Default `true`: columns compare each close with the one before. */
  colorByPreviousClose: z.boolean().optional(),
});
export type ColumnSettings = Known<z.infer<typeof ColumnSettings>>;

/** How a brick, reversal or range size is chosen (`SizeMethod`). */
export const SIZE_METHODS = ['traditional', 'atr', 'percent'] as const;
export const SizeMethod = z.enum(SIZE_METHODS);
export type SizeMethod = z.infer<typeof SizeMethod>;

/**
 * A brick, reversal or range size: the method and the value each method reads (`SizeRule`). ATR and
 * percentage sizes read the newest bar, so the construction depends on the series alone.
 */
export const SizeRule = z.looseObject({
  /** Default `atr`, except a range chart's, whose default is `percent`. */
  method: SizeMethod.optional(),
  /** `traditional`: the size in price units. Default `1`. */
  amount: z.number().positive().optional(),
  /** `atr`: the averaging length, 1 to 500. Default `14`. */
  atrLength: z.number().int().min(1).max(500).optional(),
  /** `percent`: the size in percent of the newest close. Default `1`; a range chart's `0.5`. */
  percent: z.number().min(0.0001).max(100).optional(),
});
export type SizeRule = Known<z.infer<typeof SizeRule>>;

/** Which price of each source bar a price-based construction follows (`ConstructionSource`). */
export const CONSTRUCTION_SOURCES = ['close', 'high_low'] as const;
export const ConstructionSource = z.enum(CONSTRUCTION_SOURCES);
export type ConstructionSource = z.infer<typeof ConstructionSource>;

/** Renko (`RenkoSettings`). */
export const RenkoSettings = z.looseObject({
  /** The brick size. */
  size: SizeRule.optional(),
  /** Default `close`. */
  source: ConstructionSource.optional(),
  /** Draw the source bars' highs and lows as wicks on the bricks. Default `false`. */
  wicks: z.boolean().optional(),
  candle: CandleSettings.optional(),
});
export type RenkoSettings = Known<z.infer<typeof RenkoSettings>>;

/** Kagi (`KagiSettings`). An absent colour follows the chart's palette. */
export const KagiSettings = z.looseObject({
  /** The reversal amount. */
  size: SizeRule.optional(),
  /** Default `close`. */
  source: ConstructionSource.optional(),
  up: PackedColor.optional(),
  down: PackedColor.optional(),
  /** Default `3`. */
  width: SeriesWidth.optional(),
});
export type KagiSettings = Known<z.infer<typeof KagiSettings>>;

/** Line break (`LineBreakSettings`). */
export const LineBreakSettings = z.looseObject({
  /** How many previous lines a close has to break, 1 to 20. Default `3`. */
  lines: z.number().int().min(1).max(20).optional(),
  candle: CandleSettings.optional(),
});
export type LineBreakSettings = Known<z.infer<typeof LineBreakSettings>>;

/** Point and figure (`PointFigureSettings`). An absent colour follows the chart's palette. */
export const PointFigureSettings = z.looseObject({
  /** The box size. */
  size: SizeRule.optional(),
  /** Boxes a move against the column has to cover to start the next, 1 to 20. Default `3`. */
  reversal: z.number().int().min(1).max(20).optional(),
  /** Default `close`. */
  source: ConstructionSource.optional(),
  up: PackedColor.optional(),
  down: PackedColor.optional(),
  /** Default `false`. */
  outlines: z.boolean().optional(),
});
export type PointFigureSettings = Known<z.infer<typeof PointFigureSettings>>;

/** How a range chart draws its bars (`RangeLook`). */
export const RANGE_LOOKS = ['candles', 'bars'] as const;
export const RangeLook = z.enum(RANGE_LOOKS);
export type RangeLook = z.infer<typeof RangeLook>;

/** Range (`RangeSettings`). */
export const RangeSettings = z.looseObject({
  /** The high-to-low span a bar covers before the next opens. Default: 0.5 % of the newest close. */
  size: SizeRule.optional(),
  /** Default `candles`. */
  look: RangeLook.optional(),
  candle: CandleSettings.optional(),
  bars: BarSettings.optional(),
});
export type RangeSettings = Known<z.infer<typeof RangeSettings>>;

/** How a price under 0.001 is written on the chart: `0.0₅2784` or `0.000002784` (`SmallPrices`). */
export const SMALL_PRICES = ['zero_count', 'decimals'] as const;
export const SmallPrices = z.enum(SMALL_PRICES);
export type SmallPrices = z.infer<typeof SmallPrices>;

/** A colour of the chart's palette, which DegenView stores as opaque RGB. */
const OpaqueColor = PackedColor.refine((color) => color % 256 === 0xff, {
  message: 'The chart’s up and down colours are opaque.',
});

/**
 * How a chart looks apart from its canvas: the up/down palette, how prices read on its axis, and
 * every chart type's own settings (DegenView's `ChartAppearance` without `canvas`, plus the
 * per-type part of `ChartStyle`; the type itself is `ChartConfig.chartType`). Every field is
 * optional: an absent one takes its default, collected in `CHART_STYLE_DEFAULTS`. Writers leave
 * out what is at its default.
 */
export const ChartStyle = z.looseObject({
  /** The up colour every type falls back to. Default `0x30D158FF`. */
  bullish: OpaqueColor.optional(),
  /** The down colour every type falls back to. Default `0xFF453AFF`. */
  bearish: OpaqueColor.optional(),
  /** Fixed decimals of the price axis, 0 to 12. Absent: chosen from the price's magnitude. */
  axisDecimals: z.number().int().min(0).max(12).optional(),
  /** Default `zero_count`. */
  axisSmallPrices: SmallPrices.optional(),
  candles: CandleSettings.optional(),
  hollow: CandleSettings.optional(),
  bars: BarSettings.optional(),
  highLow: BarSettings.optional(),
  volumeCandles: CandleSettings.optional(),
  heikinAshi: CandleSettings.optional(),
  line: LineSettings.optional(),
  lineMarkers: LineSettings.optional(),
  stepLine: LineSettings.optional(),
  area: AreaSettings.optional(),
  hlcArea: HlcAreaSettings.optional(),
  baseline: BaselineSettings.optional(),
  columns: ColumnSettings.optional(),
  renko: RenkoSettings.optional(),
  kagi: KagiSettings.optional(),
  lineBreak: LineBreakSettings.optional(),
  pointFigure: PointFigureSettings.optional(),
  range: RangeSettings.optional(),
});
export type ChartStyle = Known<z.infer<typeof ChartStyle>>;

/** The `ChartStyle` field that holds each type's own settings (`ChartStyle::reset_selected`). */
export const CHART_TYPE_SETTINGS_KEY = {
  candles: 'candles',
  hollow_candles: 'hollow',
  bars: 'bars',
  high_low_bars: 'highLow',
  volume_candles: 'volumeCandles',
  line: 'line',
  line_with_markers: 'lineMarkers',
  step_line: 'stepLine',
  area: 'area',
  hlc_area: 'hlcArea',
  baseline: 'baseline',
  columns: 'columns',
  heikin_ashi: 'heikinAshi',
  renko: 'renko',
  line_break: 'lineBreak',
  kagi: 'kagi',
  point_and_figure: 'pointFigure',
  range: 'range',
} as const satisfies Record<ChartType, keyof ChartStyle>;

const CANDLE_DEFAULTS = {
  body: true,
  border: true,
  wick: true,
  colorByPreviousClose: false,
} satisfies CandleSettings;

const BAR_DEFAULTS = {
  thin: false,
  ticks: true,
  colorByPreviousClose: false,
  labels: false,
} satisfies BarSettings;

const LINE_DEFAULTS = {
  source: 'close',
  width: 2,
  dash: 'solid',
  markerSize: 3,
} satisfies LineSettings;

const SIZE_RULE_DEFAULTS = {
  method: 'atr',
  amount: 1,
  atrLength: 14,
  percent: 1,
} satisfies SizeRule;

/**
 * The value an absent `ChartStyle` field takes (`ChartAppearance::default`, `ChartStyle::default`).
 * Colours without an entry follow the palette or the theme, as each field says.
 */
export const CHART_STYLE_DEFAULTS = {
  bullish: 0x30d158ff,
  bearish: 0xff453aff,
  axisSmallPrices: 'zero_count',
  candles: CANDLE_DEFAULTS,
  hollow: CANDLE_DEFAULTS,
  bars: BAR_DEFAULTS,
  highLow: BAR_DEFAULTS,
  volumeCandles: CANDLE_DEFAULTS,
  heikinAshi: CANDLE_DEFAULTS,
  line: LINE_DEFAULTS,
  lineMarkers: LINE_DEFAULTS,
  stepLine: LINE_DEFAULTS,
  area: { source: 'close', width: 2 },
  hlcArea: { width: 2 },
  baseline: { source: 'close', levelPercent: 50, width: 2 },
  columns: { source: 'close', colorByPreviousClose: true },
  renko: { size: SIZE_RULE_DEFAULTS, source: 'close', wicks: false, candle: CANDLE_DEFAULTS },
  kagi: { size: SIZE_RULE_DEFAULTS, source: 'close', width: 3 },
  lineBreak: { lines: 3, candle: CANDLE_DEFAULTS },
  pointFigure: { size: SIZE_RULE_DEFAULTS, reversal: 3, source: 'close', outlines: false },
  range: {
    size: { ...SIZE_RULE_DEFAULTS, method: 'percent', percent: 0.5 },
    look: 'candles',
    candle: CANDLE_DEFAULTS,
    bars: BAR_DEFAULTS,
  },
} satisfies ChartStyle;
