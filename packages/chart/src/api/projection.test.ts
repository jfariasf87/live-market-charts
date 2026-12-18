import { PRICE_SCALE_MODES, type PriceScaleMode } from '@md/protocol/layout';
import { candleSeries, fc } from '@md/testkit/arbitrary';
import { toBarBlock } from '@md/testkit/candles';
import { closeTo } from '@md/testkit/float';
import { describe, expect, it } from 'vitest';
import { BAR_OFFSET, barAt, barCount } from './bars.ts';
import {
  type BarWindow,
  canDrawLogarithmic,
  createProjection,
  drawsLogarithmic,
  type PriceMap,
  priceMap,
  priceToY,
  timeIndex,
  yToPrice,
} from './projection.ts';

// A fixed seed: every run checks the same values, so a failure reproduces.
fc.configureGlobal({ seed: 0x4d30_3036 });

/** A bar block of bars opening at `times`, as DegenView's `render.rs` tests build them. */
function candles(times: readonly number[]): Float64Array {
  return toBarBlock(
    times.map((time) => ({
      openTime: time,
      closeTime: time + 59_999,
      open: 1,
      high: 1,
      low: 1,
      close: 1,
      volume: 0,
    })),
  );
}

/** A map over 100..200 on a 400 px tall scale starting 30 px down, in `mode`. */
function map(mode: PriceScaleMode, low = 100): PriceMap {
  return priceMap({ mode, minimum: 100, maximum: 200, top: 30, height: 400, low });
}

/** Ranges a chart can show and prices inside them (and a little past their edges). */
const rangeAndPrice = fc
  .record({
    low: fc.double({ min: -6, max: 6, noNaN: true }).map((exponent) => 10 ** exponent),
    spread: fc.double({ min: 1e-6, max: 10, noNaN: true }),
    at: fc.double({ min: -0.25, max: 1.25, noNaN: true }),
    top: fc.double({ min: 0, max: 100, noNaN: true }),
    height: fc.double({ min: 20, max: 4_000, noNaN: true }),
  })
  .map(({ low, spread, at, top, height }) => {
    const minimum = low;
    const maximum = low * (1 + spread);
    return { minimum, maximum, top, height, price: minimum + at * (maximum - minimum) };
  });

