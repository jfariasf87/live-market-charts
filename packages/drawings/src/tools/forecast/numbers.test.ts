// Ported from DegenView src/ui/drawing/layer/forecast_shapes.rs and src/model/chart/price_format.rs
// (`PriceFormat::tick_size`) (GPL-3.0-only).
// What the numbers of a position and a measurement say, and the bars they read: figures grouped and
// signed as DegenView writes them, nothing NaN or infinite, the step of the last place the chart
// prints, and only the bars of the window a position reads.
import { fixedAdvanceMetrics } from '@md/chart/api';
import { PALETTE } from '@md/chart/testing';
import { resolveFrameTheme } from '@md/chart/theme';
import { resolveCanvas } from '@md/core/chart/canvas';
import {
  autoPlaces,
  formatPrice,
  PRICE_FORMAT_AUTO,
  type PriceFormat,
} from '@md/core/chart/format';
import { BAR_STRIDE, type Candle } from '@md/protocol/base';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { barAccess, type ToolContext } from '../../api/index.ts';
import { barIndex, barsWindow, volumeBetween } from './bars.ts';
import {
  distanceText,
  money,
  NO_FIGURE,
  offsetText,
  quantityText,
  signedMoney,
  stepsText,
  tickSize,
} from './numbers.ts';

// A fixed seed: every run checks the same values, so a failure reproduces.
fc.configureGlobal({ seed: 0x54_30_36 });

const MINUTE = 60_000;

/** A tool context that writes prices as `format` does and has `bars`. */
function contextFor(format: PriceFormat, block = new Float64Array(0)): ToolContext {
  const write = (price: number): string => formatPrice(format, price);
  return {
    // The bars are all these figures read of the projection, and the format all they read of the
    // chart's words.
    projection: {
      indexOfTime: (time: number) => time / MINUTE,
    } as unknown as ToolContext['projection'],
    plot: { x: 0, y: 0, width: 100, height: 100 },
    bars: barAccess(block),
    magnet: 'off',
    coarse: false,
    format: { price: write, tag: write, time: String },
    theme: resolveFrameTheme({
      palette: PALETTE,
      canvas: resolveCanvas(undefined),
      up: 0x089981ff,
      down: 0xf23645ff,
    }),
    measure: fixedAdvanceMetrics,
  };
}

const AUTO = contextFor(PRICE_FORMAT_AUTO);

function blockOf(count: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let index = 0; index < count; index += 1) {
    block.set(
      [index * MINUTE, index * MINUTE + 59_999, 100, 101 + index, 99, 100 + index, index + 1],
      index * BAR_STRIDE,
    );
  }
  return block;
}

describe('money: to the cent below a thousand, to the unit above, never NaN', () => {
  it('groups the thousands and keeps the sign', () => {
    expect(money(1_100)).toBe('1,100');
    expect(money(950)).toBe('950.00');
    expect(money(-1_250.5)).toBe('-1,250');
    expect(money(999.994)).toBe('999.99');
    // Rounding up to a thousand is written with the cents it was cut for.
    expect(money(999.996)).toBe('1,000.00');
    expect(money(0)).toBe('0.00');
    expect(money(3.5)).toBe('3.50');
    // A loss that prints as nothing has no sign (docs/values.md, V7.7).
    expect(money(-0.004)).toBe('0.00');
    // A tie goes to the even cent, judged on the decimal value.
    expect(money(1.015)).toBe('1.02');
    expect(money(-2.675)).toBe('-2.68');
    expect(money(12_345_678)).toBe('12,345,678');
  });

  it('reads a figure that is not a number as a dash', () => {
    expect(money(Number.NaN)).toBe(NO_FIGURE);
    expect(money(Number.POSITIVE_INFINITY)).toBe(NO_FIGURE);
    expect(money(Number.NEGATIVE_INFINITY)).toBe(NO_FIGURE);
    expect(NO_FIGURE).toBe('—');
  });

  it('signs a profit with a plus and leaves a loss and nothing as they are', () => {
    expect(signedMoney(100)).toBe('+100.00');
    expect(signedMoney(-50)).toBe('-50.00');
    expect(signedMoney(0)).toBe('0.00');
    expect(signedMoney(2_500)).toBe('+2,500');
    expect(signedMoney(Number.NaN)).toBe(NO_FIGURE);
  });
});

