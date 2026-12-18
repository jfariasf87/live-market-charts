// The drawing controller's contract: one state machine for every tool, fed the chart's pointer and
// key events, answering with commands and a preview. It never edits a drawing: what it wants done
// is a `DrawingCommandBatch` the app applies through its undo stack, and what it shows meanwhile
// is a preview (agent-guides/charts.md, Drawings: the layer never mutates drawings).
import type { ChartKeyEvent, ChartPointerEvent, CursorCaps, DrawingResponse } from '@md/chart/api';
import type { Timeframe } from '@md/protocol/base';
import type {
  Drawing,
  DrawingId,
  DrawingStyle,
  RULER_TOOL_ID,
  StoredDrawing,
  V1DrawingToolId,
} from '@md/protocol/drawing';
import type { ToolContext } from './context.ts';
import type { ToolRegistry } from './spec.ts';

/**
 * Where the controller is:
 *
 * - `idle`: nothing in progress; hover and selection only (a finished ruler may still show).
 * - `placing`: a draft of the armed tool, its placed anchors and the one following the pointer;
 *   the ruler being stretched too.
 * - `editing`: a drag moving or reshaping the selection, every drawing it touches together.
 * - `erasing`: the Eraser's sweep, marking what the pointer passes over until it lets go.
 */
export const CONTROLLER_STATES = ['idle', 'placing', 'editing', 'erasing'] as const;
export type ControllerState = (typeof CONTROLLER_STATES)[number];

/** Everything an event is handled against besides the event. */
export interface ControllerInput {
  /** The market's set, bottom first, rows a newer version wrote included (an index counts them). */
  readonly drawings: readonly StoredDrawing[];
  readonly selected: readonly DrawingId[];
  /**
   * The armed tool: a drawing tool, or the ruler, which measures and keeps nothing (no drawing, no
   * command); `null` when none is (the cursor is in force).
   */
  readonly armed: V1DrawingToolId | typeof RULER_TOOL_ID | null;
  /** Stay on the tool after a drawing; off, `toolFinished` puts it down. */
  readonly keepDrawing: boolean;
  /** The cursor's row: the Eraser erases, Demonstration leaves the drawings out of reach. */
  readonly cursor: CursorCaps;
  /** The chart's timeframe: a drawing hidden on it is neither drawn nor picked. */
  readonly timeframe: Timeframe | null;
  readonly context: ToolContext;
}

/** What the controller made of one event: the port's response, and the preview. */
export interface ControllerStep extends DrawingResponse {
  /**
   * The drawing being placed or edited as it would be committed now (a draft's rubber-band
   * anchor included), or a drawing the Eraser has marked; `null` when there is none.
   */
  readonly preview: Drawing | null;
  readonly state: ControllerState;
}

/**
 * One chart's controller. A press and release within 2 px makes no shape; only the primary
 * pointer draws; Escape, `abandon`, a tool switch or a lost window drops a draft with no command,
 * so a cancelled drawing is never an undo step (drawing-tools.md, Interaction).
 */
export interface ToolController {
  readonly state: ControllerState;
  pointer(event: ChartPointerEvent, input: ControllerInput): ControllerStep;
  key(event: ChartKeyEvent, input: ControllerInput): ControllerStep;
  /**
   * The drawing a press at `point` picks, by the same test selection and the Eraser use; `null`
   * on none, and under a cursor that leaves the drawings alone (the context menu is the chart's).
   */
  hitTest(
    point: { readonly x: number; readonly y: number },
    input: ControllerInput,
  ): DrawingId | null;
  /** Drops whatever is in progress, with no command. */
  abandon(): void;
  /** The current preview, as the last step gave it. */
  preview(): Drawing | null;
}

/** What a controller is made with. */
export interface ToolControllerOptions {
  readonly tools: ToolRegistry;
  /** A new drawing's id: random in the app, a counter in tests. */
  readonly newId: () => DrawingId;
  /**
   * The style a new drawing of `tool` starts with: the user's saved default for it. Absent: core's
   * default for the tool (`defaultSparseStyle`).
   */
  readonly styleFor?: (tool: V1DrawingToolId) => DrawingStyle;
}

/** Makes a controller. The framework's implementation is `@md/drawings/framework`'s. */
export type CreateToolController = (options: ToolControllerOptions) => ToolController;
