// Rate of Change and Momentum against their formulas, every option on bars(300), too few bars,
// and a source that is zero N bars back.
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import {
  closes,
  drawsSomething,
  expectSeries,
  hl2,
  outputOf,
  plotOf,
  type Series,
} from './check.ts';
import { bars, candleAt } from './run.ts';

const SOURCE = BUNDLED_SOURCES['rate-of-change'];

function change(source: Series, length: number, percent: boolean): Series {
  return source.map((value, i) => {
    const past = source[i - length];
    if (value === null || past === null || past === undefined) return null;
    if (!percent) return value - past;
    return past !== 0 ? (100 * (value - past)) / past : null;
  });
}

const SERIES = syntheticBars(300, { spacingMs: 3_600_000 });

describe('rate of change', () => {
  it('the percentage change over 10 bars, and over 3', async () => {
    for (const length of [10, 3]) {
      const output = await outputOf(SOURCE, SERIES, { length });
      expectSeries(plotOf(output, 'Change'), change(closes(SERIES), length, true), `ROC ${length}`);
    }
  });

  it('Momentum in price, from another source', async () => {
    const output = await outputOf(SOURCE, SERIES, {
      mode: 'Momentum, price',
      length: 14,
      source: 'hl2',
    });
    expectSeries(plotOf(output, 'Change'), change(hl2(SERIES), 14, false), 'momentum');
  });

  it('every option runs on bars(300)', async () => {
    const candles = bars(300);
    for (const mode of ['Rate of change, %', 'Momentum, price'] as const) {
      for (const length of [1, 10, 100]) {
        const output = await outputOf(SOURCE, candles, { mode, length });
        expectSeries(
          plotOf(output, 'Change'),
          change(closes(candles), length, mode === 'Rate of change, %'),
          `${mode} ${length}`,
        );
      }
    }
  });

  it('too few bars draw nothing; a zero N bars back has no percentage', async () => {
    const few = await outputOf(SOURCE, SERIES.slice(0, 10), {});
    expect(drawsSomething(plotOf(few, 'Change'))).toBe(false);
    const fromZero = [0, 0, 1, 2, 3].map((c, i) => candleAt(i, 3_600_000, c, c, c, c, 1));
    const roc = await outputOf(SOURCE, fromZero, { length: 2 });
    expect(plotOf(roc, 'Change')).toEqual([null, null, null, null, 200]);
    const momentum = await outputOf(SOURCE, fromZero, { length: 2, mode: 'Momentum, price' });
    expect(plotOf(momentum, 'Change')).toEqual([null, null, 1, 2, 2]);
  });
});
