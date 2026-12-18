// Ported from DegenView src/ui/chart/card/navigation_tests.rs (GPL-3.0-only).
// Navigation through pointer events: that a drag follows the pointer, that each part of the chart
// answers its own gesture, and that moving the view never edits a drawing or the data. The touch
// rows of the gesture table are in `touch.test.ts`.
import {
  type ChartViewport,
  DEFAULT_HORIZONTAL,
  DEFAULT_VIEWPORT,
  followsLatest,
  isAutoscale,
  isDefaultVertical,
  isValidRange,
  offsetLimits,
} from '@md/core/chart/viewport';
import type { DrawingId } from '@md/protocol/drawing';
import { DEFAULT_VISIBLE_BARS, MIN_VISIBLE_BARS } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { CURSOR_MODES, type CursorMode, cursorCaps, ZOOM_IN } from '../api/index.ts';
import { HOUR } from '../engine/testing.ts';
import { close, FakePort, plus, Rig } from './testing.ts';

function viewAt(
  rig: Rig,
  view: Partial<ChartViewport['horizontal']>,
  vertical?: Partial<ChartViewport['vertical']>,
): void {
  const now = rig.engine.viewport;
  rig.engine.moveViewport(
    {
      horizontal: { ...now.horizontal, ...view },
      vertical: { ...now.vertical, ...vertical },
    },
    'api',
  );
  rig.paint();
}

/** One more hourly bar after bar `index - 1`. */
function barAtHour(index: number): Float64Array {
  const close = 100 + Math.sin(index * 0.7) * 20 + index * 0.5;
  return new Float64Array([
    index * HOUR,
    (index + 1) * HOUR - 1,
    close - 1,
    close + 2,
    close - 3,
    close,
    1,
  ]);
}

it('dragging_right_reveals_older_bars_following_the_pointer_exactly', () => {
  const rig = new Rig();
  rig.drag(rig.inPlot(), 100, 0);
  const slot = rig.slotWidth();
  expect(close(rig.offset(), 100 / slot), `${rig.offset()} bars for 100 points of ${slot}`).toBe(
    true,
  );
  expect(rig.offset() % 1, 'a fraction of a bar is kept').not.toBe(0);
  expect(isAutoscale(rig.engine.viewport.vertical)).toBe(true);
});

it('dragging_left_moves_toward_newer_bars_and_then_into_empty_space', () => {
  const rig = new Rig();
  viewAt(rig, { rightOffset: 50 });
  const from = rig.inPlot();
  rig.drag(from, -100, 0);
  expect(close(rig.offset(), 50 - 100 / rig.slotWidth())).toBe(true);

  viewAt(rig, { rightOffset: 0 });
  rig.drag(from, -150, 0);
  expect(rig.offset(), 'past the newest bar').toBeLessThan(0);
  expect(followsLatest(rig.engine.viewport.horizontal)).toBe(false);
});

it('whitespace_past_the_newest_bar_is_bounded', () => {
  const rig = new Rig();
  const from = { x: 500, y: 180 };
  for (let drag = 0; drag < 6; drag += 1) rig.drag(from, -480, 0);
  expect(close(rig.offset(), -(DEFAULT_VISIBLE_BARS - MIN_VISIBLE_BARS))).toBe(true);
});

it('a_drag_has_no_dead_zone_and_no_jump_on_release', () => {
  const rig = new Rig();
  const from = rig.inPlot();
  rig.press(from);
  rig.dragTo(from, plus(from, 40, 0));
  const held = rig.offset();
  rig.release(plus(from, 40, 0));
  expect(rig.offset(), 'nothing moves on release').toBe(held);
  expect(close(held, 40 / rig.slotWidth()), 'the whole 40 points count').toBe(true);
});

it('a_vertical_drag_moves_the_prices_and_turns_autoscale_off', () => {
  const rig = new Rig();
  const before = rig.range();
  rig.drag(rig.inPlot(), 0, 60);
  expect(isAutoscale(rig.engine.viewport.vertical)).toBe(false);
  const after = rig.range();
  expect(after[0]).toBeGreaterThan(before[0]);
  expect(after[1]).toBeGreaterThan(before[1]);
  expect(close(after[1] - after[0], before[1] - before[0]), 'the span is kept').toBe(true);
  // The range stays where it was put as more frames pass and the data does not move.
  rig.advance(100);
  expect(rig.range()[0]).toBe(after[0]);
});

it('a_horizontal_drag_leaves_autoscale_on', () => {
  const rig = new Rig();
  const from = rig.inPlot();
  rig.press(from);
  rig.dragTo(from, plus(from, 120, 2));
  rig.release(plus(from, 120, 2));
  expect(isAutoscale(rig.engine.viewport.vertical)).toBe(true);
  expect(rig.offset()).toBeGreaterThan(0);
});

