// Framework-free layout session: loads saved layouts from the server, seeds the first layout once
// from legacy `localStorage` Pine instances when the server has none, saves edits debounced with
// optimistic revision checks, reloads cleanly on 409 conflicts without losing the chart, and owns
// layout CRUD and undo/redo. Where each chart is looking is kept too, quietly: a view the person
// moved is written a pause after they stop, with no undo step and without the layout counting as
// changed (`views.ts`).
import type { AddOverlayOptions, AddOverlayOutcome, OverlayCommand } from '@md/core/chart/overlay';
import type { EntityId, MarketRef, Timeframe } from '@md/protocol/base';
import type {
  CanvasSettings,
  ChartConfig,
  ChartId,
  ChartStyle,
  ChartType,
  CreateLayoutBody,
  Layout,
  LayoutContent,
  LayoutLinking,
  LayoutSummary,
  PineInstanceConfig,
  PriceScaleMode,
  SavedViewport,
  TimeSync,
  UpdateLayoutBody,
} from '@md/protocol/layout';
import { isApiFailure } from '../../api/client.ts';
import {
  type LayoutLimits,
  limitCrossed,
  limitMessage,
  NO_EXTRA_LIMITS,
} from '../../app/limits.ts';
import { describeError, en, type Messages } from '../../i18n/index.ts';
import type { Timer } from '../../ws/socket.ts';
import { UndoTimeline } from '../drawing-ui/history.ts';
import {
  addChartToGrid,
  applyGridPreset,
  type ChartSeed,
  createDefaultLayoutContent,
  findActiveChart,
  type GridPreset,
  gridPresetLabel,
  randomChartId,
  removeChartFromGrid,
  sameLayoutContent,
} from './grid.ts';
import { LayoutUndoStack, MAX_LAYOUT_UNDO_STEPS } from './history.ts';
import {
  updateChartMarket,
  updateChartPineInstances,
  updateChartScaleMode,
  updateChartTimeframe,
  updateChartType,
  updateLinking,
  updateTimeSync,
} from './linking.ts';
import { addChartOverlay, editChartOverlays } from './overlays.ts';
import { viewsOf, withViews } from './views.ts';

/** How long (ms) layout edits wait after the last change before `PUT /layouts/:id` runs. */
export const LAYOUT_SAVE_DELAY = 800;

/** How long (ms) after the person last moved a chart its view is written. */
export const VIEW_SAVE_DELAY = 1_000;

/** Name given to the automatically created first layout. */
export const DEFAULT_LAYOUT_NAME = 'Default';

/** Where this browser remembers which layout was last open. */
export const ACTIVE_LAYOUT_STORAGE_KEY = 'md.layout.activeId';

/** Where the active layout's focused chart is kept: `<layout id> <chart id>`. */
export const ACTIVE_CHART_STORAGE_KEY = 'md.layout.activeChart';

export type LayoutLoadPhase = 'loading' | 'ready' | 'failed';
export type LayoutSavePhase = 'saved' | 'waiting' | 'saving' | 'failed';

/**
 * What `flush` came to: `saved`, no edit waits to be written (a conflict may have reloaded the
 * layout instead, which its notice says); `failed`, the edits did not save and wait for a retry,
 * with the save `failed` and its error. Views alone that did not save wait quietly: `saved`.
 */
export type FlushOutcome = 'saved' | 'failed';

/** The actions that open another layout in place of the one open, and so save it first. */
type Leaving = 'switchBlocked' | 'createBlocked' | 'duplicateBlocked';

/** Explicit overrides read from a `/chart?...` link. */
export interface ChartLinkOverrides {
  readonly market?: MarketRef;
  readonly timeframe?: Timeframe;
  readonly chartType?: ChartType;
  readonly scaleMode?: PriceScaleMode;
}

/** Snapshot of layout session state observed by React via `useSyncExternalStore`. */
export interface LayoutSessionState {
  readonly phase: LayoutLoadPhase;
  readonly loadError: string | null;
  readonly layouts: readonly LayoutSummary[];
  readonly active: Layout | null;
  readonly activeChartId: ChartId | null;
  readonly save: LayoutSavePhase;
  readonly saveError: string | null;
  readonly conflictNotice: string | null;
  readonly actionError: string | null;
  readonly busy: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly nextUndoLabel: string | null;
  readonly nextRedoLabel: string | null;
}

export interface LayoutApi {
  listLayouts(signal: AbortSignal): Promise<readonly LayoutSummary[]>;
  getLayout(id: EntityId, signal?: AbortSignal): Promise<Layout>;
  createLayout(body: CreateLayoutBody): Promise<Layout>;
  /** `leaving`: the page is being left, so the request must outlive it (`keepalive`). */
  updateLayout(
    id: EntityId,
    body: UpdateLayoutBody,
    options?: { readonly leaving: boolean },
  ): Promise<Layout>;
  renameLayout(id: EntityId, name: string): Promise<LayoutSummary>;
  duplicateLayout(id: EntityId, name?: string): Promise<Layout>;
  deleteLayout(id: EntityId): Promise<void>;
}

