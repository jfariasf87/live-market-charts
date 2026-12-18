// Ported from DegenView src/model/chart/synthetic/renko.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { buildRenkoBars } from './renko.ts';
import { candle, closes } from './testing.ts';

function run(values: readonly number[], size: number): [number, number][] {
  const source = closes(values);
  return buildRenkoBars(source, size, 'close', false, null).map((bar) => [bar.open, bar.close]);
}

describe('renko', () => {
  it('a_trend_continues_one_box_at_a_time', () => {
    expect(run([10, 10.9, 11, 12], 1)).toEqual([
      [10, 11],
      [11, 12],
    ]);
  });

  it('touching_the_threshold_forms_a_brick', () => {
    // 0.1 + 0.2 sits a hair under 0.3 in binary; the slack still counts it.
    expect(run([0.1, 0.1 + 0.2], 0.2)).toHaveLength(1);
  });

  it('a_reversal_needs_two_boxes_from_the_close', () => {
    // Up to 12 (bricks 10→11, 11→12). 11.0 is one box back: nothing. 10.0 is two: a down brick
    // opens at the last brick's open (11) and closes one box lower (10).
    expect(run([10, 12, 11], 1)).toEqual([
      [10, 11],
      [11, 12],
    ]);
    expect(run([10, 12, 11, 10], 1)).toEqual([
      [10, 11],
      [11, 12],
      [11, 10],
    ]);
  });

  it('one_candle_can_run_several_bricks_and_a_quiet_one_none', () => {
    const bricks = run([10, 10.2, 13.5, 13.6], 1);
    expect(bricks).toEqual([
      [10, 11],
      [11, 12],
      [12, 13],
    ]);
  });

  it('a_drop_builds_down_bricks_and_a_bounce_reverses_on_the_open', () => {
    const bricks = run([10, 8, 9, 10], 1);
    expect(bricks, "up brick opens at the last down brick's open (9) and closes at 10").toEqual([
      [10, 9],
      [9, 8],
      [9, 10],
    ]);
  });

  it('the_high_low_source_reads_the_candles_path', () => {
    // A rising candle is read open, low, high, close: 10 → 9.5 → 12 → 11.5. Up bricks to 12.
    const source = [candle(0, 10, 12, 9.5, 11.5)];
    const bars = buildRenkoBars(source, 1, 'high_low', false, null);
    expect(bars.map((bar) => [bar.open, bar.close])).toEqual([
      [10, 11],
      [11, 12],
    ]);
    // The close source sees only 11.5: zero bricks.
    const closesOnly = buildRenkoBars(source, 1, 'close', false, null);
    expect(closesOnly, '11.5 is under 10 + 1 from a first price of 11.5').toHaveLength(0);
  });

  it('wicks_reach_the_extremes_since_the_last_brick', () => {
    const source = [candle(0, 10, 10, 10, 10), candle(1, 10, 11.6, 9.4, 11.2)];
    const plain = buildRenkoBars(source, 1, 'close', false, null);
    const wicked = buildRenkoBars(source, 1, 'close', true, null);
    expect([plain[0]?.high, plain[0]?.low]).toEqual([11, 10]);
    expect([wicked[0]?.high, wicked[0]?.low]).toEqual([11.6, 9.4]);
  });

  it('volume_goes_to_the_brick_the_candles_made', () => {
    const source = closes([10, 10.5, 12.5]);
    const bars = buildRenkoBars(source, 1, 'close', false, null);
    expect(bars).toHaveLength(2);
    expect(bars[0]?.volume).toBe(30);
    expect(bars[1]?.volume).toBe(0);
    expect([bars[0]?.firstSource, bars[0]?.lastSource]).toEqual([0, 2]);
    expect([bars[1]?.firstSource, bars[1]?.lastSource]).toEqual([2, 2]);
  });

  it('bricks_of_the_forming_candle_are_unconfirmed', () => {
    const source = closes([10, 11, 12]);
    const bars = buildRenkoBars(source, 1, 'close', false, 2);
    expect(bars).toHaveLength(2);
    expect(bars[0]?.confirmed).toBe(true);
    expect(bars[1]?.confirmed).toBe(false);
  });

  it('a_prefix_of_the_candles_gives_a_prefix_of_the_bricks', () => {
    const values = [10, 12.5, 11, 9, 9.4, 12];
    const full = run(values, 1);
    const prefix = run(values.slice(0, 4), 1);
    expect(full.slice(0, prefix.length)).toEqual(prefix);
  });
});
