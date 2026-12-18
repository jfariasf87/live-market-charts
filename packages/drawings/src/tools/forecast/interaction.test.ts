// Ported from DegenView src/ui/drawing/layer/tests/mod.rs (GPL-3.0-only).
// The Long position, Short position and Date and price range tools through the chart's own input
// (`DrawingRig`), by mouse and by touch: placement, hitting by the zones, selection, body and handle
// drags, the stats that wait for a selection and the axis tags; and the whole-lifecycle loops of
// tests/mod.rs run over them.
import { type Point, RecordingContext } from '@md/chart/api';
import { gather } from '@md/chart/testing';
import { DEFAULT_VIEWPORT } from '@md/core/chart/viewport';
import { constrainAnchors } from '@md/core/drawing/model';
import {
  type Anchor,
  type Drawing,
  Drawing as DrawingSchema,
  V1_DRAWING_TOOL_IDS,
} from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import type { ToolSpec } from '../../api/index.ts';
import { DrawingRig } from '../../framework/testing.ts';
import { V1_TOOLS } from '../../registry/index.ts';
import {
  DATE_AND_PRICE_RANGE,
  FORECAST_TOOL_SPECS,
  LONG_POSITION,
  type MeasureGeometry,
  type PositionGeometry,
  SHORT_POSITION,
} from './index.ts';
import { words } from './testing.ts';

type ForecastTool = 'long_position' | 'short_position' | 'date_and_price_range';

const FORECAST_TOOLS: readonly ForecastTool[] = [
  'long_position',
  'short_position',
  'date_and_price_range',
];

/**
 * DegenView's `POINTS`, the first four: well inside the rig's 704 × 496 plot, and what the tools
 * are placed with.
 */
const POINTS = [
  { x: 200, y: 300 },
  { x: 420, y: 110 },
  { x: 640, y: 270 },
  { x: 520, y: 340 },
] as const;

const MOUSE = {} as const;
const TOUCH = { kind: 'touch' } as const;

function forecastRig(options: ConstructorParameters<typeof DrawingRig>[0] = {}): DrawingRig {
  return new DrawingRig({ tools: FORECAST_TOOL_SPECS, ...options });
}

function specOf(tool: ForecastTool): ToolSpec {
  const spec = FORECAST_TOOL_SPECS.find((row) => row.id === tool);
  if (spec === undefined) throw new Error(tool);
  return spec;
}

function last(rig: DrawingRig): Drawing {
  const drawing = rig.drawings.at(-1);
  if (drawing === undefined) throw new Error('a drawing');
  return drawing as Drawing;
}

/** A press, the moves to `to`, a release, as a hand drags. */
function drag(rig: DrawingRig, from: Point, to: Point, touch = false): void {
  rig.drag(from, to.x - from.x, to.y - from.y, touch ? TOUCH : MOUSE);
}

/** The gesture that places `tool` with `POINTS`, by clicks (`Rig::place`). */
function place(rig: DrawingRig, tool: ForecastTool, touch = false): Drawing {
  const kind = touch ? TOUCH : MOUSE;
  rig.arm(tool);
  rig.click(POINTS[0], kind);
  if (tool === 'date_and_price_range') rig.click(POINTS[2], kind);
  return last(rig);
}

function shapeOf(rig: DrawingRig, id: string): PositionGeometry & MeasureGeometry {
  const drawing = rig.drawing(id);
  const geometry = rig.layer.controller.geometry(drawing, rig.context());
  if (geometry === null) throw new Error(`${drawing.tool} has a shape`);
  return geometry as PositionGeometry & MeasureGeometry;
}

/** A point inside the drawing's body, clear of every handle. */
function bodyPoint(rig: DrawingRig, id: string): Point {
  const shape = shapeOf(rig, id);
  const zone = shape.boxes?.[0]?.rect ?? shape.rect;
  const point = { x: zone.x + zone.width * 0.4, y: zone.y + zone.height * 0.4 };
  const near = shape.handles.some(
    (handle) => Math.hypot(handle.x - point.x, handle.y - point.y) < 14,
  );
  if (near) throw new Error('the body point is on a handle');
  return point;
}

