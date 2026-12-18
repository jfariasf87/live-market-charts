// Ported from DegenView src/ui/drawing/layer/tests/mod.rs (the menu's and the toolbar's actions),
// src/ui/drawing/layer/menu.rs (tests) and src/workspace/drawing/mod.rs (tests) (GPL-3.0-only).
// What the toolbar, the menu and the rail do to drawings, as the batches they make: each is one
// step, and each leaves alone what it must (a locked drawing, a row a newer version wrote).
import { Rig } from '@md/chart/testing';
import { applyBatch } from '@md/core/drawing/model';
import { createDrawingLayer, pointOf } from '@md/drawings/framework';
import { V1_TOOLS } from '@md/drawings/registry';
import type { Anchor, Drawing, DrawingCommandBatch, StoredDrawing } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import {
  canPasteStyle,
  copiedStyle,
  DUPLICATE_OFFSET,
  deleteCommands,
  duplicateCommands,
  hideCommands,
  isPriceLine,
  lockAllCommands,
  lockCommands,
  lockState,
  nearestSegment,
  pasteStyleCommands,
  removeAllCommands,
  removeAllMessage,
  reorderCommands,
  setAnchorsCommand,
  withInsertedVertex,
  withoutVertex,
} from './actions.ts';
import { toolContextOf } from './place.ts';

const T0 = 1_700_000_000_000;
const HOUR = 3_600_000;

/** DegenView's `anchor(time, price)`: hours past T0. */
function anchor(hours: number, price: number): Anchor {
  return { time: T0 + hours * HOUR, price };
}

/** A chart with the app's drawing layer on it, holding `drawings`. */
function chart(drawings: readonly StoredDrawing[] = []) {
  let next = 0;
  const layer = createDrawingLayer({
    tools: V1_TOOLS,
    newId: () => {
      next += 1;
      return `n${next}`;
    },
  });
  const rig = new Rig({ port: layer });
  let list: StoredDrawing[] = [...drawings];
  rig.engine.setDrawings(list);
  rig.engine.on('drawingCommands', (batch) => {
    list = applyBatch(list, batch).drawings;
    rig.engine.setDrawings(list);
  });
  rig.paint();
  return { rig, context: () => toolContextOf(rig.frame()), list: () => list };
}

/** Every rig is the same window over the same bars: where a point of it is in market terms. */
const SCREEN = chart();
function at(x: number, y: number): Anchor {
  const { projection } = SCREEN.rig.frame();
  return { time: projection.timeAt(projection.indexAt(x)), price: projection.priceAt(y) };
}

/** DegenView's `rect_with(dx)`: a rectangle `dx` px along. */
function rectWith(id: string, dx: number): Drawing {
  return { id, tool: 'rectangle', anchors: [at(150 + dx, 150), at(230 + dx, 230)] };
}

/** The set `batch` leaves; a test of a batch that must exist. */
function after(list: readonly StoredDrawing[], batch: DrawingCommandBatch | null): StoredDrawing[] {
  if (batch === null) throw new Error('no batch');
  return applyBatch(list, batch).drawings;
}

const ids = (list: readonly StoredDrawing[]) => list.map((row) => row.id);

