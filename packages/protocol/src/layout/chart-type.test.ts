import { describe, expect, it } from 'vitest';
import {
  CHART_GROUPS,
  CHART_STYLE_DEFAULTS,
  CHART_TYPE_GROUP,
  CHART_TYPE_SETTINGS_KEY,
  CHART_TYPES,
  ChartStyle,
  ChartType,
  V1_CHART_TYPES,
} from './chart-type.ts';

const roundTrip = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

describe('chart types', () => {
  it('names all eighteen of DegenView’s types in its stored spellings, each once', () => {
    expect(CHART_TYPES).toHaveLength(18);
    expect(new Set(CHART_TYPES).size).toBe(18);
    for (const type of CHART_TYPES) expect(type).toMatch(/^[a-z]+(?:_[a-z0-9]+)*$/);
    expect(ChartType.parse('point_and_figure')).toBe('point_and_figure');
  });

  it('refuses a chart type it does not know', () => {
    for (const unknown of ['renko_bars', 'Candles', 'hollow-candles', '', 'heikinashi']) {
      expect(ChartType.safeParse(unknown).success, unknown).toBe(false);
    }
  });

  it('draws ten types in v1, all of them valid types', () => {
    expect(V1_CHART_TYPES).toHaveLength(10);
    for (const type of V1_CHART_TYPES) expect(CHART_TYPES).toContain(type);
  });

  it('puts every type in one menu section and lists the sections in menu order', () => {
    expect(Object.keys(CHART_TYPE_GROUP).sort()).toEqual([...CHART_TYPES].sort());
    const listed = CHART_GROUPS.flatMap((group) =>
      CHART_TYPES.filter((type) => CHART_TYPE_GROUP[type] === group),
    );
    expect(listed).toEqual([...CHART_TYPES]);
    expect(CHART_TYPES.filter((type) => CHART_TYPE_GROUP[type] === 'price_based')).toEqual([
      'heikin_ashi',
      'renko',
      'line_break',
      'kagi',
      'point_and_figure',
      'range',
    ]);
  });

  it('keeps each type’s settings under a key of its own', () => {
    const keys = Object.values(CHART_TYPE_SETTINGS_KEY);
    expect(new Set(keys).size).toBe(CHART_TYPES.length);
    for (const key of keys) expect(ChartStyle.shape).toHaveProperty(key);
  });
});

describe('chart style', () => {
  it('accepts its own defaults and an empty style', () => {
    expect(ChartStyle.parse(CHART_STYLE_DEFAULTS)).toEqual(CHART_STYLE_DEFAULTS);
    expect(ChartStyle.parse({})).toEqual({});
  });

  it('round-trips a customised Renko chart and keeps the other types’ settings', () => {
    const style = {
      bullish: 0x26a69aff,
      bearish: 0xef5350ff,
      axisDecimals: 2,
      axisSmallPrices: 'decimals',
      candles: { upBody: 0x090807ff, wick: false },
      renko: {
        size: { method: 'traditional', amount: 10 },
        source: 'high_low',
        wicks: true,
        candle: { downBorder: 0x112233ff },
      },
      lineBreak: { lines: 4 },
      hlcArea: { highFill: 0x04050632 },
      range: { size: { percent: 0.25 }, look: 'bars', bars: { thin: true } },
    } satisfies ChartStyle;
    expect(ChartStyle.parse(roundTrip(style))).toEqual(style);
  });

  it('refuses a translucent palette colour', () => {
    expect(ChartStyle.safeParse({ bullish: 0x30d15880 }).success).toBe(false);
    expect(ChartStyle.safeParse({ bearish: 0xff453aff }).success).toBe(true);
  });

  it('refuses values the builders cannot use', () => {
    const refused = [
      { line: { width: 5 } },
      { line: { width: 1.5 } },
      { lineMarkers: { markerSize: 9 } },
      { lineBreak: { lines: 0 } },
      { pointFigure: { reversal: 21 } },
      { baseline: { levelPercent: 400 } },
      { renko: { size: { amount: 0 } } },
      { kagi: { size: { atrLength: 0 } } },
      { range: { size: { percent: 0 } } },
      { renko: { size: { method: 'box' } } },
      { axisDecimals: 13 },
      { axisSmallPrices: 'subscript' },
      { candles: { upBody: -1 } },
    ];
    for (const style of refused) {
      expect(ChartStyle.safeParse(style).success, JSON.stringify(style)).toBe(false);
    }
  });
});
