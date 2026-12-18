// The gesture table for a finger (design K-03: one-finger pan, a pinch with the time about the
// midpoint and the price over the axis, a double tap on an axis, a 500 ms long press within 6 px
// for the crosshair and the values). DegenView is a desktop app and has no touch tests; these are
// ours, each the touch side of a row `gestures.test.ts` checks for the mouse.
import { DEFAULT_VIEWPORT, isAutoscale, isDefaultVertical } from '@md/core/chart/viewport';
import type { DrawingId } from '@md/protocol/drawing';
import { DEFAULT_VISIBLE_BARS } from '@md/protocol/layout';
import { expect, it } from 'vitest';
import type { PineOutputView } from '../api/index.ts';
import { HOUR } from '../engine/testing.ts';
import { close, FakePort, plus, Rig } from './testing.ts';

const TOUCH = { kind: 'touch' } as const;
const SECOND = { kind: 'touch', id: 11, isPrimary: false } as const;

function scrolledBack(rig: Rig, rightOffset: number): void {
  const now = rig.engine.viewport;
  rig.engine.moveViewport({ ...now, horizontal: { ...now.horizontal, rightOffset } }, 'api');
  rig.paint();
}

/** Two fingers down at `a` and `b`, the first one first. */
function twoFingers(rig: Rig, a: { x: number; y: number }, b: { x: number; y: number }): void {
  rig.send('down', a, TOUCH);
  rig.send('down', b, SECOND);
}

it('one_finger_drags_the_plot_following_it_exactly', () => {
  const rig = new Rig();
  rig.drag(rig.inPlot(), 100, 0, TOUCH);
  expect(close(rig.offset(), 100 / rig.slotWidth())).toBe(true);
  expect(isAutoscale(rig.engine.viewport.vertical)).toBe(true);
  rig.drag(rig.inPlot(), 0, 60, TOUCH);
  expect(isAutoscale(rig.engine.viewport.vertical), 'a vertical drag places the prices').toBe(
    false,
  );
});

it('a_tap_changes_nothing_and_a_finger_shows_no_crosshair', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.press(at, TOUCH);
  rig.release(at, TOUCH);
  expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
  rig.press(at, TOUCH);
  rig.dragTo(at, plus(at, 80, 0), TOUCH);
  expect(rig.frame().pointer, 'a pan shows no crosshair under the finger').toBeNull();
  rig.release(plus(at, 80, 0), TOUCH);
  expect(rig.events('crosshairMoved').filter((moved) => moved.position !== null)).toEqual([]);
});

it('a_finger_on_the_axes_stretches_them', () => {
  const rig = new Rig();
  rig.drag(rig.onPriceAxis(), 0, -60, TOUCH);
  expect(rig.engine.viewport.vertical.zoom).toBeGreaterThan(1);
  rig.drag(rig.onTimeAxis(), 80, 0, TOUCH);
  expect(rig.visible()).toBeLessThan(DEFAULT_VISIBLE_BARS);
  expect(rig.offset()).toBe(0);
});

it('dragging_a_script_pane_pans_through_time_only', () => {
  for (const kind of ['mouse', 'touch'] as const) {
    const rig = new Rig();
    const output = { overlay: false, revision: 1 } as unknown as PineOutputView;
    rig.engine.setPine('pane', output, {
      name: 'RSI',
      visible: true,
      visualOrder: 'script',
      paneCollapsed: false,
      order: 0,
    });
    rig.paint();
    const pane = rig.frame().panes[0];
    if (pane === undefined) throw new Error('a pane');
    const at = { x: 300, y: pane.rect.y + pane.rect.height / 2 };
    rig.drag(at, 100, 30, { kind });
    expect(rig.offset(), kind).toBeGreaterThan(0);
    expect(isAutoscale(rig.engine.viewport.vertical), `${kind}: the prices stay`).toBe(true);
  }
});

it('spreading_two_fingers_shows_fewer_bars_about_their_midpoint', () => {
  const rig = new Rig();
  scrolledBack(rig, 120);
  const [a, b] = [
    { x: 200, y: 200 },
    { x: 400, y: 200 },
  ];
  const middle = rig.barAt(300);
  twoFingers(rig, a, b);
  rig.send('move', { x: 150, y: 200 }, TOUCH);
  rig.send('move', { x: 450, y: 200 }, SECOND);
  expect(rig.visible()).toBeLessThan(DEFAULT_VISIBLE_BARS);
  expect(Math.abs(rig.barAt(300) - middle), 'the bar between the fingers stays').toBeLessThan(0.05);
  // Pinching them back together shows more again.
  const spread = rig.visible();
  rig.send('move', { x: 250, y: 200 }, TOUCH);
  rig.send('move', { x: 350, y: 200 }, SECOND);
  expect(rig.visible()).toBeGreaterThan(spread);
});

