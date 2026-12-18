// Ported from DegenView src/model/chart/kind.rs (GPL-3.0-only).
// How a chart draws its price data, the per-type settings that go with it, and the rules that
// decide which types are price-based, what scripts see, what each data source can draw, and how
// box/reversal/range sizes resolve.
//
// Pure: no DOM, no Node APIs, no I/O. The stored shapes live in `@md/protocol/layout` and
// `@md/protocol/pine`; this module fills sparse `ChartStyle` values with defaults, sanitizes stale
// rows, and provides every classification and resolution rule from DegenView's `kind.rs`.
import type { Candle, PackedColor, SourceId } from '@md/protocol/base';
import {
  type AreaSettings,
  type BarSettings,
  type BaselineSettings,
  type CandleSettings,
  CHART_STYLE_DEFAULTS,
  CHART_TYPE_GROUP,
  CHART_TYPE_SETTINGS_KEY,
  CHART_TYPES,
  type ChartGroup,
  type ChartStyle,
  type ChartType,
  type ColumnSettings,
  type ConstructionSource,
  type HlcAreaSettings,
  type KagiSettings,
  type LineBreakSettings,
  type LineSettings,
  type PointFigureSettings,
  type PriceSource,
  type RangeLook,
  type RangeSettings,
  type RenkoSettings,
  type SizeMethod,
  type SizeRule,
  type SmallPrices,
} from '@md/protocol/layout';
import { isPredictionSource } from '@md/protocol/market';
import type { ChartKind } from '@md/protocol/pine';
import { clamp } from '../canvas/numbers.ts';

export { LINE_DASH_LABELS } from '../canvas/index.ts';

/** `f64::MIN_POSITIVE`, the smallest normal double (matching Rust's `SizeRule::sanitized`). */
const MIN_POSITIVE = 2 ** -1022;

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  const whole = Number.isFinite(value) ? Math.trunc(value) : fallback;
  return clamp(whole, min, max);
}

function nullableColor(value: PackedColor | null | undefined): PackedColor | null {
  return value ?? null;
}

// MARK: Groups, data classes and labels

/** What the selector calls each chart-type section (`ChartGroup::label`). */
export const CHART_GROUP_LABELS = {
  standard: 'Standard',
  lines_and_areas: 'Lines & Areas',
  price_based: 'Price-Based',
} as const satisfies Record<ChartGroup, string>;

/** Which series a chart type reads, and so what a script on it sees (`DataClass`). */
export const DATA_CLASSES = ['standard_ohlc', 'standard_line', 'synthetic'] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

/** What the UI calls each chart type (`ChartType::label`). */
export const CHART_TYPE_LABELS = {
  candles: 'Candles',
  hollow_candles: 'Hollow Candles',
  bars: 'Bars',
  high_low_bars: 'High-Low Bars',
  volume_candles: 'Volume Candles',
  heikin_ashi: 'Heikin Ashi',
  renko: 'Renko',
  kagi: 'Kagi',
  line_break: 'Line Break',
  point_and_figure: 'Point & Figure',
  range: 'Range',
  line: 'Line',
  line_with_markers: 'Line with Markers',
  step_line: 'Step Line',
  area: 'Area',
  hlc_area: 'HLC Area',
  baseline: 'Baseline',
  columns: 'Columns',
} as const satisfies Record<ChartType, string>;

/** The display label of `type` (`ChartType::label`). */
export function chartTypeLabel(type: ChartType): string {
  return CHART_TYPE_LABELS[type];
}

/** Where `type` sits in the chart-type selector (`ChartType::group`). */
export function chartTypeGroup(type: ChartType): ChartGroup {
  return CHART_TYPE_GROUP[type];
}

/** Every chart type belonging to `group`, in menu order (`ChartType::in_group`). */
export function chartTypesInGroup(group: ChartGroup): ChartType[] {
  return CHART_TYPES.filter((type) => CHART_TYPE_GROUP[type] === group);
}

/** The series class `type` reads (`ChartType::data_class`). */
export function chartTypeDataClass(type: ChartType): DataClass {
  switch (CHART_TYPE_GROUP[type]) {
    case 'standard':
      return 'standard_ohlc';
    case 'lines_and_areas':
      return 'standard_line';
    case 'price_based':
      return 'synthetic';
  }
}

/** Whether `type` builds its own bars, which scripts and indicators then run over (`ChartType::is_synthetic`). */
export function isSyntheticChartType(type: ChartType): boolean {
  return chartTypeDataClass(type) === 'synthetic';
}

