// Ported from DegenView src/ui/chart/card/price_scale_tests.rs and the scale's tests in
// src/ui/chart/card/canvas_tests.rs (GPL-3.0-only).
import { DEFAULT_CANVAS, type ResolvedMargins, visibleWindow } from '@md/core/chart/canvas';
import { formatPrice, formatPriceTick, priceFormatOf } from '@md/core/chart/format';
import { DEFAULT_VERTICAL } from '@md/core/chart/viewport';
import { BAR_STRIDE } from '@md/protocol/base';
import {
  type ChartType,
  DEFAULT_VISIBLE_BARS,
  PRICE_SCALE_MODES,
  type PriceScaleMode,
} from '@md/protocol/layout';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { BAR_OFFSET, priceToY, yToPrice } from '../api/index.ts';
import { series } from '../engine/testing.ts';
import {
  axisTicks,
  drawnExtremes,
  mainScaleBasis,
  paneRange,
  paneScaleFrame,
  type ScaleBasis,
  seriesExtent,
  tagLabel,
  tickLabel,
  tickStep,
} from './index.ts';

/** The chart's own format: nothing customised (`card.appearance.price_format()`). */
const FORMAT = priceFormatOf({});

/** DegenView's `view` helper: a 600 × 400 plot at the origin, the default viewport and canvas. */
function view(
  candles: Float64Array,
  mode: PriceScaleMode,
  options: { rightOffset?: number; margins?: ResolvedMargins } = {},
): { start: number; end: number; scale: ScaleBasis } {
  const margins = options.margins ?? DEFAULT_CANVAS.margins;
  const window = visibleWindow(
    candles.length / BAR_STRIDE,
    DEFAULT_VISIBLE_BARS,
    options.rightOffset ?? 0,
    margins.right,
  );
  const scale = mainScaleBasis({
    bars: candles,
    start: window.start,
    end: window.end,
    chartType: 'candles',
    style: {},
    extents: [],
    mode,
    margins,
    vertical: DEFAULT_VERTICAL,
    top: 0,
    height: 400,
  });
  if (scale === null) throw new Error('a view');
  return { start: window.start, end: window.end, scale };
}

