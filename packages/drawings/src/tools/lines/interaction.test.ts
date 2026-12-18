// End-to-end interaction tests for all seven v1 line tools through `DrawingRig`, by mouse and by
// touch: placement, hitting, selection, body drag, handle drag, axis tags, hover handles, Shift
// angle snapping and inline text invitation.
import { type Point, RecordingContext } from '@md/chart/api';
import { gather, plus } from '@md/chart/testing';
import { DEFAULT_VIEWPORT } from '@md/core/chart/viewport';
import type { Anchor, Drawing, V1DrawingToolId } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import { DrawingRig } from '../../framework/testing.ts';
import {
  CROSSLINE_TOOL,
  EXTENDED_LINE_TOOL,
  HORIZONTAL_LINE_TOOL,
  HORIZONTAL_RAY_TOOL,
  LINE_TOOL_SPECS,
  type LineGeometry,
  RAY_TOOL,
  TREND_LINE_TOOL,
  VERTICAL_LINE_TOOL,
} from './index.ts';

type LineToolId = Extract<
  V1DrawingToolId,
  | 'trend_line'
  | 'ray'
  | 'extended_line'
  | 'horizontal_line'
  | 'horizontal_ray'
  | 'vertical_line'
  | 'crossline'
>;

const TWO_POINT_TOOLS: readonly LineToolId[] = ['trend_line', 'ray', 'extended_line'];
const SINGLE_POINT_TOOLS: readonly LineToolId[] = [
  'horizontal_line',
  'horizontal_ray',
  'vertical_line',
  'crossline',
];
const ALL_LINE_TOOLS: readonly LineToolId[] = [...TWO_POINT_TOOLS, ...SINGLE_POINT_TOOLS];

const P1: Point = { x: 200, y: 240 };
const P2: Point = { x: 360, y: 160 };

function makeRig(): DrawingRig {
  return new DrawingRig({ tools: LINE_TOOL_SPECS });
}

function paintedLayer(
  rig: DrawingRig,
  id: 'drawings' | 'drawing-tags' | 'drawing-edit',
): RecordingContext {
  const layer = rig.layer.layers.find((each) => each.id === id);
  if (layer === undefined) throw new Error(`missing layer ${id}`);
  const ctx = new RecordingContext();
  layer.paint(ctx, rig.frame());
  return ctx;
}

/** A point on `drawing`'s visible stroke, well clear of its handles, so clicking picks the body. */
function bodyHitPoint(rig: DrawingRig, drawing: Drawing): Point {
  const ctx = rig.context();
  const geom = rig.layer.controller.geometry(drawing, ctx) as LineGeometry | null;
  if (geom === null || geom.lines.length === 0) throw new Error(`no geometry for ${drawing.tool}`);
  const [segment] = geom.lines;
  const [from, to] = segment ?? [];
  if (from === undefined || to === undefined) throw new Error('expected segment');
  const candidates = [0.25, 0.75, 0.5, 0.15, 0.85].map((t) => ({
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
  }));
  const clear = candidates.find((pt) =>
    geom.handles.every((handle) => Math.hypot(handle.x - pt.x, handle.y - pt.y) > 28),
  );
  return clear ?? candidates[0] ?? from;
}

/** A point offset perpendicular to the first visible segment by `distance` pixels. */
function offsetFromBody(rig: DrawingRig, drawing: Drawing, distance: number): Point {
  const on = bodyHitPoint(rig, drawing);
  const ctx = rig.context();
  const geom = rig.layer.controller.geometry(drawing, ctx) as LineGeometry | null;
  const [from, to] = geom?.lines[0] ?? [];
  if (from === undefined || to === undefined) return plus(on, 0, distance);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) return plus(on, 0, distance);
  return { x: on.x + (-dy / len) * distance, y: on.y + (dx / len) * distance };
}

