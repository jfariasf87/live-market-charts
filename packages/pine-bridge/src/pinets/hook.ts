// The per-bar hook (docs/pine-ts.md §3, §4.h.3 to §4.h.5). PineTS's runner calls it before and
// after the script runs on each bar of the main context (`setBarHook`, which our PineTS fork adds:
// docs/pinets-upstream.md, row U7). It installs the bar state, `timenow`, the chart and silent
// logs on a context's first bar, keeps the restore point `updateTail` needs, and gives drawings
// their stable ids. PineTS runs only its own compiled script; the hook is never part of it.
import type { ChartKind, ChartTheme } from '@md/protocol/pine';
import type { Context } from 'pinets';
import { beginBar, type DrawingIdFault, type DrawingIdState, endBar } from './ids.ts';
import { styleHex } from './style.ts';

/**
 * What `PineTS.setBarHook` takes. PineTS's declarations do not reach TypeScript (`nodenext`), so
 * the shape is written here.
 */
export interface BarHook {
  readonly beforeBar: (ctx: Context) => void;
  readonly afterBar: (ctx: Context) => void;
}

/** A bar that made more drawings of one kind than an id can number (§4.e, PINE5101). */
export class DrawingLimitExceeded extends Error {
  readonly fault: DrawingIdFault;

  constructor(fault: DrawingIdFault) {
    super(fault.message);
    this.name = 'DrawingLimitExceeded';
    this.fault = fault;
  }
}

/**
 * What the hook reads, per instance. The engine sets the run's fields before each run; the hook
 * fills in `lastMain` and the restore points as bars go by.
 */
export interface HookState {
  /** The run's clock: `timenow`, and when a realtime bar counts as confirmed. */
  nowMs: number;
  /** §4.f's `R`: open times of the bars run as realtime since the last rebuild. */
  realtime: ReadonlySet<number>;
  /** §4.f's `seen`: open times of the bars this update runs again that ran live before. */
  seen: ReadonlySet<number>;
  /** The drawing ids of the instance (§4.e). */
  ids: DrawingIdState;
  /** The last main context a bar started on: a failed run's output is made from it (§4.i). */
  lastMain: Context | null;
  readonly theme: ChartTheme;
  readonly chart: ChartKind;
}

/**
 * Sets the run's fields before a run, and forgets the context the last run ended on and where its
 * first realtime bar was.
 */
export function beginRun(
  state: HookState,
  run: Pick<HookState, 'nowMs' | 'realtime' | 'seen'>,
): void {
  state.nowMs = run.nowMs;
  state.realtime = run.realtime;
  state.seen = run.seen;
  state.lastMain = null;
  FIRST_REALTIME.delete(state);
}

/** The restore point of one `ctx.params` array: its length and last item before the last bar. */
interface ParamPoint {
  readonly length: number;
  readonly last: unknown;
}

const PARAM_POINTS = new WeakMap<Context, Map<string, ParamPoint>>();
const INSTALLED = new WeakSet<Context>();

/** Where a context's first realtime bar is, and the bars and realtime set it was found in. */
interface FirstRealtime {
  readonly bars: readonly unknown[];
  readonly length: number;
  readonly realtime: ReadonlySet<number>;
  readonly index: number | null;
}

/** The first realtime bar of each context of a run, by instance; `beginRun` forgets them. */
const FIRST_REALTIME = new WeakMap<HookState, WeakMap<Context, FirstRealtime>>();

// MARK: Private PineTS reads, kept here

interface PrivateContext {
  readonly params: Record<string, unknown>;
  readonly marketData: readonly { readonly openTime: number; readonly closeTime: number }[];
  readonly var?: Record<string, unknown>;
  readonly lctx?: Map<string, { readonly var?: Record<string, unknown> }>;
}

function privateOf(ctx: Context): PrivateContext {
  return ctx as unknown as PrivateContext;
}

/** `chart.is_*` (§4.h.4): which getter is true for each of the protocol's chart kinds. */
const CHART_GETTERS: Readonly<Record<string, ChartKind>> = {
  is_standard: 'standard',
  is_heikinashi: 'heikin_ashi',
  is_renko: 'renko',
  is_kagi: 'kagi',
  is_linebreak: 'line_break',
  is_pnf: 'point_and_figure',
  is_range: 'range',
};

function getter(target: object, name: string, get: () => unknown): void {
  Object.defineProperty(target, name, { get, configurable: true, enumerable: true });
}

function noop(): void {}

/**
 * The index of the first bar in `R`, the bar `islastconfirmedhistory` sits before. Found once per
 * run and context, and again only when the context's bars or the realtime set change: a script
 * reading it on every bar would otherwise scan the history on every bar (the chart accuracy
 * review's R6).
 */