describe('price maps in the four scale modes', () => {
  it('round trips priceAt(y(p)) == p in every mode', () => {
    fc.assert(
      fc.property(
        rangeAndPrice,
        fc.constantFrom(...PRICE_SCALE_MODES),
        ({ price, ...range }, mode) => {
          const scale = priceMap({ mode, ...range, low: range.minimum });
          // Linear maps lose bits to the range's scale, logarithmic ones to the logarithm.
          closeTo(yToPrice(scale, priceToY(scale, price)), price, {
            ulps: 4,
            rel: 1e-12,
            abs: 1e-12 * range.maximum,
          });
        },
      ),
    );
  });

  it('round trips y(priceAt(y)) == y in every mode', () => {
    fc.assert(
      fc.property(
        rangeAndPrice,
        fc.constantFrom(...PRICE_SCALE_MODES),
        ({ price, ...range }, mode) => {
          const scale = priceMap({ mode, ...range, low: range.minimum });
          const y = priceToY(scale, price);
          closeTo(priceToY(scale, yToPrice(scale, y)), y, { ulps: 4, rel: 1e-12, abs: 1e-9 });
        },
      ),
    );
  });

  it('puts the range on the scale: the maximum at the top, the minimum at the bottom', () => {
    for (const mode of PRICE_SCALE_MODES) {
      const scale = map(mode);
      expect(priceToY(scale, 200), mode).toBe(30);
      expect(priceToY(scale, 100), mode).toBe(430);
      expect(yToPrice(scale, 30), mode).toBeCloseTo(200, 9);
      expect(yToPrice(scale, 430), mode).toBeCloseTo(100, 9);
    }
  });

  it('moves no pixel in Percent and Indexed to 100: they are Regular on the map', () => {
    fc.assert(
      fc.property(rangeAndPrice, ({ price, ...range }) => {
        const regular = priceMap({ mode: 'regular', ...range, low: range.minimum });
        for (const mode of ['percent', 'indexed_to_100'] as const) {
          const relative = priceMap({ mode, ...range, low: range.minimum });
          expect(relative).toEqual(regular);
          expect(priceToY(relative, price)).toBe(priceToY(regular, price));
        }
      }),
    );
  });

  it('gives equal heights to equal price differences on a linear map', () => {
    const scale = map('regular');
    expect(priceToY(scale, 110) - priceToY(scale, 120)).toBeCloseTo(
      priceToY(scale, 180) - priceToY(scale, 190),
      9,
    );
  });

  it('gives equal heights to equal ratios on a logarithmic map', () => {
    const scale = map('logarithmic');
    expect(scale.logarithmic).toBe(true);
    expect(priceToY(scale, 100) - priceToY(scale, 110)).toBeCloseTo(
      priceToY(scale, 160) - priceToY(scale, 176),
      9,
    );
    expect(priceToY(scale, Math.sqrt(100 * 200))).toBeCloseTo(230, 9);
  });

  it('draws a logarithmic view linear when it holds a price at or below zero', () => {
    for (const low of [0, -0, -5, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(drawsLogarithmic('logarithmic', low), String(low)).toBe(false);
      const scale = map('logarithmic', low);
      expect(scale).toEqual(map('regular', low));
      for (const price of [-50, 0, 150, 250]) {
        const y = priceToY(scale, price);
        expect(Number.isFinite(y), `${low}: ${price}`).toBe(true);
        expect(y).toBe(priceToY(map('regular'), price));
        expect(yToPrice(scale, y)).toBeCloseTo(price, 9);
      }
    }
  });

  it('draws logarithmic only when the mode asks and the view allows (can_draw_logarithmic)', () => {
    expect(canDrawLogarithmic(1e-300)).toBe(true);
    expect(canDrawLogarithmic(0)).toBe(false);
    expect(canDrawLogarithmic(Number.POSITIVE_INFINITY)).toBe(false);
    expect(drawsLogarithmic('logarithmic', 5)).toBe(true);
    for (const mode of ['regular', 'percent', 'indexed_to_100'] as const) {
      expect(drawsLogarithmic(mode, 5), mode).toBe(false);
    }
  });

  it('keeps a scale at least a pixel tall', () => {
    const scale = priceMap({ mode: 'regular', minimum: 1, maximum: 2, top: 0, height: 0, low: 1 });
    expect(scale.height).toBe(1);
    expect(Number.isFinite(yToPrice(scale, 0.5))).toBe(true);
  });

  it('maps a flat range without dividing by zero', () => {
    const scale = priceMap({
      mode: 'regular',
      minimum: 5,
      maximum: 5,
      top: 0,
      height: 100,
      low: 5,
    });
    expect(Number.isFinite(priceToY(scale, 5))).toBe(true);
  });
});

describe('timeIndex', () => {
  it('time_index_round_trips_inside_and_outside', () => {
    const index = timeIndex(candles([1_000, 2_000, 3_000, 4_000]));
    expect(index.indexOf(1_000)).toBe(0);
    expect(index.indexOf(3_500)).toBe(2.5);
    expect(index.indexOf(5_000)).toBe(4);
    expect(index.indexOf(0)).toBe(-1);
    for (const time of [0, 1_000, 2_250, 4_000, 6_000]) {
      expect(index.timeAt(index.indexOf(time))).toBe(time);
    }
  });

  it('time_index_survives_empty_and_single', () => {
    expect(timeIndex(candles([])).indexOf(5)).toBe(0);
    const index = timeIndex(candles([10_000]));
    expect(index.indexOf(10_000)).toBe(0);
    expect(index.timeAt(1)).toBe(70_000);
  });

  it('interpolates across an uneven gap and rounds halves away from zero', () => {
    // A weekend: bars at 0, 10 and 100 seconds.
    const index = timeIndex(candles([0, 10_000, 100_000]));
    expect(index.length).toBe(3);
    expect(index.indexOf(55_000)).toBe(1.5);
    expect(index.timeAt(1.5)).toBe(55_000);
    // The average interval, 50 s, beyond either end; -0.00001 bars is -0.5 ms, which rounds to -1.
    expect(index.timeAt(-0.00001)).toBe(-1);
    expect(index.timeAt(3)).toBe(150_000);
    expect(index.timeAt(Number.NaN)).toBeNaN();
  });
});

describe('createProjection', () => {
  const plot = { x: 10, y: 0, width: 300, height: 200 };
  const window: BarWindow = {
    start: 40,
    end: 70,
    lead: -0.25,
    slots: 30,
    slotWidth: 10,
    reserved: 5,
  };
  const bars = candles(Array.from({ length: 70 }, (_, bar) => bar * 60_000));
  const main = map('regular');
  const pane = priceMap({
    mode: 'regular',
    minimum: 0,
    maximum: 100,
    top: 220,
    height: 80,
    low: 0,
  });
  const projection = createProjection({
    plot,
    window,
    times: timeIndex(bars),
    main,
    panes: [
      { instanceId: 'rsi', scale: pane },
      { instanceId: 'folded', scale: null },
    ],
  });

  it('centres bar i in its slot, the window lead included (`x_at_index`)', () => {
    expect(projection.x(40)).toBe(10 + 10 * (0.5 - 0.25));
    expect(projection.x(41) - projection.x(40)).toBe(10);
    expect(projection.indexAt(projection.x(40))).toBe(40);
  });

  it('round trips indexAt(x(i)) == i and x(indexAt(x)) == x', () => {
    fc.assert(
      fc.property(fc.double({ min: -1_000, max: 1_000, noNaN: true }), (index) => {
        closeTo(projection.indexAt(projection.x(index)), index, { ulps: 4, abs: 1e-9 });
        const x = index;
        closeTo(projection.x(projection.indexAt(x)), x, { ulps: 4, abs: 1e-9 });
      }),
    );
  });

  it('links indices and times through the bars it draws', () => {
    expect(projection.indexOfTime(45 * 60_000)).toBe(45);
    expect(projection.timeAt(45.5)).toBe(45 * 60_000 + 30_000);
    expect(projection.timeAt(projection.indexAt(projection.x(52)))).toBe(52 * 60_000);
  });

  it("maps a price on the price chart's scale, a pane's on the pane's", () => {
    expect(projection.y(150)).toBe(priceToY(main, 150));
    expect(projection.priceAt(projection.y(150))).toBeCloseTo(150, 9);
    expect(projection.y(50, 'rsi')).toBe(260);
    expect(projection.priceAt(260, 'rsi')).toBeCloseTo(50, 9);
  });

  it('gives NaN where there is no map: a collapsed pane, a pane not in the frame', () => {
    expect(projection.y(50, 'folded')).toBeNaN();
    expect(projection.priceAt(10, 'missing')).toBeNaN();
    const maximized = createProjection({
      plot,
      window,
      times: timeIndex(bars),
      main: null,
      panes: [],
    });
    expect(maximized.y(150)).toBeNaN();
    expect(maximized.priceAt(100)).toBeNaN();
  });
});

describe('bar blocks', () => {
  it('reads bars by index and nothing past either end', () => {
    fc.assert(
      fc.property(candleSeries({ maxLength: 20 }), (series) => {
        const block = toBarBlock(series);
        expect(barCount(block)).toBe(series.length);
        series.forEach((candle, index) => {
          expect(barAt(block, index)).toEqual(candle);
          expect(block[index * 7 + BAR_OFFSET.close]).toBe(candle.close);
        });
        expect(barAt(block, -1)).toBeNull();
        expect(barAt(block, series.length)).toBeNull();
        expect(barAt(block, 0.5)).toBeNull();
      }),
    );
  });

  it('counts whole bars only', () => {
    expect(barCount(new Float64Array(15))).toBe(2);
  });
});
