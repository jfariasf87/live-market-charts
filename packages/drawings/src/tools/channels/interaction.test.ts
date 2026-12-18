// End-to-end interaction tests for the parallel channel and the four pitchforks through
// `DrawingRig`, by mouse and by touch: placement (clicks, a drag then a click, the preview),
// hitting a stroke or the fill, selection, body and handle drags, and the width a channel keeps.
import type { Point } from '@md/chart/api';
import { RecordingContext } from '@md/chart/api';
import { gather, plus } from '@md/chart/testing';
import { DEFAULT_VIEWPORT } from '@md/core/chart/viewport';
import { channelOffset, pointDistance } from '@md/core/drawing/geometry';
import type { Anchor, Drawing, V1DrawingToolId } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import { DrawingRig } from '../../framework/testing.ts';
import {
  CHANNEL_TOOL_SPECS,
  type ParallelChannelGeometry,
  type PitchforkGeometry,
} from './index.ts';

type ChannelToolId = Extract<
  V1DrawingToolId,
  | 'parallel_channel'
  | 'pitchfork'
  | 'schiff_pitchfork'
  | 'modified_schiff_pitchfork'
  | 'inside_pitchfork'
>;
type Geometry = ParallelChannelGeometry | PitchforkGeometry;

const TOOLS: readonly ChannelToolId[] = CHANNEL_TOOL_SPECS.map((spec) => spec.id as ChannelToolId);
const FORKS: readonly ChannelToolId[] = TOOLS.filter((tool) => tool !== 'parallel_channel');

// A channel's first edge rises from the first point to the second, and its third point is
// below it; a fork's pivots make a roof with its base to the right.
const CHANNEL: readonly Point[] = [
  { x: 200, y: 240 },
  { x: 360, y: 160 },
  { x: 280, y: 330 },
];
const FORK: readonly Point[] = [
  { x: 200, y: 300 },
  { x: 300, y: 180 },
  { x: 420, y: 300 },
];

function pointsOf(tool: ChannelToolId): readonly Point[] {
  return tool === 'parallel_channel' ? CHANNEL : FORK;
}

function makeRig(): DrawingRig {
  return new DrawingRig({ tools: CHANNEL_TOOL_SPECS });
}

type Options = Parameters<DrawingRig['click']>[1];

function placeTool(rig: DrawingRig, tool: ChannelToolId, touch: boolean): Drawing {
  const options: Options = touch ? { kind: 'touch' } : {};
  rig.arm(tool);
  for (const point of pointsOf(tool)) rig.click(point, options);
  rig.arm(null);
  const [created] = rig.drawings as Drawing[];
  if (created === undefined) throw new Error(`expected ${tool} to be created`);
  return created;
}

function geometryOf(rig: DrawingRig, drawing: Drawing): Geometry {
  const geometry = rig.layer.controller.geometry(drawing, rig.context()) as Geometry | null;
  if (geometry === null) throw new Error(`no geometry for ${drawing.tool}`);
  return geometry;
}

function paintedLayer(rig: DrawingRig, id: 'drawings' | 'drawing-tags'): RecordingContext {
  const layer = rig.layer.layers.find((each) => each.id === id);
  if (layer === undefined) throw new Error(`missing layer ${id}`);
  const ctx = new RecordingContext();
  layer.paint(ctx, rig.frame());
  return ctx;
}

/** A point on the drawing's first line, well clear of its handles, so a press picks the body. */
function bodyPoint(rig: DrawingRig, drawing: Drawing): Point {
  const geometry = geometryOf(rig, drawing);
  const [from, to] = geometry.lines[0] ?? [];
  if (from === undefined || to === undefined) throw new Error('expected a line');
  const candidates = [0.25, 0.75, 0.5, 0.15, 0.85].map((t) => ({
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
  }));
  const clear = candidates.find((pt) =>
    geometry.handles.every((handle) => Math.hypot(handle.x - pt.x, handle.y - pt.y) > 28),
  );
  return clear ?? candidates[0] ?? from;
}

/**
 * A point `distance` px from the drawing's outermost line, on the side away from the rest of the
 * drawing: off the fill as well as off every stroke, so only a stroke's tolerance can pick it.
 */
