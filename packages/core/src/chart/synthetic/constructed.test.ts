// The constructed bars a chart keeps between ticks (the second charts review's R14): what an update
// builds is what a build from nothing builds, every time, and a tick of the forming candle builds
// the tail alone, in the same block.
import { BAR_STRIDE, type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { ChartStyle, ChartType } from '@md/protocol/layout';
import { candleSeries, fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { ConstructedBars, constructedBars } from './index.ts';
import { candle, STEP } from './testing.ts';

function block(candles: readonly Candle[]): Float64Array {
  const out = new Float64Array(candles.length * BAR_STRIDE);
  candles.forEach((each, index) => {
    out.set(
      [each.openTime, each.closeTime, each.open, each.high, each.low, each.close, each.volume],
      index * BAR_STRIDE,
    );
  });
  return out;
}

/** `count` hourly candles climbing a unit a bar, the last forming. */
function climbing(count: number): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + index + Math.sin(index) * 3;
    const bar = candle(index, close - 1, close + 2, close - 2, close);
    return index === count - 1 ? { ...bar, closeTime: UNCONFIRMED_CLOSE_TIME } : bar;
  });
}

const NOW = 10_000 * STEP;

/**
 * The types and settings an update is checked on, a brick or a reversal `unit` of the series' first
 * price (sizes in price units, so a series quoted in millionths or millions keeps a few bricks).
 */
function styles(unit: number): readonly (readonly [ChartType, ChartStyle])[] {
  const traditional = (amount: number) => ({
    method: 'traditional' as const,
    amount: amount * unit,
  });
  return [
    ['heikin_ashi', {}],
    ['renko', { renko: { size: traditional(0.02) } }],
    ['renko', { renko: { size: traditional(0.01), source: 'high_low', wicks: true } }],
    ['renko', { renko: { size: { method: 'percent', percent: 2 } } }],
    ['line_break', {}],
    ['line_break', { lineBreak: { lines: 1 } }],
    ['kagi', { kagi: { size: traditional(0.02) } }],
  ];
}

