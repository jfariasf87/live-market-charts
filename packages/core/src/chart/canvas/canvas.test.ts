// Ported from DegenView src/model/chart/canvas/tests.rs (GPL-3.0-only).
import {
  BACKGROUND_MODES,
  CANVAS_DEFAULTS,
  CanvasSettings,
  ChartStyle,
  LINE_DASHES,
  MAX_COMBINED_MARGIN,
  MAX_RIGHT_MARGIN,
  MAX_VERTICAL_MARGIN,
  SCALE_TEXT_SIZES,
} from '@md/protocol/layout';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import {
  axisWidth,
  BACKGROUND_MODE_LABELS,
  buttonsWanted,
  COLLAPSED_PANE_HEIGHT,
  DEFAULT_CANVAS,
  LINE_DASH_LABELS,
  type PaneSpec,
  priceRange,
  priceTicks,
  type ResolvedCanvas,
  type ResolvedMargins,
  resolveCanvas,
  sanitizeCanvas,
  sanitizeMargins,
  scaleTextLabel,
  splitPanes,
  tickBudget,
  timeAxisPoints,
  timeTickStep,
  timeTicks,
  visibleWindow,
  watermarkShows,
  windowCount,
} from './index.ts';

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1);
}

/** A JSON round trip through the layout document, as `serde_json` does in DegenView. */
function throughJson(canvas: CanvasSettings): CanvasSettings {
  return CanvasSettings.parse(JSON.parse(JSON.stringify(canvas)));
}

const AXIS = 24;

function spec(id: number, collapsed: boolean): PaneSpec<number> {
  return { id, collapsed };
}

function margins(top: number, bottom: number, right: number): ResolvedMargins {
  return { top, bottom, right };
}