function firstRealtimeIndex(ctx: Context, state: HookState): number | null {
  const bars = privateOf(ctx).marketData;
  const realtime = state.realtime;
  let known = FIRST_REALTIME.get(state);
  const cached = known?.get(ctx);
  if (
    cached !== undefined &&
    cached.bars === bars &&
    cached.length === bars.length &&
    cached.realtime === realtime
  ) {
    return cached.index;
  }
  let index: number | null = null;
  if (realtime.size > 0) {
    for (let i = 0; i < bars.length; i += 1) {
      const bar = bars[i];
      if (bar !== undefined && realtime.has(bar.openTime)) {
        index = i;
        break;
      }
    }
  }
  if (known === undefined) {
    known = new WeakMap();
    FIRST_REALTIME.set(state, known);
  }
  known.set(ctx, { bars, length: bars.length, realtime, index });
  return index;
}

/** The bar state of §4.f's table, read from `state` as each bar runs. */
function barState(ctx: Context, state: HookState): object {
  const bar = () => privateOf(ctx).marketData[ctx.idx];
  const isRealtime = (): boolean => {
    const current = bar();
    return current !== undefined && state.realtime.has(current.openTime);
  };
  const isLast = (): boolean => ctx.idx === ctx.length - 1;
  const barstate = { setLive: noop };
  getter(barstate, 'isfirst', () => ctx.idx === 0);
  getter(barstate, 'islast', isLast);
  getter(barstate, 'isrealtime', isRealtime);
  getter(barstate, 'ishistory', () => !isRealtime());
  getter(barstate, 'isconfirmed', () => {
    const current = bar();
    return !isRealtime() || (current !== undefined && current.closeTime <= state.nowMs);
  });
  getter(barstate, 'isnew', () => {
    const current = bar();
    return current === undefined || !state.seen.has(current.openTime);
  });
  getter(barstate, 'islastconfirmedhistory', () => {
    if (isRealtime()) return false;
    const first = firstRealtimeIndex(ctx, state);
    return first === null ? isLast() : ctx.idx === first - 1;
  });
  return barstate;
}

/** §4.h.4: what a main context gets on its first bar. */
function install(ctx: Context, state: HookState): void {
  const pine = ctx.pine;
  pine.barstate = barState(ctx, state);
  getter(pine, 'timenow', () => state.nowMs);
  const chart = pine.chart as object;
  getter(chart, 'bg_color', () => `#${styleHex(state.theme.background)}`);
  getter(chart, 'fg_color', () => `#${styleHex(state.theme.foreground)}`);
  for (const [name, kind] of Object.entries(CHART_GETTERS)) {
    getter(chart, name, () => state.chart === kind);
  }
  // `logs` is `null` in every answer, so a script's `log.*` calls go nowhere.
  const log = pine.log as Record<string, unknown>;
  log.info = noop;
  log.warning = noop;
  log.error = noop;
}

/** Records every `ctx.params` array as it stands before the last bar runs. */
function keepParams(ctx: Context): void {
  const points = new Map<string, ParamPoint>();
  for (const [name, value] of Object.entries(privateOf(ctx).params)) {
    if (Array.isArray(value)) points.set(name, { length: value.length, last: value.at(-1) });
  }
  PARAM_POINTS.set(ctx, points);
}

/**
 * §4.h.3 step 2: puts `ctx.params` back to the point recorded before the last bar ran; arrays made
 * since then go. PineTS's own `updateTail` snapshot leaves `ctx.params` out.
 */
export function restoreParams(ctx: Context): void {
  const points = PARAM_POINTS.get(ctx);
  if (points === undefined) return;
  const params = privateOf(ctx).params;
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

/**
 * The hook of one instance, for `setBarHook` on each of its PineTS runs. PineTS calls it on the
 * main context only: a `request.security` context is a PineTS of its own, without the hook.
 */
export function barHook(state: HookState): BarHook {
  return {
    beforeBar(ctx) {
      if (!INSTALLED.has(ctx)) {
        INSTALLED.add(ctx);
        install(ctx, state);
      }
      if (ctx.idx === ctx.length - 1) keepParams(ctx);
      state.lastMain = ctx;
      beginBar(state.ids, ctx.idx);
    },
    afterBar(ctx) {
      const ended = endBar(state.ids, ctx);
      if (!ended.ok) throw new DrawingLimitExceeded(ended.fault);
    },
  };
}

/** What a `var` slot holds: a series keeps its values in `data`, the last being the current one. */
function slotValue(slot: unknown): unknown {
  const data = (slot as { data?: unknown[] } | null)?.data;
  return Array.isArray(data) ? data.at(-1) : slot;
}

/**
 * §4.h.5 rule 1: no `var`/`varip` slot of `ctx` or of its functions' contexts holds an object that
 * is not a drawing (an array, map, matrix, UDT value, table or chart point). A re-run bar changes
 * such an object in place, where PineTS's restore point does not reach.
 */
export function holdsNoCollection(ctx: Context): boolean {
  const containers = [privateOf(ctx), ...(privateOf(ctx).lctx?.values() ?? [])];
  for (const container of containers) {
    for (const slot of Object.values(container.var ?? {})) {
      const value = slotValue(slot);
      if (value !== null && typeof value === 'object' && !('_createdAtBar' in value)) return false;
    }
  }
  return true;
}
