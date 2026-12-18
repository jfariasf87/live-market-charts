// Ported from DegenView src/model/chart/look.rs (GPL-3.0-only).
// Non-v1 tests skipped: `volume_widths_scale_against_the_window_and_never_vanish` (Volume Candles)
// and `a_step_holds_the_value_until_the_next_bar` (Step Line).
import { resolveChartStyle } from '@md/core/chart/kind';
import { describe, expect, it } from 'vitest';
import { drawnExtremes } from '../scale/index.ts';
import { barColor, candleLook, hollowLook, type SeriesPalette, splitAtLevel } from './look.ts';

const PALETTE: SeriesPalette = {
  up: '#00ff00',
  down: '#ff0000',
};
const GREEN = '#00ff00';
const RED = '#ff0000';

const defaultCandle = resolveChartStyle(undefined).candles;
const defaultBar = resolveChartStyle(undefined).bars;

describe('series look (DegenView look.rs)', () => {
  it('a_candle_is_coloured_by_its_open_unless_the_previous_close_is_chosen', () => {
    const look = candleLook(defaultCandle, PALETTE, 12, 11, 10, null);
    expect(look.body).toEqual({ kind: 'solid', color: RED });

    const byPrevious = { ...defaultCandle, colorByPreviousClose: true };
    expect(candleLook(byPrevious, PALETTE, 12, 11, 10, null).body).toEqual({
      kind: 'solid',
      color: GREEN,
    });

    // The first bar has no previous close: it falls back to its own open.
    expect(candleLook(byPrevious, PALETTE, 12, 11, null, null).body).toEqual({
      kind: 'solid',
      color: RED,
    });
  });

  it('borders_and_wicks_follow_the_body_until_given_their_own_colour', () => {
    const settings = { ...defaultCandle, upBorder: 0x010203ff, wick: false };
    const rising = candleLook(settings, PALETTE, 10, 11, null, null);
    expect(rising.border).toBe('#010203');
    expect(rising.wick).toBeNull();

    const falling = candleLook(settings, PALETTE, 11, 10, null, null);
    expect(falling.border).toBe(RED);
  });

  it('switching_the_body_off_leaves_the_outline', () => {
    const settings = { ...defaultCandle, body: false };
    const look = candleLook(settings, PALETTE, 10, 11, null, null);
    expect(look.body).toEqual({ kind: 'none' });
    expect(look.border).toBe(GREEN);
  });

  it('a_script_recolour_wins_over_body_and_wick_but_not_the_border', () => {
    const settings = { ...defaultCandle, upBorder: 0x010203ff };
    const purple = '#800080c8';
    const rising = candleLook(settings, PALETTE, 10, 11, null, purple);
    expect(rising.body).toEqual({ kind: 'solid', color: purple });
    expect(rising.border).toBe('#010203');
    expect(rising.wick).toBe(purple);

    // With no border colour of its own the outline is the chart's colour for the bar.
    const falling = candleLook(settings, PALETTE, 11, 10, null, purple);
    expect(falling.border).toBe(RED);

    // A hollow candle's outline is its body, so it follows the script.
    const hollow = hollowLook(settings, PALETTE, 10, 11, 9, purple);
    expect(hollow.body).toEqual({ kind: 'hollow' });
    expect(hollow.border).toBe(purple);
  });

  it('hollow_candles_have_four_states', () => {
    // Close above open, above the previous close: green hollow.
    const a = hollowLook(defaultCandle, PALETTE, 10, 12, 9, null);
    expect([a.body, a.border]).toEqual([{ kind: 'hollow' }, GREEN]);
    // Close below open but above the previous close: green filled.
    const b = hollowLook(defaultCandle, PALETTE, 12, 11, 10, null);
    expect([b.body, b.border]).toEqual([{ kind: 'solid', color: GREEN }, GREEN]);
    // Close above open but below the previous close: red hollow.
    const c = hollowLook(defaultCandle, PALETTE, 9, 10, 11, null);
    expect([c.body, c.border]).toEqual([{ kind: 'hollow' }, RED]);
    // Close below open and below the previous close: red filled.
    const d = hollowLook(defaultCandle, PALETTE, 12, 10, 11, null);
    expect([d.body, d.border]).toEqual([{ kind: 'solid', color: RED }, RED]);
  });

  it('a_hollow_doji_is_hollow_and_a_hollow_body_keeps_its_outline', () => {
    const settings = { ...defaultCandle, border: false };
    const doji = hollowLook(settings, PALETTE, 10, 10, 10, null);
    expect(doji.body).toEqual({ kind: 'hollow' });
    expect(doji.border).toBe(GREEN);

    // Filled with borders off: no separate outline.
    const filled = hollowLook(settings, PALETTE, 12, 10, 11, null);
    expect(filled.border).toBeNull();
  });

  it('bars_take_up_down_colours_and_recolours', () => {
    const settings = { ...defaultBar, down: 0x090909ff };
    expect(barColor(settings, PALETTE, 10, 11, null, null)).toBe(GREEN);
    expect(barColor(settings, PALETTE, 11, 10, null, null)).toBe('#090909');
    expect(barColor(settings, PALETTE, 11, 10, null, RED)).toBe(RED);
  });

  it('contradictory_extremes_are_widened_to_the_body', () => {
    expect(drawnExtremes(10, 9, 11, 12)).toEqual({ low: 9, high: 12 });
    expect(drawnExtremes(10, 12, 8, 11)).toEqual({ low: 8, high: 12 });
  });

  it('a_line_is_cut_where_it_crosses_the_baseline', () => {
    const runs = splitAtLevel(
      [
        [0, 2],
        [10, 12],
        [20, 14],
        [30, 4],
      ],
      7,
    );
    expect(runs).toHaveLength(3);
    expect(runs[0]?.above).toBe(true);
    expect(runs[1]?.above).toBe(false);
    expect(runs[2]?.above).toBe(true);
    expect(runs[0]?.points).toEqual([
      [0, 2],
      [5, 7],
    ]);
    expect(runs[1]?.points[0]).toEqual([5, 7]);
    expect(runs[1]?.points.at(-1)).toEqual([27, 7]);
    expect(runs[2]?.points).toEqual([
      [27, 7],
      [30, 4],
    ]);

    // Entirely on one side: a single run, untouched.
    const single = splitAtLevel(
      [
        [0, 1],
        [1, 2],
      ],
      7,
    );
    expect(single).toHaveLength(1);
    expect(single[0]?.points).toHaveLength(2);
  });
});