describe('a quantity: its places, no trailing zeros', () => {
  it('drops the zeros after the point and the point itself', () => {
    expect(quantityText(10, 2)).toBe('10');
    expect(quantityText(10.5, 2)).toBe('10.5');
    expect(quantityText(0.125, 3)).toBe('0.125');
    expect(quantityText(0, 2)).toBe('0');
    expect(quantityText(1_234.5, 2)).toBe('1,234.5');
    expect(quantityText(100, 0)).toBe('100');
  });

  it('keeps the zeros of a whole number written with no point', () => {
    expect(quantityText(1_000, 0)).toBe('1,000');
    expect(quantityText(20, 0)).toBe('20');
  });

  it('never prints more than eight places', () => {
    expect(quantityText(1.123456789, 12)).toBe('1.12345679');
  });
});

describe("a distance and its offset in the chart's own words", () => {
  it('writes a distance as the chart writes a price, with a minus for a loss', () => {
    expect(distanceText(10, AUTO)).toBe('10.00');
    expect(distanceText(-3.5, AUTO)).toBe('-3.50');
    // The chart writes a zero bare.
    expect(distanceText(0, AUTO)).toBe('0');
    expect(distanceText(1_234, AUTO)).toBe('1,234.00');
  });

  it('adds the percent and the steps when they can be said, and only then', () => {
    expect(offsetText(10, 10, 1_000, AUTO)).toBe('10.00 (10.00%) 1,000');
    expect(offsetText(10, 10, null, AUTO)).toBe('10.00 (10.00%)');
    expect(offsetText(10, null, 1_000, AUTO)).toBe('10.00 1,000');
    expect(offsetText(10, null, null, AUTO)).toBe('10.00');
    expect(offsetText(-5, -5, -500, AUTO)).toBe('-5.00 (-5.00%) -500');
  });

  it('rounds a percent to two places', () => {
    expect(offsetText(1, 7.4074, null, AUTO)).toBe('1.00 (7.41%)');
    expect(offsetText(1, 0.004, null, AUTO)).toBe('1.00 (0.00%)');
  });

  it('counts steps half away from zero, as whole numbers', () => {
    expect(stepsText(800.4)).toBe('800');
    expect(stepsText(2.5)).toBe('3');
    expect(stepsText(-2.5)).toBe('-3');
    expect(stepsText(-0.4)).toBe('-0');
    expect(stepsText(1_234_567)).toBe('1,234,567');
  });
});

