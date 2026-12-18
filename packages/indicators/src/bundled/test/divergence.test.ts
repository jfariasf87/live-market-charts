// Divergence against a reference: swings found as the engine finds them, each compared with the
// swing before on its side within the gap, regular and hidden divergences drawn on the oscillator
// and on the price chart with their labels, known `right` bars after the second swing; the six
// oscillators against their formulas; every option on bars(300); too few bars and flat prices.
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import {
  closes,
  ema,
  expectSeries,
  outputOf,
  plotOf,
  rma,
  type Series,
  shifted,
  sma,
  windowAt,
  zip,
} from './check.ts';
import { expectNear } from './pinets.ts';
import { bars, candleAt } from './run.ts';
import { swings } from './swings.ts';

const SOURCE = BUNDLED_SOURCES.divergence;

interface Params {
  readonly left: number;
  readonly right: number;
  readonly maxGap: number;
  readonly showHidden: boolean;
  readonly onPrice: boolean;
}
const DEFAULTS: Params = { left: 5, right: 5, maxGap: 60, showHidden: true, onPrice: true };

interface Mark {
  readonly from: number;
  readonly to: number;
  readonly fromValue: number;
  readonly toValue: number;
  readonly fromPrice: number;
  readonly toPrice: number;
  readonly name: string;
}

function rsi(source: Series, length: number): Series {
  const change = zip(source, shifted(source, 1), (a, b) => a - b);
  const up = rma(
    change.map((c) => (c === null ? null : Math.max(c, 0))),
    length,
  );
  const down = rma(
    change.map((c) => (c === null ? null : Math.max(-c, 0))),
    length,
  );
  return zip(up, down, (u, d) => (d === 0 ? 100 : u === 0 ? 0 : 100 - 100 / (1 + u / d)));
}

function cci(candles: readonly Candle[], length: number): Series {
  const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
  const mean = sma(tp, length);
  return tp.map((value, i) => {
    const window = windowAt(tp, i, length);
    const m = mean[i];
    if (window === null || m === null || m === undefined || value === null) return null;
    const deviation = window.reduce((a, b) => a + Math.abs(b - m), 0) / length;
    return deviation === 0 ? null : (value - m) / (0.015 * deviation);
  });
}

function stochastic(candles: readonly Candle[], length: number): Series {
  const raw = candles.map((c, i) => {
    if (i - length + 1 < 0) return null;
    const window = candles.slice(i - length + 1, i + 1);
    const hh = Math.max(...window.map((b) => b.high));
    const ll = Math.min(...window.map((b) => b.low));
    return hh === ll ? null : (100 * (c.close - ll)) / (hh - ll);
  });
  return sma(raw, 3);
}

function obv(candles: readonly Candle[]): Series {
  let total = 0;
  return candles.map((c, i) => {
    const before = candles[i - 1];
    if (before !== undefined) total += Math.sign(c.close - before.close) * c.volume;
    return total;
  });
}

/** The divergences `values` and the bars draw, in the order they are known. */
function reference(candles: readonly Candle[], values: Series, p: Params): Mark[] {
  const marks: { known: number; mark: Mark }[] = [];
  for (const side of ['low', 'high'] as const) {
    let before: { bar: number; price: number; value: number | null } | null = null;
    for (const swing of swings(candles, p.left, p.right, side)) {
      const value = values[swing.bar] ?? null;
      if (
        before !== null &&
        value !== null &&
        before.value !== null &&
        swing.bar - before.bar <= p.maxGap
      ) {
        const lower = swing.price < before.price;
        const higher = swing.price > before.price;
        const oscLower = value < before.value;
        const oscHigher = value > before.value;
        let name: string | null = null;
        if (side === 'low' && lower && oscHigher) name = 'Bull';
        else if (side === 'low' && p.showHidden && higher && oscLower) name = 'Hidden bull';
        else if (side === 'high' && higher && oscLower) name = 'Bear';
        else if (side === 'high' && p.showHidden && lower && oscHigher) name = 'Hidden bear';
        if (name !== null) {
          marks.push({
            known: swing.known + (side === 'high' ? 0.5 : 0),
            mark: {
              from: before.bar,
              to: swing.bar,
              fromValue: before.value,
              toValue: value,
              fromPrice: before.price,
              toPrice: swing.price,
              name,
            },
          });
        }
      }
      before = { bar: swing.bar, price: swing.price, value };
    }
  }
  return marks.sort((a, b) => a.known - b.known).map((each) => each.mark);
}

function drawn(output: DecodedOutputSnapshot): Mark[] {
  const onOscillator = output.lines.filter((line) => !line.forceOverlay);
  return onOscillator.map((line, i) => ({
    from: line.x1 ?? Number.NaN,
    to: line.x2 ?? Number.NaN,
    fromValue: line.y1 ?? Number.NaN,
    toValue: line.y2 ?? Number.NaN,
    fromPrice: Number.NaN,
    toPrice: Number.NaN,
    name: output.labels[i]?.text ?? '',
  }));
}

