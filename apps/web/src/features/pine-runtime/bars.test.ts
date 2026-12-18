// Ported from DegenView src/host/pine/chart/tests.rs (`the_bars_are_copied_and_hashed_again_only
// _when_they_change`) (GPL-3.0-only); the rest is ours: how the chart's candles reach the feed.
import { BAR_STRIDE, type Candle } from '@md/protocol/base';
import { fromBarBlock, toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { type BarsChange, ChartBarsTap, constructedBars, feedOpBetween, PineBars } from './bars.ts';
import { HOUR, hourly, quietChart } from './testing.ts';

function heard(tap: ChartBarsTap): BarsChange[] {
  const changes: BarsChange[] = [];
  tap.listen((change) => changes.push(change));
  return changes;
}

function opBars(op: ReturnType<PineBars['update']>): Candle[] {
  return 'bars' in op ? fromBarBlock(op.bars) : [];
}

describe('the tap between the data feed and the chart', () => {
  it('hands every change to the chart and says from which bar the candles changed', () => {
    const drawn: string[] = [];
    const tap = new ChartBarsTap({
      ...quietChart(),
      setBars: () => drawn.push('setBars'),
      spliceBars: (from) => drawn.push(`spliceBars ${from}`),
      prependBars: () => drawn.push('prependBars'),
      setMarket: () => drawn.push('setMarket'),
    });
    const changes = heard(tap);
    tap.setMarket(null);
    tap.setBars(toBarBlock(hourly(5)));
    const tick = { ...(hourly(5)[4] as Candle), close: 200 };
    tap.spliceBars(4, toBarBlock([tick]));
    tap.spliceBars(5, toBarBlock(hourly(1, 5)));
    tap.prependBars(toBarBlock(hourly(2, -2)));
    expect(drawn).toEqual(['setMarket', 'setBars', 'spliceBars 4', 'spliceBars 5', 'prependBars']);
    expect(changes).toEqual([
      { kind: 'market' },
      { kind: 'bars', from: 0 },
      { kind: 'bars', from: 4 },
      { kind: 'bars', from: 5 },
      { kind: 'prepend', count: 2 },
    ]);
    const held = fromBarBlock(tap.candles);
    expect(held.map((bar) => bar.close)).toEqual([98, 99, 100, 101, 102, 103, 200, 105]);
  });

  it('says nothing when the same bars come again, and names the first that really changed', () => {
    const tap = new ChartBarsTap(quietChart());
    const changes = heard(tap);
    tap.setBars(toBarBlock(hourly(6)));
    tap.setBars(toBarBlock(hourly(6)));
    tap.spliceBars(5, toBarBlock(hourly(1, 5)));
    const refill = hourly(4, 2).map((bar, index) => (index === 2 ? { ...bar, close: 1 } : bar));
    tap.spliceBars(2, toBarBlock(refill));
    expect(changes).toEqual([
      { kind: 'bars', from: 0 },
      { kind: 'bars', from: 4 },
    ]);
  });

  it('a shorter answer says the bars after it are gone', () => {
    const tap = new ChartBarsTap(quietChart());
    const changes = heard(tap);
    tap.setBars(toBarBlock(hourly(6)));
    tap.spliceBars(3, toBarBlock(hourly(1, 3)));
    expect(changes.at(-1)).toEqual({ kind: 'bars', from: 4 });
    expect(tap.candles.length / BAR_STRIDE).toBe(4);
  });
});

describe('the feed of the scripts bars', () => {
  it('the_bars_are_copied_and_hashed_again_only_when_they_change', () => {
    // DegenView hashes the bars again when they change; here the feed's version moves instead
    // (the Astra review's tenth finding), and the same bars leave it where it was.
    const bars = new PineBars();
    const first = toBarBlock(hourly(20));
    bars.reshape({ constructed: null, cap: null }, first, 0);
    const version = bars.version;
    expect(bars.update({ kind: 'bars', from: 20 }, first, 0)).toEqual({ kind: 'none' });
    expect(bars.version).toBe(version);
    const inner = hourly(20).map((bar, index) =>
      index === 3 ? { ...bar, high: bar.high + 1 } : bar,
    );
    const changed = toBarBlock(inner);
    const op = bars.update({ kind: 'bars', from: 3 }, changed, 0);
    expect(op.kind).toBe('splice');
    expect(opBars(op)).toEqual(inner.slice(3));
    expect(bars.version).toBe(version + 1);
    // Bars gone from the end are a change too, though none after them changed.
    expect(
      bars.update({ kind: 'bars', from: 19 }, changed.subarray(0, 19 * BAR_STRIDE), 0),
    ).toEqual({ kind: 'splice', from: 19, bars: new Float64Array(0) });
    expect(bars.version).toBe(version + 2);
  });

  it('a tick splices the tail, older bars go in front, a change of the first bar is a new feed', () => {
    const bars = new PineBars();
    const candles = hourly(10);
    expect(bars.reshape({ constructed: null, cap: null }, toBarBlock(candles), 0).kind).toBe(
      'create',
    );
    const ticked = [...candles.slice(0, 9), { ...(candles[9] as Candle), close: 500 }];
    const tick = bars.update({ kind: 'bars', from: 9 }, toBarBlock(ticked), 0);
    expect(tick).toMatchObject({ kind: 'splice', from: 9 });
    expect(opBars(tick).map((bar) => bar.close)).toEqual([500]);
    const older = [...hourly(3, -3), ...ticked];
    const prepend = bars.update({ kind: 'prepend', count: 3 }, toBarBlock(older), 0);
    expect(prepend.kind).toBe('prepend');
    expect(opBars(prepend).map((bar) => bar.close)).toEqual([97, 98, 99]);
    expect(bars.update({ kind: 'bars', from: 0 }, toBarBlock(older), 0).kind).toBe('create');
    expect(bars.update({ kind: 'market' }, new Float64Array(0), 0)).toEqual({ kind: 'drop' });
    expect(bars.feed.length).toBe(0);
  });

  it('a phone keeps the newest bars and starts a new feed once they run far past the cap', () => {
    const bars = new PineBars();
    const cap = 4;
    const created = bars.reshape({ constructed: null, cap }, toBarBlock(hourly(10)), 0);
    expect(opBars(created).map((bar) => bar.close)).toEqual([106, 107, 108, 109]);
    // Two bars past the cap still splice: the feed may grow to half the cap over it.
    const eleven = toBarBlock(hourly(11));
    expect(bars.update({ kind: 'bars', from: 10 }, eleven, 0)).toMatchObject({
      kind: 'splice',
      from: 4,
    });
    const twelve = toBarBlock(hourly(12));
    expect(bars.update({ kind: 'bars', from: 11 }, twelve, 0)).toMatchObject({
      kind: 'splice',
      from: 5,
    });
    const thirteen = toBarBlock(hourly(13));
    const window = bars.update({ kind: 'bars', from: 12 }, thirteen, 0);
    expect(opBars(window).map((bar) => bar.close)).toEqual([109, 110, 111, 112]);
    // Older pages change nothing of a full window.
    expect(bars.update({ kind: 'prepend', count: 2 }, toBarBlock(hourly(15, -2)), 0)).toEqual({
      kind: 'none',
    });
    expect(fromBarBlock(bars.feed).map((bar) => bar.close)).toEqual([109, 110, 111, 112]);
  });

  it('a price-based chart runs its scripts over the bars it builds', () => {
    const bars = new PineBars();
    const candles = toBarBlock(hourly(12));
    const now = 12 * HOUR;
    const built = constructedBars(candles, 'heikin_ashi', now);
    expect(built).not.toBeNull();
    const op = bars.reshape({ constructed: 'heikin_ashi', cap: null }, candles, now);
    expect(op.kind).toBe('create');
    expect(fromBarBlock(bars.feed)).toEqual(fromBarBlock(built ?? new Float64Array(0)));
    // Heikin Ashi's first open is the candle's (open + close) / 2.
    expect(fromBarBlock(bars.feed)[0]?.open).toBe(99.5);
    const ticked = hourly(12).map((bar, index) => (index === 11 ? { ...bar, close: 140 } : bar));
    expect(bars.update({ kind: 'bars', from: 11 }, toBarBlock(ticked), now)).toMatchObject({
      kind: 'splice',
      from: 11,
    });
  });

  it('a Renko tick that forms no brick sends nothing, and one that does sends the new bricks', () => {
    const bars = new PineBars();
    const style = { renko: { size: { method: 'traditional', amount: 2 } } } as const;
    const shape = { constructed: 'renko', style, cap: null } as const;
    const now = 40 * HOUR;
    const candles = hourly(30);
    bars.reshape(shape, toBarBlock(candles), now);
    const held = bars.feed.length / BAR_STRIDE;
    const quiet = candles.map((bar, index) => (index === 29 ? { ...bar, close: 129.5 } : bar));
    expect(bars.update({ kind: 'bars', from: 29 }, toBarBlock(quiet), now)).toEqual({
      kind: 'none',
    });
    const run = candles.map((bar, index) =>
      index === 29 ? { ...bar, high: 140, close: 140 } : bar,
    );
    const op = bars.update({ kind: 'bars', from: 29 }, toBarBlock(run), now);
    const built = constructedBars(toBarBlock(run), 'renko', now, style) ?? new Float64Array(0);
    expect(op).toMatchObject({ kind: 'splice', from: held });
    expect(op.kind === 'splice' ? [...op.bars] : []).toEqual([...built.slice(held * BAR_STRIDE)]);
  });

  it('feedOpBetween finds a prepend, a splice, nothing, or a new feed', () => {
    const held = toBarBlock(hourly(5));
    expect(feedOpBetween(null, held).kind).toBe('create');
    expect(feedOpBetween(held, toBarBlock(hourly(5))).kind).toBe('none');
    expect(feedOpBetween(held, toBarBlock(hourly(7, -2))).kind).toBe('prepend');
    expect(feedOpBetween(held, toBarBlock(hourly(6)))).toMatchObject({ kind: 'splice', from: 5 });
    expect(feedOpBetween(held, toBarBlock(hourly(5, 1))).kind).toBe('create');
    expect(feedOpBetween(held, new Float64Array(0)).kind).toBe('drop');
  });
});
