// Stable per-instance drawing ids for PineTS (`docs/pine-ts.md` §4.e "The drawing-id rule").
// PineTS's own ids come from a module-wide counter and change on every run; we number each drawing
// deterministically as `bar * 2^20 + k` from the bar it was created on and its order among the
// drawings of its kind that bar ends with (and those deleted on a later bar keep theirs), so
// re-runs and `updateTail` ticks emit identical ids.
import type { Context } from 'pinets';

/** The six Pine drawing object kinds numbered by this module. */
export const DRAWING_ID_KINDS = ['label', 'line', 'box', 'linefill', 'polyline', 'table'] as const;

export type DrawingIdKind = (typeof DRAWING_ID_KINDS)[number];

/** Multiplier separating bar index from per-bar creation index (`2^20`). */
export const DRAWING_ID_BAR_STRIDE = 2 ** 20;

/** Maximum drawings of one kind allowed on a single bar before PINE5101 halts the run. */
export const MAX_DRAWINGS_PER_BAR = 1_048_575;

const TOO_MANY_DRAWINGS_MESSAGE =
  'The script made more than 1,048,575 drawings of one kind on one bar.';

/** Fault returned by `endBar` when a bar creates more than `MAX_DRAWINGS_PER_BAR` drawings of one kind. */
export interface DrawingIdFault {
  readonly kind: 'too_many_drawings';
  readonly code: 'PINE5101';
  readonly message: string;
}

/** Result of `endBar`: either all new drawings on the bar were numbered, or PINE5101 was hit. */
export type EndBarResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly fault: DrawingIdFault };

/** Per-instance drawing id state; replaced on a full run and kept across `updateTail` ticks. */
export interface DrawingIdState {
  readonly ids: Readonly<Record<DrawingIdKind, Map<number, number>>>;
  readonly made: Readonly<Record<DrawingIdKind, Map<number, number>>>;
  /** The PineTS ids numbered on each bar, by kind, so a bar that runs again forgets only its own. */
  readonly assigned: Readonly<Record<DrawingIdKind, Map<number, number[]>>>;
}

// MARK: Private PineTS context reads (kept in one place per file)

interface RawDrawingRecord {
  readonly id?: unknown;
  readonly _createdAtBar?: unknown;
}

interface RawDrawingHelper {
  readonly _labels?: unknown;
  readonly _lines?: unknown;
  readonly _boxes?: unknown;
  readonly _linefills?: unknown;
  readonly _polylines?: unknown;
  readonly _tables?: unknown;
}

interface RawContextHelpers {
  readonly idx?: unknown;
  readonly _drawingHelpers?: unknown;
}

const HELPER_LIST_SPECS: readonly (readonly [
  prop: keyof RawDrawingHelper,
  kind: DrawingIdKind,
  checkCreatedAtBar: boolean,
])[] = [
  ['_labels', 'label', true],
  ['_lines', 'line', true],
  ['_boxes', 'box', true],
  ['_linefills', 'linefill', true],
  ['_polylines', 'polyline', true],
  ['_tables', 'table', false],
];

/**
 * A helper's drawings of one kind: PineTS 0.14.0 keeps lines, labels, boxes, linefills and
 * polylines in a store, tables in an array.
 */
interface RawDrawingStore {
  readonly values: () => unknown;
}

/**
 * The drawings a helper holds in `list`, in the order they were made, `null` when it holds none.
 * A drawing deleted (or pushed out by `max_*_count`) is gone from the store.
 */
function drawingList(list: unknown): readonly unknown[] | null {
  if (Array.isArray(list)) return list;
  if (list === null || typeof list !== 'object') return null;
  const values = (list as Partial<RawDrawingStore>).values;
  if (typeof values !== 'function') return null;
  const read = values.call(list);
  return Array.isArray(read) ? read : null;
}

function readContextHelpers(ctx: Context): {
  readonly barIndex: number;
  readonly helpers: readonly RawDrawingHelper[];
} {
  const raw = ctx as unknown as RawContextHelpers;
  const barIndex =
    typeof raw.idx === 'number' && Number.isSafeInteger(raw.idx) && raw.idx >= 0 ? raw.idx : 0;
  const helpers = Array.isArray(raw._drawingHelpers)
    ? (raw._drawingHelpers as readonly RawDrawingHelper[])
    : [];
  return { barIndex, helpers };
}

// MARK: Public API