function justOutside(rig: DrawingRig, drawing: Drawing, distance: number): Point {
  const geometry = geometryOf(rig, drawing);
  // A channel's outermost lines are its two edges; a fork's the lowest and highest keyed levels.
  const lines = 'fill' in geometry ? geometry.lines : geometry.styled.map((line) => line.path);
  const first = lines[0];
  const last = lines[lines.length - 1];
  if (first === undefined || last === undefined) throw new Error('expected lines');
  const mid = (line: readonly [Point, Point]): Point => ({
    x: (line[0].x + line[1].x) / 2,
    y: (line[0].y + line[1].y) / 2,
  });
  const on = mid(first);
  const rest = mid(last);
  const dx = first[1].x - first[0].x;
  const dy = first[1].y - first[0].y;
  const length = Math.hypot(dx, dy);
  let normal = { x: -dy / length, y: dx / length };
  if (normal.x * (rest.x - on.x) + normal.y * (rest.y - on.y) > 0) {
    normal = { x: -normal.x, y: -normal.y };
  }
  return { x: on.x + normal.x * distance, y: on.y + normal.y * distance };
}

/** The vertical distance between a channel's edges on screen, in pixels. */
function widthOf(rig: DrawingRig, drawing: Drawing): number {
  const [a, b, c] = drawing.anchors.map((anchor) => rig.at(anchor));
  return channelOffset(a as Point, b as Point, c as Point).y;
}

function copy(anchors: readonly Anchor[]): Anchor[] {
  return anchors.map((anchor) => ({ ...anchor }));
}

describe('all five channel tools through DrawingRig, by mouse', () => {
  for (const tool of TOOLS) {
    it(`${tool}: place, hit, select, move and reshape`, () => {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      expect(created.tool).toBe(tool);
      expect(created.anchors).toHaveLength(3);
      expect(rig.batches).toHaveLength(1);
      expect(rig.batches[0]?.[0]?.kind).toBe('create');
      expect(rig.selected()).toEqual([created.id]);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
      // Each point is where it was clicked.
      pointsOf(tool).forEach((point, index) => {
        expect(created.anchors[index]).toEqual(rig.anchorAt(point));
      });

      // Painted on the scene canvas, the context left as found.
      const scene = paintedLayer(rig, 'drawings');
      expect(gather(scene.displayList()).segments.length).toBeGreaterThan(0);
      expect(scene.saveDepth()).toBe(0);

      // Deselect, then hit and select by clicking on a stroke.
      rig.select([]);
      const onBody = bodyPoint(rig, created);
      rig.click(onBody);
      expect(rig.selected()).toEqual([created.id]);

      // Drag the body: every anchor moves, in one batch, and the chart does not pan.
      const before = copy(created.anchors);
      rig.batches.length = 0;
      rig.drag(onBody, 35, -25);
      expect(rig.batches).toHaveLength(1);
      expect(rig.batches[0]?.[0]?.kind).toBe('set_anchors');
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
      const moved = rig.drawing(created.id);
      before.forEach((anchor, index) => {
        const was = rig.at(anchor);
        const now = rig.at(moved.anchors[index] as Anchor);
        // A channel's third point keeps its distance by price, so it moves 35 right, as the rest
        // do, and 25 up with the edge.
        expect(now.x, `${tool} anchor ${index}`).toBeCloseTo(was.x + 35, 0);
        expect(now.y, `${tool} anchor ${index}`).toBeCloseTo(was.y - 25, 0);
      });

      // Drag each handle of the selected drawing, where it is now: one batch, and only its own
      // anchor moves (a channel's third point follows the edge, to keep its width).
      for (const index of [0, 1, 2]) {
        const handle = geometryOf(rig, rig.drawing(created.id)).handles[index];
        if (handle === undefined) throw new Error(`expected handle ${index}`);
        const snap = copy(rig.drawing(created.id).anchors);
        rig.batches.length = 0;
        rig.drag(handle, 24, 24);
        expect(rig.batches).toHaveLength(1);
        expect(rig.batches[0]?.[0]?.kind).toBe('set_anchors');
        const updated = rig.drawing(created.id);
        expect(updated.anchors[index], `${tool} anchor ${index}`).not.toEqual(snap[index]);
        for (const other of [0, 1, 2].filter((each) => each !== index)) {
          if (tool === 'parallel_channel' && other === 2) continue;
          expect(updated.anchors[other], `${tool} anchor ${other}`).toEqual(snap[other]);
        }
        expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
      }
    });
  }

  it('places a tool by dragging out the first two points and clicking the third', () => {
    for (const tool of TOOLS) {
      const rig = makeRig();
      const [first, second, third] = pointsOf(tool) as [Point, Point, Point];
      rig.arm(tool);
      rig.drag(first, second.x - first.x, second.y - first.y);
      expect(rig.drawings, `${tool} waits for its third point`).toHaveLength(0);
      rig.click(third);
      expect(rig.drawings).toHaveLength(1);
      const [created] = rig.drawings as Drawing[];
      expect(created?.tool).toBe(tool);
      [first, second, third].forEach((point, index) => {
        expect(created?.anchors[index]).toEqual(rig.anchorAt(point));
      });
      expect(rig.batches).toHaveLength(1);
    }
  });

  it('previews the drawing the third click would make while the pointer moves', () => {
    for (const tool of TOOLS) {
      const rig = makeRig();
      const [first, second, third] = pointsOf(tool) as [Point, Point, Point];
      rig.arm(tool);
      rig.click(first);
      rig.send('move', second, { button: null });
      // With one point placed the pointer stands for the second and the third.
      const early = rig.layer.controller.preview();
      expect(early?.tool).toBe(tool);
      expect(early?.anchors).toEqual([first, second, second].map((p) => rig.anchorAt(p)));
      rig.click(second);
      rig.send('move', third, { button: null });
      const late = rig.layer.controller.preview();
      expect(late?.anchors).toEqual([first, second, third].map((p) => rig.anchorAt(p)));
      // The preview is painted, not yet a drawing of the set.
      expect(rig.drawings).toHaveLength(0);
      const overlay = rig.paint().overlay;
      expect(gather(overlay.displayList()).segments.length, tool).toBeGreaterThan(0);
    }
  });

  it('paints no axis tags: none of the five has a price or a time label', () => {
    for (const tool of TOOLS) {
      const rig = makeRig();
      placeTool(rig, tool, false);
      expect(gather(paintedLayer(rig, 'drawing-tags').displayList()).texts, tool).toHaveLength(0);
    }
  });

  it('picks inside the fill, between the lines, as well as on a stroke', () => {
    for (const tool of TOOLS) {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      rig.select([]);
      const geometry = geometryOf(rig, created);
      // A quarter of the way from the first line to the last, or the middle of a fork's band.
      const inside: Point =
        'fill' in geometry
          ? (() => {
              const [first, second] = geometry.lines;
              const a = first as [Point, Point];
              const b = second as [Point, Point];
              const t = 0.25;
              const edge = { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 };
              const far = { x: (b[0].x + b[1].x) / 2, y: (b[0].y + b[1].y) / 2 };
              return { x: edge.x + (far.x - edge.x) * t, y: edge.y + (far.y - edge.y) * t };
            })()
          : (() => {
              const band = geometry.bands[2]?.polygon ?? [];
              const sum = band.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), {
                x: 0,
                y: 0,
              });
              return { x: sum.x / band.length, y: sum.y / band.length };
            })();
      rig.click(inside);
      expect(rig.selected(), `${tool} picks inside`).toEqual([created.id]);
      // Well off to the side of everything: nothing.
      rig.select([]);
      rig.click({ x: 40, y: 480 });
      expect(rig.selected()).toEqual([]);
    }
  });

  it('a pivot dragged while the drawing is not selected moves the whole drawing', () => {
    for (const tool of TOOLS) {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      rig.select([]);
      // The second point starts a stroke of every one of the five, so the press is on the body.
      const second = rig.at(created.anchors[1] as Anchor);
      rig.drag(second, 20, 30);
      const after = rig.drawing(created.id);
      created.anchors.forEach((anchor, index) => {
        const was = rig.at(anchor);
        const now = rig.at(after.anchors[index] as Anchor);
        expect(now.x, `${tool} anchor ${index}`).toBeCloseTo(was.x + 20, 0);
        expect(now.y, `${tool} anchor ${index}`).toBeCloseTo(was.y + 30, 0);
      });
    }
  });
});

