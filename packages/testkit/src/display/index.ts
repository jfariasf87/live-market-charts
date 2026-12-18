// @md/testkit/display: display lists (what `@md/chart/api`'s `RecordingContext` records a painter
// doing) made ready for a snapshot. The entries are typed by their shape, since the testkit sits
// below the chart: `RecordingContext.displayList()` passes as it is.

/** A display-list entry: a property set (`op: 'set'`, `prop`, `value`) or a call (`op`, `args`). */
export interface DisplayEntry {
  readonly op: string;
  readonly prop?: string;
  readonly value?: unknown;
  readonly args?: readonly unknown[];
}

/** What `normalizeDisplayList` takes out or changes. */
export interface NormalizeOptions {
  /** Drop `measureText` calls: they ask, they draw nothing. Default `true`. */
  readonly dropMeasureText?: boolean;
  /**
   * Drop a property set that leaves the value in force (the same colour set twice, the default
   * line width set), following `save` and `restore`. Default `true`.
   */
  readonly dropRedundantSets?: boolean;
  /**
   * Round every number to this many decimals, for snapshots that should not move with sub-pixel
   * changes. Default: as recorded (to 1e-3).
   */
  readonly decimals?: number;
}

/** A fresh canvas's properties, as `RecordingContext` starts. */
const CANVAS_DEFAULTS: Readonly<Record<string, unknown>> = {
  globalAlpha: 1,
  fillStyle: '#000000',
  strokeStyle: '#000000',
  lineWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  miterLimit: 10,
  lineDashOffset: 0,
  font: '10px sans-serif',
  textAlign: 'start',
  textBaseline: 'alphabetic',
};

function rounded(value: unknown, decimals: number): unknown {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return value;
    const factor = 10 ** decimals;
    const result = Math.round(value * factor) / factor;
    return result === 0 ? 0 : result;
  }
  if (Array.isArray(value)) return value.map((item) => rounded(item, decimals));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, rounded(item, decimals)]),
    );
  }
  return value;
}

/** Whether two recorded values are the same: equal JSON, as a display list is JSON. */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * `list` with what cannot change a picture taken out, so a snapshot fails only when the painting
 * does. A set the browser ignores (a width of 0) still counts as setting the value here.
 */
export function normalizeDisplayList(
  list: readonly DisplayEntry[],
  options: NormalizeOptions = {},
): DisplayEntry[] {
  const dropMeasureText = options.dropMeasureText ?? true;
  const dropRedundantSets = options.dropRedundantSets ?? true;
  const saved: Record<string, unknown>[] = [];
  let state: Record<string, unknown> = { ...CANVAS_DEFAULTS };
  const kept: DisplayEntry[] = [];
  for (const entry of list) {
    if (entry.op === 'measureText' && dropMeasureText) continue;
    if (entry.op === 'save') saved.push(state);
    if (entry.op === 'restore') state = saved.pop() ?? state;
    if (entry.op === 'set' && entry.prop !== undefined) {
      if (dropRedundantSets && same(state[entry.prop], entry.value)) continue;
      state = { ...state, [entry.prop]: entry.value };
    }
    kept.push(entry);
  }
  const decimals = options.decimals;
  if (decimals === undefined) return kept;
  return kept.map((entry) => ({
    ...entry,
    ...(entry.value === undefined ? {} : { value: rounded(entry.value, decimals) }),
    ...(entry.args === undefined ? {} : { args: entry.args.map((arg) => rounded(arg, decimals)) }),
  }));
}

/**
 * `list` as text, one entry a line (`fillStyle = "#26a69a"`, `fillRect(0, 0, 10, 4.5)`), for an
 * inline snapshot a reviewer can read.
 */
export function displayListText(list: readonly DisplayEntry[]): string {
  return list
    .map((entry) =>
      entry.op === 'set'
        ? `${entry.prop ?? '?'} = ${JSON.stringify(entry.value)}`
        : `${entry.op}(${(entry.args ?? []).map((arg) => JSON.stringify(arg)).join(', ')})`,
    )
    .join('\n');
}
