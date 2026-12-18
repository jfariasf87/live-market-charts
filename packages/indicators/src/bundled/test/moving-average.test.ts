// The Moving Average against plain formulas of every kind it offers, the second average and its
// crosses, every option on bars(300), and too few bars, flat prices and no volume.
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import {
  closes,
  drawsSomething,
  ema,
  expectSeries,
  markerOf,
  outputOf,
  plotOf,
  rma,
  type Series,
  sma,
  sum,
  volumes,
  windowAt,
  wma,
  zip,
} from './check.ts';
import { bars, candleAt } from './run.ts';

const SOURCE = BUNDLED_SOURCES['moving-average'];
const KINDS = [
  'SMA',
  'EMA',
  'WMA',
  'RMA',
  'HMA',
  'VWMA',
  'DEMA',
  'TEMA',
  'ALMA',
  'KAMA',
  'LSMA',
] as const;
type Kind = (typeof KINDS)[number];

interface Extra {
  readonly almaOffset: number;
  readonly almaSigma: number;
  readonly kamaFast: number;
  readonly kamaSlow: number;
}
const EXTRA: Extra = { almaOffset: 0.85, almaSigma: 6, kamaFast: 2, kamaSlow: 30 };

function hull(source: Series, length: number): Series {
  const half = Math.max(1, Math.floor(length / 2));
  const root = Math.max(1, Math.round(Math.sqrt(length)));
  const raw = zip(wma(source, half), wma(source, length), (a, b) => 2 * a - b);
  return wma(raw, root);
}

function alma(source: Series, length: number, offset: number, sigma: number): Series {
  const m = offset * (length - 1);
  const s = length / sigma;
  const weights = Array.from({ length }, (_, j) => Math.exp(-((j - m) ** 2) / (2 * s * s)));
  const norm = weights.reduce((a, b) => a + b, 0);
  return source.map((_, i) => {
    const window = windowAt(source, i, length);
    return window === null ? null : window.reduce((a, v, j) => a + v * (weights[j] ?? 0), 0) / norm;
  });
}

function kama(source: Series, length: number, fast: number, slow: number): Series {
  const fastest = 2 / (fast + 1);
  const slowest = 2 / (slow + 1);
  let value: number | null = null;
  return source.map((price, i) => {
    const back = source[i - length];
    if (price === null || back === null || back === undefined || i < length) return value;
    let path = 0;
    for (let k = i - length + 1; k <= i; k += 1) {
      path += Math.abs((source[k] ?? 0) - (source[k - 1] ?? 0));
    }
    const efficiency = path > 0 ? Math.abs(price - back) / path : 0;
    const smoothing = (efficiency * (fastest - slowest) + slowest) ** 2;
    const previous = value ?? source[i - 1] ?? price;
    value = previous + smoothing * (price - previous);
    return value;
  });
}

function lsma(source: Series, length: number): Series {
  return source.map((_, i) => {
    const window = windowAt(source, i, length);
    if (window === null) return null;
    const meanX = (length - 1) / 2;
    const meanY = window.reduce((a, b) => a + b, 0) / length;
    let num = 0;
    let den = 0;
    window.forEach((y, x) => {
      num += (x - meanX) * (y - meanY);
      den += (x - meanX) ** 2;
    });
    const slope = den === 0 ? 0 : num / den;
    return meanY + slope * (length - 1 - meanX);
  });
}

function reference(
  candles: readonly Candle[],
  kind: Kind,
  length: number,
  extra: Extra = EXTRA,
): Series {
  const src = closes(candles);
  switch (kind) {
    case 'SMA':
      return sma(src, length);
    case 'EMA':
      return ema(src, length);
    case 'WMA':
      return wma(src, length);
    case 'RMA':
      return rma(src, length);
    case 'HMA':
      return hull(src, length);
    case 'VWMA': {
      const weight = sum(volumes(candles), length);
      const weighted = sum(
        zip(src, volumes(candles), (p, v) => p * v),
        length,
      );
      return zip(weighted, weight, (a, b) => (b > 0 ? a / b : null));
    }
    case 'DEMA': {
      const single = ema(src, length);
      return zip(single, ema(single, length), (a, b) => 2 * a - b);
    }
    case 'TEMA': {
      const single = ema(src, length);
      const double = ema(single, length);
      const triple = ema(double, length);
      return single.map((a, i) => {
        const b = double[i];
        const c = triple[i];
        return a === null || b === null || b === undefined || c === null || c === undefined
          ? null
          : 3 * a - 3 * b + c;
      });
    }
    case 'ALMA':
      return alma(src, length, extra.almaOffset, extra.almaSigma);
    case 'KAMA':
      return kama(src, length, extra.kamaFast, extra.kamaSlow);
    case 'LSMA':
      return lsma(src, length);
  }
}

