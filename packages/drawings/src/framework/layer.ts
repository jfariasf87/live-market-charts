// Ported from DegenView src/ui/drawing/layer/mod.rs (`DrawingLayer::paint`, `paint_draft`,
// `paint_drawing`, `paint_tags`) (GPL-3.0-only).
// The drawing framework as one chart sees it (`DrawingPort`): it builds the controller's input from
// the chart's frame, routes the chart's pointer and keys to the controller, and paints. The stored
// drawings and their axis tags are painted with the chart, on the scene; what moves with the
// pointer (a drawing being edited, the draft, the handles, the ruler) on the overlay, so a drag
// repaints only the overlay. A drawing being edited leaves the scene while it is.
import {
  type Ctx2D,
  type Ctx2DTextMetrics,
  cursorCaps,
  type DrawingPort,
  type FramePart,
  type FrameState,
  fixedAdvanceMetrics,
  LAYERS,
  type Layer,
  ZOOM_IN,
} from '@md/chart/api';
import { packedCss } from '@md/chart/theme';
import { invertMagnetMode } from '@md/core/drawing/magnet';
import { resolveDrawingStyle, toolSpec } from '@md/core/drawing/style';
import { type Drawing, RULER_TOOL_ID, type V1DrawingToolId } from '@md/protocol/drawing';
import {
  barAccess,
  type ControllerInput,
  DRAWING_TEXT_EN,
  type DrawingText,
  type PaintState,
  type ToolContext,
  type ToolControllerOptions,
} from '../api/index.ts';
import { pointOf } from './anchors.ts';
import { CLOSE_RADIUS, createToolController, type DrawingController } from './controller.ts';
import { intersects, paintHandles, paintLockedFrame, paintStrokeFrame, paintTag } from './paint.ts';
import { paintRuler } from './ruler.ts';

/** What a drawing layer is made with. */
export interface DrawingLayerOptions extends ToolControllerOptions {
  /**
   * How wide a text is in a CSS font, as the chart's canvas will set it: what a tool sizes a text
   * box with before it paints. Default: an estimate by a fixed advance (tests, and the app until it
   * hands over its canvas).
   */
  readonly measure?: (text: string, font: string) => Ctx2DTextMetrics;
  /** Words the drawing tools paint on the canvas. Default `DRAWING_TEXT_EN`. */
  readonly text?: DrawingText;
}

/** The drawing layer: the chart's port, and the controller behind it. */
export interface DrawingLayer extends DrawingPort {
  readonly controller: DrawingController;
  /** Updates the words the drawing tools paint on the canvas without recreating the layer. */
  setText(text: DrawingText): void;
}

/** What every drawing layer reads, so a change to any of them repaints it. */
const READS: readonly FramePart[] = ['layout', 'theme', 'look', 'bars', 'view', 'drawings'];

/** The tool armed on the chart, if it is one this framework draws with or the ruler. */
function armedOf(
  frame: FrameState,
  options: ToolControllerOptions,
): V1DrawingToolId | typeof RULER_TOOL_ID | null {
  const armed = frame.drawings.armed;
  if (armed === null || armed === ZOOM_IN) return null;
  if (armed === RULER_TOOL_ID) return armed;
  return options.tools.has(armed as V1DrawingToolId) ? (armed as V1DrawingToolId) : null;
}

