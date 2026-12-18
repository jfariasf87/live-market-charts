// Ported from DegenView src/ui/drawing/layer/tests/note_tests.rs and src/ui/drawing/layer/tests/mod.rs
// (GPL-3.0-only).
// The Text and Price label tools through the chart's own input (`DrawingRig`): what note_tests.rs
// checks of them, the whole-lifecycle loops of tests/mod.rs run over them, then what
// note_shapes.rs builds and draw.rs paints. The editor that types a text's words is the app's: a
// click on a text-first tool asks for it (`textEditRequested`), and what it keeps comes back as a
// `create`, which these tests send as the app does.
import { fixedAdvanceMetrics, type Point, RecordingContext, type Rect } from '@md/chart/api';
import { gather } from '@md/chart/testing';
import { packedCss, withOpacity } from '@md/chart/theme';
import { formatPrice, PRICE_FORMAT_AUTO } from '@md/core/chart/format';
import { distanceToPolyline, pointDistance } from '@md/core/drawing/geometry';
import { buildDrawing, withDrawingText } from '@md/core/drawing/model';
import {
  CAPS,
  capsHas,
  defaultSparseStyle,
  defaultStyle,
  MIN_BOX_WIDTH,
  type ResolvedDrawingStyle,
  resolveDrawingStyle,
  sanitizeStyle,
  toolCaps,
} from '@md/core/drawing/style';
import {
  type Anchor,
  type Drawing,
  Drawing as DrawingSchema,
  type DrawingStyle,
  V1_DRAWING_TOOL_IDS,
} from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import type { PaintState, ToolContext, ToolSpec } from '../../api/index.ts';
import { pointOf } from '../../framework/index.ts';
import { DrawingRig } from '../../framework/testing.ts';
import { V1_TOOLS } from '../../registry/index.ts';
import { fills, shownPoint, words } from '../forecast/testing.ts';
import { INVITATION, textColor } from '../lines/text.ts';
import { ANNOTATION_TOOL_SPECS, type AnnotationGeometry, PRICE_LABEL, TEXT } from './index.ts';
import { layoutBlock } from './text.ts';

type AnnotationTool = 'text' | 'price_label';

const ANNOTATION_TOOLS: readonly AnnotationTool[] = ['text', 'price_label'];

/**
 * DegenView's `POINTS`, the first four: well inside the rig's 704 × 496 plot, and what the tools
 * are placed with.
 */
const POINTS = [
  { x: 200, y: 200 },
  { x: 420, y: 110 },
  { x: 640, y: 270 },
  { x: 520, y: 340 },
] as const;

const IDLE: PaintState = { selected: false, hovered: false, preview: false };
const HOVERED: PaintState = { selected: false, hovered: true, preview: false };
const SELECTED: PaintState = { selected: true, hovered: false, preview: false };

function annotationRig(options: ConstructorParameters<typeof DrawingRig>[0] = {}): DrawingRig {
  return new DrawingRig({ tools: ANNOTATION_TOOL_SPECS, ...options });
}

function specOf(tool: AnnotationTool): ToolSpec<AnnotationGeometry> {
  return tool === 'text' ? TEXT : PRICE_LABEL;
}

function last(rig: DrawingRig): Drawing {
  const drawing = rig.drawings.at(-1);
  if (drawing === undefined) throw new Error('a drawing');
  return drawing as Drawing;
}

/**
 * What the app's editor does when it keeps `text` for a new drawing: a `create` with the words,
 * sent as the app sends it, and the new drawing selected.
 */
function keep(rig: DrawingRig, text: string): Drawing {
  const request = rig.events('textEditRequested').at(-1);
  if (request === undefined) throw new Error('no text edit was asked for');
  const drawing = withDrawingText(request.drawing, text);
  rig.engine.emit('drawingCommands', [{ kind: 'create', drawing, index: rig.drawings.length }]);
  rig.select([drawing.id]);
  return drawing;
}

/**
 * The gesture that places `tool` at `point` (`Rig::place`): a click, and for the text-first tool
 * the words the editor keeps.
 */
function place(
  rig: DrawingRig,
  tool: AnnotationTool,
  point: Point = POINTS[0],
  touch = false,
): Drawing {
  rig.arm(tool);
  rig.click(point, touch ? { kind: 'touch' } : {});
  return tool === 'text' ? keep(rig, 'a note') : last(rig);
}

/** A drawing of `tool` placed, the crosshair back and the drawing selected (`placed`). */
function placed(tool: AnnotationTool): { rig: DrawingRig; id: string } {
  const rig = annotationRig();
  const { id } = place(rig, tool);
  rig.arm(null);
  rig.select([id]);
  return { rig, id };
}

/** The drawing's shape on the rig's frame now. */
function shapeOf(rig: DrawingRig, id: string): AnnotationGeometry {
  const drawing = rig.drawing(id);
  const geometry = specOf(drawing.tool as AnnotationTool).geometry(drawing, rig.context());
  if (geometry === null) throw new Error(`${drawing.tool} has a shape`);
  return geometry;
}

