// The two order-flow estimates (Big Trades, Liquidity Heatmap), run through the PineTS adapter:
// each marks what its description promises on candles built to show it.
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import { toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { findBundled } from './index.ts';
import { candleAt, foldBars, runScript } from './test/run.ts';

describe('order flow estimates', () => {
  it('big_trades_marks_the_intrabars_that_trade_the_most_value', async () => {
    // A quiet market of one-minute candles near 100, with one buying spike (400 at bar 200,
    // intrabar 2), one selling spike (900 at bar 250, intrabar 4), and a minute just short of the
    // minimum (190 at bar 140).
    const minutes: Candle[] = [];
    for (let i = 0; i < 1500; i += 1) {
      let open = 100 + 0.1 * Math.sin(i / 9);
      let close = 100 + 0.1 * Math.sin((i + 1) / 9);
      let volume = 10 + (i % 7);
      if (i === 1002) [open, close, volume] = [100, 100.5, 400];
      if (i === 1254) [open, close, volume] = [100.4, 99.6, 900];
      if (i === 700) volume = 190;
      const high = Math.max(open, close) + 0.02;
      const low = Math.min(open, close) - 0.02;
      minutes.push(candleAt(i, 60_000, open, high, low, close, volume));
    }
    const chart = foldBars(minutes, 5);
    const engine = createPineTsEngine({
      security: {
        candles: async (request) => (request.timeframe === '1m' ? toBarBlock(minutes) : null),
      },
    });
    const indicator = findBundled('big-trades');
    if (indicator === undefined) throw new Error('big-trades is not bundled');
    const { output, error } = await runScript(engine, 'big-trades', chart, indicator.source, {
      fixedMinimum: { kind: 'float', value: 20_000 },
    });
    expect(error).toBeNull();

    const discs = output.labels.filter((label) => label.style === 'circle');
    // hlc3 of each spike: (100.52 + 99.98 + 100.5) / 3 and (100.42 + 99.58 + 99.6) / 3.
    expect(discs.map((disc) => [disc.x, disc.y, disc.color, disc.size])).toEqual([
      [200, 301 / 3, 0xa09b8759, { points: 20 }],
      [250, 299.6 / 3, 0x734e1e59, { points: 34 }],
    ]);
    // Both are at least twice the minimum, so both carry their value, past the disc's edge.
    const values = output.labels.filter((label) => label.style === 'label_left');
    expect(values.map((value) => [value.x, value.text, value.color, value.textColor])).toEqual([
      [200, '   $40.1K', null, 0xe3e3e5ff],
      [250, '     $89.9K', null, 0xe3e3e5ff],
    ]);
  }, 30_000);

  it('big_trades_leaves_bars_older_than_its_intrabars_without_discs', async () => {
    // The shorter candles reach back only to bar 100 of the chart (the server keeps 5,000 of them):
    // the bars before have no intrabar array at all, and the script runs past them (IN-1).
    const minutes: Candle[] = [];
    for (let i = 0; i < 1000; i += 1) {
      const volume = i === 900 ? 5000 : 10 + (i % 7);
      minutes.push(candleAt(i, 60_000, 100, 100.2, 99.8, i === 900 ? 100.1 : 100, volume));
    }
    const chart = foldBars(minutes, 5);
    const engine = createPineTsEngine({
      security: { candles: async () => toBarBlock(minutes.slice(500)) },
    });
    const indicator = findBundled('big-trades');
    if (indicator === undefined) throw new Error('big-trades is not bundled');
    const { output, error } = await runScript(engine, 'big-trades-late', chart, indicator.source, {
      fixedMinimum: { kind: 'float', value: 100_000 },
    });
    expect(error).toBeNull();
    const discs = output.labels.filter((label) => label.style === 'circle');
    expect(discs.map((disc) => disc.x)).toEqual([180]);
  }, 30_000);

  it('big_trades_adds_up_a_long_bars_intrabars_by_side', async () => {
    // Daily bars of six 4-hour intrabars each, quiet near 100 except on day 20: two large buying
    // intrabars (300 and 200), one small one (100, under the minimum) and a large selling one (250).
    const intrabars: Candle[] = [];
    for (let i = 0; i < 180; i += 1) {
      let [open, close, volume] = [100, 100, 10];
      if (i === 120) [open, close, volume] = [100, 101, 300];
      if (i === 121) [open, close, volume] = [101, 102, 200];
      if (i === 122) [open, close, volume] = [102, 102.5, 100];
      if (i === 123) [open, close, volume] = [102.5, 101.5, 250];
      const high = Math.max(open, close) + 0.02;
      const low = Math.min(open, close) - 0.02;
      intrabars.push(candleAt(i, 14_400_000, open, high, low, close, volume));
    }
    const engine = createPineTsEngine({
      security: {
        candles: async (request) => (request.timeframe === '4h' ? toBarBlock(intrabars) : null),
      },
    });
    const indicator = findBundled('big-trades');
    if (indicator === undefined) throw new Error('big-trades is not bundled');
    const { output, error } = await runScript(
      engine,
      'daily',
      foldBars(intrabars, 6),
      indicator.source,
      {
        fixedMinimum: { kind: 'float', value: 15_000 },
      },
    );
    expect(error).toBeNull();

    // One buying disc for 300 x 302/3 + 200 x 305/3 at their value-weighted price, one selling
    // disc for 250 x 305.5/3 at its own; the small buying intrabar is left out.
    const discs = output.labels.filter((label) => label.style === 'circle');
    expect(discs.map((disc) => [disc.x, disc.color, disc.size])).toEqual([
      [20, 0xa09b8759, { points: 29 }],
      [20, 0x734e1e59, { points: 18 }],
    ]);
    expect(discs[0]?.y).toBeCloseTo(
      (30_200 * (302 / 3) + (20_333 + 1 / 3) * (305 / 3)) / (50_533 + 1 / 3),
      9,
    );
    expect(discs[1]?.y).toBeCloseTo(305.5 / 3, 9);
    // Only the buying total reaches twice the minimum.
    const values = output.labels.filter((label) => label.style === 'label_left');
    expect(values.map((value) => [value.x, value.text])).toEqual([[20, '    $50.5K']]);
  }, 30_000);

  it('big_trades_keeps_a_daily_chart_readable_on_its_automatic_minimum', async () => {
    // 300 days of 4-hour intrabars whose volume wanders, with busier stretches, as markets do.
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const intrabars: Candle[] = [];
    let price = 100;
    for (let i = 0; i < 1800; i += 1) {
      const busy = Math.floor(i / 60) % 5 === 0 ? 4 : 1;
      const open = price;
      price = Math.max(10, price + (random() - 0.5) * 2 * busy);
      const volume = 100 * busy * (0.5 + random() * random() * 6);
      intrabars.push(
        candleAt(
          i,
          14_400_000,
          open,
          Math.max(open, price) + 0.1,
          Math.min(open, price) - 0.1,
          price,
          volume,
        ),
      );
    }
    const engine = createPineTsEngine({
      security: {
        candles: async (request) => (request.timeframe === '4h' ? toBarBlock(intrabars) : null),
      },
    });
    const indicator = findBundled('big-trades');
    if (indicator === undefined) throw new Error('big-trades is not bundled');
    const { output, error } = await runScript(
      engine,
      'daily-auto',
      foldBars(intrabars, 6),
      indicator.source,
    );
    expect(error).toBeNull();

    // At most one buying and one selling disc on a day, and about 5 days in 100 with any.
    const discs = output.labels.filter((label) => label.style === 'circle');
    const perBar = new Map<number, number>();
    for (const disc of discs) perBar.set(disc.x ?? -1, (perBar.get(disc.x ?? -1) ?? 0) + 1);
    expect(Math.max(...perBar.values())).toBeLessThanOrEqual(2);
    expect(perBar.size).toBeGreaterThanOrEqual(5);
    expect(perBar.size).toBeLessThanOrEqual(30);
  }, 30_000);

  it('liquidity_heatmap_holds_a_wall_beyond_a_swing_until_price_trades_through_it', async () => {
    // Price climbs from 100 to a swing high of 110.5 at bar 100, ranges between 107.5 and 108.5,
    // trades up through 110 to 112 from bar 250, then leaps to 125 at bar 320, out of reach of
    // every row before.
    const chart: Candle[] = [];
    for (let i = 0; i < 360; i += 1) {
      let mid: number;
      if (i < 100) mid = 100 + i * 0.1;
      else if (i === 100) mid = 110.2;
      else if (i < 250) mid = 108 + 0.4 * Math.sin(i / 3);
      else if (i < 256) mid = 110.5;
      else if (i < 320) mid = 112;
      else mid = 125;
      const breaking = i >= 250 && i < 256;
      const high = i === 100 ? 110.5 : breaking ? 112 : mid + 0.1;
      const low = breaking ? 109.5 : mid - 0.1;
      chart.push(candleAt(i, 300_000, mid, high, low, mid, 1000));
    }
    const engine = createPineTsEngine();
    const indicator = findBundled('liquidity-heatmap');
    if (indicator === undefined) throw new Error('liquidity-heatmap is not bundled');
    const { output, error } = await runScript(engine, 'heatmap', chart, indicator.source);
    expect(error).toBeNull();
    expect(output.behindChart).toBe(true);
    expect(output.plots).toHaveLength(48);

    // The rows drawn on a bar between two prices, and whether any of them is white (blue 0xf0 and
    // up: only the ramp's top is).
    const rowsAt = (bar: number, low: number, high: number) =>
      output.plots.flatMap((plot) => {
        const value = plot.values[bar] ?? Number.NaN;
        return value > low && value < high ? [(plot.colors[bar] ?? plot.color) >>> 0] : [];
      });
    const white = (colors: readonly number[]) =>
      colors.some((color) => ((color >>> 8) & 255) >= 0xf0);

    // Rows are 0.05 apart (0.04 % of 100, rounded); the swing leaves its wall two rows above its
    // high, over 110.575, 110.625 and 110.675. It is confirmed 8 bars after the swing and stands
    // while price ranges below it.
    for (let bar = 110; bar < 250; bar += 1) {
      expect(rowsAt(bar, 110.55, 110.7).length, `bar ${bar}`).toBeGreaterThan(0);
    }
    // Trading through it takes it.
    for (let bar = 260; bar < 320; bar += 1) {
      expect(rowsAt(bar, 110.55, 110.7), `bar ${bar}`).toEqual([]);
    }
    // White is for the largest walls: the range's edges, tested again and again, are white, and
    // the swing's single wall is not.
    expect(white(rowsAt(240, 0, 200))).toBe(true);
    expect(white(rowsAt(240, 110.55, 110.7))).toBe(false);
    // Out of reach of every old wall, the new rows are judged against the largest seen lately,
    // so none turns white within the first bars.
    for (let bar = 322; bar < 340; bar += 1) {
      expect(white(rowsAt(bar, 0, 200)), `bar ${bar}`).toBe(false);
    }
    // Every dot is a colour of the ramp, from dark red to white: red at least green, green at
    // least blue.
    for (const plot of output.plots) {
      plot.values.forEach((value, bar) => {
        if (!Number.isFinite(value)) return;
        const color = plot.colors[bar] ?? plot.color;
        const [r, g, b] = [(color >>> 24) & 255, (color >>> 16) & 255, (color >>> 8) & 255];
        expect(r >= g && g >= b, `${String(plot.title)} at ${bar}`).toBe(true);
      });
    }
  }, 30_000);
});
