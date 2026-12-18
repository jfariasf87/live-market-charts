// `PineEngine` on PineTS (docs/pine-ts.md §3): feeds, instances and runs, assembled from the
// adapter's parts. A run decides what to do (`live.ts`, §4.h.1), runs PineTS in full or brings the
// forming bar in with `updateTail` (§4.h.2, §4.h.3) through the per-bar hook (`hook.ts`), maps the
// context to a snapshot (§4.e, §4.g), styles it, diffs it against the last one, and hands over the
// realtime alerts (§4.f). Faults are answered by §4.i's table (`deadline.ts`).

import type { ScanResult } from '@md/pine-lang/scan';
import type { StoredInput } from '@md/protocol/base';
import type {
  BuiltinCatalog,
  CompileResult,
  CreateResult,
  Diagnostic,
  EngineFault,
  FeedId,
  InputValues,
  InstanceId,
  InstanceSpec,
  LibrarySource,
  OutputDelta,
  PineEngine,
  PineOutputSnapshot,
  RunResult,
  SecurityDataSource,
  SecurityRequest,
  StyleOverrides,
  StyleRow,
  SymbolInfo,
  VisibleRange,
} from '@md/protocol/pine';
import { type Context, type Indicator, PineTS } from 'pinets';
import { inputActivity } from './activity.ts';
import { type AlertState, createAlertState, startOver, takeAlerts } from './alerts.ts';
import { catalog } from './catalog.ts';
import { type CompiledInput, compile, compileSource } from './compile.ts';
import {
  budgetSpent,
  DEADLINE_CODE,
  deadlineDiagnostic,
  MAX_LOOPS,
  RUN_DEADLINE_MS,
  RUN_LIMITS,
  type RunLimits,
  scriptFault,
  serialized,
} from './deadline.ts';
import { LIBRARY_DIAGNOSTIC } from './diagnostics.ts';
import { DeltaState } from './differ.ts';
import { EngineFaultError } from './faults.ts';
import { type FeedEntry, type FeedResult, FeedStore, type PineKline } from './feeds.ts';
import {
  type BarHook,
  barHook,
  beginRun,
  type HookState,
  holdsNoCollection,
  restoreParams,
} from './hook.ts';
import { createDrawingIds } from './ids.ts';
import { createImportResolver, type PineImportResolver } from './libraries.ts';
import { decide, INITIAL_LIVE_STATE, type LiveDecision, type LiveState } from './live.ts';
import { createChartProvider } from './provider.ts';
import {
  newSecondaryWatch,
  readsSecondaryWhole,
  recheckSecondaries,
  type SecondaryWatch,
  watchedSource,
} from './security.ts';
import { buildSnapshot } from './series.ts';
import { type PineTsStrategy, strategyReport } from './strategy.ts';
import { applyStyle, styleHex, styleRows } from './style.ts';
import { feedBarSeconds } from './timeframes.ts';

export { DEADLINE_CODE };

export interface PineTsEngineOptions {
  /** Where `request.security` gets the series the chart does not carry. */
  readonly security?: SecurityDataSource;
  /** Where `import user/Name/version` finds its libraries. */
  readonly libraries?: LibrarySource;
  /** Told when the security source throws or answers with bars that do not read. */
  readonly onSecurityError?: (error: unknown, request: SecurityRequest) => void;
  /** The run deadline in whole ms (§4.i's 10 s); a test sets a short one. */
  readonly deadlineMs?: number;
  /** Limits of a run's budget over `RUN_LIMITS` (§4.i); a test sets low ones. */
  readonly limits?: RunLimits;
  /** Shown each PineTS context a run ends with: tests and the parity tool read PineTS's own state. */
  readonly observeRun?: (id: InstanceId, ctx: Context) => void;
}

/** One instance: its script, what it ran on, and what it last handed over. */
interface Instance {
  readonly feed: FeedId;
  readonly spec: InstanceSpec;
  readonly scan: ScanResult;
  /** PineTS's compiled script (`Indicator.prepare`): `runPretranspiled` runs nothing else. */
  readonly script: ReturnType<Indicator['prepare']>['fn'];
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly hook: HookState;
  /** `hook` as PineTS's runner calls it (`setBarHook`). */
  readonly barHook: BarHook;
  readonly resolver: PineImportResolver | null;
  readonly alerts: AlertState;
  readonly differ: DeltaState;
  /** Whether a strategy runs on every tick (§4.g); `true` for an indicator. */
  readonly calcOnEveryTick: boolean;
  live: LiveState;
  visibleRange: VisibleRange;
  /** What the run held's `request.security` calls were answered with (R2, R15). */
  secondary: SecondaryWatch;
  /** Every change of its secondary data runs it in full (`readsSecondaryWhole`). */
  readonly secondaryWhole: boolean;
  /** The PineTS run `updateTail` brings forward, `null` until a full run succeeds. */
  pine: PineTS | null;
  ctx: Context | null;
  tailSafe: boolean;
  /** The last output, unstyled (style rows and restyling read it), and as handed over. */
  snapshot: PineOutputSnapshot;
  styled: PineOutputSnapshot;
  overrides: StyleOverrides;
  /** The error of the last run that ran, reported by runs that change nothing (§4.h.1). */
  lastError: Diagnostic | null;
}

