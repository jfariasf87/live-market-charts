// Market Structure against a reference: swings found as the engine finds them and labelled against
// the one before on their side; a close beyond the last unbroken swing drawn as BOS with the trend
// or CHoCH against it; the zig zag's turning points, a same-side swing moving the last one further,
// and its live leg to the furthest price since; every option on bars(300); too few bars, flat.
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import type { Candle } from '@md/protocol/base';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { outputOf } from './check.ts';
import { expectNear } from './pinets.ts';
import { bars, candleAt } from './run.ts';
import { swings } from './swings.ts';

const SOURCE = BUNDLED_SOURCES['market-structure'];
const UP = 0x26a69a;
const DOWN = 0xef5350;
const ZIGZAG = 0xff9800;

interface Point {
  readonly x: number;
  readonly y: number;
  readonly text: string;
}
interface Segment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

function reference(candles: readonly Candle[], swing: number) {
  const highs = swings(candles, swing, swing, 'high');
  const lows = swings(candles, swing, swing, 'low');
  const labels: Point[] = [];
  const breaks: (Segment & { up: boolean })[] = [];
  const breakLabels: Point[] = [];
  const legs: Segment[] = [];
  let lastHigh: { bar: number; price: number; broken: boolean } | null = null;
  let lastLow: { bar: number; price: number; broken: boolean } | null = null;
  let trend = 0;
  let point: { bar: number; price: number; side: number } | null = null;
  const turn = (bar: number, price: number, side: number) => {
    if (point !== null && point.side === side) {
      if (side * (price - point.price) > 0) {
        point = { bar, price, side };
        const last = legs.at(-1);
        if (last !== undefined) legs[legs.length - 1] = { ...last, x2: bar, y2: price };
      }
      return;
    }
    if (point !== null) legs.push({ x1: point.bar, y1: point.price, x2: bar, y2: price });
    point = { bar, price, side };
  };
  candles.forEach((bar, i) => {
    const high = highs.find((s) => s.known === i);
    if (high !== undefined) {
      if (lastHigh !== null) {
        labels.push({
          x: high.bar,
          y: high.price,
          text: high.price > lastHigh.price ? 'HH' : 'LH',
        });
      }
      lastHigh = { bar: high.bar, price: high.price, broken: false };
      turn(high.bar, high.price, 1);
    }
    const low = lows.find((s) => s.known === i);
    if (low !== undefined) {
      if (lastLow !== null) {
        labels.push({ x: low.bar, y: low.price, text: low.price > lastLow.price ? 'HL' : 'LL' });
      }
      lastLow = { bar: low.bar, price: low.price, broken: false };
      turn(low.bar, low.price, -1);
    }
    if (lastHigh !== null && !lastHigh.broken && bar.close > lastHigh.price) {
      lastHigh.broken = true;
      breaks.push({ x1: lastHigh.bar, y1: lastHigh.price, x2: i, y2: lastHigh.price, up: true });
      breakLabels.push({
        x: Math.round((lastHigh.bar + i) / 2),
        y: lastHigh.price,
        text: trend < 0 ? 'CHoCH' : 'BOS',
      });
      trend = 1;
    }
    if (lastLow !== null && !lastLow.broken && bar.close < lastLow.price) {
      lastLow.broken = true;
      breaks.push({ x1: lastLow.bar, y1: lastLow.price, x2: i, y2: lastLow.price, up: false });
      breakLabels.push({
        x: Math.round((lastLow.bar + i) / 2),
        y: lastLow.price,
        text: trend > 0 ? 'CHoCH' : 'BOS',
      });
      trend = -1;
    }
  });
  let live: Segment | null = null;
  const last = candles.length - 1;
  const from = point as { bar: number; price: number; side: number } | null;
  if (from !== null && last > from.bar) {
    let extremeBar = last;
    for (let k = last - 1; k > from.bar; k -= 1) {
      const c = candles[k];
      const best = candles[extremeBar];
      if (c === undefined || best === undefined) continue;
      if (from.side > 0 ? c.low < best.low : c.high > best.high) extremeBar = k;
    }
    const end = candles[extremeBar];
    if (end !== undefined) {
      live = {
        x1: from.bar,
        y1: from.price,
        x2: extremeBar,
        y2: from.side > 0 ? end.low : end.high,
      };
    }
  }
  return { labels, breaks, breakLabels, legs, live };
}

function rgb(color: number | null): number {
  return (color ?? 0) >>> 8;
}

function expectSegments(actual: readonly Segment[], expected: readonly Segment[], what: string) {
  expect(
    actual.map((s) => [s.x1, s.x2]),
    what,
  ).toEqual(expected.map((s) => [s.x1, s.x2]));
  actual.forEach((s, i) => {
    expectNear(s.y1, expected[i]?.y1 ?? null, `${what} ${i} y1`);
    expectNear(s.y2, expected[i]?.y2 ?? null, `${what} ${i} y2`);
  });
}

