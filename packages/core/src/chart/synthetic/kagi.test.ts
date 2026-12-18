// Ported from DegenView src/model/chart/synthetic/kagi.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { buildKagiBars } from './kagi.ts';
import { isSyntheticBarUp, type SyntheticBar } from './shared.ts';
import { closes } from './testing.ts';

function run(values: readonly number[], reversal: number): SyntheticBar[] {
  return buildKagiBars(closes(values), reversal, 'close', null);
}

function spans(bars: readonly SyntheticBar[]): [number, number][] {
  return bars.map((bar) => [bar.open, bar.close]);
}

describe('kagi', () => {
  it('the_first_segment_waits_for_a_reversal_amount_of_movement', () => {
    expect(run([10, 10.5, 9.8], 1)).toEqual([]);
    expect(spans(run([10, 10.5, 11], 1))).toEqual([[10, 11]]);
  });

  it('a_segment_grows_until_price_turns_back_a_full_reversal', () => {
    // Up to 14; 13.1 is only 0.9 back: still the same segment. 13.0 reverses.
    const bars = run([10, 12, 14, 13.1, 13], 1);
    expect(spans(bars)).toEqual([
      [10, 14],
      [14, 13],
    ]);
    expect(bars[0] && isSyntheticBarUp(bars[0])).toBe(true);
    expect(bars[1] && isSyntheticBarUp(bars[1])).toBe(false);
  });

  it('the_horizontal_step_is_the_previous_end', () => {
    const bars = run([10, 12, 11, 13], 1);
    expect(spans(bars)).toEqual([
      [10, 12],
      [12, 11],
      [11, 13],
    ]);
    expect(bars[1]?.open).toBe(bars[0]?.close);
    expect(bars[2]?.open).toBe(bars[1]?.close);
  });

  it('thickness_turns_on_breaking_the_previous_shoulder_and_off_below_the_waist', () => {
    const bars = run([10, 12, 10.5, 13, 9], 1);
    expect(spans(bars)).toEqual([
      [10, 12],
      [12, 10.5],
      [10.5, 13],
      [13, 9],
    ]);
    // The first fall (to 10.5) has no previous trough, so it stays thick; the next fall to 9
    // passes the 10.5 trough and goes thin at that level.
    const thick = bars.map((bar) => bar.shape.kind === 'kagi' && bar.shape.thick);
    expect(thick).toEqual([true, true, true, false]);
    expect(bars[3]?.shape).toEqual({ kind: 'kagi', thick: false, switchLevel: 10.5 });
  });

  it('a_thin_line_turns_thick_when_it_rises_past_the_previous_peak', () => {
    // Falls first (thin), bounces to 11 (peak), falls to 9.5, rallies to 12: past the 11 peak.
    const bars = run([10, 8, 11, 9.5, 12], 1);
    expect(spans(bars)).toEqual([
      [10, 8],
      [8, 11],
      [11, 9.5],
      [9.5, 12],
    ]);
    expect(bars[3]?.shape).toEqual({ kind: 'kagi', thick: true, switchLevel: 11 });
    expect(bars[0]?.shape).toEqual({ kind: 'kagi', thick: false, switchLevel: null });
  });

  it('only_the_last_segment_is_unconfirmed', () => {
    const bars = run([10, 12, 10, 12], 1);
    expect(bars).toHaveLength(3);
    expect(bars[0]?.confirmed).toBe(true);
    expect(bars[1]?.confirmed).toBe(true);
    expect(bars[2]?.confirmed).toBe(false);
  });

  it('a_prefix_of_the_candles_gives_a_prefix_of_the_confirmed_segments', () => {
    const values = [10, 12, 10, 12.5, 9, 13];
    const full = run(values, 1);
    const prefix = run(values.slice(0, 5), 1);
    const settled = prefix.length - 1;
    expect(full.slice(0, settled)).toEqual(prefix.slice(0, settled));
  });
});