/** What Pine's `chart.is_*` reads on `type` (`ChartType::kind`). */
export function chartKindOf(type: ChartType): ChartKind {
  switch (type) {
    case 'heikin_ashi':
      return 'heikin_ashi';
    case 'renko':
      return 'renko';
    case 'kagi':
      return 'kagi';
    case 'line_break':
      return 'line_break';
    case 'point_and_figure':
      return 'point_and_figure';
    case 'range':
      return 'range';
    default:
      return 'standard';
  }
}

/** Whether `kind` reports standard OHLC to Pine scripts (`ChartKind::is_standard`). */
export function isStandardChartKind(kind: ChartKind): boolean {
  return kind === 'standard';
}

// MARK: Source capabilities

/**
 * Whether `source`'s data is drawn as a line rather than candles (`DataSource::is_line_chart`).
 * Prediction markets and CoinMarketCap indices have no open, high, low or volume.
 */
export function isLineChartSource(source: SourceId): boolean {
  return isPredictionSource(source) || source === 'coin_market_cap' || source === 'frankfurter';
}

/**
 * Whether `source` reports per-candle turnover for volume bars and Volume Candles
 * (`DataSource::provides_volume`). CoinGecko's OHLC endpoint and line-chart sources report none.
 */
export function sourceProvidesVolume(source: SourceId): boolean {
  switch (source) {
    case 'binance':
    case 'coinbase':
    case 'okx':
    case 'kraken':
    case 'bybit':
    case 'gate':
    case 'mexc':
    case 'binance_futures':
    case 'bybit_perp':
    case 'hyperliquid':
    case 'dex_screener':
    case 'alpaca':
      return true;
    case 'coin_gecko':
    case 'frankfurter':
    case 'polymarket':
    case 'kalshi':
    case 'coin_market_cap':
      return false;
  }
}

/**
 * Why `source` cannot show `type`, or `null` when it can (`ChartType::unsupported_reason`).
 */
export function unsupportedChartTypeReason(type: ChartType, source: SourceId): string | null {
  if (isLineChartSource(source)) {
    return 'This market is drawn as a line';
  }
  if (type === 'volume_candles' && !sourceProvidesVolume(source)) {
    return 'This source reports no volume';
  }
  return null;
}

/** Whether `source` can draw `type` (`ChartType::supported_by`). */
export function isChartTypeSupported(type: ChartType, source: SourceId): boolean {
  return unsupportedChartTypeReason(type, source) === null;
}

/** The type the chart can draw for `source`: `type` when supported, else plain candles (`ChartStyle::effective_type`). */
export function effectiveChartType(type: ChartType, source: SourceId): ChartType {
  return isChartTypeSupported(type, source) ? type : 'candles';
}

// MARK: Price sources, size methods and construction sources

/** What the settings call each price source (`PriceSource::label`). */
export const PRICE_SOURCE_LABELS = {
  open: 'Open',
  high: 'High',
  low: 'Low',
  close: 'Close',
  hl2: 'HL2',
  hlc3: 'HLC3',
  ohlc4: 'OHLC4',
} as const satisfies Record<PriceSource, string>;

/** The scalar value `source` reads from `bar` (`PriceSource::value`). */
export function priceSourceValue(source: PriceSource, bar: Candle): number {
  switch (source) {
    case 'open':
      return bar.open;
    case 'high':
      return bar.high;
    case 'low':
      return bar.low;
    case 'close':
      return bar.close;
    case 'hl2':
      return (bar.high + bar.low) / 2;
    case 'hlc3':
      return (bar.high + bar.low + bar.close) / 3;
    case 'ohlc4':
      return (bar.open + bar.high + bar.low + bar.close) / 4;
  }
}

/** What the settings call each size method (`SizeMethod::label`). */
export const SIZE_METHOD_LABELS = {
  traditional: 'Traditional',
  atr: 'ATR',
  percent: 'Percent of price',
} as const satisfies Record<SizeMethod, string>;

/** What the settings call each construction price source (`ConstructionSource::label`). */
export const CONSTRUCTION_SOURCE_LABELS = {
  close: 'Close',
  high_low: 'High/Low',
} as const satisfies Record<ConstructionSource, string>;

// MARK: Size rules and ATR

/** A `SizeRule` with every field filled (DegenView's `SizeRule`). */
export interface ResolvedSizeRule {
  readonly method: SizeMethod;
  readonly amount: number;
  readonly atrLength: number;
  readonly percent: number;
}

