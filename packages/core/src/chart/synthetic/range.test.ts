// Ported from DegenView src/model/chart/synthetic/range.rs (GPL-3.0-only).
import type { Candle } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { buildRangeBars } from './range.ts';
import { candle } from './testing.ts';

function run(source: readonly Candle[], range: number): [number, number, number, number][] {
  return buildRangeBars(source, range, null).map((bar) => [bar.open, bar.high, bar.low, bar.close]);
}

describe('range', () => {
  it('a_rising_candle_that_covers_two_ranges_makes_two_gapless_bars', () => {
    // Read as 10 → 10 (low) → 15 (high) → 14.
    const source = [candle(0, 10, 15, 10, 14)];
    const bars = run(source, 2);
    expect(bars[0]).toEqual([10, 12, 10, 12]);
    expect(bars[1]).toEqual([12, 14, 12, 14]);
    // 14 → 15 is one more unit: the live bar.
    expect(bars).toHaveLength(3);
    expect([bars[2]?.[0], bars[2]?.[1], bars[2]?.[2]]).toEqual([14, 15, 14]);
  });

  it('a_falling_break_closes_at_the_low_of_the_range', () => {
    // Read as 20 → 24 (high) → 18 (low) → 19.
    const source = [candle(0, 20, 24, 18, 19)];
    const bars = run(source, 5);
    // High 24 reached first; falling to 18 spans 6 ≥ 5: closes at 24 - 5 = 19 (down bar).
    expect(bars[0]).toEqual([20, 24, 19, 19]);
  });

  it('a_reversal_needs_a_full_range_from_the_last_close', () => {
    const partial = [candle(0, 10, 12, 10, 12), candle(1, 12, 12, 10.5, 10.5)];
    const bars1 = run(partial, 2);
    // Bar 1 up 10→12. Next bar opens at 12; falling to 10.5 is only 1.5: live bar, no flip.
    expect(bars1[0]).toEqual([10, 12, 10, 12]);
    expect(bars1).toHaveLength(2);
    expect([bars1[1]?.[0], bars1[1]?.[1], bars1[1]?.[2]]).toEqual([12, 12, 10.5]);

    const full = [candle(0, 10, 12, 10, 12), candle(1, 12, 12, 10, 10)];
    const bars2 = run(full, 2);
    expect(bars2[1]).toEqual([12, 12, 10, 10]);
  });

  it('a_quiet_candle_makes_no_completed_bar', () => {
    const source = [candle(0, 10, 10.5, 9.8, 10.2), candle(1, 10.2, 10.6, 10, 10.3)];
    const bars = buildRangeBars(source, 5, null);
    expect(bars).toHaveLength(1);
    expect(bars[0]?.confirmed, 'the bar short of the range is live').toBe(false);
    expect((bars[0]?.high ?? 0) - (bars[0]?.low ?? 0)).toBeLessThan(5);
  });

  it('every_completed_bar_spans_exactly_the_range', () => {
    const source: Candle[] = Array.from({ length: 40 }, (_, index) => {
      const base = 100 + Math.sin(index * 0.7) * 9;
      return candle(index, base, base + 3, base - 2.5, base + 1);
    });
    const bars = buildRangeBars(source, 2.5, null);
    expect(bars.length).toBeGreaterThan(4);
    for (const bar of bars.slice(0, -1)) {
      expect(Math.abs(bar.high - bar.low - 2.5)).toBeLessThan(1e-9);
    }
    for (let i = 0; i < bars.length - 2; i += 1) {
      const first = bars[i];
      const second = bars[i + 1];
      expect(Math.abs((second?.open ?? 0) - (first?.close ?? 0))).toBeLessThan(1e-9);
    }
  });

  it('bars_made_on_the_forming_candle_are_unconfirmed', () => {
    const source = [candle(0, 10, 12, 10, 12), candle(1, 12, 16, 12, 16)];
    const bars = buildRangeBars(source, 2, 1);
    expect(bars[0]?.confirmed, 'completed on candle 0, which had closed').toBe(true);
    expect(bars.slice(1).every((bar) => !bar.confirmed)).toBe(true);
    expect(bars.length).toBeGreaterThanOrEqual(3);
  });

  it('a_prefix_of_the_candles_gives_a_prefix_of_the_completed_bars', () => {
    const source: Candle[] = Array.from({ length: 30 }, (_, index) => {
      const base = 50 + Math.cos(index * 0.5) * 6;
      return candle(index, base, base + 2, base - 2, base - 0.5);
    });
    const full = buildRangeBars(source, 1.5, null);
    const prefix = buildRangeBars(source.slice(0, 20), 1.5, null);
    const settled = prefix.length - 1;
    expect(full.slice(0, settled)).toEqual(prefix.slice(0, settled));
  });
});