const y = (scale: ScaleBasis, price: number): number => priceToY(scale, price);
const price = (scale: ScaleBasis, at: number): number => yToPrice(scale, at);
const closeAt = (candles: Float64Array, index: number): number =>
  candles[index * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
const setField = (candles: Float64Array, index: number, field: number, value: number): void => {
  candles[index * BAR_STRIDE + field] = value;
};

function close(left: number, right: number): boolean {
  return Math.abs(left - right) < 1e-6 * Math.max(Math.abs(left), Math.abs(right), 1);
}

function labelsOf(
  scale: ScaleBasis,
  budget: number,
): { prices: readonly number[]; labels: string[]; step: number } {
  const { prices, step } = axisTicks(scale, budget);
  return { prices, step, labels: prices.map((tick) => tickLabel(scale, FORMAT, tick, step)) };
}

describe('the four price scale modes', () => {
  it('percent_and_indexed_move_no_pixel_and_regular_stays_what_it_was', () => {
    const candles = series(300);
    const regular = view(candles, 'regular');
    for (const mode of ['percent', 'indexed_to_100'] as const) {
      const other = view(candles, mode);
      expect([other.start, other.end]).toEqual([regular.start, regular.end]);
      expect(other.scale.minimum).toBe(regular.scale.minimum);
      expect(other.scale.maximum).toBe(regular.scale.maximum);
      expect(other.scale.logarithmic).toBe(false);
      for (const at of [60, 99.5, 123.4, 200]) {
        expect(y(other.scale, at)).toBe(y(regular.scale, at));
      }
    }
  });

  it('every_mode_hands_back_the_real_price_under_the_pointer', () => {
    const candles = series(300);
    for (const mode of PRICE_SCALE_MODES) {
      const { scale } = view(candles, mode);
      for (const at of [scale.minimum + 1, 123.4, scale.maximum - 1]) {
        expect(close(price(scale, y(scale, at)), at), `${mode}: ${at}`).toBe(true);
      }
    }
  });

  it('a_logarithmic_scale_gives_equal_ratios_equal_heights', () => {
    const scale: ScaleBasis = {
      minimum: 10,
      maximum: 40_000,
      top: 0,
      height: 400,
      logarithmic: true,
      mode: 'logarithmic',
      reference: null,
    };
    const heights = [10, 100, 1_000].map((low) => y(scale, low) - y(scale, low * 2));
    expect(Math.abs((heights[0] ?? 0) - (heights[1] ?? 0))).toBeLessThan(1e-3);
    expect(Math.abs((heights[1] ?? 0) - (heights[2] ?? 0))).toBeLessThan(1e-3);
    // Not the linear map: a unit at the bottom is a larger share than a unit at the top.
    expect(y(scale, 10) - y(scale, 11)).toBeGreaterThan(y(scale, 39_000) - y(scale, 39_001));
    for (const at of [10, 12.5, 3_141, 39_999]) {
      expect(close(price(scale, y(scale, at)), at)).toBe(true);
    }
  });

  it('the_reference_is_the_first_bar_shown_and_follows_a_pan', () => {
    const candles = series(300);
    const newest = view(candles, 'percent');
    expect(newest.scale.reference).toBe(closeAt(candles, newest.start));
    const panned = view(candles, 'percent', { rightOffset: 60 });
    expect(panned.start).toBeLessThan(newest.start);
    expect(panned.scale.reference).toBe(closeAt(candles, panned.start));
    expect(panned.scale.reference).not.toBe(newest.scale.reference);
    // The reference is the same whichever mode asks for it.
    const indexed = view(candles, 'indexed_to_100', { rightOffset: 60 });
    expect(indexed.scale.reference).toBe(panned.scale.reference);
  });

  it('a_first_bar_with_no_price_leaves_the_axis_reading_prices', () => {
    const candles = series(300);
    const { start } = view(candles, 'percent');
    setField(candles, start, BAR_OFFSET.close, 0);
    const { scale } = view(candles, 'percent');
    expect(scale.reference).toBeNull();
    const { prices, labels, step } = labelsOf(scale, 8);
    expect(prices.length).toBeGreaterThan(0);
    labels.forEach((label, index) => {
      expect(label).not.toContain('%');
      expect(label).toBe(formatPriceTick(FORMAT, prices[index] ?? 0, step));
    });
    // And it comes back as soon as there is a price to measure from.
    setField(candles, start, BAR_OFFSET.close, 150);
    expect(view(candles, 'percent').scale.reference).toBe(150);
  });

  it('a_logarithmic_scale_is_drawn_linear_while_a_price_is_at_or_below_zero', () => {
    const candles = series(300);
    const positive = view(candles, 'logarithmic');
    expect(positive.scale.logarithmic).toBe(true);
    expect(positive.scale.mode).toBe('logarithmic');
    const at = positive.start + 3;
    for (const floor of [0, -12.5]) {
      setField(candles, at, BAR_OFFSET.low, floor);
      const { scale } = view(candles, 'logarithmic');
      expect(scale.logarithmic, `low ${floor}`).toBe(false);
      expect(scale.mode, 'the choice is kept').toBe('logarithmic');
      for (const level of [floor, 1, 100, scale.maximum]) {
        expect(Number.isFinite(y(scale, level)), `low ${floor}: y(${level})`).toBe(true);
      }
      expect(scale.minimum).toBeLessThanOrEqual(floor);
    }
  });

  it('percent_ticks_are_round_in_percent_and_zero_sits_on_the_reference', () => {
    const { scale } = view(series(300), 'percent');
    const reference = scale.reference;
    if (reference === null) throw new Error('a reference');
    const { prices, labels, step } = labelsOf(scale, 10);
    expect(prices.length).toBeGreaterThanOrEqual(3);
    expect(step).toBeGreaterThan(0);
    expect(
      labels.every((label) => label.endsWith('%')),
      labels.join(' '),
    ).toBe(true);
    expect(labels.every((label) => label !== '-0%' && label !== '+0%')).toBe(true);
    expect(new Set(labels).size, 'no two ticks read alike').toBe(labels.length);
    // Each tick is a multiple of the step in percent, by the maths written out here.
    for (const tick of prices) {
      const steps = (100 * (tick - reference)) / reference / step;
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
    }
    // The 0% tick, when the range has one, is drawn at the reference's own height.
    const zero = labels.indexOf('0%');
    if (zero >= 0) expect(y(scale, prices[zero] ?? 0)).toBe(y(scale, reference));
  });

  it('indexed_ticks_read_a_hundred_at_the_reference', () => {
    const { scale } = view(series(300), 'indexed_to_100');
    const reference = scale.reference;
    if (reference === null) throw new Error('a reference');
    const { prices, labels } = labelsOf(scale, 10);
    expect(
      labels.every((label) => !label.includes('%')),
      labels.join(' '),
    ).toBe(true);
    // The reference is a hundred, so the tick for a hundred sits at its height.
    const hundred = labels.indexOf('100');
    expect(hundred, 'the range holds the reference, so it holds a hundred').toBeGreaterThanOrEqual(
      0,
    );
    expect(close(prices[hundred] ?? 0, reference)).toBe(true);
    // Ten percent up is 110: independent of Percent's +10%.
    expect(tagLabel(scale, FORMAT, reference * 1.1)).toBe('110.00');
  });

  it('a_tag_reads_as_the_axis_does_and_a_regular_tag_is_unchanged', () => {
    const candles = series(300);
    const percent = view(candles, 'percent').scale;
    const reference = percent.reference;
    if (reference === null) throw new Error('a reference');
    expect(tagLabel(percent, FORMAT, reference)).toBe('0%');
    expect(tagLabel(percent, FORMAT, reference * 1.1)).toBe('+10.00%');
    expect(tagLabel(percent, FORMAT, reference * 0.75)).toBe('-25.00%');
    for (const mode of ['regular', 'logarithmic'] as const) {
      const { scale } = view(candles, mode);
      expect(tagLabel(scale, FORMAT, 123.456), mode).toBe(formatPrice(FORMAT, 123.456));
    }
  });

  it('every price comes back from its height on every scale (price(y(p)) == p)', () => {
    const scales = fc
      .record({
        minimum: fc.double({ min: 1e-6, max: 1e6, noNaN: true }),
        span: fc.double({ min: 1e-3, max: 1e4, noNaN: true }),
        top: fc.double({ min: 0, max: 200, noNaN: true }),
        height: fc.double({ min: 20, max: 2000, noNaN: true }),
        mode: fc.constantFrom(...PRICE_SCALE_MODES),
      })
      .map(({ minimum, span, top, height, mode }): ScaleBasis => {
        const maximum = minimum * (1 + span);
        return {
          minimum,
          maximum,
          top,
          height,
          mode,
          logarithmic: mode === 'logarithmic',
          reference: minimum,
        };
      });
    fc.assert(
      fc.property(scales, fc.double({ min: 0, max: 1, noNaN: true }), (scale, share) => {
        const at = scale.minimum + (scale.maximum - scale.minimum) * share;
        const back = price(scale, y(scale, at));
        return Math.abs(back - at) <= 1e-9 * Math.max(Math.abs(at), scale.maximum, 1);
      }),
    );
  });
});

describe('what the scale reaches', () => {
  it('the_scale_reaches_the_wicks_that_are_drawn_when_a_bar_stops_short_of_its_open', () => {
    const bars = series(2);
    // Open above the high, close below the low: the wick is drawn out to both.
    bars.set([110, 105, 95, 90], BAR_OFFSET.open);
    bars.set([100, 101, 99, 100], BAR_STRIDE + BAR_OFFSET.open);
    for (const chartType of ['candles', 'bars'] satisfies ChartType[]) {
      expect(seriesExtent(bars, 0, 2, chartType, {})).toEqual({ low: 90, high: 110 });
    }
    expect(drawnExtremes(110, 105, 95, 90)).toEqual({ low: 90, high: 110 });
  });

  it('a line follows its one value, not the wicks, and an HLC area its highs and lows', () => {
    const bars = series(10);
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < 10; index += 1) {
      low = Math.min(low, closeAt(bars, index));
      high = Math.max(high, closeAt(bars, index));
    }
    expect(seriesExtent(bars, 0, 10, 'line', {})).toEqual({ low, high });
    const area = seriesExtent(bars, 0, 10, 'hlc_area', {});
    expect(area).toEqual({ low: low - 3, high: high + 2 });
  });

  it('a series with no finite value reaches nothing, and is scaled over 0..1', () => {
    const bars = series(3).fill(Number.NaN);
    expect(seriesExtent(bars, 0, 3, 'candles', {})).toBeNull();
    const basis = mainScaleBasis({
      bars,
      start: 0,
      end: 3,
      chartType: 'candles',
      style: {},
      extents: [],
      mode: 'regular',
      margins: { top: 0, bottom: 0, right: 0 },
      vertical: DEFAULT_VERTICAL,
      top: 0,
      height: 100,
    });
    expect([basis?.minimum, basis?.maximum]).toEqual([0, 1]);
    expect(basis?.reference).toBeNull();
  });

  it('what a contributor draws widens the scale, and nothing in view gives no scale', () => {
    const candles = series(300);
    const scaled = (extents: { low: number; high: number }[]) =>
      mainScaleBasis({
        bars: candles,
        start: 180,
        end: 300,
        chartType: 'candles',
        style: {},
        extents,
        mode: 'regular',
        margins: DEFAULT_CANVAS.margins,
        vertical: DEFAULT_VERTICAL,
        top: 0,
        height: 400,
      });
    const plain = scaled([]);
    const widened = scaled([{ low: -50, high: Number.NaN }]);
    expect(widened?.minimum).toBeLessThan(-50);
    // The margins are a share of the span, so the top moves out too; a NaN reaches nothing.
    expect(widened?.maximum).toBeGreaterThan(plain?.maximum ?? Number.POSITIVE_INFINITY);
    expect(Number.isFinite(widened?.maximum)).toBe(true);
    expect(
      mainScaleBasis({
        bars: candles,
        start: 300,
        end: 300,
        chartType: 'candles',
        style: {},
        extents: [],
        mode: 'regular',
        margins: DEFAULT_CANVAS.margins,
        vertical: DEFAULT_VERTICAL,
        top: 0,
        height: 400,
      }),
    ).toBeNull();
  });

  it('the_top_and_bottom_margins_place_the_data_by_their_share_of_the_plot', () => {
    const candles = series(100);
    const { start, end, scale } = view(candles, 'regular', {
      margins: { top: 20, bottom: 10, right: 0 },
    });
    let high = Number.NEGATIVE_INFINITY;
    let low = Number.POSITIVE_INFINITY;
    for (let index = start; index < end; index += 1) {
      high = Math.max(high, candles[index * BAR_STRIDE + BAR_OFFSET.high] ?? 0);
      low = Math.min(low, candles[index * BAR_STRIDE + BAR_OFFSET.low] ?? 0);
    }
    expect(Math.abs(y(scale, high) - 80), '20% of 400').toBeLessThan(0.5);
    expect(Math.abs(400 - y(scale, low) - 40), '10% of 400').toBeLessThan(0.5);
  });

  it('a manual range placed by dragging wins over the bars in view', () => {
    const candles = series(300);
    const basis = mainScaleBasis({
      bars: candles,
      start: 180,
      end: 300,
      chartType: 'candles',
      style: {},
      extents: [],
      mode: 'regular',
      margins: DEFAULT_CANVAS.margins,
      vertical: { zoom: 1, manual: { minimum: 10, maximum: 20 } },
      top: 0,
      height: 400,
    });
    expect([basis?.minimum, basis?.maximum]).toEqual([10, 20]);
  });
});

