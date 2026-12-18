// Ported from DegenView src/ui/drawing/layer/tests/mod.rs (GPL-3.0-only).
// The drawing layer through the chart's own input: placing every kind of tool, selecting, moving,
// reshaping and deleting, the keys, the magnet, and that every committed action is one batch and a
// cancelled one none. The tools are the rig's stand-ins (`testing.ts`), one per placement.

import { cursorCaps } from '@md/chart/api';
import { HOUR, plus } from '@md/chart/testing';
import { DEFAULT_VIEWPORT } from '@md/core/chart/viewport';
import { snapAngle } from '@md/core/drawing/geometry';
import type { Anchor, Drawing, DrawingCommand, DrawingId } from '@md/protocol/drawing';
import { MAX_POINTS } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import type { ToolSpec } from '../api/index.ts';

const CURSOR = cursorCaps('cross');

import { anchorAt, pointOf, snapped } from './anchors.ts';
import { resizeBox } from './edit.ts';
import { BOX, box, DrawingRig, LINE, line, RIG_TOOLS } from './testing.ts';

const at = (bar: number, price: number): Anchor => ({ time: bar * HOUR, price });

/** A line from bar 300 at 260 to bar 340 at 290, in the middle of the default view. */
function aLine(id: DrawingId = 'line', extra: Partial<Drawing> = {}): Drawing {
  return line(id, at(300, 260), at(340, 290), extra);
}