/** Makes a chart's drawing layer: the port `createChart` takes as `drawings`. */
export function createDrawingLayer(options: DrawingLayerOptions): DrawingLayer {
  const controller = createToolController(options);
  const measure = options.measure ?? fixedAdvanceMetrics;
  let text: DrawingText = options.text ?? DRAWING_TEXT_EN;

  /** One frame as the tools read it; `modKey` inverts the magnet and `coarse` widens reach. */
  const contextOf = (frame: FrameState, modKey = false, coarse = false): ToolContext => {
    const { magnet } = frame.drawings.prefs;
    return {
      projection: frame.projection,
      plot: frame.plot,
      bars: barAccess(frame.bars),
      magnet: invertMagnetMode(magnet, modKey),
      coarse,
      format: frame.format,
      theme: frame.theme,
      text,
      measure,
    };
  };

  const inputOf = (frame: FrameState, context: ToolContext): ControllerInput => ({
    drawings: frame.drawings.list,
    selected: frame.drawings.selected,
    armed: armedOf(frame, options),
    keepDrawing: frame.drawings.prefs.keepDrawing,
    cursor: cursorCaps(frame.cursor),
    timeframe: frame.market?.timeframe ?? null,
    context,
  });

  /** Paints `drawing` clipped to the plot, unless its shape is wholly off it. */
  const paintDrawing = (
    ctx: Ctx2D,
    frame: FrameState,
    tool: ToolContext,
    drawing: Drawing,
    state: PaintState,
  ): void => {
    const spec = controller.specOf(drawing);
    const geometry = controller.geometry(drawing, tool);
    if (spec === undefined || geometry === null) return;
    const bounds = spec.bounds(geometry);
    if (bounds !== null && !intersects(bounds, frame.plot)) return;
    spec.paint(ctx, geometry, drawing, state, tool);
  };

  const clipped = (ctx: Ctx2D, frame: FrameState, paint: () => void): void => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(frame.plot.x, frame.plot.y, frame.plot.width, frame.plot.height);
    ctx.clip();
    paint();
    ctx.restore();
  };

  const stateOf = (frame: FrameState, drawing: Drawing, preview: boolean): PaintState => {
    const { selected, hovered } = frame.drawings;
    const chosen = selected.includes(drawing.id);
    const single = chosen && selected.length === 1;
    return { selected: single, hovered: hovered === drawing.id || (chosen && !single), preview };
  };

  /** The stored drawings, bottom first, but those an edit is moving (`paint`). */
  const drawingsLayer: Layer = {
    id: 'drawings',
    canvas: LAYERS.drawings.canvas,
    order: LAYERS.drawings.order,
    reads: READS,
    paint(ctx, frame) {
      const tool = contextOf(frame);
      const input = inputOf(frame, tool);
      const editing = controller.editing();
      const marked = controller.marked();
      clipped(ctx, frame, () => {
        for (const row of frame.drawings.list) {
          if (!controller.shows(row, input) || editing.has(row.id)) continue;
          // What a sweep has passed over is about to go: drawn faint.
          const faint = marked.has(row.id);
          if (faint) {
            ctx.save();
            ctx.globalAlpha = 0.3;
          }
          paintDrawing(ctx, frame, tool, row, stateOf(frame, row, false));
          if (faint) ctx.restore();
        }
      });
    },
  };

  /** The tags the stored drawings put on the axes (`paint_tags`), outside the plot's clip. */
  const tagsLayer: Layer = {
    id: 'drawing-tags',
    canvas: LAYERS.drawingTags.canvas,
    order: LAYERS.drawingTags.order,
    reads: READS,
    paint(ctx, frame) {
      const tool = contextOf(frame);
      const input = inputOf(frame, tool);
      const editing = controller.editing();
      for (const row of frame.drawings.list) {
        if (!controller.shows(row, input) || editing.has(row.id)) continue;
        paintTags(ctx, frame, tool, row);
      }
    },
  };

  const paintTags = (ctx: Ctx2D, frame: FrameState, tool: ToolContext, drawing: Drawing): void => {
    const spec = controller.specOf(drawing);
    const geometry = controller.geometry(drawing, tool);
    if (spec?.tags === undefined || geometry === null) return;
    for (const tag of spec.tags(geometry, drawing)) paintTag(ctx, tag, frame, tool);
  };

  /**
   * What moves with the pointer: the drawings being edited at their live place, the draft with
   * handles on its placed anchors, the ring that closes a closable shape, the ruler, the handles
   * of the one selected drawing (a frame when it is locked), a hovered line's ends, and the tags of
   * the drawings being edited.
   */
  const editLayer: Layer = {
    id: 'drawing-edit',
    canvas: LAYERS.drawingEdit.canvas,
    order: LAYERS.drawingEdit.order,
    reads: [...READS, 'tool', 'pointer'],
    paint(ctx, frame) {
      const tool = contextOf(frame);
      const input = inputOf(frame, tool);
      const editing = controller.editing();
      const surface = frame.theme.palette.surface;
      clipped(ctx, frame, () => {
        for (const live of editing.values())
          paintDrawing(ctx, frame, tool, live, stateOf(frame, live, true));
        const draft = controller.draft(input);
        if (draft?.drawing != null) {
          const drawing = draft.drawing;
          paintDrawing(ctx, frame, tool, drawing, {
            selected: true,
            hovered: false,
            preview: true,
          });
          const spec = controller.specOf(drawing);
          const geometry = controller.geometry(drawing, tool);
          // Handles on the placed anchors, except for a freehand stroke, which has none.
          const freehand = toolSpec(drawing.tool).placement.kind === 'freehand';
          if (spec !== undefined && geometry !== null && !freehand) {
            paintHandles(
              ctx,
              spec.handles(geometry),
              packedCss(resolveDrawingStyle(drawing.style).stroke.color),
              surface,
            );
          }
        }
        // A closable shape shows where a click would close it.
        if (draft !== null && draft.placed.length >= 3) {
          const first = draft.placed[0];
          const [ring, rubber] =
            first === undefined
              ? [null, null]
              : [pointOf(first, tool), pointOf(draft.rubber, tool)];
          if (
            ring !== null &&
            rubber !== null &&
            Math.hypot(ring.x - rubber.x, ring.y - rubber.y) <= CLOSE_RADIUS
          ) {
            const placement = draft.tool === RULER_TOOL_ID ? null : toolSpec(draft.tool).placement;
            if (placement?.kind === 'open' && placement.closable) {
              ctx.save();
              ctx.beginPath();
              ctx.arc(ring.x, ring.y, CLOSE_RADIUS, 0, Math.PI * 2);
              ctx.strokeStyle = frame.theme.palette.text;
              ctx.lineWidth = 1.5;
              ctx.stroke();
              ctx.restore();
            }
          }
        }
        const ruler = controller.ruler();
        if (ruler !== null) paintRuler(ctx, ruler.a, ruler.b, frame, tool, ruler.stretching);
        paintSelection(ctx, frame, tool, input, editing);
      });
      for (const live of editing.values()) paintTags(ctx, frame, tool, live);
    },
  };

  const paintSelection = (
    ctx: Ctx2D,
    frame: FrameState,
    tool: ToolContext,
    input: ControllerInput,
    editing: ReadonlyMap<string, Drawing>,
  ): void => {
    const surface = frame.theme.palette.surface;
    const { selected, hovered } = frame.drawings;
    const handlesOf = (drawing: Drawing): void => {
      const spec = controller.specOf(drawing);
      const geometry = controller.geometry(drawing, tool);
      if (spec === undefined || geometry === null) return;
      const color = packedCss(resolveDrawingStyle(drawing.style).stroke.color);
      const handles = spec.handles(geometry);
      const bounds = spec.bounds(geometry);
      if (drawing.locked === true) {
        if (bounds !== null) paintLockedFrame(ctx, bounds, frame.theme.palette.text);
      } else if (handles.length > 0) {
        paintHandles(ctx, handles, color, surface);
      } else if (bounds !== null) {
        paintStrokeFrame(ctx, bounds, color, { selected: true, hovered: false, preview: false });
      }
    };
    if (selected.length === 1) {
      const [id] = selected;
      const stored = frame.drawings.list.find((row) => row.id === id);
      const drawing = (id === undefined ? undefined : editing.get(id)) ?? stored;
      if (drawing !== undefined && controller.shows(drawing, input)) handlesOf(drawing as Drawing);
    }
    // A trend line shows its ends while hovered, as it always did; a hovered stroke its frame.
    if (hovered !== null && !selected.includes(hovered) && controller.state === 'idle') {
      const drawing = frame.drawings.list.find((row) => row.id === hovered);
      if (drawing !== undefined && controller.shows(drawing, input) && drawing.locked !== true) {
        const spec = controller.specOf(drawing);
        const geometry = controller.geometry(drawing, tool);
        if (spec !== undefined && geometry !== null) {
          const color = packedCss(resolveDrawingStyle(drawing.style).stroke.color);
          if (spec.handlesOnHover === true)
            paintHandles(ctx, spec.handles(geometry), color, surface);
          else if (spec.handles(geometry).length === 0) {
            const bounds = spec.bounds(geometry);
            if (bounds !== null)
              paintStrokeFrame(ctx, bounds, color, {
                selected: false,
                hovered: true,
                preview: false,
              });
          }
        }
      }
    }
  };

  return {
    controller,
    setText(next) {
      text = next;
    },
    layers: [drawingsLayer, tagsLayer, editLayer],
    pointer(event, frame) {
      return controller.pointer(
        event,
        inputOf(frame, contextOf(frame, event.modKey, event.coarse)),
      );
    },
    key(event, frame) {
      return controller.key(event, inputOf(frame, contextOf(frame)));
    },
    hitTest(event, frame) {
      return controller.hitTest(
        { x: event.x, y: event.y },
        inputOf(frame, contextOf(frame, event.modKey, event.coarse)),
      );
    },
    abandon() {
      controller.abandon();
    },
  };
}