/** Default size rule for Renko, Kagi and Point & Figure (`SizeRule::default`). */
export const DEFAULT_SIZE_RULE: ResolvedSizeRule = {
  method: CHART_STYLE_DEFAULTS.renko.size.method,
  amount: CHART_STYLE_DEFAULTS.renko.size.amount,
  atrLength: CHART_STYLE_DEFAULTS.renko.size.atrLength,
  percent: CHART_STYLE_DEFAULTS.renko.size.percent,
};

/** Default size rule for Range bars (`RangeSettings::default().size`). */
export const DEFAULT_RANGE_SIZE_RULE: ResolvedSizeRule = {
  method: CHART_STYLE_DEFAULTS.range.size.method,
  amount: CHART_STYLE_DEFAULTS.range.size.amount,
  atrLength: CHART_STYLE_DEFAULTS.range.size.atrLength,
  percent: CHART_STYLE_DEFAULTS.range.size.percent,
};

/** Fills absent fields of a sparse `SizeRule` with `defaults`. */
export function resolveSizeRuleSettings(
  rule: SizeRule | ResolvedSizeRule | undefined,
  defaults: ResolvedSizeRule = DEFAULT_SIZE_RULE,
): ResolvedSizeRule {
  return {
    method: rule?.method ?? defaults.method,
    amount: rule?.amount ?? defaults.amount,
    atrLength: rule?.atrLength ?? defaults.atrLength,
    percent: rule?.percent ?? defaults.percent,
  };
}

/** Clamps hand-edited or stale values into the range the builders accept (`SizeRule::sanitized`). */
export function sanitizeSizeRule(
  rule: SizeRule | ResolvedSizeRule | undefined,
  defaults: ResolvedSizeRule = DEFAULT_SIZE_RULE,
): ResolvedSizeRule {
  const filled = resolveSizeRuleSettings(rule, defaults);
  return {
    method: filled.method,
    amount: Math.max(finiteOr(filled.amount, 1), MIN_POSITIVE),
    atrLength: clampInt(filled.atrLength, 1, 500, 14),
    percent: clamp(finiteOr(filled.percent, 1), 0.0001, 100),
  };
}

/**
 * Wilder's Average True Range over the newest `length` bars' worth of smoothing
 * (`average_true_range`). With fewer bars than `length`, the mean of the true ranges there are.
 */
export function averageTrueRange(bars: readonly Candle[], length: number): number {
  let average = 0;
  let count = 0;
  let previousClose: number | null = null;
  for (const bar of bars) {
    const range = bar.high - bar.low;
    const trueRange =
      previousClose !== null
        ? Math.max(range, Math.abs(bar.high - previousClose), Math.abs(bar.low - previousClose))
        : range;
    previousClose = bar.close;
    count += 1;
    if (count <= length) {
      average += (trueRange - average) / count;
    } else {
      average = (average * (length - 1) + trueRange) / length;
    }
  }
  return average;
}

/**
 * The size in price units over `bars`, or `null` when there is nothing to size from
 * (`SizeRule::resolve`).
 *
 * ATR and percentage sizes read the newest bar, so the size (and with it the whole construction) is
 * a function of the series alone and does not depend on what is visible.
 */
export function resolveSize(
  rule: SizeRule | ResolvedSizeRule | undefined,
  bars: readonly Candle[],
  defaults: ResolvedSizeRule = DEFAULT_SIZE_RULE,
): number | null {
  const last = bars[bars.length - 1];
  if (last === undefined) {
    return null;
  }
  const resolved = resolveSizeRuleSettings(rule, defaults);
  let size: number;
  switch (resolved.method) {
    case 'traditional':
      size = resolved.amount;
      break;
    case 'atr':
      size = averageTrueRange(bars, Math.max(Math.trunc(resolved.atrLength), 1));
      break;
    case 'percent':
      size = (Math.abs(last.close) * resolved.percent) / 100;
      break;
  }
  return Number.isFinite(size) && size > 0 ? size : null;
}

/** Where the baseline sits as a fraction of the plot's height from its bottom (`BaselineSettings::level_fraction`). */
export function baselineLevelFraction(
  settings: BaselineSettings | ResolvedBaselineSettings | undefined,
): number {
  const percent = settings?.levelPercent ?? CHART_STYLE_DEFAULTS.baseline.levelPercent;
  return clamp(finiteOr(percent, 50), 0, 100) / 100;
}

