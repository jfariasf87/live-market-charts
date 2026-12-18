// Ported from DegenView the tool hooks of src/ui/drawing/layer/{mod,shape,edit}.rs
// (GPL-3.0-only).
// A tool is one row: the hooks that project, pick, edit and paint its drawings. What a tool is
// (its label, group, placement, capabilities and default style) is core's table
// (`@md/core/drawing/style`: `toolSpec`, `toolCaps`, `defaultSparseStyle`), the one definition the
// toolbar, the dialogs and the framework all read. The framework holds the rows and runs every tool
// through the same code, so nothing branches on the tool for pointer handling
// (agent-guides/charts.md, Drawings).
import type { CssColor, Ctx2D, Point, Rect } from '@md/chart/api';
import type { Placement } from '@md/core/drawing/style';
import type { Anchor, Drawing, V1DrawingToolId } from '@md/protocol/drawing';
import type { ToolContext } from './context.ts';
import type { DrawingPart, Handle } from './hit.ts';

/**
 * How a tool's anchors are placed: core's row (`toolSpec(id).placement`, drawing-tools.md,
 * Interaction), restated nowhere else.
 *
 * - `freehand`: press, drag, release; every sampled position is a point. A click leaves a dot.
 * - `single`: one click.
 * - `points`: exactly `count` points. A drag places the first two, clicks place the rest;
 *   click-click works too.
 * - `open`: any number of vertices, a click each; a double-click, Enter, Escape (two vertices or
 *   more) or a right-click finishes, Backspace takes the last one back. `closable`: a click near
 *   the first vertex closes the shape.
 */
export type { Placement };

/** How a drawing is painted this frame, besides what it is. */
export interface PaintState {
  /**
   * The one drawing selected: statistics shown only while selected appear, a line's "Add text"
   * shows. The framework draws its handles.
   */
  readonly selected: boolean;
  /**
   * Under the pointer, or selected with others: drawn with a halo (`Emphasis::halo`, see
   * `paintHalo` in `@md/drawings/framework`). A tool draws the halo when either flag is set.
   */
  readonly hovered: boolean;
  /** The controller's preview of a drawing being placed or edited, not the stored one. */
  readonly preview: boolean;
}

/** A part of a placed drawing being dragged, for a tool's own edit rule. */
export interface EditDrag {
  readonly part: DrawingPart;
  /** Where the press was and where the pointer is now, in CSS pixels. */
  readonly press: Point;
  readonly pointer: Point;
}

/**
 * A tag a drawing puts on an axis (a horizontal line's price, a vertical line's time), painted by
 * the framework on `LAYERS.drawingTags` in the axis' own words (`FrameFormat.tag`, `.time`).
 */
export interface DrawingTag {
  readonly axis: 'price' | 'time';
  /** A real price on the price axis, a time in milliseconds on the time axis. */
  readonly value: number;
  /** The tag's fill: the drawing's colour. */
  readonly color: CssColor;
}

/**
 * One tool's hooks (`shape::shape`, `Screen`, `edit::edited`). `G` is what the tool projects a
 * drawing to for one frame (its screen shape); the framework keeps it while the projection, the
 * theme and the drawing stay the same, and hands it back to the other hooks. Every hook is pure: it
 * reads the drawing and the context and never changes either.
 */
export interface ToolSpec<G = unknown> {
  readonly id: V1DrawingToolId;
  /**
   * The anchors a new drawing is made with from the points the user placed, in placement order;
   * `null` when they make no shape. Absent: the points themselves. A long position placed by one
   * click sizes its target and stop here, from the view. The preview of a draft goes through it
   * too, so what is shown is what will be made.
   */
  anchorsFor?(placed: readonly Anchor[], ctx: ToolContext): readonly Anchor[] | null;
  /**
   * Where the next point goes with the pointer at `pointer`, `placed` being the points placed so
   * far in pixels: Shift holds a box square or a line to a multiple of 45 degrees (`constrained`,
   * with `constrainedCorner` and `snapAngle` from `@md/core/drawing/geometry`). Absent: the
   * pointer.
   */
  constrain?(placed: readonly Point[], pointer: Point, shift: boolean): Point;
  /**
   * The drawing's screen shape this frame (`shape::shape`), or `null` when its anchors make no
   * shape. A shape off the plot is still a shape: painting clips it.
   */
  geometry(drawing: Drawing, ctx: ToolContext): G | null;
  /**
   * Whether a press at `point` is on the drawing's body (`Screen::hits_body`): within
   * `tolerance` of a stroke (`strokeTolerance`), or inside a filled region.
   */
  hitTest(geometry: G, point: Point, tolerance: number): boolean;
  /** The handles a selected drawing shows, each the part a drag on it edits. */
  handles(geometry: G): readonly Handle[];
  /**
   * The drawing's extent on screen (`Screen::bounds`): a drawing wholly off the plot is not
   * painted, and a selected locked one, or a freehand stroke with no handles, is outlined by it.
   */
  bounds(geometry: G): Rect | null;
  /**
   * Paints the drawing with `geometry`, clipped by the framework to the plot. It leaves the
   * context as it found it.
   */
  paint(ctx: Ctx2D, geometry: G, drawing: Drawing, state: PaintState, tool: ToolContext): void;
  /** Where its text goes, for the editor in place; absent or `null` for a tool without one. */
  textBox?(geometry: G): Rect | null;
  /** The tags it puts on the axes; absent is none. */
  tags?(geometry: G, drawing: Drawing): readonly DrawingTag[];
  /**
   * The tool's own rule for a drag, after the framework's: every anchor moved by the pointer's
   * pixel travel for the body, the one anchor for a handle, a box's edges for a box handle. It
   * returns the anchors as they should be (a parallel channel keeps its width,
   * `keep_channel_width`). Core's `constrainAnchors` runs after it. Absent: the framework's.
   */
  edit?(
    original: Drawing,
    anchors: readonly Anchor[],
    drag: EditDrag,
    ctx: ToolContext,
  ): readonly Anchor[];
  /**
   * Its handles show while it is hovered and a press takes them before it is selected, as a trend
   * line's ends do (`hover_handles`). Absent is `false`.
   */
  readonly handlesOnHover?: boolean;
}

/** The rows the framework draws with, one per v1 tool it ships. A tool without one is not drawn. */
export type ToolRegistry = ReadonlyMap<V1DrawingToolId, ToolSpec>;
