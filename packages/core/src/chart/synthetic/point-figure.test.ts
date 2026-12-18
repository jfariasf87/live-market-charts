// Ported from DegenView src/model/chart/synthetic/point_figure.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { buildPointFigureBars } from './point-figure.ts';
import { isSyntheticBarUp, type SyntheticBar } from './shared.ts';
import { candle, closes } from './testing.ts';

function run(values: readonly number[], size: number, reversal: number): SyntheticBar[] {
  return buildPointFigureBars(closes(values), size, reversal, 'close', null);
}

/** `(rising, bottom, top)` of each column. */
function columns(bars: readonly SyntheticBar[]): [boolean, number, number][] {
  return bars.map((bar) => [isSyntheticBarUp(bar), bar.low, bar.high]);
}

describe('point_figure', () => {
  it('a_rise_fills_boxes_from_the_first_box_up', () => {
    // Box 10 (10..11) up to box 13 (13..14): X column of four boxes, 10…14.
    const bars = run([10.2, 11.5, 13.9], 1, 3);
    expect(columns(bars)).toEqual([[true, 10, 14]]);
    expect(bars[0]?.shape).toEqual({ kind: 'column', rising: true, boxes: 4 });
  });

  it('a_pullback_short_of_the_reversal_changes_nothing', () => {
    // Column tops out in box 14; box 12 is two boxes back, under the three needed.
    const bars = run([10, 14.5, 12.5], 1, 3);
    expect(columns(bars)).toEqual([[true, 10, 15]]);
  });

  it('three_boxes_back_starts_an_o_column_one_box_in', () => {
    // Top box 14 (14..15). Box 11 is three back: O column from box 13 down to box 11.
    const bars = run([10, 14.5, 11.5], 1, 3);
    expect(columns(bars)).toEqual([
      [true, 10, 15],
      [false, 11, 14],
    ]);
    expect(bars[1]?.shape).toEqual({ kind: 'column', rising: false, boxes: 3 });
    expect([bars[1]?.open, bars[1]?.close]).toEqual([14, 11]);
  });

  it('a_rally_reverses_the_o_column_the_same_way', () => {
    const bars = run([10, 14.5, 11.5, 14.1], 1, 3);
    // O column low box 11; box 14 is three above: X column from box 12 up to box 14.
    expect(columns(bars)).toEqual([
      [true, 10, 15],
      [false, 11, 14],
      [true, 12, 15],
    ]);
  });

  it('the_box_size_and_exact_edges_use_the_grid', () => {
    // Size 5: 24.9 is box 4 (20..25); 25.0 is box 5 and enters a new box.
    expect(columns(run([22, 24.9], 5, 3))).toEqual([]);
    expect(columns(run([22, 25], 5, 3))).toEqual([[true, 20, 30]]);
    // A decimal edge that is a hair under in binary still lands in the upper box.
    expect(run([0.1, 0.1 + 0.2], 0.1, 3)).toHaveLength(1);
  });

  it('a_one_box_reversal_flips_on_any_new_box_against_the_column', () => {
    const bars = run([10, 13, 11.9], 1, 1);
    expect(columns(bars)).toEqual([
      [true, 10, 14],
      [false, 11, 13],
    ]);
  });

  it('only_the_last_column_is_unconfirmed', () => {
    const bars = run([10, 14.5, 11.5, 14.1], 1, 3);
    expect(bars.map((bar) => bar.confirmed)).toEqual([true, true, false]);
  });

  it('the_high_low_source_can_extend_and_reverse_inside_one_candle', () => {
    // A falling candle is read open, high, low, close: 12 → 15 → 10 → 11.
    const source = [candle(0, 12, 12, 12, 12), candle(1, 12, 15, 10, 11)];
    const bars = buildPointFigureBars(source, 1, 3, 'high_low', null);
    expect(columns(bars)).toEqual([
      [true, 12, 16],
      [false, 10, 15],
    ]);
  });

  it('a_prefix_of_the_candles_gives_a_prefix_of_the_columns', () => {
    const values = [10, 14.5, 11.5, 14.1, 9, 13];
    const full = run(values, 1, 3);
    const prefix = run(values.slice(0, 4), 1, 3);
    const settled = prefix.length - 1;
    expect(full.slice(0, settled)).toEqual(prefix.slice(0, settled));
  });
});