// MARK: Private PineTS reads, kept here

interface RunContext {
  readonly marketData: readonly PineKline[];
  readonly plots: Record<string, { data?: unknown[] }>;
  readonly alerts: Context['alerts'];
  readonly strategy?: PineTsStrategy;
}

function runContext(ctx: Context): RunContext {
  return ctx as unknown as RunContext;
}

/** What a context keeps of its `request.security` calls: their contexts, and how many it made. */
interface SecondaryCache {
  readonly cache: Record<string, unknown>;
  secondaryContextCount?: number;
}

/**
 * Forgets the `request.security` contexts `ctx` made (§4.h.3, R15): the tick's bar makes them
 * again over the data that changed at its tail, as a full run would, and they count again
 * against PineTS's limit of contexts a run makes.
 */
function dropSecondaryContexts(ctx: Context): void {
  const held = ctx as unknown as SecondaryCache;
  let dropped = 0;
  for (const [key, entry] of Object.entries(held.cache)) {
    if (typeof entry === 'object' && entry !== null && 'context' in entry && 'pineTS' in entry) {
      delete held.cache[key];
      dropped += 1;
    }
  }
  if (held.secondaryContextCount !== undefined) {
    held.secondaryContextCount = Math.max(0, held.secondaryContextCount - dropped);
  }
}

// MARK: Faults and plain helpers

function fault(result: FeedResult<unknown>): void {
  if (!result.ok) throw new EngineFaultError(result.fault as EngineFault);
}

function unknownInstance(id: InstanceId): never {
  throw new EngineFaultError({ kind: 'unknown_instance', message: `unknown instance "${id}"` });
}

function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/** The output of a script over no bars. */
function emptySnapshot(scan: ScanResult): PineOutputSnapshot {
  const overlay = scan.declaration.overlay;
  return {
    overlay,
    barCount: 0,
    behindChart: overlay && scan.declaration.behindChart === true,
    plots: [],
    hlines: [],
    markers: [],
    arrows: [],
    backgrounds: [],
    barColors: [],
    fills: [],
    candles: [],
    lines: [],
    labels: [],
    boxes: [],
    linefills: [],
    polylines: [],
    tables: [],
    strategy: null,
  };
}

/**
 * §4.h.2: an input's override as PineTS takes it: numbers, bools and strings as they are, a source
 * as its name, a colour as `#RRGGBBAA`, an enum's `Mode.member` as the member's title.
 */
function pineTsValue(value: StoredInput, input: CompiledInput, scan: ScanResult): unknown {
  switch (value.kind) {
    case 'color':
      return `#${styleHex(value.value)}`;
    case 'string': {
      if (input.scanned.callee !== 'input.enum') return value.value;
      const dot = value.value.lastIndexOf('.');
      const members = scan.enums.get(value.value.slice(0, Math.max(dot, 0)));
      const name = value.value.slice(dot + 1);
      return members?.find((member) => member.name === name)?.title ?? name;
    }
    default:
      return value.value;
  }
}

function pineTsInputs(
  values: InputValues,
  inputs: readonly CompiledInput[],
  scan: ScanResult,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const input of inputs) {
    const id = input.definition.id;
    const value = values[id];
    if (value !== undefined) out[id] = pineTsValue(value, input, scan);
  }
  return out;
}

/** What one PineTS run produced: its context and the bars it covered, or what it threw. */
type Ran =
  | { readonly kind: 'ran'; readonly ctx: Context; readonly barCount: number }
  | { readonly kind: 'threw'; readonly thrown: unknown };