describe('the drawing menu and toolbar (layer/tests/mod.rs)', () => {
  it('vertices_can_be_inserted_and_removed_but_not_below_the_minimum', () => {
    const path: Drawing = {
      id: '1',
      tool: 'path',
      anchors: [anchor(0, 1), anchor(10, 2), anchor(20, 3)],
    };
    const longer = withInsertedVertex(path, 0, anchor(5, 9));
    expect(longer?.anchors[1]).toEqual(anchor(5, 9));
    expect(longer?.anchors).toHaveLength(4);
    const shorter = longer === null ? null : withoutVertex(longer, 1);
    expect(shorter?.anchors).toHaveLength(3);
    const two = shorter === null ? null : withoutVertex(shorter, 0);
    expect(two === null ? 'none' : withoutVertex(two, 0), 'a path keeps two vertices').toBeNull();
    expect(withInsertedVertex(path, 9, anchor(0, 0))).toBeNull();
    const rect: Drawing = { id: '2', tool: 'rectangle', anchors: [anchor(0, 1), anchor(10, 2)] };
    expect(withInsertedVertex(rect, 0, anchor(1, 1))).toBeNull();
    expect(withoutVertex(rect, 0)).toBeNull();
    // A closed polyline keeps three: not a tool of this build, so there is none to keep.
  });

  it('a_duplicate_is_offset_unlocked_and_has_its_own_id', () => {
    const original: Drawing = {
      id: '4',
      tool: 'trend_line',
      anchors: [at(200, 150), at(420, 260)],
      locked: true,
    };
    const { context } = chart([original]);
    const ctx = context();
    const { batch, created } = duplicateCommands([original], ['4'], () => '9', ctx);
    const copy = (after([original], batch)[1] as Drawing) ?? null;
    expect(copy.id).toBe('9');
    expect(created).toEqual(['9']);
    expect(copy.locked).toBeUndefined();
    const before = pointOf(original.anchors[0] as Anchor, ctx);
    const moved = pointOf(copy.anchors[0] as Anchor, ctx);
    expect(
      Math.hypot(moved.x - before.x - DUPLICATE_OFFSET.x, moved.y - before.y - DUPLICATE_OFFSET.y),
    ).toBeLessThan(0.5);
  });

  it('duplicating_copies_each_selected_drawing_offset_and_selects_the_copies_in_one_step', () => {
    const a = rectWith('1', 0);
    const b = rectWith('2', 300);
    const { context } = chart([a, b]);
    let next = 2;
    const { batch, created } = duplicateCommands(
      [a, b],
      ['1', '2'],
      () => {
        next += 1;
        return String(next);
      },
      context(),
    );
    const list = after([a, b], batch);
    expect(list).toHaveLength(4);
    expect(batch, 'one step').toHaveLength(2);
    expect(created, 'the copies are selected').toEqual(['3', '4']);
    expect(list[2]?.tool).toBe('rectangle');
    expect((list[2] as Drawing).anchors).not.toEqual(a.anchors);
    expect((list[0] as Drawing).anchors, 'the originals stay put').toEqual(a.anchors);
    // A ruler is a measurement: it is never a drawing to copy, and nothing is no step.
    expect(duplicateCommands([a, b], [], () => 'x', context()).batch).toBeNull();
  });

  it('lock_hide_and_unhide_are_edits_and_leave_the_drawing_in_place', () => {
    let list: StoredDrawing[] = [rectWith('1', 0), rectWith('2', 300)];
    let steps = 0;
    const run = (batch: DrawingCommandBatch | null) => {
      list = after(list, batch);
      steps += 1;
    };
    run(lockCommands(list, ['1', '2']));
    expect(list.every((row) => (row as Drawing).locked === true)).toBe(true);
    run(lockCommands(list, ['1', '2']));
    expect(list.every((row) => (row as Drawing).locked !== true)).toBe(true);
    run(hideCommands(list, ['1']));
    expect((list[0] as Drawing).hidden).toBe(true);
    expect(list, 'hidden is not deleted').toHaveLength(2);
    expect(steps, 'each was one step').toBe(3);
    // A selection partly locked is locked whole.
    const mixed = after(list, lockCommands(list, ['2']));
    expect(lockCommands(mixed, ['1', '2'])).toEqual([
      { kind: 'lock', id: '1', locked: true, previous: false },
    ]);
  });

  it('deleting_skips_locked_drawings', () => {
    let list: StoredDrawing[] = [rectWith('1', 0), rectWith('2', 300)];
    list = after(list, lockCommands(list, ['2']));
    list = after(list, deleteCommands(list, ['1', '2']));
    expect(ids(list)).toEqual(['2']);
    expect(deleteCommands(list, ['2']), 'nothing to delete is no step').toBeNull();
  });

  it('bring_forward_and_send_backward_reorder_the_stack', () => {
    let list: StoredDrawing[] = [rectWith('a', 0), rectWith('b', 300), rectWith('c', 600)];
    list = after(list, reorderCommands(list, ['a'], 'forward'));
    expect(ids(list)).toEqual(['b', 'a', 'c']);
    list = after(list, reorderCommands(list, ['a'], 'to_front'));
    expect(ids(list)).toEqual(['b', 'c', 'a']);
    list = after(list, reorderCommands(list, ['a'], 'backward'));
    expect(ids(list)).toEqual(['b', 'a', 'c']);
    list = after(list, reorderCommands(list, ['c'], 'to_back'));
    expect(ids(list)).toEqual(['c', 'b', 'a']);
    // A group keeps its own order.
    list = after(list, reorderCommands(list, ['c', 'b'], 'to_front'));
    expect(ids(list)).toEqual(['a', 'c', 'b']);
    list = after(list, reorderCommands(list, ['c', 'b'], 'to_back'));
    expect(ids(list)).toEqual(['c', 'b', 'a']);
    list = after(list, reorderCommands(list, ['c', 'b'], 'forward'));
    expect(ids(list)).toEqual(['a', 'c', 'b']);
    // Already at the top, a step forward is no step.
    expect(reorderCommands(list, ['b'], 'forward')).toBeNull();

    // The topmost drawing is the one picked where two overlap.
    const first = rectWith('first', 0);
    const second = rectWith('second', 0);
    const overlap = chart([first, second]);
    const edge = { x: 150, y: 190 };
    overlap.rig.press(edge);
    overlap.rig.release(edge);
    expect(overlap.rig.frame().drawings.selected).toEqual(['second']);
    const moved = after(overlap.list(), reorderCommands(overlap.list(), ['first'], 'to_front'));
    overlap.rig.engine.setDrawings(moved);
    overlap.rig.engine.selectDrawings([]);
    overlap.rig.advance(600);
    overlap.rig.press(edge);
    overlap.rig.release(edge);
    expect(overlap.rig.frame().drawings.selected).toEqual(['first']);
  });

  it('style_can_be_copied_and_pasted_onto_the_same_tool_only', () => {
    const styled = {
      ...rectWith('a', 0),
      style: { stroke: { width: 9 }, fill: { color: 0x01020328 } },
    };
    const b = rectWith('b', 300);
    const ellipse: Drawing = { id: 'e', tool: 'ellipse', anchors: [anchor(0, 1), anchor(5, 2)] };
    let list: StoredDrawing[] = [styled, b, ellipse];
    const copied = copiedStyle(list, ['a']);
    expect(copied?.tool).toBe('rectangle');
    expect(copied?.style.stroke?.width).toBe(9);
    if (copied === null) throw new Error('copied');
    expect(canPasteStyle(list, ['b', 'e'], copied), 'an ellipse is not a rectangle').toBe(false);
    const batch = pasteStyleCommands(list, ['b', 'e'], copied);
    expect(batch, 'one step').toHaveLength(1);
    list = after(list, batch);
    expect((list[1] as Drawing).style?.stroke?.width).toBe(9);
    expect((list[1] as Drawing).style?.fill?.color).toBe(0x01020328);
    expect(
      (list[2] as Drawing).style?.stroke?.width,
      'an ellipse is not a rectangle',
    ).toBeUndefined();
    // A locked drawing keeps its style.
    list = after(list, lockCommands(list, ['b']));
    const restored = list.map((row) =>
      row.id === 'b' ? { ...(row as Drawing), style: { stroke: { width: 3 } } } : row,
    );
    expect(pasteStyleCommands(restored, ['b'], copied)).toBeNull();
    expect(canPasteStyle(restored, ['b'], copied)).toBe(false);
    // Copying takes one drawing's style only.
    expect(copiedStyle(list, ['a', 'b'])).toBeNull();
  });

  it('the_menu_adds_and_removes_vertices_of_a_path', () => {
    const path: Drawing = {
      id: 'p',
      tool: 'path',
      anchors: [at(200, 200), at(320, 140), at(440, 230)],
    };
    const { context } = chart([path]);
    const ctx = context();
    const screen = path.anchors.map((each) => pointOf(each, ctx));
    const [p0, p1] = screen as [{ x: number; y: number }, { x: number; y: number }];
    const midpoint = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
    const segment = nearestSegment(screen, false, midpoint);
    expect(segment).toBe(0);
    const inserted = withInsertedVertex(path, segment ?? -1, {
      time: ctx.projection.timeAt(ctx.projection.indexAt(midpoint.x)),
      price: ctx.projection.priceAt(midpoint.y),
    });
    const command = setAnchorsCommand(path, inserted);
    let list: StoredDrawing[] = after([path], command === null ? null : [command]);
    let current = list[0] as Drawing;
    expect(current.anchors).toHaveLength(4);
    const landed = pointOf(current.anchors[1] as Anchor, ctx);
    expect(Math.hypot(landed.x - midpoint.x, landed.y - midpoint.y)).toBeLessThan(2);
    const removed = setAnchorsCommand(current, withoutVertex(current, 1));
    list = after(list, removed === null ? null : [removed]);
    current = list[0] as Drawing;
    expect(current.anchors).toHaveLength(3);
    // Not below the minimum.
    for (let step = 0; step < 3; step += 1) {
      const next = setAnchorsCommand(current, withoutVertex(current, 0));
      if (next !== null) current = after([current], [next])[0] as Drawing;
    }
    expect(current.anchors).toHaveLength(2);
  });

  it('a_line_at_one_price_offers_an_alert_there_and_a_sloped_line_none', () => {
    for (const tool of ['horizontal_line', 'horizontal_ray', 'crossline'] as const) {
      expect(isPriceLine({ id: '1', tool, anchors: [anchor(0, 1)] }), tool).toBe(true);
    }
    for (const tool of ['trend_line', 'ray', 'vertical_line', 'pitchfork'] as const) {
      expect(isPriceLine({ id: '1', tool, anchors: [anchor(0, 1)] }), tool).toBe(false);
    }
  });
});

