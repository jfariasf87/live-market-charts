// Ported from DegenView src/model/chart/synthetic/mod.rs (GPL-3.0-only).
// Dispatch between `Construction`, per-type settings and the six synthetic builders.
import type { Candle } from '@md/protocol/base';
import type {
  ChartStyle,
  ChartType,
  ConstructionSource,
  KagiSettings,
  LineBreakSettings,
  PointFigureSettings,
  RangeSettings,
  RenkoSettings,
} from '@md/protocol/layout';
import {
  DEFAULT_RANGE_SIZE_RULE,
  DEFAULT_SIZE_RULE,
  type ResolvedChartStyle,
  type ResolvedSizeRule,
  resolveSize,
  resolveSizeRuleSettings,
} from '../kind/index.ts';
import { buildHeikinAshiBars } from './heikin-ashi.ts';
import { buildKagiBars } from './kagi.ts';
import { buildLineBreakBars } from './line-break.ts';
import { buildPointFigureBars } from './point-figure.ts';
import { buildRangeBars } from './range.ts';
import { buildRenkoBars } from './renko.ts';
import { DEFAULT_NOW_MS, formingIndex, type SyntheticBar, type SyntheticSeries } from './shared.ts';

/**
 * What a price-based chart type builds its bars from (`Construction`): the type and the settings
 * that change the bars it makes. Colours and visibility are not part of it, so restyling a chart
 * never rebuilds its bars (or the scripts running over them).
 */
export type Construction =
  | { readonly kind: 'heikin_ashi' }
  | {
      readonly kind: 'renko';
      readonly size: ResolvedSizeRule;
      readonly source: ConstructionSource;
      readonly wicks: boolean;
    }
  | {
      readonly kind: 'kagi';
      readonly size: ResolvedSizeRule;
      readonly source: ConstructionSource;
    }
  | {
      readonly kind: 'line_break';
      readonly lines: number;
    }
  | {
      readonly kind: 'point_and_figure';
      readonly size: ResolvedSizeRule;
      readonly reversal: number;
      readonly source: ConstructionSource;
    }
  | {
      readonly kind: 'range';
      readonly size: ResolvedSizeRule;
    };

/**
 * What `chartType` and `style` construct, or `null` for a type that draws the provider's candles
 * as they are (`Construction::of`).
 */
export function constructionOf(
  chartType: ChartType,
  style?: ChartStyle | ResolvedChartStyle,
): Construction | null {
  switch (chartType) {
    case 'heikin_ashi':
      return { kind: 'heikin_ashi' };
    case 'renko':
      return {
        kind: 'renko',
        size: resolveSizeRuleSettings(style?.renko?.size, DEFAULT_SIZE_RULE),
        source: style?.renko?.source ?? 'close',
        wicks: style?.renko?.wicks ?? false,
      };
    case 'kagi':
      return {
        kind: 'kagi',
        size: resolveSizeRuleSettings(style?.kagi?.size, DEFAULT_SIZE_RULE),
        source: style?.kagi?.source ?? 'close',
      };
    case 'line_break':
      return {
        kind: 'line_break',
        lines: Math.max(Math.trunc(style?.lineBreak?.lines ?? 3), 1),
      };
    case 'point_and_figure':
      return {
        kind: 'point_and_figure',
        size: resolveSizeRuleSettings(style?.pointFigure?.size, DEFAULT_SIZE_RULE),
        reversal: Math.max(Math.trunc(style?.pointFigure?.reversal ?? 3), 1),
        source: style?.pointFigure?.source ?? 'close',
      };
    case 'range':
      return {
        kind: 'range',
        size: resolveSizeRuleSettings(style?.range?.size, DEFAULT_RANGE_SIZE_RULE),
      };
    default:
      return null;
  }
}

/** The `ChartType` of a `Construction` (`Construction::chart_type`). */
export function constructionChartType(construction: Construction): ChartType {
  return construction.kind;
}