describe('the second charts review', () => {
  it('R14: a tick of the forming candle rebuilds a Heikin Ashi series from its forming bar, in place', () => {
    const series = new ConstructedBars();
    const candles = climbing(5_000);
    const first = series.update(block(candles), 0, 'heikin_ashi', {}, NOW);
    expect(first?.from).toBe(0);
    const buffer = first?.bars.buffer;
    const ticked = candles.map((each, index) =>
      index === 4_999 ? { ...each, close: 7_000 } : each,
    );
    const tick = series.update(block(ticked), 4_999, 'heikin_ashi', {}, NOW);
    expect(tick?.from).toBe(4_999);
    expect(tick?.bars.buffer).toBe(buffer);
    expect(tick?.bars).toEqual(constructedBars(block(ticked), 'heikin_ashi', NOW));
  });

  it('R14: a tick builds a Renko series again from its last confirmed brick only', () => {
    const style: ChartStyle = { renko: { size: { method: 'traditional', amount: 2 } } };
    const series = new ConstructedBars();
    const candles = climbing(5_000);
    const first = series.update(block(candles), 0, 'renko', style, NOW);
    const bricks = (first?.bars.length ?? 0) / BAR_STRIDE;
    // A tick inside the forming candle's range forms no brick: nothing changed.
    const quiet = candles.map((each, index) =>
      index === 4_999 ? { ...each, close: each.close + 0.1 } : each,
    );
    expect(series.update(block(quiet), 4_999, 'renko', style, NOW)?.from).toBe(bricks);
    // One that carries the forming candle a brick on changes the bricks from its own on.
    const run = candles.map((each, index) =>
      index === 4_999 ? { ...each, high: each.close + 9, close: each.close + 9 } : each,
    );
    const moved = series.update(block(run), 4_999, 'renko', style, NOW);
    expect(moved?.from).toBeGreaterThanOrEqual(bricks - 2);
    expect(moved?.bars).toEqual(constructedBars(block(run), 'renko', NOW, style));
  });

  it('R14: a candle that closed by the clock is built again as closed, though only a newer one came', () => {
    // The last candle carries its close time: it forms until the clock passes it.
    const candles = climbing(50).map((each, index) =>
      index === 49 ? { ...each, closeTime: 50 * STEP - 1 } : each,
    );
    for (const [type, style] of [
      ['heikin_ashi', {}],
      ['renko', { renko: { size: { method: 'traditional', amount: 2 } } }],
      ['line_break', {}],
    ] as const) {
      const series = new ConstructedBars();
      series.update(block(candles), 0, type, style, 49 * STEP + 1);
      const next = [
        ...candles,
        { ...candle(50, 150, 152, 148, 151), closeTime: UNCONFIRMED_CLOSE_TIME },
      ];
      const now = 50 * STEP + 1;
      expect(series.update(block(next), 50, type, style, now)?.bars, type).toEqual(
        constructedBars(block(next), type, now, style),
      );
    }
  });

  it('R14: whatever changes, an update builds what a build from nothing builds', () => {
    const op = fc.oneof(
      fc.record({
        kind: fc.constant('tick' as const),
        factor: fc.double({ min: 0.8, max: 1.25, noNaN: true }),
      }),
      fc.record({
        kind: fc.constant('next' as const),
        factor: fc.double({ min: 0.8, max: 1.25, noNaN: true }),
      }),
      fc.record({
        kind: fc.constant('revise' as const),
        back: fc.integer({ min: 0, max: 20 }),
        factor: fc.double({ min: 0.8, max: 1.25, noNaN: true }),
      }),
      fc.record({ kind: fc.constant('clock' as const) }),
    );
    fc.assert(
      fc.property(
        candleSeries({ minLength: 3, maxLength: 60 }),
        fc.array(op, { minLength: 1, maxLength: 12 }),
        fc.integer({ min: 0, max: 6 }),
        (initial, ops, pick) => {
          const [type, style] = styles(initial[0]?.close ?? 1)[pick] as readonly [
            ChartType,
            ChartStyle,
          ];
          const series = new ConstructedBars();
          let candles: Candle[] = initial.map((each, index) =>
            index === initial.length - 1 ? { ...each, closeTime: UNCONFIRMED_CLOSE_TIME } : each,
          );
          let now = (candles.at(-2)?.closeTime ?? 0) + 1;
          series.update(block(candles), 0, type, style, now);
          for (const step of ops) {
            let from = candles.length - 1;
            const last = candles.at(-1) as Candle;
            const priced = (each: Candle, close: number): Candle => ({
              ...each,
              close,
              high: Math.max(each.high, close),
              low: Math.min(each.low, close),
            });
            if (step.kind === 'tick') {
              candles = [...candles.slice(0, -1), priced(last, last.close * step.factor)];
            } else if (step.kind === 'next') {
              const step0 = last.openTime + STEP;
              candles = [
                ...candles.slice(0, -1),
                { ...last, closeTime: step0 - 1 },
                {
                  ...priced(last, last.close * step.factor),
                  openTime: step0,
                  closeTime: UNCONFIRMED_CLOSE_TIME,
                },
              ];
            } else if (step.kind === 'revise') {
              from = Math.max(0, candles.length - 1 - step.back);
              const revised = candles[from] as Candle;
              candles = candles.map((each, index) =>
                index === from ? priced(revised, revised.close * step.factor) : each,
              );
            } else {
              // Time passes: the forming candle closes by the clock, its data unchanged.
              now = last.openTime + STEP;
              candles = [...candles.slice(0, -1), { ...last, closeTime: last.openTime + STEP - 1 }];
            }
            const updated = series.update(block(candles), from, type, style, now);
            const fresh = constructedBars(block(candles), type, now, style);
            expect(updated?.bars).toEqual(fresh);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('a type that draws the candles builds nothing, and forgets the series', () => {
    const series = new ConstructedBars();
    expect(series.update(block(climbing(10)), 0, 'candles', {}, NOW)).toBeNull();
    expect(constructedBars(block(climbing(10)), 'line', NOW)).toBeNull();
    // Back on a price-based type, the series is built whole again.
    expect(series.update(block(climbing(10)), 9, 'heikin_ashi', {}, NOW)?.from).toBe(0);
  });

  it('another brick size builds the series again from its first brick', () => {
    const series = new ConstructedBars();
    const candles = block(climbing(200));
    series.update(
      candles,
      0,
      'renko',
      { renko: { size: { method: 'traditional', amount: 2 } } },
      NOW,
    );
    const other = series.update(
      candles,
      199,
      'renko',
      { renko: { size: { method: 'traditional', amount: 3 } } },
      NOW,
    );
    expect(other?.from).toBe(0);
  });
});
