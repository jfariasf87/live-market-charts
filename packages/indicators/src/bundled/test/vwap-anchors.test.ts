// The VWAP's anchors against a reference: the average and its bands restarted each session, week,
// month, quarter or year (UTC), or started once at a date, with nothing before it; every anchor on
// bars(300); and a date before the history, after it, and bars without volume.
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { drawsSomething, expectSeries, outputOf, plotOf, type Series } from './check.ts';
import { bars } from './run.ts';

const SOURCE = BUNDLED_SOURCES.vwap;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const ANCHORS = ['Session', 'Week', 'Month', 'Quarter', 'Year', 'Date'] as const;
type Anchor = (typeof ANCHORS)[number];

function keyOf(anchor: Anchor, t: number): number {
  const day = Math.floor(t / DAY);
  const date = new Date(t);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  if (anchor === 'Session') return day;
  if (anchor === 'Week') return Math.floor((day + 3) / 7);
  if (anchor === 'Month') return year * 12 + month;
  if (anchor === 'Quarter') return year * 4 + Math.floor((month - 1) / 3);
  if (anchor === 'Year') return year;
  return 0;
}

/** The VWAP and its bands, `mult` deviations away, of hlc3 from each anchor. */
function reference(
  candles: readonly Candle[],
  anchor: Anchor,
  anchorTime: number,
  mult: number,
): { vwap: Series; upper: Series; lower: Series } {
  const vwap: (number | null)[] = [];
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  let prices: number[] = [];
  let weights: number[] = [];
  let wasStarted = false;
  candles.forEach((bar, i) => {
    const started = anchor !== 'Date' || bar.openTime >= anchorTime;
    const before = candles[i - 1];
    const restart =
      i === 0 ||
      (anchor === 'Date'
        ? started && !wasStarted
        : before !== undefined && keyOf(anchor, bar.openTime) !== keyOf(anchor, before.openTime));
    wasStarted = started;
    if (restart) {
      prices = [];
      weights = [];
    }
    if (bar.volume > 0) {
      prices.push((bar.high + bar.low + bar.close) / 3);
      weights.push(bar.volume);
    }
    const total = weights.reduce((a, b) => a + b, 0);
    if (!started || total <= 0) {
      vwap.push(null);
      upper.push(null);
      lower.push(null);
      return;
    }
    const mean = prices.reduce((a, p, k) => a + p * (weights[k] ?? 0), 0) / total;
    const variance = prices.reduce((a, p, k) => a + (weights[k] ?? 0) * (p - mean) ** 2, 0) / total;
    const deviation = Math.sqrt(Math.max(0, variance));
    vwap.push(mean);
    upper.push(mean + mult * deviation);
    lower.push(mean - mult * deviation);
  });
  return { vwap, upper, lower };
}

async function check(
  candles: readonly Candle[],
  anchor: Anchor,
  anchorTime = 0,
  mult = 1,
): Promise<Series> {
  const output = await outputOf(SOURCE, candles, { anchor, anchorTime, mult });
  const ref = reference(candles, anchor, anchorTime, mult);
  const vwap = plotOf(output, 'VWAP');
  expectSeries(vwap, ref.vwap, `${anchor} VWAP`);
  expectSeries(plotOf(output, 'Upper band'), ref.upper, `${anchor} upper`);
  expectSeries(plotOf(output, 'Lower band'), ref.lower, `${anchor} lower`);
  return vwap;
}

/** Whether the average restarts at bar `i`: there it is the bar's own price. */
function restartsAt(candles: readonly Candle[], vwap: Series, i: number): boolean {
  const bar = candles[i];
  const value = vwap[i];
  if (bar === undefined || value === null || value === undefined) return false;
  return Math.abs(value - (bar.high + bar.low + bar.close) / 3) <= 1e-8;
}

const HOURLY = syntheticBars(24 * 40, { spacingMs: HOUR, startMs: Date.UTC(2024, 0, 29) });
const DAILY = syntheticBars(900, { spacingMs: DAY, startMs: Date.UTC(2023, 0, 1) });

describe('vwap anchors', () => {
  it('each session, week, month, quarter and year restarts it', async () => {
    await check(HOURLY, 'Session');
    const weekly = await check(HOURLY, 'Week');
    // 2024-02-05 was a Monday: the week restarts at its midnight, 7 days into the bars.
    expect(restartsAt(HOURLY, weekly, 24 * 7)).toBe(true);
    const monthly = await check(HOURLY, 'Month');
    // 2024-03-01, 32 days in (2024 is a leap year); not the day before.
    expect(restartsAt(HOURLY, monthly, 24 * 32)).toBe(true);
    expect(restartsAt(HOURLY, monthly, 24 * 31)).toBe(false);
    await check(DAILY, 'Quarter', 0, 2);
    await check(DAILY, 'Year', 0, 0.5);
  }, 60_000);

  it('a date starts it once, with nothing before; not set, it starts at the first bar', async () => {
    const at = HOURLY[100]?.openTime ?? 0;
    const anchored = await check(HOURLY, 'Date', at);
    expect(anchored.slice(0, 100).every((value) => value === null)).toBe(true);
    expect(restartsAt(HOURLY, anchored, 100)).toBe(true);
    // Between two bars: the first bar after it.
    await check(HOURLY, 'Date', at + 1);
    const unset = await check(HOURLY, 'Date', 0);
    expect(restartsAt(HOURLY, unset, 0)).toBe(true);
    // Never restarted after: the last value weighs every bar.
    expect(unset.every((value) => value !== null)).toBe(true);
  });

  it('a date after the history shows nothing', async () => {
    const after = await check(HOURLY, 'Date', (HOURLY.at(-1)?.openTime ?? 0) + DAY);
    expect(drawsSomething(after)).toBe(false);
  });

  it('every anchor runs on bars(300), and bars without volume leave it as it was', async () => {
    const candles = bars(300);
    for (const anchor of ANCHORS) await check(candles, anchor, candles[40]?.openTime ?? 0, 1.5);
    const gappy = HOURLY.slice(0, 120).map((c, i) => (i % 5 === 0 ? { ...c, volume: 0 } : c));
    for (const anchor of ANCHORS) await check(gappy, anchor, gappy[30]?.openTime ?? 0);
  }, 60_000);
});