function segmentOf(line: DecodedOutputSnapshot['lines'][number]): Segment {
  return {
    x1: line.x1 ?? Number.NaN,
    y1: line.y1 ?? Number.NaN,
    x2: line.x2 ?? Number.NaN,
    y2: line.y2 ?? Number.NaN,
  };
}

async function check(candles: readonly Candle[], swing = 5, showZigZag = false) {
  const output = await outputOf(SOURCE, candles, { swing, showZigZag });
  const ref = reference(candles, swing);
  const swingLabels = output.labels.filter((label) => label.size === 'small');
  expect(swingLabels.map((l) => [l.x, l.text])).toEqual(ref.labels.map((l) => [l.x, l.text]));
  for (const label of swingLabels) {
    expect(rgb(label.textColor)).toBe(['HH', 'HL'].includes(label.text) ? UP : DOWN);
  }
  const breakLabels = output.labels.filter((label) => label.size === 'tiny');
  expect(breakLabels.map((l) => [l.x, l.text])).toEqual(ref.breakLabels.map((l) => [l.x, l.text]));
  const breakLines = output.lines.filter((line) => rgb(line.color) !== ZIGZAG);
  expectSegments(breakLines.map(segmentOf), ref.breaks, 'breaks');
  expect(breakLines.map((l) => rgb(l.color))).toEqual(ref.breaks.map((b) => (b.up ? UP : DOWN)));
  const legs = output.lines.filter((line) => rgb(line.color) === ZIGZAG && line.style === 'solid');
  const live = output.lines.filter((line) => rgb(line.color) === ZIGZAG && line.style === 'dashed');
  if (showZigZag) {
    expectSegments(legs.map(segmentOf), ref.legs, 'legs');
    expectSegments(live.map(segmentOf), ref.live === null ? [] : [ref.live], 'live leg');
  } else {
    expect(legs.length + live.length).toBe(0);
  }
  return ref;
}

const SERIES = syntheticBars(800, { spacingMs: 3_600_000 });

describe('market structure', () => {
  it('swings labelled, and breaks of both kinds on both sides', async () => {
    const ref = await check(SERIES);
    for (const text of ['HH', 'LH', 'HL', 'LL']) {
      expect(
        ref.labels.some((l) => l.text === text),
        text,
      ).toBe(true);
    }
    expect(ref.breakLabels.some((l) => l.text === 'BOS')).toBe(true);
    expect(ref.breakLabels.some((l) => l.text === 'CHoCH')).toBe(true);
  });

  it('an equal high is not a higher high', async () => {
    const peaks = [1, 2, 3, 9, 3, 2, 1, 2, 3, 9, 3, 2, 1];
    const candles = peaks.map((h, i) => candleAt(i, 3_600_000, h, h, h - 0.5, h, 1));
    const output = await outputOf(SOURCE, candles, { swing: 2 });
    expect(output.labels.filter((l) => l.size === 'small').map((l) => [l.x, l.text])).toEqual([
      [9, 'LH'],
    ]);
  });

  it('the zig zag joins the swings, and its last leg is dashed to the furthest price since', async () => {
    const ref = await check(SERIES, 5, true);
    expect(ref.legs.length).toBeGreaterThan(10);
    // The legs alternate: each ends where the next starts.
    ref.legs.slice(1).forEach((leg, i) => {
      expect(leg.x1).toBe(ref.legs[i]?.x2);
    });
  });

  it('other swing sizes, and the swings and breaks switched off', async () => {
    await check(SERIES, 2, true);
    await check(SERIES, 12);
    const quiet = await outputOf(SOURCE, SERIES, { showSwings: false, showBreaks: false });
    expect(quiet.labels).toEqual([]);
    expect(quiet.lines).toEqual([]);
  });

  it('every option runs on bars(300)', async () => {
    const candles = bars(300);
    await check(candles);
    await check(candles, 1, true);
    await check(candles, 20, true);
  });

  it('too few bars and flat prices draw nothing', async () => {
    const few = await outputOf(SOURCE, SERIES.slice(0, 9), { showZigZag: true });
    expect(few.labels).toEqual([]);
    expect(few.lines).toEqual([]);
    const flat = Array.from({ length: 60 }, (_, i) => candleAt(i, 3_600_000, 2, 2, 2, 2, 1));
    const output = await outputOf(SOURCE, flat, { showZigZag: true });
    expect(output.labels).toEqual([]);
    expect(output.lines).toEqual([]);
  });
});