function centre(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** A press, the moves to `to`, a release, as a hand drags. */
function drag(rig: DrawingRig, from: Point, to: Point, touch = false): void {
  rig.drag(from, to.x - from.x, to.y - from.y, touch ? { kind: 'touch' } : {});
}

const MOUSE = {} as const;
const TOUCH = { kind: 'touch' } as const;

// MARK: tests/note_tests.rs

describe('Text and Price label, as DegenView note_tests.rs checks them', () => {
  it('a_text_waits_for_its_text_and_escape_leaves_nothing_behind', () => {
    const rig = annotationRig();
    rig.arm('text');
    rig.click(POINTS[0]);
    // It opens its editor, and is not added yet.
    const [request] = rig.events('textEditRequested');
    expect(request?.isNew, 'text opens its editor').toBe(true);
    expect(request?.drawing.tool).toBe('text');
    expect(rig.drawings, 'text is not added yet').toEqual([]);
    expect(rig.batches).toEqual([]);
    // The editor is the app's, so Escape in it never reaches the layer, and the layer, having
    // made nothing, has nothing to drop. The tool stays armed for the next one.
    expect(rig.key('Escape')).toBe(false);
    expect(rig.drawings).toEqual([]);
    expect(rig.batches, 'and is no undo step').toEqual([]);
    expect(rig.frame().drawings.armed).toBe('text');
  });

  it('keeping_no_text_adds_nothing', () => {
    const rig = annotationRig();
    rig.arm('text');
    // Each click asks for its own editor, and a draft that is never kept is never made.
    rig.click(POINTS[0]);
    rig.click(POINTS[1]);
    const requests = rig.events('textEditRequested');
    expect(requests.map((request) => request.isNew)).toEqual([true, true]);
    expect(requests[0]?.drawing.id).not.toBe(requests[1]?.drawing.id);
    expect(rig.drawings).toEqual([]);
    expect(rig.batches).toEqual([]);
  });

  it('a_text_is_added_with_its_text_in_one_undo_step_at_the_clicked_point', () => {
    const rig = annotationRig();
    rig.arm('text');
    rig.click(POINTS[0]);
    keep(rig, 'Breakout');
    expect(rig.drawings).toHaveLength(1);
    expect(rig.batches, 'one step').toHaveLength(1);
    expect(last(rig).text).toBe('Breakout');
    expect(rig.selected()).toEqual([last(rig).id]);
    const [anchor] = last(rig).anchors;
    expect(pointDistance(rig.at(anchor as Anchor), POINTS[0]), 'where it was clicked').toBeLessThan(
      1,
    );
    // Its top-left corner is on the anchor: the box reaches right and down of it.
    const { box } = shapeOf(rig, last(rig).id);
    expect(pointDistance({ x: box.x, y: box.y }, rig.at(anchor as Anchor))).toBeLessThan(0.5);
    expect(box.width).toBeGreaterThan(20);
    expect(box.height).toBeGreaterThan(10);
    // And the tool is still armed for the next one.
    expect(rig.frame().drawings.armed).toBe('text');
  });

  it('a_selected_texts_text_is_edited_by_clicking_it_and_a_blank_box_is_still_clickable', () => {
    const { rig, id } = placed('text');
    const { box } = shapeOf(rig, id);
    rig.click(centre(box));
    const [request] = rig.events('textEditRequested').slice(-1);
    expect(request?.isNew).toBe(false);
    expect(request?.drawing.id).toBe(id);
    expect(request?.box).toEqual(box);
    // The box has no background by default, yet a click inside it, off the letters, picks it.
    rig.select([]);
    expect(rig.drawings).not.toEqual([]);
    rig.click({ x: box.x + box.width - 1.5, y: box.y + box.height - 1.5 });
    expect(rig.selected()).toEqual([id]);
    // A click well outside deselects it.
    rig.click({ x: 660, y: 30 });
    expect(rig.selected()).toEqual([]);
  });

  it('a_boxs_right_edge_sets_the_width_the_text_wraps_at', () => {
    const { rig, id } = placed('text');
    const widthHandle = (): Point => {
      const handle = TEXT.handles(shapeOf(rig, id)).find((spot) => spot.part.kind === 'width');
      if (handle === undefined) throw new Error('a width handle');
      return handle;
    };
    const before = shapeOf(rig, id).box.width;
    const from = widthHandle();
    rig.drag(from, 90, 0);
    const style = resolveDrawingStyle(rig.drawing(id).style);
    expect(style.wrap, 'dragging the width turns wrapping on').toBe(true);
    expect(Math.abs(style.boxWidth - (before + 90))).toBeLessThan(1.5);
    expect(rig.batches, 'the drag is one more step').toHaveLength(2);
    // Narrower than the narrowest is held there.
    const next = widthHandle();
    rig.drag(next, -600, 0);
    expect(resolveDrawingStyle(rig.drawing(id).style).boxWidth).toBe(MIN_BOX_WIDTH);
  });

  it('a_text_and_a_comment_keep_their_look_in_the_style_and_their_words_in_the_drawing', () => {
    const { rig } = placed('text');
    const drawing = last(rig);
    expect(drawing.text).toBe('a note');
    expect(resolveDrawingStyle(drawing.style)).toEqual(sanitizeStyle(defaultStyle('text')));
    expect(drawing.style).toEqual(defaultSparseStyle('text'));
    const back = DrawingSchema.parse(JSON.parse(JSON.stringify(drawing)));
    expect(back).toEqual(drawing);
  });

  it('a_price_label_shows_the_price_of_its_anchor_and_follows_it', () => {
    const rig = annotationRig();
    rig.arm('price_label');
    rig.click(POINTS[0]);
    const id = last(rig).id;
    const [anchor] = last(rig).anchors;
    if (anchor === undefined) throw new Error('an anchor');
    const price = (): string | null => shapeOf(rig, id).heading;
    expect(price()).toBe(formatPrice(PRICE_FORMAT_AUTO, anchor.price));
    // It is worked out when drawn, never stored: the drawing holds no price text.
    expect(last(rig).text ?? '').toBe('');
    expect(JSON.stringify(last(rig))).not.toContain(
      `"${formatPrice(PRICE_FORMAT_AUTO, anchor.price)}"`,
    );
    // Moving the anchor changes what it says.
    for (const moved of [91.234, 1.5, -3.25, 1234.5]) {
      rig.set([{ ...last(rig), anchors: [{ ...anchor, price: moved }] }]);
      expect(price(), `${moved}`).toBe(formatPrice(PRICE_FORMAT_AUTO, moved));
    }
  });

  it('a_price_label_points_left_at_the_price_it_names', () => {
    const rig = annotationRig();
    rig.arm('price_label');
    rig.click(POINTS[0]);
    const id = last(rig).id;
    const shape = shapeOf(rig, id);
    const tip = rig.at(last(rig).anchors[0] as Anchor);
    expect(shape.outline.some((corner) => corner.x === tip.x && corner.y === tip.y)).toBe(true);
    expect(shape.box.x).toBeGreaterThan(tip.x);
    expect(Math.abs(centre(shape.box).y - tip.y)).toBeLessThan(0.5);
    expect(capsHas(toolCaps('price_label'), CAPS.TEXT), 'its text is its price').toBe(false);
    expect(capsHas(toolCaps('price_label'), CAPS.INLINE_TEXT)).toBe(false);
  });

  it('the_new_tools_move_with_their_anchor_when_dragged', () => {
    for (const tool of ANNOTATION_TOOLS) {
      const { rig, id } = placed(tool);
      const before = rig.drawing(id).anchors[0] as Anchor;
      const grab = centre(shapeOf(rig, id).box);
      drag(rig, grab, { x: grab.x + 60, y: grab.y + 30 });
      const after = rig.drawing(id).anchors[0] as Anchor;
      const moved = {
        x: rig.at(after).x - rig.at(before).x,
        y: rig.at(after).y - rig.at(before).y,
      };
      expect(
        Math.hypot(moved.x - 60, moved.y - 30),
        `${tool}: ${JSON.stringify(moved)}`,
      ).toBeLessThan(1.5);
      expect(rig.batches, `${tool}: placing, then the drag`).toHaveLength(2);
    }
  });

  it('a_locked_text_cannot_be_edited_in_place', () => {
    const { rig, id } = placed('text');
    const asked = rig.events('textEditRequested').length;
    rig.set([{ ...last(rig), locked: true }]);
    rig.select([id]);
    rig.click(centre(shapeOf(rig, id).box));
    expect(rig.events('textEditRequested')).toHaveLength(asked);
  });
});

// MARK: tests/mod.rs, the loops that visit every tool

describe('Text and Price label, as the whole-lifecycle loops of DegenView tests/mod.rs run them', () => {
  it('every_tool_is_placed_with_one_gesture_and_one_undo_step', () => {
    for (const tool of ANNOTATION_TOOLS) {
      const rig = annotationRig();
      place(rig, tool);
      expect(rig.drawings, `${tool} did not commit`).toHaveLength(1);
      expect(last(rig).tool).toBe(tool);
      expect(rig.batches, `${tool}: one gesture, one step`).toHaveLength(1);
      expect(rig.selected(), `${tool} selects what it made`).toEqual([last(rig).id]);
      expect(rig.layer.controller.state, `${tool} left a gesture behind`).toBe('idle');
      expect(rig.frame().drawings.armed, 'keep drawing stays on the tool').toBe(tool);
    }
  });

  it('every_placed_tool_can_be_selected_moved_and_deleted', () => {
    for (const tool of ANNOTATION_TOOLS) {
      const rig = annotationRig();
      const { id } = place(rig, tool);
      rig.arm(null);
      rig.select([]);
      const before = last(rig).anchors;
      const steps = rig.batches.length;
      const at = centre(shapeOf(rig, id).box);

      rig.click(at);
      expect(rig.selected(), `${tool} is not selectable at ${JSON.stringify(at)}`).toEqual([id]);
      // Clicking empty space clears the selection.
      rig.click({ x: 660, y: 470 });
      expect(rig.selected()).toEqual([]);
      rig.click(at);

      // Drag the body: every anchor moves, in one step.
      drag(rig, at, { x: at.x + 40, y: at.y + 25 });
      expect(rig.batches.length, `${tool} move is one step`).toBe(steps + 1);
      const after = last(rig).anchors;
      expect(after).toHaveLength(before.length);
      before.forEach((old, index) => {
        const now = after[index];
        expect(now?.time !== old.time || now?.price !== old.price, `${tool} did not move`).toBe(
          true,
        );
      });

      // Delete removes it, in one step.
      rig.key('Delete');
      expect(rig.drawings, tool).toEqual([]);
      expect(rig.batches.length).toBe(steps + 2);
    }
  });

  it('every_handle_of_every_tool_reshapes_it', () => {
    for (const tool of ANNOTATION_TOOLS) {
      const { rig, id } = placed(tool);
      const count = specOf(tool).handles(shapeOf(rig, id)).length;
      expect(count, `${tool} offers no handle`).toBe(tool === 'text' ? 2 : 1);
      for (let index = 0; index < count; index += 1) {
        // The shape changes under each drag, so its handles are read afresh.
        const handle = specOf(tool).handles(shapeOf(rig, id))[index];
        if (handle === undefined) throw new Error('a handle');
        const before = last(rig);
        const steps = rig.batches.length;
        // Away from the other handles, inside the plot.
        drag(rig, handle, { x: handle.x + 60, y: handle.y + 12 });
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
    const rig = annotationRig();
    const wild: readonly Anchor[] = [
      { time: Number.MAX_SAFE_INTEGER, price: 1e300 },
      { time: -Number.MAX_SAFE_INTEGER, price: -1e300 },
      { time: 0, price: 0 },
    ];
    for (const tool of ANNOTATION_TOOLS) {
      for (const anchor of wild) {
        rig.set([{ id: 'wild', tool, anchors: [anchor], text: 'label' }]);
        // Painting and hit-testing must neither throw nor hang.
        rig.select(['wild']);
        rig.click(POINTS[0]);
        rig.send('move', POINTS[1], { button: null });
      }
    }
    const nan: Drawing = {
      id: 'nan',
      tool: 'text',
      anchors: [{ time: 0, price: Number.NaN }],
    };
    rig.set([nan, { id: 'future', tool: 'future_shape_tool' }]);
    rig.click(POINTS[2]);
    expect(rig.selected()).toEqual([]);
  });

  it('saved_drawings_reopen_as_the_same_shapes', () => {
    const rig = annotationRig();
    for (const tool of ANNOTATION_TOOLS) place(rig, tool, tool === 'text' ? POINTS[0] : POINTS[2]);
    const back = (JSON.parse(JSON.stringify(rig.drawings)) as unknown[]).map((row) =>
      DrawingSchema.parse(row),
    );
    expect(back).toEqual(rig.drawings);
    expect(rig.drawings).toHaveLength(ANNOTATION_TOOLS.length);
  });

  it('the_text_of_a_shape_is_still_edited_in_the_dialog_not_in_place', () => {
    // A price label's words are its price: nothing to invite, nothing to type.
    const { rig, id } = placed('price_label');
    expect(PRICE_LABEL.textBox).toBeUndefined();
    rig.click(centre(shapeOf(rig, id).box));
    expect(rig.events('textEditRequested')).toEqual([]);
    expect(rig.selected()).toEqual([id]);
  });
});

// MARK: Each tool by mouse and by touch

describe('each annotation tool placed, hit, selected and edited by mouse and by touch', () => {
  it('is registered in V1_TOOLS, in V1_DRAWING_TOOL_IDS order', () => {
    for (const spec of ANNOTATION_TOOL_SPECS) expect(V1_TOOLS.get(spec.id)).toBe(spec);
    const order = ANNOTATION_TOOL_SPECS.map((spec) => V1_DRAWING_TOOL_IDS.indexOf(spec.id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  for (const touch of [false, true]) {
    for (const tool of ANNOTATION_TOOLS) {
      it(`${tool} by ${touch ? 'touch' : 'mouse'}`, () => {
        const kind = touch ? TOUCH : MOUSE;
        const rig = annotationRig();
        const { id } = place(rig, tool, POINTS[0], touch);
        expect(rig.drawings, `${tool} is placed`).toHaveLength(1);
        rig.arm(null);
        rig.select([]);

        // A box is hit within the pointer's reach of it: 14 px off its right edge misses a mouse
        // (6 px and half the 2 px stroke) and hits a finger (20 px and half the stroke).
        const { box } = shapeOf(rig, id);
        rig.click({ x: box.x + box.width + 14, y: box.y + box.height / 2 }, kind);
        expect(rig.selected(), `14 px off the ${tool}`).toEqual(touch ? [id] : []);
        rig.select([]);
        const at = centre(box);
        rig.click(at, kind);
        expect(rig.selected(), `on the ${tool}`).toEqual([id]);

        // The body moves.
        const before = last(rig).anchors;
        drag(rig, at, { x: at.x + 35, y: at.y + 20 }, touch);
        expect(last(rig).anchors, `${tool} moved`).not.toEqual(before);
        expect(rig.batches).toHaveLength(2);

        // A handle reshapes it, grabbed off its centre but within reach.
        rig.select([id]);
        const handle = specOf(tool).handles(shapeOf(rig, id))[0];
        if (handle === undefined) throw new Error(tool);
        const grab = { x: handle.x - (touch ? 15 : 5), y: handle.y };
        const reshaped = last(rig).anchors;
        drag(rig, grab, { x: grab.x - 40, y: grab.y - 25 }, touch);
        expect(last(rig).anchors, `${tool} reshaped`).not.toEqual(reshaped);
        expect(rig.selected()).toEqual([id]);
      });
    }
  }

  it('the width handle of a text is a control point the finger reaches, and edits only the style', () => {
    const { rig, id } = placed('text');
    const handle = TEXT.handles(shapeOf(rig, id)).find((spot) => spot.part.kind === 'width');
    expect(handle?.control).toBe(true);
    if (handle === undefined) throw new Error('a width handle');
    const anchors = last(rig).anchors;
    drag(rig, { x: handle.x + 15, y: handle.y }, { x: handle.x + 75, y: handle.y }, true);
    expect(last(rig).anchors, 'a width drag moves no anchor').toEqual(anchors);
    expect(resolveDrawingStyle(last(rig).style).wrap).toBe(true);
    expect(rig.batches.at(-1)?.[0]?.kind).toBe('restyle');
  });

  it('a click on a text-first tool by touch asks for the editor as a click does', () => {
    const rig = annotationRig();
    rig.arm('text');
    rig.click(POINTS[0], TOUCH);
    expect(rig.events('textEditRequested')).toHaveLength(1);
    expect(rig.drawings).toEqual([]);
  });
});

// MARK: What note_shapes.rs builds

const AUTO = (price: number): string => formatPrice(PRICE_FORMAT_AUTO, price);

/** The rig's context, and a drawing of `tool` at a screen point, in `style`. */
function built(
  tool: AnnotationTool,
  at: Point,
  options: { style?: DrawingStyle; text?: string; price?: number } = {},
): { geometry: AnnotationGeometry; drawing: Drawing; ctx: ToolContext; rig: DrawingRig } {
  const rig = annotationRig();
  const ctx = rig.context();
  const anchor = rig.anchorAt(at);
  const made = buildDrawing(
    tool,
    'd',
    [options.price === undefined ? anchor : { ...anchor, price: options.price }],
    options.style ?? defaultStyle(tool),
  );
  if (made === undefined) throw new Error(`${tool} is built`);
  const drawing = options.text === undefined ? made : { ...made, text: options.text };
  const geometry = specOf(tool).geometry(drawing, ctx);
  if (geometry === null) throw new Error(`${tool} has a shape`);
  return { geometry, drawing, ctx, rig };
}

function painted(
  tool: AnnotationTool,
  shape: { geometry: AnnotationGeometry; drawing: Drawing; ctx: ToolContext },
  state: PaintState = IDLE,
): RecordingContext {
  const rec = new RecordingContext();
  specOf(tool).paint(rec, shape.geometry, shape.drawing, state, shape.ctx);
  expect(rec.saveDepth(), 'the context is left as it was').toBe(0);
  return rec;
}

function styled(
  tool: AnnotationTool,
  change: (style: ResolvedDrawingStyle) => void,
): ResolvedDrawingStyle {
  const style = structuredClone(defaultStyle(tool));
  change(style);
  return style;
}

/** The size of `text` in the rig's fixed-advance font at `size`: 0.6 em a character. */
function textWidth(text: string, size: number): number {
  return Math.ceil(fixedAdvanceMetrics(text, `${size}px Inter`).width);
}

describe('text (note_shapes.rs text_box)', () => {
  it('puts its top-left corner on the anchor and is as big as its words and 5 px of padding', () => {
    const { geometry, rig } = built('text', { x: 300, y: 200 }, { text: 'Hello' });
    const at = rig.at(buildAnchor(rig, { x: 300, y: 200 }));
    expect(geometry.at).toEqual(at);
    // 14 px text at 0.6 em a character: five letters are 42 px wide and a line is 17.5 px high,
    // each rounded up, and 5 px of padding on every side.
    expect(geometry.box).toEqual({
      x: at.x,
      y: at.y,
      width: textWidth('Hello', 14) + 10,
      height: Math.ceil(14 * 1.25) + 10,
    });
    expect(geometry.heading).toBeNull();
    // Its corners are 3 px round: the outline starts 3 px along each edge, and has no corner.
    const round = (point: Point): boolean =>
      geometry.outline.some((corner) => pointDistance(corner, point) < 1e-6);
    expect(round({ x: at.x + 3, y: at.y })).toBe(true);
    expect(round({ x: at.x, y: at.y + 3 })).toBe(true);
    expect(round({ x: at.x, y: at.y })).toBe(false);
  });

  it('measures an empty text as the placeholder, so it still has a size to see and to click', () => {
    const empty = built('text', { x: 300, y: 200 }, { text: '' }).geometry.box;
    const blank = built('text', { x: 300, y: 200 }, { text: '   ' }).geometry.box;
    const word = built('text', { x: 300, y: 200 }, { text: 'Text' }).geometry.box;
    expect(empty).toEqual(word);
    expect(blank).toEqual(word);
    expect(empty.width).toBe(textWidth('Text', 14) + 10);
  });

  it('is as tall as its lines, a line for each break', () => {
    const one = built('text', { x: 300, y: 200 }, { text: 'ab' }).geometry.box;
    const two = built('text', { x: 300, y: 200 }, { text: 'ab\ncdefg' }).geometry.box;
    expect(two.height).toBe(Math.ceil(2 * 14 * 1.25) + 10);
    expect(two.height).toBeGreaterThan(one.height);
    expect(two.width).toBe(textWidth('cdefg', 14) + 10);
  });

  it('wraps at the width the style asks for, and is that wide however short its words', () => {
    const wrapped = styled('text', (style) => {
      style.wrap = true;
      style.boxWidth = 120;
    });
    const short = built('text', { x: 300, y: 200 }, { style: wrapped, text: 'hi' }).geometry.box;
    expect(short.width).toBe(120);
    expect(short.height).toBe(Math.ceil(14 * 1.25) + 10);
    // 110 px of room: eleven letters at 8.4 px fit a line of 92 px, a second word takes another.
    const long = built(
      'text',
      { x: 300, y: 200 },
      { style: wrapped, text: 'abcdefghijk lmnopqrstuv wx' },
    ).geometry.box;
    expect(long.width).toBe(120);
    expect(long.height).toBe(Math.ceil(3 * 14 * 1.25) + 10);
    // Not wrapping, the same words stay on one line as wide as they are.
    const loose = built('text', { x: 300, y: 200 }, { text: 'abcdefghijk lmnopqrstuv wx' });
    expect(loose.geometry.box.height).toBe(Math.ceil(14 * 1.25) + 10);
  });

  it('never wraps narrower than 60 px, whatever the style stores', () => {
    const narrow = styled('text', (style) => {
      style.wrap = true;
      style.boxWidth = 20;
    });
    // `boxWidth` is read through `wrappedWidth`: a positive width below the minimum is raised.
    expect(
      built('text', { x: 300, y: 200 }, { style: narrow, text: 'hi' }).geometry.box.width,
    ).toBe(MIN_BOX_WIDTH);
  });

  it('has a handle on its anchor and a control on the middle of its right edge', () => {
    const { geometry } = built('text', { x: 300, y: 200 }, { text: 'Hello' });
    const { box } = geometry;
    expect(geometry.handles).toEqual([
      { part: { kind: 'anchor', index: 0 }, x: box.x, y: box.y, control: false },
      {
        part: { kind: 'width' },
        x: box.x + box.width,
        y: box.y + box.height / 2,
        control: true,
      },
    ]);
    expect(TEXT.textBox?.(geometry)).toEqual(box);
  });

  it('bounds its box and handles by 6 px', () => {
    const { geometry } = built('text', { x: 300, y: 200 }, { text: 'Hello' });
    const { box, bounds } = geometry;
    expect(bounds).toEqual({
      x: box.x - 6,
      y: box.y - 6,
      width: box.width + 12,
      height: box.height + 12,
    });
    expect(TEXT.bounds(geometry)).toBe(bounds);
  });

  it('is hit anywhere in its box, background or none, and 6 px beyond', () => {
    const { geometry } = built('text', { x: 300, y: 200 }, { text: 'Hello' });
    const { box } = geometry;
    const hit = (point: Point, tolerance = 7): boolean => TEXT.hitTest(geometry, point, tolerance);
    expect(hit(centre(box))).toBe(true);
    expect(hit({ x: box.x + box.width - 1.5, y: box.y + box.height - 1.5 })).toBe(true);
    expect(hit({ x: box.x + box.width + 6, y: box.y + box.height / 2 })).toBe(true);
    expect(hit({ x: box.x + box.width + 8, y: box.y + box.height / 2 })).toBe(false);
    expect(hit({ x: box.x + box.width + 8, y: box.y + box.height / 2 }, 21)).toBe(true);
    // Off a rounded corner the outline is more than 7 px away; the box's own reach still takes it.
    expect(hit({ x: box.x + box.width + 4.5, y: box.y + box.height + 4.5 })).toBe(true);
    expect(hit({ x: box.x + box.width + 8, y: box.y + box.height + 8 })).toBe(false);
    expect(hit({ x: box.x + 5, y: box.y - 8 })).toBe(false);
    expect(hit({ x: box.x + 5, y: box.y + box.height + 8 })).toBe(false);
  });

  it('is not shown when it is off the numbers: no anchor, no shape', () => {
    const rig = annotationRig();
    const nowhere: Drawing = { id: 'd', tool: 'text', anchors: [] };
    expect(TEXT.geometry(nowhere, rig.context())).toBeNull();
    const nan: Drawing = { id: 'd', tool: 'text', anchors: [{ time: 0, price: Number.NaN }] };
    expect(TEXT.geometry(nan, rig.context())).toBeNull();
    expect(PRICE_LABEL.geometry(nowhere, rig.context())).toBeNull();
    expect(PRICE_LABEL.geometry(nan, rig.context())).toBeNull();
  });
});

/** The anchor a screen point is on, as a drawing placed there would hold it. */
function buildAnchor(rig: DrawingRig, point: Point): Anchor {
  return rig.anchorAt(point);
}

describe('price label (note_shapes.rs price_label)', () => {
  it('sits 9 px right of its anchor, centred on its price, and names the anchor in the chart format', () => {
    const { geometry, rig, drawing } = built('price_label', { x: 300, y: 200 }, { price: 1234.5 });
    const at = pointOf(drawing.anchors[0] as Anchor, rig.context());
    expect(geometry.heading).toBe(AUTO(1234.5));
    expect(geometry.heading).toBe('1,234.50');
    const { box } = geometry;
    expect(box.x).toBe(at.x + 9);
    expect(centre(box).y).toBeCloseTo(at.y, 9);
    // The tag is as wide as its price in bold 14 px text and 5 px of padding.
    expect(box.width).toBe(textWidth('1,234.50', 14) + 10);
    expect(box.height).toBe(Math.ceil(14 * 1.25) + 10);
  });

  it('points at the anchor with a tail from its left edge, and has only the anchor handle', () => {
    const { geometry, drawing, rig } = built('price_label', { x: 300, y: 200 });
    const at = pointOf(drawing.anchors[0] as Anchor, rig.context());
    expect(geometry.at).toEqual(at);
    expect(geometry.outline).toContainEqual(at);
    // Its corners are 4 px round, the tail leaving its left edge.
    const { box } = geometry;
    expect(
      geometry.outline.some((corner) => pointDistance(corner, { x: box.x + 4, y: box.y }) < 1e-6),
    ).toBe(true);
    expect(geometry.outline.some((corner) => corner.x === box.x && corner.y === box.y)).toBe(false);
    expect(geometry.handles).toEqual([
      { part: { kind: 'anchor', index: 0 }, x: at.x, y: at.y, control: false },
    ]);
  });

  it('is hit in its box and on the tail that reaches its anchor', () => {
    const { geometry, drawing, rig } = built('price_label', { x: 300, y: 200 });
    const at = pointOf(drawing.anchors[0] as Anchor, rig.context());
    const hit = (point: Point): boolean => PRICE_LABEL.hitTest(geometry, point, 7);
    expect(hit(centre(geometry.box))).toBe(true);
    // Between the tip and the box, inside the tail's triangle.
    expect(hit({ x: at.x + 5, y: at.y })).toBe(true);
    // The tail is the outline's: a point near its edge but off the box is hit by distance.
    const edge = geometry.outline.find((corner) => corner.x === at.x && corner.y === at.y);
    expect(edge).toBeDefined();
    expect(distanceToPolyline({ x: at.x + 5, y: at.y }, geometry.outline, true)).toBeLessThan(7);
    // The tip itself is outside the box's reach: only the outline's tail brings it in.
    expect(hit({ x: at.x + 1, y: at.y })).toBe(true);
    expect(hit({ x: at.x - 12, y: at.y })).toBe(false);
    expect(hit({ x: at.x + 5, y: at.y + 40 })).toBe(false);
  });

  it('measures its price, never an empty box', () => {
    const { geometry } = built('price_label', { x: 300, y: 200 }, { price: 0 });
    expect(geometry.heading).toBe('0');
    expect(geometry.box.width).toBe(textWidth('0', 14) + 10);
  });
});

// MARK: What draw.rs paints

describe('annotation painting as draw.rs paints it', () => {
  it('a text with no fill and no border paints its words alone, and a faint frame when emphasized', () => {
    const shape = built('text', { x: 300, y: 200 }, { text: 'Hello' });
    const idle = painted('text', shape, IDLE);
    expect(fills(idle)).toEqual([]);
    expect(gather(idle.displayList()).segments).toEqual([]);
    const style = resolveDrawingStyle(shape.drawing.style);
    for (const state of [HOVERED, SELECTED]) {
      const rec = painted('text', shape, state);
      const { segments } = gather(rec.displayList());
      // The closing edge is `closePath`, which a display list reads back as no segment.
      expect(segments.length).toBe(shape.geometry.outline.length - 1);
      expect(segments.every((segment) => segment.width === 1 && segment.dash.length === 0)).toBe(
        true,
      );
      expect(new Set(segments.map((segment) => segment.color))).toEqual(
        new Set([withOpacity(packedCss(style.stroke.color), 120 / 255)]),
      );
    }
  });

  it('a text paints its fill under its border when it has them', () => {
    const style = styled('text', (look) => {
      look.fill.enabled = true;
      look.border.enabled = true;
      look.border.width = 3;
      look.border.dash = 'dashed';
    });
    const shape = built('text', { x: 300, y: 200 }, { style, text: 'Hello' });
    const rec = painted('text', shape, SELECTED);
    const resolved = resolveDrawingStyle(shape.drawing.style);
    expect(fills(rec)).toEqual([
      { color: packedCss(resolved.fill.color), points: shape.geometry.outline.map(shownPoint) },
    ]);
    const { segments } = gather(rec.displayList());
    expect(segments).toHaveLength(shape.geometry.outline.length - 1);
    // The border, not the faint frame: its colour, width and pattern, closed on the outline.
    for (const segment of segments) {
      expect(segment.color).toBe(packedCss(resolved.border.color));
      expect(segment.width).toBe(3);
      expect(segment.dash.length).toBeGreaterThan(0);
    }
    // The fill is painted before the border.
    const ops = rec.displayList().map((entry) => entry.op);
    expect(ops.indexOf('fill')).toBeLessThan(ops.indexOf('stroke'));
  });

  it('a text writes its words in its colour, size and weight, left in the box by default', () => {
    const style = styled('text', (look) => {
      look.text.bold = true;
      look.text.italic = true;
      look.text.size = 20;
      look.text.color = 0x112233ff;
    });
    const shape = built('text', { x: 300, y: 200 }, { style, text: 'Hello' });
    const [text, ...rest] = words(painted('text', shape));
    expect(rest).toEqual([]);
    expect(text?.text).toBe('Hello');
    expect(text?.color).toBe('#112233');
    expect(text?.font).toBe('italic 700 20px Inter');
    expect(text?.align).toBe('left');
    const { box } = shape.geometry;
    // The 20 px text is 25 px a line, placed 5 px in and centred in the box's height.
    expect(text?.x).toBeCloseTo(box.x + 5, 2);
    expect(text?.y).toBeCloseTo(box.y + box.height / 2, 2);
  });

  it('a text lines its words up by its alignment: left, centre or right', () => {
    const placedAt = (align: 'left' | 'center' | 'right') => {
      const style = styled('text', (look) => {
        look.text.align = align;
        look.wrap = true;
        look.boxWidth = 200;
      });
      const shape = built('text', { x: 300, y: 200 }, { style, text: 'Hello' });
      const [text] = words(painted('text', shape));
      return { x: text?.x ?? Number.NaN, align: text?.align, box: shape.geometry.box };
    };
    // The lines are aligned within the block, which is as wide as its widest line.
    const left = placedAt('left');
    expect(left.align).toBe('left');
    expect(left.x).toBeCloseTo(left.box.x + 5, 2);
    const middle = placedAt('center');
    expect(middle.align).toBe('center');
    expect(middle.x).toBeCloseTo(middle.box.x + 100, 2);
    const right = placedAt('right');
    expect(right.align).toBe('right');
    expect(right.x).toBeCloseTo(right.box.x + 200 - 5, 2);
  });

  it('a text puts its words at the top or the bottom of a tall box when asked', () => {
    const yOf = (valign: 'top' | 'middle' | 'bottom') => {
      const style = styled('text', (look) => {
        look.text.valign = valign;
        look.wrap = true;
        look.boxWidth = 60;
      });
      const shape = built('text', { x: 300, y: 200 }, { style, text: 'ab\ncd\nef' });
      const [first] = words(painted('text', shape));
      return { y: first?.y ?? Number.NaN, box: shape.geometry.box };
    };
    // Three lines of 17.5 px (52.5) make a box 63 high: the block sits 5 px from its top, 5.25
    // from either end in the middle, or 5.5 from the bottom's; the first line is 8.75 into it.
    const top = yOf('top');
    expect(top.box.height).toBe(63);
    expect(top.y).toBeCloseTo(top.box.y + 5 + 8.75, 2);
    const middle = yOf('middle');
    expect(middle.y).toBeCloseTo(middle.box.y + 5.25 + 8.75, 2);
    const bottom = yOf('bottom');
    expect(bottom.y).toBeCloseTo(bottom.box.y + 5.5 + 8.75, 2);
  });

  it('a selected text with no words invites them, faintly and slanted; hidden words do too', () => {
    // In a box wide enough for it: an empty box is the placeholder's size, which wraps it.
    const wide = styled('text', (look) => {
      look.wrap = true;
      look.boxWidth = 200;
    });
    const empty = built('text', { x: 300, y: 200 }, { style: wide, text: '' });
    const invited = words(painted('text', empty, SELECTED));
    expect(invited.map((text) => text.text)).toEqual([INVITATION]);
    const style = resolveDrawingStyle(empty.drawing.style);
    expect(invited[0]?.color).toBe(textColor(style.text, true));
    expect(invited[0]?.font).toBe('italic 14px Inter');
    // Not selected, locked, or in a preview: no invitation.
    expect(words(painted('text', empty, IDLE))).toEqual([]);
    expect(words(painted('text', empty, HOVERED))).toEqual([]);
    const locked = { ...empty, drawing: { ...empty.drawing, locked: true } };
    expect(words(painted('text', locked, SELECTED))).toEqual([]);
    expect(words(painted('text', empty, { ...SELECTED, preview: true }))).toEqual([]);
    // Hidden words show only while selected, and then faintly.
    const hidden = built(
      'text',
      { x: 300, y: 200 },
      {
        style: styled('text', (look) => {
          look.hideText = true;
        }),
        text: 'secret',
      },
    );
    expect(words(painted('text', hidden, IDLE))).toEqual([]);
    const faint = words(painted('text', hidden, SELECTED));
    expect(faint.map((text) => text.text)).toEqual(['secret']);
    expect(faint[0]?.color).toBe(textColor(style.text, true));
  });

  it('a selected text with words writes them plainly, with no invitation', () => {
    const shape = built('text', { x: 300, y: 200 }, { text: 'Hello' });
    const texts = words(painted('text', shape, SELECTED));
    expect(texts.map((text) => text.text)).toEqual(['Hello']);
    expect(texts[0]?.color).toBe(textColor(resolveDrawingStyle(shape.drawing.style).text, false));
  });

  it('a price label is filled and bordered in blue, and writes its price in white bold type', () => {
    const shape = built('price_label', { x: 300, y: 200 }, { price: 1234.5 });
    const rec = painted('price_label', shape);
    const style = resolveDrawingStyle(shape.drawing.style);
    expect(fills(rec)).toEqual([
      { color: packedCss(style.fill.color), points: shape.geometry.outline.map(shownPoint) },
    ]);
    const { segments } = gather(rec.displayList());
    const texts = words(rec);
    expect(segments).toHaveLength(shape.geometry.outline.length - 1);
    expect(segments.every((segment) => segment.color === packedCss(style.border.color))).toBe(true);
    expect(texts.map((text) => [text.text, text.color, text.font])).toEqual([
      ['1,234.50', '#ffffff', '700 14px Inter'],
    ]);
  });

  it('a price label writes its price above any words of its own', () => {
    const shape = built('price_label', { x: 300, y: 200 }, { price: 10, text: 'target' });
    const texts = words(painted('price_label', shape));
    expect(texts.map((text) => text.text)).toEqual(['10.00', 'target']);
  });

  it('a price label never invites words, selected or not', () => {
    const shape = built('price_label', { x: 300, y: 200 }, { price: 10 });
    const texts = words(painted('price_label', shape, SELECTED));
    expect(texts.map((text) => text.text)).toEqual(['10.00']);
  });

  it('a text lays out words as the box is sized: the same lines', () => {
    const shape = built('text', { x: 300, y: 200 }, { text: 'Hello' });
    const block = layoutBlock(
      'Hello',
      resolveDrawingStyle(shape.drawing.style).text,
      1000,
      shape.ctx,
    );
    expect(block.lines).toEqual(['Hello']);
    expect(block.width).toBe(fixedAdvanceMetrics('Hello', block.font).width);
    expect(block.height).toBe(14 * 1.25);
  });
});
