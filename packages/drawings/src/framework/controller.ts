// Ported from DegenView src/ui/drawing/layer/mod.rs (`DrawingLayer::update`, `hit_test`,
// `begin_drag`, `continue_drag`, `finish_drag`, `after_placement`, `click`, `secondary_click`,
// `finish_open`, `commit_draft`, `handle_keys`, `set_cursor`) and src/ui/drawing/layer/erase.rs
// (the Eraser's sweep) (GPL-3.0-only).
// One controller for every tool. It reads the chart's pointer and key events against the market's
// drawings and answers with what the user did: a selection, a hover, a cursor, and commands for
// the app to apply. It never edits a drawing: an edit in progress is a preview, and what it commits
// is one `DrawingCommandBatch`, one undo step. A press decides on its own whether it is a click or
// a drag, past the chart's 6 px click distance, as the chart's own gestures do.
import type { ChartKeyEvent, ChartPointerEvent, Point, Rect, TextEditRequest } from '@md/chart/api';
import { simplifyIndices } from '@md/core/drawing/geometry';
import { buildDrawing, previewAnchors, withDrawingId } from '@md/core/drawing/model';
import {
  CAPS,
  capsHas,
  defaultSparseStyle,
  type Placement,
  resolveDrawingStyle,
  toolCaps,
  toolSpec,
} from '@md/core/drawing/style';
import { showsOnTimeframe } from '@md/core/drawing/visibility';
import {
  type Anchor,
  type Drawing,
  type DrawingCommand,
  type DrawingCommandBatch,
  type DrawingId,
  isReadableDrawing,
  MAX_POINTS,
  RULER_TOOL_ID,
  type StoredDrawing,
  type V1DrawingToolId,
} from '@md/protocol/drawing';
import {
  type ControllerInput,
  type ControllerState,
  type ControllerStep,
  type DrawingPart,
  type DrawingText,
  type Hit,
  handleAt,
  handleReach,
  strokeTolerance,
  type ToolContext,
  type ToolController,
  type ToolControllerOptions,
  type ToolSpec,
} from '../api/index.ts';
import { anchorAt, distance, placedAnchor, pointOf } from './anchors.ts';
import { edited, sameAnchors } from './edit.ts';

/** A drag shorter than this (px) starts a click-move-click draft instead (`MIN_DRAG`). */
export const MIN_DRAG = 4;
/** A drawing whose anchors all lie within this many px of its first is not made (`MIN_EXTENT`). */
export const MIN_EXTENT = 2;
/** A click this near (px) the first vertex of a closable shape closes it (`CLOSE_RADIUS`). */
export const CLOSE_RADIUS = 9;
/** How far (px) a finished stroke may stray from the sampled one once simplified. */
export const SIMPLIFY_EPSILON = 0.4;
/** Brush samples closer than this (px) to the previous one are dropped (`BRUSH_MIN_STEP`). */
export const BRUSH_MIN_STEP = 1.5;
/** How far a press may move and still be a click: the chart's (egui's click distance). */
export const CLICK_DISTANCE = 6;
/** The Eraser tests the pointer's way at least this often (px), so it steps over no thin line. */
export const ERASE_STEP = 4;
/** Two last vertices of an open shape this close (px) are one: a double click's two clicks. */
const DOUBLE_CLICK_VERTEX = 2;

/** The tool armed on the chart: a drawing tool, or the ruler. */
type ArmedTool = V1DrawingToolId | typeof RULER_TOOL_ID;

/** A drawing being placed (`Draft`). */
interface Draft {
  readonly tool: ArmedTool;
  /** The anchors placed so far (for a freehand stroke, every sample). */
  placed: Anchor[];
  /** Where the next anchor would land: it follows the pointer. */
  rubber: Anchor;
  /** The press that began this draft, or the one that is placing its next anchor, is held. */
  dragging: boolean;
  /** How many anchors there were when the current press began. */
  placedAtPress: number;
}

/** Placed drawings being moved or reshaped: every one it touches commits together (`Edit`). */
interface Edit {
  readonly originals: readonly Drawing[];
  currents: Drawing[];
  readonly part: DrawingPart;
  readonly press: Point;
}

/** The Eraser's sweep: what the pointer passed over since the press (`Sweep`). */
interface Sweep {
  last: Point;
  readonly ids: DrawingId[];
}

/** The primary press the controller follows. */
interface Press {
  readonly pointerId: number;
  readonly at: Point;
  readonly shift: boolean;
  /** What was under it, for a drag on the cursor. */
  readonly hit: Hit | null;
  /** The press is the drawing layer's: the chart does not pan with it. */
  readonly claimed: boolean;
  /** It moved past the click distance: a drag. */
  dragging: boolean;
  /** Escape, or a lost window, ended what it began: the rest of it does nothing. */
  cancelled: boolean;
}

/** A finished ruler, shown until the next press. */
interface Measurement {
  readonly a: Anchor;
  readonly b: Anchor;
}

