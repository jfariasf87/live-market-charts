// Ported from DegenView src/ui/drawing/layer/tests/mod.rs and src/ui/drawing/render.rs
// (GPL-3.0-only).
// The five shape tools through the chart's own input (`DrawingRig`), by mouse and by touch, then
// what src/ui/drawing/layer/{shape,draw}.rs build and paint for them. The geometry the tools stand
// on (src/ui/drawing/geometry/tests.rs) is core's and is tested there
// (`@md/core/drawing/geometry`, core.test.ts).
import { type Point, RecordingContext, type Rect } from '@md/chart/api';
import { gather, HOUR } from '@md/chart/testing';
import { packedCss, withOpacity } from '@md/chart/theme';
import { formatPrice, PRICE_FORMAT_AUTO } from '@md/core/chart/format';
import {
  bounds as boundsOf,
  distanceToPolyline,
  lerpPoint,
  pointDistance,
  polygonContains,
  rectExpand,
} from '@md/core/drawing/geometry';
import { buildDrawing } from '@md/core/drawing/model';
import { defaultStyle, type ResolvedDrawingStyle } from '@md/core/drawing/style';
import {
  type Anchor,
  type Drawing,
  type DrawingId,
  Drawing as DrawingSchema,
  type LineStats,
  MAX_POINTS,
  type StoredDrawing,
  V1_DRAWING_TOOL_IDS,
} from '@md/protocol/drawing';
import { fc, v1Drawing } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import {
  BOX_HANDLES,
  type Handle,
  type PaintState,
  strokeTolerance,
  type ToolContext,
  type ToolSpec,
} from '../../api/index.ts';
import { HALO_ALPHA, pointOf, resizeBox } from '../../framework/index.ts';
import { DrawingRig } from '../../framework/testing.ts';
import { V1_TOOLS } from '../../registry/index.ts';
import {
  ARROW,
  type ArrowGeometry,
  arrowReadout,
  arrowReadoutLines,
  BRUSH,
  type BrushGeometry,
  ELLIPSE,
  type EllipseGeometry,
  PATH,
  type PathGeometry,
  RECTANGLE,
  type RectangleGeometry,
  SHAPE_TOOL_SPECS,
} from './index.ts';

// A fixed seed: every run checks the same values, so a failure reproduces.
fc.configureGlobal({ seed: 0x54_30_35 });

type ShapeTool = 'rectangle' | 'ellipse' | 'path' | 'brush' | 'arrow';

const SHAPE_TOOLS: readonly ShapeTool[] = ['rectangle', 'ellipse', 'path', 'brush', 'arrow'];

/**
 * DegenView's `POINTS`, the first four: well inside the rig's 704 × 496 plot, and what the tools
 * of up to four points are placed with.
 */
const POINTS = [
  { x: 200, y: 200 },
  { x: 420, y: 110 },
  { x: 640, y: 270 },
  { x: 520, y: 340 },
] as const;

const IDLE: PaintState = { selected: false, hovered: false, preview: false };

function shapeRig(options: ConstructorParameters<typeof DrawingRig>[0] = {}): DrawingRig {
  return new DrawingRig({ tools: SHAPE_TOOL_SPECS, ...options });
}

function specOf(tool: ShapeTool): ToolSpec {
  const spec = SHAPE_TOOL_SPECS.find((row) => row.id === tool);
  if (spec === undefined) throw new Error(tool);
  return spec;
}

/** A press, a path of moves, a release (`drag_path`). */
function dragPath(rig: DrawingRig, path: readonly Point[], touch = false): void {
  const kind = touch ? ({ kind: 'touch' } as const) : {};
  const [first] = path;
  const last = path.at(-1);
  if (first === undefined || last === undefined) throw new Error('a path');
  rig.press(first, kind);
  for (const point of path.slice(1)) rig.send('move', point, { ...kind, button: null });
  rig.release(last, kind);
}

/** From `from` to `to` in steps of about 10 px, at least two (`drag`). */
function drag(rig: DrawingRig, from: Point, to: Point, touch = false): void {
  const length = pointDistance(from, to);
  const steps = Math.max(Math.ceil(length / 10), 2);
  const path: Point[] = [];
  for (let step = 0; step <= steps; step += 1) path.push(lerpPoint(from, to, step / steps));
  dragPath(rig, path, touch);
}

function doubleClick(rig: DrawingRig, at: Point): void {
  rig.click(at);
  rig.click(at);
}

/** The gesture that places `tool` with `POINTS`, by clicks (`Rig::place`). */
function place(rig: DrawingRig, tool: ShapeTool, touch = false): void {
  const kind = touch ? ({ kind: 'touch' } as const) : {};
  rig.arm(tool);
  if (tool === 'brush') {
    dragPath(rig, [POINTS[0], { x: 260, y: 150 }, { x: 330, y: 190 }, POINTS[1]], touch);
  } else if (tool === 'path') {
    for (const point of POINTS.slice(0, 3)) rig.click(point, kind);
    rig.click(POINTS[3], kind);
    rig.click(POINTS[3], kind);
  } else {
    rig.click(POINTS[0], kind);
    rig.click(POINTS[1], kind);
  }
}

function last(rig: DrawingRig): Drawing {
  const drawing = rig.drawings.at(-1);
  if (drawing === undefined) throw new Error('a drawing');
  return drawing as Drawing;
}

/** What `body_point` reads of a `Screen`: open strokes, closed outlines, solids and handles. */
interface Screen {
  readonly lines: readonly (readonly Point[])[];
  readonly outlines: readonly (readonly Point[])[];
  readonly solids: readonly (readonly Point[])[];
  readonly handles: readonly Handle[];
}

function screenOf(rig: DrawingRig, id: DrawingId): Screen {
  const drawing = rig.drawing(id);
  const ctx = rig.context();
  const tool = drawing.tool as ShapeTool;
  const geometry = specOf(tool).geometry(drawing, ctx);
  if (geometry === null) throw new Error(`${tool} has no shape`);
  switch (tool) {
    case 'rectangle': {
      const g = geometry as RectangleGeometry;
      return { lines: g.lines, outlines: g.outlines, solids: [], handles: g.handles };
    }
    case 'ellipse': {
      const g = geometry as EllipseGeometry;
      return { lines: [], outlines: [g.polygon], solids: [], handles: g.handles };
    }
    case 'brush':
      return { lines: [(geometry as BrushGeometry).line], outlines: [], solids: [], handles: [] };
    default: {
      const g = geometry as PathGeometry | ArrowGeometry;
      return { lines: [g.line], outlines: [], solids: g.heads, handles: g.handles };
    }
  }
}

/**
 * A point on the shape's body inside the plot and clear of every handle: along a stroke, or
 * inside a solid (`body_point`).
 */
function bodyPoint(rig: DrawingRig, id: DrawingId): Point {
  const screen = screenOf(rig, id);
  const { plot } = rig.frame();
  const usable = (point: Point): boolean =>
    point.x >= plot.x + 6 &&
    point.x <= plot.x + plot.width - 6 &&
    point.y >= plot.y + 6 &&
    point.y <= plot.y + plot.height - 6 &&
    screen.handles.every((handle) => pointDistance(handle, point) > 14);
  const along = (path: readonly Point[]): Point | undefined => {
    const count = path.length - 1;
    for (let step = 0; step < count; step += 1) {
      const index = (Math.trunc(count / 3) + step) % count;
      const [a, b] = [path[index], path[index + 1]];
      if (a === undefined || b === undefined) continue;
      for (const t of [0.3, 0.5, 0.7]) {
        const point = lerpPoint(a, b, t);
        if (usable(point)) return point;
      }
    }
    return undefined;
  };
  for (const path of screen.lines) {
    if (path.length < 2) continue;
    const point = along(path);
    if (point !== undefined) return point;
  }
  for (const path of screen.outlines) {
    const first = path[0];
    if (first === undefined) continue;
    const point = along([...path, first]);
    if (point !== undefined) return point;
  }
  const solid = screen.solids[0];
  if (solid === undefined) throw new Error('no body point');
  const centroid = {
    x: solid.reduce((sum, point) => sum + point.x, 0) / solid.length,
    y: solid.reduce((sum, point) => sum + point.y, 0) / solid.length,
  };
  return centroid;
}

/** The handles a selected drawing shows now, the shape having changed under each drag. */
function handlesOf(rig: DrawingRig, id: DrawingId): readonly Handle[] {
  return screenOf(rig, id).handles;
}

function plotContains(rig: DrawingRig, point: Point): boolean {
  const { plot } = rig.frame();
  return (
    point.x >= plot.x &&
    point.x <= plot.x + plot.width &&
    point.y >= plot.y &&
    point.y <= plot.y + plot.height
  );
}

// MARK: src/ui/drawing/render.rs

