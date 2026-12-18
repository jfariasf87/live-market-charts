// The seam between the chart engine and the drawing framework. `@md/chart` cannot import
// `@md/drawings` (the layering runs the other way), so the framework implements this port and the
// app hands it to `createChart`. The engine routes pointer and key input to it and paints its
// layers; the port reads the drawings, the armed tool and the preferences from the frame, keeps its
// gesture state itself, and answers with what changed. It never edits a drawing: what it wants
// done is a command batch the app applies (agent-guides/charts.md, Drawings: the layer never
// mutates drawings).
import type { Drawing, DrawingCommandBatch, DrawingId } from '@md/protocol/drawing';
import type { FrameState } from './frame.ts';
import type { Rect } from './geometry.ts';
import type { ChartKeyEvent, ChartPointerEvent } from './input.ts';
import type { Layer } from './layers.ts';

/**
 * A drawing's text to be typed where it sits: a click on its text or its "Add text", or a
 * text-first tool just placed (drawing-tools.md, Text on lines, edited in place). The app shows an
 * editor over `box`. When the edit ends with text it sends a `retext`, or for a new drawing a
 * `create` with the text, through the same path as `drawingCommands`; a new drawing left without
 * text is not made. Escape drops the edit and changes nothing.
 */
export interface TextEditRequest {
  readonly drawing: Drawing;
  /** Not in the set yet: a text-first tool's drawing waiting for its text. */
  readonly isNew: boolean;
  /** Where the text goes, in CSS pixels. */
  readonly box: Rect;
}

/** What the drawing layer made of one event. */
export interface DrawingResponse {
  /**
   * The layer takes this input. For a `down`, the gesture is the layer's to its `up` or `cancel`:
   * the chart neither pans nor zooms with it and shows no values tooltip for it
   * (chart-navigation.md, Gestures: drawings claim drags first). For a key, the key is spent.
   */
  readonly claimed: boolean;
  /**
   * What it paints over the chart looks different (a draft moved, a handle followed the pointer):
   * the overlay canvas is painted again.
   */
  readonly repaint: boolean;
  /**
   * The drawings painted with the chart look different too: an edit began or ended (the drawings
   * it moves leave the scene for the overlay, or come back), or the Eraser marked one. The scene
   * canvas is painted again. Absent is `false`, so a drag repaints only the overlay.
   */
  readonly scene?: boolean;
  /** The selection after the event, its own drawings only. */
  readonly selection: readonly DrawingId[];
  /** The drawing under the pointer after the event. */
  readonly hovered: DrawingId | null;
  /** A CSS cursor the layer chose (`'move'`, `'grab'`, `'not-allowed'`); `null` is the mode's. */
  readonly cursor: string | null;
  /** The armed tool finished a drawing and Keep drawing is off: the tool goes down. */
  readonly toolFinished: boolean;
  /** One user action: one undo step. */
  readonly commands?: DrawingCommandBatch;
  readonly textEdit?: TextEditRequest;
  /** A double-click, or Enter, on a drawing: open its properties. */
  readonly properties?: DrawingId;
}

/**
 * The drawing framework, as one chart's engine sees it.
 *
 * Routing:
 * - Pointer: every primary-pointer event over the price chart's plot while the chart runs no
 *   gesture of its own (hover moves included, secondary presses too: a right-click finishes a
 *   path), and every event of a gesture the port claimed, wherever it goes, to its `up` or
 *   `cancel`. A press the port did not claim stays the chart's, but when it ends as a click (no
 *   drag, no long press) its `up` is the port's too: a click on empty plot clears the selection,
 *   a click on a locked drawing selects it. A `leave` when the pointer leaves the plot. Nothing
 *   while Zoom In is armed: the plot's drags are the zoom's then.
 * - Keys: every key the chart is handed, first; a key it claims goes no further.
 * - Context menu: a secondary press the port did not claim opens the chart's menu, whose target is
 *   the drawing `hitTest` finds there, if any.
 * - `abandon`: the market changed, the tool was switched, the window lost focus, the chart went
 *   unseen. The gesture in progress is dropped without a command, so it is never an undo step.
 */
export interface DrawingPort {
  /**
   * What it paints: the drawings (`LAYERS.drawings`), their axis tags (`LAYERS.drawingTags`), and
   * on the overlay the draft, the edit and the handles (`LAYERS.drawingEdit`).
   */
  readonly layers: readonly Layer[];
  pointer(event: ChartPointerEvent, frame: FrameState): DrawingResponse;
  key(event: ChartKeyEvent, frame: FrameState): DrawingResponse;
  /** The drawing selection would pick at the event's point, by the same test. */
  hitTest(event: ChartPointerEvent, frame: FrameState): DrawingId | null;
  abandon(): void;
}