/** What one event amounts to, gathered while it is handled. */
interface Outcome {
  claimed: boolean;
  repaint: boolean;
  scene: boolean;
  selection: readonly DrawingId[] | null;
  readonly commands: DrawingCommand[];
  textEdit: TextEditRequest | null;
  properties: DrawingId | null;
  toolFinished: boolean;
}

const RULER_PLACEMENT: Placement = { kind: 'points', count: 2 };

function outcome(): Outcome {
  return {
    claimed: false,
    repaint: false,
    scene: false,
    selection: null,
    commands: [],
    textEdit: null,
    properties: null,
    toolFinished: false,
  };
}

/** The placement of `tool`: core's row, and the ruler's two corners. */
function placementOf(tool: ArmedTool): Placement {
  return tool === RULER_TOOL_ID ? RULER_PLACEMENT : toolSpec(tool).placement;
}

/** The CSS cursor a hovered part asks for (`set_cursor`'s `Part` arms). */
function partCursor(part: DrawingPart): string {
  switch (part.kind) {
    case 'body':
      return 'move';
    case 'anchor':
      return 'grab';
    case 'width':
      return 'ew-resize';
    case 'box':
      switch (part.handle) {
        case 'top_left':
        case 'bottom_right':
          return 'nwse-resize';
        case 'top_right':
        case 'bottom_left':
          return 'nesw-resize';
        case 'top':
        case 'bottom':
          return 'ns-resize';
        case 'left':
        case 'right':
          return 'ew-resize';
      }
  }
}