it('a_diagonal_drag_moves_both_ways', () => {
  const rig = new Rig();
  rig.drag(rig.inPlot(), -60, -50);
  expect(rig.offset()).toBeLessThan(0);
  expect(isAutoscale(rig.engine.viewport.vertical)).toBe(false);
});

it('the_price_axis_stretches_the_scale_and_never_pans_the_time', () => {
  const rig = new Rig();
  rig.drag(rig.onPriceAxis(), -40, -60);
  expect(rig.engine.viewport.vertical.zoom, 'dragging up zooms in').toBeGreaterThan(1);
  expect(rig.offset(), 'an axis drag does not pan sideways').toBe(0);
});

it('the_time_axis_stretches_the_bars_and_leaves_the_prices', () => {
  const rig = new Rig();
  rig.drag(rig.onTimeAxis(), 80, 30);
  expect(rig.visible()).toBeLessThan(DEFAULT_VISIBLE_BARS);
  expect(isDefaultVertical(rig.engine.viewport.vertical)).toBe(true);
  expect(rig.offset()).toBe(0);
});

it('double_clicking_the_price_axis_restores_autoscale', () => {
  const rig = new Rig();
  viewAt(rig, { rightOffset: 9 }, { zoom: 3, manual: { minimum: 10, maximum: 20 } });
  const at = rig.onPriceAxis();
  rig.send('move', at);
  for (let click = 0; click < 2; click += 1) {
    rig.send('down', at);
    rig.send('up', at);
  }
  expect(isDefaultVertical(rig.engine.viewport.vertical)).toBe(true);
  expect(rig.offset(), 'the time position stays').toBe(9);
});

it('double_clicking_the_time_axis_returns_to_the_newest_bars', () => {
  const rig = new Rig();
  viewAt(rig, { rightOffset: 90, visible: 40 }, { zoom: 2 });
  const at = rig.onTimeAxis();
  rig.send('move', at);
  for (let click = 0; click < 2; click += 1) {
    rig.send('down', at);
    rig.send('up', at);
  }
  expect(rig.engine.viewport.horizontal).toEqual(DEFAULT_HORIZONTAL);
  expect(rig.engine.viewport.vertical.zoom, 'prices stay').toBe(2);
});

it('escape_puts_the_chart_back_where_the_press_found_it', () => {
  const rig = new Rig();
  viewAt(rig, { rightOffset: 12 });
  const from = rig.inPlot();
  rig.press(from);
  rig.dragTo(from, plus(from, 90, 70));
  expect(rig.offset()).toBeGreaterThan(12);
  expect(rig.key('Escape'), 'the Escape is spent').toBe(true);
  expect(rig.offset()).toBe(12);
  expect(isAutoscale(rig.engine.viewport.vertical)).toBe(true);
  // The rest of the drag does nothing.
  rig.dragTo(plus(from, 90, 70), plus(from, 150, 70));
  expect(rig.offset()).toBe(12);
  rig.release(plus(from, 150, 70));
  expect(rig.cursor(), 'no gesture is left').toBe('crosshair');
});

it('a_drag_released_outside_the_chart_ends', () => {
  const rig = new Rig();
  const from = rig.inPlot();
  const outside = { x: 860, y: from.y };
  rig.press(from);
  rig.dragTo(from, outside);
  rig.release(outside);
  const held = rig.offset();
  rig.send('move', from);
  expect(rig.offset(), 'no stuck drag follows the pointer back').toBe(held);
});

it('a_click_without_movement_changes_nothing', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.press(at);
  rig.release(at);
  expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
});

// MARK: The wheel and the trackpad

/** A notch of the wheel away from the user, as Chrome reports it. */
const NOTCH = 100;

it('the_wheel_zooms_and_a_sideways_swipe_scrolls', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.send('move', at);
  rig.wheel(at, 0, -NOTCH);
  expect(rig.visible()).not.toBe(DEFAULT_VISIBLE_BARS);
  const visible = rig.visible();
  // Two fingers swiped right: the content moves right, which a browser reports as a negative x.
  rig.wheel(at, -60, -3);
  expect(rig.offset(), 'swiping right shows older bars').toBeGreaterThan(0);
  expect(rig.visible()).toBe(visible);
});

/** A rig scrolled back into history, with the pointer `fraction` of the way across the plot. */
function rigPointingAt(fraction: number): { rig: Rig; at: { x: number; y: number } } {
  const rig = new Rig();
  viewAt(rig, { rightOffset: 120 });
  const { plot } = rig.frame();
  const at = { x: plot.x + plot.width * fraction, y: rig.inPlot().y };
  rig.send('move', at);
  return { rig, at };
}

