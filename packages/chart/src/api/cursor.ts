// Ported from DegenView src/model/cursor/mod.rs (GPL-3.0-only).
// The chart's cursor modes: what the pointer looks like over a plot and which parts of the
// crosshair it carries. A cursor is not a drawing tool: it is the pointer's resting state, kept
// beside the armed tool, and the tab's, never a chart's, a template's or a layout's. Everything a
// mode changes is one row of `cursorCaps`, so painters and gestures read a capability and never
// match on the mode (chart-cursors.md, Design).
import type { Settings } from '@md/protocol/settings';

/** A cursor, spelt as the app's settings store the tab's (`Settings.cursor`). */
export type CursorMode = Required<Settings>['cursor'];

/** The cursors of the cursor menu, in its order (`CursorMode::ALL`). */
export const CURSOR_MODES = [
  'cross',
  'dot',
  'arrow',
  'demonstration',
  'eraser',
] as const satisfies readonly CursorMode[];

/** The cursor a chart starts with. */
export const DEFAULT_CURSOR: CursorMode = 'cross';

/** The cursor menu's labels. There is no Magic cursor and none is planned. */
export const CURSOR_LABELS: Readonly<Record<CursorMode, string>> = {
  cross: 'Cross',
  dot: 'Dot',
  arrow: 'Arrow',
  demonstration: 'Demonstration',
  eraser: 'Eraser',
};

/**
 * How the system pointer looks over the plot when nothing else chose one: the crosshair, the
 * platform arrow, or hidden (the chart paints its own dot).
 */
export const POINTER_SHAPES = ['crosshair', 'arrow', 'hidden'] as const;
export type PointerShape = (typeof POINTER_SHAPES)[number];

/** What the pointer shows over the plot in one mode (`CursorCaps`). */
export interface CursorCaps {
  /** The vertical and horizontal lines through the pointer (the vertical one on through panes). */
  readonly lines: boolean;
  /** The price and time tags the lines carry on the axes. */
  readonly axisTags: boolean;
  /** The box naming the bar under the pointer. */
  readonly readout: boolean;
  readonly pointer: PointerShape;
  /** A drag that starts on the plot moves the chart. Off when the mode uses the drag itself. */
  readonly pans: boolean;
  /** A click picks, moves and edits drawings. */
  readonly editsDrawings: boolean;
  /** A press removes the drawings it passes over. */
  readonly erases: boolean;
  /** A press or drag leaves a mark that fades. */
  readonly highlights: boolean;
  /** Holding the button still shows the values of the bar (while the option is on). */
  readonly valuesOnHold: boolean;
}

const BASE: CursorCaps = {
  lines: false,
  axisTags: false,
  readout: true,
  pointer: 'arrow',
  pans: true,
  editsDrawings: true,
  erases: false,
  highlights: false,
  valuesOnHold: true,
};

const CAPS: Readonly<Record<CursorMode, CursorCaps>> = {
  cross: { ...BASE, lines: true, axisTags: true, pointer: 'crosshair' },
  dot: { ...BASE, axisTags: true, pointer: 'hidden' },
  arrow: BASE,
  demonstration: {
    ...BASE,
    readout: false,
    pans: false,
    editsDrawings: false,
    highlights: true,
    valuesOnHold: false,
  },
  eraser: {
    ...BASE,
    readout: false,
    pointer: 'crosshair',
    pans: false,
    editsDrawings: false,
    erases: true,
    valuesOnHold: false,
  },
};

/** What `mode` shows and does (`CursorMode::caps`). */
export function cursorCaps(mode: CursorMode): CursorCaps {
  return CAPS[mode];
}

/**
 * Whether the choice is remembered across launches (`CursorMode::persists`). Demonstration and
 * the Eraser are modes of the moment: a restart never opens in a mode that marks or deletes.
 */
export function cursorPersists(mode: CursorMode): boolean {
  return mode === 'cross' || mode === 'dot' || mode === 'arrow';
}

/** The cursor to rest on when `mode` is put down: itself when it persists, else the cross. */
export function restingCursor(mode: CursorMode): CursorMode {
  return cursorPersists(mode) ? mode : DEFAULT_CURSOR;
}
