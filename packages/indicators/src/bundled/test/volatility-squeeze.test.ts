// The Volatility Squeeze against plain formulas: Bollinger Bands inside Keltner Channels, or
// BandWidth at its low, on one 20-bar average with Wilder's ATR and the population deviation, and
// the close's distance from the average; every option on bars(300), too few bars, flat prices.
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import {
  atr,
  closes,
  drawsSomething,
  expectSeries,
  lowest,
  outputOf,
  plotOf,
  type Series,
  sma,
  windowAt,
  zip,
} from './check.ts';
import { bars, candleAt } from './run.ts';

const SOURCE = BUNDLED_SOURCES['volatility-squeeze'];
const ON = 0xff9800;
const OFF = 0x787b86;

interface Params {
  readonly length: number;
  readonly bandDeviations: number;
  readonly channelMultiple: number;
  readonly test: 'Bands inside channel' | 'Band width low';
  readonly lookback: number;
}
const DEFAULTS: Params = {
  length: 20,
  bandDeviations: 2,
  channelMultiple: 1.5,
  test: 'Bands inside channel',
  lookback: 125,
};

function deviation(source: Series, length: number): Series {
  return source.map((_, i) => {
    const window = windowAt(source, i, length);
    if (window === null) return null;
    const mean = window.reduce((a, b) => a + b, 0) / length;
    return Math.sqrt(window.reduce((a, b) => a + (b - mean) ** 2, 0) / length);
  });
}

function reference(candles: readonly Candle[], p: Params) {
  const src = closes(candles);
  const basis = sma(src, p.length);
  const dev = deviation(src, p.length);
  const range = atr(candles, p.length);
  const width = zip(basis, dev, (b, d) => (b !== 0 ? (2 * p.bandDeviations * d) / b : null));
  const narrowest = lowest(width, p.lookback);
  const squeezed = basis.map((b, i) => {
    const d = dev[i];
    const r = range[i];
    if (p.test === 'Band width low') {
      const w = width[i];
      const n = narrowest[i];
      return w !== null && w !== undefined && n !== null && n !== undefined && w <= n;
    }
    if (b === null || d === null || d === undefined || r === null || r === undefined) return false;
    return (
      b + p.bandDeviations * d < b + p.channelMultiple * r &&
      b - p.bandDeviations * d > b - p.channelMultiple * r
    );
  });
  return { momentum: zip(src, basis, (c, b) => c - b), basis, squeezed };
}

/** Whether each bar's dot is in the squeeze's colour; `null` where no dot is drawn. */
function dots(output: DecodedOutputSnapshot): (boolean | null)[] {
  const plot = output.plots.find((each) => each.title === 'Squeeze');
  expect(plot).toBeDefined();
  return Array.from(plot?.values ?? [], (value, i) => {
    if (!Number.isFinite(value)) return null;
    const rgb = (plot?.colors?.[i] ?? 0) >>> 8;
    expect([ON, OFF]).toContain(rgb);
    return rgb === ON;
  });
}

async function check(candles: readonly Candle[], over: Partial<Params> = {}) {
  const p = { ...DEFAULTS, ...over };
  const output = await outputOf(SOURCE, candles, over);
  const ref = reference(candles, p);
  expectSeries(plotOf(output, 'Momentum'), ref.momentum, 'momentum');
  expect(dots(output)).toEqual(ref.basis.map((b, i) => (b === null ? null : ref.squeezed[i])));
  return { output, ref };
}

const SERIES = syntheticBars(500, { spacingMs: 3_600_000 });

describe('volatility squeeze', () => {
  it('the bands inside the channel, with the defaults: on and off both happen', async () => {
    const { ref } = await check(SERIES);
    expect(ref.squeezed.some(Boolean)).toBe(true);
    expect(ref.squeezed.filter((on, i) => ref.basis[i] !== null && !on).length).toBeGreaterThan(0);
  });

  it('BandWidth at its low, and other lengths and multiples', async () => {
    const { ref } = await check(SERIES, { test: 'Band width low', lookback: 60 });
    expect(ref.squeezed.some(Boolean)).toBe(true);
    await check(SERIES, { length: 10, bandDeviations: 1.5, channelMultiple: 2 });
  });

  it('every option runs on bars(300)', async () => {
    const candles = bars(300);
    await check(candles);
    await check(candles, { test: 'Band width low' });
    await check(candles, { length: 2, bandDeviations: 0.1, channelMultiple: 0.1, lookback: 2 });
  });

  it('too few bars draw nothing; flat prices are squeezed by BandWidth, not by the channel', async () => {
    const few = await outputOf(SOURCE, SERIES.slice(0, 10), {});
    expect(drawsSomething(plotOf(few, 'Momentum'))).toBe(false);
    expect(drawsSomething(plotOf(few, 'Squeeze'))).toBe(false);
    const flat = Array.from({ length: 60 }, (_, i) => candleAt(i, 3_600_000, 9, 9, 9, 9, 1));
    const inside = await check(flat);
    expect(inside.ref.squeezed.some(Boolean)).toBe(false);
    const low = await check(flat, { test: 'Band width low', lookback: 5 });
    expect(low.ref.squeezed.filter(Boolean).length).toBe(60 - 19 - 4);
  });
});