// MARK: Resolved ChartStyle

/** `T` with every field filled; nullable fields (`Colors`) are `null` when following the palette or theme. */
type Resolved<T, Colors extends keyof T = never> = {
  readonly [Key in Exclude<keyof T, Colors>]-?: Exclude<T[Key], undefined>;
} & {
  readonly [Key in Colors]-?: Exclude<T[Key], undefined> | null;
};

export type ResolvedCandleSettings = Resolved<
  CandleSettings,
  'upBody' | 'downBody' | 'upBorder' | 'downBorder' | 'upWick' | 'downWick'
>;
export type ResolvedBarSettings = Resolved<BarSettings, 'up' | 'down'>;
export type ResolvedLineSettings = Resolved<LineSettings, 'color'>;
export type ResolvedAreaSettings = Resolved<AreaSettings, 'line' | 'top' | 'bottom'>;
export type ResolvedHlcAreaSettings = Resolved<
  HlcAreaSettings,
  'highLine' | 'lowLine' | 'closeLine' | 'highFill' | 'lowFill'
>;
export type ResolvedBaselineSettings = Resolved<
  BaselineSettings,
  'topLine' | 'bottomLine' | 'topFill' | 'bottomFill'
>;
export type ResolvedColumnSettings = Resolved<ColumnSettings, 'up' | 'down'>;

export interface ResolvedRenkoSettings {
  readonly size: ResolvedSizeRule;
  readonly source: ConstructionSource;
  readonly wicks: boolean;
  readonly candle: ResolvedCandleSettings;
}

export interface ResolvedKagiSettings {
  readonly size: ResolvedSizeRule;
  readonly source: ConstructionSource;
  readonly up: PackedColor | null;
  readonly down: PackedColor | null;
  readonly width: number;
}

export interface ResolvedLineBreakSettings {
  readonly lines: number;
  readonly candle: ResolvedCandleSettings;
}

export interface ResolvedPointFigureSettings {
  readonly size: ResolvedSizeRule;
  readonly reversal: number;
  readonly source: ConstructionSource;
  readonly up: PackedColor | null;
  readonly down: PackedColor | null;
  readonly outlines: boolean;
}

export interface ResolvedRangeSettings {
  readonly size: ResolvedSizeRule;
  readonly look: RangeLook;
  readonly candle: ResolvedCandleSettings;
  readonly bars: ResolvedBarSettings;
}

/** Every chart-style setting filled with its defaults; unset optional colours are `null`. */
export interface ResolvedChartStyle {
  readonly bullish: PackedColor;
  readonly bearish: PackedColor;
  readonly axisDecimals: number | null;
  readonly axisSmallPrices: SmallPrices;
  readonly candles: ResolvedCandleSettings;
  readonly hollow: ResolvedCandleSettings;
  readonly bars: ResolvedBarSettings;
  readonly highLow: ResolvedBarSettings;
  readonly volumeCandles: ResolvedCandleSettings;
  readonly heikinAshi: ResolvedCandleSettings;
  readonly line: ResolvedLineSettings;
  readonly lineMarkers: ResolvedLineSettings;
  readonly stepLine: ResolvedLineSettings;
  readonly area: ResolvedAreaSettings;
  readonly hlcArea: ResolvedHlcAreaSettings;
  readonly baseline: ResolvedBaselineSettings;
  readonly columns: ResolvedColumnSettings;
  readonly renko: ResolvedRenkoSettings;
  readonly kagi: ResolvedKagiSettings;
  readonly lineBreak: ResolvedLineBreakSettings;
  readonly pointFigure: ResolvedPointFigureSettings;
  readonly range: ResolvedRangeSettings;
}

type AnyChartStyle = ChartStyle | ResolvedChartStyle;

function resolveCandleSettings(
  settings: CandleSettings | ResolvedCandleSettings | undefined,
): ResolvedCandleSettings {
  const defaults = CHART_STYLE_DEFAULTS.candles;
  return {
    body: settings?.body ?? defaults.body,
    border: settings?.border ?? defaults.border,
    wick: settings?.wick ?? defaults.wick,
    upBody: nullableColor(settings?.upBody),
    downBody: nullableColor(settings?.downBody),
    upBorder: nullableColor(settings?.upBorder),
    downBorder: nullableColor(settings?.downBorder),
    upWick: nullableColor(settings?.upWick),
    downWick: nullableColor(settings?.downWick),
    colorByPreviousClose: settings?.colorByPreviousClose ?? defaults.colorByPreviousClose,
  };
}