describe('canvas', () => {
  // MARK: Defaults and persistence

  it('the_default_canvas_follows_the_theme_everywhere', () => {
    const canvas = DEFAULT_CANVAS;
    expect(canvas.background.mode).toBe('solid');
    expect(canvas.background.solid).toBeNull();
    expect(canvas.verticalGrid.color).toBeNull();
    expect(canvas.horizontalGrid.color).toBeNull();
    expect(canvas.scales.textColor).toBeNull();
    expect(canvas.scales.lineColor).toBeNull();
    expect(canvas.watermark.mode).toBe('hidden');
    expect(canvas.crosshair.dash).toBe('dashed');
    expect(canvas.buttons.navigation).toBe('on_hover');
    expect(canvas.ohlcReadout).toBe(true);
    expect(canvas.margins).toEqual(margins(10, 8, 10));
  });

  it('the_canvas_round_trips_through_json', () => {
    const canvas = {
      background: { mode: 'gradient', top: 0x010203ff, bottom: 0x04050680 },
      verticalGrid: { visible: false },
      horizontalGrid: { dash: 'dotted' },
      crosshair: { width: 3 },
      watermark: { mode: 'replay' },
      scales: { textSize: 14 },
      buttons: { pane: 'never' },
      margins: { right: 42 },
      ohlcReadout: false,
    } satisfies CanvasSettings;
    const decoded = throughJson(canvas);
    expect(decoded).toEqual(canvas);
    const resolved = resolveCanvas(decoded);
    expect(resolved).toEqual({
      ...DEFAULT_CANVAS,
      background: { mode: 'gradient', solid: null, top: 0x010203ff, bottom: 0x04050680 },
      verticalGrid: { ...DEFAULT_CANVAS.verticalGrid, visible: false },
      horizontalGrid: { ...DEFAULT_CANVAS.horizontalGrid, dash: 'dotted' },
      crosshair: { ...DEFAULT_CANVAS.crosshair, width: 3 },
      watermark: { mode: 'replay', color: null },
      scales: { ...DEFAULT_CANVAS.scales, textSize: 14 },
      buttons: { ...DEFAULT_CANVAS.buttons, pane: 'never' },
      margins: { ...DEFAULT_CANVAS.margins, right: 42 },
      ohlcReadout: false,
    } satisfies ResolvedCanvas);
  });

  it('an_old_appearance_without_a_canvas_keeps_its_palette_and_gets_the_default_canvas', () => {
    // A chart's palette is its `style`; its canvas is a field of its own, absent here.
    const row: { style: unknown; canvas?: unknown } = JSON.parse(
      JSON.stringify({ style: { bullish: 0x010203ff, axisDecimals: 4 } }),
    );
    const style = ChartStyle.parse(row.style);
    expect(style.bullish).toBe(0x010203ff);
    expect(style.axisDecimals).toBe(4);
    const canvas = row.canvas === undefined ? undefined : CanvasSettings.parse(row.canvas);
    expect(resolveCanvas(canvas)).toEqual(DEFAULT_CANVAS);
  });

  it('a_canvas_saved_before_the_readout_setting_shows_the_readout', () => {
    const { ohlcReadout, ...row } = CANVAS_DEFAULTS;
    expect(ohlcReadout, 'the key is written').toBe(true);
    const restored = resolveCanvas(CanvasSettings.parse(JSON.parse(JSON.stringify(row))));
    expect(restored.ohlcReadout).toBe(true);
  });

  it('a_canvas_with_only_some_fields_fills_the_rest_with_defaults', () => {
    const decoded = resolveCanvas(
      CanvasSettings.parse(JSON.parse('{"margins":{"top":20},"crosshair":{"width":2}}')),
    );
    expect(decoded.margins.top).toBe(20);
    expect(decoded.margins.bottom).toBe(8);
    expect(decoded.crosshair.width).toBe(2);
    // DegenView fills an absent field of a present line with `LineAppearance::default()`, solid;
    // the sparse document gives every absent field its own default, the crosshair's dashed.
    expect(decoded.crosshair.dash).toBe('dashed');
    expect(decoded.crosshair.visible).toBe(true);
    expect(decoded.verticalGrid).toEqual(DEFAULT_CANVAS.verticalGrid);
  });

  // MARK: Enums

  it('background_modes_and_line_styles_have_labels', () => {
    expect(BACKGROUND_MODES.map((mode) => BACKGROUND_MODE_LABELS[mode])).toEqual([
      'Solid',
      'Gradient',
    ]);
    expect(LINE_DASHES.map((dash) => LINE_DASH_LABELS[dash])).toEqual([
      'Solid',
      'Dashed',
      'Dotted',
    ]);
  });

  it('a_watermark_shows_by_mode_and_replay_state', () => {
    expect(watermarkShows('hidden', true)).toBe(false);
    expect(watermarkShows('hidden', false)).toBe(false);
    expect(watermarkShows('symbol', false)).toBe(true);
    expect(watermarkShows('symbol', true)).toBe(true);
    // Replay mode with no replay running falls back to nothing, never to the symbol.
    expect(watermarkShows('replay', false)).toBe(false);
    expect(watermarkShows('replay', true)).toBe(true);
  });

  it('button_visibility_decides_by_hover', () => {
    expect(buttonsWanted('always', false)).toBe(true);
    expect(buttonsWanted('on_hover', true)).toBe(true);
    expect(buttonsWanted('on_hover', false)).toBe(false);
    expect(buttonsWanted('never', true)).toBe(false);
  });

  it('scale_text_sizes_ascend_and_the_time_axis_is_one_point_smaller', () => {
    const points = [...SCALE_TEXT_SIZES];
    expect(points.slice(1).every((size, index) => (points[index] ?? size) < size)).toBe(true);
    expect(DEFAULT_CANVAS.scales.textSize).toBe(10);
    expect(timeAxisPoints(14)).toBe(13);
    expect(scaleTextLabel(12)).toBe('12 pt');
  });

  // MARK: Margins

  it('margins_are_forced_into_their_bounds', () => {
    const wild = sanitizeMargins(margins(200, 99, 60_000));
    expect(wild.top + wild.bottom).toBe(MAX_COMBINED_MARGIN);
    expect(wild.top).toBeLessThanOrEqual(MAX_VERTICAL_MARGIN);
    expect(wild.bottom).toBeLessThanOrEqual(MAX_VERTICAL_MARGIN);
    expect(wild.right).toBe(MAX_RIGHT_MARGIN);
    const fine = margins(30, 20, 5);
    expect(sanitizeMargins(fine)).toEqual(fine);
  });

  it('a_canvas_with_bad_values_is_healed_as_a_whole', () => {
    const canvas: ResolvedCanvas = {
      ...DEFAULT_CANVAS,
      crosshair: { ...DEFAULT_CANVAS.crosshair, width: 99 },
      verticalGrid: { ...DEFAULT_CANVAS.verticalGrid, width: 0 },
      margins: { ...DEFAULT_CANVAS.margins, top: 255 },
    };
    const healed = sanitizeCanvas(canvas);
    expect(healed.crosshair.width).toBe(4);
    expect(healed.verticalGrid.width).toBe(1);
    expect(healed.margins.top).toBe(MAX_VERTICAL_MARGIN);
  });

  it('margins_place_the_data_by_their_share_of_the_height', () => {
    const { minimum, maximum } = priceRange(100, 200, margins(10, 20, 0), false);
    const total = maximum - minimum;
    // The data spans 70% of the plot, 20% sits below it and 10% above.
    expect(close((100 - minimum) / total, 0.2)).toBe(true);
    expect(close((maximum - 200) / total, 0.1)).toBe(true);
    expect(close(100 / total, 100 / total)).toBe(true);
  });

  it('zero_margins_fit_the_data_edge_to_edge', () => {
    expect(priceRange(5, 9, margins(0, 0, 0), false)).toEqual({ minimum: 5, maximum: 9 });
  });

  it('logarithmic_margins_are_the_same_share_of_the_height', () => {
    const { minimum, maximum } = priceRange(10, 1000, margins(10, 10, 0), true);
    const [low, high] = [Math.log(minimum), Math.log(maximum)];
    expect(close((Math.log(10) - low) / (high - low), 0.1)).toBe(true);
    expect(close((high - Math.log(1000)) / (high - low), 0.1)).toBe(true);
    expect(minimum).toBeGreaterThan(0);
  });

  it('a_flat_series_still_gets_a_scale_around_it', () => {
    for (const logarithmic of [false, true]) {
      const { minimum, maximum } = priceRange(42, 42, DEFAULT_CANVAS.margins, logarithmic);
      expect(minimum < 42 && 42 < maximum, String(logarithmic)).toBe(true);
    }
    const { minimum, maximum } = priceRange(0, 0, DEFAULT_CANVAS.margins, false);
    expect(minimum < 0 && 0 < maximum).toBe(true);
  });

  it('the_price_range_stays_finite_for_extreme_and_bad_input', () => {
    const cases = [
      [1e-12, 3e-12],
      [1e15, 2e15],
      [-500, -100],
      [Number.NaN, 1],
      [Number.POSITIVE_INFINITY, 1],
      [9, 3],
      [0, 1e300],
    ] as const;
    for (const [low, high] of cases) {
      for (const logarithmic of [false, true]) {
        const { minimum, maximum } = priceRange(low, high, DEFAULT_CANVAS.margins, logarithmic);
        expect(
          Number.isFinite(minimum) && Number.isFinite(maximum) && minimum < maximum,
          `${low} ${high} ${logarithmic}: ${minimum} ${maximum}`,
        ).toBe(true);
      }
    }
  });

  // MARK: Ticks

  it('linear_ticks_are_round_multiples_inside_the_range', () => {
    const ticks = priceTicks(98, 207, false, 6);
    expect(ticks.length > 0 && ticks.length <= 6, JSON.stringify(ticks)).toBe(true);
    expect(ticks.every((tick) => tick >= 98 && tick <= 207)).toBe(true);
    const [first = 0, second = 0] = ticks;
    const step = second - first;
    expect(close(step, 20) || close(step, 25) || close(step, 50), String(step)).toBe(true);
    expect(ticks.slice(1).every((tick, index) => close(tick - (ticks[index] ?? 0), step))).toBe(
      true,
    );
    expect(ticks.every((tick) => close(tick / step, Math.round(tick / step)))).toBe(true);
  });

  it('ticks_cope_with_tiny_and_huge_prices', () => {
    const tiny = priceTicks(0.000_001_2, 0.000_001_9, false, 5);
    expect(tiny.length).toBeGreaterThan(0);
    expect(tiny.every((tick) => tick >= 0.000_001_2 && tick <= 0.000_001_9)).toBe(true);
    const huge = priceTicks(1.0e9, 3.5e9, false, 5);
    expect(huge.length).toBeGreaterThan(0);
    expect(huge.every((tick) => Number.isFinite(tick))).toBe(true);
  });

  it('ticks_cross_zero_for_negative_values', () => {
    const ticks = priceTicks(-30, 40, false, 7);
    expect(ticks, JSON.stringify(ticks)).toContain(0);
    expect(ticks.some((tick) => tick < 0)).toBe(true);
  });

  it('logarithmic_ticks_are_decades_and_thin_to_fit', () => {
    const roomy = priceTicks(1, 1000, true, 12);
    expect(roomy).toEqual(expect.arrayContaining([1, 10, 100]));
    expect(roomy).toContain(1000);
    expect(roomy.length, JSON.stringify(roomy)).toBeGreaterThan(4);
    const tight = priceTicks(1, 1000, true, 4);
    expect(tight).toEqual([1, 10, 100, 1000]);
    const tighter = priceTicks(1e-3, 1e9, true, 4);
    expect(tighter.length > 0 && tighter.length <= 4, JSON.stringify(tighter)).toBe(true);
  });

  it('a_narrow_logarithmic_range_falls_back_to_round_prices', () => {
    const ticks = priceTicks(100, 140, true, 6);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks.every((tick) => tick >= 100 && tick <= 140)).toBe(true);
  });

  it('ticks_are_empty_for_a_degenerate_scale', () => {
    expect(priceTicks(5, 5, false, 6)).toEqual([]);
    expect(priceTicks(Number.NaN, 5, false, 6)).toEqual([]);
    expect(priceTicks(1, 5, false, 0)).toEqual([]);
    expect(priceTicks(9, 1, false, 4)).toEqual([]);
  });

  it('the_axis_holds_its_widest_label_and_a_margin', () => {
    // 40 points of text and 17 of margin, rounded up to a 4 point step.
    expect(axisWidth(40, 44, 148)).toBe(60);
    expect(axisWidth(43, 44, 148)).toBe(60);
    expect(axisWidth(44, 44, 148)).toBe(64);
  });

  it('the_axis_stays_between_its_floor_and_ceiling', () => {
    expect(axisWidth(6, 44, 148)).toBe(44);
    expect(axisWidth(0, 44, 148)).toBe(44);
    expect(axisWidth(Number.NaN, 44, 148)).toBe(44);
    expect(axisWidth(500, 44, 148)).toBe(148);
    expect(axisWidth(10, 60, 40)).toBe(60);
  });

  it('a_longer_label_never_narrows_the_axis', () => {
    let last = 0;
    for (let tenths = 0; tenths < 2000; tenths += 1) {
      const width = axisWidth(tenths / 10, 44, 148);
      expect(width).toBeGreaterThanOrEqual(last);
      expect(width % 4).toBe(0);
      last = width;
    }
  });

  it('the_tick_budget_follows_the_height', () => {
    expect(tickBudget(560, 56)).toBe(10);
    expect(tickBudget(10, 56)).toBe(1);
    expect(tickBudget(0, 56)).toBe(0);
    expect(tickBudget(Number.NaN, 56)).toBe(0);
  });

  it('time_ticks_stay_on_their_bars_while_the_chart_pans', () => {
    // 20-point slots: a label every fifth bar of the series.
    const at = (first: number): number[] =>
      timeTicks(first, 30, 20, 60).map((index) => first + index);
    const before = at(100);
    const panned = at(103);
    for (const bar of before) {
      expect(bar % 5).toBe(0);
      if (bar >= 103 && bar < 130) {
        expect(panned, `${bar} moved`).toContain(bar);
      }
    }
    expect(timeTickStep(20, 60)).toBe(5);
    expect(timeTickStep(500, 60)).toBe(1);
    expect(timeTickStep(Number.NaN, 60)).toBe(100);
  });

  it('wide_time_labels_are_spaced_so_they_never_touch', () => {
    // A 13-point axis font drawn 1.35 times larger: labels about 116 points wide.
    const [slot, label] = [8, 116];
    const step = timeTickStep(slot, label);
    expect(step * slot, String(step)).toBeGreaterThanOrEqual(label + 16);
    // Narrow labels keep the usual spacing.
    expect(timeTickStep(slot, 60)).toBe(13);
    expect(timeTickStep(slot, Number.NaN)).toBe(13);
  });

  // MARK: Window

  it('the_window_without_a_margin_is_the_last_visible_bars', () => {
    const window = visibleWindow(500, 120, 0, 0);
    expect([window.start, window.end]).toEqual([380, 500]);
    expect([window.lead, window.slots]).toEqual([0, 120]);
    expect(windowCount(window)).toBe(120);
  });

  it('a_right_margin_reserves_empty_slots_past_the_newest_bar', () => {
    const window = visibleWindow(500, 120, 0, 10);
    expect([window.start, window.end]).toEqual([380, 500]);
    expect(window.slots, 'the margin is part of the plot').toBe(130);
    // The newest bar sits ten slots in from the right edge.
    const newestSlot = Math.trunc(window.lead) + windowCount(window) - 1;
    expect(window.slots - 1 - newestSlot).toBe(10);
  });

  it('scrolling_back_fills_the_margin_with_later_bars_at_the_same_spacing', () => {
    const atRest = visibleWindow(500, 120, 0, 10);
    const scrolled = visibleWindow(500, 120, 4, 10);
    expect(scrolled.slots, 'bar spacing does not change').toBe(atRest.slots);
    expect(scrolled.end, 'still inside the margin').toBe(500);
    expect(scrolled.start).toBe(376);
    const far = visibleWindow(500, 120, 30, 10);
    expect([far.start, far.end]).toEqual([350, 480]);
    expect(far.slots).toBe(130);
    expect(far.lead).toBe(0);
    expect(windowCount(far), "the margin's slots show real bars now").toBe(130);
  });

  it('a_short_series_sits_at_the_right_of_the_window', () => {
    const window = visibleWindow(30, 120, 0, 0);
    expect([window.start, window.end]).toEqual([0, 30]);
    expect(window.lead).toBe(90);
    const withMargin = visibleWindow(30, 120, 0, 10);
    expect(withMargin.lead, 'the margin is at the right, not the left').toBe(90);
    expect(withMargin.slots).toBe(130);
  });

  it('an_empty_or_overscrolled_series_has_an_empty_window', () => {
    expect(windowCount(visibleWindow(0, 120, 0, 10))).toBe(0);
    expect(windowCount(visibleWindow(10, 120, 500, 10))).toBe(0);
    const window = visibleWindow(10, 0, 0, 0);
    expect(window.slots).toBe(1);
  });

  it('a_fractional_offset_cuts_the_bar_at_each_edge', () => {
    const window = visibleWindow(500, 120, 0.25, 0);
    // 119.75 bars are whole; the first bar's slot lies a quarter outside the plot.
    expect([window.start, window.end]).toEqual([379, 500]);
    expect(Math.abs(window.lead + 0.75), String(window.lead)).toBeLessThan(1e-6);
    const other = visibleWindow(500, 120, 3.5, 0);
    expect([other.start, other.end]).toEqual([376, 497]);
    expect(Math.abs(other.lead + 0.5), String(other.lead)).toBeLessThan(1e-6);
  });

  it('a_whole_offset_cuts_no_bar', () => {
    const window = visibleWindow(500, 120, 7.0000000001, 0);
    expect([window.start, window.end]).toEqual([373, 493]);
    expect(window.lead).toBe(0);
  });

  it('a_negative_offset_leaves_empty_slots_after_the_newest_bar', () => {
    const window = visibleWindow(500, 120, -10, 0);
    expect([window.start, window.end]).toEqual([390, 500]);
    expect(window.lead).toBe(0);
    expect(window.slots, 'the spacing does not change').toBe(120);
    // The newest bar's slot is 11 from the right edge: ten empty slots follow it.
    const newestSlot = window.lead + (windowCount(window) - 1);
    expect(window.slots - 1 - newestSlot).toBe(10);
  });

  it('a_fractional_whitespace_offset_shows_the_newest_bar_between_slots', () => {
    const window = visibleWindow(500, 120, -2.5, 0);
    expect(window.end).toBe(500);
    const newestSlot = window.lead + (windowCount(window) - 1);
    expect(Math.abs(window.slots - 1 - newestSlot - 2.5)).toBeLessThan(1e-5);
  });

  it('a_non_finite_offset_is_the_newest_bars', () => {
    expect(visibleWindow(500, 120, Number.NaN, 0)).toEqual(visibleWindow(500, 120, 0, 0));
  });

  // MARK: Panes

  it('without_panes_the_main_chart_has_everything', () => {
    const split = splitPanes(600, [], null, AXIS);
    expect(split.main).toBe(600);
    expect(split.panes.length === 0 && !split.mainCollapsed).toBe(true);
  });

  it('expanded_panes_share_thirty_percent_and_fill_the_area_exactly', () => {
    const split = splitPanes(600, [spec(1, false), spec(2, false)], null, AXIS);
    expect(split.panes).toEqual([90, 90]);
    expect(split.main).toBe(420);
    const odd = splitPanes(601, [spec(1, false), spec(2, false), spec(3, false)], null, AXIS);
    expect(odd.main + odd.panes.reduce((sum, height) => sum + height, 0)).toBe(601);
  });

  it('a_collapsed_pane_is_its_strip_and_returns_nothing_to_the_others', () => {
    const split = splitPanes(600, [spec(1, true), spec(2, false)], null, AXIS);
    expect(split.panes[0]).toBe(COLLAPSED_PANE_HEIGHT);
    expect(split.panes[1]).toBe(180);
    expect(split.main).toBe(600 - 180 - COLLAPSED_PANE_HEIGHT);
    const all = splitPanes(600, [spec(1, true), spec(2, true)], null, AXIS);
    expect(all.panes).toEqual([COLLAPSED_PANE_HEIGHT, COLLAPSED_PANE_HEIGHT]);
    expect(all.main).toBe(600 - 2 * COLLAPSED_PANE_HEIGHT);
  });

  it('a_maximized_pane_takes_everything_but_the_strips_and_the_time_axis', () => {
    const panes = [spec(1, false), spec(2, false), spec(3, true)];
    const split = splitPanes(600, panes, 2, AXIS);
    expect(split.mainCollapsed).toBe(true);
    expect(split.main).toBe(AXIS);
    expect(split.panes[0]).toBe(COLLAPSED_PANE_HEIGHT);
    expect(split.panes[2]).toBe(COLLAPSED_PANE_HEIGHT);
    expect(split.panes[1]).toBe(600 - AXIS - 2 * COLLAPSED_PANE_HEIGHT);
    expect(split.main + split.panes.reduce((sum, height) => sum + height, 0)).toBe(600);
  });

  it('maximizing_a_pane_that_is_gone_or_too_tall_for_the_chart_changes_nothing', () => {
    const panes = [spec(1, false)];
    const gone = splitPanes(600, panes, 9, AXIS);
    expect(gone.mainCollapsed).toBe(false);
    const tiny = splitPanes(70, panes, 1, AXIS);
    expect(tiny.mainCollapsed, 'no room to maximize into').toBe(false);
  });

  it('a_short_chart_keeps_its_main_area_before_its_panes', () => {
    const split = splitPanes(150, [spec(1, false), spec(2, false)], null, AXIS);
    expect(split.main, JSON.stringify(split)).toBeGreaterThanOrEqual(60);
    expect(split.panes.every((height) => height >= 0)).toBe(true);
    const sum = split.main + split.panes.reduce((total, height) => total + height, 0);
    expect(Math.abs(sum - 150)).toBeLessThan(0.001);
    const zero = splitPanes(0, [spec(1, false)], null, AXIS);
    expect(zero.main >= 0 && zero.panes.every((height) => height >= 0)).toBe(true);
    const nan = splitPanes(Number.NaN, [spec(1, false)], null, AXIS);
    expect(Number.isFinite(nan.main)).toBe(true);
  });

  it('a_scale_with_room_for_two_labels_always_gets_at_least_two', () => {
    // 14..86 at two labels: the step 50 alone would leave only 50.
    const ticks = priceTicks(14, 86, false, 2);
    expect(ticks.length, JSON.stringify(ticks)).toBeGreaterThanOrEqual(2);
    expect(ticks.every((tick) => tick >= 14 && tick <= 86)).toBe(true);
    // One label's worth of room stays one.
    expect(priceTicks(14, 86, false, 1).length).toBeLessThanOrEqual(1);
  });
});

