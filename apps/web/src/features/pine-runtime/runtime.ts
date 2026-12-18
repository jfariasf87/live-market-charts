// Ported from DegenView src/host/pine/chart/mod.rs (`ChartRuns`) and src/host/pine/chart/worker.rs
// (`PineWorker`) (GPL-3.0-only).
// The Pine scripts on one chart, run in the engine on the chart's bars by the chart-run rules
// (design notes, section 1):
//
// - one feed of the bars the chart is (the candles, or what a price-based type builds), spliced a
//   tick at a time, older pages put in front, and made anew when the bars are replaced;
// - every visible instance runs again when something it reads changed (`RunRevision`): a bar (by
//   the feed's version, which a tick moves without the history being read again), the last bar
//   closing (a timer at its close plus 250 ms), the visible range for a script that reads it. A
//   run asked for while one is under way waits, and only the newest is made (latest wins);
// - a new source, new inputs, another market, chart type or theme restart a script (a new epoch),
//   with its last valid output kept on screen until the new run has one; a run that fails keeps it
//   too. A style change restyles the output and runs nothing;
// - a hidden instance has no run, and a chart with no visible script keeps no feed;
// - each instance's problem is its own: a compile or runtime error, a trap (the bridge rebuilds the
//   engine; the others go on), a deadline, `request.*` data that would not load. A trap, a deadline
//   or bad data wait for `retry`;
// - a run the person waits for shows as busy once it has been under way for 400 ms: an engine
//   instance's first (a new script, source, inputs, theme, market or feed) and one over older
//   history put in front. A live tick's run never does, however long it takes or waits behind
//   another script's: the script's output is on the chart already, and a mark would flash on
//   every tick;
// - an output is placed on the chart where it ran: the open time of the feed's first bar when it
//   was made goes with it, so a strategy that skips the forming bar, a run that stopped part way and
//   an output kept while newer bars arrive stay on their candles (the chart accuracy review's R1).
//
// Every engine call goes through one queue, in order, so a run always sees the splices before it.

import type { PineOutputView, PinePlacement } from '@md/chart/api';
import { createPineStoreView } from '@md/chart/pine/store-adapter';
import { isSyntheticChartType } from '@md/core/chart/kind';
import { constructionOf } from '@md/core/chart/synthetic';
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import { PineOutputStore } from '@md/pine-bridge/output-store';
import { cloneDecodedSnapshot, type DecodedRunResult } from '@md/pine-bridge/worker';
import { BAR_STRIDE, type MarketRef } from '@md/protocol/base';
import type {
  ChartStyle,
  ChartType,
  PineInstanceConfig,
  PineInstanceId,
} from '@md/protocol/layout';
import type { ChartTheme, Declaration, StyleRow, SymbolInfo } from '@md/protocol/pine';
import { en, type Messages } from '../../i18n/index.ts';
import type { Timer } from '../../ws/socket.ts';
import { type BarsChange, type FeedOp, PineBars } from './bars.ts';
import type { RuntimeEngine } from './engine.ts';
import {
  compileProblem,
  engineProblem,
  failureProblem,
  type InstanceProblem,
  runProblem,
} from './problems.ts';
import {
  closeRunAt,
  isSlow,
  PINE_BUSY_AFTER_MS,
  type RunRevision,
  readsVisibleRange,
  runRevision,
  sameRevision,
  sourceBarSeconds,
  symbolInfo,
} from './rules.ts';

/** What of the chart the runs draw on. */
export interface PineChart {
  setPine(instanceId: PineInstanceId, view: PineOutputView, placement: PinePlacement): void;
  removePine(instanceId: PineInstanceId): void;
  /** What a view shows changed: the chart paints it on its next frame, and only then. */
  pineChanged(): void;
}

/** The chart's candles as the tap keeps them (`ChartBarsTap`). */
export interface CandleSource {
  readonly candles: Float64Array;
  /** The market they are of; `null` while it is not known. */
  readonly market: MarketRef | null;
  listen(listener: (change: BarsChange) => void): () => void;
}