type Zoom = (rig: Rig, at: { x: number; y: number }) => void;
const wheelIn: Zoom = (rig, at) => rig.wheel(at, 0, -1.5 * NOTCH);
const wheelOut: Zoom = (rig, at) => rig.wheel(at, 0, 1.5 * NOTCH);
const commandWheel: Zoom = (rig, at) => rig.wheel(at, 0, -60, true);
const pinch: Zoom = (rig, at) => rig.interaction.trackpadPinch(at.x, at.y, 1, 1.5);

it('the_plain_wheel_zooms_about_the_right_edge', () => {
  for (const [name, zoom] of [
    ['in', wheelIn],
    ['out', wheelOut],
  ] as const) {
    for (const fraction of [0.1, 0.5, 0.9]) {
      const { rig, at } = rigPointingAt(fraction);
      const { plot } = rig.frame();
      const visible = rig.visible();
      const edge = plot.x + plot.width;
      const before = rig.barAt(edge);
      zoom(rig, at);
      expect(rig.visible(), `wheel ${name} zooms`).not.toBe(visible);
      expect(Math.abs(rig.barAt(edge) - before), `wheel ${name} at ${fraction}`).toBeLessThan(0.05);
      expect(close(rig.offset(), 120), 'the offset is left alone').toBe(true);
    }
  }
});

it('ctrl_wheel_and_a_pinch_zoom_about_the_pointer', () => {
  for (const [name, zoom] of [
    ['ctrl wheel', commandWheel],
    ['pinch', pinch],
  ] as const) {
    for (const fraction of [0.1, 0.5, 0.9]) {
      const { rig, at } = rigPointingAt(fraction);
      const visible = rig.visible();
      const before = rig.barAt(at.x);
      zoom(rig, at);
      expect(rig.visible(), `${name} zooms`).not.toBe(visible);
      const after = rig.barAt(at.x);
      expect(
        Math.abs(after - before),
        `${name} at ${fraction}: ${before} to ${after}`,
      ).toBeLessThan(0.05);
    }
  }
});

it('the_wheel_over_the_price_axis_stretches_the_prices_as_dragging_it_does', () => {
  for (const [name, zoom] of [
    ['wheel', wheelIn],
    ['ctrl wheel', commandWheel],
    ['pinch', pinch],
  ] as const) {
    const rig = new Rig();
    const at = rig.onPriceAxis();
    rig.send('move', at);
    const before = rig.engine.viewport;
    zoom(rig, at);
    const after = rig.engine.viewport;
    expect(after.vertical.zoom, `${name} makes the candles taller`).toBeGreaterThan(1);
    expect(after.horizontal, `${name} leaves the time alone`).toEqual(before.horizontal);
  }

  const rig = new Rig();
  const at = rig.onPriceAxis();
  rig.send('move', at);
  wheelOut(rig, at);
  expect(rig.engine.viewport.vertical.zoom, 'wheeling out shrinks them').toBeLessThan(1);

  // A drag of the same axis in the same direction does the same.
  const dragged = new Rig();
  dragged.drag(dragged.onPriceAxis(), 0, -50);
  expect(dragged.engine.viewport.vertical.zoom).toBeGreaterThan(1);
});

it('the_wheel_over_the_price_axis_stretches_a_manual_range_about_its_centre', () => {
  const rig = new Rig();
  viewAt(rig, {}, { manual: { minimum: 100, maximum: 200 } });
  const at = rig.onPriceAxis();
  rig.send('move', at);
  wheelIn(rig, at);
  const range = rig.engine.viewport.vertical.manual;
  expect(range, 'still manual').not.toBeNull();
  if (range === null) return;
  expect(range.maximum - range.minimum, 'a narrower range').toBeLessThan(100);
  expect(close((range.minimum + range.maximum) / 2, 150), 'same centre').toBe(true);
});

it('a_pinch_spreading_the_fingers_shows_fewer_bars', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.send('move', at);
  rig.interaction.trackpadPinch(at.x, at.y, 1, 1.25);
  const narrowed = rig.visible();
  expect(narrowed).toBeLessThan(DEFAULT_VISIBLE_BARS);
  rig.interaction.trackpadPinch(at.x, at.y, 1.25, 1);
  expect(rig.visible()).toBeGreaterThan(narrowed);
});

it('a_slow_scroll_adds_up_instead_of_rounding_away', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.send('move', at);
  // Two pixels an event is under half a bar of 120: only the sum of many events shows.
  for (let event = 0; event < 40; event += 1) rig.wheel(at, 0, -2);
  expect(rig.visible()).toBeLessThan(DEFAULT_VISIBLE_BARS - 10);
});

