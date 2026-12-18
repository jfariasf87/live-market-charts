// Ported from DegenView src/workspace/undo.rs (`apply_drawing_commands`, `step_through`) and
// src/workspace/drawing/tools.rs (`hide_all`, `reveal_all`) (GPL-3.0-only).
// One market's drawings on one chart: read from the server, edited by command batches (the chart's
// own, the toolbar's, the menus', undo and redo), handed to the chart at once, and saved back.
// Framework-free, over the routes and a timer, so it runs in a test as it runs in the page.
//
// Saving is debounced and revision-safe. The set the server last confirmed is kept with its
// revision, and every batch since is queued. A save sends the set as it is now with the confirmed
// revision; when someone else wrote since (409 `revision_conflict`), the newer set is read and the
// queued batches are applied to it again, as `PUT /drawings` asks, then sent. A save that fails
// otherwise keeps its batches and says so, with a way to try again.
import type { ChartHandle } from '@md/chart/api';
import { applyBatch } from '@md/core/drawing/model';
import { marketKey } from '@md/core/market/instrument';
import type { MarketRef } from '@md/protocol/base';
import {
  type Drawing,
  type DrawingCommandBatch,
  isReadableDrawing,
  type MarketDrawings,
  type ReplaceDrawingsBody,
  type StoredDrawing,
} from '@md/protocol/drawing';
import { isApiFailure } from '../../api/client.ts';
import { describeError, en, type Messages } from '../../i18n/index.ts';
import { type DrawingStep, mergedRestyle, restyledDrawing, type UndoHistory } from './history.ts';

/** How long (ms) the drawings wait after the last change before they are saved. */
export const SAVE_DELAY = 800;
/** How many times in a row a save meets a newer set before it says it could not save. */
const MAX_CONFLICTS = 3;

/** Waits `ms`, then calls back; the function returned cancels it. */
export type Timer = (ms: number, callback: () => void) => () => void;

/** Whether the drawings are read: until then nothing can be drawn. */
export type SessionPhase = 'loading' | 'ready' | 'failed';
/** Where the last change is: on the server, waiting to go, going, or not saved. */
export type SavePhase = 'saved' | 'waiting' | 'saving' | 'failed';

/** What the page shows of the session. A new object whenever anything in it changes. */
export interface SessionState {
  readonly phase: SessionPhase;
  /** Why the drawings did not load, in the person's words. */
  readonly loadError: string | null;
  /** The market's set as it is now, bottom first, rows a newer version wrote included. */
  readonly drawings: readonly StoredDrawing[];
  readonly save: SavePhase;
  /** Why the last save failed, in the person's words. */
  readonly saveError: string | null;
  /** Every drawing is out of sight (the rail's eye): a view, never saved. */
  readonly hideAll: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

/** What a session reads and writes through. */
export interface DrawingSessionOptions {
  readonly market: MarketRef;
  readonly load: (signal: AbortSignal) => Promise<MarketDrawings>;
  /** `leaving`: the page is being left, so the request must outlive it (`keepalive`). */
  readonly save: (
    body: ReplaceDrawingsBody,
    options: { readonly leaving: boolean },
  ) => Promise<MarketDrawings>;
  readonly history: UndoHistory<DrawingStep>;
  /** The clock a burst of restyles is measured with, in milliseconds. */
  readonly now: () => number;
  readonly timer: Timer;
  /** Current message catalog for formatting error descriptions. */
  readonly messages?: () => Messages;
}

/** The part of the chart a session drives. */
export type SessionChart = Pick<ChartHandle, 'setDrawings' | 'on'>;

function messageOf(error: unknown, messages: Messages): string {
  return describeError(error, messages);
}

/** The batches applied in turn to `drawings`. */
function replayed(
  drawings: readonly StoredDrawing[],
  batches: readonly DrawingCommandBatch[],
): StoredDrawing[] {
  return batches.reduce<StoredDrawing[]>(
    (list, batch) => applyBatch(list, batch).drawings,
    [...drawings],
  );
}

/** One market's drawings. */
export class DrawingSession {
  readonly key: string;
  readonly #options: DrawingSessionOptions;
  readonly #listeners = new Set<() => void>();
  readonly #loading = new AbortController();
  #confirmed: MarketDrawings | null = null;
  #queue: DrawingCommandBatch[] = [];
  #drawings: readonly StoredDrawing[] = [];
  #preview: Drawing | null = null;
  #state: SessionState;
  #chart: SessionChart | null = null;
  #unbind: () => void = () => {};
  #cancelSave: (() => void) | null = null;
  #saving: Promise<void> | null = null;
  #disposed = false;