describe('menu.rs', () => {
  it('the_nearest_segment_is_the_one_whose_start_a_new_vertex_follows', () => {
    const path = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];
    expect(nearestSegment(path, false, { x: 50, y: 3 })).toBe(0);
    expect(nearestSegment(path, false, { x: 97, y: 60 })).toBe(1);
    // A closed loop also has the segment back to the start.
    expect(nearestSegment(path, true, { x: 40, y: 55 })).toBe(2);
    expect(nearestSegment(path.slice(0, 1), false, { x: 0, y: 0 })).toBeNull();
    expect(nearestSegment([], true, { x: 0, y: 0 })).toBeNull();
  });
});

describe('workspace/drawing/mod.rs', () => {
  it('lock_all_and_unlock_all_act_on_every_chart_and_report_their_state', () => {
    // One chart's market here: the page holds one chart.
    let list: StoredDrawing[] = [
      rectWith('1', 0),
      rectWith('2', 300),
      { id: 'new', tool: 'wolfe' },
    ];
    expect(lockState(list)).toEqual({ any: true, allLocked: false });
    list = after(list, lockAllCommands(list, true));
    expect(lockState(list)).toEqual({ any: true, allLocked: true });
    expect(list[2], 'a row a newer version wrote is left as it was').toEqual({
      id: 'new',
      tool: 'wolfe',
    });
    list = after(list, lockAllCommands(list, false));
    expect(lockState(list)).toEqual({ any: true, allLocked: false });
    // Locking nothing is not an edit.
    expect(lockAllCommands([], true)).toBeNull();
    expect(lockState([])).toEqual({ any: false, allLocked: false });
    expect(lockAllCommands(list, false), 'already unlocked').toBeNull();
  });

  it('removes every drawing in one step, and an undo puts each back in its place', () => {
    const list: StoredDrawing[] = [
      rectWith('1', 0),
      { id: 'new', tool: 'wolfe' },
      rectWith('2', 300),
    ];
    const batch = removeAllCommands(list);
    const result = applyBatch(list, batch ?? []);
    expect(ids(result.drawings)).toEqual(['new']);
    expect(ids(applyBatch(result.drawings, result.inverse).drawings)).toEqual(['1', 'new', '2']);
    expect(removeAllCommands([{ id: 'new', tool: 'wolfe' }])).toBeNull();
    expect(removeAllMessage(1)).toBe('1 drawing will be removed from this chart. You can undo it.');
    expect(removeAllMessage(3)).toBe(
      '3 drawings will be removed from this chart. You can undo it.',
    );
  });
});