it('the_bars_under_two_fingers_follow_their_midpoint', () => {
  const rig = new Rig();
  scrolledBack(rig, 120);
  const middle = rig.barAt(300);
  twoFingers(rig, { x: 200, y: 200 }, { x: 400, y: 200 });
  rig.send('move', { x: 260, y: 210 }, TOUCH);
  rig.send('move', { x: 460, y: 210 }, SECOND);
  expect(rig.visible(), 'no spread, no zoom').toBe(DEFAULT_VISIBLE_BARS);
  expect(Math.abs(rig.barAt(360) - middle), 'the bar went with the fingers').toBeLessThan(0.05);
});

it('a_pinch_over_the_price_axis_stretches_the_prices_and_leaves_the_time', () => {
  const rig = new Rig();
  const x = rig.onPriceAxis().x;
  twoFingers(rig, { x, y: 150 }, { x, y: 250 });
  rig.send('move', { x, y: 100 }, TOUCH);
  rig.send('move', { x, y: 300 }, SECOND);
  expect(rig.engine.viewport.vertical.zoom, 'spreading makes the candles taller').toBeGreaterThan(
    1,
  );
  expect(rig.engine.viewport.horizontal).toEqual(DEFAULT_VIEWPORT.horizontal);
});

it('a_second_finger_ends_the_first_fingers_pan_where_it_is', () => {
  const rig = new Rig();
  const from = rig.inPlot();
  rig.press(from, TOUCH);
  rig.dragTo(from, plus(from, 60, 0), TOUCH);
  const panned = rig.offset();
  expect(panned).toBeGreaterThan(0);
  rig.send('down', { x: 500, y: 300 }, SECOND);
  expect(rig.offset(), 'the second finger does not move the view').toBe(panned);
  // The first finger is the pinch's now: moving it alone stretches, it does not pan.
  rig.send('move', plus(from, 40, 0), TOUCH);
  expect(rig.visible()).not.toBe(DEFAULT_VISIBLE_BARS);
});

it('a_second_finger_takes_a_drawing_drag_away', () => {
  const port = new FakePort();
  port.claims = () => 'line-1' as DrawingId;
  const rig = new Rig({ port });
  const from = rig.inPlot();
  rig.press(from, TOUCH);
  rig.dragTo(from, plus(from, 30, 0), TOUCH);
  expect(port.busy).toBe(true);
  rig.send('down', { x: 500, y: 300 }, SECOND);
  expect(port.events.at(-1)?.phase, 'the drawing layer is told it lost the gesture').toBe('cancel');
  expect(port.busy).toBe(false);
  expect(rig.events('drawingCommands'), 'so it is never an undo step').toEqual([]);
});

it('the_finger_left_after_a_pinch_does_not_pan', () => {
  const rig = new Rig();
  twoFingers(rig, { x: 200, y: 200 }, { x: 400, y: 200 });
  rig.send('move', { x: 450, y: 200 }, SECOND);
  rig.send('up', { x: 450, y: 200 }, SECOND);
  const held = rig.engine.viewport;
  rig.send('move', { x: 300, y: 200 }, TOUCH);
  rig.send('move', { x: 100, y: 260 }, TOUCH);
  expect(rig.engine.viewport, 'it waits to be lifted').toEqual(held);
  rig.send('up', { x: 100, y: 260 }, TOUCH);
  // The next finger is an ordinary pan again.
  rig.drag(rig.inPlot(), 90, 0, TOUCH);
  expect(rig.offset()).toBeGreaterThan(held.horizontal.rightOffset);
});

it('a_third_finger_takes_no_part', () => {
  const rig = new Rig();
  twoFingers(rig, { x: 200, y: 200 }, { x: 400, y: 200 });
  rig.send('down', { x: 300, y: 350 }, { kind: 'touch', id: 12, isPrimary: false });
  rig.send('move', { x: 600, y: 350 }, { kind: 'touch', id: 12, isPrimary: false });
  expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
});

it('double_tapping_the_axes_puts_them_back', () => {
  const rig = new Rig();
  rig.engine.moveViewport(
    {
      horizontal: { visible: 40, rightOffset: 90 },
      vertical: { zoom: 3, manual: { minimum: 10, maximum: 20 } },
    },
    'api',
  );
  for (const at of [rig.onPriceAxis(), rig.onTimeAxis()]) {
    for (let tap = 0; tap < 2; tap += 1) {
      rig.send('down', at, TOUCH);
      rig.send('up', at, TOUCH);
    }
    rig.advance(600);
  }
  expect(isDefaultVertical(rig.engine.viewport.vertical)).toBe(true);
  expect(rig.engine.viewport.horizontal).toEqual(DEFAULT_VIEWPORT.horizontal);
});

