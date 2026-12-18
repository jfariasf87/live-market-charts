// Relative Strength against the price relative: the close over the benchmark's close on the same
// bar, set to 100 at the first bar both have, and its average; another benchmark and length; every
// option on bars(300); a benchmark with no bars, and a benchmark close of zero.
import type { Candle } from '@md/protocol/base';
import type { SecurityDataSource } from '@md/protocol/pine';
import { SyntheticSecurityData, syntheticBars, toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { drawsSomething, expectSeries, outputOf, plotOf, type Series, sma } from './check.ts';
import { bars, candleAt } from './run.ts';

const SOURCE = BUNDLED_SOURCES['relative-strength'];
const HOUR = 3_600_000;

function reference(candles: readonly Candle[], benchmark: readonly Candle[], length: number) {
  const closeAt = new Map(benchmark.map((c) => [c.openTime, c.close]));
  let base: number | null = null;
  const strength: Series = candles.map((c) => {
    const other = closeAt.get(c.openTime);
    if (other === undefined || !(other > 0)) return null;
    const ratio = c.close / other;
    base ??= ratio;
    return (100 * ratio) / base;
  });
  return { strength, average: sma(strength, length) };
}

async function check(candles: readonly Candle[], symbol: string, length: number) {
  const data = SyntheticSecurityData.over(candles);
  // The engine asks for a bare symbol on the chart's exchange, Binance here.
  const asked = symbol.includes(':') ? symbol : `BINANCE:${symbol}`;
  const benchmark = data.klines({ symbol: asked, interval: HOUR / 1000 }) ?? [];
  const output = await outputOf(SOURCE, candles, { benchmark: symbol, length }, null, data);
  const ref = reference(candles, benchmark, length);
  expectSeries(plotOf(output, 'Relative strength'), ref.strength, `${symbol} strength`);
  expectSeries(plotOf(output, 'Average'), ref.average, `${symbol} average`);
  return ref;
}

const SERIES = syntheticBars(300, { spacingMs: HOUR });

describe('relative strength', () => {
  it('against ETHUSDT: 100 at the first bar, then the ratio of the closes', async () => {
    const ref = await check(SERIES, 'ETHUSDT', 50);
    expect(ref.strength[0]).toBe(100);
    expect(ref.strength.some((v) => v !== null && v > 100)).toBe(true);
  });

  it('another benchmark and average length, and bars(300)', async () => {
    await check(SERIES, 'XRPUSDT', 10);
    // bars(300) open at 22:13:20, off the hour the benchmark's bars open on: the engine pairs
    // them by hour, so only the run and the average of what it drew are checked.
    const candles = bars(300);
    for (const length of [1, 50]) {
      const output = await outputOf(
        SOURCE,
        candles,
        { benchmark: 'BINANCE:SOLUSDT', length },
        null,
        SyntheticSecurityData.over(candles),
      );
      const strength = plotOf(output, 'Relative strength');
      expect(strength.every((v) => v !== null)).toBe(true);
      expectSeries(plotOf(output, 'Average'), sma(strength, length), `average ${length}`);
    }
  });

  it('the chart’s own market as its benchmark is even, at 100 throughout', async () => {
    const output = await outputOf(SOURCE, SERIES, {}, null, SyntheticSecurityData.over(SERIES));
    expect(plotOf(output, 'Relative strength').every((v) => v === 100)).toBe(true);
  });

  it('a benchmark with no bars draws nothing; a zero close skips that bar', async () => {
    const none: SecurityDataSource = { candles: async () => toBarBlock([]) };
    const output = await outputOf(
      SOURCE,
      SERIES.slice(0, 50),
      { benchmark: 'ETHUSDT' },
      null,
      none,
    );
    expect(drawsSomething(plotOf(output, 'Relative strength'))).toBe(false);
    const benchmark = [2, 0, 4, 5].map((c, i) => candleAt(i, HOUR, c, c, c, c, 1));
    const chart = [10, 10, 10, 10].map((c, i) => candleAt(i, HOUR, c, c, c, c, 1));
    const served: SecurityDataSource = { candles: async () => toBarBlock(benchmark) };
    const zero = await outputOf(SOURCE, chart, { benchmark: 'ETHUSDT', length: 1 }, null, served);
    expect(plotOf(zero, 'Relative strength')).toEqual([100, null, 50, 40]);
  });
});