describe('the step of the last place the chart prints (PriceFormat::tick_size)', () => {
  // Differs from DegenView on purpose (docs/values.md, V1.1): its chart prints 67,432 bare, so
  // its step there is a unit; this chart keeps the cents.
  it('is a cent from 1 up, however large, and one place finer under 1', () => {
    expect(tickSize(67_432, AUTO)).toBe(0.01);
    expect(tickSize(1_000, AUTO)).toBe(0.01);
    expect(tickSize(999.99, AUTO)).toBe(0.01);
    expect(tickSize(100, AUTO)).toBe(0.01);
    expect(tickSize(12.34, AUTO)).toBe(0.01);
    expect(tickSize(0.5864, AUTO)).toBe(0.0001);
    expect(tickSize(0.056, AUTO)).toBe(0.00001);
  });

  it('counts the zeros of a tiny price the chart counts: 0.0₅2784 is nine places', () => {
    expect(formatPrice(PRICE_FORMAT_AUTO, 0.000002784)).toBe('0.0₅2784');
    expect(tickSize(0.000002784, AUTO)).toBe(1e-9);
    expect(tickSize(0.0005, AUTO)).toBe(1 / 10 ** 7);
  });

  it('is a cent for zero and for what is not a number, which the chart prints bare', () => {
    expect(tickSize(0, AUTO)).toBe(0.01);
    expect(tickSize(Number.NaN, AUTO)).toBe(0.01);
    expect(tickSize(Number.POSITIVE_INFINITY, AUTO)).toBe(0.01);
  });

  it('takes the places a chart pinned its prices to, zero included', () => {
    const pinned = contextFor({ decimals: 4, small: 'zero_count' });
    expect(tickSize(12.34, pinned)).toBe(0.0001);
    expect(tickSize(0, pinned)).toBe(0.0001);
    expect(tickSize(67_432, contextFor({ decimals: 0, small: 'zero_count' }))).toBe(1);
  });

  it('reads a negative price by its size', () => {
    expect(tickSize(-12.34, AUTO)).toBe(0.01);
    expect(tickSize(-67_432, AUTO)).toBe(0.01);
  });

  it('agrees with the chart format for every price it could print, pinned or automatic', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1e-12, max: 1e9, noNaN: true }),
        fc.option(fc.integer({ min: 0, max: 12 }), { nil: undefined }),
        fc.constantFrom('zero_count', 'decimals' as const),
        (price, decimals, small) => {
          // A tiny price counts its zeros (the cases above); from 0.001 up the step is one of
          // the last place the format prints: the pinned places, or the automatic ones.
          fc.pre(price >= 0.001);
          const format: PriceFormat = { decimals, small };
          const places = decimals === undefined ? autoPlaces(price) : Math.min(decimals, 12);
          expect(tickSize(price, contextFor(format))).toBe(1 / 10 ** places);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('the index of the bar a time falls on', () => {
  it('rounds to the nearest bar, half up, and never goes before the first', () => {
    expect(barIndex(2 * MINUTE, AUTO)).toBe(2);
    expect(barIndex(2.4 * MINUTE, AUTO)).toBe(2);
    expect(barIndex(2.5 * MINUTE, AUTO)).toBe(3);
    expect(barIndex(-5 * MINUTE, AUTO)).toBe(0);
    expect(barIndex(Number.NaN, AUTO)).toBe(0);
    expect(barIndex(Number.POSITIVE_INFINITY, AUTO)).toBe(0);
  });
});

describe('the window of bars a position reads', () => {
  const candles = (count: number) => barAccess(blockOf(count));

  it('is as long as the chart, with the asked bars and the newest in place and the rest empty', () => {
    const view = barsWindow(candles(10), 2, 5);
    expect(view).toHaveLength(10);
    const present = view.flatMap((bar, index) => (bar === undefined ? [] : [index]));
    expect(present).toEqual([2, 3, 4, 5, 9]);
    expect((view[3] as Candle).high).toBe(104);
    expect((view[9] as Candle).close).toBe(109);
  });

  it('clips the window to the data, before it and past it', () => {
    const view = barsWindow(candles(6), -4, 99);
    expect(view.flatMap((bar, index) => (bar === undefined ? [] : [index]))).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    const none = barsWindow(candles(6), 8, 20);
    expect(none.flatMap((bar, index) => (bar === undefined ? [] : [index]))).toEqual([5]);
  });

  it('is empty for a chart with no bars', () => {
    expect(barsWindow(candles(0), 0, 5)).toEqual([]);
  });

  it('includes bars whose fractional index only reaches the window', () => {
    const view = barsWindow(candles(10), 2.5, 4.2);
    expect(view.flatMap((bar, index) => (bar === undefined ? [] : [index]))).toEqual([
      2, 3, 4, 5, 9,
    ]);
  });
});

describe('the volume between two fractional bar indices (volume_over)', () => {
  const bars = barAccess(blockOf(10));

  it('sums the bars they fall on, both included, in either order', () => {
    // Volumes are 1 to 10: bars 2 to 5 are 3 + 4 + 5 + 6.
    expect(volumeBetween(2, 5, bars)).toBe(18);
    expect(volumeBetween(5, 2, bars)).toBe(18);
    expect(volumeBetween(2.4, 4.6, bars)).toBe(18);
    expect(volumeBetween(3, 3, bars)).toBe(4);
  });

  it('is the data there is beyond the data', () => {
    expect(volumeBetween(-10, 1, bars)).toBe(1 + 2);
    expect(volumeBetween(8, 40, bars)).toBe(9 + 10);
    expect(volumeBetween(-9, -3, bars)).toBe(1);
    expect(volumeBetween(20, 30, bars)).toBe(10);
  });

  it('has none to report for no bars, no volume or an index that is not a number', () => {
    expect(volumeBetween(0, 5, barAccess(new Float64Array(0)))).toBeNull();
    expect(volumeBetween(Number.NaN, 5, bars)).toBeNull();
    const silent = blockOf(4);
    for (let index = 0; index < 4; index += 1) silent[index * BAR_STRIDE + 6] = 0;
    expect(volumeBetween(0, 3, barAccess(silent))).toBeNull();
  });
});