export interface LayoutSessionOptions {
  readonly api: LayoutApi;
  readonly timer: Timer;
  /** Default chart values for a brand-new layout (from user settings / URL defaults). */
  readonly initialSeed: ChartSeed;
  /** Explicit query parameters present on initial open (e.g. a market link). */
  readonly linkOverrides?: ChartLinkOverrides;
  /** Reads the legacy `localStorage` Pine instances once when bootstrapping the first layout. */
  readonly readLegacyPineInstances: () => readonly PineInstanceConfig[];
  readonly newChartId?: () => ChartId;
  readonly storage?: Storage | null;
  /** Mirrors the active chart's Pine instances into memory for legacy store readers. */
  readonly onActiveInstances?: (instances: readonly PineInstanceConfig[]) => void;
  /** Active message catalog reader; defaults to English. */
  readonly messages?: () => Messages;
  /** How much a layout may hold beyond the protocol's bounds; default no more limit. */
  readonly limits?: LayoutLimits;
}

function messageOf(error: unknown, m: Messages): string {
  return describeError(error, m);
}

function toSummary(layout: Layout): LayoutSummary {
  return {
    id: layout.id,
    name: layout.name,
    revision: layout.revision,
    createdAt: layout.createdAt,
    updatedAt: layout.updatedAt,
    chartCount: layout.charts.length,
  };
}