describe('arrow readout (DegenView ui/drawing/render.rs)', () => {
  it('an_arrow_reads_out_only_the_statistics_that_are_on', () => {
    const autoPrice = (value: number): string => formatPrice(PRICE_FORMAT_AUTO, value);
    const up = arrowReadout(100, 110, 11, 10, 36_000, { x: 0, y: 100 }, { x: 100, y: 0 });
    expect(Math.abs(up.angleDeg - 45)).toBeLessThan(1e-3);
    expect(arrowReadoutLines(up, {}, autoPrice)).toEqual([]);
    const all: LineStats = {
      priceRange: true,
      percent: true,
      bars: true,
      time: true,
      distance: true,
      angle: true,
    };
    expect(arrowReadoutLines(up, all, autoPrice)).toEqual([
      '+10.00 (+10.00%)',
      '11 bars · 10h',
      '+10 periods · 45°',
    ]);
    expect(arrowReadoutLines(up, { percent: true }, autoPrice)).toEqual(['+10.00%']);
    // Pointing back and down: negative periods, an angle in the third quadrant.
    const back = arrowReadout(110, 100, 3, -2, 30, { x: 100, y: 0 }, { x: 0, y: 100 });
    expect(Math.abs(back.angleDeg + 135)).toBeLessThan(1e-3);
    const lines = arrowReadoutLines(back, all, autoPrice);
    expect(lines[0]?.startsWith('-10'), lines.join('|')).toBe(true);
    expect(lines[1], 'under a minute shows no duration').toBe('3 bars');
    expect(lines[2]?.startsWith('-2 periods'), lines.join('|')).toBe(true);
    // A zero-length arrow has a defined angle.
    const dot = arrowReadout(1, 1, 1, 0, 0, { x: 0, y: 0 }, { x: 0, y: 0 });
    expect(dot.angleDeg).toBe(0);
  });
});

// MARK: src/ui/drawing/layer/tests/mod.rs

