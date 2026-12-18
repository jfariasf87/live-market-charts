// Ported from DegenView src/model/overlay/align.rs (GPL-3.0-only).
import type { Candle } from '@md/protocol/base';
import type { PriceSource } from '@md/protocol/layout';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type Aligned, align } from './index.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function candle(openTime: number, close: number): Candle {
  return {
    openTime,
    closeTime: openTime,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1,
  };
}

function bars(count: number, start: number, step: number): Candle[] {
  return Array.from({ length: count }, (_, n) => candle(start + n * step, 1));
}

function all(chartBars: readonly Candle[], ms: number, candles: readonly Candle[]): Aligned {
  return align(chartBars, { start: 0, end: chartBars.length }, ms, candles, ms, 'close');
}

describe('overlay — align', () => {
  it('candles_land_on_their_own_bar_by_time_not_by_index', () => {
    // The overlay starts three bars later than the chart: its first value is bar 3.
    const chart = bars(6, 0, HOUR);
    const overlay = [candle(3 * HOUR, 10), candle(4 * HOUR, 11)];
    expect(all(chart, HOUR, overlay)).toEqual([null, null, null, 10, 11, null]);
  });

  it('a_session_market_does_not_fill_the_weekend_of_a_continuous_one', () => {
    // Chart: 7 daily crypto bars Mon..Sun. Overlay: stock bars Mon..Fri only.
    const chart = bars(7, 0, DAY);
    const stock = Array.from({ length: 5 }, (_, n) => candle(n * DAY, 100 + n));
    const aligned = all(chart, DAY, stock);
    expect(aligned[4]).toBe(104);
    expect(aligned[5]).toBeNull();
    expect(aligned[6]).toBeNull();
  });

  it('crypto_weekend_candles_do_not_land_on_a_stock_chart_bar', () => {
    // Chart: stock days Mon..Fri (the Friday bar must not stretch over the weekend).
    const chart = bars(5, 0, DAY);
    const crypto = Array.from({ length: 7 }, (_, n) => candle(n * DAY, 1 + n));
    expect(all(chart, DAY, crypto)).toEqual([1, 2, 3, 4, 5]);
  });

  it('another_providers_day_stamp_still_lands_on_the_same_day', () => {
    // Chart: crypto days at 00:00 UTC. Overlay: US stock days opening 05:00 UTC.
    const chart = bars(4, 0, DAY);
    const stock = Array.from({ length: 4 }, (_, n) => candle(n * DAY + 5 * HOUR, 50 + n));
    expect(all(chart, DAY, stock)).toEqual([50, 51, 52, 53]);
    // And the other way round: a stock chart, crypto overlay.
    const stockChart = bars(4, 5 * HOUR, DAY);
    const crypto = Array.from({ length: 4 }, (_, n) => candle(n * DAY, 1 + n));
    expect(all(stockChart, DAY, crypto)).toEqual([1, 2, 3, 4]);
  });

  it('candles_outside_the_chart_are_dropped', () => {
    const chart = bars(3, 10 * DAY, DAY);
    const overlay = [candle(0, 1), candle(10 * DAY, 2), candle(99 * DAY, 3)];
    expect(all(chart, DAY, overlay)).toEqual([2, null, null]);
  });

  it('missing_candles_stay_missing', () => {
    const chart = bars(5, 0, HOUR);
    const overlay = [candle(0, 1), candle(2 * HOUR, 3), candle(4 * HOUR, 5)];
    expect(all(chart, HOUR, overlay)).toEqual([1, null, 3, null, 5]);
  });

  it('invalid_prices_are_left_out_not_clamped', () => {
    const chart = bars(5, 0, HOUR);
    const overlay = [
      candle(0, 0),
      candle(HOUR, -4),
      candle(2 * HOUR, Number.NaN),
      candle(3 * HOUR, Number.POSITIVE_INFINITY),
      candle(4 * HOUR, 2.5),
    ];
    // DegenView left the zero and the negative price out too ([None, None, None, None, 2.5]): a
    // finite price is a price here, and only what is not a number is left out (the Astra review's
    // fourth finding: a prediction market that fell to zero kept showing its last price).
    expect(all(chart, HOUR, overlay)).toEqual([0, -4, null, null, 2.5]);
  });

  it('two_candles_in_one_bar_take_the_later', () => {
    const chart = bars(2, 0, DAY);
    const overlay = [candle(0, 1), candle(HOUR, 2)];
    // 1h candles into a daily bar: both midpoints are inside bar 0.
    const aligned = align(chart, { start: 0, end: 2 }, DAY, overlay, HOUR, 'close');
    expect(aligned).toEqual([2, null]);
  });

  it('the_source_picks_the_value', () => {
    const chart = bars(1, 0, HOUR);
    const bar: Candle = {
      ...candle(0, 10),
      open: 8,
      high: 12,
      low: 6,
    };
    const aligned = (source: PriceSource) =>
      align(chart, { start: 0, end: 1 }, HOUR, [bar], HOUR, source)[0];
    expect(aligned('open')).toBe(8);
    expect(aligned('high')).toBe(12);
    expect(aligned('hl2')).toBe(9);
  });

  it('calendar_bars_cap_at_the_next_open', () => {
    // Months of 28/31 days against a 30-day nominal length.
    const starts = [0, 31 * DAY, 59 * DAY, 90 * DAY];
    const chart = starts.map((s) => candle(s, 1));
    const month = 30 * DAY;
    const overlay = starts.map((s) => candle(s, 1 + s / DAY));
    const aligned = all(chart, month, overlay);
    expect(aligned.every((value) => value !== null)).toBe(true);
  });

  it('a_window_is_exactly_that_slice_of_the_whole', () => {
    const chart = bars(50, 0, HOUR);
    const overlay = Array.from({ length: 50 }, (_, n) => n)
      .filter((n) => n % 3 !== 0)
      .map((n) => candle(n * HOUR, 100 + n));
    const whole = all(chart, HOUR, overlay);
    for (const range of [
      { start: 0, end: 50 },
      { start: 10, end: 20 },
      { start: 0, end: 1 },
      { start: 49, end: 50 },
      { start: 25, end: 50 },
      { start: 0, end: 25 },
    ]) {
      const part = align(chart, range, HOUR, overlay, HOUR, 'close');
      expect(part).toEqual(whole.slice(range.start, range.end));
    }
  });

  it('a_window_past_the_end_or_nothing_aligns_to_nothing', () => {
    const chart = bars(3, 0, DAY);
    expect(align(chart, { start: 5, end: 9 }, DAY, [candle(0, 1)], DAY, 'close')).toEqual([]);
    expect(align([], { start: 0, end: 3 }, DAY, [candle(0, 1)], DAY, 'close')).toEqual([]);
    expect(all(chart, DAY, [])).toEqual([null, null, null]);
    expect(align(chart, { start: 0, end: 9 }, DAY, [candle(DAY, 4)], DAY, 'close')).toEqual([
      null,
      4,
      null,
    ]);
  });
});

