// The Chandelier Exit against its formula: the highest high less a multiple of Wilder's ATR while
// long, the lowest low plus it while short, flipping when a close crosses the stop of the bar
// before; from closes too; every option on bars(300), too few bars and flat prices.
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import {
  atr,
  closes,
  drawsSomething,
  expectSeries,
  highest,
  highs,
  lowest,
  lows,
  markerOf,
  outputOf,
  plotOf,
  zip,
} from './check.ts';
import { bars, candleAt } from './run.ts';

const SOURCE = BUNDLED_SOURCES['chandelier-exit'];

function reference(
  candles: readonly Candle[],
  length: number,
  multiple: number,
  fromCloses: boolean,
) {
  const range = atr(candles, length);
  const top = highest(fromCloses ? closes(candles) : highs(candles), length);
  const bottom = lowest(fromCloses ? closes(candles) : lows(candles), length);
  const longStop = zip(top, range, (h, r) => h - multiple * r);
  const shortStop = zip(bottom, range, (l, r) => l + multiple * r);
  let direction = 1;
  const long: (number | null)[] = [];
  const short: (number | null)[] = [];
  const turnsLong: boolean[] = [];
  const turnsShort: boolean[] = [];
  candles.forEach((bar, i) => {
    const before = direction;
    const lastLong = longStop[i - 1];
    const lastShort = shortStop[i - 1];
    if (
      lastLong !== null &&
      lastLong !== undefined &&
      lastShort !== null &&
      lastShort !== undefined
    ) {
      if (direction === 1 && bar.close < lastLong) direction = -1;
      else if (direction === -1 && bar.close > lastShort) direction = 1;
    }
    long.push(direction === 1 ? (longStop[i] ?? null) : null);
    short.push(direction === -1 ? (shortStop[i] ?? null) : null);
    turnsLong.push(direction === 1 && before === -1);
    turnsShort.push(direction === -1 && before === 1);
  });
  return { long, short, turnsLong, turnsShort };
}

async function check(candles: readonly Candle[], length = 22, multiple = 3, fromCloses = false) {
  const output = await outputOf(SOURCE, candles, { length, multiple, fromCloses });
  const ref = reference(candles, length, multiple, fromCloses);
  expectSeries(plotOf(output, 'Long stop'), ref.long, 'long stop');
  expectSeries(plotOf(output, 'Short stop'), ref.short, 'short stop');
  expect(markerOf(output, 'Turns long')).toEqual(ref.turnsLong);
  expect(markerOf(output, 'Turns short')).toEqual(ref.turnsShort);
  return ref;
}

const SERIES = syntheticBars(500, { spacingMs: 3_600_000 });

describe('chandelier exit', () => {
  it('22 bars and 3 ATRs: long and short stops, and the flips between them', async () => {
    const ref = await check(SERIES);
    expect(ref.turnsLong.some(Boolean) && ref.turnsShort.some(Boolean)).toBe(true);
  });

  it('other lengths and multiples, and extremes from closes', async () => {
    await check(SERIES, 10, 2);
    await check(SERIES, 22, 3, true);
  });

  it('every option runs on bars(300)', async () => {
    const candles = bars(300);
    await check(candles);
    await check(candles, 1, 0.1, true);
    await check(candles, 50, 5);
  });

  it('too few bars draw nothing; flat prices hang both stops at the price', async () => {
    const few = await outputOf(SOURCE, SERIES.slice(0, 10), {});
    expect(drawsSomething(plotOf(few, 'Long stop'))).toBe(false);
    const flat = Array.from({ length: 40 }, (_, i) => candleAt(i, 3_600_000, 5, 5, 5, 5, 1));
    const ref = await check(flat);
    expect(ref.long.filter((v) => v !== null).every((v) => v === 5)).toBe(true);
    expect(ref.turnsShort.some(Boolean)).toBe(false);
  });
});