describe('all five channel tools through DrawingRig, by touch', () => {
  for (const tool of TOOLS) {
    it(`${tool}: place, coarse-hit, select and edit`, () => {
      const rig = makeRig();
      const created = placeTool(rig, tool, true);
      expect(created.tool).toBe(tool);
      expect(rig.drawings).toHaveLength(1);
      expect(rig.selected()).toEqual([created.id]);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);

      // Deselect and tap 14 px off the outermost stroke, off the fill: within a finger's 20 px
      // tolerance and outside a mouse's 7 px.
      rig.select([]);
      const near = justOutside(rig, created, 14);
      rig.click(near);
      expect(rig.selected(), `${tool}: a mouse misses 14 px away`).toEqual([]);
      rig.click(near, { kind: 'touch' });
      expect(rig.selected(), `${tool}: a finger hits 14 px away`).toEqual([created.id]);

      // Drag the first handle from 14 px away: it reshapes, and the chart does not pan.
      const first = geometryOf(rig, created).handles[0];
      if (first === undefined) throw new Error('expected a handle');
      const before = copy(created.anchors);
      rig.batches.length = 0;
      rig.drag(plus(first, 10, 10), 28, -28, { kind: 'touch' });
      expect(rig.batches, `${tool} touch handle drag`).toHaveLength(1);
      const reshaped = rig.drawing(created.id);
      expect(reshaped.anchors[0]).not.toEqual(before[0]);
      expect(reshaped.anchors[1]).toEqual(before[1]);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);

      // Drag the body from a clear point on a stroke.
      const onBody = bodyPoint(rig, reshaped);
      const beforeMove = copy(reshaped.anchors);
      rig.batches.length = 0;
      rig.drag(onBody, -30, 20, { kind: 'touch' });
      expect(rig.batches, `${tool} touch body drag`).toHaveLength(1);
      expect(rig.drawing(created.id).anchors).not.toEqual(beforeMove);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    });
  }

  it('places a tool by touch: a drag for the first two points, then a tap', () => {
    for (const tool of TOOLS) {
      const rig = makeRig();
      const [first, second, third] = pointsOf(tool) as [Point, Point, Point];
      rig.arm(tool);
      rig.drag(first, second.x - first.x, second.y - first.y, { kind: 'touch' });
      rig.click(third, { kind: 'touch' });
      expect(rig.drawings).toHaveLength(1);
      expect((rig.drawings[0] as Drawing).tool).toBe(tool);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    }
  });
});