function resolveBarSettings(
  settings: BarSettings | ResolvedBarSettings | undefined,
): ResolvedBarSettings {
  const defaults = CHART_STYLE_DEFAULTS.bars;
  return {
    thin: settings?.thin ?? defaults.thin,
    ticks: settings?.ticks ?? defaults.ticks,
    up: nullableColor(settings?.up),
    down: nullableColor(settings?.down),
    colorByPreviousClose: settings?.colorByPreviousClose ?? defaults.colorByPreviousClose,
    labels: settings?.labels ?? defaults.labels,
  };
}

function resolveLineSettings(
  settings: LineSettings | ResolvedLineSettings | undefined,
): ResolvedLineSettings {
  const defaults = CHART_STYLE_DEFAULTS.line;
  return {
    source: settings?.source ?? defaults.source,
    color: nullableColor(settings?.color),
    width: settings?.width ?? defaults.width,
    dash: settings?.dash ?? defaults.dash,
    markerSize: settings?.markerSize ?? defaults.markerSize,
  };
}

function resolveAreaSettings(
  settings: AreaSettings | ResolvedAreaSettings | undefined,
): ResolvedAreaSettings {
  const defaults = CHART_STYLE_DEFAULTS.area;
  return {
    source: settings?.source ?? defaults.source,
    line: nullableColor(settings?.line),
    width: settings?.width ?? defaults.width,
    top: nullableColor(settings?.top),
    bottom: nullableColor(settings?.bottom),
  };
}

function resolveHlcAreaSettings(
  settings: HlcAreaSettings | ResolvedHlcAreaSettings | undefined,
): ResolvedHlcAreaSettings {
  const defaults = CHART_STYLE_DEFAULTS.hlcArea;
  return {
    highLine: nullableColor(settings?.highLine),
    lowLine: nullableColor(settings?.lowLine),
    closeLine: nullableColor(settings?.closeLine),
    highFill: nullableColor(settings?.highFill),
    lowFill: nullableColor(settings?.lowFill),
    width: settings?.width ?? defaults.width,
  };
}

function resolveBaselineSettings(
  settings: BaselineSettings | ResolvedBaselineSettings | undefined,
): ResolvedBaselineSettings {
  const defaults = CHART_STYLE_DEFAULTS.baseline;
  return {
    source: settings?.source ?? defaults.source,
    levelPercent: settings?.levelPercent ?? defaults.levelPercent,
    topLine: nullableColor(settings?.topLine),
    bottomLine: nullableColor(settings?.bottomLine),
    topFill: nullableColor(settings?.topFill),
    bottomFill: nullableColor(settings?.bottomFill),
    width: settings?.width ?? defaults.width,
  };
}

function resolveColumnSettings(
  settings: ColumnSettings | ResolvedColumnSettings | undefined,
): ResolvedColumnSettings {
  const defaults = CHART_STYLE_DEFAULTS.columns;
  return {
    source: settings?.source ?? defaults.source,
    up: nullableColor(settings?.up),
    down: nullableColor(settings?.down),
    colorByPreviousClose: settings?.colorByPreviousClose ?? defaults.colorByPreviousClose,
  };
}

function resolveRenkoSettings(
  settings: RenkoSettings | ResolvedRenkoSettings | undefined,
): ResolvedRenkoSettings {
  const defaults = CHART_STYLE_DEFAULTS.renko;
  return {
    size: resolveSizeRuleSettings(settings?.size, DEFAULT_SIZE_RULE),
    source: settings?.source ?? defaults.source,
    wicks: settings?.wicks ?? defaults.wicks,
    candle: resolveCandleSettings(settings?.candle),
  };
}

function resolveKagiSettings(
  settings: KagiSettings | ResolvedKagiSettings | undefined,
): ResolvedKagiSettings {
  const defaults = CHART_STYLE_DEFAULTS.kagi;
  return {
    size: resolveSizeRuleSettings(settings?.size, DEFAULT_SIZE_RULE),
    source: settings?.source ?? defaults.source,
    up: nullableColor(settings?.up),
    down: nullableColor(settings?.down),
    width: settings?.width ?? defaults.width,
  };
}

