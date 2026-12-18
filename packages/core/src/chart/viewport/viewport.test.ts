// Ported from DegenView src/model/chart/viewport/tests.rs (GPL-3.0-only).
import {
  AUTOSCALE_ZOOM_LIMITS,
  DEFAULT_VISIBLE_BARS,
  MIN_VISIBLE_BARS,
  type PriceRange,
  SavedViewport,
} from '@md/protocol/layout';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { visibleWindow, windowCount } from '../canvas/index.ts';
import {
  type ChartViewport,
  clampHorizontal,
  DEFAULT_HORIZONTAL,
  DEFAULT_VERTICAL,
  DEFAULT_VIEWPORT,
  followsLatest,
  type HorizontalViewport,
  isAutoscale,
  isDefaultVertical,
  isValidRange,
  maxVisible,
  offsetLimits,
  PanGesture,
  panHorizontal,
  panVertical,
  resolveVertical,
  restoreViewport,
  savedViewport,
  scaledRange,
  scrollBy,
  setVisible,
  showsNewest,
  stretchHorizontal,
  stretchVertical,
  type VerticalViewport,
  zoom,
  zoomAt,
} from './index.ts';

function close(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1);
}

/** A field the test expects to be set, as Rust's `expect`/`unwrap`. */
function some<T>(value: T | null | undefined, message = 'a value'): T {
  if (value === null || value === undefined) {
    throw new Error(`expected ${message}`);
  }
  return value;
}

/** A JSON round trip through the layout document, as `serde_json` does in DegenView. */
function throughJson(saved: SavedViewport): SavedViewport {
  return SavedViewport.parse(JSON.parse(JSON.stringify(saved)));
}