function middle(rig: DrawingRig, drawing: Drawing): { x: number; y: number } {
  const [a, b] = drawing.anchors.map((anchor) => rig.at(anchor));
  if (a === undefined || b === undefined) throw new Error('two anchors');
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function commands(rig: DrawingRig): DrawingCommand[] {
  return rig.batches.flat();
}

/** Places `tool` with a click at each point (a drag for a freehand one). */
function place(
  rig: DrawingRig,
  tool: ToolSpec['id'],
  points: readonly { x: number; y: number }[],
): void {
  rig.arm(tool);
  if (tool === 'brush') {
    const [from, to] = points;
    if (from === undefined || to === undefined) throw new Error('a stroke needs two points');
    rig.drag(from, to.x - from.x, to.y - from.y);
    return;
  }
  for (const point of points) rig.click(point);
}

const POINTS = [
  { x: 180, y: 150 },
  { x: 330, y: 260 },
  { x: 470, y: 190 },
  { x: 560, y: 320 },
] as const;

/** How many clicks each rig tool takes, and what finishes it. */
function placeEvery(rig: DrawingRig, tool: ToolSpec['id']): void {
  switch (tool) {
    case 'path':
      rig.arm('path');
      rig.click(POINTS[0]);
      rig.click(POINTS[1]);
      rig.click(POINTS[2]);
      rig.key('Enter');
      return;
    case 'pitchfork':
      place(rig, tool, POINTS.slice(0, 3));
      return;
    case 'horizontal_line':
    case 'text':
    case 'long_position':
      place(rig, tool, POINTS.slice(0, 1));
      return;
    default:
      place(rig, tool, POINTS.slice(0, 2));
  }
}

it('anchors_round_trip_through_the_screen', () => {
  const rig = new DrawingRig();
  const ctx = rig.context();
  for (const anchor of [at(300, 260), at(345, 301.5), at(399, 250)]) {
    const back = anchorAt(pointOf(anchor, ctx), ctx);
    expect(back.time).toBe(anchor.time);
    expect(back.price).toBeCloseTo(anchor.price, 6);
  }
});

it('dragging_the_body_moves_every_anchor_and_keeps_the_id', () => {
  const rig = new DrawingRig({ drawings: [aLine()] });
  const from = middle(rig, aLine());
  rig.drag(from, rig.slotWidth() * 5, 30);
  const [command] = commands(rig);
  expect(command?.kind).toBe('set_anchors');
  const moved = rig.drawing('line');
  expect(moved.anchors.map((anchor) => anchor.time)).toEqual([305 * HOUR, 345 * HOUR]);
  const ctx = rig.context();
  aLine().anchors.forEach((before, index) => {
    const after = moved.anchors[index];
    if (after === undefined) throw new Error('kept');
    expect(pointOf(after, ctx).y - pointOf(before, ctx).y).toBeCloseTo(30, 6);
  });
  expect(rig.batches).toHaveLength(1);
  expect(rig.engine.viewport, 'the chart did not pan').toEqual(DEFAULT_VIEWPORT);
});

it('dragging_a_handle_moves_only_that_anchor', () => {
  const rig = new DrawingRig({ drawings: [aLine()] });
  rig.select(['line']);
  const end = rig.at(at(340, 290));
  rig.drag(end, -rig.slotWidth() * 10, -20);
  const after = rig.drawing('line');
  expect(after.anchors[0]).toEqual(at(300, 260));
  expect(after.anchors[1]?.time).toBe(330 * HOUR);
  expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
});

describe('box_handles_resize_one_edge_and_flip_past_the_opposite_one', () => {
  const a = at(300, 260);
  const b = at(340, 290);
  it('moves only the edge a handle holds, whichever anchor holds it', () => {
    expect(resizeBox(a, b, 'right', at(350, 999))).toEqual([a, at(350, 290)]);
    expect(resizeBox(b, a, 'right', at(350, 999))).toEqual([at(350, 290), a]);
    expect(resizeBox(a, b, 'top', at(1, 300))).toEqual([a, at(340, 300)]);
    expect(resizeBox(a, b, 'bottom_left', at(290, 250))).toEqual([at(290, 250), b]);
  });
  it('flips past the opposite edge without a special case', () => {
    const [first, second] = resizeBox(a, b, 'left', at(360, 0));
    expect([first.time, second.time]).toEqual([360 * HOUR, 340 * HOUR]);
  });
  it('through the chart: a corner of a selected box', () => {
    const rig = new DrawingRig({ drawings: [box('box', a, b)] });
    rig.select(['box']);
    const corner = rig.at(at(340, 290));
    rig.drag(corner, rig.slotWidth() * 10, 0);
    expect(rig.drawing('box').anchors[0]).toEqual(a);
    expect(rig.drawing('box').anchors[1]?.time).toBe(350 * HOUR);
  });
});

describe('the magnet', () => {
  it('the_strong_magnet_takes_the_nearest_price_of_the_nearest_bar', () => {
    const rig = new DrawingRig();
    rig.engine.setDrawingPrefs({ ...rig.frame().drawings.prefs, magnet: 'strong' });
    const ctx = { ...rig.context(), magnet: 'strong' as const };
    const close = rig.frame().bars[320 * 7 + 5] ?? 0;
    const point = { x: rig.xOf(320) + 1, y: ctx.projection.y(close) + 25 };
    const pulled = snapped(point, ctx);
    expect(pulled?.time).toBe(320 * HOUR);
    const prices = [1, 2, 3, 4].map((offset) => rig.frame().bars[320 * 7 + 1 + offset] ?? 0);
    expect(prices).toContain(pulled?.price);
  });

  it('the_magnet_ignores_space_beyond_the_data_and_empty_charts', () => {
    const rig = new DrawingRig();
    const ctx = { ...rig.context(), magnet: 'strong' as const };
    const past = { x: rig.xOf(405), y: 200 };
    expect(snapped(past, ctx), 'the blank space past the newest bar').toBeNull();
    expect(
      snapped({ x: rig.xOf(320), y: 200 }, { ...ctx, bars: { count: 0, at: () => null } }),
    ).toBeNull();
    expect(snapped({ x: rig.xOf(320), y: 200 }, { ...ctx, magnet: 'off' })).toBeNull();
    // The weak magnet only within 20 px.
    expect(snapped({ x: rig.xOf(320), y: 5 }, { ...ctx, magnet: 'weak' })).toBeNull();
  });

  it('the_magnet_works_on_a_log_scale', () => {
    const rig = new DrawingRig();
    rig.engine.setScaleMode('logarithmic');
    rig.paint();
    const ctx = { ...rig.context(), magnet: 'strong' as const };
    const high = rig.frame().bars[330 * 7 + 3] ?? 0;
    const pulled = snapped({ x: rig.xOf(330), y: ctx.projection.y(high) - 1 }, ctx);
    expect(pulled).toEqual({ time: 330 * HOUR, price: high });
  });

  it('the_magnet_snaps_placed_anchors_but_not_brush_samples', () => {
    const rig = new DrawingRig();
    rig.engine.setDrawingPrefs({ ...rig.frame().drawings.prefs, magnet: 'strong' });
    const target = { x: rig.xOf(310) + 2, y: 200 };
    place(rig, 'trend_line', [target, { x: rig.xOf(350), y: 260 }]);
    const [drawn] = rig.drawings as Drawing[];
    const prices = [1, 2, 3, 4].map((offset) => rig.frame().bars[310 * 7 + 1 + offset] ?? 0);
    expect(drawn?.anchors[0]?.time).toBe(310 * HOUR);
    expect(prices).toContain(drawn?.anchors[0]?.price);

    const stroke = new DrawingRig();
    stroke.engine.setDrawingPrefs({ ...stroke.frame().drawings.prefs, magnet: 'strong' });
    place(stroke, 'brush', [target, { x: target.x + 120, y: 260 }]);
    const [brush] = stroke.drawings as Drawing[];
    expect(brush?.anchors[0]?.price).toBeCloseTo(stroke.frame().projection.priceAt(target.y), 6);
  });

  it('shift_holds_the_shape_and_the_magnet_lets_go', () => {
    const rig = new DrawingRig();
    rig.engine.setDrawingPrefs({ ...rig.frame().drawings.prefs, magnet: 'strong' });
    rig.arm('trend_line');
    rig.click(POINTS[0]);
    const end = plus(POINTS[0], 150, 9);
    rig.send('move', end, { button: null, shiftKey: true });
    rig.send('down', end, { shiftKey: true });
    rig.send('up', end, { shiftKey: true });
    const [drawn] = rig.drawings as Drawing[];
    const [a, b] = (drawn?.anchors ?? []).map((anchor) => rig.at(anchor));
    if (a === undefined || b === undefined) throw new Error('a line');
    // On the line Shift holds from the first anchor (which the magnet did pull), not on a bar.
    const held = snapAngle(a, end);
    expect(b.x).toBeCloseTo(held.x, 0);
    expect(b.y).toBeCloseTo(held.y, 6);
  });

  it('the_invert_key_turns_the_magnet_on_for_one_placement', () => {
    const rig = new DrawingRig();
    rig.arm('trend_line');
    // Off, inverted to the weak magnet: within 20 px of the bar's close.
    const close = rig.frame().bars[310 * 7 + 5] ?? 0;
    const first = { x: rig.xOf(310) + 2, y: rig.frame().projection.y(close) + 6 };
    rig.send('move', first, { button: null });
    rig.send('down', first, { modKey: true });
    rig.send('up', first, { modKey: true });
    rig.click({ x: rig.xOf(350), y: 260 });
    const [drawn] = rig.drawings as Drawing[];
    expect(drawn?.anchors[0]?.time, 'pulled onto the bar').toBe(310 * HOUR);
  });
});

describe('placing', () => {
  it('every_tool_is_placed_with_one_gesture_and_one_undo_step', () => {
    for (const spec of RIG_TOOLS.filter((tool) => tool.id !== 'text')) {
      const rig = new DrawingRig();
      placeEvery(rig, spec.id);
      expect(rig.batches, spec.id).toHaveLength(1);
      expect(
        rig.batches[0]?.map((command) => command.kind),
        spec.id,
      ).toEqual(['create']);
      expect(rig.drawings, spec.id).toHaveLength(1);
      expect(rig.engine.viewport, `${spec.id} never pans`).toEqual(DEFAULT_VIEWPORT);
    }
  });

  it('a_two_point_shape_can_also_be_dragged_out', () => {
    const rig = new DrawingRig();
    rig.arm('rectangle');
    rig.drag(POINTS[0], 150, 110);
    expect(rig.batches).toHaveLength(1);
    const [drawn] = rig.drawings as Drawing[];
    expect(drawn?.anchors.map((anchor) => rig.at(anchor))).toEqual([
      expect.objectContaining({
        x: expect.closeTo(POINTS[0].x, 0),
        y: expect.closeTo(POINTS[0].y, 6),
      }),
      expect.objectContaining({
        x: expect.closeTo(POINTS[0].x + 150, 0),
        y: expect.closeTo(POINTS[0].y + 110, 6),
      }),
    ]);
  });

  it('a_barely_moved_two_point_press_is_a_click_not_a_collapsed_shape', () => {
    const rig = new DrawingRig();
    rig.arm('trend_line');
    rig.drag(POINTS[0], 3, 2);
    expect(rig.drawings, 'a click begins a draft').toEqual([]);
    expect(rig.layer.controller.state).toBe('placing');
    rig.click(POINTS[1]);
    expect(rig.drawings).toHaveLength(1);
    // Anchors all within 2 px of the first make no shape at all.
    const tiny = new DrawingRig();
    tiny.arm('trend_line');
    tiny.click(POINTS[0]);
    tiny.click(plus(POINTS[0], 1, 1));
    expect(tiny.drawings).toEqual([]);
    expect(tiny.batches).toEqual([]);
  });

  it('a_drag_that_comes_back_to_where_it_began_is_a_click_not_a_collapsed_shape', () => {
    const rig = new DrawingRig();
    rig.arm('trend_line');
    rig.press(POINTS[0]);
    rig.send('move', plus(POINTS[0], 12, 0), { button: null, pressed: true });
    rig.send('move', plus(POINTS[0], 2, 1), { button: null, pressed: true });
    rig.release(plus(POINTS[0], 2, 1));
    expect(rig.drawings, 'under 4 px from its start: no second anchor').toEqual([]);
    expect(rig.layer.controller.state).toBe('placing');
    rig.click(POINTS[1]);
    expect(rig.drawings).toHaveLength(1);
  });

  it('two_clicks_on_one_spot_are_one_vertex', () => {
    const rig = new DrawingRig();
    rig.arm('path');
    rig.click(POINTS[0]);
    rig.click(POINTS[1]);
    // Slower than a double click: two clicks, and the second lands on the first.
    rig.advance(700);
    rig.click(POINTS[1]);
    rig.key('Enter');
    expect((rig.drawings[0] as Drawing).anchors).toHaveLength(2);
  });

  it('escape_during_the_press_for_the_next_anchor_draws_nothing_more', () => {
    const rig = new DrawingRig();
    rig.arm('trend_line');
    rig.click(POINTS[0]);
    rig.press(POINTS[1]);
    expect(rig.key('Escape')).toBe(true);
    rig.dragTo(POINTS[1], POINTS[2]);
    rig.release(POINTS[2]);
    expect(rig.drawings).toEqual([]);
    expect(rig.layer.controller.state, 'nor begins another').toBe('idle');
  });

  it('committing_assigns_sequential_ids_and_selects_the_new_drawing', () => {
    const rig = new DrawingRig();
    place(rig, 'trend_line', [POINTS[0], POINTS[1]]);
    place(rig, 'trend_line', [POINTS[2], POINTS[3]]);
    expect(rig.drawings.map((row) => row.id)).toEqual(['d1', 'd2']);
    expect(rig.selected()).toEqual(['d2']);
  });

  it('a_brush_stroke_is_one_drawing_simplified_but_faithful', () => {
    const rig = new DrawingRig();
    rig.arm('brush');
    rig.press(POINTS[0]);
    for (let step = 1; step <= 40; step += 1) {
      rig.send(
        'move',
        { x: POINTS[0].x + step * 6, y: POINTS[0].y + (step % 2) * 0.1 },
        { button: null },
      );
    }
    rig.release({ x: POINTS[0].x + 240, y: POINTS[0].y });
    expect(rig.batches).toHaveLength(1);
    const [stroke] = rig.drawings as Drawing[];
    expect(stroke?.anchors.length, 'a straight stroke keeps its ends').toBeLessThan(5);
    const ctx = rig.context();
    const first = stroke?.anchors[0];
    const last = stroke?.anchors.at(-1);
    if (first === undefined || last === undefined) throw new Error('a stroke');
    expect(pointOf(first, ctx).x).toBeCloseTo(POINTS[0].x, 0);
    expect(pointOf(last, ctx).x).toBeCloseTo(POINTS[0].x + 240, 0);
  });

  it('shift_squares_a_rectangle_and_levels_a_line', () => {
    const rig = new DrawingRig();
    rig.arm('rectangle');
    rig.click(POINTS[0]);
    rig.send('move', plus(POINTS[0], 100, 40), { button: null, shiftKey: true });
    rig.send('down', plus(POINTS[0], 100, 40), { shiftKey: true });
    rig.send('up', plus(POINTS[0], 100, 40), { shiftKey: true });
    const [square] = rig.drawings as Drawing[];
    const [a, b] = (square?.anchors ?? []).map((anchor) => rig.at(anchor));
    expect(Math.abs((b?.x ?? 0) - (a?.x ?? 0))).toBeCloseTo(Math.abs((b?.y ?? 0) - (a?.y ?? 0)), 0);

    const level = new DrawingRig();
    level.arm('trend_line');
    level.click(POINTS[0]);
    level.send('down', plus(POINTS[0], 150, 9), { shiftKey: true });
    level.send('up', plus(POINTS[0], 150, 9), { shiftKey: true });
    const [flat] = level.drawings as Drawing[];
    const [p, q] = (flat?.anchors ?? []).map((anchor) => level.at(anchor));
    expect(q?.y, 'a line under Shift snaps to the horizontal').toBeCloseTo(p?.y ?? 0, 6);
  });

  it('a_text_first_tool_asks_for_its_text_and_makes_nothing_yet', () => {
    const rig = new DrawingRig();
    place(rig, 'text', [POINTS[0]]);
    const [request] = rig.events('textEditRequested');
    expect(request?.isNew).toBe(true);
    expect(request?.drawing.tool).toBe('text');
    expect(request?.box).toMatchObject({ width: 80, height: 20 });
    expect(rig.batches, 'made only once it has text').toEqual([]);
  });

  it('a_position_is_sized_from_one_click', () => {
    const rig = new DrawingRig();
    place(rig, 'long_position', [POINTS[0]]);
    const [position] = rig.drawings as Drawing[];
    expect(position?.anchors).toHaveLength(3);
    const [entry, target, stop] = position?.anchors ?? [];
    expect(target?.price).toBeGreaterThan(entry?.price ?? 0);
    expect(stop?.price).toBeLessThan(entry?.price ?? 0);
  });

  it('a_path_finishes_on_double_click_enter_escape_or_not_at_all', () => {
    for (const how of ['double', 'enter', 'escape', 'right'] as const) {
      const rig = new DrawingRig();
      rig.arm('path');
      rig.click(POINTS[0]);
      rig.click(POINTS[1]);
      if (how === 'double') {
        rig.click(POINTS[2]);
        rig.click(POINTS[2]);
      } else {
        rig.click(POINTS[2]);
        if (how === 'enter') rig.key('Enter');
        if (how === 'escape') expect(rig.key('Escape'), 'Escape is spent').toBe(true);
        if (how === 'right') rig.send('down', POINTS[3], { button: 'secondary' });
      }
      expect(rig.drawings, how).toHaveLength(1);
      expect(
        (rig.drawings[0] as Drawing).anchors,
        `${how}: three vertices, the double click's one`,
      ).toHaveLength(3);
    }
    // One vertex is nothing: Escape drops it.
    const rig = new DrawingRig();
    rig.arm('path');
    rig.click(POINTS[0]);
    rig.key('Escape');
    expect(rig.drawings).toEqual([]);
    expect(rig.layer.controller.state).toBe('idle');
  });

  it('backspace_takes_back_the_last_vertex', () => {
    const rig = new DrawingRig();
    rig.arm('path');
    rig.click(POINTS[0]);
    rig.click(POINTS[1]);
    rig.click(POINTS[2]);
    expect(rig.key('Backspace')).toBe(true);
    rig.key('Enter');
    expect((rig.drawings[0] as Drawing).anchors).toHaveLength(2);
  });

  it('backspace_takes_back_the_last_pivot_of_a_pattern_and_a_right_click_abandons_it', () => {
    const rig = new DrawingRig();
    rig.arm('pitchfork');
    rig.click(POINTS[0]);
    rig.click(POINTS[1]);
    rig.key('Backspace');
    rig.click(POINTS[2]);
    expect(rig.drawings, 'two pivots again, not three').toEqual([]);
    rig.send('down', POINTS[3], { button: 'secondary' });
    expect(rig.layer.controller.state, 'a right-click abandons it').toBe('idle');
    expect(rig.events('contextMenu'), 'and is spent').toEqual([]);
    expect(rig.batches).toEqual([]);
  });

  it('a_path_stops_collecting_at_the_vertex_limit', () => {
    const rig = new DrawingRig();
    rig.arm('path');
    const frame = rig.frame();
    const event = (phase: 'down' | 'up', index: number) => ({
      phase,
      x: 100 + (index % 400),
      y: 100 + Math.floor(index / 400) * 10,
      pointerId: 1,
      pointerType: 'mouse' as const,
      isPrimary: true,
      coarse: false,
      button: 'primary' as const,
      pressed: phase === 'down',
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      modKey: false,
      clickCount: 1,
      time: index,
    });
    let created = 0;
    for (let index = 0; index < MAX_POINTS + 3; index += 1) {
      rig.layer.pointer(event('down', index), frame);
      const step = rig.layer.pointer(event('up', index), frame);
      created += step.commands?.length ?? 0;
    }
    expect(created, 'committed once it reached the limit').toBe(1);
  });
});

describe('abandoning', () => {
  it('escape_cancels_an_unfinished_drawing_without_an_undo_entry', () => {
    const rig = new DrawingRig();
    rig.arm('trend_line');
    rig.click(POINTS[0]);
    rig.send('move', POINTS[1], { button: null });
    expect(rig.key('Escape'), 'spent').toBe(true);
    expect(rig.layer.controller.state).toBe('idle');
    rig.click(POINTS[2]);
    expect(rig.batches, 'the next click starts afresh').toEqual([]);
  });

  it('switching_tools_abandons_the_draft', () => {
    const rig = new DrawingRig();
    rig.arm('trend_line');
    rig.click(POINTS[0]);
    rig.arm('rectangle');
    expect(rig.layer.controller.state).toBe('idle');
    rig.click(POINTS[1]);
    rig.click(POINTS[2]);
    expect((rig.drawings[0] as Drawing).tool).toBe('rectangle');
  });

  it('losing_focus_abandons_the_gesture', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    const from = middle(rig, aLine());
    rig.press(from);
    rig.dragTo(from, plus(from, 60, 20));
    expect(rig.layer.controller.state).toBe('editing');
    rig.interaction.blur();
    expect(rig.layer.controller.state).toBe('idle');
    rig.release(plus(from, 60, 20));
    expect(rig.batches).toEqual([]);
    expect(rig.drawing('line')).toEqual(aLine());
  });

  it('a_right_button_drag_never_starts_a_drawing', () => {
    const rig = new DrawingRig();
    rig.arm('rectangle');
    rig.send('down', POINTS[0], { button: 'secondary' });
    rig.send('move', POINTS[1], { button: null, pressed: false });
    rig.send('up', POINTS[1], { button: 'secondary' });
    expect(rig.layer.controller.state).toBe('idle');
    expect(rig.drawings).toEqual([]);
  });

  it('right_click_does_nothing_while_drawing_with_a_tool', () => {
    const rig = new DrawingRig();
    rig.arm('rectangle');
    rig.send('down', POINTS[0], { button: 'secondary' });
    expect(rig.events('contextMenu')).toEqual([]);
  });

  it('keep_drawing_off_returns_to_the_crosshair_after_each_drawing', () => {
    for (const tool of ['rectangle', 'brush', 'horizontal_line', 'path'] as const) {
      const rig = new DrawingRig({ keepDrawing: false });
      placeEvery(rig, tool);
      expect(rig.drawings, tool).toHaveLength(1);
      expect(rig.frame().drawings.armed, `${tool} disarms`).toBeNull();
    }
    // The ruler never counts: it is a measurement.
    const rig = new DrawingRig({ keepDrawing: false });
    rig.arm('ruler');
    rig.drag(POINTS[0], 120, 80);
    expect(rig.frame().drawings.armed).toBe('ruler');
  });
});