describe('the extent of every kind of bar', () => {
  it('the fast scan agrees with the wicks each bar is drawn to, gaps and infinities included', () => {
    const price = fc.oneof(
      { weight: 8, arbitrary: fc.double({ min: -1e6, max: 1e6, noNaN: true }) },
      {
        weight: 1,
        arbitrary: fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
      },
    );
    const bar = fc.tuple(price, price, price, price);
    fc.assert(
      fc.property(fc.array(bar, { minLength: 1, maxLength: 40 }), (prices) => {
        const block = new Float64Array(prices.length * BAR_STRIDE);
        prices.forEach(([open, high, low, close], index) => {
          block.set([index, index, open, high, low, close, 1], index * BAR_STRIDE);
        });
        let low = Number.POSITIVE_INFINITY;
        let high = Number.NEGATIVE_INFINITY;
        for (const [open, barHigh, barLow, close] of prices) {
          const drawn = drawnExtremes(open, barHigh, barLow, close);
          if (Number.isFinite(drawn.low) && Number.isFinite(drawn.high)) {
            low = Math.min(low, drawn.low);
            high = Math.max(high, drawn.high);
          }
        }
        const expected = low <= high ? { low, high } : null;
        expect(seriesExtent(block, 0, prices.length, 'candles', {})).toEqual(expected);
      }),
    );
  });
});