describe('viewport', () => {
  // MARK: Horizontal

  it('dragging_right_reveals_older_bars_and_left_newer_ones', () => {
    let view = DEFAULT_HORIZONTAL;
    view = panHorizontal(view, 0, 50, 5, 1000);
    expect(close(view.rightOffset, 10), 'ten bars back in time').toBe(true);
    view = panHorizontal(view, 10, -30, 5, 1000);
    expect(close(view.rightOffset, 4), 'six bars toward the newest').toBe(true);
  });

  it('a_short_series_zooms_from_the_default_width_without_jumping', () => {
    // A young pool holding 60 bars: the first zoom step must not snap to 60 bars.
    let view = DEFAULT_HORIZONTAL;
    view = setVisible(view, 110, 60);
    expect(view.visible).toBe(110);
    view = setVisible(view, 400, 60);
    expect(view.visible, "never wider than a deep chart's default").toBe(DEFAULT_VISIBLE_BARS);
    view = setVisible(view, 1, 60);
    expect(view.visible).toBe(MIN_VISIBLE_BARS);
    // A deep series still zooms out to everything it holds.
    view = setVisible(view, 5_000, 800);
    expect(view.visible).toBe(800);
  });

  it('a_drag_keeps_the_fraction_of_a_bar', () => {
    const view = panHorizontal(DEFAULT_HORIZONTAL, 0, 7, 20, 1000);
    expect(close(view.rightOffset, 0.35)).toBe(true);
  });

  it('the_same_drag_moves_further_when_bars_are_narrower', () => {
    const wide = panHorizontal(DEFAULT_HORIZONTAL, 0, 100, 20, 1000);
    const narrow = panHorizontal(DEFAULT_HORIZONTAL, 0, 100, 4, 1000);
    expect(close(wide.rightOffset, 5) && close(narrow.rightOffset, 25)).toBe(true);
  });

  it('a_drag_is_measured_from_where_it_began_not_accumulated', () => {
    let view = DEFAULT_HORIZONTAL;
    for (const dx of [3, 9, 14, 20]) {
      view = panHorizontal(view, 2, dx, 10, 1000);
    }
    expect(close(view.rightOffset, 4)).toBe(true);
  });

  /** The slot coordinate under `anchor` (a fraction of the plot's width), counted from the first bar. */
  function slotUnder(
    view: HorizontalViewport,
    anchor: number,
    reserved: number,
    total: number,
  ): number {
    const slots = view.visible + reserved;
    const rightEdge = total + reserved - view.rightOffset;
    return rightEdge - slots * (1 - anchor);
  }

  it('zooming_keeps_the_slot_under_the_pointer_in_place', () => {
    const [total, reserved] = [1000, 5];
    for (const anchor of [0, 0.25, 0.5, 0.9, 1]) {
      for (const [offset, count] of [
        [100, 60],
        [100, 240],
        [-10, 60],
        [0, 30],
      ] as const) {
        const view = { ...DEFAULT_HORIZONTAL, rightOffset: offset };
        const before = slotUnder(view, anchor, reserved, total);
        const zoomed = zoomAt(view, count, anchor, reserved, total);
        expect(zoomed.visible).toBe(count);
        expect(
          close(slotUnder(zoomed, anchor, reserved, total), before),
          `anchor ${anchor}, ${count} bars from offset ${offset}`,
        ).toBe(true);
      }
    }
  });

  it('zooming_at_the_right_edge_is_the_zoom_that_keeps_the_newest_bar_put', () => {
    const start = { ...DEFAULT_HORIZONTAL, rightOffset: 37 };
    const anchored = zoomAt(start, 50, 1, 5, 1000);
    const plain = setVisible(start, 50, 1000);
    expect(anchored).toEqual(plain);
  });

  it('zooming_in_at_the_left_edge_shifts_the_view_toward_older_bars', () => {
    const view = zoomAt(DEFAULT_HORIZONTAL, 60, 0, 0, 1000);
    expect(close(view.rightOffset, 60), 'the 60 bars cut came off the right').toBe(true);
  });

  it('an_anchor_outside_the_plot_acts_as_the_right_edge', () => {
    for (const anchor of [Number.NaN, Number.POSITIVE_INFINITY, 4]) {
      const view = zoomAt(DEFAULT_HORIZONTAL, 60, anchor, 0, 1000);
      expect(close(view.rightOffset, 0), String(anchor)).toBe(true);
    }
  });

  it('an_anchored_zoom_stays_inside_the_limits', () => {
    let view = zoomAt(DEFAULT_HORIZONTAL, 5_000, 0, 0, 300);
    expect(view.visible, 'never more than the series holds').toBe(300);
    expect(view.rightOffset).toBeGreaterThanOrEqual(offsetLimits(view, 300)[0]);
    expect(view.rightOffset).toBeLessThanOrEqual(offsetLimits(view, 300)[1]);
    view = zoomAt(view, 1, 0, 0, 300);
    expect(view.visible).toBe(MIN_VISIBLE_BARS);
    expect(view.rightOffset).toBeLessThanOrEqual(offsetLimits(view, 300)[1]);
  });

  it('history_stops_where_a_few_bars_remain', () => {
    const view = panHorizontal(DEFAULT_HORIZONTAL, 0, 1.0e6, 5, 300);
    expect(close(view.rightOffset, 300 - MIN_VISIBLE_BARS)).toBe(true);
  });

  it('the_chart_can_be_dragged_into_empty_space_but_only_so_far', () => {
    let view = panHorizontal(DEFAULT_HORIZONTAL, 0, -100, 10, 1000);
    expect(close(view.rightOffset, -10), 'ten bars of empty space').toBe(true);
    view = panHorizontal(view, 0, -1.0e6, 10, 1000);
    expect(
      close(view.rightOffset, -(DEFAULT_VISIBLE_BARS - MIN_VISIBLE_BARS)),
      'never unbounded',
    ).toBe(true);
    expect(followsLatest(view)).toBe(false);
  });

  it('a_short_series_can_still_be_dragged_into_the_future', () => {
    const [low, high] = offsetLimits(DEFAULT_HORIZONTAL, 5);
    expect(low < 0 && high >= low, `${low} ${high}`).toBe(true);
  });

  it('follow_latest_is_the_unscrolled_state', () => {
    let view = DEFAULT_HORIZONTAL;
    expect(followsLatest(view)).toBe(true);
    view = scrollBy(view, 0.4, 500);
    expect(followsLatest(view)).toBe(false);
    view = scrollBy(view, -0.4, 500);
    expect(followsLatest(view)).toBe(true);
  });

  it('the_newest_bar_is_shown_until_it_is_scrolled_out_on_the_right', () => {
    const at = (rightOffset: number): HorizontalViewport => ({
      ...DEFAULT_HORIZONTAL,
      rightOffset,
    });
    for (const offset of [0, -10, -(DEFAULT_VISIBLE_BARS - MIN_VISIBLE_BARS), 3, 10]) {
      expect(showsNewest(at(offset), 10), String(offset)).toBe(true);
    }
    expect(showsNewest(at(10.4), 10), 'its centre is still inside').toBe(true);
    expect(showsNewest(at(10.5), 10), 'its centre is on the edge').toBe(false);
    expect(showsNewest(at(11), 10)).toBe(false);
    expect(showsNewest(at(0.5), 0), 'with no margin it leaves at half a bar').toBe(false);
  });

  it('a_bad_offset_or_slot_width_cannot_poison_the_view', () => {
    let view = clampHorizontal({ ...DEFAULT_HORIZONTAL, rightOffset: Number.NaN }, 500);
    expect(view.rightOffset).toBe(0);
    view = { ...view, rightOffset: 3 };
    view = panHorizontal(view, 3, 40, 0, 500);
    expect(view.rightOffset, 'no slot width, no movement').toBe(3);
    view = panHorizontal(view, Number.POSITIVE_INFINITY, 1, 5, 500);
    expect(view.rightOffset).toBe(0);
  });

  it('zoom_clamps_to_the_series_and_keeps_the_offset_valid', () => {
    let view: HorizontalViewport = { visible: 120, rightOffset: -90 };
    view = setVisible(view, 30, 500);
    expect(view.visible).toBe(30);
    expect(close(view.rightOffset, -10), String(view.rightOffset)).toBe(true);
    view = setVisible(view, 5, 500);
    expect(view.visible).toBe(MIN_VISIBLE_BARS);
    view = setVisible(view, 10_000, 400);
    expect(view.visible).toBe(400);
  });

  it('stretching_the_time_axis_scales_from_where_the_drag_began', () => {
    let view = stretchHorizontal(DEFAULT_HORIZONTAL, 120, 2, 1000);
    expect(view.visible).toBe(240);
    view = stretchHorizontal(view, 120, 0.5, 1000);
    expect(view.visible).toBe(60);
    view = stretchHorizontal(view, 120, Number.NaN, 1000);
    expect(view.visible).toBe(60);
  });

  // MARK: Vertical

  function range(minimum: number, maximum: number): PriceRange {
    return { minimum, maximum };
  }

  it('dragging_down_shows_higher_prices', () => {
    const vertical = panVertical(DEFAULT_VERTICAL, range(100, 200), 50, 500, false);
    const shown = some(vertical.manual, 'a drag switches autoscale off');
    expect(close(shown.minimum, 110) && close(shown.maximum, 210)).toBe(true);
    expect(isAutoscale(vertical)).toBe(false);
  });

  it('dragging_up_shows_lower_prices', () => {
    const vertical = panVertical(DEFAULT_VERTICAL, range(100, 200), -250, 500, false);
    const shown = some(vertical.manual);
    expect(close(shown.minimum, 50) && close(shown.maximum, 150)).toBe(true);
  });

  it('a_pan_keeps_the_height_of_the_range', () => {
    const vertical = panVertical(DEFAULT_VERTICAL, range(100, 200), 123, 400, false);
    const shown = some(vertical.manual);
    expect(close(shown.maximum - shown.minimum, 100)).toBe(true);
  });

  it('a_logarithmic_pan_moves_by_ratio_and_never_leaves_the_positive_prices', () => {
    const origin = range(10, 1000);
    let vertical = panVertical(DEFAULT_VERTICAL, origin, -500, 500, true);
    const low = some(vertical.manual);
    expect(low.minimum > 0 && isValidRange(low, true), JSON.stringify(low)).toBe(true);
    expect(close(low.maximum / low.minimum, 100), 'the ratio is kept').toBe(true);
    vertical = panVertical(vertical, origin, -1.0e9, 500, true);
    expect(vertical.manual, 'a drag too far to draw is refused').toEqual(low);
    vertical = panVertical(vertical, origin, 100, 500, true);
    const shown = some(vertical.manual);
    expect(close(Math.log(shown.minimum) - Math.log(10), 0.2 * Math.log(100))).toBe(true);
  });

  it('an_undrawable_pan_leaves_the_range_alone', () => {
    let vertical = panVertical(DEFAULT_VERTICAL, range(1, 2), Number.NaN, 500, false);
    expect(isAutoscale(vertical)).toBe(true);
    vertical = panVertical(vertical, range(1, 2), 10, 0, false);
    expect(isAutoscale(vertical)).toBe(true);
    vertical = panVertical(vertical, range(Number.NaN, 2), 10, 100, false);
    expect(isAutoscale(vertical)).toBe(true);
    vertical = panVertical(vertical, range(-5, 2), 10, 100, true);
    expect(isAutoscale(vertical), 'a log scale has no negative prices').toBe(true);
  });

  it('autoscale_returns_the_range_the_data_asks_for', () => {
    let vertical = DEFAULT_VERTICAL;
    const auto = range(100, 200);
    expect(resolveVertical(vertical, auto, false)).toEqual(auto);
    vertical = panVertical(vertical, auto, 100, 500, false);
    expect(resolveVertical(vertical, auto, false)).not.toEqual(auto);
    vertical = DEFAULT_VERTICAL;
    expect(resolveVertical(vertical, auto, false)).toEqual(auto);
    expect(isDefaultVertical(vertical)).toBe(true);
  });

  it('a_manual_range_does_not_follow_the_data', () => {
    const vertical = panVertical(DEFAULT_VERTICAL, range(100, 200), 50, 500, false);
    const first = resolveVertical(vertical, range(100, 200), false);
    const later = resolveVertical(vertical, range(5000, 6000), false);
    expect(first, 'it would snap back on the next frame otherwise').toEqual(later);
  });

  it('a_saved_range_a_log_scale_cannot_draw_falls_back_to_autoscale', () => {
    const vertical: VerticalViewport = { zoom: 1, manual: range(-5, 10) };
    const auto = range(1, 2);
    expect(resolveVertical(vertical, auto, true)).toEqual(auto);
  });

  it('the_axis_drag_stretches_the_automatic_range_about_its_centre', () => {
    const origin = DEFAULT_VERTICAL;
    const vertical = stretchVertical(origin, origin, 0.5, false);
    expect(close(vertical.zoom, 2)).toBe(true);
    const shown = resolveVertical(vertical, range(100, 200), false);
    expect(close(shown.minimum, 125) && close(shown.maximum, 175)).toBe(true);
    expect(isAutoscale(vertical), 'autoscale keeps following the bars').toBe(true);
  });

  it('the_axis_drag_is_limited', () => {
    const origin = DEFAULT_VERTICAL;
    let vertical = stretchVertical(origin, origin, 1.0e-9, false);
    expect(vertical.zoom).toBe(AUTOSCALE_ZOOM_LIMITS.max);
    vertical = stretchVertical(vertical, origin, 1.0e9, false);
    expect(vertical.zoom).toBe(AUTOSCALE_ZOOM_LIMITS.min);
  });

  it('the_axis_drag_scales_a_manual_range_where_it_stands', () => {
    const origin: VerticalViewport = { zoom: 1, manual: range(100, 200) };
    const vertical = stretchVertical(origin, origin, 2, false);
    const shown = some(vertical.manual);
    expect(close(shown.minimum, 50) && close(shown.maximum, 250)).toBe(true);
  });

  it('the_logarithmic_axis_drag_scales_in_log_space', () => {
    const scaled = some(scaledRange(range(10, 1000), 2, true));
    expect(close(scaled.minimum, 1) && close(scaled.maximum, 10000)).toBe(true);
  });

  it('a_range_never_collapses_to_nothing', () => {
    expect(scaledRange(range(100, 200), 1.0e-30, false)).toBeNull();
    expect(scaledRange(range(100, 200), 0, false)).toBeNull();
    expect(scaledRange(range(100, 200), Number.NaN, false)).toBeNull();
    expect(scaledRange(range(200, 100), 2, false)).toBeNull();
  });

  // MARK: Whole view

  it('resetting_returns_to_the_newest_bars_at_the_natural_scale', () => {
    let view: ChartViewport = {
      horizontal: { visible: 40, rightOffset: 12.5 },
      vertical: { manual: range(1, 2), zoom: 3 },
    };
    expect(view).not.toEqual(DEFAULT_VIEWPORT);
    view = DEFAULT_VIEWPORT;
    expect(view).toEqual({
      horizontal: { visible: DEFAULT_VISIBLE_BARS, rightOffset: 0 },
      vertical: { zoom: 1, manual: null },
    });
  });

  it('a_saved_view_comes_back_as_it_was', () => {
    const view: ChartViewport = {
      horizontal: { ...DEFAULT_HORIZONTAL, rightOffset: -7.25 },
      vertical: { ...DEFAULT_VERTICAL, manual: range(60_000, 70_000) },
    };
    const restored = restoreViewport(throughJson(savedViewport(view)));
    expect(restored.horizontal.rightOffset).toBe(-7.25);
    expect(restored.vertical.manual).toEqual(view.vertical.manual);
  });

  it('a_layout_saved_before_the_viewport_decodes_as_the_newest_bars', () => {
    const saved = SavedViewport.parse({});
    expect(saved).toEqual(savedViewport(DEFAULT_VIEWPORT));
    const view = restoreViewport(saved);
    expect(followsLatest(view.horizontal) && isAutoscale(view.vertical)).toBe(true);
  });

  it('a_corrupt_saved_view_is_not_restored', () => {
    const view = restoreViewport({ rightOffset: Number.NaN, priceRange: range(5, 1) });
    expect(followsLatest(view.horizontal) && isAutoscale(view.vertical)).toBe(true);
  });

  // MARK: Pan gesture

  function gesture(view: ChartViewport): PanGesture {
    return new PanGesture(view, range(100, 200));
  }

  it('a_horizontal_drag_leaves_autoscale_on_despite_a_shaky_hand', () => {
    let view = DEFAULT_VIEWPORT;
    const drag = gesture(view);
    view = drag.update(view, 80, 2.5, 10, 400, 1000, false);
    expect(close(view.horizontal.rightOffset, 8)).toBe(true);
    expect(isAutoscale(view.vertical)).toBe(true);
  });

  it('a_vertical_drag_takes_the_price_range_with_the_whole_distance', () => {
    let view = DEFAULT_VIEWPORT;
    const drag = gesture(view);
    view = drag.update(view, 0, 3, 10, 400, 1000, false);
    expect(isAutoscale(view.vertical), 'not yet').toBe(true);
    view = drag.update(view, 0, 40, 10, 400, 1000, false);
    const shown = some(view.vertical.manual, 'autoscale is off');
    expect(
      close(shown.minimum, 110) && close(shown.maximum, 210),
      `the distance before the lock-in counts: ${JSON.stringify(shown)}`,
    ).toBe(true);
  });

  it('a_diagonal_drag_moves_both_ways_at_once', () => {
    let view = DEFAULT_VIEWPORT;
    const drag = gesture(view);
    view = drag.update(view, -50, -100, 10, 400, 1000, false);
    expect(close(view.horizontal.rightOffset, -5)).toBe(true);
    const shown = some(view.vertical.manual);
    expect(close(shown.minimum, 75) && close(shown.maximum, 175)).toBe(true);
  });

  it('dragging_back_to_the_start_returns_the_chart_where_it_was', () => {
    let view = DEFAULT_VIEWPORT;
    const drag = gesture(view);
    view = drag.update(view, 90, 60, 10, 400, 1000, false);
    view = drag.update(view, 0, 0, 10, 400, 1000, false);
    expect(close(view.horizontal.rightOffset, 0)).toBe(true);
    const shown = some(view.vertical.manual);
    expect(close(shown.minimum, 100) && close(shown.maximum, 200)).toBe(true);
  });

  it('a_new_drag_starts_from_the_manual_range_the_last_one_left', () => {
    let view = DEFAULT_VIEWPORT;
    const first = gesture(view);
    view = first.update(view, 0, 40, 10, 400, 1000, false);
    const left = some(view.vertical.manual);
    const second = new PanGesture(view, left);
    view = second.update(view, 0, 40, 10, 400, 1000, false);
    const shown = some(view.vertical.manual);
    expect(close(shown.minimum, 120) && close(shown.maximum, 220)).toBe(true);
  });

  // MARK: Zoom to a rectangle

  describe('zoom_to_a_rectangle', () => {
    const PLOT: zoom.Edges = { left: 100, top: 20, right: 700, bottom: 420 };

    /** The slots a plot of `PLOT`'s width lays over `view`, as the card computes them. */
    function slotsOf(view: HorizontalViewport, total: number, reserved: number): zoom.Slots {
      const window = visibleWindow(total, view.visible, view.rightOffset, reserved);
      return {
        first: window.start - window.lead,
        left: PLOT.left,
        width: (PLOT.right - PLOT.left) / (view.visible + reserved),
      };
    }

    /** The slot coordinates the plot's left and right edges show for `view`. */
    function edges(
      view: HorizontalViewport,
      total: number,
      reserved: number,
    ): readonly [number, number] {
      const right = total + reserved - view.rightOffset;
      return [right - (view.visible + reserved), right];
    }

    it('corners_dragged_in_any_direction_give_the_same_rectangle', () => {
      const [a, b] = [[200, 80] as const, [320, 260] as const];
      const expected = zoom.between(a, b, PLOT);
      expect(zoom.between(b, a, PLOT)).toEqual(expected);
      expect(zoom.between([a[0], b[1]], [b[0], a[1]], PLOT)).toEqual(expected);
      expect(zoom.between([b[0], a[1]], [a[0], b[1]], PLOT)).toEqual(expected);
      expect([expected.left, expected.right]).toEqual([200, 320]);
      expect([expected.top, expected.bottom]).toEqual([80, 260]);
    });

    it('a_rectangle_is_cut_to_the_plot_and_never_not_a_number', () => {
      let s = zoom.between([-50, -50], [5000, 5000], PLOT);
      expect(s).toEqual(PLOT);
      s = zoom.between([Number.NaN, 100], [Number.POSITIVE_INFINITY, Number.NaN], PLOT);
      expect([s.left, s.right, s.top, s.bottom].every((v) => Number.isFinite(v))).toBe(true);
      expect(s.left <= s.right && s.top <= s.bottom).toBe(true);
    });

    it('a_click_sized_rectangle_zooms_nothing', () => {
      const slots = slotsOf(DEFAULT_HORIZONTAL, 1000, 10);
      const thin = zoom.between([300, 100], [300 + zoom.MIN_SELECTION - 0.5, 300], PLOT);
      expect(zoom.spansTime(thin)).toBe(false);
      expect(zoom.horizontal(thin, slots, 1000, 10)).toBeNull();
      const flat = zoom.between([300, 100], [400, 100 + zoom.MIN_SELECTION - 0.5], PLOT);
      expect(zoom.spansTime(flat) && !zoom.spansPrice(flat)).toBe(true);
      expect(zoom.horizontal(flat, slots, 1000, 10)).not.toBeNull();
      const zero = zoom.between([300, 100], [300, 100], PLOT);
      expect(zoom.horizontal(zero, slots, 1000, 10)).toBeNull();
    });

    it('the_selected_bars_fill_the_plot_within_half_a_bar', () => {
      for (const [offset, reserved] of [
        [0, 10],
        [0, 0],
        [250, 10],
        [-6.5, 4],
        [333.3, 0],
      ] as const) {
        const view = { visible: 120, rightOffset: offset };
        const total = 1000;
        const slots = slotsOf(view, total, reserved);
        const s = zoom.between([220, 60], [520, 200], PLOT);
        const zoomed = some(zoom.horizontal(s, slots, total, reserved), 'a zoom');
        const [first, last] = edges(zoomed, total, reserved);
        const [wantFirst, wantLast] = [zoom.slotAt(slots, s.left), zoom.slotAt(slots, s.right)];
        expect(
          Math.abs(first - wantFirst) <= 0.5 + 1e-9,
          `offset ${offset}: left edge ${first} vs ${wantFirst}`,
        ).toBe(true);
        expect(
          Math.abs(last - wantLast) <= 0.5 + 1e-9,
          `offset ${offset}: right edge ${last} vs ${wantLast}`,
        ).toBe(true);
        expect(zoomed.visible < view.visible, 'it zooms in').toBe(true);
      }
    });

    it('a_zoom_into_old_history_stays_there', () => {
      const view = { visible: 120, rightOffset: 600 };
      const slots = slotsOf(view, 1000, 10);
      const s = zoom.between([150, 60], [400, 200], PLOT);
      const zoomed = some(zoom.horizontal(s, slots, 1000, 10), 'a zoom');
      expect(
        zoomed.rightOffset > 500,
        `still hundreds of bars back, not at the newest: ${zoomed.rightOffset}`,
      ).toBe(true);
      expect(followsLatest(zoomed)).toBe(false);
    });

    it('a_narrow_selection_grows_to_the_fewest_bars_about_its_centre', () => {
      const total = 1000;
      const slots = slotsOf(DEFAULT_HORIZONTAL, total, 0);
      // 20 points wide is under 4 bars of 5 points each.
      const s = zoom.between([300, 60], [320, 200], PLOT);
      const zoomed = some(zoom.horizontal(s, slots, total, 0), 'a zoom');
      expect(zoomed.visible).toBe(MIN_VISIBLE_BARS);
      const [first, last] = edges(zoomed, total, 0);
      const centre = (zoom.slotAt(slots, s.left) + zoom.slotAt(slots, s.right)) / 2;
      expect(Math.abs((first + last) / 2 - centre)).toBeLessThan(1e-6);
    });

    it('the_result_always_respects_the_pan_limits', () => {
      // A selection in the empty space past the newest bar cannot push the view out of bounds.
      const view = { visible: 120, rightOffset: -80 };
      const total = 300;
      const slots = slotsOf(view, total, 5);
      const s = zoom.between([500, 60], [700, 200], PLOT);
      const zoomed = some(zoom.horizontal(s, slots, total, 5), 'a zoom');
      const [low, high] = offsetLimits(zoomed, total);
      expect(zoomed.rightOffset >= low && zoomed.rightOffset <= high).toBe(true);
      expect(Number.isFinite(zoomed.rightOffset)).toBe(true);
      expect(zoomed.visible).toBeGreaterThanOrEqual(MIN_VISIBLE_BARS);
    });

    it('unusable_geometry_is_refused_not_propagated', () => {
      const s = zoom.between([200, 60], [400, 200], PLOT);
      const slots = (first: number, width: number): zoom.Slots => ({ first, left: 100, width });
      expect(zoom.horizontal(s, slots(0, 0), 10, 0)).toBeNull();
      expect(zoom.horizontal(s, slots(0, Number.NaN), 10, 0)).toBeNull();
      expect(zoom.horizontal(s, slots(Number.NaN, 5), 10, 0)).toBeNull();
      expect(zoom.horizontal(s, slots(0, Number.POSITIVE_INFINITY), 10, 0)).toBeNull();
      // An empty chart still gives a clamped, finite answer or nothing.
      const view = zoom.horizontal(s, slots(0, 5), 0, 0);
      if (view !== null) {
        expect(Number.isFinite(view.rightOffset)).toBe(true);
      }
    });

    it('a_huge_history_keeps_its_precision', () => {
      const total = 2_000_000;
      const view = { visible: 120, rightOffset: 1_500_000.5 };
      const slots = slotsOf(view, total, 10);
      const s = zoom.between([200, 60], [420, 200], PLOT);
      const zoomed = some(zoom.horizontal(s, slots, total, 10), 'a zoom');
      const [first, last] = edges(zoomed, total, 10);
      expect(Math.abs(first - zoom.slotAt(slots, s.left))).toBeLessThanOrEqual(0.5 + 1e-6);
      expect(Math.abs(last - zoom.slotAt(slots, s.right))).toBeLessThanOrEqual(0.5 + 1e-6);
    });

    it('a_portion_shows_the_bars_across_it_however_few_and_keeps_the_middle', () => {
      const total = 1000;
      const slots = slotsOf(DEFAULT_HORIZONTAL, total, 0);
      // 20 points wide is 4 bars of 5 points: a chart grows that to 20, a picture keeps it.
      const s = zoom.between([300, 60], [320, 200], PLOT);
      const portion = some(zoom.portion(s, slots, total, 0), 'a portion');
      expect(portion.visible).toBe(4);
      const [first, last] = edges(portion, total, 0);
      const centre = (zoom.slotAt(slots, s.left) + zoom.slotAt(slots, s.right)) / 2;
      expect(Math.abs((first + last) / 2 - centre)).toBeLessThan(1e-6);
      expect(some(zoom.horizontal(s, slots, total, 0)).visible).toBe(20);
    });

    it('a_portion_agrees_with_a_zoom_where_the_chart_may_show_that_many_bars', () => {
      for (const [offset, reserved] of [
        [0, 10],
        [250, 0],
        [-6.5, 4],
      ] as const) {
        const view = { visible: 120, rightOffset: offset };
        const total = 1000;
        const slots = slotsOf(view, total, reserved);
        const s = zoom.between([220, 60], [520, 200], PLOT);
        expect(
          zoom.portion(s, slots, total, reserved),
          `offset ${offset}, reserved ${reserved}`,
        ).toEqual(zoom.horizontal(s, slots, total, reserved));
      }
    });

    it('a_portion_may_lie_in_the_empty_space_past_the_newest_bar', () => {
      const view = { visible: 40, rightOffset: -4 };
      const total = 300;
      const slots = slotsOf(view, total, 5);
      const s = zoom.between([500, 60], [700, 200], PLOT);
      const portion = some(zoom.portion(s, slots, total, 5), 'a portion');
      expect(portion.rightOffset < 0, String(portion.rightOffset)).toBe(true);
      const [first, last] = edges(portion, total, 5);
      expect(Math.abs(first - zoom.slotAt(slots, s.left))).toBeLessThanOrEqual(0.5 + 1e-9);
      expect(Math.abs(last - zoom.slotAt(slots, s.right))).toBeLessThanOrEqual(0.5 + 1e-9);
    });

    it('a_portion_always_leaves_a_bar_to_draw', () => {
      const slots: zoom.Slots = { first: 0, left: PLOT.left, width: 10 };
      // Far past the newest bar, and far before the oldest.
      let s = zoom.between([100, 60], [700, 200], PLOT);
      for (const first of [-100_000, 100_000]) {
        const portion = some(zoom.portion(s, { ...slots, first }, 50, 3), 'a portion');
        const window = visibleWindow(50, portion.visible, portion.rightOffset, 3);
        expect(windowCount(window), `first ${first}: ${JSON.stringify(portion)}`).toBeGreaterThan(
          0,
        );
      }
      s = zoom.between([200, 60], [400, 200], PLOT);
      expect(zoom.portion(s, slots, 0, 0), 'no bars, no portion').toBeNull();
    });

    it('a_portion_refuses_what_a_zoom_refuses', () => {
      const slots = slotsOf(DEFAULT_HORIZONTAL, 1000, 10);
      const thin = zoom.between([300, 100], [300 + zoom.MIN_SELECTION - 0.5, 300], PLOT);
      expect(zoom.portion(thin, slots, 1000, 10)).toBeNull();
      const s = zoom.between([200, 60], [400, 200], PLOT);
      const flat = (first: number, width: number): zoom.Slots => ({ first, left: 100, width });
      expect(zoom.portion(s, flat(0, 0), 10, 0)).toBeNull();
      expect(zoom.portion(s, flat(Number.NaN, 5), 10, 0)).toBeNull();
    });

    it('a_price_range_is_sorted_and_valid_for_the_scale', () => {
      expect(zoom.priceRange(110, 90, false)).toEqual(range(90, 110));
      // Negative prices are fine on a linear scale and refused on a log one.
      expect(zoom.priceRange(-5, 5, false)).not.toBeNull();
      expect(zoom.priceRange(-5, 5, true)).toBeNull();
      expect(zoom.priceRange(0, 5, true)).toBeNull();
      expect(zoom.priceRange(0.5, 5, true)).not.toBeNull();
    });

    it('a_degenerate_price_range_is_refused', () => {
      expect(zoom.priceRange(10, 10, false)).toBeNull();
      expect(zoom.priceRange(Number.NaN, 10, false)).toBeNull();
      expect(zoom.priceRange(1, Number.POSITIVE_INFINITY, false)).toBeNull();
      // Thinner than a billionth of the price cannot be drawn.
      expect(zoom.priceRange(1e6, 1e6 + 1e-4, false)).toBeNull();
      // A tiny instrument is fine when the range is relatively wide.
      expect(zoom.priceRange(1.0e-7, 1.5e-7, false)).not.toBeNull();
      expect(zoom.priceRange(1.0e-7, 1.5e-7, true)).not.toBeNull();
    });

    it('a_log_range_keeps_its_ratio', () => {
      // The card reads these prices from the log scale's inverse; the range stores them as is.
      const [low, high] = [0.002, 0.5];
      const shown = some(zoom.priceRange(high, low, true), 'a valid range');
      expect(close(shown.maximum / shown.minimum, high / low)).toBe(true);
      expect(shown.minimum).toBeGreaterThan(0);
    });
  });
});