describe('overlay — align properties', () => {
  it('aligning any sub-window equals slicing the full alignment', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 3 }), { minLength: 1, maxLength: 30 }),
        fc.array(
          fc.record({
            step: fc.integer({ min: 1, max: 4 }),
            price: fc.double({ min: 0.01, max: 10_000, noNaN: true, noDefaultInfinity: true }),
          }),
          { minLength: 0, maxLength: 30 },
        ),
        fc.integer({ min: -5 * HOUR, max: 5 * HOUR }),
        fc.integer({ min: 0, max: 35 }),
        fc.integer({ min: 0, max: 35 }),
        (chartGaps, overlaySpecs, offset, rawStart, rawEnd) => {
          const chart: Candle[] = [];
          let t = 10 * DAY;
          for (const gap of chartGaps) {
            chart.push(candle(t, 1));
            t += gap * HOUR;
          }
          const overlay: Candle[] = [];
          let ot = 10 * DAY + offset;
          for (const spec of overlaySpecs) {
            overlay.push(candle(ot, spec.price));
            ot += spec.step * HOUR;
          }
          const whole = align(chart, { start: 0, end: chart.length }, HOUR, overlay, HOUR, 'close');
          const start = Math.min(rawStart, rawEnd);
          const end = Math.max(rawStart, rawEnd);
          const part = align(chart, { start, end }, HOUR, overlay, HOUR, 'close');
          const clampedStart = Math.min(start, chart.length);
          const clampedEnd = Math.min(end, chart.length);
          const expected = whole.slice(clampedStart, clampedEnd);
          return (
            part.length === expected.length &&
            part.every((value, index) => value === expected[index])
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('the second charts review', () => {
  const MINUTE = 60_000;
  const line = (chartBars: readonly Candle[], candles: readonly Candle[]) =>
    align(chartBars, { start: 0, end: chartBars.length }, HOUR, candles, HOUR, 'close', 'line');

  it('R8: a line source’s point goes on the bar that holds its instant, one on an open on the bar before', () => {
    const chart = bars(4, HOUR, HOUR).map((bar) => ({
      ...bar,
      closeTime: bar.openTime + HOUR - 1,
    }));
    // Minutes 0, 10, 29, 30, 40 and 59 past the second bar's open, and exactly on the third's.
    const at = (minutes: number, close: number) => candle(2 * HOUR + minutes * MINUTE, close);
    expect(line(chart, [at(10, 1)])).toEqual([null, 1, null, null]);
    expect(line(chart, [at(29, 2)])).toEqual([null, 2, null, null]);
    expect(line(chart, [at(30, 3)])).toEqual([null, 3, null, null]);
    expect(line(chart, [at(40, 4)])).toEqual([null, 4, null, null]);
    expect(line(chart, [at(59, 5)])).toEqual([null, 5, null, null]);
    expect(line(chart, [at(0, 6)])).toEqual([6, null, null, null]);
    expect(line(chart, [at(60, 7)])).toEqual([null, 7, null, null]);
    // On the last bar's end: its own close.
    expect(line(chart, [candle(5 * HOUR, 8)])).toEqual([null, null, null, 8]);
    // Before the first bar's open and past the last bar's end: on no bar in view.
    expect(line(chart, [candle(HOUR, 9), candle(5 * HOUR + 1, 9)])).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('R8: the same points of a market that is not a line still go by their midpoint', () => {
    const chart = bars(4, HOUR, HOUR);
    const candles = [candle(2 * HOUR + 30 * MINUTE, 3)];
    expect(all(chart, HOUR, candles)).toEqual([null, null, 3, null]);
  });

  it('R8: a line source’s candle that spans its period (a day’s rate) still goes by its midpoint', () => {
    const chart = bars(3, 0, DAY).map((bar) => ({ ...bar, closeTime: bar.openTime + DAY - 1 }));
    const day = { ...candle(DAY, 2), closeTime: 2 * DAY - 1 };
    expect(align(chart, { start: 0, end: 3 }, DAY, [day], DAY, 'close', 'line')).toEqual([
      null,
      2,
      null,
    ]);
  });
});