describe('ticks and their labels', () => {
  it('automatic_places_never_repeat_a_label_when_the_ticks_are_close', () => {
    const ticks = [67_432, 67_432.5, 67_433, 67_433.5];
    const step = tickStep(ticks);
    expect(step).toBe(0.5);
    const scale: ScaleBasis = {
      minimum: 67_432,
      maximum: 67_433.5,
      top: 0,
      height: 100,
      logarithmic: false,
      mode: 'regular',
      reference: null,
    };
    expect(ticks.map((tick) => tickLabel(scale, FORMAT, tick, step))).toEqual([
      '67,432.0',
      '67,432.5',
      '67,433.0',
      '67,433.5',
    ]);
    // Ticks a unit apart need none; fewer than two ticks have no step to follow.
    expect(tickLabel(scale, FORMAT, 67_432, tickStep([67_432, 67_433]))).toBe('67,432');
    expect(tickStep([67_432])).toBe(0);
    expect(tickStep([])).toBe(0);
  });

  it('a relative axis without a price at either end labels nothing', () => {
    const scale: ScaleBasis = {
      minimum: Number.NaN,
      maximum: 2,
      top: 0,
      height: 100,
      logarithmic: false,
      mode: 'percent',
      reference: 1,
    };
    expect(axisTicks(scale, 8)).toEqual({ prices: [], step: 0 });
  });
});