  constructor(options: DrawingSessionOptions) {
    this.#options = options;
    this.key = marketKey(options.market);
    this.#state = {
      phase: 'loading',
      loadError: null,
      drawings: [],
      save: 'saved',
      saveError: null,
      hideAll: false,
      canUndo: false,
      canRedo: false,
    };
  }

  /** What the page shows now. */
  getState = (): SessionState => this.#state;

  /** Hears every change; the function returned stops it. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Reads the market's set from the server. */
  async start(): Promise<void> {
    this.#update({ phase: 'loading', loadError: null });
    try {
      const set = await this.#options.load(this.#loading.signal);
      if (this.#disposed) return;
      this.#confirmed = set;
      this.#queue = [];
      this.#drawings = set.drawings;
      this.#update({ phase: 'ready' });
      this.#show();
    } catch (error) {
      if (this.#disposed || (isApiFailure(error) && error.kind === 'aborted')) return;
      this.#update({
        phase: 'failed',
        loadError: messageOf(error, this.#options.messages?.() ?? en),
      });
    }
  }

  /**
   * Shows the set on `chart` and takes the batches it sends. The commands are applied in the
   * listener, and the set handed back before it returns, as the chart asks.
   */
  bind(chart: SessionChart): () => void {
    this.#unbind();
    this.#chart = chart;
    const stop = chart.on('drawingCommands', (batch) => this.apply(batch));
    this.#unbind = () => {
      stop();
      if (this.#chart === chart) this.#chart = null;
    };
    this.#show();
    return () => this.#unbind();
  }

  /** The set as it is now. */
  get drawings(): readonly StoredDrawing[] {
    return this.#drawings;
  }

  /**
   * Applies one user action: one undo step (a lone restyle within the window of the last one of
   * the same drawing is part of it). Returns whether it changed anything: a batch that changes
   * nothing is no step. Nothing is applied before the set is read.
   */
  apply(batch: DrawingCommandBatch): boolean {
    const inverse = this.#applyNow(batch);
    const history = this.#options.history;
    if (inverse === null) {
      if (restyledDrawing(batch) === null) history.endRun();
      return false;
    }
    const restyled = restyledDrawing(batch);
    const step: DrawingStep = { kind: 'drawings', market: this.key, forward: batch, inverse };
    if (restyled === null) history.record(step);
    else
      history.record(
        step,
        { key: `${this.key}:${restyled}`, at: this.#options.now() },
        mergedRestyle,
      );
    this.#afterEdit();
    return true;
  }

  /** Takes back the newest step of this market (`step_through`); `false` when there is none. */
  undo(): boolean {
    return this.#step(true);
  }

  redo(): boolean {
    return this.#step(false);
  }

  /** Hides every drawing from sight, or shows them again. Nothing is saved. */
  setHideAll(hideAll: boolean): void {
    if (this.#state.hideAll === hideAll) return;
    this.#update({ hideAll });
    this.#show();
  }

  /**
   * Shows `draft` on the chart in place of the stored drawing of its id (the properties dialog's
   * working copy, shown live); `null` shows the stored one again. Nothing is saved.
   */
  setPreview(draft: Drawing | null): void {
    this.#preview = draft;
    this.#show();
  }

  /**
   * Saves now what waits to be saved; resolves when nothing is left in flight. `leaving`: the page
   * is being left, and the save must outlive it.
   */
  async flush(options: { readonly leaving?: boolean } = {}): Promise<void> {
    this.#cancelSave?.();
    this.#cancelSave = null;
    await this.#save(options.leaving === true);
  }

  /** Tries the failed save again at once. */
  retrySave(): void {
    void this.flush();
  }

  /** The chart goes, or the market changes: what waits is saved, and nothing more is heard. */
  dispose(): void {
    this.#disposed = true;
    this.#unbind();
    this.#loading.abort();
    this.#listeners.clear();
    void this.flush();
  }

  // MARK: Internals

  /** Applies `batch` to the set now; returns its inverse, or `null` when nothing changed. */
  #applyNow(batch: DrawingCommandBatch): DrawingCommandBatch | null {
    if (this.#state.phase !== 'ready') return null;
    const result = applyBatch(this.#drawings, batch);
    if (!result.changed) return null;
    this.#drawings = result.drawings;
    this.#queue.push(batch);
    // A drawing placed or copied while everything is hidden would be out of sight and reach.
    if (batch.some((command) => command.kind === 'create' || command.kind === 'duplicate')) {
      this.#update({ hideAll: false });
    }
    this.#show();
    this.#scheduleSave();
    return result.inverse;
  }

  #step(undoing: boolean): boolean {
    if (this.#state.phase !== 'ready') return false;
    const history = this.#options.history;
    const ours = (step: DrawingStep) => step.kind === 'drawings' && step.market === this.key;
    const step = undoing ? history.undo(ours) : history.redo(ours);
    if (step === null) return false;
    this.#applyNow(undoing ? step.inverse : step.forward);
    this.#afterEdit();
    return true;
  }

  #afterEdit(): void {
    const history = this.#options.history;
    this.#update({ canUndo: history.canUndo, canRedo: history.canRedo });
  }

  /** The set as the chart shows it: everything hidden while the eye is shut, a draft in place. */
  #view(): readonly StoredDrawing[] {
    const preview = this.#preview;
    const hideAll = this.#state.hideAll;
    if (preview === null && !hideAll) return this.#drawings;
    return this.#drawings.map((row) => {
      const shown = preview !== null && row.id === preview.id ? preview : row;
      return hideAll && isReadableDrawing(shown) ? { ...shown, hidden: true } : shown;
    });
  }