describe('the width a parallel channel keeps, through the controller', () => {
  it('survives dragging an end of the first edge, by mouse and by touch', () => {
    for (const options of [{}, { kind: 'touch' } as const]) {
      const rig = makeRig();
      const created = placeTool(rig, 'parallel_channel', options.kind === 'touch');
      const width = widthOf(rig, created);
      expect(width).toBeCloseTo(130, 0);
      const [a, b] = created.anchors as [Anchor, Anchor];
      rig.drag(rig.at(a), 30, 50, options);
      const swung = rig.drawing(created.id);
      expect(widthOf(rig, swung)).toBeCloseTo(width, 0);
      expect(swung.anchors[1]).toEqual(b);
      expect(swung.anchors[2]?.time).toBe(created.anchors[2]?.time);
      // The second edge is still parallel to the first.
      const [pa, pb] = swung.anchors.map((anchor) => rig.at(anchor)) as [Point, Point];
      const edge = geometryOf(rig, swung).lines;
      const first = edge[0] as [Point, Point];
      const second = edge[1] as [Point, Point];
      expect(pointDistance(first[0], pa)).toBeLessThan(0.1);
      expect(pointDistance(first[1], pb)).toBeLessThan(0.1);
      const along = { x: first[1].x - first[0].x, y: first[1].y - first[0].y };
      const other = { x: second[1].x - second[0].x, y: second[1].y - second[0].y };
      expect(Math.abs(along.x * other.y - along.y * other.x)).toBeLessThan(1e-2);
    }
  });

  it('changes by the vertical travel of the handle on the second edge, however it wanders', () => {
    const rig = makeRig();
    const created = placeTool(rig, 'parallel_channel', false);
    const width = widthOf(rig, created);
    const handle = geometryOf(rig, created).handles[2] as Point;
    rig.drag(handle, 90, -40);
    const pulled = rig.drawing(created.id);
    expect(widthOf(rig, pulled)).toBeCloseTo(width - 40, 0);
    expect(pulled.anchors.slice(0, 2)).toEqual(created.anchors.slice(0, 2));
    expect(pulled.anchors[2]?.time).toBe(created.anchors[2]?.time);
    // And the other way.
    rig.drag(geometryOf(rig, pulled).handles[2] as Point, -50, 70);
    expect(widthOf(rig, rig.drawing(created.id))).toBeCloseTo(width - 40 + 70, 0);
  });

  it('survives moving the whole channel', () => {
    const rig = makeRig();
    const created = placeTool(rig, 'parallel_channel', false);
    const width = widthOf(rig, created);
    rig.drag(bodyPoint(rig, created), -60, 45);
    expect(widthOf(rig, rig.drawing(created.id))).toBeCloseTo(width, 0);
  });
});

describe('the pitchforks through the controller', () => {
  it('move only the pivot dragged, whichever of the four it is', () => {
    for (const tool of FORKS) {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      const pivot = rig.at(created.anchors[2] as Anchor);
      rig.drag(pivot, -20, 40);
      const after = rig.drawing(created.id);
      expect(after.anchors[0]).toEqual(created.anchors[0]);
      expect(after.anchors[1]).toEqual(created.anchors[1]);
      expect(after.anchors[2]).toEqual(rig.anchorAt(plus(pivot, -20, 40)));
    }
  });

  it('are four different forks on the same three points', () => {
    const medians = FORKS.map((tool) => {
      const rig = makeRig();
      const created = placeTool(rig, tool, false);
      const [median] = geometryOf(rig, created).lines;
      return (median as [Point, Point]).map((p) => [Math.round(p.x), Math.round(p.y)]);
    });
    expect(new Set(medians.map((m) => JSON.stringify(m))).size).toBe(4);
  });
});
