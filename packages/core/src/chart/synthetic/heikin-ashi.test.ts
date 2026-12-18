// Ported from DegenView src/model/chart/synthetic/heikin_ashi.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { buildHeikinAshiBars } from './heikin-ashi.ts';
import { candle, closes } from './testing.ts';

describe('heikin_ashi', () => {
  it('follows_the_recursive_definition', () => {
    const source = [candle(0, 10, 14, 8, 12), candle(1, 12, 18, 11, 16), candle(2, 16, 17, 9, 10)];
    const bars = buildHeikinAshiBars(source, null);
    // Bar 0: close (10+14+8+12)/4 = 11, open (10+12)/2 = 11.
    expect([bars[0]?.open, bars[0]?.close]).toEqual([11, 11]);
    expect([bars[0]?.high, bars[0]?.low]).toEqual([14, 8]);
    // Bar 1: close (12+18+11+16)/4 = 14.25, open (11+11)/2 = 11.
    expect([bars[1]?.open, bars[1]?.close]).toEqual([11, 14.25]);
    expect([bars[1]?.high, bars[1]?.low]).toEqual([18, 11]);
    // Bar 2: close (16+17+9+10)/4 = 13, open (11+14.25)/2 = 12.625.
    expect([bars[2]?.open, bars[2]?.close]).toEqual([12.625, 13]);
    expect([bars[2]?.high, bars[2]?.low]).toEqual([17, 9]);
  });

  it('extremes_stretch_to_the_body_when_the_candle_is_tight', () => {
    const source = [candle(0, 10, 10, 10, 10), candle(1, 20, 20, 20, 20)];
    const bars = buildHeikinAshiBars(source, null);
    // The second bar's open (10) is below the candle's low (20): the low drops to it.
    expect(bars[1]?.open).toBe(10);
    expect(bars[1]?.low).toBe(10);
    expect(bars[1]?.high).toBe(20);
  });

  it('one_bar_per_candle_and_the_forming_one_is_unconfirmed', () => {
    const source = closes([1, 2, 3]);
    const bars = buildHeikinAshiBars(source, 2);
    expect(bars).toHaveLength(3);
    expect(bars[0]?.confirmed).toBe(true);
    expect(bars[1]?.confirmed).toBe(true);
    expect(bars[2]?.confirmed).toBe(false);
    expect(bars[1]?.firstSource).toBe(1);
    expect(bars[1]?.openTime).toBe(source[1]?.openTime);
  });

  it('a_prefix_of_the_candles_gives_a_prefix_of_the_bars', () => {
    const source = [candle(0, 10, 14, 8, 12), candle(1, 12, 18, 11, 16), candle(2, 16, 17, 9, 10)];
    const full = buildHeikinAshiBars(source, null);
    const prefix = buildHeikinAshiBars(source.slice(0, 2), null);
    expect(full.slice(0, 2)).toEqual(prefix);
  });
});