function resolveLineBreakSettings(
  settings: LineBreakSettings | ResolvedLineBreakSettings | undefined,
): ResolvedLineBreakSettings {
  const defaults = CHART_STYLE_DEFAULTS.lineBreak;
  return {
    lines: settings?.lines ?? defaults.lines,
    candle: resolveCandleSettings(settings?.candle),
  };
}

function resolvePointFigureSettings(
  settings: PointFigureSettings | ResolvedPointFigureSettings | undefined,
): ResolvedPointFigureSettings {
  const defaults = CHART_STYLE_DEFAULTS.pointFigure;
  return {
    size: resolveSizeRuleSettings(settings?.size, DEFAULT_SIZE_RULE),
    reversal: settings?.reversal ?? defaults.reversal,
    source: settings?.source ?? defaults.source,
    up: nullableColor(settings?.up),
    down: nullableColor(settings?.down),
    outlines: settings?.outlines ?? defaults.outlines,
  };
}

function resolveRangeSettings(
  settings: RangeSettings | ResolvedRangeSettings | undefined,
): ResolvedRangeSettings {
  const defaults = CHART_STYLE_DEFAULTS.range;
  return {
    size: resolveSizeRuleSettings(settings?.size, DEFAULT_RANGE_SIZE_RULE),
    look: settings?.look ?? defaults.look,
    candle: resolveCandleSettings(settings?.candle),
    bars: resolveBarSettings(settings?.bars),
  };
}

/**
 * Fills every absent field of a sparse `ChartStyle` with `CHART_STYLE_DEFAULTS` and `null` for
 * unset optional colours (`ChartStyle::default` / `#[serde(default)]`).
 */
export function resolveChartStyle(style: AnyChartStyle | undefined): ResolvedChartStyle {
  return {
    bullish: style?.bullish ?? CHART_STYLE_DEFAULTS.bullish,
    bearish: style?.bearish ?? CHART_STYLE_DEFAULTS.bearish,
    axisDecimals: style?.axisDecimals ?? null,
    axisSmallPrices: style?.axisSmallPrices ?? CHART_STYLE_DEFAULTS.axisSmallPrices,
    candles: resolveCandleSettings(style?.candles),
    hollow: resolveCandleSettings(style?.hollow),
    bars: resolveBarSettings(style?.bars),
    highLow: resolveBarSettings(style?.highLow),
    volumeCandles: resolveCandleSettings(style?.volumeCandles),
    heikinAshi: resolveCandleSettings(style?.heikinAshi),
    line: resolveLineSettings(style?.line),
    lineMarkers: resolveLineSettings(style?.lineMarkers),
    stepLine: resolveLineSettings(style?.stepLine),
    area: resolveAreaSettings(style?.area),
    hlcArea: resolveHlcAreaSettings(style?.hlcArea),
    baseline: resolveBaselineSettings(style?.baseline),
    columns: resolveColumnSettings(style?.columns),
    renko: resolveRenkoSettings(style?.renko),
    kagi: resolveKagiSettings(style?.kagi),
    lineBreak: resolveLineBreakSettings(style?.lineBreak),
    pointFigure: resolvePointFigureSettings(style?.pointFigure),
    range: resolveRangeSettings(style?.range),
  };
}

/** The resolved style of a chart never customised (`ChartStyle::default`). */
export const DEFAULT_CHART_STYLE: ResolvedChartStyle = resolveChartStyle(undefined);

function sanitizeLineSettings(line: ResolvedLineSettings): ResolvedLineSettings {
  return {
    ...line,
    width: clampInt(line.width, 1, 4, CHART_STYLE_DEFAULTS.line.width),
    markerSize: clampInt(line.markerSize, 1, 8, CHART_STYLE_DEFAULTS.line.markerSize),
  };
}

/**
 * Heals values a hand-edited or older row could leave the builders unable to use
 * (`ChartStyle::sanitized`).
 */