function placeTool(rig: DrawingRig, tool: LineToolId, touch: boolean): Drawing {
  const opts = touch ? ({ kind: 'touch' } as const) : {};
  rig.arm(tool);
  if (TWO_POINT_TOOLS.includes(tool)) {
    rig.click(P1, opts);
    rig.click(P2, opts);
  } else {
    rig.click(P1, opts);
  }
  rig.arm(null);
  const [created] = rig.drawings as Drawing[];
  if (created === undefined) throw new Error(`expected ${tool} to be created`);
  return created;
}

describe('all 7 line tools through DrawingRig — mouse', () => {
  for (const tool of ALL_LINE_TOOLS) {
    it(`${tool}: place, hit, select, edit body and handles by mouse`, () => {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      expect(created.tool).toBe(tool);
      expect(rig.batches).toHaveLength(1);
      expect(rig.batches[0]?.[0]?.kind).toBe('create');
      expect(rig.selected()).toEqual([created.id]);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);

      // Painted on the scene canvas with balanced saveDepth.
      const scene = paintedLayer(rig, 'drawings');
      expect(gather(scene.displayList()).segments.length).toBeGreaterThan(0);
      expect(scene.saveDepth()).toBe(0);

      // Deselect, then hit and select by clicking on the body.
      rig.select([]);
      const onBody = bodyHitPoint(rig, created);
      rig.click(onBody);
      expect(rig.selected()).toEqual([created.id]);

      // Drag the body: updates anchors in one batch without panning the chart.
      const beforeBody = created.anchors.map((a) => ({ ...a }));
      rig.batches.length = 0;
      rig.drag(onBody, 35, -25);
      expect(rig.batches).toHaveLength(1);
      expect(rig.batches[0]?.[0]?.kind).toBe('set_anchors');
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
      const afterBody = rig.drawing(created.id);
      if (tool === 'horizontal_line') {
        expect(afterBody.anchors[0]?.time).toBe(beforeBody[0]?.time);
        expect(afterBody.anchors[0]?.price).toBeGreaterThan(beforeBody[0]?.price ?? 0);
      } else if (tool === 'vertical_line') {
        expect(afterBody.anchors[0]?.price).toBe(beforeBody[0]?.price);
        expect(afterBody.anchors[0]?.time).toBeGreaterThan(beforeBody[0]?.time ?? 0);
      } else {
        expect(afterBody.anchors).not.toEqual(beforeBody);
      }

      // Drag each handle of the selected drawing.
      const ctx = rig.context();
      const geom = rig.layer.controller.geometry(afterBody, ctx) as LineGeometry;
      expect(geom.handles.length).toBeGreaterThan(0);
      for (const handle of geom.handles) {
        const snap = rig.drawing(created.id).anchors.map((a) => ({ ...a }));
        rig.batches.length = 0;
        rig.drag(handle, 24, 24);
        expect(rig.batches).toHaveLength(1);
        expect(rig.batches[0]?.[0]?.kind).toBe('set_anchors');
        const updated = rig.drawing(created.id);
        if (tool === 'horizontal_line') {
          expect(updated.anchors[0]?.time).toBe(snap[0]?.time);
          expect(updated.anchors[0]?.price).not.toBe(snap[0]?.price);
        } else if (tool === 'vertical_line') {
          expect(updated.anchors[0]?.price).toBe(snap[0]?.price);
          expect(updated.anchors[0]?.time).not.toBe(snap[0]?.time);
        } else if (TWO_POINT_TOOLS.includes(tool) && handle.part.kind === 'anchor') {
          const otherIndex = 1 - handle.part.index;
          expect(updated.anchors[otherIndex]).toEqual(snap[otherIndex]);
          expect(updated.anchors[handle.part.index]).not.toEqual(snap[handle.part.index]);
        } else {
          expect(updated.anchors).not.toEqual(snap);
        }
      }
    });
  }

  it('two-point lines can also be placed by dragging out', () => {
    for (const tool of TWO_POINT_TOOLS) {
      const rig = makeRig();
      rig.arm(tool);
      rig.drag(P1, P2.x - P1.x, P2.y - P1.y);
      expect(rig.drawings).toHaveLength(1);
      expect((rig.drawings[0] as Drawing).tool).toBe(tool);
      expect(rig.batches).toHaveLength(1);
    }
  });

  it('axis tags paint for horizontal_line, horizontal_ray, vertical_line and crossline', () => {
    const expectedTagCounts: readonly (readonly [LineToolId, number])[] = [
      ['trend_line', 0],
      ['ray', 0],
      ['extended_line', 0],
      ['horizontal_line', 1],
      ['horizontal_ray', 1],
      ['vertical_line', 1],
      ['crossline', 2],
    ];
    for (const [tool, count] of expectedTagCounts) {
      const rig = makeRig();
      placeTool(rig, tool, false);
      const tags = gather(paintedLayer(rig, 'drawing-tags').displayList()).texts;
      expect(tags, tool).toHaveLength(count);
    }
  });
});