describe('canvas properties', () => {
  it('a window holds only bars of the series, and cuts a shown first bar by less than a slot', () => {
    fc.assert(
      fc.property(
        fc.nat(5000),
        fc.nat(3000),
        fc.double({ min: -5000, max: 10_000, noNaN: true }),
        fc.nat(300),
        (length, visible, rightOffset, reserved) => {
          const window = visibleWindow(length, visible, rightOffset, reserved);
          expect(window.slots).toBe(Math.max(visible + reserved, 1));
          expect(0 <= window.start && window.start <= window.end).toBe(true);
          expect(window.end).toBeLessThanOrEqual(length);
          expect(windowCount(window)).toBeLessThanOrEqual(window.slots + 1);
          if (window.start > 0 && windowCount(window) > 0) {
            expect(window.lead).toBeGreaterThan(-1);
            expect(window.lead).toBeLessThanOrEqual(0);
          }
        },
      ),
    );
  });

  it('price ticks lie inside the scale and ascend', () => {
    fc.assert(
      fc.property(
        // Prices, not subnormals: halving a step there underflows to a tick of 0, in DegenView too.
        fc
          .double({ min: -1e12, max: 1e12, noNaN: true })
          .filter((value) => value === 0 || Math.abs(value) >= 1e-200),
        // A span the scale can hold: at least a billionth of the price (`MIN_RELATIVE_SPAN`).
        fc.double({ min: 1e-9, max: 1e6, noNaN: true }),
        fc.boolean(),
        fc.integer({ min: 1, max: 60 }),
        (minimum, relative, logarithmic, maxCount) => {
          const maximum = minimum + Math.max(Math.abs(minimum), 1e-6) * relative;
          const ticks = priceTicks(minimum, maximum, logarithmic, maxCount);
          expect(ticks.every((tick) => tick >= minimum && tick <= maximum)).toBe(true);
          expect(ticks.slice(1).every((tick, index) => tick > (ticks[index] ?? tick))).toBe(true);
          expect(ticks.length).toBeLessThanOrEqual(41);
        },
      ),
    );
  });

  it('panes take their share and the main chart the rest, at any usual height', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 200, max: 2000 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }),
        fc.option(fc.nat(7)),
        (height, collapsed, maximized) => {
          const panes = collapsed.map((isCollapsed, id) => spec(id, isCollapsed));
          const split = splitPanes(height, panes, maximized, AXIS);
          expect(split.panes.length).toBe(panes.length);
          expect(split.panes.every((pane) => pane >= 0) && split.main >= 0).toBe(true);
          expect(split.main + split.panes.reduce((sum, pane) => sum + pane, 0)).toBe(height);
          if (split.mainCollapsed) {
            return;
          }
          // The expanded panes take 30 % between them, less what the main chart's 90 pt needs.
          const strips = collapsed.filter(Boolean).length * COLLAPSED_PANE_HEIGHT;
          const share = Math.min(Math.round(height * 0.3), Math.max(height - 90 - strips, 0));
          const expanded = split.panes.filter((_, index) => !collapsed[index]);
          const taken = expanded.reduce((sum, pane) => sum + pane, 0);
          expect(taken).toBe(expanded.length === 0 ? 0 : share);
          expect(split.panes.filter((_, index) => collapsed[index])).toEqual(
            collapsed.filter(Boolean).map(() => COLLAPSED_PANE_HEIGHT),
          );
        },
      ),
    );
  });
});