it('the_crosshair_names_what_is_under_a_still_pointer_after_the_view_moves', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.send('move', at);
  const before = rig.events('crosshairMoved').at(-1)?.position;
  rig.wheel(at, 0, -NOTCH, true);
  const after = rig.events('crosshairMoved').at(-1)?.position;
  expect(before?.barIndex).toBe(Math.floor(rig.barAt(at.x) + 0.5));
  expect(after?.time, 'a zoom about the pointer keeps the time under it').toBeCloseTo(
    before?.time ?? 0,
    -3,
  );
  rig.wheel(at, -200, 0);
  const scrolled = rig.events('crosshairMoved').at(-1)?.position;
  expect(scrolled?.barIndex, 'a swipe brings older bars under it').toBeLessThan(
    after?.barIndex ?? 0,
  );
  rig.send('leave', { x: 900, y: 180 }, { button: null });
  expect(rig.events('crosshairMoved').at(-1)?.position, 'gone with the pointer').toBeNull();
});

it('a_pinch_is_ignored_off_the_chart', () => {
  const rig = new Rig();
  rig.interaction.trackpadPinch(-50, -50, 1, 1.5);
  rig.wheel({ x: -50, y: -50 }, 0, -60, true);
  expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
});

// MARK: Drawings and data

/** A drawing whose handle sits at `handle`, taken by a press within 8 px of it. */
function withHandle(handle: { x: number; y: number }, locked = false): FakePort {
  const port = new FakePort();
  const id = 'line-7' as DrawingId;
  const near = (x: number, y: number) => Math.hypot(x - handle.x, y - handle.y) <= 8;
  port.claims = (event) => (!locked && near(event.x, event.y) ? id : null);
  port.finds = (event) => (near(event.x, event.y) ? id : null);
  return port;
}

it('panning_never_rewrites_a_drawing_or_makes_an_undo_step', () => {
  const port = withHandle({ x: 600, y: 60 });
  const rig = new Rig({ port });
  const from = { x: 120, y: 60 };
  rig.drag(from, 150, 90);
  rig.drag(from, -210, -40);
  rig.drag(rig.onPriceAxis(), 0, -50);
  expect(rig.offset()).not.toBe(0);
  expect(rig.events('drawingCommands'), 'no drawing command, so no undo entry').toEqual([]);
});

it('a_bar_moves_with_the_pointer_on_screen', () => {
  const rig = new Rig();
  const first = rig.xOf(380);
  rig.drag({ x: 120, y: 60 }, -80, 0);
  const moved = rig.xOf(380);
  expect(close(moved - first, -80), `the bar followed the pointer: ${first} to ${moved}`).toBe(
    true,
  );
});

it('a_drag_that_takes_a_drawing_handle_edits_it_and_does_not_pan', () => {
  const handle = { x: 400, y: 120 };
  const rig = new Rig({ port: withHandle(handle) });
  rig.drag(handle, -40, 25);
  expect(rig.engine.viewport, 'the view stayed').toEqual(DEFAULT_VIEWPORT);
  expect(rig.events('drawingCommands').length, 'the drawing was edited').toBeGreaterThan(0);
});

it('a_drag_over_a_locked_drawing_pans_the_chart', () => {
  const handle = { x: 400, y: 120 };
  const rig = new Rig({ port: withHandle(handle, true) });
  rig.drag(handle, -90, 0);
  expect(rig.offset(), 'a locked drawing does not hold the chart').toBeLessThan(0);
  expect(rig.events('drawingCommands'), 'and is not edited').toEqual([]);
});

it('a_drawing_tool_draws_and_never_pans', () => {
  const rig = new Rig({ port: new FakePort() });
  rig.engine.armTool('trend_line');
  rig.drag(rig.inPlot(), -120, 40);
  expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
  expect(rig.events('drawingCommands').length, 'the line was committed').toBeGreaterThan(0);
  expect(rig.events('toolFinished')).toEqual([{ tool: 'trend_line' }]);
});

it('a_click_the_drawing_layer_did_not_claim_is_still_its_click_and_a_pan_is_not', () => {
  const port = new FakePort();
  const rig = new Rig({ port });
  const at = rig.inPlot();
  rig.press(at);
  rig.release(at);
  expect(
    port.events.map((event) => event.phase),
    'the click reaches the layer',
  ).toEqual(['move', 'down', 'up']);
  port.events.length = 0;
  rig.drag(at, 90, 0);
  expect(rig.offset()).toBeGreaterThan(0);
  expect(
    port.events.map((event) => event.phase),
    'a pan ends as the chart owns it',
  ).toEqual(['move', 'down']);
  // Held for the values, the press is the tooltip's.
  port.events.length = 0;
  rig.press(at);
  rig.advance(600);
  rig.release(at);
  expect(port.events.map((event) => event.phase)).toEqual(['move', 'down']);
});

