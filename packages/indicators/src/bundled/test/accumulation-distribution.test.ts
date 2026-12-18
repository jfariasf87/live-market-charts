// The Accumulation/Distribution Line and the Chaikin Oscillator against Chaikin's formula: the
// money flow multiplier times the volume, added up; the oscillator its 3/10 EMA difference. A
// hand-worked case, every option on bars(300), a bar with no range, and no volume.
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { ema, expectSeries, outputOf, plotOf, type Series, zip } from './check.ts';
import { bars, candleAt } from './run.ts';

const LINE = BUNDLED_SOURCES['accumulation-distribution'];
const OSCILLATOR = BUNDLED_SOURCES['chaikin-oscillator'];

function line(candles: readonly Candle[]): Series {
  let total = 0;
  return candles.map((c) => {
    const spread = c.high - c.low;
    const multiplier = spread > 0 ? (c.close - c.low - (c.high - c.close)) / spread : 0;
    total += multiplier * c.volume;
    return total;
  });
}

function oscillator(candles: readonly Candle[], fast: number, slow: number): Series {
  const ad = line(candles);
  return zip(ema(ad, fast), ema(ad, slow), (a, b) => a - b);
}

const SERIES = syntheticBars(400, { spacingMs: 3_600_000 });
const H = 3_600_000;

describe('accumulation/distribution', () => {
  it('a hand-worked line: a close at the high adds the volume, at the low takes it', async () => {
    const candles = [
      candleAt(0, H, 10, 12, 10, 12, 100), // multiplier +1: +100
      candleAt(1, H, 12, 12, 10, 10, 50), // multiplier -1: -50
      candleAt(2, H, 10, 12, 10, 11, 80), // multiplier 0: 0
      candleAt(3, H, 11, 11, 11, 11, 70), // no range: 0
      candleAt(4, H, 11, 14, 10, 13, 40), // (3 - 1) / 4 = 0.5: +20
    ];
    const output = await outputOf(LINE, candles);
    expect(plotOf(output, 'A/D')).toEqual([100, 50, 50, 50, 70]);
  });

  it('the line on two series, and bars(300)', async () => {
    for (const candles of [SERIES, bars(300)]) {
      expectSeries(plotOf(await outputOf(LINE, candles), 'A/D'), line(candles), 'A/D');
    }
  });

  it('the oscillator: 3 and 10, other lengths, and bars(300)', async () => {
    for (const [fast, slow] of [
      [3, 10],
      [5, 20],
      [1, 2],
    ] as const) {
      for (const candles of [SERIES, bars(300)]) {
        const output = await outputOf(OSCILLATOR, candles, { fastLength: fast, slowLength: slow });
        expectSeries(
          plotOf(output, 'Chaikin Oscillator'),
          oscillator(candles, fast, slow),
          `${fast}/${slow}`,
        );
      }
    }
  });

  it('no volume keeps both at zero; too few bars give the oscillator nothing', async () => {
    const silent = SERIES.slice(0, 40).map((c) => ({ ...c, volume: 0 }));
    expect(plotOf(await outputOf(LINE, silent), 'A/D').every((v) => v === 0)).toBe(true);
    const flat = plotOf(await outputOf(OSCILLATOR, silent), 'Chaikin Oscillator');
    expect(flat.filter((v) => v !== null).every((v) => v === 0)).toBe(true);
    const few = plotOf(await outputOf(OSCILLATOR, SERIES.slice(0, 5)), 'Chaikin Oscillator');
    expect(few.every((v) => v === null)).toBe(true);
  });
});