describe('script pane scales', () => {
  it('a pane is padded by a tenth of its span, a flat one by a percent, an empty one is 0..1', () => {
    expect(paneRange([{ low: 30, high: 70 }])).toEqual({ minimum: 26, maximum: 74 });
    expect(paneRange([{ low: 5, high: 5 }])).toEqual({ minimum: 4.95, maximum: 5.05 });
    expect(paneRange([{ low: 0, high: 0 }])).toEqual({ minimum: -0.01, maximum: 0.01 });
    expect(paneRange([])).toEqual({ minimum: 0, maximum: 1 });
    expect(paneRange([{ low: Number.NaN, high: Number.NaN }])).toEqual({ minimum: 0, maximum: 1 });
  });

  it('a pane keeps at least two labels, and a tick at nothing reads 0', () => {
    const short = paneScaleFrame({ minimum: -1, maximum: 1 }, 0, 10, 28);
    expect(short.ticks.length).toBeGreaterThanOrEqual(2);
    const centred = paneScaleFrame({ minimum: -2.2, maximum: 2.2 }, 0, 200, 28);
    const zero = centred.ticks.find((tick) => Math.abs(tick.value) < 1e-12);
    expect(zero?.label).toBe('0');
    expect(centred.mode).toBe('regular');
    expect(centred.logarithmic).toBe(false);
  });
});