describe('the_ruler_stays_out_of_the_undo_history', () => {
  it('measures with no drawing and no command, until the next press', () => {
    const rig = new DrawingRig();
    rig.arm('ruler');
    rig.drag(POINTS[0], 120, 80);
    expect(rig.batches).toEqual([]);
    expect(rig.drawings).toEqual([]);
    const ruler = rig.layer.controller.ruler();
    expect(ruler?.stretching).toBe(false);
    expect(ruler === null ? null : rig.at(ruler.b).x).toBeCloseTo(POINTS[0].x + 120, 0);
    rig.press(POINTS[3]);
    expect(
      rig.layer.controller.ruler()?.stretching ?? null,
      'the next press puts it away',
    ).not.toBe(false);
    rig.release(POINTS[3]);
    rig.key('Escape');
    rig.key('Escape');
    expect(rig.layer.controller.ruler()).toBeNull();
  });

  it('click_click_measures_too', () => {
    const rig = new DrawingRig();
    rig.arm('ruler');
    rig.click(POINTS[0]);
    rig.send('move', POINTS[1], { button: null });
    expect(rig.layer.controller.ruler()?.stretching).toBe(true);
    rig.click(POINTS[1]);
    expect(rig.layer.controller.ruler()?.stretching).toBe(false);
    expect(rig.batches).toEqual([]);
  });
});