/** What the chart is that its scripts read, besides its bars. */
export interface RunContext {
  readonly market: MarketRef;
  /** The type the chart draws: a price-based one feeds the scripts its own bars. */
  readonly chartType: ChartType;
  /** The chart's style: a price-based type's bars are built by it, as the chart draws them. */
  readonly style: ChartStyle;
  readonly theme: ChartTheme;
  /** A chart that takes no indicators (a prediction market, a gauge) runs none. */
  readonly takesIndicators: boolean;
  /** The newest bars the scripts see (a phone's cap); `null` for every bar. */
  readonly cap: number | null;
}

/** How one instance is doing. */
export interface InstanceStatus {
  /** Which run of the chart this is; a restart (source, inputs, market, theme) is a new one. */
  readonly epoch: number;
  /** A run the person waits for has been under way for `PINE_BUSY_AFTER_MS`. */
  readonly busy: boolean;
  readonly problem: InstanceProblem | null;
  /** The script's declaration, once it compiled. */
  readonly declaration: Declaration | null;
}

export interface RuntimeOptions {
  readonly chart: PineChart;
  readonly bars: CandleSource;
  /** The engine, asked for the first time a script runs. */
  readonly engine: () => RuntimeEngine;
  /** The wall clock, in epoch milliseconds. */
  readonly now: () => number;
  readonly timer: Timer;
  /** Hears every change of the instances' statuses, by instance id. */
  readonly onStatus: (statuses: ReadonlyMap<PineInstanceId, InstanceStatus>) => void;
  /** The active message catalog for problem descriptions (defaults to English). */
  readonly messages?: () => Messages;
}

/** One instance on the chart and its run. */
interface Slot {
  config: PineInstanceConfig;
  order: number;
  readonly engineId: string;
  epoch: number;
  /** Moves with every engine instance made or dropped, so an older one's answers are dropped. */
  token: number;
  created: boolean;
  declaration: Declaration | null;
  /** The engine instance's output, as its deltas build it. */
  live: PineOutputStore;
  /** The last valid output, shown while the live one failed or is not there yet. */
  frozen: DecodedOutputSnapshot | null;
  /** The open time of the feed's first bar when the live and the frozen outputs were made. */
  liveFirst: number | null;
  frozenFirst: number | null;
  /** Whether the latest output applied came from a run that finished cleanly. */
  liveValid: boolean;
  /** Moves whenever what is shown changes (`#shown`), and the chart is told so. */
  shownRev: number;
  view: PineOutputView | null;
  /** The chart has this instance's view. */
  placed: boolean;
  requested: RunRevision | null;
  /** Counts the runs asked for; a queued run that is not the newest is skipped (latest wins). */
  ticket: number;
  /**
   * Whether the next run is one the person waits for: the engine instance's first, or one over
   * older history. Until its answer, a run asked for shows busy when it is slow.
   */
  waited: boolean;
  busySince: number | null;
  stopBusy: (() => void) | null;
  problem: InstanceProblem | null;
  /** Stopped until `retry`: a trap, a deadline, data that would not load. */
  paused: boolean;
  /** The style choices the engine instance has. */
  styled: Readonly<Record<string, string>>;
}

let runtimes = 0;

/** The open time of a bar block's first bar; `null` for no bars. */
function firstOpenTime(bars: Float64Array): number | null {
  return bars.length >= BAR_STRIDE ? (bars[0] ?? null) : null;
}