/** `PineEngine` on PineTS, for one realm (a worker, or the server's engine process). */
export function createPineTsEngine(options: PineTsEngineOptions = {}): PineEngine {
  const feeds = new FeedStore();
  const instances = new Map<InstanceId, Instance>();
  const deadlineMs = options.deadlineMs ?? RUN_DEADLINE_MS;
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1) {
    throw new RangeError('The run deadline must be a whole number of milliseconds, 1 or more.');
  }
  const compileOptions = options.libraries === undefined ? {} : { libraries: options.libraries };
  const limits: RunLimits = { ...RUN_LIMITS, ...options.limits };

  function instanceOf(id: InstanceId): Instance {
    return instances.get(id) ?? unknownInstance(id);
  }

  function feedOf(feed: FeedId): FeedEntry {
    const entry = feeds.get(feed);
    if (!entry.ok) throw new EngineFaultError(entry.fault as EngineFault);
    return entry.value;
  }

  function barMsOf(feed: FeedEntry): number {
    return (feedBarSeconds(feed.bars, feed.barSeconds) ?? 0) * 1_000;
  }

  /** §4.e and §4.g: the context as a snapshot of its first `barCount` bars. */
  function snapshotOf(
    instance: Instance,
    ctx: Context,
    barCount: number,
    symbol: SymbolInfo,
    barMs: number,
  ): PineOutputSnapshot {
    const run = runContext(ctx);
    const bars = run.marketData.slice(0, barCount);
    const strategy =
      run.strategy === undefined
        ? undefined
        : {
            ...run.strategy,
            // A fill on the bar that failed is not part of the bars that stand (§4.i).
            closedtrades: run.strategy.closedtrades.filter((t) => t.exit_bar_index < barCount),
            opentrades: run.strategy.opentrades.filter((t) => t.entry_bar_index < barCount),
          };
    return buildSnapshot({
      ctx,
      scan: instance.scan,
      ids: instance.hook.ids,
      barCount,
      barOpenTimes: bars.map((bar) => bar.openTime),
      barMs,
      strategy: strategyReport({
        strategy,
        declaration: instance.scan.declaration,
        bars,
        symbol,
      }),
    });
  }

  /** The answer of a run that changes nothing: the last output stands. */
  function unchanged(instance: Instance, error: Diagnostic | null): RunResult {
    return {
      kind: 'output',
      delta: instance.differ.encode(instance.styled, false),
      alerts: [],
      logs: null,
      error,
      rebuilt: false,
    };
  }

  /** A full PineTS run over the feed (§4.h.2). */
  async function fullRun(instance: Instance, feed: FeedEntry, nowMs: number): Promise<Ran> {
    instance.secondary = newSecondaryWatch();
    const provider = createChartProvider({
      feed,
      nowMs: () => nowMs,
      calcOnEveryTick: instance.calcOnEveryTick,
      secondary:
        options.security === undefined ? null : watchedSource(options.security, instance.secondary),
      onSecurityError: options.onSecurityError,
      watch: instance.secondary,
    });
    const pine = new PineTS(provider, feed.symbol.tickerId, provider.timeframe);
    pine.setAlertMode('all');
    pine.setMaxLoops(MAX_LOOPS);
    pine.setExecutionLimits(limits);
    pine.setFillsOnTickGrid(false);
    pine.setImportResolver(instance.resolver);
    pine.setExecutionTimeout(deadlineMs);
    pine.setBarHook(instance.barHook);
    const range = instance.live.visibleRange;
    if (range !== null) pine.setVisibleRange(range[0], range[1]);
    instance.hook.ids = createDrawingIds();
    try {
      const ctx = await pine.runPretranspiled(instance.script, { ...instance.inputs });
      instance.pine = pine;
      return { kind: 'ran', ctx, barCount: ctx.length };
    } catch (thrown) {
      return { kind: 'threw', thrown };
    }
  }

  /**
   * §4.h.3, then `updateTail`: the forming bar's tick on the run already held, `null` when the tick
   * is to run in full instead. PineTS charges a tick to the budget of the run it brings forward
   * (docs/pinets-upstream.md U9): the deadline is set again for it, and a tick that finds the budget
   * spent, which PineTS answers with no update or a `RESOURCE_LIMIT`, runs in full on a fresh one.
   */
  async function tailRun(
    pine: PineTS,
    ctx: Context,
    secondary: SecondaryWatch,
  ): Promise<Ran | null> {
    const from = ctx.length - 1;
    for (const [key, plot] of Object.entries(runContext(ctx).plots)) {
      if (key.startsWith('__') || plot.data === undefined) continue;
      if (plot.data.length > from) plot.data.length = from;
    }
    restoreParams(ctx);
    pine.setExecutionTimeout(deadlineMs);
    secondary.comparing = true;
    secondary.changed = false;
    try {
      const updated: boolean = await pine.updateTail(ctx);
      return updated ? { kind: 'ran', ctx, barCount: ctx.length } : null;
    } catch (thrown) {
      return budgetSpent(thrown) ? null : { kind: 'threw', thrown };
    } finally {
      secondary.comparing = false;
    }
  }

  async function runOnce(
    id: InstanceId,
    instance: Instance,
    feed: FeedEntry,
    decision: Extract<LiveDecision, { kind: 'rebuild' | 'incremental' }>,
    nowMs: number,
  ): Promise<RunResult> {
    const rebuilt = decision.kind === 'rebuild';
    let tick =
      decision.kind === 'incremental' &&
      decision.tick &&
      instance.tailSafe &&
      instance.pine !== null &&
      instance.ctx !== null;
    const hook = instance.hook;
    beginRun(hook, {
      nowMs,
      realtime: instance.live.realtime,
      seen: decision.kind === 'incremental' ? decision.seen : new Set(),
    });

    // R15: the secondary data, asked again before the tick. Changed at its tail only, the tick's
    // bar makes the secondary contexts again over it; changed anywhere else, the run is in full.
    if (tick && instance.ctx !== null) {
      const recheck = await recheckSecondaries(
        instance.secondary,
        options.security,
        feed,
        instance.secondaryWhole,
      );
      if (recheck === 'changed') tick = false;
      else if (recheck === 'tail') dropSecondaryContexts(instance.ctx);
    }
    let ran =
      tick && instance.pine !== null && instance.ctx !== null
        ? await tailRun(instance.pine, instance.ctx, instance.secondary)
        : null;
    // R2: the tick was answered with secondary data that moved since the recheck: a full run reads
    // it afresh.
    if (instance.secondary.changed) ran = null;
    const tailed = ran !== null;
    if (ran === null) {
      startOver(instance.alerts, rebuilt);
      ran = await fullRun(instance, feed, nowMs);
    }

    const barMs = barMsOf(feed);
    if (ran.kind === 'threw') {
      // Its state stopped halfway through a bar: the next run starts over (§4.i).
      instance.pine = null;
      instance.ctx = null;
      const stopped = hook.lastMain;
      const answered = scriptFault(ran.thrown, stopped?.idx ?? 0);
      if (answered.kind === 'deadline') {
        instance.lastError = deadlineDiagnostic();
        return unchanged(instance, instance.lastError);
      }
      instance.lastError = answered.diagnostic;
      const snapshot =
        stopped === null
          ? emptySnapshot(instance.scan)
          : snapshotOf(instance, stopped, stopped.idx, feed.symbol, barMs);
      return handOver(instance, snapshot, rebuilt, [], answered.diagnostic);
    }

    instance.ctx = ran.ctx;
    instance.lastError = null;
    options.observeRun?.(id, ran.ctx);
    const snapshot = snapshotOf(instance, ran.ctx, ran.barCount, feed.symbol, barMs);
    if (!tailed) {
      instance.tailSafe =
        holdsNoCollection(ran.ctx) && snapshot.tables.length === 0 && !instance.scan.usesIntrabars;
    }
    const alerts = takeAlerts(instance.alerts, {
      alerts: runContext(ran.ctx).alerts,
      emit: decision.emit,
      sites: instance.scan.alertSites,
      bars: runContext(ran.ctx).marketData,
      barSeconds: barMs > 0 ? barMs / 1_000 : null,
      symbol: feed.symbol,
      nowMs,
    });
    return handOver(instance, snapshot, rebuilt, alerts, null);
  }

  function handOver(
    instance: Instance,
    snapshot: PineOutputSnapshot,
    rebuilt: boolean,
    alerts: Extract<RunResult, { kind: 'output' }>['alerts'],
    error: Diagnostic | null,
  ): RunResult {
    instance.snapshot = snapshot;
    instance.styled = applyStyle(instance.overrides, snapshot);
    return {
      kind: 'output',
      delta: instance.differ.encode(instance.styled, rebuilt),
      alerts,
      logs: null,
      error,
      rebuilt,
    };
  }

  async function run(
    id: InstanceId,
    nowMs: number,
    visibleRange: VisibleRange | undefined,
  ): Promise<RunResult> {
    const instance = instanceOf(id);
    const feed = feedOf(instance.feed);
    if (visibleRange !== undefined) instance.visibleRange = visibleRange;
    const range = instance.scan.readsVisibleRange ? instance.visibleRange : null;
    const { decision, next } = decide(instance.live, feed.bars, range, nowMs);
    instance.live = next;

    switch (decision.kind) {
      case 'none':
        return unchanged(instance, instance.lastError);
      case 'empty':
        instance.pine = null;
        instance.ctx = null;
        instance.lastError = null;
        startOver(instance.alerts, true);
        return handOver(instance, emptySnapshot(instance.scan), true, [], null);
      case 'incremental':
        // §4.g: a strategy that does not calculate on every tick skips a tick and nothing else.
        if (decision.onlyTicks && !instance.calcOnEveryTick) {
          return unchanged(instance, instance.lastError);
        }
        return runOnce(id, instance, feed, decision, nowMs);
      case 'rebuild':
        return runOnce(id, instance, feed, decision, nowMs);
    }
  }

  return {
    async catalog(): Promise<BuiltinCatalog> {
      return catalog();
    },

    compile(source: string): Promise<CompileResult> {
      return compile(source, compileOptions);
    },

    inputActivity(source: string, values: InputValues): Promise<Record<string, boolean>> {
      return inputActivity(source, values, compileOptions);
    },

    async createFeed(feed, symbol, bars, o): Promise<void> {
      fault(feeds.create(feed, symbol, bars, o?.barSeconds ?? null));
    },

    async spliceFeed(feed, from, bars): Promise<void> {
      fault(feeds.splice(feed, from, bars));
    },

    async prependFeed(feed, bars): Promise<void> {
      fault(feeds.prepend(feed, bars));
    },

    async dropFeed(feed): Promise<void> {
      fault(feeds.drop(feed));
      for (const [id, instance] of instances) {
        if (instance.feed === feed) instances.delete(id);
      }
    },

    async createInstance(id: InstanceId, spec: InstanceSpec): Promise<CreateResult> {
      feedOf(spec.feed);
      instances.delete(id);
      const compiled = await compileSource(spec.source, compileOptions);
      const firstError = compiled.diagnostics.find((d) => d.severity === 'error');
      if (firstError !== undefined) return { kind: 'invalid', diagnostic: firstError };
      const declaration = compiled.scan.declaration;
      if (declaration.scriptType === 'library') {
        return { kind: 'invalid', diagnostic: LIBRARY_DIAGNOSTIC };
      }
      if (compiled.indicator === null) {
        throw new Error('compileSource answered no script and no error');
      }
      const ids = createDrawingIds();
      const hook: HookState = {
        nowMs: 0,
        realtime: new Set(),
        seen: new Set(),
        ids,
        lastMain: null,
        theme: spec.theme,
        chart: feedOf(spec.feed).symbol.chart,
      };
      const empty = emptySnapshot(compiled.scan);
      instances.set(id, {
        feed: spec.feed,
        spec,
        scan: compiled.scan,
        script: compiled.indicator.prepare().fn,
        inputs: pineTsInputs(spec.inputs, compiled.inputs, compiled.scan),
        hook,
        barHook: barHook(hook),
        resolver: options.libraries === undefined ? null : createImportResolver(options.libraries),
        alerts: createAlertState(),
        differ: new DeltaState(),
        secondary: newSecondaryWatch(),
        secondaryWhole: readsSecondaryWhole(spec.source),
        calcOnEveryTick: declaration.strategy?.calcOnEveryTick ?? true,
        live: INITIAL_LIVE_STATE,
        visibleRange: spec.visibleRange,
        pine: null,
        ctx: null,
        tailSafe: false,
        snapshot: empty,
        styled: empty,
        overrides: spec.styleOverrides,
        lastError: null,
      });
      return { kind: 'created', declaration };
    },

    run(id, o): Promise<RunResult> {
      return serialized(o.nowMs, deadlineMs, async () => {
        try {
          return await run(id, o.nowMs, o.visibleRange);
        } catch (thrown) {
          if (thrown instanceof EngineFaultError) throw thrown;
          // The adapter's own code failed: the instance cannot be trusted any more (§4.i).
          instances.delete(id);
          return { kind: 'failed', failure: { code: 'trap', message: messageOf(thrown) } };
        }
      });
    },

    async setStyle(id: InstanceId, overrides: Record<string, string>): Promise<OutputDelta> {
      const instance = instanceOf(id);
      instance.overrides = overrides;
      instance.styled = applyStyle(overrides, instance.snapshot);
      return instance.differ.full(instance.styled);
    },

    async styleRows(id: InstanceId): Promise<StyleRow[]> {
      return styleRows(instanceOf(id).snapshot);
    },

    async dropInstance(id: InstanceId): Promise<void> {
      instances.delete(id);
    },
  };
}
