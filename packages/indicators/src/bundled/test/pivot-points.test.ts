// Pivot Points against the published formulas: the periods built from the chart's bars in UTC,
// each whole period's high, low and close giving the next period's levels, drawn across it, for
// every type and period, every option on bars(300), and too few bars and flat prices.
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { outputOf } from './check.ts';
import { expectNear } from './pinets.ts';
import { bars, candleAt } from './run.ts';

const SOURCE = BUNDLED_SOURCES['pivot-points'];
const HOUR = 3_600_000;
const DAY = 86_400_000;
const TYPES = ['Traditional', 'Classic', 'Fibonacci', 'Woodie', 'Camarilla'] as const;
type Type = (typeof TYPES)[number];
type Period = 'Day' | 'Week' | 'Month' | 'Quarter' | 'Year';
const NAMES = ['P', 'R1', 'R2', 'R3', 'R4', 'S1', 'S2', 'S3', 'S4'];

function keyOf(period: Period, t: number): number {
  const day = Math.floor(t / DAY);
  const date = new Date(t);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  if (period === 'Day') return day;
  if (period === 'Week') return Math.floor((day + 3) / 7);
  if (period === 'Month') return year * 12 + month;
  if (period === 'Quarter') return year * 4 + Math.floor((month - 1) / 3);
  return year;
}

/** The nine levels from a period's high, low and close: P, R1 to R4, S1 to S4. */
function levelsOf(type: Type, h: number, l: number, c: number): (number | null)[] {
  const range = h - l;
  const p = (h + l + c) / 3;
  if (type === 'Woodie') {
    const w = (h + l + 2 * c) / 4;
    return [w, 2 * w - l, w + range, null, null, 2 * w - h, w - range, null, null];
  }
  if (type === 'Camarilla') {
    const steps = [12, 6, 4, 2].map((d) => (range * 1.1) / d);
    return [null, ...steps.map((s) => c + s), ...steps.map((s) => c - s)];
  }
  if (type === 'Fibonacci') {
    return [
      p,
      p + 0.382 * range,
      p + 0.618 * range,
      p + range,
      null,
      p - 0.382 * range,
      p - 0.618 * range,
      p - range,
      null,
    ];
  }
  const base = [p, 2 * p - l, p + range];
  const support = [2 * p - h, p - range];
  if (type === 'Classic') {
    return [...base, p + 2 * range, p + 3 * range, ...support, p - 2 * range, p - 3 * range];
  }
  return [...base, h + 2 * (p - l), null, ...support, l - 2 * (h - p), null];
}

interface Level {
  readonly left: number;
  readonly right: number;
  readonly price: number;
  readonly name: string;
  readonly current: boolean;
}

function reference(candles: readonly Candle[], type: Type, period: Period, shown: number): Level[] {
  const periods: { start: number; levels: (number | null)[] }[] = [];
  let start = 0;
  for (let i = 1; i <= candles.length; i += 1) {
    const bar = candles[i];
    const before = candles[i - 1];
    if (before === undefined) break;
    if (bar !== undefined && keyOf(period, bar.openTime) === keyOf(period, before.openTime)) {
      continue;
    }
    // Bars start..i-1 are one period; whole when the history holds its first bar.
    if (start > 0 && bar !== undefined) {
      const span = candles.slice(start, i);
      const h = Math.max(...span.map((c) => c.high));
      const l = Math.min(...span.map((c) => c.low));
      periods.push({ start: i, levels: levelsOf(type, h, l, before.close) });
    }
    start = i;
  }
  const last = candles.length - 1;
  const out: Level[] = [];
  const from = Math.max(0, periods.length - shown);
  for (let i = from; i < periods.length; i += 1) {
    const here = periods[i];
    if (here === undefined) continue;
    const current = i === periods.length - 1;
    const right = current ? last : (periods[i + 1]?.start ?? last + 1) - 1;
    here.levels.forEach((price, k) => {
      if (price !== null) {
        out.push({ left: here.start, right, price, name: NAMES[k] ?? '', current });
      }
    });
  }
  return out;
}

function drawn(output: DecodedOutputSnapshot): Level[] {
  return output.lines.map((line, i) => ({
    left: line.x1 ?? Number.NaN,
    right: line.x2 ?? Number.NaN,
    price: line.y1 ?? Number.NaN,
    name: output.labels[i]?.text ?? '',
    current: line.extend === 'right',
  }));
}

function expectLevels(actual: readonly Level[], expected: readonly Level[], what: string): void {
  expect(actual.length, `${what}: levels`).toBe(expected.length);
  actual.forEach((level, i) => {
    const want = expected[i];
    if (want === undefined) return;
    expect([level.left, level.right, level.name, level.current], `${what} #${i}`).toEqual([
      want.left,
      want.right,
      want.name,
      want.current,
    ]);
    expectNear(level.price, want.price, `${what} #${i} price`);
  });
}