export function sanitizeChartStyle(style: AnyChartStyle | undefined): ResolvedChartStyle {
  const resolved = resolveChartStyle(style);
  return {
    ...resolved,
    line: sanitizeLineSettings(resolved.line),
    lineMarkers: sanitizeLineSettings(resolved.lineMarkers),
    stepLine: sanitizeLineSettings(resolved.stepLine),
    area: {
      ...resolved.area,
      width: clampInt(resolved.area.width, 1, 4, CHART_STYLE_DEFAULTS.area.width),
    },
    hlcArea: {
      ...resolved.hlcArea,
      width: clampInt(resolved.hlcArea.width, 1, 4, CHART_STYLE_DEFAULTS.hlcArea.width),
    },
    baseline: {
      ...resolved.baseline,
      levelPercent: clamp(finiteOr(resolved.baseline.levelPercent, 50), 0, 100),
      width: clampInt(resolved.baseline.width, 1, 4, CHART_STYLE_DEFAULTS.baseline.width),
    },
    renko: {
      ...resolved.renko,
      size: sanitizeSizeRule(resolved.renko.size, DEFAULT_SIZE_RULE),
    },
    kagi: {
      ...resolved.kagi,
      size: sanitizeSizeRule(resolved.kagi.size, DEFAULT_SIZE_RULE),
      width: clampInt(resolved.kagi.width, 1, 4, CHART_STYLE_DEFAULTS.kagi.width),
    },
    lineBreak: {
      ...resolved.lineBreak,
      lines: clampInt(resolved.lineBreak.lines, 1, 20, CHART_STYLE_DEFAULTS.lineBreak.lines),
    },
    pointFigure: {
      ...resolved.pointFigure,
      size: sanitizeSizeRule(resolved.pointFigure.size, DEFAULT_SIZE_RULE),
      reversal: clampInt(
        resolved.pointFigure.reversal,
        1,
        20,
        CHART_STYLE_DEFAULTS.pointFigure.reversal,
      ),
    },
    range: {
      ...resolved.range,
      size: sanitizeSizeRule(resolved.range.size, DEFAULT_RANGE_SIZE_RULE),
    },
  };
}

// MARK: Style accessors and rules

/** The candle settings of `chartType`, for the types that draw candle bodies (`ChartStyle::candle_settings`). */
export function candleSettingsFor(
  chartType: ChartType,
  style?: AnyChartStyle,
): ResolvedCandleSettings | null {
  switch (chartType) {
    case 'candles':
      return resolveCandleSettings(style?.candles);
    case 'hollow_candles':
      return resolveCandleSettings(style?.hollow);
    case 'volume_candles':
      return resolveCandleSettings(style?.volumeCandles);
    case 'heikin_ashi':
      return resolveCandleSettings(style?.heikinAshi);
    case 'renko':
      return resolveCandleSettings(style?.renko?.candle);
    case 'line_break':
      return resolveCandleSettings(style?.lineBreak?.candle);
    case 'range':
      return (style?.range?.look ?? CHART_STYLE_DEFAULTS.range.look) === 'candles'
        ? resolveCandleSettings(style?.range?.candle)
        : null;
    default:
      return null;
  }
}

/** The bar settings of `chartType`, for the types that draw OHLC bars (`ChartStyle::bar_settings`). */
export function barSettingsFor(
  chartType: ChartType,
  style?: AnyChartStyle,
): ResolvedBarSettings | null {
  switch (chartType) {
    case 'bars':
      return resolveBarSettings(style?.bars);
    case 'high_low_bars':
      return resolveBarSettings(style?.highLow);
    case 'range':
      return (style?.range?.look ?? CHART_STYLE_DEFAULTS.range.look) === 'bars'
        ? resolveBarSettings(style?.range?.bars)
        : null;
    default:
      return null;
  }
}

/** The line settings of the line-style types (`ChartStyle::line_settings`). */
export function lineSettingsFor(
  chartType: ChartType,
  style?: AnyChartStyle,
): ResolvedLineSettings | null {
  switch (chartType) {
    case 'line':
      return resolveLineSettings(style?.line);
    case 'line_with_markers':
      return resolveLineSettings(style?.lineMarkers);
    case 'step_line':
      return resolveLineSettings(style?.stepLine);
    default:
      return null;
  }
}

/**
 * Whether `chartType` colours a bar by its close against the previous close rather than against
 * its own open (`ChartStyle::colors_by_previous_close`). Hollow Candles always do; their body fill
 * follows the open.
 */
export function colorsByPreviousClose(chartType: ChartType, style?: AnyChartStyle): boolean {
  if (chartType === 'hollow_candles') {
    return true;
  }
  if (chartType === 'columns') {
    return (
      style?.columns?.colorByPreviousClose ?? CHART_STYLE_DEFAULTS.columns.colorByPreviousClose
    );
  }
  const candle = candleSettingsFor(chartType, style);
  if (candle !== null) {
    return candle.colorByPreviousClose;
  }
  const bar = barSettingsFor(chartType, style);
  if (bar !== null) {
    return bar.colorByPreviousClose;
  }
  return false;
}

