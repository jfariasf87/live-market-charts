// Relative Volume against plain formulas: the bar's volume over the average of the bars before it,
// and today's running volume (UTC) over the average running volume at the same slot of the days
// kept before, the day the history starts inside left out; the High colours by direction; every
// option on bars(300); a daily chart, too few bars, no volume.
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import {
  drawsSomething,
  expectSeries,
  outputOf,
  plotOf,
  type Series,
  shifted,
  sma,
  volumes,
} from './check.ts';
import { bars } from './run.ts';

const SOURCE = BUNDLED_SOURCES['relative-volume'];
const DAY = 86_400_000;
const HOUR = 3_600_000;

function againstAverage(candles: readonly Candle[], length: number): Series {
  const average = shifted(sma(volumes(candles), length), 1);
  return candles.map((c, i) => {
    const a = average[i];
    return a !== null && a !== undefined && a > 0 ? c.volume / a : null;
  });
}

function atTime(candles: readonly Candle[], days: number, barMs: number): Series {
  const slots = Math.ceil(DAY / barMs);
  const slotOf = (t: number) =>
    Math.min(slots - 1, Math.floor((t - Math.floor(t / DAY) * DAY) / barMs));
  const dayOf = (t: number) => Math.floor(t / DAY);
  const first = candles[0];
  const firstDay = first === undefined ? 0 : dayOf(first.openTime);
  const partialStart = first !== undefined && slotOf(first.openTime) !== 0;
  /** The running volume of `day` by the end of `slot`. */
  const runningAt = (day: number, slot: number, upTo: number) =>
    candles
      .slice(0, upTo + 1)
      .filter((c) => dayOf(c.openTime) === day && slotOf(c.openTime) <= slot)
      .reduce((a, c) => a + c.volume, 0);
  return candles.map((c, i) => {
    const day = dayOf(c.openTime);
    const slot = slotOf(c.openTime);
    const kept = [...new Set(candles.slice(0, i + 1).map((b) => dayOf(b.openTime)))]
      .filter((d) => d < day && !(partialStart && d === firstDay))
      .slice(-days);
    const total = kept.reduce((a, d) => a + runningAt(d, slot, candles.length - 1), 0);
    const now = runningAt(day, slot, i);
    return kept.length > 0 && total > 0 ? now / (total / kept.length) : null;
  });
}

const UP = 0x26a69a;
const DOWN = 0xef5350;
const USUAL = 0x787b86;

function tones(output: DecodedOutputSnapshot): (number | null)[] {
  const plot = output.plots.find((each) => each.title === 'Relative volume');
  return Array.from(plot?.values ?? [], (value, i) =>
    Number.isFinite(value) ? (plot?.colors?.[i] ?? 0) >>> 8 : null,
  );
}

// Hourly bars from 05:00 UTC, so the first day is cut short and left out.
const HOURLY = syntheticBars(24 * 12, { spacingMs: HOUR, startMs: Date.UTC(2024, 4, 6, 5) });

describe('relative volume', () => {
  it('against the average of the 20 bars before, coloured by direction from 2', async () => {
    const output = await outputOf(SOURCE, HOURLY);
    const ratio = againstAverage(HOURLY, 20);
    expectSeries(plotOf(output, 'Relative volume'), ratio, 'ratio');
    expect(tones(output)).toEqual(
      ratio.map((r, i) => {
        if (r === null) return null;
        if (r < 2) return USUAL;
        const c = HOURLY[i];
        return c !== undefined && c.close >= c.open ? UP : DOWN;
      }),
    );
  });

  it('at the time of day, over the days kept before', async () => {
    for (const days of [10, 3, 1]) {
      const output = await outputOf(SOURCE, HOURLY, { mode: 'At the time of day', days });
      expectSeries(plotOf(output, 'Relative volume'), atTime(HOURLY, days, HOUR), `${days} days`);
    }
    // Slots without a bar hold the volume before them.
    const gappy = HOURLY.filter((_, i) => i % 7 !== 3);
    const output = await outputOf(SOURCE, gappy, { mode: 'At the time of day', days: 4 });
    expectSeries(plotOf(output, 'Relative volume'), atTime(gappy, 4, HOUR), 'gappy');
  }, 30_000);

  it('a daily chart compares with the average whichever is asked', async () => {
    const daily = syntheticBars(120, { spacingMs: DAY, startMs: Date.UTC(2024, 0, 1) });
    const output = await outputOf(SOURCE, daily, { mode: 'At the time of day', length: 10 });
    expectSeries(plotOf(output, 'Relative volume'), againstAverage(daily, 10), 'daily');
  });

  it('every option runs on bars(300)', async () => {
    const candles = bars(300);
    for (const length of [1, 20, 200]) {
      const output = await outputOf(SOURCE, candles, { length, threshold: 0.5 });
      expectSeries(plotOf(output, 'Relative volume'), againstAverage(candles, length), `${length}`);
    }
    const output = await outputOf(SOURCE, candles, { mode: 'At the time of day', days: 60 });
    expectSeries(plotOf(output, 'Relative volume'), atTime(candles, 60, HOUR), 'at time');
  });

  it('a one-minute chart keeps 1,440 slots a day for 60 days and still runs', async () => {
    const minutes = syntheticBars(1440 * 3, { spacingMs: 60_000, startMs: Date.UTC(2024, 4, 6) });
    const output = await outputOf(SOURCE, minutes, { mode: 'At the time of day', days: 60 });
    const ratio = plotOf(output, 'Relative volume');
    expect(ratio.slice(0, 1440).every((v) => v === null)).toBe(true);
    expect(ratio.slice(1440).every((v) => v !== null)).toBe(true);
  });

  it('a ratio exactly at the High level is high', async () => {
    const steady = HOURLY.slice(0, 40).map((c) => ({ ...c, volume: 10 }));
    const output = await outputOf(SOURCE, steady, { threshold: 1 });
    const shown = tones(output).filter((tone) => tone !== null);
    expect(shown.length).toBe(20);
    expect(shown.every((tone) => tone === UP || tone === DOWN)).toBe(true);
  });

  it('too few bars and no volume draw nothing', async () => {
    const few = await outputOf(SOURCE, HOURLY.slice(0, 5));
    expect(drawsSomething(plotOf(few, 'Relative volume'))).toBe(false);
    const silent = HOURLY.map((c) => ({ ...c, volume: 0 }));
    for (const mode of ['Against the average', 'At the time of day']) {
      const output = await outputOf(SOURCE, silent, { mode });
      expect(drawsSomething(plotOf(output, 'Relative volume')), mode).toBe(false);
    }
  });
});
