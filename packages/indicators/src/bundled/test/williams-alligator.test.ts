// The Williams Alligator against Bill Williams' definition: smoothed moving averages (Wilder's,
// started from the simple average) of the median price, drawn shifted ahead by their offsets;
// every option on bars(300), too few bars and flat prices.
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { drawsSomething, expectSeries, hl2, outputOf, plotOf, rma, shifted } from './check.ts';
import { bars, candleAt } from './run.ts';

const SOURCE = BUNDLED_SOURCES['williams-alligator'];
const LINES = [
  ['Jaw', 'jawLength', 'jawOffset', 13, 8],
  ['Teeth', 'teethLength', 'teethOffset', 8, 5],
  ['Lips', 'lipsLength', 'lipsOffset', 5, 3],
] as const;

async function check(
  candles: readonly Candle[],
  lengths: readonly number[],
  offsets: readonly number[],
) {
  const values: Record<string, number> = {};
  LINES.forEach(([, lengthId, offsetId], k) => {
    values[lengthId] = lengths[k] ?? 0;
    values[offsetId] = offsets[k] ?? 0;
  });
  const output = await outputOf(SOURCE, candles, values);
  LINES.forEach(([title], k) => {
    // The engine hands the plot over moved by its offset: bar i shows the average of bar i - offset.
    const expected = shifted(rma(hl2(candles), lengths[k] ?? 0), offsets[k] ?? 0);
    expectSeries(plotOf(output, title), expected, title);
  });
  return output;
}

const SERIES = syntheticBars(300, { spacingMs: 3_600_000 });

describe('williams alligator', () => {
  it('13/8, 8/5 and 5/3: each line smoothed and shifted ahead', async () => {
    await check(SERIES, [13, 8, 5], [8, 5, 3]);
  });

  it('every option runs on bars(300), with no shift and with longer ones', async () => {
    const candles = bars(300);
    await check(candles, [13, 8, 5], [8, 5, 3]);
    await check(candles, [1, 1, 1], [0, 0, 0]);
    await check(candles, [34, 21, 13], [13, 8, 5]);
  });

  it('too few bars draw nothing; flat prices put every line at the price', async () => {
    const few = await outputOf(SOURCE, SERIES.slice(0, 4));
    for (const [title] of LINES) expect(drawsSomething(plotOf(few, title))).toBe(false);
    const flat = Array.from({ length: 40 }, (_, i) => candleAt(i, 3_600_000, 8, 9, 7, 8, 1));
    const output = await check(flat, [13, 8, 5], [8, 5, 3]);
    for (const [title] of LINES) {
      expect(
        plotOf(output, title)
          .filter((v) => v !== null)
          .every((v) => v === 8),
      ).toBe(true);
    }
  });
});