function crosses(a: Series, b: Series, up: boolean): boolean[] {
  return a.map((x, i) => {
    const y = b[i];
    const px = a[i - 1];
    const py = b[i - 1];
    if ([x, y, px, py].some((v) => v === null || v === undefined)) return false;
    return up
      ? (x as number) > (y as number) && (px as number) <= (py as number)
      : (x as number) < (y as number) && (px as number) >= (py as number);
  });
}

const SERIES = syntheticBars(400, { spacingMs: 3_600_000 });

describe('moving average', () => {
  for (const kind of KINDS) {
    it(`${kind} matches its formula, length 20 and length 7`, async () => {
      for (const length of [20, 7]) {
        const output = await outputOf(SOURCE, SERIES, { kind, length });
        expectSeries(
          plotOf(output, 'Average'),
          reference(SERIES, kind, length),
          `${kind} ${length}`,
        );
        expect(drawsSomething(plotOf(output, 'Second average'))).toBe(false);
      }
    }, 30_000);
  }

  it('ALMA and KAMA follow their own settings', async () => {
    const extra: Extra = { almaOffset: 0.5, almaSigma: 3, kamaFast: 4, kamaSlow: 20 };
    for (const kind of ['ALMA', 'KAMA'] as const) {
      const output = await outputOf(SOURCE, SERIES, { kind, length: 12, ...extra });
      expectSeries(plotOf(output, 'Average'), reference(SERIES, kind, 12, extra), kind);
    }
  });

  it('a second average, and its crosses marked where the first crosses it', async () => {
    const output = await outputOf(SOURCE, SERIES, {
      kind: 'EMA',
      length: 9,
      showSecond: true,
      secondKind: 'SMA',
      secondLength: 21,
    });
    const first = reference(SERIES, 'EMA', 9);
    const second = reference(SERIES, 'SMA', 21);
    expectSeries(plotOf(output, 'Second average'), second, 'second');
    const up = crosses(first, second, true);
    const down = crosses(first, second, false);
    expect(up.some(Boolean) && down.some(Boolean)).toBe(true);
    expect(markerOf(output, 'Cross up')).toEqual(up);
    expect(markerOf(output, 'Cross down')).toEqual(down);
    const unmarked = await outputOf(SOURCE, SERIES, {
      showSecond: true,
      markCrosses: false,
    });
    expect(markerOf(unmarked, 'Cross up').some(Boolean)).toBe(false);
    expect(markerOf(unmarked, 'Cross down').some(Boolean)).toBe(false);
  });

  it('every kind runs on bars(300), as the first and as the second', async () => {
    const candles = bars(300);
    for (const kind of KINDS) {
      const output = await outputOf(SOURCE, candles, {
        kind,
        showSecond: true,
        secondKind: kind,
        secondLength: 30,
      });
      expectSeries(plotOf(output, 'Average'), reference(candles, kind, 20), `${kind} first`);
      expectSeries(
        plotOf(output, 'Second average'),
        reference(candles, kind, 30),
        `${kind} second`,
      );
    }
  }, 60_000);

  it('too few bars, a length of 1, flat prices and no volume', async () => {
    const few = SERIES.slice(0, 5);
    for (const kind of KINDS) {
      const output = await outputOf(SOURCE, few, { kind });
      expect(drawsSomething(plotOf(output, 'Average')), kind).toBe(false);
    }
    for (const kind of ['SMA', 'EMA', 'WMA', 'RMA', 'HMA', 'DEMA', 'TEMA', 'LSMA'] as const) {
      const output = await outputOf(SOURCE, SERIES.slice(0, 30), { kind, length: 1 });
      expectSeries(plotOf(output, 'Average'), closes(SERIES.slice(0, 30)), `${kind} 1`);
    }
    const flat = Array.from({ length: 60 }, (_, i) => candleAt(i, 3_600_000, 42, 42, 42, 42, 10));
    for (const kind of KINDS) {
      const output = await outputOf(SOURCE, flat, { kind, length: 10 });
      const values = plotOf(output, 'Average').filter((v) => v !== null);
      expect(values.length, kind).toBeGreaterThan(0);
      for (const value of values) expect(value, kind).toBeCloseTo(42, 9);
    }
    const silent = SERIES.slice(0, 60).map((c) => ({ ...c, volume: 0 }));
    const vwma = await outputOf(SOURCE, silent, { kind: 'VWMA', length: 10 });
    expect(drawsSomething(plotOf(vwma, 'Average'))).toBe(false);
  }, 60_000);
});