function expectMarks(output: DecodedOutputSnapshot, expected: readonly Mark[], p: Params): void {
  const actual = drawn(output);
  expect(actual.map((m) => [m.from, m.to, m.name])).toEqual(
    expected.map((m) => [m.from, m.to, m.name]),
  );
  actual.forEach((mark, i) => {
    expectNear(mark.fromValue, expected[i]?.fromValue ?? null, `mark ${i} from`);
    expectNear(mark.toValue, expected[i]?.toValue ?? null, `mark ${i} to`);
  });
  const onPrice = output.lines.filter((line) => line.forceOverlay);
  if (!p.onPrice) {
    expect(onPrice).toEqual([]);
    return;
  }
  expect(onPrice.map((line) => [line.x1, line.x2])).toEqual(expected.map((m) => [m.from, m.to]));
  onPrice.forEach((line, i) => {
    expectNear(line.y1, expected[i]?.fromPrice ?? null, `price line ${i} from`);
    expectNear(line.y2, expected[i]?.toPrice ?? null, `price line ${i} to`);
  });
  expect(output.labels.map((label) => [label.x, label.text])).toEqual(
    expected.map((m) => [m.to, m.name]),
  );
}

async function check(
  candles: readonly Candle[],
  over: Partial<Params> & { oscillator?: string; length?: number } = {},
): Promise<Mark[]> {
  const p = { ...DEFAULTS, ...over };
  const output = await outputOf(SOURCE, candles, over);
  const values = plotOf(output, 'Oscillator');
  const expected = reference(candles, values, p);
  expectMarks(output, expected, p);
  return expected;
}

const SERIES = syntheticBars(600, { spacingMs: 3_600_000 });

describe('divergence', () => {
  it('the six oscillators are their formulas', async () => {
    const src = closes(SERIES);
    const cases: [string, Series, number][] = [
      ['RSI', rsi(src, 14), 0],
      ['MACD', zip(ema(src, 12), ema(src, 26), (a, b) => a - b), 0],
      ['OBV', obv(SERIES), 0],
      ['Stochastic', stochastic(SERIES, 14), 0],
      ['CCI', cci(SERIES, 20), 0],
    ];
    for (const [oscillator, expected] of cases) {
      const length = oscillator === 'CCI' ? 20 : 14;
      const output = await outputOf(SOURCE, SERIES, { oscillator, length });
      expectSeries(plotOf(output, 'Oscillator'), expected, oscillator);
    }
    const mfi = plotOf(await outputOf(SOURCE, SERIES, { oscillator: 'MFI' }), 'Oscillator');
    for (const value of mfi.slice(15)) {
      expect(value).not.toBeNull();
      expect(value as number).toBeGreaterThanOrEqual(0);
      expect(value as number).toBeLessThanOrEqual(100);
    }
  });

  it('RSI with the defaults: regular and hidden divergences of both sides', async () => {
    const marks = await check(SERIES);
    for (const name of ['Bull', 'Bear', 'Hidden bull', 'Hidden bear']) {
      expect(
        marks.some((m) => m.name === name),
        name,
      ).toBe(true);
    }
  });

  it('every oscillator finds its own, and the options change what is drawn', async () => {
    for (const oscillator of ['MACD', 'OBV', 'Stochastic', 'CCI', 'MFI']) {
      await check(SERIES, { oscillator });
    }
    const regular = await check(SERIES, { showHidden: false, onPrice: false });
    expect(regular.every((m) => !m.name.startsWith('Hidden'))).toBe(true);
    const close = await check(SERIES, { maxGap: 10, left: 3, right: 2 });
    expect(close.every((m) => m.to - m.from <= 10)).toBe(true);
  });

  it('every option runs on bars(300)', async () => {
    const candles = bars(300);
    for (const oscillator of ['RSI', 'MACD', 'OBV', 'Stochastic', 'CCI', 'MFI']) {
      await check(candles, { oscillator, left: 2, right: 2 });
    }
    await check(candles, { length: 2, left: 1, right: 1, maxGap: 2 });
  });

  it('too few bars and flat prices find nothing', async () => {
    const few = await outputOf(SOURCE, SERIES.slice(0, 8));
    expect(few.lines).toEqual([]);
    expect(few.labels).toEqual([]);
    const flat = Array.from({ length: 80 }, (_, i) => candleAt(i, 3_600_000, 4, 4, 4, 4, 1));
    const output = await outputOf(SOURCE, flat);
    expect(output.lines).toEqual([]);
  });
});
