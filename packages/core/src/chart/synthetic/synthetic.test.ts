// Ported from DegenView src/model/chart/synthetic/mod.rs (GPL-3.0-only).
import type { Candle } from '@md/protocol/base';
import { CHART_TYPES, type ConstructionSource } from '@md/protocol/layout';
import { candleSeries, fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { averageTrueRange, isSyntheticChartType } from '../kind/index.ts';
import {
  buildHeikinAshi,
  buildKagi,
  buildLineBreak,
  buildPointFigure,
  buildRange,
  buildRenko,
  buildWith,
  constructionChartType,
  constructionOf,
  type SyntheticBar,
  type SyntheticSeries,
  syntheticCandles,
  UNCONFIRMED_CLOSE_TIME,
} from './index.ts';
import { after } from './testing.ts';

function nowPerformanceMs(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf !== undefined ? perf.now() : Date.now();
}

/** Picks a positive box/reversal/range size scaled to `candles` so tests stay fast and finite. */
function scaledSize(candles: readonly Candle[], factor: number): number {
  const atr = averageTrueRange(candles, 14);
  const first = candles[0];
  const base = atr > 0 ? atr : (first?.close ?? 1) * 0.05;
  return Math.max(base * factor, (first?.close ?? 1) * 0.02, 1e-9);
}

const sourceArb = fc.constantFrom<ConstructionSource>('close', 'high_low');
const prefixInputArb = candleSeries({ minLength: 2, maxLength: 50 }).chain((candles) =>
  fc.record({
    candles: fc.constant(candles),
    split: fc.integer({ min: 1, max: candles.length - 1 }),
    sizeFactor: fc.double({ min: 0.4, max: 3, noNaN: true }),
  }),
);

describe('synthetic', () => {
  it('standard_types_build_nothing', () => {
    for (const kind of CHART_TYPES.filter((type) => !isSyntheticChartType(type))) {
      expect(constructionOf(kind), kind).toBeNull();
    }
    for (const kind of CHART_TYPES.filter((type) => isSyntheticChartType(type))) {
      const construction = constructionOf(kind);
      expect(construction, kind).not.toBeNull();
      if (construction !== null) {
        expect(constructionChartType(construction)).toBe(kind);
      }
    }
  });

  it('klines_keep_a_strict_order_when_a_candle_makes_several_bars', () => {
    const bars: SyntheticBar[] = [];
    for (let index = 0; index < 3; index += 1) {
      bars.push({
        open: index,
        high: index + 1,
        low: index,
        close: index + 1,
        volume: 0,
        firstSource: 0,
        lastSource: 0,
        openTime: 5_000,
        closeTime: 9_000,
        confirmed: index < 2,
        shape: { kind: 'ohlc' },
      });
    }
    const series: SyntheticSeries = {
      chartType: 'renko',
      bars,
      size: 1,
      sourceLen: 1,
    };
    const klines = syntheticCandles(series);
    expect(klines.map((bar) => bar.openTime)).toEqual([5_000, 5_001, 5_002]);
    expect(klines[0]?.closeTime).toBe(9_000);
    expect(klines[2]?.closeTime).toBe(UNCONFIRMED_CLOSE_TIME);
  });

  it('construction_cost_on_a_long_history', () => {
    const candles: Candle[] = Array.from({ length: 5_000 }, (_, index) => {
      const base = 20_000 + Math.sin(index * 0.013) * 3_000 + Math.sin(index * 0.31) * 400;
      return {
        openTime: index * 3_600_000,
        closeTime: (index + 1) * 3_600_000 - 1,
        open: base,
        high: base + 150,
        low: base - 160,
        close: base + 40,
        volume: 10,
      };
    });
    const now = after(candles);
    for (const kind of CHART_TYPES.filter((type) => isSyntheticChartType(type))) {
      const construction = constructionOf(kind);
      expect(construction).not.toBeNull();
      if (construction === null) continue;
      // Warm up JIT before measuring.
      for (let i = 0; i < 10; i += 1) {
        buildWith(construction, candles, now);
      }
      const runs = 50;
      const started = nowPerformanceMs();
      let bars = 0;
      for (let i = 0; i < runs; i += 1) {
        const series = buildWith(construction, candles, now);
        bars = series.bars.length;
      }
      const perRebuildMs = (nowPerformanceMs() - started) / runs;
      expect(bars, kind).toBeGreaterThan(0);
      // Generous bound for CI jitter; target is well under 2 ms per 5,000-candle rebuild.
      const roundedMs = Math.round(perRebuildMs * 1000) / 1000;
      expect(perRebuildMs, `${kind}: ${roundedMs} ms per 5,000 candles`).toBeLessThan(10);
    }
  });

  // MARK: Prefix property (fast-check)

  it('prefix property: heikin_ashi', () => {
    fc.assert(
      fc.property(prefixInputArb, ({ candles, split }) => {
        const now = after(candles);
        const full = buildHeikinAshi(candles, now).bars;
        const prefix = buildHeikinAshi(candles.slice(0, split), now).bars;
        expect(full.slice(0, prefix.length)).toEqual(prefix);
      }),
      { numRuns: 100 },
    );
  });

  it('prefix property: renko', () => {
    fc.assert(
      fc.property(
        prefixInputArb,
        sourceArb,
        fc.boolean(),
        ({ candles, split, sizeFactor }, source, wicks) => {
          const now = after(candles);
          const settings = {
            size: { method: 'traditional' as const, amount: scaledSize(candles, sizeFactor) },
            source,
            wicks,
          };
          const full = buildRenko(candles, settings, now).bars;
          const prefix = buildRenko(candles.slice(0, split), settings, now).bars;
          expect(full.slice(0, prefix.length)).toEqual(prefix);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('prefix property: line_break', () => {
    fc.assert(
      fc.property(prefixInputArb, fc.integer({ min: 1, max: 10 }), ({ candles, split }, lines) => {
        const now = after(candles);
        const settings = { lines };
        const full = buildLineBreak(candles, settings, now).bars;
        const prefix = buildLineBreak(candles.slice(0, split), settings, now).bars;
        expect(full.slice(0, prefix.length)).toEqual(prefix);
      }),
      { numRuns: 100 },
    );
  });

  it('prefix property: kagi', () => {
    fc.assert(
      fc.property(prefixInputArb, sourceArb, ({ candles, split, sizeFactor }, source) => {
        const now = after(candles);
        const settings = {
          size: { method: 'traditional' as const, amount: scaledSize(candles, sizeFactor) },
          source,
        };
        const full = buildKagi(candles, settings, now).bars;
        const prefix = buildKagi(candles.slice(0, split), settings, now).bars;
        const settled = Math.max(prefix.length - 1, 0);
        expect(full.slice(0, settled)).toEqual(prefix.slice(0, settled));
      }),
      { numRuns: 100 },
    );
  });

  it('prefix property: point_and_figure', () => {
    fc.assert(
      fc.property(
        prefixInputArb,
        sourceArb,
        fc.integer({ min: 1, max: 5 }),
        ({ candles, split, sizeFactor }, source, reversal) => {
          const now = after(candles);
          const settings = {
            size: { method: 'traditional' as const, amount: scaledSize(candles, sizeFactor) },
            reversal,
            source,
          };
          const full = buildPointFigure(candles, settings, now).bars;
          const prefix = buildPointFigure(candles.slice(0, split), settings, now).bars;
          const settled = Math.max(prefix.length - 1, 0);
          expect(full.slice(0, settled)).toEqual(prefix.slice(0, settled));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('prefix property: range', () => {
    fc.assert(
      fc.property(prefixInputArb, ({ candles, split, sizeFactor }) => {
        const now = after(candles);
        const settings = {
          size: { method: 'traditional' as const, amount: scaledSize(candles, sizeFactor) },
        };
        const full = buildRange(candles, settings, now).bars;
        const prefix = buildRange(candles.slice(0, split), settings, now).bars;
        const last = prefix[prefix.length - 1];
        const settled = last !== undefined && !last.confirmed ? prefix.length - 1 : prefix.length;
        expect(full.slice(0, settled)).toEqual(prefix.slice(0, settled));
      }),
      { numRuns: 100 },
    );
  });
});