/** `inputs` as one string, whatever order its keys were written in. */
function inputsKey(inputs: PineInstanceConfig['inputs']): string {
  return JSON.stringify(Object.entries(inputs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function sameStyle(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) {
  return inputsKey(a as never) === inputsKey(b as never);
}

function sameTheme(a: ChartTheme | null, b: ChartTheme): boolean {
  return a !== null && a.foreground === b.foreground && a.background === b.background;
}

function sameSymbol(a: SymbolInfo | null, b: SymbolInfo): boolean {
  return a !== null && JSON.stringify(a) === JSON.stringify(b);
}

/** The runs of the scripts on one chart. */
export class ChartPineRuntime {
  readonly #options: RuntimeOptions;
  readonly #id: string;
  readonly #slots = new Map<PineInstanceId, Slot>();
  readonly #bars = new PineBars();
  #engine: RuntimeEngine | null = null;
  #context: RunContext | null = null;
  #symbol: SymbolInfo | null = null;
  #theme: ChartTheme | null = null;
  #constructed: ChartType | null = null;
  /** What the constructed bars are built by (`constructionOf`), as text: a change restarts. */
  #construction = 'null';
  #barSeconds: number | null = null;
  #feed: string | null = null;
  /**
   * The open time of the first bar the engine's feed holds, as the queue has brought it: read by a
   * run, in the queue, as where its output's bar 0 sits.
   */
  #engineFirst: number | null = null;
  #feeds = 0;
  #epochs = 0;
  #visibleRange: [number, number] | null = null;
  #queue: Promise<void> = Promise.resolve();
  #stopClose: (() => void) | null = null;
  #closeAt: number | null = null;
  /** Engine calls that threw in a row; past one, the engine is given up on until a retry. */
  #failures = 0;
  #broken = false;
  #disposed = false;
  readonly #stopListening: () => void;

  constructor(options: RuntimeOptions) {
    this.#options = options;
    runtimes += 1;
    this.#id = `chart${runtimes}`;
    this.#stopListening = options.bars.listen((change) => this.#barsChanged(change));
  }

  // MARK: What the chart hands over

  /** The chart's market, type, style, theme and caps. */
  setContext(context: RunContext): void {
    const constructed = isSyntheticChartType(context.chartType) ? context.chartType : null;
    // Only what builds the bars counts: colours leave the scripts as they are.
    const construction = JSON.stringify(constructionOf(context.chartType, context.style));
    const symbol = symbolInfo(context.market, context.chartType);
    const reshaped =
      !sameSymbol(this.#symbol, symbol) ||
      constructed !== this.#constructed ||
      construction !== this.#construction ||
      context.cap !== this.#context?.cap ||
      context.takesIndicators !== this.#context?.takesIndicators;
    const themed = !sameTheme(this.#theme, context.theme);
    // The outputs ran on the bars of a market, a type and a style the chart no longer draws, or on
    // a chart that now takes no scripts: none may stay over the new bars (R17).
    const moved =
      !sameSymbol(this.#symbol, symbol) ||
      constructed !== this.#constructed ||
      construction !== this.#construction ||
      context.takesIndicators !== this.#context?.takesIndicators;
    if (moved) this.#forgetOutputs();
    this.#context = context;
    this.#symbol = symbol;
    this.#theme = context.theme;
    this.#constructed = constructed;
    this.#construction = construction;
    if (reshaped) {
      for (const slot of this.#slots.values()) this.#restart(slot);
      this.#reshape();
    } else if (themed) {
      for (const slot of this.#slots.values()) {
        this.#restart(slot);
        this.#recreate(slot);
      }
    }
    this.#emit();
  }

  /** The chart's scripts, in the order of their panes (`ChartConfig.pineInstances`). */
  setInstances(instances: readonly PineInstanceConfig[]): void {
    const wanted = new Set(instances.map((instance) => instance.id));
    for (const [id, slot] of this.#slots) {
      if (!wanted.has(id)) this.#remove(slot);
    }
    const wasActive = this.#feed !== null;
    instances.forEach((config, order) => {
      const slot = this.#slots.get(config.id);
      if (slot === undefined) this.#add(config, order);
      else this.#change(slot, config, order);
    });
    if (this.#active() !== wasActive) this.#reshape();
    this.#emit();
  }

  /** The open times of the first and last bars in view, for the scripts that read them. */
  setVisibleRange(range: [number, number] | null): void {
    const same =
      range === this.#visibleRange ||
      (range !== null &&
        this.#visibleRange !== null &&
        range[0] === this.#visibleRange[0] &&
        range[1] === this.#visibleRange[1]);
    if (same) return;
    this.#visibleRange = range;
    for (const slot of this.#slots.values()) {
      if (readsVisibleRange(slot.config.source)) this.#request(slot);
    }
  }

  /** Runs a script that waits for it (a trap, a deadline, data), or the whole engine again. */
  retry(id: PineInstanceId): void {
    const slot = this.#slots.get(id);
    if (slot === undefined || this.#disposed) return;
    if (this.#broken) {
      this.#broken = false;
      this.#failures = 0;
      for (const each of this.#slots.values()) {
        each.problem = null;
        each.paused = false;
      }
      this.#reshape();
    } else if (slot.paused) {
      slot.problem = null;
      slot.paused = false;
      slot.requested = null;
      const engineId = slot.engineId;
      const made = slot.created;
      // Dropped first: the bridge keeps a trapped instance failed while its source is the same.
      this.#enqueue(async (engine) => {
        if (made) await engine.dropInstance(engineId);
      });
      this.#recreate(slot);
    }
    this.#emit();
  }

  /** What the Style tab lists for an instance: its output as the script draws it. */
  styleRows(id: PineInstanceId): Promise<StyleRow[]> {
    const slot = this.#slots.get(id);
    if (slot === undefined) return Promise.resolve([]);
    return new Promise((resolve) => {
      this.#enqueue(
        async (engine) => {
          resolve(slot.created ? await engine.styleRows(slot.engineId) : []);
        },
        () => resolve([]),
      );
    });
  }

  /** The engine, for what the settings ask of a source (its inputs, which of them apply). */
  engine(): RuntimeEngine {
    this.#engine ??= this.#options.engine();
    return this.#engine;
  }

  /** Stops every run and takes the outputs off the chart. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stopListening();
    this.#stopClose?.();
    const created: string[] = [];
    for (const slot of this.#slots.values()) {
      slot.stopBusy?.();
      if (slot.placed) this.#options.chart.removePine(slot.config.id);
      if (slot.created) created.push(slot.engineId);
    }
    const feed = this.#feed;
    if (this.#engine === null) return;
    const engine = this.#engine;
    this.#queue = this.#queue.then(async () => {
      try {
        for (const id of created) await engine.dropInstance(id);
        if (feed !== null) await engine.dropFeed(feed);
      } catch {
        // The engine is gone with the chart: nothing is left to free.
      }
    });
  }

  // MARK: Instances

  #add(config: PineInstanceConfig, order: number): void {
    this.#epochs += 1;
    const slot: Slot = {
      config,
      order,
      engineId: `${this.#id}-${config.id}`,
      epoch: this.#epochs,
      token: 0,
      created: false,
      declaration: null,
      live: new PineOutputStore(),
      frozen: null,
      liveFirst: null,
      frozenFirst: null,
      liveValid: false,
      shownRev: 0,
      view: null,
      placed: false,
      requested: null,
      ticket: 0,
      waited: true,
      busySince: null,
      stopBusy: null,
      problem: null,
      paused: false,
      styled: config.styleOverrides,
    };
    this.#slots.set(config.id, slot);
    if (config.visible && this.#feed !== null) this.#recreate(slot);
  }

  #change(slot: Slot, config: PineInstanceConfig, order: number): void {
    const before = slot.config;
    slot.config = config;
    slot.order = order;
    if (!config.visible) {
      if (before.visible) this.#hide(slot);
      return;
    }
    if (!before.visible) {
      // A hidden instance had no run: it starts afresh.
      this.#restart(slot);
      if (this.#feed !== null) this.#recreate(slot);
      return;
    }
    if (config.source !== before.source || inputsKey(config.inputs) !== inputsKey(before.inputs)) {
      this.#restart(slot);
      slot.problem = null;
      slot.paused = false;
      if (this.#feed !== null) this.#recreate(slot);
      return;
    }
    if (!sameStyle(config.styleOverrides, slot.styled)) this.#restyle(slot);
    this.#place(slot);
  }

  #remove(slot: Slot): void {
    this.#slots.delete(slot.config.id);
    slot.stopBusy?.();
    if (slot.placed) this.#options.chart.removePine(slot.config.id);
    slot.placed = false;
    this.#drop(slot);
  }

  #hide(slot: Slot): void {
    slot.stopBusy?.();
    slot.busySince = null;
    if (slot.placed) this.#options.chart.removePine(slot.config.id);
    slot.placed = false;
    this.#drop(slot);
    slot.live = new PineOutputStore();
    slot.liveFirst = null;
    slot.frozen = null;
    slot.liveValid = false;
    slot.problem = null;
    slot.paused = false;
    slot.declaration = null;
  }

  /** Drops the engine instance, if there is one. */
  #drop(slot: Slot): void {
    slot.token += 1;
    slot.requested = null;
    if (!slot.created) return;
    slot.created = false;
    const engineId = slot.engineId;
    this.#enqueue((engine) => engine.dropInstance(engineId));
  }

  /**
   * A new run of the instance, in a new epoch, keeping its last valid output on screen until the
   * new one has its own.
   */
  #restart(slot: Slot): void {
    this.#epochs += 1;
    slot.epoch = this.#epochs;
    const output = slot.live.output;
    if (slot.frozen === null && slot.liveValid && output !== null) {
      slot.frozen = cloneDecodedSnapshot(output);
      slot.frozenFirst = slot.liveFirst;
    }
    slot.live = new PineOutputStore();
    slot.liveFirst = null;
    slot.liveValid = false;
    this.#shown(slot);
    slot.requested = null;
  }

  /** Makes the engine instance on the current feed, then runs it. */
  #recreate(slot: Slot): void {
    if (!slot.config.visible || slot.paused || this.#feed === null) return;
    slot.token += 1;
    slot.created = false;
    slot.requested = null;
    slot.waited = true;
    slot.busySince = null;
    slot.stopBusy?.();
    slot.stopBusy = null;
    const token = slot.token;
    const feed = this.#feed;
    const theme = this.#theme;
    if (theme === null) return;
    const { source, inputs } = slot.config;
    this.#enqueue(async (engine) => {
      if (slot.token !== token || !this.#holds(slot)) return;
      // The style is read now: a change made while the instance waited is already in it.
      const styleOverrides = slot.config.styleOverrides;
      const result = await engine.createInstance(slot.engineId, {
        feed,
        source,
        inputs,
        theme,
        alertMode: false,
        logs: false,
        styleOverrides,
        visibleRange: readsVisibleRange(source) ? this.#visibleRange : null,
      });
      if (slot.token !== token || !this.#holds(slot)) return;
      slot.styled = styleOverrides;
      if (result.kind === 'invalid') {
        slot.declaration = null;
        slot.problem = compileProblem(result.diagnostic, this.#messages());
        if (slot.frozen === null) this.#unplace(slot);
        this.#emit();
        return;
      }
      slot.created = true;
      slot.declaration = result.declaration;
      if (slot.problem?.kind === 'compile') slot.problem = null;
      slot.view = this.#viewOf(slot, result.declaration.overlay);
      this.#place(slot);
      this.#request(slot);
      this.#emit();
    });
  }

  /** Hands the style choices to the engine, which answers the whole output restyled. */
  #restyle(slot: Slot): void {
    // An instance still being made takes the style it has when it is made.
    if (!slot.created) return;
    const token = slot.token;
    this.#enqueue(async (engine) => {
      const overrides = slot.config.styleOverrides;
      if (slot.token !== token || !slot.created || sameStyle(overrides, slot.styled)) return;
      const delta = await engine.setStyle(slot.engineId, overrides);
      if (slot.token !== token) return;
      slot.styled = overrides;
      slot.live.applyDecoded(delta);
      if (slot.frozen === null) this.#shown(slot);
    });
  }

  /** A view over what the instance shows: its live output, or its last valid one. */
  #viewOf(slot: Slot, overlay: boolean): PineOutputView {
    return createPineStoreView(
      {
        get rev() {
          return slot.shownRev;
        },
        get output() {
          return slot.frozen ?? slot.live.output;
        },
        get firstBarTime() {
          return slot.frozen === null ? slot.liveFirst : slot.frozenFirst;
        },
      },
      overlay,
    );
  }

  #place(slot: Slot): void {
    if (slot.view === null || !slot.config.visible) return;
    const { name, visible, visualOrder, paneCollapsed } = slot.config;
    this.#options.chart.setPine(slot.config.id, slot.view, {
      name,
      visible,
      visualOrder,
      paneCollapsed,
      order: slot.order,
    });
    slot.placed = true;
  }

  #unplace(slot: Slot): void {
    if (slot.placed) this.#options.chart.removePine(slot.config.id);
    slot.placed = false;
    slot.view = null;
  }

  /**
   * Takes every output off the chart, the live one and the one kept while a run is due (the second
   * charts review's R17): they ran on bars the chart no longer draws, so none is drawn over the
   * new ones nor counts in their scale, whatever comes next (bars that fail to load, a chart that
   * takes no scripts, a run that fails). Each instance is placed again when it is made on the new
   * bars, its output its own run's.
   */
  #forgetOutputs(): void {
    for (const slot of this.#slots.values()) {
      if (slot.view === null && slot.live.output === null && slot.frozen === null) continue;
      this.#unplace(slot);
      slot.live = new PineOutputStore();
      slot.liveFirst = null;
      slot.liveValid = false;
      slot.frozen = null;
      slot.frozenFirst = null;
    }
  }

  #holds(slot: Slot): boolean {
    return !this.#disposed && this.#slots.get(slot.config.id) === slot;
  }

  // MARK: Bars and the feed

  /** Whether the chart runs scripts: it takes them and shows at least one. */
  #active(): boolean {
    return (
      this.#context?.takesIndicators === true &&
      [...this.#slots.values()].some((slot) => slot.config.visible)
    );
  }

  /** A new feed for what the chart is now, or none when it runs nothing. */
  #reshape(): void {
    const now = this.#options.now();
    if (!this.#active() || this.#broken) {
      this.#applyFeed(this.#feed === null ? { kind: 'none' } : { kind: 'drop' });
      this.#bars.reset();
      return;
    }
    const cap = this.#context?.cap ?? null;
    const shape = {
      constructed: this.#constructed,
      ...(this.#context === null ? {} : { style: this.#context.style }),
      cap,
    };
    const op = this.#bars.reshape(shape, this.#candles(), now);
    this.#applyFeed(op.kind === 'none' && this.#feed !== null ? { kind: 'drop' } : op);
  }

  /**
   * The chart's candles, while they are of the market the scripts run for: a new market's are on
   * their way when the context names it before the chart has dropped the old one's.
   */
  #candles(): Float64Array {
    const { bars } = this.#options;
    const market = this.#context?.market;
    const same =
      bars.market === null ||
      (market !== undefined &&
        bars.market.source === market.source &&
        bars.market.symbol === market.symbol);
    return same ? bars.candles : new Float64Array(0);
  }

  #barsChanged(change: BarsChange): void {
    // Another market or timeframe: what ran on the one before leaves the chart with its bars (R17).
    if (change.kind === 'market' && !this.#disposed) this.#forgetOutputs();
    if (!this.#active() || this.#disposed || this.#broken) return;
    const candles = this.#candles();
    if (change.kind !== 'market' && this.#constructed !== null) {
      const seconds = sourceBarSeconds(candles, true);
      if (seconds !== this.#barSeconds && this.#feed !== null) {
        for (const slot of this.#slots.values()) this.#restart(slot);
        this.#reshape();
        return;
      }
    }
    this.#applyFeed(this.#bars.update(change, candles, this.#options.now()));
  }

  #applyFeed(op: FeedOp): void {
    switch (op.kind) {
      case 'none':
        return;
      case 'drop': {
        const feed = this.#feed;
        this.#feed = null;
        for (const slot of this.#slots.values()) {
          slot.token += 1;
          slot.created = false;
          slot.requested = null;
        }
        if (feed !== null) {
          this.#enqueue(async (engine) => {
            await engine.dropFeed(feed);
            this.#engineFirst = null;
          });
        }
        this.#scheduleClose();
        return;
      }
      case 'create': {
        const old = this.#feed;
        this.#feeds += 1;
        const feed = `${this.#id}-f${this.#feeds}`;
        this.#feed = feed;
        const symbol = this.#symbol;
        if (symbol === null) return;
        this.#barSeconds = sourceBarSeconds(this.#candles(), this.#constructed !== null);
        const barSeconds = this.#barSeconds;
        const bars = op.bars;
        this.#enqueue(async (engine) => {
          if (old !== null) await engine.dropFeed(old).catch(() => {});
          await engine.createFeed(feed, symbol, bars, barSeconds === null ? {} : { barSeconds });
          this.#engineFirst = firstOpenTime(bars);
        });
        for (const slot of this.#slots.values()) this.#recreate(slot);
        this.#scheduleClose();
        return;
      }
      case 'splice': {
        const feed = this.#feed;
        if (feed === null) return;
        this.#enqueue(async (engine) => {
          await engine.spliceFeed(feed, op.from, op.bars);
          if (op.from === 0) this.#engineFirst = firstOpenTime(op.bars);
        });
        this.#requestAll();
        return;
      }
      case 'prepend': {
        const feed = this.#feed;
        if (feed === null) return;
        this.#enqueue(async (engine) => {
          await engine.prependFeed(feed, op.bars);
          this.#engineFirst = firstOpenTime(op.bars) ?? this.#engineFirst;
        });
        for (const slot of this.#slots.values()) slot.waited = true;
        this.#requestAll();
        return;
      }
    }
  }

  /** The run that sees the newest bar close, at its close plus 250 ms. */
  #scheduleClose(): void {
    const due = this.#feed === null ? null : closeRunAt(this.#bars.feed, this.#options.now());
    if (due === this.#closeAt) return;
    this.#stopClose?.();
    this.#stopClose = null;
    this.#closeAt = due;
    if (due === null) return;
    this.#stopClose = this.#options.timer(due - this.#options.now(), () => {
      this.#stopClose = null;
      this.#closeAt = null;
      this.#requestAll();
    });
  }

  // MARK: Runs

  #revision(slot: Slot): RunRevision {
    return runRevision(this.#bars, slot.config.source, this.#visibleRange, this.#options.now());
  }

  #requestAll(): void {
    this.#scheduleClose();
    for (const slot of this.#slots.values()) this.#request(slot);
  }

  /** Asks for a run of the instance, unless one of the same revision was already asked for. */
  #request(slot: Slot): void {
    if (!slot.created || slot.paused || !slot.config.visible || this.#disposed) return;
    const revision = this.#revision(slot);
    if (sameRevision(slot.requested, revision)) return;
    slot.requested = revision;
    if (slot.waited && slot.busySince === null) {
      slot.busySince = this.#options.now();
      slot.stopBusy = this.#options.timer(PINE_BUSY_AFTER_MS, () => {
        slot.stopBusy = null;
        this.#emit();
      });
    }
    // Queued after every splice asked for so far; an older run still waiting is skipped.
    slot.ticket += 1;
    const ticket = slot.ticket;
    const token = slot.token;
    this.#enqueue(async (engine) => {
      if (slot.ticket !== ticket || slot.token !== token || !slot.created) return;
      if (!this.#holds(slot)) return;
      const source = slot.config.source;
      const first = this.#engineFirst;
      const result = await engine.run(slot.engineId, {
        nowMs: this.#options.now(),
        visibleRange: readsVisibleRange(source) ? this.#visibleRange : null,
      });
      if (slot.token !== token || !this.#holds(slot)) return;
      this.#failures = 0;
      await this.#took(slot, result, engine, ticket, first);
    });
  }

  /** Takes in a run's answer, the run made on a feed whose first bar opened at `first`. */
  async #took(
    slot: Slot,
    result: DecodedRunResult,
    engine: RuntimeEngine,
    ticket: number,
    first: number | null,
  ): Promise<void> {
    if (slot.ticket === ticket) {
      slot.waited = false;
      slot.busySince = null;
      slot.stopBusy?.();
      slot.stopBusy = null;
    }
    if (result.kind === 'failed') {
      slot.problem = failureProblem(result.failure.code, this.#messages());
      slot.paused = true;
      // Nothing ran: a script with no output to keep has nothing on the chart, not an empty pane.
      if (slot.frozen === null && slot.live.output === null) this.#unplace(slot);
      if (result.failure.code === 'deadline') {
        // The watchdog put a new worker in the old one's place: everything is made again on it.
        slot.created = false;
        slot.token += 1;
        this.#reshape();
      }
      this.#emit();
      return;
    }
    const problem = result.error === null ? null : runProblem(result.error, this.#messages());
    if (problem === null) {
      slot.frozen = null;
    } else if (slot.frozen === null && slot.liveValid && slot.live.output !== null) {
      slot.frozen = cloneDecodedSnapshot(slot.live.output);
      slot.frozenFirst = slot.liveFirst;
    }
    const applied = slot.live.applyDecoded(result.delta);
    if (applied.kind === 'needs_snapshot') {
      slot.live.applyDecoded(await engine.setStyle(slot.engineId, slot.styled));
    }
    // A run that changed nothing (no run, a skipped tick, a deadline) leaves the output it had.
    if (applied.kind === 'needs_snapshot' || applied.changed) slot.liveFirst = first;
    slot.liveValid = problem === null;
    slot.problem = problem;
    slot.paused = problem?.retry === true;
    this.#shown(slot);
    this.#emit();
  }

  /** What `slot` shows changed: its view's revision moves, and the chart repaints it. */
  #shown(slot: Slot): void {
    slot.shownRev += 1;
    if (slot.placed) this.#options.chart.pineChanged();
  }

  // MARK: The queue and the statuses

  /** Runs `task` after every engine call before it. */
  #enqueue(task: (engine: RuntimeEngine) => Promise<unknown>, failed?: () => void): void {
    this.#queue = this.#queue.then(async () => {
      if (this.#disposed || this.#broken) {
        failed?.();
        return;
      }
      try {
        await task(this.engine());
      } catch {
        failed?.();
        this.#lost();
      }
    });
  }

  /**
   * An engine call threw: the worker was replaced, or the engine is not there. The first time,
   * everything is made again; after that the scripts wait for Try again.
   */
  #lost(): void {
    this.#failures += 1;
    for (const slot of this.#slots.values()) {
      slot.token += 1;
      slot.created = false;
      slot.requested = null;
    }
    if (this.#failures > 1) {
      this.#broken = true;
      const problem = engineProblem(this.#messages());
      for (const slot of this.#slots.values()) {
        if (slot.config.visible) slot.problem = problem;
        slot.busySince = null;
        slot.stopBusy?.();
        slot.stopBusy = null;
      }
    } else {
      this.#reshape();
    }
    this.#emit();
  }

  #messages(): Messages {
    return this.#options.messages?.() ?? en;
  }

  #emit(): void {
    if (this.#disposed) return;
    const now = this.#options.now();
    const statuses = new Map<PineInstanceId, InstanceStatus>();
    for (const slot of this.#slots.values()) {
      if (!slot.config.visible) continue;
      statuses.set(slot.config.id, {
        epoch: slot.epoch,
        busy: isSlow(slot.busySince, now),
        problem: slot.problem,
        declaration: slot.declaration,
      });
    }
    this.#options.onStatus(statuses);
  }
}