describe('all 7 line tools through DrawingRig — touch', () => {
  for (const tool of ALL_LINE_TOOLS) {
    it(`${tool}: place, coarse-hit, select and edit by touch`, () => {
      const rig = makeRig();
      const created = placeTool(rig, tool, true);
      expect(created.tool).toBe(tool);
      expect(rig.drawings).toHaveLength(1);
      expect(rig.selected()).toEqual([created.id]);

      // Deselect and tap 14 px off the stroke: within touch's 20 px tolerance, outside mouse's 7 px.
      rig.select([]);
      const nearBody = offsetFromBody(rig, created, 14);
      rig.click(nearBody);
      expect(rig.selected(), `${tool} mouse misses 14 px away`).toEqual([]);
      rig.click(nearBody, { kind: 'touch' });
      expect(rig.selected(), `${tool} touch hits 14 px away`).toEqual([created.id]);

      // Drag the first handle from 14 px away by touch: reshapes without panning.
      const geom = rig.layer.controller.geometry(created, rig.context()) as LineGeometry;
      const firstHandle = geom.handles[0];
      if (firstHandle === undefined) throw new Error('expected handle');
      const touchOffset = plus(firstHandle, 10, 10); // ~14.1 px away
      const before = created.anchors.map((a) => ({ ...a }));
      rig.batches.length = 0;
      rig.drag(touchOffset, 28, -28, { kind: 'touch' });
      expect(rig.batches, `${tool} touch handle drag`).toHaveLength(1);
      expect(rig.drawing(created.id).anchors).not.toEqual(before);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);

      // Drag body by touch from a clear point on the stroke.
      const updated = rig.drawing(created.id);
      const bodyPt = bodyHitPoint(rig, updated);
      const beforeMove = updated.anchors.map((a) => ({ ...a }));
      rig.batches.length = 0;
      rig.drag(bodyPt, -30, 20, { kind: 'touch' });
      expect(rig.batches, `${tool} touch body drag`).toHaveLength(1);
      expect(rig.drawing(created.id).anchors).not.toEqual(beforeMove);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    });
  }

  it('two-point lines can be placed by touch drag', () => {
    for (const tool of TWO_POINT_TOOLS) {
      const rig = makeRig();
      rig.arm(tool);
      rig.drag(P1, P2.x - P1.x, P2.y - P1.y, { kind: 'touch' });
      expect(rig.drawings).toHaveLength(1);
      expect((rig.drawings[0] as Drawing).tool).toBe(tool);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    }
  });
});