/** Creates a fresh drawing-id state for a new full run. */
export function createDrawingIds(): DrawingIdState {
  return {
    ids: {
      label: new Map(),
      line: new Map(),
      box: new Map(),
      linefill: new Map(),
      polyline: new Map(),
      table: new Map(),
    },
    made: {
      label: new Map(),
      line: new Map(),
      box: new Map(),
      linefill: new Map(),
      polyline: new Map(),
      table: new Map(),
    },
    assigned: {
      label: new Map(),
      line: new Map(),
      box: new Map(),
      linefill: new Map(),
      polyline: new Map(),
      table: new Map(),
    },
  };
}

/**
 * Called at the start of each main-context bar. Resets that bar's per-kind counters and forgets the
 * ids numbered on `barIndex` before, so re-running a forming bar (`updateTail`) re-numbers its
 * drawings identically without leaking rolled-back PineTS ids.
 */
export function beginBar(state: DrawingIdState, barIndex: number): void {
  for (const kind of DRAWING_ID_KINDS) {
    state.made[kind].set(barIndex, 0);
    const assigned = state.assigned[kind].get(barIndex);
    if (assigned === undefined) continue;
    const idMap = state.ids[kind];
    for (const pinetsId of assigned) idMap.delete(pinetsId);
    state.assigned[kind].delete(barIndex);
  }
}

/**
 * The objects of `list` that may be new on `barIndex`. PineTS appends a drawing to its list when it
 * makes it, so the ones made on this bar are the list's tail: reading only that keeps a run over a
 * long history linear in the drawings made. Tables carry no `_createdAtBar` (they are numbered on
 * the bar first seen) and are few, so their whole list is read.
 */
function candidates(
  list: readonly unknown[],
  barIndex: number,
  checkCreatedAtBar: boolean,
): readonly unknown[] {
  if (!checkCreatedAtBar) return list;
  let start = list.length;
  while (start > 0) {
    const entry = list[start - 1] as RawDrawingRecord | null | undefined;
    if (entry === null || typeof entry !== 'object' || entry._createdAtBar !== barIndex) break;
    start -= 1;
  }
  return list.slice(start);
}

/**
 * Called at the end of each main-context bar. Walks `ctx._drawingHelpers` in order and assigns
 * `bar * 2^20 + k` to every newly seen object a helper holds at the bar's end (PineTS 0.14.0 drops
 * a drawing from its store when it is deleted, a table when its plot is next synced). Returns a
 * `PINE5101` fault
 * if any kind exceeds `MAX_DRAWINGS_PER_BAR` creations on this bar.
 */
export function endBar(state: DrawingIdState, ctx: Context): EndBarResult {
  const { barIndex, helpers } = readContextHelpers(ctx);
  const barBase = barIndex * DRAWING_ID_BAR_STRIDE;

  for (const helper of helpers) {
    if (helper === null || typeof helper !== 'object') continue;
    for (const [prop, kind, checkCreatedAtBar] of HELPER_LIST_SPECS) {
      const list = drawingList(helper[prop]);
      if (list === null) continue;

      const idMap = state.ids[kind];
      const madeMap = state.made[kind];
      let made = madeMap.get(barIndex) ?? 0;

      const assigned = state.assigned[kind];
      for (const entry of candidates(list, barIndex, checkCreatedAtBar)) {
        if (entry === null || typeof entry !== 'object') continue;
        const record = entry as RawDrawingRecord;
        if (typeof record.id !== 'number' || !Number.isFinite(record.id)) continue;
        if (idMap.has(record.id)) continue;

        if (made >= MAX_DRAWINGS_PER_BAR) {
          madeMap.set(barIndex, made);
          return {
            ok: false,
            fault: {
              kind: 'too_many_drawings',
              code: 'PINE5101',
              message: TOO_MANY_DRAWINGS_MESSAGE,
            },
          };
        }

        idMap.set(record.id, barBase + made);
        const onBar = assigned.get(barIndex);
        if (onBar === undefined) assigned.set(barIndex, [record.id]);
        else onBar.push(record.id);
        made += 1;
      }

      madeMap.set(barIndex, made);
    }
  }

  return { ok: true };
}

/** Looks up the stable protocol drawing id assigned to PineTS's `pinetsId`, or `null` if unknown. */
export function drawingId(
  state: DrawingIdState,
  kind: DrawingIdKind,
  pinetsId: number,
): number | null {
  return state.ids[kind].get(pinetsId) ?? null;
}