it('a_new_bar_during_a_drag_does_not_make_the_chart_jump', () => {
  const rig = new Rig();
  viewAt(rig, { rightOffset: 20 });
  const from = rig.inPlot();
  const to = plus(from, 60, 0);
  rig.press(from);
  rig.dragTo(from, to);
  const before = rig.offset();
  rig.engine.spliceBars(400, barAtHour(400));
  rig.send('move', to);
  expect(rig.offset()).toBe(before + 1);
  rig.release(to);
});

// MARK: Cursors

it('the_cursor_is_a_crosshair_over_the_plot_and_a_hand_while_dragging', () => {
  const rig = new Rig();
  const from = rig.inPlot();
  rig.send('move', from);
  expect(rig.cursor()).toBe('crosshair');
  rig.press(from);
  rig.dragTo(from, plus(from, 60, 0));
  expect(rig.cursor()).toBe('grabbing');
  rig.release(plus(from, 60, 0));
  expect(rig.cursor()).toBe('crosshair');
});

it('each_cursor_shows_its_own_pointer_over_the_plot_and_the_axes_keep_theirs', () => {
  for (const [mode, overPlot] of [
    ['cross', 'crosshair'],
    ['dot', 'none'],
    ['arrow', 'default'],
  ] as const) {
    const rig = new Rig();
    rig.engine.setCursor(mode);
    rig.send('move', rig.inPlot());
    expect(rig.cursor(), `${mode} over the plot`).toBe(overPlot);
    rig.send('move', rig.onPriceAxis());
    expect(rig.cursor(), mode).toBe('ns-resize');
    rig.send('move', rig.onTimeAxis());
    expect(rig.cursor(), mode).toBe('ew-resize');
  }
});

it('every_cursor_that_leaves_the_drag_alone_pans_with_it', () => {
  for (const mode of CURSOR_MODES.filter((each) => cursorCaps(each).pans)) {
    const rig = new Rig();
    rig.engine.setCursor(mode);
    rig.drag(rig.inPlot(), 100, 0);
    expect(rig.offset(), `${mode} pans`).toBeGreaterThan(0);
    expect(isAutoscale(rig.engine.viewport.vertical), `${mode} left the price scale alone`).toBe(
      true,
    );
  }
});

it('the_eraser_holds_the_drag_so_the_chart_never_pans_but_the_axes_and_wheel_still_work', () => {
  const rig = new Rig();
  rig.engine.setCursor('eraser');
  const from = rig.inPlot();
  rig.drag(from, 120, 0);
  expect(rig.offset(), 'no pan under the Eraser').toBe(0);
  expect(rig.cursor()).toBe('crosshair');
  // The price axis still stretches the scale and the wheel still zooms.
  rig.drag(rig.onPriceAxis(), -40, -60);
  expect(rig.engine.viewport.vertical.zoom, 'the price axis answers').toBeGreaterThan(1);
  const before = rig.visible();
  rig.send('move', from);
  rig.wheel(from, 0, -1.5 * NOTCH);
  expect(rig.visible(), 'the wheel zooms').not.toBe(before);
});

it('demonstration_leaves_the_drawings_alone_and_the_axes_working', () => {
  const port = withHandle({ x: 400, y: 120 }, true);
  const rig = new Rig({ port });
  rig.engine.setCursor('demonstration');
  rig.drag(rig.inPlot(), 120, 0);
  expect(rig.offset(), 'a drag demonstrates, it does not pan').toBe(0);
  rig.drag(rig.onPriceAxis(), -40, -60);
  expect(rig.engine.viewport.vertical.zoom, 'the price axis answers').toBeGreaterThan(1);
  expect(rig.events('drawingCommands')).toEqual([]);
});

// MARK: The values tooltip

it('once_the_values_tooltip_shows_the_press_is_its_and_the_chart_does_not_pan', () => {
  const rig = new Rig();
  const from = rig.inPlot();
  rig.press(from);
  rig.advance(600);
  expect(rig.frame().pointer?.holding).toBe(true);
  rig.dragTo(from, plus(from, 120, 0));
  expect(rig.offset(), 'held for the tooltip, not panned').toBe(0);
  expect(rig.frame().pointer?.x, 'the tooltip follows the pointer').toBe(from.x + 120);
  rig.release(plus(from, 120, 0));
  expect(rig.frame().pointer?.holding).toBe(false);
  // The next press, moved at once, is an ordinary pan.
  rig.drag(from, 100, 0);
  expect(rig.offset()).toBeGreaterThan(0);
});

