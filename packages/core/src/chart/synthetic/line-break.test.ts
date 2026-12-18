// Ported from DegenView src/model/chart/synthetic/line_break.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { buildLineBreakBars } from './line-break.ts';
import { candle, closes } from './testing.ts';

function run(values: readonly number[], lines: number): [number, number][] {
  return buildLineBreakBars(closes(values), lines, null).map((bar) => [bar.open, bar.close]);
}

describe('line_break', () => {
  it('closes_that_do_not_break_the_last_line_draw_nothing', () => {
    expect(run([10, 12, 11.5, 12, 11.9], 3)).toEqual([[10, 12]]);
  });

  it('a_higher_close_continues_from_the_last_close', () => {
    expect(run([10, 12, 13, 15], 3)).toEqual([
      [10, 12],
      [12, 13],
      [13, 15],
    ]);
  });

  it('a_reversal_must_break_the_whole_window', () => {
    // Rising lines 10→12, 12→13, 13→15. Three-line window low is 10: 11 does not reverse.
    expect(run([10, 12, 13, 15, 11], 3)).toHaveLength(3);
    // 9.9 does, opening at the last line's open (13).
    const lines = run([10, 12, 13, 15, 9.9], 3);
    expect(lines[lines.length - 1]).toEqual([13, 9.9]);
  });

  it('a_shorter_window_reverses_sooner', () => {
    // With one line, any close below the last line's bottom reverses it.
    const lines = run([10, 12, 13, 15, 12.5], 1);
    expect(lines[lines.length - 1]).toEqual([13, 12.5]);
  });

  it('falling_trend_mirrors_the_rising_one', () => {
    expect(
      run([10, 8, 7, 12], 3),
      "a close above the three-line high (10) reverses, opening at the last line's open",
    ).toEqual([
      [10, 8],
      [8, 7],
      [8, 12],
    ]);
  });

  it('a_candle_makes_at_most_one_line_and_flat_start_waits', () => {
    expect(run([10, 10, 10], 3)).toEqual([]);
    const source = [candle(0, 10, 10, 10, 10), candle(1, 10, 99, 1, 11)];
    expect(buildLineBreakBars(source, 3, null)).toHaveLength(1);
  });

  it('the_forming_candles_line_is_unconfirmed_and_volume_accumulates', () => {
    const source = closes([10, 10, 12]);
    const bars = buildLineBreakBars(source, 3, 2);
    expect(bars).toHaveLength(1);
    expect(bars[0]?.confirmed).toBe(false);
    expect(bars[0]?.volume).toBe(30);
    expect([bars[0]?.firstSource, bars[0]?.lastSource]).toEqual([0, 2]);
  });

  it('a_prefix_of_the_candles_gives_a_prefix_of_the_lines', () => {
    const values = [10, 12, 13, 15, 9, 8, 16];
    const full = run(values, 3);
    const prefix = run(values.slice(0, 5), 3);
    expect(full.slice(0, prefix.length)).toEqual(prefix);
  });
});