  /**
   * Hands the chart the set. A session is one market's and starts empty, so until its set is read
   * the chart shows none, never another market's.
   */
  #show(): void {
    this.#update({ drawings: this.#drawings });
    this.#chart?.setDrawings(this.#view());
  }

  #scheduleSave(): void {
    this.#cancelSave?.();
    this.#update({ save: this.#saving === null ? 'waiting' : 'saving', saveError: null });
    this.#cancelSave = this.#options.timer(SAVE_DELAY, () => {
      this.#cancelSave = null;
      void this.#save();
    });
  }

  /**
   * Sends what is queued, one save at a time: a batch that comes while one is in flight waits for
   * its own turn (its timer runs meanwhile).
   */
  async #save(leaving = false): Promise<void> {
    while (this.#saving !== null) await this.#saving;
    if (this.#queue.length === 0 || this.#confirmed === null) return;
    const run = this.#send(leaving);
    this.#saving = run;
    try {
      await run;
    } finally {
      this.#saving = null;
    }
  }

  async #send(leaving: boolean): Promise<void> {
    for (let conflicts = 0; ; conflicts += 1) {
      const confirmed = this.#confirmed;
      if (confirmed === null) return;
      const sent = this.#queue.length;
      this.#update({ save: 'saving', saveError: null });
      try {
        const saved = await this.#options.save(
          {
            market: confirmed.market,
            revision: confirmed.revision,
            drawings: [...this.#drawings],
          },
          { leaving },
        );
        this.#confirmed = saved;
        this.#queue = this.#queue.slice(sent);
        this.#rebase(saved.drawings);
        this.#update({ save: this.#queue.length === 0 ? 'saved' : 'waiting' });
        return;
      } catch (error) {
        if (isApiFailure(error, 'revision_conflict') && conflicts + 1 < MAX_CONFLICTS) {
          // Someone wrote the set since it was read: this market's batches go again on theirs.
          try {
            const newer = await this.#options.load(new AbortController().signal);
            this.#confirmed = newer;
            this.#rebase(newer.drawings);
            continue;
          } catch (reading) {
            this.#update({
              save: 'failed',
              saveError: messageOf(reading, this.#options.messages?.() ?? en),
            });
            return;
          }
        }
        this.#update({
          save: 'failed',
          saveError: messageOf(error, this.#options.messages?.() ?? en),
        });
        return;
      }
    }
  }

  /** The queued batches applied to `base`, the set the server holds; shown when it differs. */
  #rebase(base: readonly StoredDrawing[]): void {
    const next = replayed(base, this.#queue);
    if (JSON.stringify(next) === JSON.stringify(this.#drawings)) return;
    this.#drawings = next;
    this.#show();
  }

  #update(change: Partial<SessionState>): void {
    const next = { ...this.#state, ...change };
    const keys = Object.keys(change) as (keyof SessionState)[];
    if (keys.every((key) => Object.is(next[key], this.#state[key]))) return;
    this.#state = next;
    for (const listener of [...this.#listeners]) listener();
  }
}
