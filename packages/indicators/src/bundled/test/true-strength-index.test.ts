// The True Strength Index against Blau's formula: the price change and its absolute value, each
// smoothed by two EMAs, their ratio times 100, and an EMA of it as the signal; every option on
// bars(300), too few bars and flat prices.
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import {
  closes,
  drawsSomething,
  ema,
  expectSeries,
  outputOf,
  plotOf,
  type Series,
  shifted,
  zip,
} from './check.ts';
import { bars, candleAt } from './run.ts';

const SOURCE = BUNDLED_SOURCES['true-strength-index'];

function reference(source: Series, long: number, short: number, signal: number) {
  const change = zip(source, shifted(source, 1), (a, b) => a - b);
  const numerator = ema(ema(change, long), short);
  const denominator = ema(
    ema(
      change.map((v) => (v === null ? null : Math.abs(v))),
      long,
    ),
    short,
  );
  const tsi = zip(numerator, denominator, (n, d) => (d !== 0 ? (100 * n) / d : null));
  return { tsi, signal: ema(tsi, signal) };
}

const SERIES = syntheticBars(400, { spacingMs: 3_600_000 });

describe('true strength index', () => {
  it('25, 13 and 13, and stays between -100 and 100', async () => {
    const output = await outputOf(SOURCE, SERIES);
    const ref = reference(closes(SERIES), 25, 13, 13);
    expectSeries(plotOf(output, 'TSI'), ref.tsi, 'TSI');
    expectSeries(plotOf(output, 'Signal'), ref.signal, 'signal');
    for (const value of plotOf(output, 'TSI')) {
      if (value !== null) expect(Math.abs(value)).toBeLessThanOrEqual(100);
    }
  });

  it('every option runs on bars(300)', async () => {
    const candles = bars(300);
    for (const [long, short, signal] of [
      [25, 13, 13],
      [1, 1, 1],
      [40, 20, 7],
    ] as const) {
      const output = await outputOf(SOURCE, candles, {
        longLength: long,
        shortLength: short,
        signalLength: signal,
      });
      const ref = reference(closes(candles), long, short, signal);
      expectSeries(plotOf(output, 'TSI'), ref.tsi, `TSI ${long}/${short}`);
      expectSeries(plotOf(output, 'Signal'), ref.signal, `signal ${signal}`);
    }
  });

  it('too few bars and flat prices draw nothing', async () => {
    const few = await outputOf(SOURCE, SERIES.slice(0, 30));
    expect(drawsSomething(plotOf(few, 'TSI'))).toBe(false);
    const flat = Array.from({ length: 80 }, (_, i) => candleAt(i, 3_600_000, 3, 3, 3, 3, 1));
    const output = await outputOf(SOURCE, flat);
    expect(drawsSomething(plotOf(output, 'TSI'))).toBe(false);
    expect(drawsSomething(plotOf(output, 'Signal'))).toBe(false);
  });
});