describe('shape tools on the drawing layer (DegenView ui/drawing/layer/tests/mod.rs)', () => {
  it('box_handles_resize_one_edge_and_flip_past_the_opposite_one', () => {
    const [a, b] = [
      { time: 100, price: 20 },
      { time: 200, price: 10 },
    ];
    // The top edge only changes the higher price.
    const [a2, b2] = resizeBox(a, b, 'top', { time: 0, price: 30 });
    expect([a2.price, b2.price]).toEqual([30, 10]);
    expect([a2.time, b2.time]).toEqual([100, 200]);
    // The left edge only changes the earlier time.
    const [a3, b3] = resizeBox(a, b, 'left', { time: 50, price: 0 });
    expect([a3.time, b3.time]).toEqual([50, 200]);
    expect([a3.price, b3.price]).toEqual([20, 10]);
    // A corner moves both axes; dragging past the opposite corner flips the box.
    const [a4, b4] = resizeBox(a, b, 'bottom_right', { time: 60, price: 40 });
    expect([a4.time, b4.time]).toEqual([100, 60]);
    expect([a4.price, b4.price]).toEqual([20, 40]);
    // Through the chart: both box tools resize by their right edge, the left one staying.
    for (const tool of ['rectangle', 'ellipse'] as const) {
      const corners = [
        { time: 300 * HOUR, price: 0 },
        { time: 340 * HOUR, price: 0 },
      ];
      const rig = shapeRig();
      corners[0] = rig.anchorAt({ x: 300, y: 150 });
      corners[1] = rig.anchorAt({ x: 450, y: 260 });
      rig.set([{ id: 's1', tool, anchors: corners }]);
      rig.select(['s1']);
      const right = handlesOf(rig, 's1').find(
        (handle) => handle.part.kind === 'box' && handle.part.handle === 'right',
      );
      if (right === undefined) throw new Error(`${tool} has a right handle`);
      drag(rig, right, { x: right.x + 60, y: right.y + 40 });
      const [first, second] = rig.drawing('s1').anchors;
      expect(first, `${tool} keeps its left edge`).toEqual(corners[0]);
      expect(second?.price, `${tool}: the right edge holds no price`).toBe(corners[1]?.price);
      expect(rig.at(second as Anchor).x).toBeCloseTo(510, -1);
    }
  });

  it('every_tool_is_placed_with_one_gesture_and_one_undo_step', () => {
    for (const tool of SHAPE_TOOLS) {
      const rig = shapeRig();
      place(rig, tool);
      expect(rig.drawings, `${tool} did not commit`).toHaveLength(1);
      expect(last(rig).tool).toBe(tool);
      expect(rig.batches, `${tool}: one gesture, one step`).toHaveLength(1);
      expect(rig.selected(), `${tool} selects what it made`).toEqual([last(rig).id]);
      expect(rig.layer.controller.state, `${tool} left a gesture behind`).toBe('idle');
      expect(rig.frame().drawings.armed, 'keep drawing stays on the tool').toBe(tool);
    }
  });

  it('a_two_point_shape_can_also_be_dragged_out', () => {
    for (const tool of ['rectangle', 'ellipse', 'arrow'] as const) {
      const rig = shapeRig();
      rig.arm(tool);
      drag(rig, POINTS[0], POINTS[2]);
      expect(rig.drawings, tool).toHaveLength(1);
      expect(rig.batches, tool).toHaveLength(1);
    }
  });

  it('escape_cancels_an_unfinished_drawing_without_an_undo_entry', () => {
    for (const tool of ['rectangle', 'ellipse', 'path', 'arrow'] as const) {
      const rig = shapeRig();
      rig.arm(tool);
      rig.click(POINTS[0]);
      expect(rig.layer.controller.state, `${tool} is waiting`).toBe('placing');
      rig.send('move', POINTS[1], { button: null });
      expect(rig.key('Escape'), `${tool} spends the key`).toBe(true);
      expect(rig.layer.controller.state, tool).toBe('idle');
      expect(rig.drawings).toEqual([]);
      expect(rig.batches, `${tool}: a cancelled draft is no edit`).toEqual([]);
      expect(rig.frame().drawings.armed, 'the tool stays armed').toBe(tool);
    }
  });

  it('switching_tools_abandons_the_draft', () => {
    const rig = shapeRig();
    rig.arm('rectangle');
    rig.click(POINTS[0]);
    expect(rig.layer.controller.state).toBe('placing');
    rig.arm('ellipse');
    rig.send('move', POINTS[1], { button: null });
    expect(rig.layer.controller.state).toBe('idle');
    rig.arm(null);
    expect(rig.drawings).toEqual([]);
    expect(rig.batches).toEqual([]);
  });

  it('a_right_button_drag_never_starts_a_drawing', () => {
    const rig = shapeRig();
    rig.arm('rectangle');
    rig.send('move', POINTS[0], { button: null });
    rig.send('down', POINTS[0], { button: 'secondary' });
    rig.send('move', POINTS[1], { button: null, pressed: false });
    rig.send('move', POINTS[2], { button: null, pressed: false });
    rig.send('up', POINTS[2], { button: 'secondary' });
    expect(rig.layer.controller.state).toBe('idle');
    expect(rig.drawings).toEqual([]);
  });

  it('keep_drawing_off_returns_to_the_crosshair_after_each_drawing', () => {
    for (const tool of ['rectangle', 'brush', 'path'] as const) {
      const rig = shapeRig({ keepDrawing: false });
      place(rig, tool);
      expect(rig.drawings, tool).toHaveLength(1);
      expect(rig.frame().drawings.armed, `${tool} disarms`).toBeNull();
    }
  });

  it('every_placed_tool_can_be_selected_moved_and_deleted', () => {
    for (const tool of SHAPE_TOOLS) {
      const rig = shapeRig();
      place(rig, tool);
      const id = last(rig).id;
      rig.arm(null);
      rig.select([]);
      const before = last(rig).anchors;
      const steps = rig.batches.length;
      const at = bodyPoint(rig, id);

      rig.click(at);
      expect(rig.selected(), `${tool} is not selectable at ${JSON.stringify(at)}`).toEqual([id]);
      // Clicking empty space clears the selection.
      const cleared = [
        { x: 660, y: 30 },
        { x: 660, y: 470 },
        { x: 40, y: 470 },
        { x: 40, y: 30 },
      ].some((empty) => {
        rig.click(empty);
        const none = rig.selected().length === 0;
        if (!none) rig.click(at);
        return none;
      });
      expect(cleared, tool).toBe(true);
      rig.click(at);

      // Drag the body: every anchor moves, in one step.
      drag(rig, at, { x: at.x + 40, y: at.y + 25 });
      expect(rig.batches.length, `${tool} move is one step`).toBe(steps + 1);
      const after = last(rig).anchors;
      expect(after).toHaveLength(before.length);
      expect(after, `${tool} did not move`).not.toEqual(before);
      before.forEach((old, index) => {
        const now = after[index];
        expect(now?.time !== old.time || now?.price !== old.price, tool).toBe(true);
      });

      // Delete removes it, in one step.
      rig.key('Delete');
      expect(rig.drawings, tool).toEqual([]);
      expect(rig.batches.length).toBe(steps + 2);
    }
  });

  it('every_handle_of_every_tool_reshapes_it', () => {
    for (const tool of SHAPE_TOOLS) {
      const rig = shapeRig();
      place(rig, tool);
      const id = last(rig).id;
      rig.arm(null);
      rig.select([id]);
      const count = handlesOf(rig, id).length;
      if (tool === 'brush') {
        expect(count, 'a stroke has no handles').toBe(0);
        continue;
      }
      expect(count, `${tool} offers no handle`).toBe(
        tool === 'path' ? 4 : tool === 'arrow' ? 2 : 8,
      );
      for (let index = 0; index < count; index += 1) {
        // The shape changes under each drag, so its handles are read afresh.
        const handle = handlesOf(rig, id)[index];
        if (handle === undefined) throw new Error('a handle');
        if (!plotContains(rig, handle)) continue;
        const before = last(rig);
        const steps = rig.batches.length;
        // Away from the other handles, inside the plot.
        const to =
          handle.x < 700
            ? { x: handle.x + 60, y: handle.y + 12 }
            : { x: handle.x - 60, y: handle.y - 12 };
        drag(rig, handle, to);
        const part = JSON.stringify(handle.part);
        expect(rig.batches.length, `${tool} ${part}`).toBe(steps + 1);
        expect(last(rig), `${tool} ${part} changed nothing`).not.toEqual(before);
        expect(last(rig).tool).toBe(before.tool);
        expect(last(rig).id).toBe(id);
        rig.select([id]);
      }
    }
  });

  it('a_locked_drawing_selects_but_does_not_move', () => {
    const rig = shapeRig();
    place(rig, 'rectangle');
    const id = last(rig).id;
    rig.set([{ ...last(rig), locked: true }]);
    rig.arm(null);
    rig.select([]);
    const at = bodyPoint(rig, id);
    const steps = rig.batches.length;
    // A press on a locked drawing pans the chart here (ours), so a click selects it first.
    rig.click(at);
    expect(rig.selected()).toEqual([id]);
    drag(rig, at, { x: at.x + 50, y: at.y + 30 });
    expect(rig.batches.length, 'no edit').toBe(steps);
    rig.key('Delete');
    expect(rig.drawings, 'a locked drawing is not deleted').toHaveLength(1);
  });

  it('hidden_and_out_of_timeframe_drawings_are_neither_drawn_nor_picked', () => {
    const rig = shapeRig();
    place(rig, 'rectangle');
    const drawn = last(rig);
    rig.arm(null);
    const at = bodyPoint(rig, drawn.id);
    rig.select([]);

    rig.set([{ ...drawn, hidden: true }]);
    rig.click(at);
    expect(rig.selected(), 'hidden').toEqual([]);

    rig.set([{ ...drawn, visibility: { hours: false } }]);
    rig.click(at);
    expect(rig.selected(), 'not shown on this timeframe').toEqual([]);
    // Shown again on a timeframe its visibility keeps.
    rig.set([{ ...drawn, visibility: { minutes: false } }]);
    rig.click(at);
    expect(rig.selected()).toEqual([drawn.id]);
    // Nothing was rewritten along the way.
    expect(rig.batches).toHaveLength(1);
  });

  it('shift_click_builds_a_selection_that_moves_together_in_one_step', () => {
    const rig = shapeRig();
    place(rig, 'rectangle');
    place(rig, 'ellipse');
    // Place them apart: the second used the same points, so move it first.
    const [first, second] = rig.drawings.map((row) => row.id);
    if (first === undefined || second === undefined) throw new Error('two drawings');
    rig.arm(null);
    rig.select([second]);
    const moved = bodyPoint(rig, second);
    drag(rig, moved, { x: moved.x, y: moved.y + 40 });
    rig.select([]);
    const steps = rig.batches.length;

    const a = bodyPoint(rig, first);
    const b = bodyPoint(rig, second);
    rig.click(a);
    rig.click(b, { shiftKey: true });
    expect(rig.selected()).toHaveLength(2);
    const before = rig.drawings.map((row) => (row as Drawing).anchors);
    drag(rig, b, { x: b.x + 60, y: b.y });
    expect(rig.batches.length, 'moving a selection is one step').toBe(steps + 1);
    before.forEach((old, index) => {
      expect((rig.drawings[index] as Drawing).anchors, `drawing ${index} did not move`).not.toEqual(
        old,
      );
    });
    // Shift-click again removes one from the selection.
    rig.click(bodyPoint(rig, second), { shiftKey: true });
    expect(rig.selected()).toEqual([first]);
  });

  it('double_clicking_a_drawing_asks_for_its_properties', () => {
    const rig = shapeRig();
    place(rig, 'ellipse');
    const id = last(rig).id;
    rig.arm(null);
    doubleClick(rig, bodyPoint(rig, id));
    expect(rig.events('drawingPropertiesRequested')).toEqual([{ id }]);
    // Enter does the same for the selection.
    expect(rig.key('Enter')).toBe(true);
    expect(rig.events('drawingPropertiesRequested')).toEqual([{ id }, { id }]);
  });

  it('a_path_finishes_on_double_click_enter_escape_or_not_at_all', () => {
    // Double-click: four vertices, not five.
    const rig = shapeRig();
    place(rig, 'path');
    expect(last(rig).anchors).toHaveLength(4);

    // Enter.
    const enter = shapeRig();
    enter.arm('path');
    for (const point of POINTS.slice(0, 3)) enter.click(point);
    expect(enter.drawings).toEqual([]);
    enter.send('move', { x: 300, y: 300 }, { button: null });
    expect(enter.key('Enter')).toBe(true);
    expect(enter.drawings).toHaveLength(1);
    expect(last(enter).anchors).toHaveLength(3);

    // Escape with something to show finishes it; with a single vertex it abandons it.
    const escaped = shapeRig();
    escaped.arm('path');
    escaped.click(POINTS[0]);
    escaped.click(POINTS[1]);
    expect(escaped.key('Escape'), 'Escape is spent').toBe(true);
    expect(escaped.drawings).toHaveLength(1);
    const lone = shapeRig();
    lone.arm('path');
    lone.click(POINTS[0]);
    lone.key('Escape');
    expect(lone.drawings).toEqual([]);
    expect(lone.batches).toEqual([]);
  });

  it('backspace_takes_back_the_last_vertex', () => {
    const rig = shapeRig();
    rig.arm('path');
    for (const point of POINTS.slice(0, 3)) rig.click(point);
    rig.key('Backspace');
    rig.send('move', { x: 300, y: 300 }, { button: null });
    rig.key('Enter');
    expect(last(rig).anchors).toHaveLength(2);
    const empty = shapeRig();
    empty.arm('path');
    empty.click(POINTS[0]);
    empty.key('Backspace');
    expect(empty.layer.controller.state).toBe('idle');
  });

  it('a_polyline_closes_on_its_first_vertex_and_a_right_click_leaves_it_open', () => {
    // A path never closes on its first vertex (the polyline is not a v1 tool).
    const path = shapeRig();
    path.arm('path');
    for (const point of POINTS.slice(0, 3)) path.click(point);
    path.click(POINTS[0]);
    expect(path.drawings, 'the click added a vertex instead').toEqual([]);
  });

  it('a_path_stops_collecting_at_the_vertex_limit', () => {
    const rig = shapeRig();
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
      time: index * 1000,
    });
    // Fed straight to the layer: a click per vertex through the chart would take thousands of
    // frames.
    const made: Drawing[] = [];
    for (let index = 0; index < MAX_POINTS + 3; index += 1) {
      rig.layer.pointer(event('down', index), frame);
      const step = rig.layer.pointer(event('up', index), frame);
      for (const command of step.commands ?? []) {
        if (command.kind === 'create') made.push(command.drawing as Drawing);
      }
    }
    expect(made).toHaveLength(1);
    expect(made[0]?.anchors.length).toBeLessThanOrEqual(MAX_POINTS);
  });

  it('vertices_are_added_by_double_click_on_a_selected_path_is_not_a_properties_request', () => {
    // Inserting a vertex arrives with the context menu; double-clicking opens properties.
    const rig = shapeRig();
    place(rig, 'path');
    const id = last(rig).id;
    rig.arm(null);
    doubleClick(rig, bodyPoint(rig, id));
    expect(rig.events('drawingPropertiesRequested')).toEqual([{ id }]);
  });

  it('shift_squares_a_rectangle_and_circles_an_ellipse_and_levels_a_line', () => {
    for (const tool of ['rectangle', 'ellipse'] as const) {
      const rig = shapeRig();
      rig.arm(tool);
      rig.click(POINTS[0], { shiftKey: true });
      rig.click({ x: 500, y: 260 }, { shiftKey: true });
      const [a, b] = last(rig).anchors.map((anchor) => rig.at(anchor));
      if (a === undefined || b === undefined) throw new Error('two corners');
      // Within a bar: the corner's time is the bar's.
      expect(Math.abs(Math.abs(b.x - a.x) - Math.abs(b.y - a.y)), tool).toBeLessThan(
        rig.slotWidth(),
      );
    }
    const line = shapeRig();
    line.arm('arrow');
    line.click(POINTS[0], { shiftKey: true });
    line.click({ x: 500, y: 215 }, { shiftKey: true });
    const [a, b] = last(line).anchors.map((anchor) => line.at(anchor));
    expect(Math.abs((b?.y ?? 0) - (a?.y ?? 0)), 'the line snapped level').toBeLessThan(1);
  });

  it('the_magnet_snaps_placed_anchors_but_not_brush_samples', () => {
    const strong = (rig: DrawingRig): void =>
      rig.engine.setDrawingPrefs({ ...rig.frame().drawings.prefs, magnet: 'strong' });
    const pricesOf = (rig: DrawingRig, bar: number): number[] =>
      [1, 2, 3, 4].map((offset) => rig.frame().bars[bar * 7 + 1 + offset] ?? 0);
    const rig = shapeRig();
    strong(rig);
    rig.arm('arrow');
    rig.click({ x: rig.xOf(310) + 2, y: 180 });
    rig.click({ x: rig.xOf(350) + 2, y: 260 });
    const [first, second] = last(rig).anchors;
    expect(first?.time).toBe(310 * HOUR);
    expect(pricesOf(rig, 310)).toContain(first?.price);
    expect(second?.time).toBe(350 * HOUR);
    expect(pricesOf(rig, 350)).toContain(second?.price);

    // The invert key turns it off.
    const inverted = shapeRig();
    strong(inverted);
    inverted.arm('arrow');
    inverted.click({ x: inverted.xOf(310) + 2, y: 183.7 }, { modKey: true });
    inverted.click({ x: inverted.xOf(350) + 2, y: 260 }, { modKey: true });
    expect(pricesOf(inverted, 310)).not.toContain(last(inverted).anchors[0]?.price);

    // A freehand stroke keeps the pointer's own samples.
    const brush = shapeRig();
    strong(brush);
    brush.arm('brush');
    dragPath(brush, [
      { x: 220, y: 133 },
      { x: 260, y: 191 },
      { x: 310, y: 152 },
    ]);
    const bars = new Set(
      Array.from({ length: 400 }, (_, bar) => pricesOf(brush, bar)).flat() as number[],
    );
    expect(last(brush).anchors.every((anchor) => !bars.has(anchor.price))).toBe(true);
  });

  it('a_brush_stroke_is_one_drawing_simplified_but_faithful', () => {
    const rig = shapeRig();
    rig.arm('brush');
    // A long, nearly straight wobbling stroke has many samples.
    const path = Array.from({ length: 120 }, (_, i) => ({
      x: 100 + i * 5,
      y: 200 + Math.sin(i * 0.7) * 0.2,
    }));
    dragPath(rig, path);
    expect(rig.drawings).toHaveLength(1);
    expect(rig.batches).toHaveLength(1);
    const points = last(rig).anchors;
    expect(points.length).toBeGreaterThanOrEqual(2);
    expect(points.length).toBeLessThan(20);
    const first = rig.at(points[0] as Anchor);
    const end = rig.at(points.at(-1) as Anchor);
    expect(pointDistance(first, path[0] as Point)).toBeLessThan(8);
    expect(pointDistance(end, path.at(-1) as Point)).toBeLessThan(8);
    // A click without a drag leaves a dot.
    const dot = shapeRig();
    dot.arm('brush');
    dot.click(POINTS[0]);
    expect(dot.drawings).toHaveLength(1);
    expect(last(dot).anchors).toHaveLength(1);
  });

  it('a_barely_moved_two_point_press_is_a_click_not_a_collapsed_shape', () => {
    const rig = shapeRig();
    rig.arm('rectangle');
    drag(rig, POINTS[0], { x: POINTS[0].x + 1, y: POINTS[0].y });
    expect(rig.drawings).toEqual([]);
    expect(rig.layer.controller.state, 'it waits for the second click').toBe('placing');
    // A second click on the same spot makes no rectangle and abandons the draft.
    rig.click(POINTS[0]);
    expect(rig.drawings).toEqual([]);
    expect(rig.layer.controller.state).toBe('idle');
    expect(rig.batches).toEqual([]);
  });

  it('a_shape_is_rebuilt_only_when_it_or_the_view_changes', () => {
    let built = 0;
    const counted: ToolSpec<EllipseGeometry> = {
      ...ELLIPSE,
      geometry(drawing, ctx) {
        built += 1;
        return ELLIPSE.geometry(drawing, ctx);
      },
    };
    const rig = new DrawingRig({ tools: [counted as ToolSpec] });
    const drawing: Drawing = {
      id: 'e1',
      tool: 'ellipse',
      anchors: [rig.anchorAt(POINTS[0]), rig.anchorAt(POINTS[2])],
    };
    rig.set([drawing]);
    const before = built;
    for (let move = 0; move < 8; move += 1) {
      rig.send('move', { x: 100 + move * 30, y: 450 }, { button: null });
    }
    expect(built, 'unchanged: the cached shape').toBe(before);
    // A different view invalidates it.
    rig.wheel(rig.inPlot(), 0, -100);
    expect(built).toBeGreaterThan(before);
    const panned = built;
    // So does editing the drawing.
    rig.set([{ ...drawing, anchors: [rig.anchorAt(POINTS[0]), rig.anchorAt(POINTS[3])] }]);
    expect(built).toBeGreaterThan(panned);
  });

  it('shapes_survive_extreme_and_broken_anchors', () => {
    const rig = shapeRig();
    // i64::MAX / 4 does not fit a double exactly; the largest safe time stands in for it.
    const wild: Anchor[] = [
      { time: Number.MAX_SAFE_INTEGER, price: 1e300 },
      { time: -Number.MAX_SAFE_INTEGER, price: -1e300 },
      { time: 0, price: 0 },
      { time: 0, price: 0 },
      { time: 1, price: 1 },
      { time: 2, price: 2 },
      { time: 3, price: 3 },
    ];
    for (const tool of SHAPE_TOOLS) {
      const count = tool === 'path' || tool === 'brush' ? 3 : 2;
      rig.set([{ id: 'wild', tool, anchors: wild.slice(0, count), text: 'label' }]);
      // Painting and hit-testing must neither throw nor hang.
      rig.select(['wild']);
      rig.click(POINTS[0]);
      rig.send('move', POINTS[1], { button: null });
    }
    const nan: Drawing = {
      id: 'nan',
      tool: 'rectangle',
      anchors: [
        { time: 0, price: Number.NaN },
        { time: 1, price: 1 },
      ],
    };
    const unreadable: StoredDrawing = { id: 'future', tool: 'future_shape_tool' };
    rig.set([nan, unreadable]);
    rig.click(POINTS[2]);
    expect(rig.selected()).toEqual([]);
  });

  it('committing_assigns_sequential_ids_and_selects_the_new_drawing', () => {
    const rig = shapeRig();
    rig.arm('rectangle');
    rig.click(POINTS[0]);
    rig.click(POINTS[1]);
    rig.arm('brush');
    rig.click(POINTS[2]);
    expect(rig.drawings.map((row) => row.id)).toEqual(['d1', 'd2']);
    expect(rig.selected()).toEqual(['d2']);
    // The crosshair draws nothing.
    rig.arm(null);
    rig.click({ x: 660, y: 470 });
    expect(rig.drawings).toHaveLength(2);
  });

  it('saved_drawings_reopen_as_the_same_shapes', () => {
    const rig = shapeRig();
    for (const tool of SHAPE_TOOLS) place(rig, tool);
    const back = (JSON.parse(JSON.stringify(rig.drawings)) as unknown[]).map((row) =>
      DrawingSchema.parse(row),
    );
    expect(back).toEqual(rig.drawings);
    expect(rig.drawings).toHaveLength(SHAPE_TOOLS.length);
  });

  it('the_text_of_a_shape_is_still_edited_in_the_dialog_not_in_place', () => {
    for (const tool of ['rectangle', 'ellipse', 'arrow'] as const) {
      const rig = shapeRig();
      place(rig, tool);
      rig.arm(null);
      const id = last(rig).id;
      rig.select([id]);
      expect(specOf(tool).textBox, `${tool} offers no invitation`).toBeUndefined();
      const anchors = last(rig).anchors;
      const middle = lerpPoint(rig.at(anchors[0] as Anchor), rig.at(anchors.at(-1) as Anchor), 0.5);
      rig.click(middle);
      expect(rig.events('textEditRequested'), tool).toEqual([]);
      expect(rig.selected()).toEqual([id]);
    }
  });
});