async function check(
  candles: readonly Candle[],
  type: Type,
  period: Period,
  shown: number,
  extra: Record<string, string | number | boolean> = {},
): Promise<DecodedOutputSnapshot> {
  const output = await outputOf(SOURCE, candles, { kind: type, period, shown, ...extra });
  expectLevels(drawn(output), reference(candles, type, period, shown), `${type} ${period}`);
  return output;
}

const HOURLY = syntheticBars(24 * 50, { spacingMs: HOUR, startMs: Date.UTC(2024, 0, 1) });
const DAILY = syntheticBars(800, { spacingMs: DAY, startMs: Date.UTC(2022, 0, 3) });

describe('pivot points', () => {
  it('a hand-worked day: the five types from H 110, L 90, C 105', () => {
    expect(levelsOf('Traditional', 110, 90, 105)).toEqual([
      101.66666666666667,
      113.33333333333334,
      121.66666666666667,
      133.33333333333334,
      null,
      93.33333333333334,
      81.66666666666667,
      73.33333333333334,
      null,
    ]);
    const classic = levelsOf('Classic', 110, 90, 105);
    expect(classic[3]).toBeCloseTo(141.6666666667, 9);
    expect(classic[8]).toBeCloseTo(41.6666666667, 9);
    expect(levelsOf('Woodie', 110, 90, 105)).toEqual([
      102.5,
      115,
      122.5,
      null,
      null,
      95,
      82.5,
      null,
      null,
    ]);
    const camarilla = levelsOf('Camarilla', 110, 90, 105);
    expect(camarilla[0]).toBeNull();
    expect(camarilla[4]).toBeCloseTo(116, 9);
    expect(camarilla[8]).toBeCloseTo(94, 9);
    expect(levelsOf('Fibonacci', 110, 90, 105)[2]).toBeCloseTo(101.6666666667 + 12.36, 9);
  });

  it('daily levels on an hourly chart, drawn across each day, with their names', async () => {
    for (const type of TYPES) {
      const output = await check(HOURLY, type, 'Day', 5);
      expect(output.labels.length).toBe(output.lines.length);
    }
  }, 30_000);

  it('weeks, months, quarters and years, and Auto by the chart’s timeframe', async () => {
    await check(HOURLY, 'Traditional', 'Week', 10);
    await check(DAILY, 'Classic', 'Month', 6);
    await check(DAILY, 'Fibonacci', 'Quarter', 4);
    await check(DAILY, 'Woodie', 'Year', 3);
    // An hourly chart: weeks; a daily chart: months; a 15-minute chart: days.
    const auto = await outputOf(SOURCE, HOURLY, { shown: 50 });
    expectLevels(drawn(auto), reference(HOURLY, 'Traditional', 'Week', 50), 'auto hourly');
    const autoDaily = await outputOf(SOURCE, DAILY, { shown: 50 });
    expectLevels(drawn(autoDaily), reference(DAILY, 'Traditional', 'Month', 50), 'auto daily');
  }, 60_000);

  it('prices in the labels, and no labels', async () => {
    const priced = await outputOf(SOURCE, HOURLY, { period: 'Day', shown: 1, showPrices: true });
    const first = priced.labels[0];
    // The price to the chart's tick, 0.01 here.
    expect(first?.text).toMatch(/^P \d+\.\d{2}$/);
    expect(Math.abs(Number(first?.text.slice(2)) - (first?.y ?? 0))).toBeLessThanOrEqual(0.005);
    const bare = await outputOf(SOURCE, HOURLY, { period: 'Day', shown: 2, showLabels: false });
    expect(bare.labels).toEqual([]);
    expect(bare.lines.length).toBe(14);
  });

  it('every option runs on bars(300)', async () => {
    const candles = bars(300);
    for (const type of TYPES) {
      for (const period of ['Day', 'Week'] as const) {
        await check(candles, type, period, 3);
      }
    }
  }, 60_000);

  it('too few bars draw nothing; flat prices put every level at the price', async () => {
    const few = HOURLY.slice(0, 20);
    const none = await outputOf(SOURCE, few, { period: 'Day' });
    expect(none.lines).toEqual([]);
    expect(none.labels).toEqual([]);
    const one = await outputOf(SOURCE, [candleAt(0, HOUR, 1, 2, 0.5, 1.5, 3)], {});
    expect(one.lines).toEqual([]);
    const flat = Array.from({ length: 24 * 4 }, (_, i) => candleAt(i, HOUR, 7, 7, 7, 7, 1));
    const output = await check(flat, 'Classic', 'Day', 5);
    for (const line of output.lines) expect(line.y1).toBe(7);
  });
});