describe('viewport properties', () => {
  const total = fc.integer({ min: 0, max: 5000 });
  const finite = (limit: number) =>
    fc.double({ min: -limit, max: limit, noNaN: true }).map((value) => value + 0);
  /** One gesture over a series, any numbers a pointer or a key could produce. */
  const step = fc.oneof(
    fc.record({
      kind: fc.constant('pan' as const),
      origin: finite(1e4),
      dx: finite(1e5),
      width: finite(50),
    }),
    fc.record({ kind: fc.constant('scroll' as const), bars: finite(1e4) }),
    fc.record({ kind: fc.constant('visible' as const), count: fc.nat(10_000) }),
    fc.record({
      kind: fc.constant('zoom' as const),
      count: fc.nat(10_000),
      anchor: fc.double({ min: -1, max: 2 }),
      reserved: fc.nat(200),
    }),
    fc.record({ kind: fc.constant('stretch' as const), factor: fc.double({ min: 0, max: 100 }) }),
  );

  it('every gesture keeps the view inside its limits', () => {
    fc.assert(
      fc.property(total, fc.array(step, { maxLength: 12 }), (bars, steps) => {
        let view = DEFAULT_HORIZONTAL;
        for (const next of steps) {
          switch (next.kind) {
            case 'pan':
              view = panHorizontal(view, next.origin, next.dx, next.width, bars);
              break;
            case 'scroll':
              view = scrollBy(view, next.bars, bars);
              break;
            case 'visible':
              view = setVisible(view, next.count, bars);
              break;
            case 'zoom':
              view = zoomAt(view, next.count, next.anchor, next.reserved, bars);
              break;
            case 'stretch':
              view = stretchHorizontal(view, view.visible, next.factor, bars);
              break;
          }
          const [low, high] = offsetLimits(view, bars);
          expect(Number.isFinite(view.rightOffset)).toBe(true);
          expect(view.rightOffset).toBeGreaterThanOrEqual(low);
          expect(view.rightOffset).toBeLessThanOrEqual(high);
          expect(Number.isInteger(view.visible)).toBe(true);
          expect(view.visible).toBeGreaterThanOrEqual(MIN_VISIBLE_BARS);
          expect(view.visible).toBeLessThanOrEqual(maxVisible(bars));
        }
      }),
    );
  });

  it('a zoom about any anchor keeps the slot under it where it was', () => {
    const bars = 1_000_000;
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_VISIBLE_BARS, max: 2000 }),
        fc.double({ min: 0, max: 1000, noNaN: true }),
        fc.integer({ min: MIN_VISIBLE_BARS, max: 2000 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.nat(50),
        (visible, rightOffset, count, anchor, reserved) => {
          const view = { visible, rightOffset };
          // From an offset at or above zero, no zoom between these counts reaches a limit.
          const slot = (at: HorizontalViewport): number =>
            bars + reserved - at.rightOffset - (at.visible + reserved) * (1 - anchor);
          const zoomed = zoomAt(view, count, anchor, reserved, bars);
          expect(zoomed.visible).toBe(count);
          expect(Math.abs(slot(zoomed) - slot(view))).toBeLessThan(1e-6);
        },
      ),
    );
  });

  it('a saved view comes back as it was, through the layout document', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_VISIBLE_BARS, max: 2000 }),
        finite(1e6),
        fc.double({ min: AUTOSCALE_ZOOM_LIMITS.min, max: AUTOSCALE_ZOOM_LIMITS.max, noNaN: true }),
        fc.option(
          fc
            .tuple(finite(1e9), fc.double({ min: 1e-3, max: 1e9, noNaN: true }))
            .map(([minimum, span]) => ({ minimum, maximum: minimum + span }))
            .filter((range) => isValidRange(range, false)),
        ),
        (visible, rightOffset, zoomFactor, manual) => {
          const view: ChartViewport = {
            horizontal: { visible, rightOffset },
            vertical: { zoom: zoomFactor, manual },
          };
          expect(restoreViewport(throughJson(savedViewport(view)))).toEqual(view);
        },
      ),
    );
  });
});