function layerTexts(rig: DrawingRig, id: 'drawings' | 'drawing-tags' | 'drawing-edit') {
  const layer = rig.layer.layers.find((each) => each.id === id);
  if (layer === undefined) throw new Error(id);
  const rec = new RecordingContext();
  layer.paint(rec, rig.frame());
  expect(rec.saveDepth()).toBe(0);
  return rec;
}

// MARK: tests/mod.rs, the loops that visit every tool

describe('the position and range tools, as the whole-lifecycle loops of DegenView tests/mod.rs run them', () => {
  it('every_tool_is_placed_with_one_gesture_and_one_undo_step', () => {
    for (const tool of FORECAST_TOOLS) {
      const rig = forecastRig();
      place(rig, tool);
      expect(rig.drawings, `${tool} did not commit`).toHaveLength(1);
      expect(last(rig).tool).toBe(tool);
      expect(rig.batches, `${tool}: one gesture, one step`).toHaveLength(1);
      expect(rig.batches[0]?.[0]?.kind).toBe('create');
      expect(rig.selected(), `${tool} selects what it made`).toEqual([last(rig).id]);
      expect(rig.layer.controller.state, `${tool} left a gesture behind`).toBe('idle');
      expect(rig.frame().drawings.armed, 'keep drawing stays on the tool').toBe(tool);
    }
  });

  it('every_placed_tool_can_be_selected_moved_and_deleted', () => {
    for (const tool of FORECAST_TOOLS) {
      const rig = forecastRig();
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
      expect(rig.batches.at(-1)?.[0]?.kind).toBe('set_anchors');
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
    for (const tool of FORECAST_TOOLS) {
      const rig = forecastRig();
      place(rig, tool);
      const id = last(rig).id;
      rig.arm(null);
      rig.select([id]);
      const count = shapeOf(rig, id).handles.length;
      expect(count, `${tool} offers no handle`).toBe(tool === 'date_and_price_range' ? 2 : 3);
      for (let index = 0; index < count; index += 1) {
        // The shape changes under each drag, so its handles are read afresh.
        const handle = shapeOf(rig, id).handles[index];
        if (handle === undefined) throw new Error('a handle');
        const before = last(rig);
        const steps = rig.batches.length;
        // Away from the other handles, inside the plot.
        const to =
          handle.x < 450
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

  it('shapes_survive_extreme_and_broken_anchors', () => {
    const rig = forecastRig();
    // i64::MAX / 4 does not fit a double exactly; the largest safe time stands in for it.
    const wild: Anchor[] = [
      { time: Number.MAX_SAFE_INTEGER, price: 1e300 },
      { time: -Number.MAX_SAFE_INTEGER, price: -1e300 },
      { time: 0, price: 0 },
      { time: 0, price: 0 },
    ];
    for (const tool of FORECAST_TOOLS) {
      const count = tool === 'date_and_price_range' ? 2 : 3;
      rig.set([{ id: 'wild', tool, anchors: wild.slice(0, count), text: 'label' }]);
      // Painting and hit-testing must neither throw nor hang.
      rig.select(['wild']);
      rig.click(POINTS[0]);
      rig.send('move', POINTS[1], { button: null });
      rig.set([{ id: 'wild', tool, anchors: wild.slice(1, count + 1), text: 'label' }]);
      rig.click(POINTS[0]);
    }
    const nan: Drawing = {
      id: 'nan',
      tool: 'long_position',
      anchors: [
        { time: 0, price: Number.NaN },
        { time: 1, price: 1 },
        { time: 1, price: 1 },
      ],
    };
    rig.set([nan, { id: 'future', tool: 'future_shape_tool' }]);
    rig.click(POINTS[2]);
    expect(rig.selected()).toEqual([]);
  });

  it('saved_drawings_reopen_as_the_same_shapes', () => {
    const rig = forecastRig();
    for (const tool of FORECAST_TOOLS) place(rig, tool);
    const back = (JSON.parse(JSON.stringify(rig.drawings)) as unknown[]).map((row) =>
      DrawingSchema.parse(row),
    );
    expect(back).toEqual(rig.drawings);
    expect(rig.drawings).toHaveLength(FORECAST_TOOLS.length);
  });

  it('the_text_of_a_shape_is_still_edited_in_the_dialog_not_in_place', () => {
    for (const tool of FORECAST_TOOLS) {
      const rig = forecastRig();
      place(rig, tool);
      rig.arm(null);
      const id = last(rig).id;
      rig.select([id]);
      expect(specOf(tool).textBox, `${tool} offers no invitation`).toBeUndefined();
      rig.click(bodyPoint(rig, id));
      expect(rig.events('textEditRequested'), tool).toEqual([]);
      expect(rig.selected()).toEqual([id]);
    }
  });

  it('a_barely_moved_two_point_press_is_a_click_not_a_collapsed_shape', () => {
    const rig = forecastRig();
    rig.arm('date_and_price_range');
    rig.drag(POINTS[0], 1, 0);
    expect(rig.drawings).toEqual([]);
    expect(rig.layer.controller.state, 'it waits for the second click').toBe('placing');
    // A second click on the same spot makes no range and abandons the draft.
    rig.click(POINTS[0]);
    expect(rig.drawings).toEqual([]);
    expect(rig.layer.controller.state).toBe('idle');
    expect(rig.batches).toEqual([]);
  });

  it('a_two_point_shape_can_also_be_dragged_out', () => {
    const rig = forecastRig();
    rig.arm('date_and_price_range');
    drag(rig, POINTS[0], POINTS[2]);
    expect(rig.drawings).toHaveLength(1);
    expect(rig.batches).toHaveLength(1);
    const touch = forecastRig();
    touch.arm('date_and_price_range');
    drag(touch, POINTS[0], POINTS[2], true);
    expect(touch.drawings).toHaveLength(1);
    expect(touch.engine.viewport).toEqual(DEFAULT_VIEWPORT);
  });

  it('a_locked_drawing_selects_but_does_not_move', () => {
    for (const tool of FORECAST_TOOLS) {
      const rig = forecastRig();
      place(rig, tool);
      const id = last(rig).id;
      rig.set([{ ...last(rig), locked: true }]);
      rig.arm(null);
      rig.select([]);
      const at = bodyPoint(rig, id);
      const steps = rig.batches.length;
      rig.click(at);
      expect(rig.selected(), tool).toEqual([id]);
      drag(rig, at, { x: at.x + 50, y: at.y + 30 });
      expect(rig.batches.length, `${tool}: no edit`).toBe(steps);
      rig.key('Delete');
      expect(rig.drawings, `${tool}: a locked drawing is not deleted`).toHaveLength(1);
    }
  });
});

// MARK: Each tool by mouse and by touch

describe('each forecast tool placed, hit, selected and edited by mouse and by touch', () => {
  it('is registered in V1_TOOLS, in V1_DRAWING_TOOL_IDS order', () => {
    for (const spec of FORECAST_TOOL_SPECS) expect(V1_TOOLS.get(spec.id)).toBe(spec);
    const order = FORECAST_TOOL_SPECS.map((spec) => V1_DRAWING_TOOL_IDS.indexOf(spec.id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(FORECAST_TOOL_SPECS.map((spec) => spec.id)).toEqual(FORECAST_TOOLS);
  });

  for (const touch of [false, true]) {
    for (const tool of FORECAST_TOOLS) {
      it(`${tool} by ${touch ? 'touch' : 'mouse'}`, () => {
        const kind = touch ? TOUCH : MOUSE;
        const rig = forecastRig();
        place(rig, tool, touch);
        expect(rig.drawings, `${tool} is placed`).toHaveLength(1);
        const id = last(rig).id;
        rig.arm(null);
        rig.select([]);

        // A zone is hit within the pointer's reach of it: 14 px left of its edge misses a mouse
        // (6 px and half the stroke) and hits a finger (20 px and half the stroke).
        const shape = shapeOf(rig, id);
        const zone = shape.boxes?.[0]?.rect ?? shape.rect;
        const off = { x: zone.x - 14, y: zone.y + zone.height / 2 };
        rig.click(off, kind);
        expect(rig.selected(), `14 px off the ${tool}`).toEqual(touch ? [id] : []);
        rig.select([]);
        const at = bodyPoint(rig, id);
        rig.click(at, kind);
        expect(rig.selected(), `on the ${tool}`).toEqual([id]);
        expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);

        // The body moves.
        const before = last(rig).anchors;
        drag(rig, at, { x: at.x + 35, y: at.y + 20 }, touch);
        expect(last(rig).anchors, `${tool} moved`).not.toEqual(before);
        expect(rig.batches).toHaveLength(2);
        expect(rig.engine.viewport, 'the chart did not pan').toEqual(DEFAULT_VIEWPORT);

        // Each handle reshapes it, grabbed off its centre but within reach.
        rig.select([id]);
        for (let index = 0; index < shapeOf(rig, id).handles.length; index += 1) {
          const handle = shapeOf(rig, id).handles[index];
          if (handle === undefined) throw new Error(tool);
          const grab = { x: handle.x - (touch ? 15 : 5), y: handle.y };
          const reshaped = last(rig).anchors;
          drag(rig, grab, { x: grab.x - 30, y: grab.y - 25 }, touch);
          expect(last(rig).anchors, `${tool} handle ${index} reshaped`).not.toEqual(reshaped);
          expect(rig.selected()).toEqual([id]);
          expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
        }
      });
    }
  }
});

// MARK: A position

describe('a position on the chart', () => {
  it('is sized from the view by one click: the target a tenth of the plot up, the stop half that down, a fifth wide', () => {
    const rig = forecastRig();
    rig.arm('long_position');
    rig.click(POINTS[0]);
    const [entry, target, stop] = last(rig).anchors.map((anchor) => rig.at(anchor as Anchor));
    const { plot } = rig.frame();
    expect(entry?.x).toBeCloseTo(POINTS[0].x, 3);
    expect(entry?.y).toBeCloseTo(POINTS[0].y, 3);
    expect(target?.x).toBeCloseTo(POINTS[0].x + plot.width * 0.2, 0);
    expect(stop?.x).toBeCloseTo(POINTS[0].x + plot.width * 0.2, 0);
    expect(target?.y).toBeCloseTo(POINTS[0].y - plot.height * 0.1, 0);
    expect(stop?.y).toBeCloseTo(POINTS[0].y + plot.height * 0.05, 0);
    // The stop is under the target in time, as the drawing's own rule has it.
    expect(last(rig).anchors[2]?.time).toBe(last(rig).anchors[1]?.time);
  });

  it('a short is the other way up, and a click near the edge is still a width of its own', () => {
    const rig = forecastRig();
    rig.arm('short_position');
    rig.click(POINTS[0]);
    const [entry, target, stop] = last(rig).anchors.map((anchor) => rig.at(anchor as Anchor));
    expect(target?.y).toBeGreaterThan(entry?.y ?? 0);
    expect(stop?.y).toBeLessThan(entry?.y ?? 0);
    expect((target?.x ?? 0) - (entry?.x ?? 0)).toBeGreaterThan(60);
  });

  it('shows the position being sized while the press is held, at the pointer', () => {
    const rig = forecastRig();
    rig.arm('long_position');
    rig.press(POINTS[0]);
    rig.dragTo(POINTS[0], POINTS[1]);
    const preview = rig.layer.controller.preview();
    expect(preview?.tool).toBe('long_position');
    expect(preview?.anchors).toHaveLength(3);
    expect(rig.drawings).toEqual([]);
    rig.release(POINTS[1]);
    expect(rig.drawings).toHaveLength(1);
    expect(last(rig).anchors).toHaveLength(3);
  });

  it('keeps the stop under the target: dragging the target moves the stop in time and the stop keeps its price', () => {
    const rig = forecastRig();
    const { id } = place(rig, 'long_position');
    rig.arm(null);
    rig.select([id]);
    const [entry, target, stop] = last(rig).anchors as [Anchor, Anchor, Anchor];
    const handle = shapeOf(rig, id).handles[1];
    if (handle === undefined) throw new Error('the target handle');
    drag(rig, handle, { x: handle.x + 80, y: handle.y - 20 });
    const [entry2, target2, stop2] = last(rig).anchors as [Anchor, Anchor, Anchor];
    expect(entry2).toEqual(entry);
    expect(target2.time).toBeGreaterThan(target.time);
    expect(target2.price).toBeGreaterThan(target.price);
    expect(stop2.time, 'the stop follows the target in time').toBe(target2.time);
    expect(stop2.price).toBe(stop.price);
  });

  it("lets the stop move only up and down: its time is the target's", () => {
    const rig = forecastRig();
    const { id } = place(rig, 'long_position');
    rig.arm(null);
    rig.select([id]);
    const [, target, stop] = last(rig).anchors as [Anchor, Anchor, Anchor];
    const handle = shapeOf(rig, id).handles[2];
    if (handle === undefined) throw new Error('the stop handle');
    drag(rig, handle, { x: handle.x - 50, y: handle.y + 30 });
    const [, target2, stop2] = last(rig).anchors as [Anchor, Anchor, Anchor];
    expect(target2).toEqual(target);
    expect(stop2.time).toBe(target.time);
    expect(stop2.price).toBeLessThan(stop.price);
    // The rule is core's, run after the tool's own.
    expect(constrainAnchors('long_position', [target, stop2, stop2], [])[2]?.time).toBe(stop2.time);
  });

  it('moves the entry alone when its handle is dragged', () => {
    const rig = forecastRig();
    const { id } = place(rig, 'short_position');
    rig.arm(null);
    rig.select([id]);
    const [entry, target, stop] = last(rig).anchors as [Anchor, Anchor, Anchor];
    const handle = shapeOf(rig, id).handles[0];
    if (handle === undefined) throw new Error('the entry handle');
    drag(rig, handle, { x: handle.x - 40, y: handle.y - 20 });
    const [entry2, target2, stop2] = last(rig).anchors as [Anchor, Anchor, Anchor];
    expect(entry2.time).toBeLessThan(entry.time);
    expect(entry2.price).toBeGreaterThan(entry.price);
    expect(target2).toEqual(target);
    expect(stop2).toEqual(stop);
  });

  it('shows its stats only while selected, and its prices on the axis always', () => {
    const rig = forecastRig();
    const { id } = place(rig, 'long_position');
    rig.arm(null);
    rig.select([]);
    expect(words(layerTexts(rig, 'drawings'))).toEqual([]);
    // The three prices are on the axis, in the axis' own tags.
    const tags = gather(layerTexts(rig, 'drawing-tags').displayList()).texts;
    expect(tags).toHaveLength(3);
    const [entry, target, stop] = last(rig).anchors as [Anchor, Anchor, Anchor];
    const price = rig.context().format.tag;
    expect(tags.map((tag) => tag.text)).toEqual([
      price(entry.price),
      price(target.price),
      price(stop.price),
    ]);
    rig.select([id]);
    const stats = words(layerTexts(rig, 'drawings')).map((text) => text.text);
    expect(stats).toHaveLength(5);
    expect(stats[2]).toBe('Long (hypothetical)');
  });

  it('wears its halo while the pointer is over it', () => {
    const rig = forecastRig();
    const { id } = place(rig, 'long_position');
    rig.arm(null);
    rig.select([]);
    const widths = (): number[] =>
      gather(layerTexts(rig, 'drawings').displayList()).segments.map((segment) => segment.width);
    expect(widths()).toEqual([1, 1, 1]);
    rig.send('move', bodyPoint(rig, id), { button: null });
    expect(rig.frame().drawings.hovered).toBe(id);
    expect(widths()).toEqual([6, 6, 6, 1, 1, 1]);
  });
});

// MARK: A range

describe('a date and price range on the chart', () => {
  it('is made by two clicks and keeps its two anchors where they were clicked', () => {
    const rig = forecastRig();
    const range = place(rig, 'date_and_price_range');
    const [a, b] = range.anchors.map((anchor) => rig.at(anchor));
    expect(a?.x).toBeCloseTo(POINTS[0].x, 3);
    expect(a?.y).toBeCloseTo(POINTS[0].y, 3);
    expect(b?.x).toBeCloseTo(POINTS[2].x, 3);
    expect(b?.y).toBeCloseTo(POINTS[2].y, 3);
  });

  it('says its numbers whether or not it is selected, and puts no tag on the axis', () => {
    const rig = forecastRig();
    place(rig, 'date_and_price_range');
    rig.arm(null);
    rig.select([]);
    const idle = words(layerTexts(rig, 'drawings')).map((text) => text.text);
    expect(idle.length).toBeGreaterThanOrEqual(2);
    expect(idle[0]?.startsWith('+')).toBe(true);
    expect(gather(layerTexts(rig, 'drawing-tags').displayList()).texts).toEqual([]);
    expect(DATE_AND_PRICE_RANGE.tags).toBeUndefined();
    expect(LONG_POSITION.tags).toBeDefined();
    expect(SHORT_POSITION.tags).toBeDefined();
  });
});