describe('selecting and editing', () => {
  it('every_placed_tool_can_be_selected_moved_and_deleted', () => {
    for (const spec of RIG_TOOLS.filter((tool) => tool.id !== 'text')) {
      const rig = new DrawingRig();
      placeEvery(rig, spec.id);
      rig.arm(null);
      const [drawn] = rig.drawings as Drawing[];
      if (drawn === undefined) throw new Error(spec.id);
      rig.select([]);
      const on = rig.at(drawn.anchors[0] as Anchor);
      rig.click(on);
      expect(rig.selected(), `${spec.id} picked`).toEqual([drawn.id]);
      rig.drag(on, 30, 25);
      expect(rig.batches.at(-1)?.[0]?.kind, `${spec.id} moved`).toBe('set_anchors');
      rig.key('Delete');
      expect(rig.drawings, `${spec.id} deleted`).toEqual([]);
      expect(rig.batches.at(-1)?.[0]?.kind).toBe('delete');
    }
  });

  it('every_handle_of_every_tool_reshapes_it', () => {
    for (const spec of [LINE, BOX]) {
      const drawing: Drawing = { id: 'it', tool: spec.id, anchors: [at(300, 260), at(340, 290)] };
      const rig = new DrawingRig({ drawings: [drawing] });
      rig.select(['it']);
      const ctx = rig.context();
      const geometry = spec.geometry(drawing, ctx) as never;
      for (const handle of spec.handles(geometry)) {
        rig.set([drawing]);
        rig.select(['it']);
        rig.batches.length = 0;
        rig.drag(handle, 25, 18);
        expect(rig.batches, `${spec.id} ${JSON.stringify(handle.part)}`).toHaveLength(1);
        expect(rig.drawing('it').anchors).not.toEqual(drawing.anchors);
      }
    }
  });

  it('a_press_that_wobbles_within_the_click_distance_is_a_click', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    const on = middle(rig, aLine());
    rig.press(on);
    rig.send('move', plus(on, 3, 2), { button: null, pressed: true });
    rig.release(plus(on, 3, 2));
    expect(rig.selected()).toEqual(['line']);
    expect(rig.batches, 'nothing moved').toEqual([]);
  });

  it('a_locked_drawing_selects_but_does_not_move', () => {
    const rig = new DrawingRig({ drawings: [aLine('line', { locked: true })] });
    const from = middle(rig, aLine());
    rig.click(from);
    expect(rig.selected()).toEqual(['line']);
    rig.drag(from, 80, 0);
    expect(rig.batches).toEqual([]);
    expect(rig.offset(), 'a drag on it pans the chart').toBeGreaterThan(0);
  });

  it('locked_drawings_report_locked_hits', () => {
    const rig = new DrawingRig({ drawings: [aLine('line', { locked: true })] });
    rig.send('move', middle(rig, aLine()), { button: null });
    expect(rig.layer.controller.hover()).toMatchObject({ id: 'line', locked: true });
  });

  it('hidden_and_out_of_timeframe_drawings_are_neither_drawn_nor_picked', () => {
    const hidden = aLine('hidden', { hidden: true });
    const daily = line('daily', at(305, 262), at(345, 292), { visibility: { hours: false } });
    const rig = new DrawingRig({ drawings: [hidden, daily] });
    rig.click(middle(rig, hidden));
    rig.click(middle(rig, daily));
    expect(rig.selected()).toEqual([]);
    const { context } = { context: rig.context() };
    const input = {
      drawings: rig.drawings,
      selected: [],
      armed: null,
      keepDrawing: true,
      cursor: { ...CURSOR, editsDrawings: true },
      timeframe: '1h',
      context,
    } as const;
    expect(rig.layer.controller.hitTest(middle(rig, hidden), input)).toBeNull();
    expect(rig.layer.controller.hitTest(middle(rig, daily), input), 'not on hours').toBeNull();
    expect(
      rig.layer.controller.hitTest(middle(rig, daily), { ...input, timeframe: '1D' }),
      'on days',
    ).toBe('daily');
  });

  it('shift_click_builds_a_selection_that_moves_together_in_one_step', () => {
    const first = aLine('one');
    const second = line('two', at(300, 240), at(340, 250));
    const rig = new DrawingRig({ drawings: [first, second] });
    rig.click(middle(rig, first));
    rig.send('down', middle(rig, second), { shiftKey: true });
    rig.send('up', middle(rig, second), { shiftKey: true });
    expect(rig.selected()).toEqual(['one', 'two']);
    rig.drag(middle(rig, first), 40, 0);
    expect(rig.batches).toHaveLength(1);
    expect(rig.batches[0]?.map((command) => command.kind)).toEqual(['set_anchors', 'set_anchors']);
    // Shift-clicking one again takes it out.
    rig.send('down', middle(rig, rig.drawing('two')), { shiftKey: true });
    rig.send('up', middle(rig, rig.drawing('two')), { shiftKey: true });
    expect(rig.selected()).toEqual(['one']);
  });

  it('double_clicking_a_drawing_asks_for_its_properties', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    const on = middle(rig, aLine());
    rig.click(on);
    rig.click(on);
    expect(rig.events('drawingPropertiesRequested')).toEqual([{ id: 'line' }]);
    // A locked one has none.
    const locked = new DrawingRig({ drawings: [aLine('line', { locked: true })] });
    locked.click(on);
    locked.click(on);
    expect(locked.events('drawingPropertiesRequested')).toEqual([]);
  });

  it('a_double_click_on_a_selected_line_still_opens_its_properties', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    rig.select(['line']);
    // On the line, clear of its text's place above the middle.
    const on = rig.at(at(310, 267.5));
    rig.click(on);
    rig.click(on);
    expect(rig.events('drawingPropertiesRequested')).toEqual([{ id: 'line' }]);
    expect(rig.events('textEditRequested')).toEqual([]);
  });

  it('enter_asks_for_the_one_selected_drawings_properties', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    rig.select(['line']);
    expect(rig.key('Enter')).toBe(true);
    expect(rig.events('drawingPropertiesRequested')).toEqual([{ id: 'line' }]);
  });

  it('deleting_skips_locked_drawings', () => {
    const rig = new DrawingRig({
      drawings: [
        aLine('free'),
        line('locked', at(300, 240), at(340, 250), { locked: true }),
        line('free2', at(290, 245), at(330, 255)),
      ],
    });
    rig.select(['free', 'locked', 'free2']);
    expect(rig.key('Delete')).toBe(true);
    expect(rig.drawings.map((row) => row.id)).toEqual(['locked']);
    expect(rig.batches).toHaveLength(1);
    expect(
      rig.batches[0]?.map((command) => (command.kind === 'delete' ? command.index : -1)),
    ).toEqual([2, 0]);
    expect(rig.selected()).toEqual([]);
  });

  it('an_end_of_an_unselected_trend_line_reshapes_it_without_selecting_it_first', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    const end = rig.at(at(340, 290));
    rig.drag(end, 0, -30);
    expect(rig.drawing('line').anchors[0]).toEqual(at(300, 260));
    expect(rig.drawing('line').anchors[1]?.time).toBe(340 * HOUR);
    expect(rig.drawing('line').anchors[1]?.price).toBeGreaterThan(290);
  });

  it('a_selected_line_invites_text_and_a_click_on_the_invitation_opens_the_editor', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    rig.select(['line']);
    const centre = middle(rig, aLine());
    rig.click({ x: centre.x, y: centre.y - 14 });
    const [request] = rig.events('textEditRequested');
    expect(request?.isNew).toBe(false);
    expect(request?.drawing.id).toBe('line');
    // Locked, it invites nothing.
    const locked = new DrawingRig({ drawings: [aLine('line', { locked: true })] });
    locked.select(['line']);
    locked.click({ x: centre.x, y: centre.y - 14 });
    expect(locked.events('textEditRequested')).toEqual([]);
  });

  it('a_shape_is_rebuilt_only_when_it_or_the_view_changes', () => {
    let built = 0;
    const counted: ToolSpec = {
      ...LINE,
      geometry: (drawing, ctx) => {
        built += 1;
        return LINE.geometry(drawing, ctx);
      },
    } as ToolSpec;
    const rig = new DrawingRig({ tools: [counted], drawings: [aLine()] });
    const before = built;
    for (let move = 0; move < 10; move += 1)
      rig.send('move', { x: 100 + move * 30, y: 400 }, { button: null });
    expect(built, 'hover moves reuse the shape').toBe(before);
    rig.wheel(rig.inPlot(), 0, -100);
    rig.send('move', { x: 100, y: 400 }, { button: null });
    expect(built, 'a zoom rebuilds it').toBeGreaterThan(before);
  });
});

