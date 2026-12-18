// The per-bar hook the spike puts around a transpiled script, as the adapter will (docs/pine-ts.md
// §h, §i): PineTS runs `runPretranspiled(wrapped)` and calls `wrapped(ctx)` once per bar, so the
// hook sees each bar start and end. Here it keeps the `ctx.params` restore point PineTS's own
// `updateTail` snapshot leaves out, and classifies a script as safe or unsafe for `updateTail`.
import type { Context, Indicator, PineTS } from 'pinets';

/** A transpiled script function: PineTS awaits it once per bar with the bar's context. */
type BarFunction = (ctx: Context) => unknown;

/** The restore point of one `ctx.params` array: its length and last value before the last bar. */
interface ParamPoint {
  readonly length: number;
  readonly last: unknown;
}

const PARAM_POINTS = new WeakMap<Context, Map<string, ParamPoint>>();

function paramsOf(ctx: Context): Record<string, unknown> {
  return (ctx as unknown as { params: Record<string, unknown> }).params;
}

/** Records every `ctx.params` array as it stands before the last bar runs. */
function keepParams(ctx: Context): void {
  const points = new Map<string, ParamPoint>();
  for (const [name, value] of Object.entries(paramsOf(ctx))) {
    if (Array.isArray(value)) points.set(name, { length: value.length, last: value.at(-1) });
  }
  PARAM_POINTS.set(ctx, points);
}

/** Puts `ctx.params` back to the restore point `keepParams` recorded; arrays made since go. */
function restoreParams(ctx: Context): void {
  const points = PARAM_POINTS.get(ctx);
  if (points === undefined) return;
  const params = paramsOf(ctx);
  for (const [name, value] of Object.entries(params)) {
    if (!Array.isArray(value)) continue;
    const point = points.get(name);
    if (point === undefined) {
      delete params[name];
      continue;
    }
    value.length = point.length;
    if (point.length > 0) value[point.length - 1] = point.last;
  }
}

/** `script`'s transpiled function wrapped so the hook runs at each bar's start. */
export async function hooked(script: Indicator): Promise<BarFunction> {
  await script.resolveImports(null);
  const prepared = script.prepare();
  const inner = prepared.fn as BarFunction & { _pineVersion?: unknown; _ltfSlices?: unknown };
  const wrapped = (ctx: Context): unknown => {
    if (ctx.idx === ctx.length - 1) keepParams(ctx);
    return inner(ctx);
  };
  Object.assign(wrapped, { _pineVersion: inner._pineVersion, _ltfSlices: inner._ltfSlices });
  return wrapped;
}

/**
 * What a `var` slot holds: a plain value (number, bool, string, colour, na), a drawing (it has
 * PineTS's `_createdAtBar`), or any other object: an array, map, matrix, UDT value or chart point.
 */
export type SlotKind = 'value' | 'drawing' | 'collection';

function kindOf(value: unknown): SlotKind {
  if (value === null || typeof value !== 'object') return 'value';
  return '_createdAtBar' in value ? 'drawing' : 'collection';
}

interface Slots {
  readonly var?: Record<string, unknown>;
}

function seriesValue(slot: unknown): unknown {
  const data = (slot as { data?: unknown[] } | null)?.data;
  return Array.isArray(data) ? data.at(-1) : slot;
}

/** The kinds of value the `var` and `varip` slots of `ctx` (and its functions' contexts) hold. */
export function varKinds(ctx: Context): Set<SlotKind> {
  const containers: Slots[] = [ctx as unknown as Slots];
  const local = (ctx as unknown as { lctx?: Map<string, Slots> }).lctx;
  if (local !== undefined) containers.push(...local.values());
  const kinds = new Set<SlotKind>();
  for (const container of containers) {
    for (const slot of Object.values(container.var ?? {})) kinds.add(kindOf(seriesValue(slot)));
  }
  return kinds;
}

/**
 * Whether `updateTail` can bring `ctx` to a tick's result: no `var` or `varip` slot holds a
 * collection, which a re-run bar changes in place where PineTS's restore point does not reach.
 */
export function tailSafe(ctx: Context): boolean {
  return !varKinds(ctx).has('collection');
}

/** One live tick the way the adapter brings it in: plots cut, params restored, `updateTail`. */
export async function tail(pine: PineTS, ctx: Context, from: number): Promise<void> {
  for (const [key, plot] of Object.entries(ctx.plots as Record<string, { data: unknown[] }>)) {
    if (key.startsWith('__')) continue;
    if (plot.data.length > from) plot.data.length = from;
  }
  restoreParams(ctx);
  await pine.updateTail(ctx);
}