function sortSummaries(summaries: readonly LayoutSummary[]): LayoutSummary[] {
  return [...summaries].sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function extractContent(layout: Layout): LayoutContent {
  const {
    id: _id,
    name: _name,
    revision: _revision,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...rest
  } = layout;
  return rest;
}

function withContent(layout: Layout, content: LayoutContent): Layout {
  return {
    ...layout,
    ...content,
  };
}

/** `content` with chart `chartId` changed by `update`; `content` itself when nothing changed. */
function updateChart(
  content: LayoutContent,
  chartId: ChartId,
  update: (chart: ChartConfig) => ChartConfig,
): LayoutContent {
  let changed = false;
  const charts = content.charts.map((chart) => {
    if (chart.id !== chartId) return chart;
    const next = update(chart);
    if (next !== chart) changed = true;
    return next;
  });
  return changed ? { ...content, charts } : content;
}

/** `chart` with `style`; a style with no field set is left out, as at its default. */
function withStyle(chart: ChartConfig, style: ChartStyle): ChartConfig {
  const { style: _held, ...rest } = chart;
  return Object.keys(style).length === 0 ? rest : { ...rest, style };
}

/** `chart` with `canvas`; a canvas with no field set is left out, as at its default. */
function withCanvas(chart: ChartConfig, canvas: CanvasSettings): ChartConfig {
  const { canvas: _held, ...rest } = chart;
  return Object.keys(canvas).length === 0 ? rest : { ...rest, canvas };
}

function toUpdateBody(layout: Layout, revision: number): UpdateLayoutBody {
  return {
    ...extractContent(layout),
    revision,
  };
}

function applyOverridesToContent(
  content: LayoutContent,
  chartId: ChartId,
  overrides: ChartLinkOverrides,
): LayoutContent {
  let next = content;
  if (overrides.market !== undefined) {
    next = updateChartMarket(next, chartId, overrides.market);
  }
  if (overrides.timeframe !== undefined) {
    next = updateChartTimeframe(next, chartId, overrides.timeframe);
  }
  if (overrides.chartType !== undefined) {
    next = updateChartType(next, chartId, overrides.chartType);
  }
  if (overrides.scaleMode !== undefined) {
    next = updateChartScaleMode(next, chartId, overrides.scaleMode);
  }
  return next;
}

function readRememberedId(storage: Storage | null | undefined): EntityId | null {
  try {
    const value = storage?.getItem(ACTIVE_LAYOUT_STORAGE_KEY);
    return value !== null && value !== undefined && value !== '' ? value : null;
  } catch {
    return null;
  }
}

function writeRememberedId(storage: Storage | null | undefined, id: EntityId): void {
  try {
    storage?.setItem(ACTIVE_LAYOUT_STORAGE_KEY, id);
  } catch {
    // Private browsing or quota full: keep in memory for this visit only.
  }
}

/** The chart last focused in `layout`, when it still has it; else its first chart. */
function rememberedChartOf(storage: Storage | null | undefined, layout: Layout): ChartId | null {
  try {
    const [layoutId, chartId] = (storage?.getItem(ACTIVE_CHART_STORAGE_KEY) ?? '').split(' ');
    const kept = layout.charts.find((chart) => layoutId === layout.id && chart.id === chartId);
    if (kept !== undefined) return kept.id;
  } catch {
    // Unreadable storage: the first chart is focused, as on a first visit.
  }
  return layout.charts[0]?.id ?? null;
}

function writeRememberedChart(
  storage: Storage | null | undefined,
  layoutId: EntityId,
  chartId: ChartId,
): void {
  try {
    storage?.setItem(ACTIVE_CHART_STORAGE_KEY, `${layoutId} ${chartId}`);
  } catch {
    // Private browsing or quota full: keep in memory for this visit only.
  }
}

/** Manages the user's saved layouts, active layout state, debounced persistence, and undo stack. */
export class LayoutSession {
  readonly #options: LayoutSessionOptions;
  readonly #newChartId: () => ChartId;
  /**
   * The order of the page's histories: this layout's steps and the drawings' (`DrawingProvider`
   * joins it), so Undo takes the newest change of all.
   */
  readonly timeline = new UndoTimeline();
  readonly #history = new LayoutUndoStack(MAX_LAYOUT_UNDO_STEPS, this.timeline);
  readonly #listeners = new Set<() => void>();
  #loadController: AbortController | null = null;
  #layouts: LayoutSummary[] = [];
  #active: Layout | null = null;
  #activeChartId: ChartId | null = null;
  #confirmedRevision = 0;
  #dirty = false;
  #cancelSave: (() => void) | null = null;
  /** Views the person moved to, not in `#active` yet: they join it a pause after the last move. */
  #pendingViews = new Map<ChartId, SavedViewport>();
  #cancelViewSave: (() => void) | null = null;
  /** `#active` holds views the server does not have: a quiet save is due. */
  #viewDirty = false;
  #saving: Promise<void> | null = null;
  #phase: LayoutLoadPhase = 'loading';
  #loadError: string | null = null;
  #save: LayoutSavePhase = 'saved';
  #saveError: string | null = null;
  #conflictNotice: string | null = null;
  #actionError: string | null = null;
  #busy = false;
  #disposed = false;
  #state: LayoutSessionState;

  constructor(options: LayoutSessionOptions) {
    this.#options = options;
    this.#newChartId = options.newChartId ?? randomChartId;
    this.#state = this.#snapshot();
    this.timeline.join({
      // A drawing changed: the layout's redo line ends, and Redo says so.
      endRedoLine: () => {
        this.#history.endRedoLine();
        this.#emit();
      },
      clear: () => this.#history.clear(),
    });
  }

  getState = (): LayoutSessionState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Loads layouts from the server (or bootstraps the first layout once when none exist). */
  async start(): Promise<void> {
    if (this.#disposed) return;
    this.#loadController?.abort();
    const controller = new AbortController();
    this.#loadController = controller;
    this.#phase = 'loading';
    this.#loadError = null;
    this.#emit();

    try {
      const listed = sortSummaries(await this.#options.api.listLayouts(controller.signal));
      if (this.#disposed || controller.signal.aborted) return;

      if (listed.length === 0) {
        const legacyInstances = this.#options.readLegacyPineInstances();
        const seed: ChartSeed = {
          market: this.#options.linkOverrides?.market ?? this.#options.initialSeed.market,
          timeframe: this.#options.linkOverrides?.timeframe ?? this.#options.initialSeed.timeframe,
          chartType: this.#options.linkOverrides?.chartType ?? this.#options.initialSeed.chartType,
          scaleMode:
            this.#options.linkOverrides?.scaleMode ??
            this.#options.initialSeed.scaleMode ??
            'regular',
          pineInstances: legacyInstances,
        };
        const content = createDefaultLayoutContent(this.#newChartId(), seed);
        const created = await this.#options.api.createLayout({
          name: DEFAULT_LAYOUT_NAME,
          ...content,
        });
        if (this.#disposed || controller.signal.aborted) return;
        this.#layouts = [toSummary(created)];
        this.#activateLoaded(created);
        this.#phase = 'ready';
        this.#emit();
        return;
      }

      const remembered = readRememberedId(this.#options.storage);
      const targetId =
        remembered !== null && listed.some((item) => item.id === remembered)
          ? remembered
          : (listed[0]?.id ?? '');
      const loaded = await this.#options.api.getLayout(targetId, controller.signal);
      if (this.#disposed || controller.signal.aborted) return;

      this.#layouts = listed;
      this.#activateLoaded(loaded);
      this.#phase = 'ready';

      // Apply any explicit URL link overrides to the active chart without polluting undo history.
      if (this.#options.linkOverrides !== undefined && this.#activeChartId !== null) {
        const before = extractContent(loaded);
        const after = applyOverridesToContent(
          before,
          this.#activeChartId,
          this.#options.linkOverrides,
        );
        if (!sameLayoutContent(before, after)) {
          this.#active = withContent(loaded, after);
          this.#dirty = true;
          this.#save = 'waiting';
          this.#scheduleSave();
        }
      }

      this.#emit();
    } catch (error) {
      if (this.#disposed || controller.signal.aborted) return;
      this.#phase = 'failed';
      this.#loadError = messageOf(error, this.#messages());
      this.#emit();
    }
  }

  /** Stops timers and aborts in-flight loads. Flushes pending edits first if possible. */
  dispose(): void {
    if ((this.#dirty || this.#viewDirty || this.#pendingViews.size > 0) && this.#active !== null) {
      void this.flush();
    }
    this.#disposed = true;
    this.#loadController?.abort();
    this.#loadController = null;
    this.#cancelSave?.();
    this.#cancelSave = null;
    this.#cancelViewSave?.();
    this.#cancelViewSave = null;
    this.#listeners.clear();
  }

  // MARK: Focus & URL sync

  /** Selects which chart cell is focused (not an undoable edit and not saved). */
  setActiveChart(chartId: ChartId): void {
    if (this.#active === null || this.#activeChartId === chartId) return;
    if (!this.#active.charts.some((chart) => chart.id === chartId)) return;
    this.#focus(chartId);
    this.#syncActiveInstances();
    this.#emit();
  }

  /** Applies an external `/chart?...` link navigation to the active chart. */
  applyLink(overrides: ChartLinkOverrides): boolean {
    if (this.#active === null || this.#activeChartId === null) return false;
    const targetId = this.#activeChartId;
    return this.#edit(this.#messages().layout.undo.steps.changeMarket, (content) =>
      applyOverridesToContent(content, targetId, overrides),
    );
  }

  // MARK: Chart & layout edits (each records an undo step and debounces a save)

  setMarket(chartId: ChartId, market: MarketRef, title?: string): boolean {
    return this.#edit(this.#messages().layout.undo.steps.changeMarket, (content) =>
      updateChartMarket(content, chartId, market, title),
    );
  }

  setTimeframe(chartId: ChartId, timeframe: Timeframe): boolean {
    return this.#edit(this.#messages().layout.undo.steps.changeTimeframe, (content) =>
      updateChartTimeframe(content, chartId, timeframe),
    );
  }

  setChartType(chartId: ChartId, chartType: ChartType): boolean {
    return this.#edit(this.#messages().layout.undo.steps.changeChartType, (content) =>
      updateChartType(content, chartId, chartType),
    );
  }

  setScaleMode(chartId: ChartId, scaleMode: PriceScaleMode): boolean {
    return this.#edit(this.#messages().layout.undo.steps.changePriceScale, (content) =>
      updateChartScaleMode(content, chartId, scaleMode),
    );
  }

  /**
   * The chart's style from its settings dialog (`ChartConfig.style`, sparse). The changes of one
   * opening of the dialog, named by `burst`, are one undo step.
   */
  setChartStyle(chartId: ChartId, style: ChartStyle, burst: string): boolean {
    return this.#edit(
      this.#messages().layout.undo.steps.changeChartSettings,
      (content) => updateChart(content, chartId, (chart) => withStyle(chart, style)),
      undefined,
      burst,
    );
  }

  /** The chart's canvas from its settings dialog (`ChartConfig.canvas`), as `setChartStyle`. */
  setChartCanvas(chartId: ChartId, canvas: CanvasSettings, burst: string): boolean {
    return this.#edit(
      this.#messages().layout.undo.steps.changeChartSettings,
      (content) => updateChart(content, chartId, (chart) => withCanvas(chart, canvas)),
      undefined,
      burst,
    );
  }

  /**
   * Where the person moved chart `chartId`'s view to. It is no edit: no undo step, the layout not
   * marked changed. It is written a pause after the last move (`VIEW_SAVE_DELAY`), and before
   * anything else is.
   */
  setViewport(chartId: ChartId, viewport: SavedViewport): void {
    if (this.#disposed || this.#active === null) return;
    if (!this.#active.charts.some((chart) => chart.id === chartId)) return;
    this.#pendingViews.set(chartId, viewport);
    this.#cancelViewSave?.();
    this.#cancelViewSave = this.#options.timer(VIEW_SAVE_DELAY, () => {
      this.#cancelViewSave = null;
      if (!this.#takeViews()) return;
      this.#emit();
      void this.#saveNow();
    });
  }

  setPineInstances(chartId: ChartId, instances: readonly PineInstanceConfig[]): boolean {
    return this.#edit(this.#messages().layout.undo.steps.updateIndicators, (content) =>
      updateChartPineInstances(content, chartId, instances),
    );
  }

  setGridPreset(preset: GridPreset): boolean {
    const m = this.#messages();
    return this.#edit(m.layout.undo.steps.grid(gridPresetLabel(preset, m)), (content) =>
      applyGridPreset(content, preset, this.#newChartId, this.#activeChartId),
    );
  }

  addChart(): ChartId | null {
    let addedId: ChartId | null = null;
    const added = this.#edit(
      this.#messages().layout.undo.steps.addChart,
      (content) => {
        const result = addChartToGrid(content, this.#newChartId, this.#activeChartId);
        addedId = result.addedId;
        return result.content;
      },
      () => addedId,
    );
    return added ? addedId : null;
  }

  removeChart(chartId: ChartId): boolean {
    return this.#edit(
      this.#messages().layout.undo.steps.removeChart,
      (content) => removeChartFromGrid(content, chartId).content,
    );
  }

  setLinking(patch: Partial<LayoutLinking>): boolean {
    return this.#edit(this.#messages().layout.undo.steps.changeLinking, (content) =>
      updateLinking(content, patch, this.#activeChartId),
    );
  }

  setTimeSync(patch: Partial<TimeSync>): boolean {
    return this.#edit(this.#messages().layout.undo.steps.changeTimeSync, (content) =>
      updateTimeSync(content, patch),
    );
  }

  addOverlay(chartId: ChartId, market: MarketRef, options?: AddOverlayOptions): AddOverlayOutcome {
    let outcome: AddOverlayOutcome = { kind: 'main_market' };
    this.#edit(this.#messages().layout.undo.steps.addCompare, (content) => {
      const result = addChartOverlay(content, chartId, market, options);
      outcome = result.outcome;
      return result.content;
    });
    return outcome;
  }

  editOverlay(chartId: ChartId, command: OverlayCommand): boolean {
    return this.#edit(
      this.#messages().layout.undo.steps.editCompare,
      (content) => editChartOverlays(content, chartId, command).content,
    );
  }

  // MARK: Undo / redo

  /** When the step `undo` would take back was taken (`timeline`); `null` with none. */
  get undoStamp(): number | null {
    return this.#history.undoStamp;
  }

  /** When the step `redo` would put again was first taken; `null` with none. */
  get redoStamp(): number | null {
    return this.#history.redoStamp;
  }

  undo(): boolean {
    if (this.#active === null) return false;
    const step = this.#history.undo();
    if (step === null) return false;
    this.#applyStep(step.before, step.activeBefore);
    return true;
  }

  redo(): boolean {
    if (this.#active === null) return false;
    const step = this.#history.redo();
    if (step === null) return false;
    this.#applyStep(step.after, step.activeAfter);
    return true;
  }

  // MARK: Layout CRUD (switch, create, rename, duplicate, delete)

  async switchLayout(id: EntityId): Promise<boolean> {
    if (this.#active?.id === id) return true;
    return this.#runAction(async () => {
      if (!(await this.#saveBeforeLeaving('switchBlocked'))) return false;
      const loaded = await this.#options.api.getLayout(id);
      if (this.#disposed) return false;
      this.#upsertSummary(toSummary(loaded));
      this.#activateLoaded(loaded);
      return true;
    });
  }

  async createLayout(name: string): Promise<Layout | null> {
    let created: Layout | null = null;
    await this.#runAction(async () => {
      if (!(await this.#saveBeforeLeaving('createBlocked'))) return false;
      const activeChart =
        this.#active === null ? undefined : findActiveChart(this.#active, this.#activeChartId);
      const seed: ChartSeed = {
        market: activeChart?.market ?? this.#options.initialSeed.market,
        timeframe: activeChart?.timeframe ?? this.#options.initialSeed.timeframe,
        chartType: activeChart?.chartType ?? this.#options.initialSeed.chartType,
        scaleMode: 'regular',
        pineInstances: [],
      };
      const content = createDefaultLayoutContent(this.#newChartId(), seed);
      created = await this.#options.api.createLayout({ name, ...content });
      if (this.#disposed) return false;
      this.#upsertSummary(toSummary(created));
      this.#activateLoaded(created);
      return true;
    });
    return created;
  }

  async renameLayout(id: EntityId, name: string): Promise<boolean> {
    return this.#runAction(async () => {
      if (this.#active?.id === id) await this.flush();
      const summary = await this.#options.api.renameLayout(id, name);
      if (this.#disposed) return false;
      this.#upsertSummary(summary);
      if (this.#active?.id === id) {
        this.#active = {
          ...this.#active,
          name: summary.name,
          revision: summary.revision,
          updatedAt: summary.updatedAt,
        };
        this.#confirmedRevision = summary.revision;
      }
      return true;
    });
  }

  async duplicateLayout(id: EntityId, name?: string): Promise<Layout | null> {
    let copy: Layout | null = null;
    await this.#runAction(async () => {
      // The copy opens in place of the layout open, whichever is copied: its edits are saved first,
      // and go into the copy when it is the one copied.
      if (!(await this.#saveBeforeLeaving('duplicateBlocked'))) return false;
      copy = await this.#options.api.duplicateLayout(id, name);
      if (this.#disposed) return false;
      this.#upsertSummary(toSummary(copy));
      this.#activateLoaded(copy);
      return true;
    });
    return copy;
  }

  async deleteLayout(id: EntityId): Promise<boolean> {
    return this.#runAction(async () => {
      if (this.#active?.id === id) {
        this.#cancelSave?.();
        this.#cancelSave = null;
        this.#dirty = false;
      }
      await this.#options.api.deleteLayout(id);
      if (this.#disposed) return false;
      this.#layouts = this.#layouts.filter((item) => item.id !== id);
      if (this.#active?.id === id) {
        const next = this.#layouts[0];
        if (next !== undefined) {
          const loaded = await this.#options.api.getLayout(next.id);
          if (this.#disposed) return false;
          this.#upsertSummary(toSummary(loaded));
          this.#activateLoaded(loaded);
        } else {
          // Never leave the chart page without an active layout; seed a fresh empty one.
          const content = createDefaultLayoutContent(this.#newChartId(), {
            ...this.#options.initialSeed,
            pineInstances: [],
          });
          const created = await this.#options.api.createLayout({
            name: DEFAULT_LAYOUT_NAME,
            ...content,
          });
          if (this.#disposed) return false;
          this.#layouts = [toSummary(created)];
          this.#activateLoaded(created);
        }
      }
      return true;
    });
  }

  // MARK: Persistence & notices

  /**
   * Saves any pending edits immediately: the Save control, Ctrl+S, a layout switch, rename or
   * duplicate, and the page being left (`leaving`, whose save must outlive the page).
   */
  async flush(options: { readonly leaving?: boolean } = {}): Promise<FlushOutcome> {
    this.#cancelSave?.();
    this.#cancelSave = null;
    this.#cancelViewSave?.();
    this.#cancelViewSave = null;
    if (this.#takeViews()) this.#emit();
    if (this.#saving !== null) {
      await this.#saving;
    }
    if (this.#dirty || this.#viewDirty) {
      await this.#saveNow(options.leaving === true);
    }
    return this.#dirty ? 'failed' : 'saved';
  }

  /** Retries a failed save. */
  retrySave(): void {
    if (this.#disposed || this.#active === null || !this.#dirty) return;
    void this.#saveNow();
  }

  dismissConflict(): void {
    if (this.#conflictNotice === null) return;
    this.#conflictNotice = null;
    this.#emit();
  }

  dismissActionError(): void {
    if (this.#actionError === null) return;
    this.#actionError = null;
    this.#emit();
  }

  // MARK: Internals

  /**
   * Saves the open layout's edits before another layout opens in its place, and says whether it
   * may. When they do not save, the layout stays open with its edits, their error and their undo
   * (`#activateLoaded` would drop them all), and the action error says why and how to go on.
   */
  async #saveBeforeLeaving(action: Leaving): Promise<boolean> {
    if ((await this.flush()) === 'saved') return true;
    this.#actionError = this.#messages().layout.session[action](this.#active?.name ?? '');
    return false;
  }

  /** Focuses `chartId` and remembers it for the next session of this layout. */
  #focus(chartId: ChartId | null): void {
    this.#activeChartId = chartId;
    if (this.#active !== null && chartId !== null) {
      writeRememberedChart(this.#options.storage, this.#active.id, chartId);
    }
  }

  #activateLoaded(layout: Layout): void {
    this.#cancelSave?.();
    this.#cancelSave = null;
    this.#cancelViewSave?.();
    this.#cancelViewSave = null;
    this.#pendingViews.clear();
    this.#viewDirty = false;
    this.#active = layout;
    this.#activeChartId = rememberedChartOf(this.#options.storage, layout);
    this.#confirmedRevision = layout.revision;
    this.#dirty = false;
    this.#save = 'saved';
    this.#saveError = null;
    this.#conflictNotice = null;
    this.#actionError = null;
    // Another layout: the steps of the one before go, its drawings' too.
    this.timeline.clear();
    writeRememberedId(this.#options.storage, layout.id);
    this.#syncActiveInstances();
  }

  #edit(
    label: string,
    transform: (content: LayoutContent) => LayoutContent,
    nextActive?: () => ChartId | null,
    burst?: string,
  ): boolean {
    if (this.#active === null || this.#activeChartId === null) return false;
    // The views moved to so far are where the edit starts from, and go with its save.
    this.#takeViews();
    const before = extractContent(this.#active);
    const activeBefore = this.#activeChartId;
    const after = transform(before);
    if (sameLayoutContent(before, after)) return false;
    // An edit past the app's limits is refused, and says which.
    const limits = this.#options.limits ?? NO_EXTRA_LIMITS;
    const crossed = limitCrossed(limits, before, after);
    if (crossed !== null) {
      this.#actionError = limitMessage(crossed, limits, this.#messages());
      this.#emit();
      return false;
    }

    const requestedActive = nextActive?.() ?? activeBefore;
    const activeAfter =
      after.charts.find((chart) => chart.id === requestedActive)?.id ??
      after.charts[0]?.id ??
      activeBefore;

    this.#history.record({
      before,
      after,
      activeBefore,
      activeAfter,
      label,
      ...(burst === undefined ? {} : { burst }),
    });
    this.#active = withContent(this.#active, after);
    this.#focus(activeAfter);
    this.#conflictNotice = null;
    this.#actionError = null;
    this.#updateSummaryChartCount(this.#active.id, after.charts.length);
    this.#syncActiveInstances();
    this.#markDirty();
    this.#emit();
    return true;
  }

  #applyStep(step: LayoutContent, targetActive: ChartId): void {
    if (this.#active === null) return;
    // Undo puts edits back, not views: each chart stays where it is looking.
    this.#takeViews();
    const content = withViews(step, viewsOf(this.#active));
    const activeId =
      content.charts.find((chart) => chart.id === targetActive)?.id ??
      content.charts[0]?.id ??
      this.#activeChartId;
    this.#active = withContent(this.#active, content);
    this.#focus(activeId);
    this.#conflictNotice = null;
    this.#updateSummaryChartCount(this.#active.id, content.charts.length);
    this.#syncActiveInstances();
    this.#markDirty();
    this.#emit();
  }

  /**
   * Puts the views moved to since the last save into `#active`, and says whether one moved there.
   * The listeners are not told: the caller tells them.
   */
  #takeViews(): boolean {
    if (this.#pendingViews.size === 0 || this.#active === null) return false;
    const views = this.#pendingViews;
    this.#pendingViews = new Map();
    const next = withViews(extractContent(this.#active), views);
    if (next.charts === this.#active.charts) return false;
    this.#active = withContent(this.#active, next);
    this.#viewDirty = true;
    return true;
  }

  #markDirty(): void {
    this.#dirty = true;
    this.#save = this.#saving === null ? 'waiting' : 'saving';
    this.#saveError = null;
    this.#scheduleSave();
  }

  #scheduleSave(): void {
    this.#cancelSave?.();
    this.#cancelSave = this.#options.timer(LAYOUT_SAVE_DELAY, () => {
      this.#cancelSave = null;
      void this.#saveNow();
    });
  }

  async #saveNow(leaving = false): Promise<void> {
    if (this.#saving !== null) return;
    if ((!this.#dirty && !this.#viewDirty) || this.#active === null) return;

    const run = async (): Promise<void> => {
      while ((this.#dirty || this.#viewDirty) && this.#active !== null) {
        const snapshot = this.#active;
        const revision = this.#confirmedRevision;
        // Only views to write: the save shows nowhere, and one that fails waits for the next.
        const quiet = !this.#dirty;
        this.#dirty = false;
        this.#viewDirty = false;
        if (!quiet) {
          this.#save = 'saving';
          this.#saveError = null;
          this.#emit();
        }

        try {
          const saved = await this.#options.api.updateLayout(
            snapshot.id,
            toUpdateBody(snapshot, revision),
            { leaving },
          );
          if (this.#active?.id !== snapshot.id) return;
          this.#confirmedRevision = saved.revision;
          this.#active = {
            ...this.#active,
            revision: saved.revision,
            updatedAt: saved.updatedAt,
          };
          this.#upsertSummary(toSummary(this.#active));
          if (!this.#dirty) {
            this.#save = 'saved';
            this.#saveError = null;
          }
          if (!this.#disposed) this.#emit();
        } catch (error) {
          if (this.#active?.id !== snapshot.id) return;
          if (isApiFailure(error, 'revision_conflict')) {
            // Only views to write: another tab's edits are taken, and the views written over them.
            const views = quiet ? viewsOf(snapshot) : null;
            if (await this.#reloadAfterConflict(snapshot.id, views)) continue;
            return;
          }
          if (quiet) {
            this.#viewDirty = true;
            return;
          }
          this.#dirty = true;
          this.#save = 'failed';
          this.#saveError = messageOf(error, this.#messages());
          if (!this.#disposed) this.#emit();
          return;
        }
      }
    };

    this.#saving = run().finally(() => {
      this.#saving = null;
    });
    await this.#saving;
  }

  /**
   * Reloads the layout from the server after a 409 conflict while keeping the chart view mounted
   * and interactive. With `views`, only views were being written: they are put over the fresh
   * layout to be written again, and the reload is said only when its content is not this tab's.
   * Returns whether views wait to be written.
   */
  async #reloadAfterConflict(
    id: EntityId,
    views: ReadonlyMap<ChartId, SavedViewport | undefined> | null,
  ): Promise<boolean> {
    this.#cancelSave?.();
    this.#cancelSave = null;
    this.#dirty = false;
    try {
      const fresh = await this.#options.api.getLayout(id);
      if (this.#disposed || this.#active?.id !== id) return false;
      const keepActive =
        this.#activeChartId !== null && fresh.charts.some((c) => c.id === this.#activeChartId)
          ? this.#activeChartId
          : (fresh.charts[0]?.id ?? null);
      const elsewhere = !sameLayoutContent(extractContent(this.#active), extractContent(fresh));
      const kept = views === null ? extractContent(fresh) : withViews(extractContent(fresh), views);
      this.#active = withContent(fresh, kept);
      this.#focus(keepActive);
      this.#confirmedRevision = fresh.revision;
      if (views === null || elsewhere) {
        this.#history.clear();
        this.#conflictNotice = this.#messages().layout.session.conflictReloaded;
      }
      this.#save = 'saved';
      this.#saveError = null;
      this.#viewDirty = kept.charts !== fresh.charts;
      this.#upsertSummary(toSummary(fresh));
      this.#syncActiveInstances();
      this.#emit();
      return this.#viewDirty;
    } catch (error) {
      if (this.#disposed) return false;
      if (isApiFailure(error, 'not_found')) {
        await this.#recoverFromRemoteDelete(id);
        return false;
      }
      if (views !== null) {
        // The views wait for the next save.
        this.#viewDirty = true;
        return false;
      }
      this.#dirty = true;
      this.#save = 'failed';
      this.#saveError = messageOf(error, this.#messages());
      this.#emit();
      return false;
    }
  }

  async #recoverFromRemoteDelete(deletedId: EntityId): Promise<void> {
    try {
      const controller = new AbortController();
      const listed = sortSummaries(await this.#options.api.listLayouts(controller.signal));
      if (this.#disposed) return;
      this.#layouts = listed.filter((item) => item.id !== deletedId);
      const next = this.#layouts[0];
      if (next !== undefined) {
        const loaded = await this.#options.api.getLayout(next.id);
        if (this.#disposed) return;
        this.#activateLoaded(loaded);
      } else {
        const content = createDefaultLayoutContent(this.#newChartId(), {
          ...this.#options.initialSeed,
          pineInstances: [],
        });
        const created = await this.#options.api.createLayout({
          name: DEFAULT_LAYOUT_NAME,
          ...content,
        });
        if (this.#disposed) return;
        this.#layouts = [toSummary(created)];
        this.#activateLoaded(created);
      }
      this.#conflictNotice = this.#messages().layout.session.conflictDeleted;
      this.#emit();
    } catch (error) {
      if (this.#disposed) return;
      this.#save = 'failed';
      this.#saveError = messageOf(error, this.#messages());
      this.#emit();
    }
  }

  async #runAction(fn: () => Promise<boolean>): Promise<boolean> {
    if (this.#disposed || this.#busy) return false;
    this.#busy = true;
    this.#actionError = null;
    this.#emit();
    try {
      const ok = await fn();
      return ok;
    } catch (error) {
      if (!this.#disposed) {
        this.#actionError = messageOf(error, this.#messages());
      }
      return false;
    } finally {
      this.#busy = false;
      if (!this.#disposed) this.#emit();
    }
  }

  #messages(): Messages {
    return this.#options.messages?.() ?? en;
  }

  #upsertSummary(summary: LayoutSummary): void {
    const others = this.#layouts.filter((item) => item.id !== summary.id);
    this.#layouts = sortSummaries([summary, ...others]);
  }

  #updateSummaryChartCount(id: EntityId, chartCount: number): void {
    this.#layouts = this.#layouts.map((item) => (item.id === id ? { ...item, chartCount } : item));
  }

  #syncActiveInstances(): void {
    if (this.#active === null) return;
    const chart = findActiveChart(this.#active, this.#activeChartId);
    if (chart !== undefined) {
      this.#options.onActiveInstances?.(chart.pineInstances);
    }
  }

  #snapshot(): LayoutSessionState {
    return {
      phase: this.#phase,
      loadError: this.#loadError,
      layouts: this.#layouts,
      active: this.#active,
      activeChartId: this.#activeChartId,
      save: this.#save,
      saveError: this.#saveError,
      conflictNotice: this.#conflictNotice,
      actionError: this.#actionError,
      busy: this.#busy,
      canUndo: this.#history.canUndo,
      canRedo: this.#history.canRedo,
      nextUndoLabel: this.#history.nextUndoLabel,
      nextRedoLabel: this.#history.nextRedoLabel,
    };
  }

  #emit(): void {
    this.#state = this.#snapshot();
    for (const listener of this.#listeners) listener();
  }
}

/** Active chart of `state`, or `null` before the layout loads. */
export function activeChartOf(state: LayoutSessionState): ChartConfig | null {
  if (state.active === null) return null;
  return findActiveChart(state.active, state.activeChartId) ?? null;
}
