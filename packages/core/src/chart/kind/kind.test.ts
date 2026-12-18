// Ported from DegenView src/model/chart/kind.rs (GPL-3.0-only).
import type { Candle } from '@md/protocol/base';
import {
  CHART_GROUPS,
  CHART_TYPES,
  ChartStyle,
  ChartType,
  type SizeMethod,
  type SizeRule,
} from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import {
  averageTrueRange,
  chartKindOf,
  chartTypeGroup,
  chartTypesInGroup,
  colorsByPreviousClose,
  DEFAULT_CHART_STYLE,
  DEFAULT_SIZE_RULE,
  effectiveChartType,
  isChartTypeSupported,
  isStandardChartKind,
  isSyntheticChartType,
  LINE_DASH_LABELS,
  priceSourceValue,
  resetChartTypeStyle,
  resetResolvedChartStyle,
  resolveChartStyle,
  resolveSize,
  sanitizeChartStyle,
  upDownColors,
} from './index.ts';

function rgba(r: number, g: number, b: number, a: number): number {
  return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

function bar(open: number, high: number, low: number, close: number): Candle {
  return { openTime: 0, closeTime: 1, open, high, low, close, volume: 1 };
}

describe('chart kind', () => {
  it('a_type_colours_by_the_previous_close_as_its_own_setting_says', () => {
    const style: ChartStyle = {};
    for (const kind of CHART_TYPES) {
      expect(colorsByPreviousClose(kind, style), `${kind} by default`).toBe(
        kind === 'hollow_candles' || kind === 'columns',
      );
    }
    const customized: ChartStyle = {
      candles: { colorByPreviousClose: true },
      bars: { colorByPreviousClose: true },
      columns: { colorByPreviousClose: false },
    };
    const cases: readonly (readonly [ChartType, boolean])[] = [
      ['candles', true],
      ['bars', true],
      ['columns', false],
      ['heikin_ashi', false],
    ];
    for (const [kind, expected] of cases) {
      expect(colorsByPreviousClose(kind, customized), kind).toBe(expected);
    }
  });

  it('every_type_has_a_group_and_the_selector_lists_each_once', () => {
    const seen = new Set<ChartType>();
    for (const group of CHART_GROUPS) {
      for (const kind of chartTypesInGroup(group)) {
        expect(seen.has(kind), `${kind} listed twice`).toBe(false);
        seen.add(kind);
      }
    }
    expect(seen.size).toBe(CHART_TYPES.length);
  });

  it('slugs_are_the_serialized_names', () => {
    for (const kind of CHART_TYPES) {
      expect(JSON.stringify(ChartType.parse(kind))).toBe(`"${kind}"`);
    }
  });

  it('only_the_price_based_types_are_synthetic_and_report_a_chart_kind', () => {
    for (const kind of CHART_TYPES) {
      expect(isSyntheticChartType(kind), kind).toBe(chartTypeGroup(kind) === 'price_based');
      expect(isStandardChartKind(chartKindOf(kind)), kind).toBe(!isSyntheticChartType(kind));
    }
    expect(chartKindOf('line')).toBe('standard');
    expect(chartKindOf('renko')).toBe('renko');
  });

  it('line_markets_and_volumeless_sources_refuse_what_they_cannot_draw', () => {
    expect(isChartTypeSupported('renko', 'polymarket')).toBe(false);
    expect(isChartTypeSupported('candles', 'coin_market_cap')).toBe(false);
    expect(isChartTypeSupported('volume_candles', 'coin_gecko')).toBe(false);
    expect(isChartTypeSupported('volume_candles', 'binance')).toBe(true);
    expect(isChartTypeSupported('heikin_ashi', 'coin_gecko')).toBe(true);
    expect(effectiveChartType('kagi', 'kalshi')).toBe('candles');
    expect(effectiveChartType('kagi', 'binance')).toBe('kagi');
  });

  it('a_row_without_a_style_decodes_as_default_candles', () => {
    const decoded = ChartStyle.parse(JSON.parse('{}'));
    expect(resolveChartStyle(decoded)).toEqual(DEFAULT_CHART_STYLE);
    const partial = ChartStyle.parse(JSON.parse('{"renko":{"size":{"amount":10.0}}}'));
    const resolved = resolveChartStyle(partial);
    expect(resolved.renko.size.amount).toBe(10);
    expect(resolved.renko.size.atrLength).toBe(14);
  });

  it('hlc_area_fills_are_stored_apart_and_a_removed_field_is_ignored', () => {
    const partial = ChartStyle.parse(
      JSON.parse(`{"hlcArea":{"fill":${rgba(1, 2, 3, 40)},"highFill":${rgba(4, 5, 6, 50)}}}`),
    );
    const resolved = resolveChartStyle(partial);
    expect(resolved.hlcArea.highFill).toBe(rgba(4, 5, 6, 50));
    expect(resolved.hlcArea.lowFill).toBeNull();
    expect(resolved.hlcArea.width).toBe(2);
    const encoded = JSON.stringify(partial);
    expect(ChartStyle.parse(JSON.parse(encoded))).toEqual(partial);
  });

  it('each_type_keeps_its_settings_across_a_switch', () => {
    let chartType: ChartType = 'renko';
    const style: ChartStyle = {
      renko: { size: { method: 'traditional', amount: 10 } },
    };
    chartType = 'candles';
    const updated: ChartStyle = {
      ...style,
      candles: { upBody: rgba(1, 2, 3, 255) },
    };
    chartType = 'renko';
    expect(chartType).toBe('renko');
    const resolved = resolveChartStyle(updated);
    expect(resolved.renko.size.amount).toBe(10);
    expect(resolved.renko.size.method).toBe('traditional');
    const encoded = JSON.stringify(updated);
    const decoded = ChartStyle.parse(JSON.parse(encoded));
    expect(decoded).toEqual(updated);
  });

  it('resetting_a_type_leaves_the_others_alone', () => {
    const style: ChartStyle = {
      candles: { wick: false },
      renko: { wicks: true },
    };
    const afterReset = resetChartTypeStyle(style, 'renko');
    const resolved = resolveChartStyle(afterReset);
    expect(resolved.renko.wicks).toBe(false);
    expect(resolved.candles.wick).toBe(false);
    for (const kind of CHART_TYPES) {
      expect(resetResolvedChartStyle(DEFAULT_CHART_STYLE, kind)).toEqual(DEFAULT_CHART_STYLE);
    }
  });

  it('shared_colours_follow_the_selected_types_own_up_and_down', () => {
    const base = [rgba(0, 200, 0, 255), rgba(200, 0, 0, 255)] as const;
    // Nothing set: the saved palette.
    for (const kind of CHART_TYPES) {
      expect(upDownColors(kind, {}, base), kind).toEqual(base);
    }
    const style: ChartStyle = {
      candles: { upBody: rgba(1, 1, 1, 255) },
      renko: { candle: { downBody: rgba(2, 2, 2, 255) } },
      bars: { up: rgba(3, 3, 3, 255) },
      kagi: { down: rgba(4, 4, 4, 255) },
      baseline: { topLine: rgba(5, 5, 5, 255) },
      range: { look: 'bars', bars: { down: rgba(6, 6, 6, 255) } },
    };
    // One side set: the other keeps the palette.
    expect(upDownColors('candles', style, base)).toEqual([rgba(1, 1, 1, 255), base[1]]);
    expect(upDownColors('renko', style, base)).toEqual([base[0], rgba(2, 2, 2, 255)]);
    expect(upDownColors('bars', style, base)).toEqual([rgba(3, 3, 3, 255), base[1]]);
    expect(upDownColors('kagi', style, base)).toEqual([base[0], rgba(4, 4, 4, 255)]);
    expect(upDownColors('baseline', style, base)).toEqual([rgba(5, 5, 5, 255), base[1]]);
    expect(upDownColors('range', style, base)).toEqual([base[0], rgba(6, 6, 6, 255)]);
    // Another type's colours do not leak: Heikin Ashi has none of its own.
    expect(upDownColors('heikin_ashi', style, base)).toEqual(base);
    // Lines have no up/down.
    expect(upDownColors('line', style, base)).toEqual(base);
  });

  it('price_sources_average_the_bar', () => {
    const sample = bar(10, 16, 8, 12);
    expect(priceSourceValue('close', sample)).toBe(12);
    expect(priceSourceValue('hl2', sample)).toBe(12);
    expect(priceSourceValue('hlc3', sample)).toBe(12);
    expect(priceSourceValue('ohlc4', sample)).toBe(11.5);
  });

  it('atr_is_wilders_average_and_the_mean_while_it_warms_up', () => {
    const bars = [bar(10, 12, 8, 10), bar(10, 13, 9, 11)];
    // True ranges 4 and 4.
    expect(Math.abs(averageTrueRange(bars, 14) - 4)).toBeLessThan(1e-12);
    const gap = [bar(10, 10, 10, 10), bar(20, 20, 20, 20)];
    // The second bar's true range is the 10 gap.
    expect(Math.abs(averageTrueRange(gap, 2) - 5)).toBeLessThan(1e-12);
    expect(averageTrueRange([], 14)).toBe(0);
  });

  it('size_rules_resolve_per_method_and_reject_nonsense', () => {
    const bars = [bar(100, 110, 90, 100)];
    const rule = (method: SizeMethod, amount: number, percent: number): SizeRule => ({
      method,
      amount,
      atrLength: 14,
      percent,
    });
    expect(resolveSize(rule('traditional', 7, 1), bars)).toBe(7);
    expect(resolveSize(rule('percent', 1, 2), bars)).toBe(2);
    expect(resolveSize(rule('atr', 1, 1), bars)).toBe(20);
    expect(resolveSize(rule('traditional', 0, 1), bars)).toBeNull();
    expect(resolveSize(rule('traditional', Number.NaN, 1), bars)).toBeNull();
    expect(resolveSize(DEFAULT_SIZE_RULE, [])).toBeNull();
  });

  it('sanitizing_pulls_stale_values_into_range', () => {
    const healed = sanitizeChartStyle({
      renko: { size: { amount: Number.NaN } },
      line: { width: 99 },
      baseline: { levelPercent: 400 },
      lineBreak: { lines: 0 },
    });
    expect(healed.renko.size.amount).toBe(1);
    expect(healed.line.width).toBe(4);
    expect(healed.baseline.levelPercent).toBe(100);
    expect(healed.lineBreak.lines).toBe(1);
    expect(LINE_DASH_LABELS.solid).toBe('Solid');
  });
});