it('two_taps_with_a_drag_between_are_no_double_tap', () => {
  const rig = new Rig();
  rig.engine.moveViewport({ ...rig.engine.viewport, vertical: { zoom: 3, manual: null } }, 'api');
  const at = rig.onPriceAxis();
  rig.send('down', at, TOUCH);
  rig.send('move', plus(at, 0, -20), TOUCH);
  rig.send('move', at, TOUCH);
  rig.send('up', at, TOUCH);
  const zoom = rig.engine.viewport.vertical.zoom;
  rig.send('down', at, TOUCH);
  rig.send('up', at, TOUCH);
  expect(rig.engine.viewport.vertical.zoom, 'the first press was a drag').toBe(zoom);
});

it('a_long_press_within_6_px_shows_the_crosshair_and_the_values', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.press(at, TOUCH);
  rig.send('move', plus(at, 4, 3), TOUCH);
  rig.advance(500);
  const pointer = rig.frame().pointer;
  expect(pointer?.holding, 'held still within 6 px for half a second').toBe(true);
  expect(pointer?.coarse).toBe(true);
  const moved = rig.events('crosshairMoved').at(-1)?.position;
  expect(moved?.pane).toBeNull();
  expect(moved?.barIndex).toBe(Math.floor(rig.barAt(at.x + 4) + 0.5));
  // The crosshair follows the finger, and the view stays.
  rig.dragTo(plus(at, 4, 3), plus(at, 120, 40), TOUCH);
  expect(rig.frame().pointer?.x).toBe(at.x + 120);
  expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
  rig.release(plus(at, 120, 40), TOUCH);
  expect(rig.frame().pointer, 'gone with the finger').toBeNull();
  expect(rig.events('crosshairMoved').at(-1)?.position).toBeNull();
});

it('moving_first_is_a_pan_and_never_shows_the_values', () => {
  const rig = new Rig();
  const at = rig.inPlot();
  rig.press(at, TOUCH);
  rig.send('move', plus(at, 20, 0), TOUCH);
  rig.advance(900);
  expect(rig.frame().pointer).toBeNull();
  expect(rig.events('contextMenu'), 'nor its long-touch menu').toEqual([]);
  expect(rig.offset()).toBeGreaterThan(0);
});

it('a_long_touch_on_an_axis_opens_its_menu', () => {
  const rig = new Rig();
  const at = rig.onPriceAxis();
  rig.press(at, TOUCH);
  rig.advance(900);
  const [menu] = rig.events('contextMenu');
  expect(menu?.target).toEqual({ kind: 'price_axis' });
  expect(menu?.pointerType).toBe('touch');
  expect(menu?.time, 'the price axis has no time').toBeNull();
  expect(menu?.price).toBeCloseTo(rig.frame().projection.priceAt(at.y), 6);
  // The press is the menu's: moving on does nothing.
  rig.dragTo(at, plus(at, 0, -80), TOUCH);
  expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
});

it('escape_during_a_pinch_puts_the_view_back', () => {
  const rig = new Rig();
  twoFingers(rig, { x: 200, y: 200 }, { x: 400, y: 200 });
  rig.send('move', { x: 100, y: 200 }, TOUCH);
  expect(rig.visible()).not.toBe(DEFAULT_VISIBLE_BARS);
  expect(rig.key('Escape')).toBe(true);
  expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
  rig.send('move', { x: 50, y: 200 }, TOUCH);
  expect(rig.engine.viewport, 'the rest of the pinch does nothing').toEqual(DEFAULT_VIEWPORT);
});

it('a_new_bar_during_a_pinch_does_not_make_the_chart_jump', () => {
  const rig = new Rig();
  scrolledBack(rig, 120);
  twoFingers(rig, { x: 200, y: 200 }, { x: 400, y: 200 });
  rig.send('move', { x: 180, y: 200 }, TOUCH);
  const before = rig.offset();
  const close = 400;
  rig.engine.spliceBars(
    400,
    new Float64Array([400 * HOUR, 401 * HOUR - 1, close, close, close, close, 1]),
  );
  expect(rig.offset()).toBe(before + 1);
  rig.send('move', { x: 180, y: 200 }, TOUCH);
  expect(rig.offset(), 'the next step keeps the bar it held').toBe(before + 1);
});

it('the_browser_taking_a_touch_away_ends_its_gesture_where_it_is', () => {
  const rig = new Rig();
  const from = rig.inPlot();
  rig.press(from, TOUCH);
  rig.dragTo(from, plus(from, 50, 0), TOUCH);
  const held = rig.offset();
  rig.send('cancel', plus(from, 50, 0), TOUCH);
  rig.send('down', from, TOUCH);
  rig.send('move', plus(from, 3, 0), TOUCH);
  expect(rig.offset(), 'nothing jumped, and a new press starts afresh').toBe(held);
});