// MARK: Each tool by mouse and by touch

describe('each shape tool placed, hit, selected and edited by mouse and by touch', () => {
  it('is registered in V1_TOOLS, in V1_DRAWING_TOOL_IDS order', () => {
    for (const spec of SHAPE_TOOL_SPECS) expect(V1_TOOLS.get(spec.id)).toBe(spec);
    const order = SHAPE_TOOL_SPECS.map((spec) => V1_DRAWING_TOOL_IDS.indexOf(spec.id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  for (const touch of [false, true]) {
    for (const tool of SHAPE_TOOLS) {
      it(`${tool} by ${touch ? 'touch' : 'mouse'}`, () => {
        const rig = shapeRig();
        place(rig, tool, touch);
        if (tool === 'path' && touch) {
          // A finger's second tap is not a double click: Enter finishes it.
          rig.key('Enter');
        }
        expect(rig.drawings, `${tool} is placed`).toHaveLength(1);
        const id = last(rig).id;
        rig.arm(null);
        rig.select([]);
        const kind = touch ? ({ kind: 'touch' } as const) : {};

        // A stroke is hit within the pointer's reach of it: 14 px off it misses a mouse (6 px
        // and half the 2 px stroke) and hits a finger (20 px and half the stroke).
        const at = bodyPoint(rig, id);
        const off = offStroke(rig, id, at, 14);
        rig.click(off, kind);
        expect(rig.selected(), `14 px off the ${tool}`).toEqual(touch ? [id] : []);
        rig.select([]);
        rig.click(at, kind);
        expect(rig.selected(), `on the ${tool}`).toEqual([id]);

        // The body moves.
        const before = last(rig).anchors;
        drag(rig, at, { x: at.x + 35, y: at.y + 20 }, touch);
        expect(last(rig).anchors, `${tool} moved`).not.toEqual(before);
        expect(rig.batches).toHaveLength(2);

        // A handle reshapes it, grabbed off its centre but within reach.
        if (tool === 'brush') return;
        rig.select([id]);
        const handle = handlesOf(rig, id)[0];
        if (handle === undefined) throw new Error(tool);
        const grab = { x: handle.x - (touch ? 15 : 5), y: handle.y };
        const reshaped = last(rig).anchors;
        drag(rig, grab, { x: grab.x - 40, y: grab.y - 25 }, touch);
        expect(last(rig).anchors, `${tool} reshaped`).not.toEqual(reshaped);
        expect(rig.selected()).toEqual([id]);
      });
    }
  }
});

/** A point `distance` px from `at` across the stroke `at` is on, away from the shape's inside. */
function offStroke(rig: DrawingRig, id: DrawingId, at: Point, distance: number): Point {
  const screen = screenOf(rig, id);
  const paths = [
    ...screen.lines.map((path) => ({ path, closed: false })),
    ...screen.outlines.map((path) => ({ path, closed: true })),
  ];
  const nearest = (point: Point): number =>
    Math.min(...paths.map(({ path, closed }) => distanceToPolyline(point, path, closed)));
  for (const { path, closed } of paths) {
    const ring = closed && path[0] !== undefined ? [...path, path[0]] : path;
    for (let index = 1; index < ring.length; index += 1) {
      const [a, b] = [ring[index - 1], ring[index]];
      if (a === undefined || b === undefined || distanceToPolyline(at, [a, b], false) > 1e-6) {
        continue;
      }
      const length = pointDistance(a, b);
      const normal = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
      for (const sign of [-1, 1]) {
        const point = {
          x: at.x + sign * normal.x * distance,
          y: at.y + sign * normal.y * distance,
        };
        const inside = screen.outlines.some((outline) => polygonContains(outline, point));
        if (Math.abs(nearest(point) - distance) < 0.5 && !inside) return point;
      }
    }
  }
  throw new Error('no point off the stroke');
}

// MARK: What shape.rs builds and draw.rs paints

/** The rig's context, and a drawing of `tool` between screen points, in `style`. */
function built<G>(
  spec: ToolSpec<G>,
  points: readonly Point[],
  style: ResolvedDrawingStyle = defaultStyle(spec.id),
  text?: string,
): { geometry: G; drawing: Drawing; ctx: ToolContext; anchors: Point[] } {
  const rig = shapeRig();
  const ctx = rig.context();
  const made = buildDrawing(
    spec.id,
    'd',
    points.map((point) => rig.anchorAt(point)),
    style,
  );
  if (made === undefined) throw new Error(`${spec.id} is built`);
  const drawing = text === undefined ? made : { ...made, text };
  const geometry = spec.geometry(drawing, ctx);
  if (geometry === null) throw new Error(`${spec.id} has a shape`);
  return { geometry, drawing, ctx, anchors: drawing.anchors.map((anchor) => pointOf(anchor, ctx)) };
}

function painted<G>(
  spec: ToolSpec<G>,
  shape: { geometry: G; drawing: Drawing; ctx: ToolContext },
  state: PaintState = IDLE,
): RecordingContext {
  const rec = new RecordingContext();
  spec.paint(rec, shape.geometry, shape.drawing, state, shape.ctx);
  expect(rec.saveDepth(), 'the context is left as it was').toBe(0);
  return rec;
}

/** Every fill painted: its colour and the path it filled. */
function fills(rec: RecordingContext): { color: string; points: Point[] }[] {
  const out: { color: string; points: Point[] }[] = [];
  let color = '';
  const saved: string[] = [];
  let points: Point[] = [];
  for (const entry of rec.displayList()) {
    if (entry.op === 'set') {
      if (entry.prop === 'fillStyle') color = String(entry.value);
      continue;
    }
    const [x, y] = entry.args as number[];
    if (entry.op === 'save') saved.push(color);
    else if (entry.op === 'restore') color = saved.pop() ?? color;
    else if (entry.op === 'beginPath') points = [];
    else if (entry.op === 'moveTo' || entry.op === 'lineTo') points.push({ x: x ?? 0, y: y ?? 0 });
    else if (entry.op === 'fill') out.push({ color, points });
  }
  return out;
}

function roundRects(rec: RecordingContext): Rect[] {
  return rec.displayList().flatMap((entry) =>
    entry.op === 'roundRect'
      ? [
          {
            x: Number(entry.args[0]),
            y: Number(entry.args[1]),
            width: Number(entry.args[2]),
            height: Number(entry.args[3]),
          },
        ]
      : [],
  );
}

/** A number as the recording keeps it: to a thousandth. */
function shown(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

function shownPoint(point: Point): Point {
  return { x: shown(point.x), y: shown(point.y) };
}

function arcs(rec: RecordingContext): { x: number; y: number; radius: number }[] {
  return rec
    .displayList()
    .flatMap((entry) =>
      entry.op === 'arc'
        ? [{ x: Number(entry.args[0]), y: Number(entry.args[1]), radius: Number(entry.args[2]) }]
        : [],
    );
}

function styled(tool: ShapeTool, change: (style: ResolvedDrawingStyle) => void) {
  const style = structuredClone(defaultStyle(tool));
  change(style);
  return style;
}

/** One line of 14 px text with the rig's fixed-advance metrics. */
function lineHeight(ctx: ToolContext, size = 14): number {
  const sample = ctx.measure('Mg', `${size}px ${ctx.theme.palette.fontFamily}`);
  return Math.max(Math.ceil(sample.fontBoundingBoxAscent + sample.fontBoundingBoxDescent), 12);
}

const CORNERS = [
  { x: 200, y: 150 },
  { x: 400, y: 300 },
] as const;

describe('rectangle (shape.rs Geometry::Rectangle)', () => {
  it('outlines its corners, puts eight box handles on them and bounds them by half the stroke and 8 px', () => {
    const shape = built(RECTANGLE, CORNERS);
    const [a, b] = shape.anchors as [Point, Point];
    const [left, right] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    const { geometry } = shape;
    expect(geometry.lines).toEqual([]);
    expect(geometry.outlines).toEqual([
      [
        { x: left, y: top },
        { x: right, y: top },
        { x: right, y: bottom },
        { x: left, y: bottom },
      ],
    ]);
    expect(geometry.fill).toEqual(geometry.outlines[0]);
    expect(geometry.middle).toBeNull();
    expect(geometry.handles.map((handle) => handle.part)).toEqual(
      BOX_HANDLES.map((handle) => ({ kind: 'box', handle })),
    );
    expect(geometry.handles[4]).toMatchObject({ x: right, y: bottom });
    expect(geometry.handles[1]).toMatchObject({ x: (left + right) / 2, y: top });
    const raw = boundsOf([a, b]) as Rect;
    expect(RECTANGLE.bounds(geometry)).toEqual(rectExpand(raw, 2 / 2 + 8));
  });

  it('runs to the plot edge on the extended side and keeps the edge on the other', () => {
    const plot = shapeRig().frame().plot;
    const right = built(
      RECTANGLE,
      CORNERS,
      styled('rectangle', (style) => {
        style.extendRight = true;
      }),
    );
    const [a, b] = right.anchors as [Point, Point];
    const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    const edge = plot.x + plot.width;
    expect(right.geometry.outlines).toEqual([]);
    expect(right.geometry.lines).toEqual([
      [
        { x: x0, y: y0 },
        { x: edge, y: y0 },
      ],
      [
        { x: x0, y: y1 },
        { x: edge, y: y1 },
      ],
      [
        { x: x0, y: y0 },
        { x: x0, y: y1 },
      ],
    ]);
    expect(right.geometry.fill[1]).toEqual({ x: edge, y: y0 });
    expect(right.geometry.rect, 'the handles stay on the corners').toEqual({
      x: x0,
      y: y0,
      width: x1 - x0,
      height: y1 - y0,
    });
    // Its open side is no edge: a press there misses, the far end of the band hits.
    const tolerance = strokeTolerance(false, 2);
    expect(RECTANGLE.hitTest(right.geometry, { x: edge - 10, y: y0 }, tolerance)).toBe(true);
    const both = built(
      RECTANGLE,
      CORNERS,
      styled('rectangle', (style) => {
        style.extendLeft = true;
        style.extendRight = true;
        style.fill.enabled = false;
      }),
    );
    expect(both.geometry.lines).toEqual([
      [
        { x: plot.x, y: y0 },
        { x: edge, y: y0 },
      ],
      [
        { x: plot.x, y: y1 },
        { x: edge, y: y1 },
      ],
    ]);
    expect(RECTANGLE.hitTest(both.geometry, { x: x0, y: (y0 + y1) / 2 }, tolerance)).toBe(false);
    expect(RECTANGLE.bounds(both.geometry)?.x).toBe(plot.x - 9);
  });

  it('is hit on its outline, and inside only while it has a fill', () => {
    const tolerance = strokeTolerance(false, 2);
    const filled = built(RECTANGLE, CORNERS);
    const bare = built(
      RECTANGLE,
      CORNERS,
      styled('rectangle', (style) => {
        style.fill.enabled = false;
      }),
    );
    const [a, b] = filled.anchors as [Point, Point];
    const inside = lerpPoint(a, b, 0.5);
    const edge = { x: Math.min(a.x, b.x) - tolerance + 0.5, y: inside.y };
    const beyond = { x: Math.min(a.x, b.x) - tolerance - 0.5, y: inside.y };
    expect(RECTANGLE.hitTest(filled.geometry, inside, tolerance)).toBe(true);
    expect(RECTANGLE.hitTest(bare.geometry, inside, tolerance)).toBe(false);
    for (const shape of [filled, bare]) {
      expect(RECTANGLE.hitTest(shape.geometry, edge, tolerance)).toBe(true);
      expect(RECTANGLE.hitTest(shape.geometry, beyond, tolerance)).toBe(false);
    }
  });

  it('draws its middle line through the centre across the extension, and it is hit', () => {
    const plot = shapeRig().frame().plot;
    const shape = built(
      RECTANGLE,
      CORNERS,
      styled('rectangle', (style) => {
        style.middleLine = { enabled: true, color: 0xff9800ff, width: 1, dash: 'dashed' };
        style.extendLeft = true;
        style.fill.enabled = false;
      }),
    );
    const [a, b] = shape.anchors as [Point, Point];
    const y = (a.y + b.y) / 2;
    const right = Math.max(a.x, b.x);
    expect(shape.geometry.middle).toEqual([
      { x: plot.x, y },
      { x: right, y },
    ]);
    expect(
      RECTANGLE.hitTest(shape.geometry, { x: plot.x + 20, y }, strokeTolerance(false, 2)),
    ).toBe(true);
    const segments = gather(painted(RECTANGLE, shape).displayList()).segments;
    const middle = segments.filter((segment) => segment.color === packedCss(0xff9800ff));
    expect(middle).toHaveLength(1);
    expect(middle[0]).toMatchObject({
      from: [shown(plot.x), shown(y)],
      to: [shown(right), shown(y)],
      width: 1,
    });
  });

  it('fills first, in its fill colour, only while it has a fill', () => {
    const filled = built(RECTANGLE, CORNERS);
    const style = defaultStyle('rectangle');
    const painting = fills(painted(RECTANGLE, filled));
    expect(painting).toEqual([
      { color: packedCss(style.fill.color), points: filled.geometry.fill.map(shownPoint) },
    ]);
    const first = painted(RECTANGLE, filled)
      .displayList()
      .findIndex((op) => op.op === 'fill');
    const stroke = painted(RECTANGLE, filled)
      .displayList()
      .findIndex((op) => op.op === 'stroke');
    expect(first).toBeLessThan(stroke);
    const bare = built(
      RECTANGLE,
      CORNERS,
      styled('rectangle', (change) => {
        change.fill.enabled = false;
      }),
    );
    expect(fills(painted(RECTANGLE, bare))).toEqual([]);
  });

  it('wears a halo 5 px wider than its border while hovered or selected', () => {
    const shape = built(RECTANGLE, CORNERS);
    const halos = (state: PaintState): number =>
      gather(painted(RECTANGLE, shape, state).displayList()).segments.filter(
        (segment) => segment.width === 2 + 5,
      ).length;
    expect(halos(IDLE)).toBe(0);
    // Four sides, the last one closing the path (which the recording does not list).
    expect(halos({ ...IDLE, hovered: true })).toBe(3);
    expect(halos({ ...IDLE, selected: true })).toBe(3);
  });

  it('centres its text in the box, lifted off a middle line', () => {
    const plain = built(RECTANGLE, CORNERS, defaultStyle('rectangle'), 'zone');
    const height = lineHeight(plain.ctx);
    const centre = lerpPoint(plain.anchors[0] as Point, plain.anchors[1] as Point, 0.5);
    const [text] = gather(painted(RECTANGLE, plain).displayList()).texts;
    expect(text).toMatchObject({ text: 'zone', y: shown(centre.y - height / 2) });
    const lifted = built(
      RECTANGLE,
      CORNERS,
      styled('rectangle', (style) => {
        style.middleLine.enabled = true;
      }),
      'zone',
    );
    const [over] = gather(painted(RECTANGLE, lifted).displayList()).texts;
    expect(over).toMatchObject({ text: 'zone', y: shown(centre.y - height - 2) });
    const hidden = built(
      RECTANGLE,
      CORNERS,
      styled('rectangle', (style) => {
        style.hideText = true;
      }),
      'zone',
    );
    expect(gather(painted(RECTANGLE, hidden).displayList()).texts).toEqual([]);
  });

  it('holds a square under Shift, and the pointer without it', () => {
    const square = RECTANGLE.constrain?.([{ x: 100, y: 100 }], { x: 160, y: 120 }, true);
    expect(square).toEqual({ x: 160, y: 160 });
    expect(RECTANGLE.constrain?.([{ x: 100, y: 100 }], { x: 160, y: 120 }, false)).toEqual({
      x: 160,
      y: 120,
    });
  });
});

describe('ellipse (shape.rs Geometry::Ellipse)', () => {
  it('is the ellipse its corners bound, with eight box handles', () => {
    const shape = built(ELLIPSE, CORNERS);
    const [a, b] = shape.anchors as [Point, Point];
    const centre = lerpPoint(a, b, 0.5);
    const [rx, ry] = [Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2];
    expect(rx).not.toBeCloseTo(ry, 0);
    for (const point of shape.geometry.polygon) {
      expect(((point.x - centre.x) / rx) ** 2 + ((point.y - centre.y) / ry) ** 2).toBeCloseTo(1, 3);
    }
    expect(shape.geometry.handles.map((handle) => handle.part)).toEqual(
      BOX_HANDLES.map((handle) => ({ kind: 'box', handle })),
    );
    expect(ELLIPSE.bounds(shape.geometry)).toEqual(rectExpand(boundsOf([a, b]) as Rect, 9));
  });

  it('is hit on its outline, and inside only while it has a fill', () => {
    const tolerance = strokeTolerance(false, 2);
    const filled = built(ELLIPSE, CORNERS);
    const bare = built(
      ELLIPSE,
      CORNERS,
      styled('ellipse', (style) => {
        style.fill.enabled = false;
      }),
    );
    const [a, b] = filled.anchors as [Point, Point];
    const centre = lerpPoint(a, b, 0.5);
    // A box's corner is outside the ellipse, far from its outline.
    const corner = { x: Math.min(a.x, b.x) + 8, y: Math.min(a.y, b.y) + 8 };
    const side = { x: Math.max(a.x, b.x) + tolerance - 0.5, y: centre.y };
    expect(ELLIPSE.hitTest(filled.geometry, centre, tolerance)).toBe(true);
    expect(ELLIPSE.hitTest(bare.geometry, centre, tolerance)).toBe(false);
    expect(ELLIPSE.hitTest(filled.geometry, corner, tolerance)).toBe(false);
    expect(ELLIPSE.hitTest(bare.geometry, side, tolerance)).toBe(true);
  });

  it('fills only while it has a fill, and centres its text', () => {
    const shape = built(ELLIPSE, CORNERS, defaultStyle('ellipse'), 'cycle');
    expect(fills(painted(ELLIPSE, shape))).toEqual([
      {
        color: packedCss(defaultStyle('ellipse').fill.color),
        points: shape.geometry.polygon.map(shownPoint),
      },
    ]);
    const bare = built(
      ELLIPSE,
      CORNERS,
      styled('ellipse', (style) => {
        style.fill.enabled = false;
      }),
    );
    expect(fills(painted(ELLIPSE, bare))).toEqual([]);
    const centre = lerpPoint(shape.anchors[0] as Point, shape.anchors[1] as Point, 0.5);
    const [text] = gather(painted(ELLIPSE, shape).displayList()).texts;
    expect(text).toMatchObject({ text: 'cycle', y: shown(centre.y - lineHeight(shape.ctx) / 2) });
  });

  it('holds a circle under Shift', () => {
    expect(ELLIPSE.constrain?.([{ x: 100, y: 100 }], { x: 60, y: 130 }, true)).toEqual({
      x: 60,
      y: 140,
    });
    expect(ELLIPSE.constrain?.([{ x: 100, y: 100 }], { x: 60, y: 130 }, false)).toEqual({
      x: 60,
      y: 130,
    });
  });
});

describe('arrowheads (shape.rs with_heads, head_size)', () => {
  const FROM = { x: 200, y: 200 };
  const TO = { x: 500, y: 200 };

  for (const width of [2, 4]) {
    it(`puts a head ${8 + width * 2.5} px long at the end of a ${width} px line and pulls the line back`, () => {
      const shape = built(
        ARROW,
        [FROM, TO],
        styled('arrow', (style) => {
          style.stroke.width = width;
        }),
      );
      const [start, end] = shape.anchors as [Point, Point];
      const length = 8 + width * 2.5;
      expect(shape.geometry.heads).toHaveLength(1);
      const [tip, left, right] = shape.geometry.heads[0] as [Point, Point, Point];
      expect(tip).toEqual(end);
      const base = lerpPoint(left, right, 0.5);
      expect(pointDistance(base, tip)).toBeCloseTo(length, 6);
      expect(pointDistance(left, right)).toBeCloseTo(length, 6);
      expect(shape.geometry.line[0]).toEqual(start);
      expect(shape.geometry.line[1]?.x).toBeCloseTo(end.x - length * 0.8, 6);
    });
  }

  it('a head never reaches past 0.9 of a short line', () => {
    const shape = built(ARROW, [FROM, { x: 210, y: 200 }]);
    const [start, end] = shape.anchors as [Point, Point];
    const reach = Math.min(13, pointDistance(start, end) * 0.9);
    const [tip, left, right] = shape.geometry.heads[0] as [Point, Point, Point];
    expect(pointDistance(lerpPoint(left, right, 0.5), tip)).toBeCloseTo(reach, 6);
  });

  it('puts each head on the end its style names, start and end alike', () => {
    for (const spec of [ARROW, PATH] as ToolSpec<PathGeometry | ArrowGeometry>[]) {
      const points = spec === ARROW ? [FROM, TO] : [FROM, { x: 350, y: 300 }, TO];
      const end = built(spec, points);
      expect(
        end.geometry.heads.map((head) => head[0]),
        `${spec.id}: an end head by default`,
      ).toEqual([end.anchors.at(-1)]);
      const start = built(
        spec,
        points,
        styled(spec.id as ShapeTool, (style) => {
          style.headStart = 'arrow';
          style.headEnd = 'plain';
        }),
      );
      expect(
        start.geometry.heads.map((head) => head[0]),
        spec.id,
      ).toEqual([start.anchors[0]]);
      expect(start.geometry.line.at(-1), 'the plain end is not pulled back').toEqual(
        start.anchors.at(-1),
      );
    }
  });

  it('a head is hit anywhere inside it, not only near its edge', () => {
    for (const spec of [ARROW, PATH] as ToolSpec<PathGeometry | ArrowGeometry>[]) {
      // 10 px wide: a head 33 px long and 33 px across.
      const points = spec === ARROW ? [FROM, TO] : [FROM, { x: 350, y: 200 }, TO];
      const shape = built(
        spec,
        points,
        styled(spec.id as ShapeTool, (style) => {
          style.stroke.width = 10;
        }),
      );
      const tip = shape.anchors.at(-1) as Point;
      // 22 px back from the tip: the head is 11 px either side of the line there.
      expect(spec.hitTest(shape.geometry, { x: tip.x - 22, y: tip.y + 5 }, 1), spec.id).toBe(true);
      expect(spec.hitTest(shape.geometry, { x: tip.x - 22, y: tip.y + 13 }, 1), spec.id).toBe(
        false,
      );
    }
  });

  it('paints each head solid in the stroke colour, ringed 1 px, with a 4 px halo', () => {
    for (const spec of [ARROW, PATH] as ToolSpec<PathGeometry | ArrowGeometry>[]) {
      const points = spec === ARROW ? [FROM, TO] : [FROM, { x: 350, y: 300 }, TO];
      const shape = built(
        spec,
        points,
        styled(spec.id as ShapeTool, (style) => {
          style.headStart = 'arrow';
        }),
      );
      const color = packedCss(defaultStyle(spec.id).stroke.color);
      expect(fills(painted(spec, shape)), spec.id).toEqual(
        shape.geometry.heads.map((head) => ({ color, points: head.map(shownPoint) })),
      );
      const rings = gather(painted(spec, shape).displayList()).segments.filter(
        (segment) => segment.width === 1 && segment.color === color,
      );
      expect(rings, `${spec.id}: two heads' rings`).toHaveLength(4);
      const halo = gather(painted(spec, shape, { ...IDLE, hovered: true }).displayList()).segments;
      expect(
        halo.filter(
          (segment) => segment.width === 4 && segment.color === withOpacity(color, HALO_ALPHA),
        ),
      ).toHaveLength(4);
      expect(halo.filter((segment) => segment.width === 2 + 5)).not.toEqual([]);
    }
  });
});

describe('path (shape.rs Geometry::Path)', () => {
  it('has a handle on every vertex, the ends where they were placed', () => {
    const shape = built(PATH, [POINTS[0], POINTS[1], POINTS[2], POINTS[3]]);
    expect(shape.geometry.handles).toEqual(
      shape.anchors.map((anchor, index) => ({
        part: { kind: 'anchor', index },
        x: anchor.x,
        y: anchor.y,
        control: false,
      })),
    );
    expect(shape.geometry.line.slice(0, 3)).toEqual(shape.anchors.slice(0, 3));
    expect(shape.geometry.line[3], 'the end is pulled back from its head').not.toEqual(
      shape.anchors[3],
    );
    expect(PATH.bounds(shape.geometry)).toEqual(rectExpand(boundsOf(shape.anchors) as Rect, 9));
  });

  it('is hit along its segments and not across the gap between its ends', () => {
    const shape = built(PATH, [POINTS[0], POINTS[1], POINTS[2], POINTS[3]]);
    const tolerance = strokeTolerance(false, 2);
    const [a, b, , d] = shape.anchors as [Point, Point, Point, Point];
    expect(PATH.hitTest(shape.geometry, lerpPoint(a, b, 0.5), tolerance)).toBe(true);
    expect(PATH.hitTest(shape.geometry, lerpPoint(a, d, 0.5), tolerance)).toBe(false);
  });
});

describe('brush (shape.rs freehand)', () => {
  it('cuts a corner with two smoothing passes and keeps its ends', () => {
    const shape = built(BRUSH, [
      { x: 100, y: 100 },
      { x: 300, y: 100 },
      { x: 300, y: 300 },
    ]);
    const [a, corner, c] = shape.anchors as [Point, Point, Point];
    const { line } = shape.geometry;
    expect(line[0]).toEqual(a);
    expect(line.at(-1)).toEqual(c);
    expect(line.length).toBeGreaterThan(3);
    expect(distanceToPolyline(corner, line, false)).toBeGreaterThan(20);
  });

  it('gives a dot a hair of length, bounds it by half its width and 2 px, and has no handles', () => {
    const shape = built(BRUSH, [{ x: 300, y: 200 }]);
    const [dot] = shape.anchors as [Point];
    expect(shape.geometry.line).toEqual([dot, { x: dot.x + 0.01, y: dot.y }]);
    expect(BRUSH.hitTest(shape.geometry, { x: dot.x, y: dot.y + 6.5 }, 7)).toBe(true);
    expect(BRUSH.handles(shape.geometry)).toEqual([]);
    const box = BRUSH.bounds(shape.geometry);
    expect(box?.x).toBeCloseTo(dot.x - 3, 6);
    expect(box?.y).toBeCloseTo(dot.y - 3, 6);
    expect(box?.width).toBeCloseTo(6.01, 6);
    expect(box?.height).toBeCloseTo(6, 6);
    // A stroke is only a line: inside its bend is not on it.
    const bend = built(BRUSH, [
      { x: 100, y: 100 },
      { x: 300, y: 100 },
      { x: 300, y: 300 },
    ]);
    expect(BRUSH.hitTest(bend.geometry, { x: 250, y: 150 }, strokeTolerance(false, 2))).toBe(false);
  });

  it('strokes solid whatever its pattern, with a halo 6 px wider while emphasized', () => {
    const shape = built(
      BRUSH,
      [
        { x: 100, y: 100 },
        { x: 300, y: 120 },
      ],
      styled('brush', (style) => {
        style.stroke.dash = 'dashed';
      }),
    );
    const color = packedCss(defaultStyle('brush').stroke.color);
    const idle = gather(painted(BRUSH, shape).displayList()).segments;
    expect(idle.length).toBeGreaterThan(0);
    expect(idle.every((segment) => segment.width === 2 && segment.dash.length === 0)).toBe(true);
    const halo = gather(painted(BRUSH, shape, { ...IDLE, selected: true }).displayList()).segments;
    expect(
      halo.filter(
        (segment) => segment.width === 8 && segment.color === withOpacity(color, HALO_ALPHA),
      ),
    ).not.toEqual([]);
  });

  it('is framed by the framework while hovered or selected, having no handles', () => {
    const rig = shapeRig();
    const stroke: Drawing = {
      id: 'b1',
      tool: 'brush',
      anchors: [rig.anchorAt({ x: 300, y: 200 }), rig.anchorAt({ x: 400, y: 260 })],
    };
    rig.set([stroke]);
    rig.select(['b1']);
    const edit = rig.layer.layers.find((each) => each.id === 'drawing-edit');
    if (edit === undefined) throw new Error('the edit layer');
    const rec = new RecordingContext();
    edit.paint(rec, rig.frame());
    expect(rec.displayList().some((op) => op.op === 'rect')).toBe(true);
  });
});

describe('arrow (shape.rs Geometry::Arrow, draw.rs draw_arrow_extras)', () => {
  const RISING = [
    { x: 200, y: 300 },
    { x: 450, y: 150 },
  ] as const;

  it('snaps to a multiple of 45 degrees under Shift', () => {
    const level = ARROW.constrain?.([{ x: 100, y: 100 }], { x: 200, y: 108 }, true);
    expect(level?.y).toBeCloseTo(100, 6);
    expect(ARROW.constrain?.([{ x: 100, y: 100 }], { x: 200, y: 108 }, false)).toEqual({
      x: 200,
      y: 108,
    });
  });

  it('has a handle on each end and its text above its middle', () => {
    const shape = built(ARROW, RISING, defaultStyle('arrow'), 'breakout');
    const [a, b] = shape.anchors as [Point, Point];
    expect(shape.geometry.handles.map((handle) => [handle.x, handle.y])).toEqual([
      [a.x, a.y],
      [b.x, b.y],
    ]);
    const middle = lerpPoint(a, b, 0.5);
    const [text] = gather(painted(ARROW, shape).displayList()).texts;
    expect(text).toMatchObject({
      text: 'breakout',
      y: shown(middle.y - 6 - lineHeight(shape.ctx)),
    });
  });

  it('puts a dot on its middle only when asked, as wide as the line and 2 px', () => {
    expect(arcs(painted(ARROW, built(ARROW, RISING)))).toEqual([]);
    const shape = built(
      ARROW,
      RISING,
      styled('arrow', (style) => {
        style.middlePoint = true;
        style.stroke.width = 3;
      }),
    );
    const middle = lerpPoint(shape.anchors[0] as Point, shape.anchors[1] as Point, 0.5);
    expect(arcs(painted(ARROW, shape))).toEqual([{ ...shownPoint(middle), radius: 5 }]);
  });

  it('labels each end with its price, beyond the end', () => {
    const shape = built(
      ARROW,
      RISING,
      styled('arrow', (style) => {
        style.priceLabels = true;
      }),
    );
    const rec = painted(ARROW, shape);
    const texts = gather(rec.displayList()).texts.map((text) => text.text);
    const [first, second] = shape.drawing.anchors as [Anchor, Anchor];
    expect(texts).toEqual([
      shape.ctx.format.price(first.price),
      shape.ctx.format.price(second.price),
    ]);
    const [start, end] = roundRects(rec);
    const [a, b] = shape.anchors as [Point, Point];
    // The start's label sits left of it (the arrow comes from the left), the end's right of it.
    expect((start?.x ?? 0) + (start?.width ?? 0)).toBeLessThan(a.x);
    expect(end?.x).toBeGreaterThan(b.x);
    expect(arcs(rec)).toEqual([]);
  });

  it('shows its statistics while selected, or always when asked, beside the line', () => {
    const stats = (always: boolean) =>
      styled('arrow', (style) => {
        style.stats = { ...style.stats, distance: true, alwaysShow: always };
      });
    const shape = built(ARROW, RISING, stats(false));
    expect(roundRects(painted(ARROW, shape))).toEqual([]);
    const selected = painted(ARROW, shape, { ...IDLE, selected: true });
    const periods =
      Math.round(shape.ctx.projection.indexOfTime((shape.drawing.anchors[1] as Anchor).time)) -
      Math.round(shape.ctx.projection.indexOfTime((shape.drawing.anchors[0] as Anchor).time));
    expect(gather(selected.displayList()).texts.map((text) => text.text)).toEqual([
      `+${periods} periods`,
    ]);
    expect(roundRects(painted(ARROW, built(ARROW, RISING, stats(true))))).toHaveLength(1);
    // Rising, the card hangs 14 px below the middle; falling, it stands 14 px above it.
    const [a, b] = shape.anchors as [Point, Point];
    const [below] = roundRects(selected);
    expect(below?.y).toBe(shown(lerpPoint(a, b, 0.5).y + 14));
    const falling = built(ARROW, [RISING[1], RISING[0]], stats(true));
    const [above] = roundRects(painted(ARROW, falling));
    const fallingMiddle = lerpPoint(falling.anchors[0] as Point, falling.anchors[1] as Point, 0.5);
    expect((above?.y ?? 0) + (above?.height ?? 0)).toBeCloseTo(fallingMiddle.y - 14, 2);
  });

  it('puts its statistics at the start, the middle or the end', () => {
    const at = (position: 'left' | 'center' | 'right') => {
      const shape = built(
        ARROW,
        RISING,
        styled('arrow', (style) => {
          style.stats = { ...style.stats, angle: true, position, alwaysShow: true };
        }),
      );
      const [card] = roundRects(painted(ARROW, shape));
      return { centre: (card?.x ?? 0) + (card?.width ?? 0) / 2, anchors: shape.anchors };
    };
    const left = at('left');
    const [a, b] = left.anchors as [Point, Point];
    expect(left.centre).toBeCloseTo(a.x, 2);
    expect(at('center').centre).toBeCloseTo((a.x + b.x) / 2, 2);
    expect(at('right').centre).toBeCloseTo(b.x, 2);
  });
});

// MARK: Properties

describe('shape properties', () => {
  it('projects, bounds, hits and paints any shape drawing in view, leaving the context as it was', () => {
    const rig = shapeRig();
    const ctx = rig.context();
    const inView = fc
      .record({
        x: fc.double({ min: 20, max: 680, noNaN: true }),
        y: fc.double({ min: 20, max: 470, noNaN: true }),
      })
      .map((point) => rig.anchorAt(point));
    for (const spec of SHAPE_TOOL_SPECS) {
      const most = spec.id === 'path' || spec.id === 'brush' ? 8 : 2;
      const fewest = spec.id === 'brush' ? 1 : 2;
      fc.assert(
        fc.property(
          v1Drawing({ tool: spec.id, maxAnchors: most }),
          fc.array(inView, { minLength: fewest, maxLength: most }),
          fc.boolean(),
          (generated, anchors, selected) => {
            const drawing: Drawing = { ...generated, anchors };
            const geometry = spec.geometry(drawing, ctx);
            expect(geometry).not.toBeNull();
            if (geometry === null) return;
            const box = spec.bounds(geometry);
            if (box === null) throw new Error('bounded');
            // Every handle and anchor is inside the bounds, which keep a margin around them; a
            // brush's are its smoothed line's, which cuts the corners its samples make.
            const corners = spec.id === 'brush' ? [] : anchors.map((a) => pointOf(a, ctx));
            const points = [...spec.handles(geometry), ...corners];
            for (const point of points) {
              expect(point.x).toBeGreaterThan(box.x);
              expect(point.x).toBeLessThan(box.x + box.width);
              expect(point.y).toBeGreaterThan(box.y);
              expect(point.y).toBeLessThan(box.y + box.height);
            }
            // Nothing is hit well outside the bounds.
            expect(
              spec.hitTest(geometry, { x: box.x - 30, y: box.y - 30 }, strokeTolerance(false, 2)),
            ).toBe(false);
            const rec = new RecordingContext();
            spec.paint(
              rec,
              geometry,
              drawing,
              { selected, hovered: !selected, preview: false },
              ctx,
            );
            expect(rec.saveDepth()).toBe(0);
            expect(rec.displayList().length).toBeGreaterThan(0);
          },
        ),
        { numRuns: 25 },
      );
    }
  });
});