it('a_long_touch_is_only_the_tooltips_while_the_tooltip_has_the_press', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.press(at, { kind: 'touch' });
  expect(rig.frame().pointer, 'still waiting for the hold').toBeNull();
  rig.advance(600);
  expect(rig.frame().pointer?.holding, 'the tooltip has the press').toBe(true);
  rig.advance(600);
  expect(rig.events('contextMenu'), 'the long touch is the tooltip’s, not the menu’s').toEqual([]);
  rig.release(at, { kind: 'touch' });
  expect(rig.frame().pointer, 'and the next press starts from nothing').toBeNull();
});

it('a_press_the_tooltip_never_took_keeps_its_long_touch_menu', () => {
  // On a drawing the press is the drawing's, so there is no tooltip and the menu is not taken.
  const handle = { x: 300, y: 180 };
  const port = withHandle(handle);
  const rig = new Rig({ port });
  rig.press(handle, { kind: 'touch' });
  rig.advance(900);
  expect(rig.frame().pointer).toBeNull();
  expect(
    rig.events('contextMenu').map((menu) => menu.target),
    'a drawing keeps its long-touch menu',
  ).toEqual([{ kind: 'drawing', id: 'line-7' }]);
  expect(port.busy, 'the drawing gave its drag up for the menu').toBe(false);
  rig.release(handle, { kind: 'touch' });

  // The option off, and the cursors that use the press themselves.
  for (const [on, mode] of [
    [false, 'cross'],
    [true, 'demonstration'],
    [true, 'eraser'],
  ] as const satisfies readonly (readonly [boolean, CursorMode])[]) {
    const rig = new Rig();
    rig.engine.setDrawingPrefs({ ...rig.frame().drawings.prefs, valuesTooltip: on });
    rig.engine.setCursor(mode);
    const at = rig.inPlot();
    rig.press(at, { kind: 'touch' });
    rig.advance(900);
    expect(rig.frame().pointer, `${mode} with the option ${on}`).toBeNull();
    expect(rig.events('contextMenu').length, `${mode} with the option ${on}`).toBe(1);
  }
});

it('an_armed_drawing_tool_never_has_its_press_taken_by_the_tooltip', () => {
  const rig = new Rig({ port: new FakePort() });
  rig.engine.armTool('trend_line');
  const from = rig.inPlot();
  const to = plus(from, 120, 40);
  rig.press(from);
  // Held still well past the long press, then dragged: the drag draws the line.
  rig.advance(600);
  expect(rig.frame().pointer?.holding, 'a tool is armed: no tooltip').toBe(false);
  rig.dragTo(from, to);
  rig.release(to);
  expect(rig.events('drawingCommands').length, 'the drag placed its line').toBeGreaterThanOrEqual(
    1,
  );
});

it('a_cursor_change_moves_nothing_on_the_chart', () => {
  const rig = new Rig();
  viewAt(rig, { rightOffset: 37.5 });
  const [offset, range] = [rig.offset(), rig.range()];
  for (const mode of CURSOR_MODES) {
    rig.engine.setCursor(mode);
    rig.paint();
    expect(rig.offset(), `${mode} kept the view`).toBe(offset);
    expect(rig.range(), `${mode} kept the price range`).toEqual(range);
  }
});

// MARK: Zoom In