/** The bars `construction` makes from `source` (`build_with`). */
export function buildWith(
  construction: Construction,
  source: readonly Candle[],
  nowMs: number = DEFAULT_NOW_MS,
): SyntheticSeries {
  const forming = formingIndex(source, nowMs);
  let bars: SyntheticBar[];
  let size: number | null = null;
  switch (construction.kind) {
    case 'heikin_ashi':
      bars = buildHeikinAshiBars(source, forming);
      break;
    case 'renko':
      size = resolveSize(construction.size, source, DEFAULT_SIZE_RULE);
      bars =
        size !== null
          ? buildRenkoBars(source, size, construction.source, construction.wicks, forming)
          : [];
      break;
    case 'line_break':
      bars = buildLineBreakBars(source, Math.max(Math.trunc(construction.lines), 1), forming);
      break;
    case 'kagi':
      size = resolveSize(construction.size, source, DEFAULT_SIZE_RULE);
      bars = size !== null ? buildKagiBars(source, size, construction.source, forming) : [];
      break;
    case 'point_and_figure':
      size = resolveSize(construction.size, source, DEFAULT_SIZE_RULE);
      bars =
        size !== null
          ? buildPointFigureBars(
              source,
              size,
              Math.max(Math.trunc(construction.reversal), 1),
              construction.source,
              forming,
            )
          : [];
      break;
    case 'range':
      size = resolveSize(construction.size, source, DEFAULT_RANGE_SIZE_RULE);
      bars = size !== null ? buildRangeBars(source, size, forming) : [];
      break;
  }
  return {
    chartType: construction.kind,
    bars,
    size,
    sourceLen: source.length,
  };
}

/** Builds a synthetic series for `chartType` and `style`, or `null` for standard chart types. */
export function buildChartSeries(
  chartType: ChartType,
  source: readonly Candle[],
  style?: ChartStyle | ResolvedChartStyle,
  nowMs: number = DEFAULT_NOW_MS,
): SyntheticSeries | null {
  const construction = constructionOf(chartType, style);
  return construction !== null ? buildWith(construction, source, nowMs) : null;
}

/** Builds a Heikin Ashi series from `candles`. */
export function buildHeikinAshi(
  candles: readonly Candle[],
  nowMs: number = DEFAULT_NOW_MS,
): SyntheticSeries {
  return buildWith({ kind: 'heikin_ashi' }, candles, nowMs);
}

/** Builds a Renko series from `candles` and `settings`. */
export function buildRenko(
  candles: readonly Candle[],
  settings?: RenkoSettings,
  nowMs: number = DEFAULT_NOW_MS,
): SyntheticSeries {
  return buildWith(
    {
      kind: 'renko',
      size: resolveSizeRuleSettings(settings?.size, DEFAULT_SIZE_RULE),
      source: settings?.source ?? 'close',
      wicks: settings?.wicks ?? false,
    },
    candles,
    nowMs,
  );
}

/** Builds a Line Break series from `candles` and `settings`. */
export function buildLineBreak(
  candles: readonly Candle[],
  settings?: LineBreakSettings,
  nowMs: number = DEFAULT_NOW_MS,
): SyntheticSeries {
  return buildWith(
    {
      kind: 'line_break',
      lines: Math.max(Math.trunc(settings?.lines ?? 3), 1),
    },
    candles,
    nowMs,
  );
}

/** Builds a Kagi series from `candles` and `settings`. */
export function buildKagi(
  candles: readonly Candle[],
  settings?: KagiSettings,
  nowMs: number = DEFAULT_NOW_MS,
): SyntheticSeries {
  return buildWith(
    {
      kind: 'kagi',
      size: resolveSizeRuleSettings(settings?.size, DEFAULT_SIZE_RULE),
      source: settings?.source ?? 'close',
    },
    candles,
    nowMs,
  );
}

/** Builds a Point & Figure series from `candles` and `settings`. */
export function buildPointFigure(
  candles: readonly Candle[],
  settings?: PointFigureSettings,
  nowMs: number = DEFAULT_NOW_MS,
): SyntheticSeries {
  return buildWith(
    {
      kind: 'point_and_figure',
      size: resolveSizeRuleSettings(settings?.size, DEFAULT_SIZE_RULE),
      reversal: Math.max(Math.trunc(settings?.reversal ?? 3), 1),
      source: settings?.source ?? 'close',
    },
    candles,
    nowMs,
  );
}

/** Builds a Range series from `candles` and `settings`. */
export function buildRange(
  candles: readonly Candle[],
  settings?: RangeSettings,
  nowMs: number = DEFAULT_NOW_MS,
): SyntheticSeries {
  return buildWith(
    {
      kind: 'range',
      size: resolveSizeRuleSettings(settings?.size, DEFAULT_RANGE_SIZE_RULE),
    },
    candles,
    nowMs,
  );
}
