// Ported from DegenView src/model/forecast/measure.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import {
  MEASURE_KINDS,
  measureKindHasPrice,
  measureKindHasTime,
  measureKindOfTool,
  measureKindTool,
  percentChange,
  ticksBetween,
  volumeOver,
} from './index.ts';

/** Matches Rust `f64::MIN_POSITIVE` (smallest positive normal IEEE-754 double). */
const MIN_POSITIVE = 2 ** -1022;

function bar(volume: number): { readonly volume: number } {
  return { volume };
}

describe('drawing/geometry measure (DegenView model/forecast/measure.rs)', () => {
  it('every_kind_is_one_tool_and_says_what_it_measures', () => {
    for (const kind of MEASURE_KINDS) {
      expect(measureKindOfTool(measureKindTool(kind))).toBe(kind);
    }
    expect(measureKindHasPrice('price') && !measureKindHasTime('price')).toBe(true);
    expect(!measureKindHasPrice('date') && measureKindHasTime('date')).toBe(true);
    expect(measureKindHasPrice('date_and_price') && measureKindHasTime('date_and_price')).toBe(
      true,
    );
    expect(measureKindOfTool('trend_line')).toBeNull();
  });

  it('a_percentage_is_the_change_over_the_start', () => {
    expect(percentChange(100, 110)).toBe(10);
    expect(percentChange(100, 90)).toBe(-10);
    // The same move, measured the other way, is not the same percentage.
    const back = percentChange(110, 100);
    expect(back).not.toBeNull();
    if (back === null) return;
    expect(Math.abs(back - -100 / 11)).toBeLessThan(1e-12);
    // A fall to nothing is -100%, and a rise from a negative price keeps its direction.
    expect(percentChange(50, 0)).toBe(-100);
    expect(percentChange(-10, -5)).toBe(50);
  });

  it('a_percentage_of_nothing_is_nothing', () => {
    expect(percentChange(0, 5)).toBeNull();
    expect(percentChange(Number.NaN, 5)).toBeNull();
    expect(percentChange(5, Number.POSITIVE_INFINITY)).toBeNull();
    // Tiny starts do not overflow into infinity.
    expect(percentChange(MIN_POSITIVE, Number.MAX_VALUE)).toBeNull();
  });

  it('ticks_count_the_steps_between_two_prices', () => {
    expect(ticksBetween(100, 101.5, 0.25)).toBe(6);
    expect(ticksBetween(101.5, 100, 0.25)).toBe(-6);
    expect(ticksBetween(1, 2, 0)).toBeNull();
    expect(ticksBetween(1, 2, -0.5)).toBeNull();
    expect(ticksBetween(Number.NaN, 2, 1)).toBeNull();
  });

  it('volume_is_summed_over_the_bars_both_anchors_fall_on', () => {
    const bars = [bar(1), bar(2), bar(4), bar(8), bar(16)];
    // Bars 1 to 3.
    expect(volumeOver(bars, 1, 3)).toBe(14);
    // The other way round is the same bars.
    expect(volumeOver(bars, 3, 1)).toBe(14);
    // Between bars rounds to the nearest: 0.6 is bar 1 and 2.4 is bar 2.
    expect(volumeOver(bars, 0.6, 2.4)).toBe(6);
    // One bar is one bar.
    expect(volumeOver(bars, 2, 2)).toBe(4);
  });

  it('volume_beyond_the_data_is_the_data_there_is', () => {
    const bars = [bar(1), bar(2), bar(4)];
    // Anchors in the past and the future of the chart: all three bars.
    expect(volumeOver(bars, -50, 90)).toBe(7);
    // Wholly in the future: the last bar.
    expect(volumeOver(bars, 10, 12)).toBe(4);
  });

  it('a_market_with_no_volume_has_none_to_report', () => {
    const bars = [bar(0), bar(0), bar(0)];
    expect(volumeOver(bars, 0, 2)).toBeNull();
    expect(volumeOver([], 0, 2)).toBeNull();
    expect(volumeOver([bar(1)], Number.NaN, 2)).toBeNull();
    const broken = [bar(Number.NaN), bar(1)];
    expect(volumeOver(broken, 0, 1)).toBeNull();
  });
});