describe('zoom_in', () => {
  function armed(): Rig {
    const rig = new Rig();
    rig.engine.armTool(ZOOM_IN);
    rig.paint();
    return rig;
  }

  const priceAt = (rig: Rig, y: number) => rig.frame().projection.priceAt(y);

  it('a_drag_zooms_both_axes_to_the_rectangle', () => {
    const rig = armed();
    const from = rig.inPlot();
    const to = plus(from, 200, 120);
    const [first, last] = [rig.barAt(from.x), rig.barAt(to.x)];
    const [top, bottom] = [priceAt(rig, from.y), priceAt(rig, to.y)];
    const before = rig.visible();
    rig.press(from);
    rig.dragTo(from, to);
    rig.release(to);
    expect(rig.events('toolFinished'), 'the app is told to put the tool down').toEqual([
      { tool: ZOOM_IN },
    ]);
    expect(rig.visible()).toBeLessThan(before);
    const { plot, window } = rig.frame();
    // The bars under the rectangle's sides are now at the plot's sides, within half a bar.
    const left = plot.x + window.slotWidth * (first - window.start + 0.5 + window.lead);
    expect(Math.abs(left - plot.x), `left ${left}`).toBeLessThanOrEqual(window.slotWidth * 1.01);
    const rightBar = rig.barAt(plot.x + plot.width);
    expect(Math.abs(rightBar - last), `right ${rightBar} vs ${last}`).toBeLessThanOrEqual(1.01);
    // The price range is the rectangle's, and autoscale is off.
    const [low, high] = rig.range();
    expect(close(high, top), `top ${high} vs ${top}`).toBe(true);
    expect(close(low, bottom), `bottom ${low} vs ${bottom}`).toBe(true);
    expect(isAutoscale(rig.engine.viewport.vertical)).toBe(false);
    expect(rig.events('drawingCommands'), 'no drawing, no undo step').toEqual([]);
    expect(rig.events('viewportChanged').at(-1)?.cause, 'a user move: linked charts follow').toBe(
      'user',
    );
  });

  it('every_drag_direction_gives_the_same_view', () => {
    const views: [number, number, [number, number]][] = [];
    for (const [sx, sy] of [
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ] as const) {
      const rig = armed();
      const centre = rig.inPlot();
      const [a, b] = [plus(centre, -90 * sx, -60 * sy), plus(centre, 90 * sx, 60 * sy)];
      rig.press(a);
      rig.dragTo(a, b);
      rig.release(b);
      expect(rig.events('toolFinished').length).toBe(1);
      views.push([rig.visible(), rig.offset(), rig.range()]);
    }
    const [firstView] = views;
    if (firstView === undefined) throw new Error('no view');
    for (const view of views.slice(1)) {
      expect(view[0]).toBe(firstView[0]);
      expect(close(view[1], firstView[1]), `${view[1]} vs ${firstView[1]}`).toBe(true);
      expect(close(view[2][0], firstView[2][0]) && close(view[2][1], firstView[2][1])).toBe(true);
    }
  });

  it('the_pointer_shows_the_zoom_cursor_over_the_plot_only', () => {
    const rig = armed();
    rig.send('move', rig.inPlot());
    expect(rig.cursor()).toBe('zoom-in');
    rig.send('move', rig.onPriceAxis());
    expect(rig.cursor()).toBe('ns-resize');
    // Not armed: the usual crosshair.
    const plain = new Rig();
    plain.send('move', plain.inPlot());
    expect(plain.cursor()).not.toBe('zoom-in');
  });

  it('a_drag_never_pans_and_leaves_drawings_alone', () => {
    const handle = { x: 340, y: 150 };
    const port = withHandle(handle);
    const rig = new Rig({ port });
    rig.engine.armTool(ZOOM_IN);
    // Start the rectangle on the drawing itself.
    rig.drag(handle, -120, 80);
    expect(
      port.events.filter((event) => event.phase === 'down'),
      'the drawing layer never saw it',
    ).toEqual([]);
    expect(rig.events('drawingCommands')).toEqual([]);
    expect(
      rig.events('toolFinished').length,
      'it zoomed instead of moving the line or panning',
    ).toBe(1);
  });

  it('an_unarmed_drag_still_pans', () => {
    const rig = new Rig();
    rig.drag(rig.inPlot(), 100, 0);
    expect(rig.offset()).toBeGreaterThan(1);
    expect(rig.events('toolFinished')).toEqual([]);
  });

  it('escape_cancels_the_rectangle_and_the_release_does_nothing', () => {
    const rig = armed();
    const [from, to] = [rig.inPlot(), plus(rig.inPlot(), 180, 100)];
    rig.press(from);
    rig.dragTo(from, to);
    expect(rig.key('Escape'), 'the first Escape is spent on the rectangle').toBe(true);
    expect(rig.interaction.zoomSelection(rig.frame()), 'the rectangle is gone').toBeNull();
    rig.dragTo(to, plus(to, 20, 20));
    rig.release(to);
    expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    expect(rig.events('toolFinished')).toEqual([]);
    // Idle, an Escape is not the chart's: the app puts the tool down with it.
    expect(rig.key('Escape')).toBe(false);
  });

  it('a_second_button_cancels_the_rectangle', () => {
    const rig = armed();
    const [from, to] = [rig.inPlot(), plus(rig.inPlot(), 180, 100)];
    rig.press(from);
    rig.dragTo(from, to);
    rig.send('down', to, { button: 'secondary' });
    rig.release(to);
    expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    expect(rig.events('toolFinished')).toEqual([]);
    expect(rig.events('contextMenu'), 'the second button was spent on the rectangle').toEqual([]);
  });

  it('losing_the_window_or_the_tool_drops_the_rectangle', () => {
    for (const how of ['blur', 'disarm'] as const) {
      const rig = armed();
      const [from, to] = [rig.inPlot(), plus(rig.inPlot(), 180, 100)];
      rig.press(from);
      rig.dragTo(from, to);
      expect(rig.interaction.zoomSelection(rig.frame())).not.toBeNull();
      if (how === 'blur') rig.interaction.blur();
      else rig.engine.armTool(null);
      expect(rig.interaction.zoomSelection(rig.frame()), how).toBeNull();
      rig.release(to);
      expect(rig.engine.viewport, how).toEqual(DEFAULT_VIEWPORT);
      expect(rig.events('toolFinished'), how).toEqual([]);
    }
  });

  it('a_tiny_drag_zooms_nothing_and_leaves_the_tool_armed', () => {
    const rig = armed();
    const from = rig.inPlot();
    // Past the click distance, under the minimum selection.
    rig.drag(from, 7, 7);
    expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    expect(rig.events('toolFinished')).toEqual([]);
    expect(rig.frame().drawings.armed).toBe(ZOOM_IN);
    // A plain click does nothing either.
    rig.press(from);
    rig.release(from);
    expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
  });

  it('a_flat_rectangle_zooms_time_only', () => {
    const rig = armed();
    const before = rig.visible();
    rig.drag(rig.inPlot(), 200, 3);
    expect(rig.events('toolFinished').length).toBe(1);
    expect(rig.visible()).toBeLessThan(before);
    expect(isAutoscale(rig.engine.viewport.vertical), 'the price axis is left alone').toBe(true);
  });

  it('a_zoom_into_old_history_stays_in_old_history', () => {
    const rig = armed();
    viewAt(rig, { rightOffset: 200 });
    rig.drag(rig.inPlot(), 150, 100);
    expect(rig.events('toolFinished').length).toBe(1);
    expect(rig.offset(), 'not thrown to the newest bar').toBeGreaterThan(150);
    expect(followsLatest(rig.engine.viewport.horizontal)).toBe(false);
  });

  it('the_result_is_always_a_view_the_chart_can_draw', () => {
    // Whatever is dragged, from anywhere, to anywhere, even off the plot.
    for (const [dx, dy] of [
      [-400, -400],
      [900, 900],
      [3, 500],
      [700, 5],
    ] as const) {
      const rig = armed();
      rig.drag(rig.inPlot(), dx, dy);
      const { horizontal, vertical } = rig.engine.viewport;
      const [low, high] = offsetLimits(horizontal, 400);
      expect(Number.isFinite(horizontal.rightOffset)).toBe(true);
      expect(horizontal.rightOffset).toBeGreaterThanOrEqual(low);
      expect(horizontal.rightOffset).toBeLessThanOrEqual(high);
      expect(horizontal.visible).toBeGreaterThanOrEqual(MIN_VISIBLE_BARS);
      if (vertical.manual !== null) expect(isValidRange(vertical.manual, false)).toBe(true);
    }
  });

  it('a_logarithmic_range_is_ratio_correct', () => {
    const rig = armed();
    rig.engine.setScaleMode('logarithmic');
    rig.paint();
    const scale = rig.frame().scale;
    if (scale === null) throw new Error('no scale');
    const { minimum: min, maximum: max, top, height } = scale;
    const from = rig.inPlot();
    const to = plus(from, 160, 100);
    rig.press(from);
    rig.dragTo(from, to);
    rig.release(to);
    expect(rig.events('toolFinished').length).toBe(1);
    const range = rig.engine.viewport.vertical.manual;
    if (range === null) throw new Error('a manual range');
    // Prices read through the log map, not linearly.
    const at = (y: number) =>
      Math.exp(Math.log(min) + (Math.log(max) - Math.log(min)) * (1 - (y - top) / height));
    expect(close(range.maximum, at(from.y)), `${range.maximum} vs ${at(from.y)}`).toBe(true);
    expect(close(range.minimum, at(to.y)), `${range.minimum} vs ${at(to.y)}`).toBe(true);
    expect(range.minimum).toBeGreaterThan(0);
  });

  it('the_axes_and_panes_keep_their_own_drags_while_armed', () => {
    const rig = armed();
    rig.drag(rig.onPriceAxis(), 0, -60);
    expect(rig.engine.viewport.vertical.zoom, 'the price axis still stretches').not.toBe(1);
    expect(rig.events('toolFinished')).toEqual([]);
    const visible = rig.visible();
    rig.drag(rig.onTimeAxis(), -80, 0);
    expect(rig.visible(), 'the time axis still stretches').not.toBe(visible);
    expect(rig.events('toolFinished')).toEqual([]);
  });
});