describe('line tool behaviors in DrawingRig', () => {
  it('trend_line ends can be grabbed without selecting first, while ray and extended_line require selection', () => {
    for (const tool of TWO_POINT_TOOLS) {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      rig.select([]);
      const end = rig.at(created.anchors[1] as Anchor);
      const beforeA = { ...(created.anchors[0] as Anchor) };
      rig.drag(end, 0, -40);
      const after = rig.drawing(created.id);
      if (tool === 'trend_line') {
        // Only the grabbed end moved.
        expect(after.anchors[0]).toEqual(beforeA);
        expect(after.anchors[1]?.price).toBeGreaterThan(created.anchors[1]?.price ?? 0);
      } else {
        // Without handlesOnHover, dragging on the unselected end moves the whole body.
        expect(after.anchors[0]?.price).toBeGreaterThan(beforeA.price);
        expect(after.anchors[1]?.price).toBeGreaterThan(created.anchors[1]?.price ?? 0);
      }
    }
  });

  it('Shift snaps trend_line, ray and extended_line to multiples of 45 degrees during placement', () => {
    for (const tool of TWO_POINT_TOOLS) {
      const rig = makeRig();
      rig.arm(tool);
      rig.click(P1);
      const slightlyOff = plus(P1, 140, 10);
      rig.send('move', slightlyOff, { button: null, shiftKey: true });
      rig.send('down', slightlyOff, { shiftKey: true });
      rig.send('up', slightlyOff, { shiftKey: true });
      const [drawn] = rig.drawings as Drawing[];
      const [a, b] = (drawn?.anchors ?? []).map((anchor) => rig.at(anchor));
      expect(b?.y, `${tool} snapped horizontal`).toBeCloseTo(a?.y ?? 0, 5);
    }
  });

  it('clicking the Add text invitation opens inline text editing for text-capable lines and not crossline', () => {
    const withText: readonly LineToolId[] = [
      'trend_line',
      'ray',
      'extended_line',
      'horizontal_line',
      'horizontal_ray',
      'vertical_line',
    ];
    for (const tool of withText) {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      const geom = rig.layer.controller.geometry(created, rig.context()) as LineGeometry;
      expect(geom.textBox, `${tool} has a textBox`).not.toBeNull();
      if (geom.textBox === null) continue;
      const center: Point = {
        x: geom.textBox.x + geom.textBox.width / 2,
        y: geom.textBox.y + geom.textBox.height / 2,
      };
      rig.click(center);
      expect(rig.sentOf('textEditRequested'), `${tool} opens text editor`).toHaveLength(1);
    }

    // Crossline has no inline text.
    const crossRig = makeRig();
    const cross = placeTool(crossRig, 'crossline', false);
    const crossGeom = crossRig.layer.controller.geometry(cross, crossRig.context()) as LineGeometry;
    expect(crossGeom.textBox).toBeNull();
    expect(CROSSLINE_TOOL.textBox).toBeUndefined();
    expect(TREND_LINE_TOOL.textBox).toBeDefined();
    expect(RAY_TOOL.textBox).toBeDefined();
    expect(EXTENDED_LINE_TOOL.textBox).toBeDefined();
    expect(HORIZONTAL_LINE_TOOL.textBox).toBeDefined();
    expect(HORIZONTAL_RAY_TOOL.textBox).toBeDefined();
    expect(VERTICAL_LINE_TOOL.textBox).toBeDefined();
  });

  it('a dragged end lands under the pointer and the other end stays', () => {
    for (const tool of TWO_POINT_TOOLS) {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      const end = rig.at(created.anchors[1] as Anchor);
      rig.drag(end, 30, 20);
      const after = rig.drawing(created.id);
      expect(after.anchors[0], tool).toEqual(created.anchors[0]);
      expect(after.anchors[1], tool).toEqual(rig.anchorAt(plus(end, 30, 20)));
    }
  });

  it('a horizontal ray moves in time and price, where a horizontal line keeps its time', () => {
    for (const tool of ['horizontal_ray', 'horizontal_line'] as const) {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      const from = rig.at(created.anchors[0] as Anchor);
      const press = plus(from, 120, 0);
      rig.drag(press, 60, 30);
      const [moved] = rig.drawing(created.id).anchors;
      expect(moved?.price, tool).toBeCloseTo(rig.anchorAt(plus(from, 0, 30)).price, 6);
      if (tool === 'horizontal_ray') {
        expect(rig.at(moved as Anchor).x).toBeCloseTo(from.x + 60, 0);
      } else {
        expect(moved?.time).toBe(created.anchors[0]?.time);
      }
    }
  });
});