describe('with the chart', () => {
  it('a_click_on_empty_plot_clears_the_selection_and_a_pan_does_not', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    rig.select(['line']);
    rig.drag({ x: 120, y: 420 }, 90, 0);
    expect(rig.offset(), 'empty plot pans').toBeGreaterThan(0);
    expect(rig.selected(), 'a pan keeps the selection').toEqual(['line']);
    rig.click({ x: 120, y: 420 });
    expect(rig.selected(), 'a click clears it').toEqual([]);
  });

  it('a_drag_on_a_drawing_never_pans', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    rig.drag(middle(rig, aLine()), 120, 0);
    expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    expect(rig.cursor()).toBe('move');
  });

  it('right_click_opens_a_menu_on_a_drawing_and_reports_the_background_for_the_chart_menu', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    rig.send('down', middle(rig, aLine()), { button: 'secondary' });
    rig.send('down', { x: 120, y: 420 }, { button: 'secondary' });
    expect(rig.events('contextMenu').map((menu) => menu.target)).toEqual([
      { kind: 'drawing', id: 'line' },
      { kind: 'plot' },
    ]);
  });

  it('a_finger_reaches_a_handle_twenty_pixels_away', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    rig.select(['line']);
    const end = rig.at(at(340, 290));
    const off = { x: end.x + 14, y: end.y + 14 };
    rig.drag(off, 0, -40, { kind: 'touch' });
    expect(rig.drawing('line').anchors[1]?.price, 'the end moved').toBeGreaterThan(290);
    expect(rig.drawing('line').anchors[0], 'and only the end').toEqual(at(300, 260));
    // A mouse that far away misses it.
    const mouse = new DrawingRig({ drawings: [aLine()] });
    mouse.select(['line']);
    mouse.drag(off, 0, -40);
    expect(mouse.drawing('line')).toEqual(aLine());
  });

  it('a_finger_places_by_tap_tap_and_by_drag', () => {
    const rig = new DrawingRig();
    rig.arm('trend_line');
    rig.click(POINTS[0], { kind: 'touch' });
    rig.click(POINTS[1], { kind: 'touch' });
    rig.drag(POINTS[2], 80, 60, { kind: 'touch' });
    expect(rig.drawings).toHaveLength(2);
    expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
  });

  it('edits_repaint_the_scene_only_when_they_begin_and_end', () => {
    const rig = new DrawingRig({ drawings: [aLine()] });
    const from = middle(rig, aLine());
    const scenes = (): number => rig.paint().scene.displayList().length;
    rig.press(from);
    rig.dragTo(from, plus(from, 30, 0));
    // Mid-drag: a further move repaints the overlay, never the scene.
    rig.send('move', plus(from, 40, 0), { button: null, pressed: true });
    rig.engine.repaint(['tool']);
    expect(scenes(), 'nothing to repaint on the scene').toBe(0);
    rig.release(plus(from, 40, 0));
  });
});