function contains(rect: Rect, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

/** Deletes of `ids` in `list`, topmost first, so each command's index holds when it is applied. */
function deletions(list: readonly StoredDrawing[], ids: readonly DrawingId[]): DrawingCommand[] {
  const wanted = new Set(ids);
  const commands: DrawingCommand[] = [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const row = list[index];
    if (row !== undefined && isReadableDrawing(row) && wanted.has(row.id)) {
      commands.push({ kind: 'delete', drawing: row, index });
    }
  }
  return commands;
}

/**
 * One chart's drawing controller (`DrawingLayer`). Besides `ToolController`, it tells the drawing
 * layer what to paint: the drawings being edited, the draft, the Eraser's marks and the ruler.
 */
export class DrawingController implements ToolController {
  readonly #tools: ToolControllerOptions['tools'];
  readonly #newId: () => DrawingId;
  readonly #styleFor: NonNullable<ToolControllerOptions['styleFor']>;
  readonly #cache = new WeakMap<
    Drawing,
    { context: object; theme: object; text: DrawingText | undefined; value: unknown }
  >();

  #press: Press | null = null;
  #draft: Draft | null = null;
  #edit: Edit | null = null;
  #sweep: Sweep | null = null;
  #measurement: Measurement | null = null;
  #hover: Hit | null = null;
  /** The Eraser is over a locked drawing, which it leaves alone. */
  #eraseBlocked = false;
  /** The frame of the last event, for a preview asked for after it. */
  #lastContext: ToolContext | null = null;

  constructor(options: ToolControllerOptions) {
    this.#tools = options.tools;
    this.#newId = options.newId;
    this.#styleFor = options.styleFor ?? ((tool) => defaultSparseStyle(tool));
  }

  get state(): ControllerState {
    if (this.#edit !== null) return 'editing';
    if (this.#sweep !== null) return 'erasing';
    if (this.#draft !== null) return 'placing';
    return 'idle';
  }

  // MARK: What the layer paints

  /** The drawings being moved or reshaped, as they are now; empty with no edit. */
  editing(): ReadonlyMap<DrawingId, Drawing> {
    return new Map((this.#edit?.currents ?? []).map((drawing) => [drawing.id, drawing]));
  }

  /** The drawings the Eraser has passed over, which it will remove when the button is let go. */
  marked(): ReadonlySet<DrawingId> {
    return new Set(this.#sweep?.ids ?? []);
  }

  /** The draft: its tool, the drawing it would make now, and its placed anchors' places. */
  draft(input: ControllerInput): {
    readonly tool: ArmedTool;
    readonly drawing: Drawing | null;
    readonly placed: readonly Anchor[];
    readonly rubber: Anchor;
  } | null {
    const draft = this.#draft;
    if (draft === null) return null;
    return {
      tool: draft.tool,
      drawing: this.#draftDrawing(draft, input.context),
      placed: draft.placed,
      rubber: draft.rubber,
    };
  }

  /** The ruler to show: the one being stretched, or the last finished one. */
  ruler(): { readonly a: Anchor; readonly b: Anchor; readonly stretching: boolean } | null {
    const draft = this.#draft;
    if (draft !== null && draft.tool === RULER_TOOL_ID) {
      const a = draft.placed[0];
      return a === undefined ? null : { a, b: draft.rubber, stretching: true };
    }
    const done = this.#measurement;
    return done === null ? null : { ...done, stretching: false };
  }

  /** What the pointer is over, as the last event left it. */
  hover(): Hit | null {
    return this.#hover;
  }

  /** The screen shape of `drawing` on this frame, kept while the frame and the drawing stay. */
  geometry(drawing: Drawing, ctx: ToolContext): unknown {
    const spec = this.#tools.get(drawing.tool as V1DrawingToolId);
    if (spec === undefined) return null;
    const held = this.#cache.get(drawing);
    if (
      held !== undefined &&
      held.context === ctx.projection &&
      held.theme === ctx.theme &&
      held.text === ctx.text
    ) {
      return held.value;
    }
    const value = spec.geometry(drawing, ctx);
    this.#cache.set(drawing, { context: ctx.projection, theme: ctx.theme, text: ctx.text, value });
    return value;
  }

  /** The tool row of `drawing`, if this build draws it. */
  specOf(drawing: StoredDrawing): ToolSpec | undefined {
    return isReadableDrawing(drawing)
      ? this.#tools.get(drawing.tool as V1DrawingToolId)
      : undefined;
  }

  /** Whether `row` is drawn and can be picked on this chart: readable, drawn by a tool, not hidden. */
  shows(row: StoredDrawing, input: Pick<ControllerInput, 'timeframe'>): row is Drawing {
    if (!isReadableDrawing(row) || this.specOf(row) === undefined || row.hidden === true)
      return false;
    return input.timeframe === null || showsOnTimeframe(row.visibility, input.timeframe);
  }

  // MARK: ToolController

  pointer(event: ChartPointerEvent, input: ControllerInput): ControllerStep {
    const out = outcome();
    if (this.#sweep !== null && !input.cursor.erases) {
      // The Eraser was put down mid-sweep: what it marked stays, and the rest of the press does
      // nothing.
      this.#sweep = null;
      if (this.#press !== null) this.#press.cancelled = true;
      out.scene = true;
      out.repaint = true;
    }
    switch (event.phase) {
      case 'down':
        if (event.button === 'primary') this.#down(event, input, out);
        else if (event.button === 'secondary') this.#secondary(input, out);
        break;
      case 'move':
        this.#move(event, input, out);
        break;
      case 'up':
        if (event.button === 'primary') this.#up(event, input, out);
        break;
      case 'cancel':
        this.#cancel(event, out);
        break;
      case 'leave':
        if (this.#hover !== null) out.repaint = true;
        this.#hover = null;
        this.#eraseBlocked = false;
        break;
    }
    return this.#step(input, out);
  }

  key(event: ChartKeyEvent, input: ControllerInput): ControllerStep {
    const out = outcome();
    switch (event.key) {
      case 'Escape':
        this.#escape(out, input);
        break;
      case 'Enter':
        this.#enter(input, out);
        break;
      case 'Backspace':
        if (!this.#backspace(out)) this.#delete(input, out);
        break;
      case 'Delete':
        this.#delete(input, out);
        break;
    }
    return this.#step(input, out);
  }

  hitTest(point: Point, input: ControllerInput): DrawingId | null {
    if (!input.cursor.editsDrawings) return null;
    return this.#hit(point, input, true)?.id ?? null;
  }

  abandon(): void {
    this.#press = null;
    this.#draft = null;
    this.#edit = null;
    this.#sweep = null;
    this.#measurement = null;
    this.#hover = null;
    this.#eraseBlocked = false;
  }

  preview(): Drawing | null {
    return this.#lastContext === null ? null : this.#previewNow(this.#lastContext);
  }

  /** The drawing being edited (one alone) or placed, as it would be committed now. */
  #previewNow(ctx: ToolContext): Drawing | null {
    const edit = this.#edit;
    if (edit !== null) return edit.currents.length === 1 ? (edit.currents[0] ?? null) : null;
    const draft = this.#draft;
    return draft === null ? null : this.#draftDrawing(draft, ctx);
  }

  // MARK: Presses

  #down(event: ChartPointerEvent, input: ControllerInput, out: Outcome): void {
    if (!event.isPrimary) return;
    const at = { x: event.x, y: event.y };
    const start = (claimed: boolean, hit: Hit | null = null): void => {
      this.#press = {
        pointerId: event.pointerId,
        at,
        shift: event.shiftKey,
        hit,
        claimed,
        dragging: false,
        cancelled: false,
      };
      out.claimed = claimed;
    };
    if (this.#measurement !== null) {
      // A finished ruler stays until the next press on the plot.
      this.#measurement = null;
      out.repaint = true;
    }
    if (input.cursor.erases) {
      // The Eraser holds every press, on a drawing or not, so the chart never pans under it.
      start(true);
      this.#sweep = { last: at, ids: [] };
      if (this.#sweepTo(at, input)) out.scene = true;
      out.repaint = true;
      return;
    }
    if (!input.cursor.editsDrawings) {
      start(false);
      return;
    }
    if (this.#draft !== null || input.armed !== null) {
      start(true);
      return;
    }
    if (event.shiftKey) {
      // Shift builds a selection with clicks; a drag with it pans.
      start(false);
      return;
    }
    const hit = this.#hit(at, input, true);
    if (hit !== null && !hit.locked) {
      start(true, hit);
      return;
    }
    if (this.#textAt(at, input) !== null) {
      start(true, hit);
      return;
    }
    // A locked drawing or empty plot: the chart's to pan, the click (its release) the layer's.
    start(false, hit);
  }

  #move(event: ChartPointerEvent, input: ControllerInput, out: Outcome): void {
    const at = { x: event.x, y: event.y };
    const press = this.#press;
    if (press !== null && press.pointerId === event.pointerId && event.pressed) {
      out.claimed = press.claimed;
      if (!press.claimed || press.cancelled) return;
      if (this.#sweep !== null) {
        if (this.#sweepTo(at, input)) out.scene = true;
        out.repaint = true;
        return;
      }
      if (!press.dragging && distance(at, press.at) > CLICK_DISTANCE) {
        press.dragging = true;
        this.#beginDrag(press, input, out);
      }
      if (press.dragging) this.#continueDrag(at, event.shiftKey, input);
      out.repaint = true;
      return;
    }
    if (press !== null && !event.pressed) this.#press = null;
    // A hover: the draft's next anchor follows the pointer, and what is under it is found.
    const draft = this.#draft;
    if (draft !== null && !draft.dragging) {
      draft.rubber = this.#nextAnchor(draft, at, event.shiftKey, input.context);
      out.repaint = true;
    }
    const before = this.#hover;
    if (draft === null) this.#hoverAt(at, input);
    else this.#hover = null;
    if (before?.id !== this.#hover?.id) out.repaint = true;
  }

  #up(event: ChartPointerEvent, input: ControllerInput, out: Outcome): void {
    const press = this.#press;
    this.#press = null;
    if (press === null || press.pointerId !== event.pointerId) return;
    out.claimed = press.claimed;
    const at = { x: event.x, y: event.y };
    if (press.cancelled) return;
    const sweep = this.#sweep;
    if (sweep !== null) {
      // A sweep removes everything it crossed, the stretch to the release included, as one step.
      this.#sweepTo(at, input);
      this.#sweep = null;
      out.commands.push(...deletions(input.drawings, sweep.ids));
      out.scene = true;
      out.repaint = true;
      return;
    }
    if (press.dragging) {
      this.#finishDrag(at, event.shiftKey, input, out);
      out.repaint = true;
      return;
    }
    this.#click(at, event.shiftKey, event.clickCount >= 2, input, out);
    out.repaint = true;
  }

  /** The press was taken away (a second finger, the browser): what it began is dropped. */
  #cancel(event: ChartPointerEvent, out: Outcome): void {
    const press = this.#press;
    if (press === null || press.pointerId !== event.pointerId) return;
    this.#press = null;
    out.claimed = press.claimed;
    if (this.#edit !== null) {
      this.#edit = null;
      out.scene = true;
    }
    if (this.#sweep !== null) {
      this.#sweep = null;
      out.scene = true;
    }
    const draft = this.#draft;
    if (draft?.dragging === true) {
      // A draft this press began goes; one placed by clicks keeps what it has.
      if (draft.placedAtPress === 0) this.#draft = null;
      else {
        draft.placed.length = draft.placedAtPress;
        draft.dragging = false;
      }
    }
    out.repaint = true;
  }

  /**
   * A right-click (`secondary_click`): it finishes an open shape with two vertices or more,
   * abandons a draft of a fixed number of points, and leaves any other draft alone; either way
   * it is spent, as it is while a tool is armed. With the cursor, the menu of what is under it is
   * the chart's to open.
   */
  #secondary(input: ControllerInput, out: Outcome): void {
    const draft = this.#draft;
    if (draft === null) {
      out.claimed = input.armed !== null;
      return;
    }
    out.claimed = true;
    out.repaint = true;
    const placement = placementOf(draft.tool);
    if (placement.kind === 'open' && draft.placed.length >= 2) {
      this.#draft = null;
      this.#finishOpen(draft, input, out);
    } else if (placement.kind === 'points') {
      this.#draft = null;
    }
  }

  /** The drag began: a draft, a press within a draft, or an edit of what was pressed. */
  #beginDrag(press: Press, input: ControllerInput, out: Outcome): void {
    const draft = this.#draft;
    if (draft !== null) {
      // A press while a draft waits for its next anchor: the anchor lands at the release.
      draft.dragging = true;
      draft.placedAtPress = draft.placed.length;
      return;
    }
    const armed = input.armed;
    if (armed !== null) {
      const anchor = placedAnchor(
        press.at,
        input.context,
        placementOf(armed).kind === 'freehand',
        false,
      );
      this.#draft = {
        tool: armed,
        placed: [anchor],
        rubber: anchor,
        dragging: true,
        placedAtPress: 0,
      };
      return;
    }
    const hit = press.hit;
    if (press.shift || hit === null) return;
    // Pressing a drawing outside the selection selects it alone; inside, the selection moves.
    let selection = [...input.selected];
    if (!selection.includes(hit.id)) {
      selection = [hit.id];
      out.selection = selection;
    }
    if (hit.locked) return;
    const group = hit.part.kind === 'body' && selection.length > 1;
    const originals = input.drawings.filter(
      (row): row is Drawing =>
        this.shows(row, input) &&
        (group ? selection.includes(row.id) && row.locked !== true : row.id === hit.id),
    );
    if (originals.length > 0) {
      this.#edit = { originals, currents: [...originals], part: hit.part, press: press.at };
      out.scene = true;
    }
  }

  #continueDrag(at: Point, shift: boolean, input: ControllerInput): void {
    const ctx = input.context;
    const edit = this.#edit;
    if (edit !== null) {
      // The body follows the pointer exactly; a handle lands where the magnet puts it.
      const target =
        edit.part.kind === 'body' ? anchorAt(at, ctx) : placedAnchor(at, ctx, false, shift);
      edit.currents = edit.originals.map((original) => {
        const spec = this.specOf(original);
        if (spec === undefined) return original;
        return edited(
          original,
          edit.part,
          edit.press,
          at,
          target,
          ctx,
          spec,
          this.geometry(original, ctx),
        );
      });
      return;
    }
    const draft = this.#draft;
    if (draft === null || !draft.dragging) return;
    if (placementOf(draft.tool).kind === 'freehand') {
      const anchor = anchorAt(at, ctx);
      draft.rubber = anchor;
      const last = draft.placed.at(-1);
      const far = last === undefined || distance(pointOf(last, ctx), at) >= BRUSH_MIN_STEP;
      if (far && draft.placed.length < MAX_POINTS) draft.placed.push(anchor);
      return;
    }
    draft.rubber = this.#nextAnchor(draft, at, shift, ctx);
  }

  #finishDrag(at: Point, shift: boolean, input: ControllerInput, out: Outcome): void {
    const edit = this.#edit;
    if (edit !== null) {
      this.#edit = null;
      out.scene = true;
      edit.originals.forEach((original, index) => {
        const current = edit.currents[index];
        if (current === undefined || current === original) return;
        if (!sameAnchors(current.anchors, original.anchors)) {
          out.commands.push({
            kind: 'set_anchors',
            id: original.id,
            anchors: current.anchors,
            previous: original.anchors,
          });
        }
        if (JSON.stringify(current.style ?? {}) !== JSON.stringify(original.style ?? {})) {
          out.commands.push({
            kind: 'restyle',
            id: original.id,
            style: current.style ?? {},
            previous: original.style ?? {},
          });
        }
      });
      return;
    }
    const draft = this.#draft;
    if (draft === null || !draft.dragging) return;
    draft.dragging = false;
    const placement = placementOf(draft.tool);
    if (placement.kind === 'freehand' || placement.kind === 'single') {
      // A stroke ends with its release; a single anchor is where it was pressed, wobble or not.
      this.#draft = null;
      this.#commit(draft, input, out);
      return;
    }
    const ctx = input.context;
    const release = this.#nextAnchor(draft, at, shift, ctx);
    const fresh = draft.placedAtPress === 0;
    const first = draft.placed[0];
    const draggedFar =
      fresh &&
      first !== undefined &&
      distance(pointOf(first, ctx), pointOf(release, ctx)) >= MIN_DRAG;
    if (draggedFar || !fresh) draft.placed.push(release);
    draft.rubber = release;
    this.#afterPlacement(draft, input, out);
  }

  /** A draft gained anchors: committed once complete, else it waits (`after_placement`). */
  #afterPlacement(draft: Draft, input: ControllerInput, out: Outcome): void {
    const placement = placementOf(draft.tool);
    const done =
      (placement.kind === 'points' && draft.placed.length >= placement.count) ||
      (placement.kind === 'open' && draft.placed.length >= MAX_POINTS);
    if (done) {
      this.#draft = null;
      this.#commit(draft, input, out);
    } else {
      this.#draft = draft;
    }
  }

  /** A click: the next anchor of a draft, a new drawing, or a pick with the cursor (`click`). */
  #click(at: Point, shift: boolean, double: boolean, input: ControllerInput, out: Outcome): void {
    const ctx = input.context;
    const draft = this.#draft;
    if (draft !== null) {
      const placement = placementOf(draft.tool);
      if (placement.kind === 'open') {
        if (double) {
          // The first click of the double click already placed the last vertex.
          this.#draft = null;
          this.#finishOpen(draft, input, out);
          return;
        }
        const first = draft.placed[0];
        const closes =
          placement.closable &&
          draft.placed.length >= 3 &&
          first !== undefined &&
          distance(pointOf(first, ctx), at) <= CLOSE_RADIUS;
        if (closes) {
          this.#draft = null;
          this.#finishOpen(draft, input, out);
          return;
        }
      }
      draft.placed.push(this.#nextAnchor(draft, at, shift, ctx));
      draft.dragging = false;
      this.#afterPlacement(draft, input, out);
      return;
    }
    const armed = input.armed;
    if (armed !== null) {
      const placement = placementOf(armed);
      const anchor = placedAnchor(at, ctx, placement.kind === 'freehand', shift);
      const begun: Draft = {
        tool: armed,
        placed: [anchor],
        rubber: anchor,
        dragging: false,
        placedAtPress: 0,
      };
      // One click is the whole gesture for a dot and for a marker.
      if (placement.kind === 'freehand' || placement.kind === 'single')
        this.#commit(begun, input, out);
      else this.#draft = begun;
      return;
    }
    if (!input.cursor.editsDrawings) return;
    // A click on the text of the one selected drawing edits it, ahead of the line it sits on.
    if (!shift) {
      const text = this.#textAt(at, input);
      if (text !== null) {
        out.textEdit = text;
        return;
      }
    }
    // Shift is for building a selection: a handle under the pointer is no target.
    const hit = this.#hit(at, input, !shift);
    if (shift) {
      if (hit !== null) {
        const selection = [...input.selected];
        const index = selection.indexOf(hit.id);
        if (index >= 0) selection.splice(index, 1);
        else selection.push(hit.id);
        out.selection = selection;
      }
    } else {
      out.selection = hit === null ? [] : [hit.id];
    }
    if (double && hit !== null && !hit.locked) out.properties = hit.id;
  }

  /** Finishes an open shape: one vertex of a double click's pair, then commit (`finish_open`). */
  #finishOpen(draft: Draft, input: ControllerInput, out: Outcome): void {
    const ctx = input.context;
    const placed = [...draft.placed];
    const [previous, last] = placed.slice(-2);
    if (
      previous !== undefined &&
      last !== undefined &&
      distance(pointOf(previous, ctx), pointOf(last, ctx)) < DOUBLE_CLICK_VERTEX
    ) {
      placed.pop();
    }
    this.#commit({ ...draft, placed }, input, out);
  }

  /**
   * Turns a draft into a drawing (`commit_draft`): one `create`, one undo step, the new drawing
   * selected; or nothing when its anchors make no shape. A text-first tool asks for its text
   * instead, and is made only once it has some. The ruler is kept as a measurement, not a drawing.
   */
  #commit(draft: Draft, input: ControllerInput, out: Outcome): void {
    const ctx = input.context;
    const tool = draft.tool;
    out.repaint = true;
    if (tool === RULER_TOOL_ID) {
      const [a, b] = draft.placed;
      if (a !== undefined && b !== undefined) this.#measurement = { a, b };
      return;
    }
    const placement = placementOf(tool);
    let anchors: readonly Anchor[] = draft.placed;
    if (placement.kind === 'freehand') {
      const screen = anchors.map((anchor) => pointOf(anchor, ctx));
      anchors = simplifyIndices(screen, SIMPLIFY_EPSILON).flatMap((index) => {
        const anchor = anchors[index];
        return anchor === undefined ? [] : [anchor];
      });
    }
    // Anchors that all land within a couple of pixels of the first make a shape nobody can see
    // or grab: the gesture was a mis-click.
    const first = anchors[0];
    if (
      (placement.kind === 'points' || placement.kind === 'open') &&
      first !== undefined &&
      anchors.every((anchor) => distance(pointOf(anchor, ctx), pointOf(first, ctx)) < MIN_EXTENT)
    ) {
      return;
    }
    const spec = this.#tools.get(tool);
    const sized = spec?.anchorsFor ? spec.anchorsFor(anchors, ctx) : anchors;
    if (sized === null) return;
    const built = buildDrawing(tool, 'new', sized, this.#styleFor(tool));
    if (built === undefined) return;
    const drawing = withDrawingId(built, this.#newId());
    if (capsHas(toolCaps(tool), CAPS.TEXT_FIRST)) {
      // Nothing without its text: the editor opens, and the drawing is added with what is typed.
      out.textEdit = { drawing, isNew: true, box: this.#textBox(drawing, ctx) };
    } else {
      out.commands.push({ kind: 'create', drawing, index: input.drawings.length });
      out.selection = [drawing.id];
    }
    if (!input.keepDrawing) out.toolFinished = true;
  }

  // MARK: Keys

  /**
   * Escape (`handle_keys`): a path with something to show is finished, any other draft dropped; an
   * edit or a sweep is dropped; a finished ruler is put away. Either way the key is spent, and the
   * rest of a press it cut short does nothing.
   */
  #escape(out: Outcome, input: ControllerInput): void {
    const press = this.#press;
    const draft = this.#draft;
    if (draft !== null) {
      this.#draft = null;
      if (placementOf(draft.tool).kind === 'open' && draft.placed.length >= 2)
        this.#commit(draft, input, out);
    } else if (this.#edit !== null) {
      this.#edit = null;
      out.scene = true;
    } else if (this.#sweep !== null) {
      this.#sweep = null;
      out.scene = true;
    } else if (this.#measurement !== null) {
      this.#measurement = null;
    } else {
      return;
    }
    if (press !== null) press.cancelled = true;
    out.claimed = true;
    out.repaint = true;
  }

  /** Enter: an open shape is finished; else the one selected drawing's properties are asked for. */
  #enter(input: ControllerInput, out: Outcome): void {
    const draft = this.#draft;
    if (draft !== null) {
      if (placementOf(draft.tool).kind === 'open') {
        this.#draft = null;
        this.#finishOpen(draft, input, out);
        out.claimed = true;
      }
      return;
    }
    if (this.state !== 'idle' || input.selected.length !== 1) return;
    const [id] = input.selected;
    const drawing = input.drawings.find((row) => row.id === id);
    if (drawing !== undefined && this.shows(drawing, input) && drawing.locked !== true) {
      out.properties = drawing.id;
      out.claimed = true;
    }
  }

  /**
   * Backspace in a draft takes the last anchor back (an open shape's, or a fixed shape's between
   * clicks); a draft left with none is dropped. Returns whether it was spent so.
   */
  #backspace(out: Outcome): boolean {
    const draft = this.#draft;
    if (draft === null) return false;
    const placement = placementOf(draft.tool);
    if (placement.kind === 'open' || (placement.kind === 'points' && !draft.dragging)) {
      draft.placed.pop();
      if (draft.placed.length === 0) this.#draft = null;
      out.claimed = true;
      out.repaint = true;
    }
    return true;
  }

  /** Delete (or Backspace with nothing in progress): the selection goes, its locked ones stay. */
  #delete(input: ControllerInput, out: Outcome): void {
    if (this.state !== 'idle' || input.selected.length === 0) return;
    const removable = input.selected.filter((id) =>
      input.drawings.some((row) => row.id === id && isReadableDrawing(row) && row.locked !== true),
    );
    out.commands.push(...deletions(input.drawings, removable));
    out.selection = [];
    out.claimed = true;
  }

  // MARK: Finding

  /**
   * The topmost drawing under `point` (`hit_test`): first a handle of the one selected drawing
   * (unless `handles` is off, as for a Shift-click), then each shown drawing from the top, its
   * hover handles (a trend line's ends) before its body. A locked drawing is found, as locked.
   */
  #hit(point: Point, input: ControllerInput, handles: boolean): Hit | null {
    const ctx = input.context;
    const reach = handleReach(ctx.coarse);
    if (handles && input.selected.length === 1) {
      const [id] = input.selected;
      const drawing = input.drawings.find((row) => row.id === id);
      if (drawing !== undefined && this.shows(drawing, input) && drawing.locked !== true) {
        const spec = this.specOf(drawing);
        const geometry = this.geometry(drawing, ctx);
        if (spec !== undefined && geometry !== null) {
          const handle = handleAt(spec.handles(geometry), point, reach);
          if (handle !== null) return { id: drawing.id, part: handle.part, locked: false };
        }
      }
    }
    for (let index = input.drawings.length - 1; index >= 0; index -= 1) {
      const row = input.drawings[index];
      if (row === undefined || !this.shows(row, input)) continue;
      const spec = this.specOf(row);
      const geometry = this.geometry(row, ctx);
      if (spec === undefined || geometry === null) continue;
      const locked = row.locked === true;
      if (spec.handlesOnHover === true) {
        const handle = handleAt(spec.handles(geometry), point, reach);
        if (handle !== null) return { id: row.id, part: handle.part, locked };
      }
      const width = resolveDrawingStyle(row.style).stroke.width;
      if (spec.hitTest(geometry, point, strokeTolerance(ctx.coarse, width))) {
        return { id: row.id, part: { kind: 'body' }, locked };
      }
    }
    return null;
  }

  /** What a hovering pointer is over: a drawing to pick, or, under the Eraser, one it can take. */
  #hoverAt(point: Point, input: ControllerInput): void {
    this.#eraseBlocked = false;
    if (input.cursor.erases) {
      const hit = this.#hit(point, input, false);
      if (hit?.locked === true) {
        this.#hover = null;
        this.#eraseBlocked = true;
      } else {
        this.#hover = hit;
      }
      return;
    }
    this.#hover = input.cursor.editsDrawings ? this.#hit(point, input, true) : null;
  }

  /**
   * The text place of the one selected drawing under `point`: its text is typed where it sits
   * (drawing-tools.md, Text on lines, edited in place). Not for a locked drawing, nor a tool whose
   * text is not edited in place.
   */
  #textAt(point: Point, input: ControllerInput): TextEditRequest | null {
    if (input.selected.length !== 1) return null;
    const [id] = input.selected;
    const drawing = input.drawings.find((row) => row.id === id);
    if (drawing === undefined || !this.shows(drawing, input) || drawing.locked === true)
      return null;
    if (!capsHas(toolCaps(drawing.tool), CAPS.INLINE_TEXT)) return null;
    const spec = this.specOf(drawing);
    const geometry = this.geometry(drawing, input.context);
    if (spec?.textBox === undefined || geometry === null) return null;
    const box = spec.textBox(geometry);
    return box !== null && contains(box, point) ? { drawing, isNew: false, box } : null;
  }

  /** Where a new text-first drawing's text goes: its tool's text box, else a box at its anchor. */
  #textBox(drawing: Drawing, ctx: ToolContext): Rect {
    const spec = this.specOf(drawing);
    const geometry = spec === undefined ? null : spec.geometry(drawing, ctx);
    const box = geometry === null ? null : (spec?.textBox?.(geometry) ?? null);
    if (box !== null) return box;
    const anchor = drawing.anchors[0];
    const at = anchor === undefined ? { x: ctx.plot.x, y: ctx.plot.y } : pointOf(anchor, ctx);
    return { x: at.x, y: at.y, width: 0, height: 0 };
  }

  /**
   * Tests the pointer's way from where the sweep last was to `to`, marking each unlocked drawing it
   * crosses once (`sweep_to`). Returns whether a drawing was marked.
   */
  #sweepTo(to: Point, input: ControllerInput): boolean {
    const sweep = this.#sweep;
    if (sweep === null) return false;
    const from = sweep.last;
    const steps = Math.max(Math.ceil(distance(from, to) / ERASE_STEP), 1);
    let marked = false;
    for (let step = 1; step <= steps; step += 1) {
      const at = {
        x: from.x + ((to.x - from.x) * step) / steps,
        y: from.y + ((to.y - from.y) * step) / steps,
      };
      const hit = this.#hit(at, input, false);
      if (hit !== null && !hit.locked && !sweep.ids.includes(hit.id)) {
        sweep.ids.push(hit.id);
        marked = true;
      }
      if (hit?.locked === true) this.#eraseBlocked = true;
    }
    sweep.last = to;
    return marked;
  }

  // MARK: Drafts

  /** Where a draft's next anchor lands with the pointer at `at`: constrained, then magnetised. */
  #nextAnchor(draft: Draft, at: Point, shift: boolean, ctx: ToolContext): Anchor {
    const freehand = placementOf(draft.tool).kind === 'freehand';
    if (freehand) return anchorAt(at, ctx);
    const spec = draft.tool === RULER_TOOL_ID ? undefined : this.#tools.get(draft.tool);
    // Only a tool with a Shift rule reads where its anchors are: a long path stays cheap.
    const point =
      spec?.constrain === undefined
        ? at
        : spec.constrain(
            draft.placed.map((anchor) => pointOf(anchor, ctx)),
            at,
            shift,
          );
    return placedAnchor(point, ctx, false, shift);
  }

  /** The drawing a draft would make now (`paint_draft`'s preview), its next anchor included. */
  #draftDrawing(draft: Draft, ctx: ToolContext): Drawing | null {
    if (draft.tool === RULER_TOOL_ID) return null;
    const placement = placementOf(draft.tool);
    const anchors = placement.kind === 'freehand' ? draft.placed : [...draft.placed, draft.rubber];
    const shaped =
      placement.kind === 'freehand' ? [...anchors] : (previewAnchors(draft.tool, anchors) ?? null);
    if (shaped === null || shaped.length === 0) return null;
    const spec = this.#tools.get(draft.tool);
    const sized = spec?.anchorsFor ? spec.anchorsFor(shaped, ctx) : shaped;
    if (sized === null) return null;
    const style = this.#styleFor(draft.tool);
    return {
      id: 'draft',
      tool: draft.tool,
      anchors: [...sized],
      ...(Object.keys(style).length > 0 ? { style } : {}),
    };
  }

  // MARK: The answer

  #cursor(input: ControllerInput): string | null {
    if (this.#edit !== null) return 'grabbing';
    if (this.#draft !== null) return 'crosshair';
    if (input.cursor.erases) return this.#eraseBlocked ? 'not-allowed' : null;
    if (input.armed !== null) return 'crosshair';
    const hover = this.#hover;
    return hover === null ? null : partCursor(hover.part);
  }

  #step(input: ControllerInput, out: Outcome): ControllerStep {
    const commands = out.commands as DrawingCommandBatch;
    this.#lastContext = input.context;
    // The preview is built when it is read: the layer paints from the controller, and the chart
    // never reads it, so an event on a long path does not copy its every vertex.
    let preview: Drawing | null | undefined;
    const previewNow = (): Drawing | null => this.#previewNow(input.context);
    return {
      claimed: out.claimed,
      repaint: out.repaint,
      ...(out.scene ? { scene: true } : {}),
      selection: out.selection ?? input.selected,
      hovered: this.#hover?.id ?? null,
      cursor: this.#cursor(input),
      toolFinished: out.toolFinished,
      ...(commands.length > 0 ? { commands } : {}),
      ...(out.textEdit === null ? {} : { textEdit: out.textEdit }),
      ...(out.properties === null ? {} : { properties: out.properties }),
      get preview(): Drawing | null {
        if (preview === undefined) preview = previewNow();
        return preview;
      },
      state: this.state,
    };
  }
}

/** Makes a controller (`CreateToolController`). */
export function createToolController(options: ToolControllerOptions): DrawingController {
  return new DrawingController(options);
}