/** The value of a bar the selected line-style, area, baseline or column type follows (`ChartStyle::value_source`). */
export function valueSourceFor(chartType: ChartType, style?: AnyChartStyle): PriceSource {
  switch (chartType) {
    case 'line':
    case 'line_with_markers':
    case 'step_line':
      return lineSettingsFor(chartType, style)?.source ?? 'close';
    case 'area':
      return style?.area?.source ?? CHART_STYLE_DEFAULTS.area.source;
    case 'baseline':
      return style?.baseline?.source ?? CHART_STYLE_DEFAULTS.baseline.source;
    case 'columns':
      return style?.columns?.source ?? CHART_STYLE_DEFAULTS.columns.source;
    default:
      return 'close';
  }
}

/**
 * The up and down colours of `chartType`, for what the chart draws beside its bars (volume bars,
 * the last-price tag, trend-flip markers): the type's own colours where it has them, else `base`
 * (defaulting to the chart's saved bullish/bearish palette) for whichever side is unset
 * (`ChartStyle::up_down`).
 */
export function upDownColors(
  chartType: ChartType,
  style?: AnyChartStyle,
  base?: readonly [PackedColor, PackedColor],
): readonly [PackedColor, PackedColor] {
  const palette: readonly [PackedColor, PackedColor] = base ?? [
    style?.bullish ?? CHART_STYLE_DEFAULTS.bullish,
    style?.bearish ?? CHART_STYLE_DEFAULTS.bearish,
  ];
  let up: PackedColor | null = null;
  let down: PackedColor | null = null;
  switch (chartType) {
    case 'candles':
    case 'hollow_candles':
    case 'volume_candles':
    case 'heikin_ashi':
    case 'renko':
    case 'line_break': {
      const candle = candleSettingsFor(chartType, style);
      if (candle !== null) {
        up = candle.upBody;
        down = candle.downBody;
      }
      break;
    }
    case 'range': {
      const look = style?.range?.look ?? CHART_STYLE_DEFAULTS.range.look;
      if (look === 'candles') {
        up = nullableColor(style?.range?.candle?.upBody);
        down = nullableColor(style?.range?.candle?.downBody);
      } else {
        up = nullableColor(style?.range?.bars?.up);
        down = nullableColor(style?.range?.bars?.down);
      }
      break;
    }
    case 'bars':
      up = nullableColor(style?.bars?.up);
      down = nullableColor(style?.bars?.down);
      break;
    case 'high_low_bars':
      up = nullableColor(style?.highLow?.up);
      down = nullableColor(style?.highLow?.down);
      break;
    case 'columns':
      up = nullableColor(style?.columns?.up);
      down = nullableColor(style?.columns?.down);
      break;
    case 'kagi':
      up = nullableColor(style?.kagi?.up);
      down = nullableColor(style?.kagi?.down);
      break;
    case 'point_and_figure':
      up = nullableColor(style?.pointFigure?.up);
      down = nullableColor(style?.pointFigure?.down);
      break;
    case 'baseline':
      up = nullableColor(style?.baseline?.topLine);
      down = nullableColor(style?.baseline?.bottomLine);
      break;
    case 'hlc_area':
      up = nullableColor(style?.hlcArea?.highLine);
      down = nullableColor(style?.hlcArea?.lowLine);
      break;
    case 'line':
    case 'line_with_markers':
    case 'step_line':
    case 'area':
      break;
  }
  return [up ?? palette[0], down ?? palette[1]];
}

/**
 * Puts `chartType`'s own settings back to their defaults in a sparse `ChartStyle` (omitting that
 * type's key); every other type keeps its settings (`ChartStyle::reset_selected`).
 */
export function resetChartTypeStyle(style: ChartStyle, chartType: ChartType): ChartStyle {
  const key = CHART_TYPE_SETTINGS_KEY[chartType];
  const next: Record<string, unknown> = { ...style };
  delete next[key];
  return next as ChartStyle;
}

/**
 * Puts `chartType`'s own settings back to `DEFAULT_CHART_STYLE` in a `ResolvedChartStyle`; every
 * other type keeps its settings (`ChartStyle::reset_selected`).
 */
export function resetResolvedChartStyle(
  style: ResolvedChartStyle,
  chartType: ChartType,
): ResolvedChartStyle {
  const key = CHART_TYPE_SETTINGS_KEY[chartType];
  return { ...style, [key]: DEFAULT_CHART_STYLE[key] };
}
