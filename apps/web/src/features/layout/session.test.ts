// Deterministic unit tests for `LayoutSession`: initial bootstrap & single-time legacy Pine
// handoff, debounced saves with revision tracking, 409 conflict reload without losing the chart,
// layout CRUD (create, rename, duplicate, delete, switch), undo/redo, and failure recovery.
import type { ErrorCode } from '@md/protocol/errors';
import {
  DEFAULT_LAYOUT_LINKING,
  DEFAULT_TIME_SYNC,
  type Layout,
  type LayoutSummary,
  type PineInstanceConfig,
  type UpdateLayoutBody,
} from '@md/protocol/layout';
import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../api/client.ts';
import { FakeTimers, problemOf } from '../../app/testing.tsx';
import { type DrawingStep, UndoHistory } from '../drawing-ui/history.ts';
import { createDefaultLayoutContent, GRID_PRESETS } from './grid.ts';
import {
  ACTIVE_CHART_STORAGE_KEY,
  ACTIVE_LAYOUT_STORAGE_KEY,
  activeChartOf,
  LAYOUT_SAVE_DELAY,
  type LayoutApi,
  LayoutSession,
  VIEW_SAVE_DELAY,
} from './session.ts';

const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;
const ETH = { source: 'binance', symbol: 'ETHUSDT' } as const;

function script(id: string): PineInstanceConfig {
  return {
    id,
    name: `Script ${id}`,
    source: '//@version=6\nindicator("S", overlay = true)\nplot(close)\n',
    inputs: {},
    styleOverrides: {},
    visible: true,
    visualOrder: 'script',
    paneCollapsed: false,
  };
}

class MemoryLayoutApi implements LayoutApi {
  layouts: Layout[];
  puts: { readonly id: string; readonly body: UpdateLayoutBody }[] = [];
  failUpdate: ErrorCode | null = null;
  failList: ErrorCode | null = null;
  #nextId = 0;
  #now = 1_700_000_000_000;

  constructor(initial: readonly Layout[] = []) {
    this.layouts = initial.map((each) => structuredClone(each));
  }

  #summary(layout: Layout): LayoutSummary {
    return {
      id: layout.id,
      name: layout.name,
      revision: layout.revision,
      createdAt: layout.createdAt,
      updatedAt: layout.updatedAt,
      chartCount: layout.charts.length,
    };
  }

  writeElsewhere(id: string, mutate: (layout: Layout) => Layout): Layout {
    const current = this.layouts.find((each) => each.id === id);
    if (current === undefined) throw new Error(`Missing ${id}`);
    this.#now += 1_000;
    const next: Layout = {
      ...mutate(structuredClone(current)),
      id: current.id,
      revision: current.revision + 1,
      updatedAt: this.#now,
    };
    this.layouts = this.layouts.map((each) => (each.id === id ? next : each));
    return next;
  }

  async listLayouts(): Promise<readonly LayoutSummary[]> {
    if (this.failList !== null) {
      const p = problemOf(this.failList);
      throw new ApiFailure('problem', p.title, p);
    }
    return this.layouts.map((each) => this.#summary(each));
  }

  async getLayout(id: string): Promise<Layout> {
    const found = this.layouts.find((each) => each.id === id);
    if (found === undefined) {
      const p = problemOf('not_found');
      throw new ApiFailure('problem', p.title, p);
    }
    return structuredClone(found);
  }

  async createLayout(body: Parameters<LayoutApi['createLayout']>[0]): Promise<Layout> {
    this.#nextId += 1;
    this.#now += 1_000;
    const created: Layout = {
      ...structuredClone(body),
      id: `l-${this.#nextId}`,
      revision: 0,
      createdAt: this.#now,
      updatedAt: this.#now,
    };
    this.layouts = [...this.layouts, created];
    return structuredClone(created);
  }

  async updateLayout(id: string, body: UpdateLayoutBody): Promise<Layout> {
    this.puts.push({ id, body: structuredClone(body) });
    if (this.failUpdate !== null) {
      const p = problemOf(this.failUpdate);
      throw new ApiFailure('problem', p.title, p);
    }
    const current = this.layouts.find((each) => each.id === id);
    if (current === undefined) {
      const p = problemOf('not_found');
      throw new ApiFailure('problem', p.title, p);
    }
    if (current.revision !== body.revision) {
      const p = problemOf('revision_conflict', { revision: current.revision });
      throw new ApiFailure('problem', p.title, p);
    }
    this.#now += 1_000;
    const { revision: _rev, ...rest } = body;
    const saved: Layout = {
      ...structuredClone(rest),
      id: current.id,
      name: current.name,
      revision: current.revision + 1,
      createdAt: current.createdAt,
      updatedAt: this.#now,
    };
    this.layouts = this.layouts.map((each) => (each.id === id ? saved : each));
    return structuredClone(saved);
  }

  async renameLayout(id: string, name: string): Promise<LayoutSummary> {
    const current = this.layouts.find((each) => each.id === id);
    if (current === undefined) {
      const p = problemOf('not_found');
      throw new ApiFailure('problem', p.title, p);
    }
    this.#now += 1_000;
    const saved: Layout = {
      ...current,
      name,
      revision: current.revision + 1,
      updatedAt: this.#now,
    };
    this.layouts = this.layouts.map((each) => (each.id === id ? saved : each));
    return this.#summary(saved);
  }

  async duplicateLayout(id: string, name?: string): Promise<Layout> {
    const current = this.layouts.find((each) => each.id === id);
    if (current === undefined) {
      const p = problemOf('not_found');
      throw new ApiFailure('problem', p.title, p);
    }
    this.#nextId += 1;
    this.#now += 1_000;
    const copy: Layout = {
      ...structuredClone(current),
      id: `l-${this.#nextId}`,
      name: name ?? `${current.name} copy`,
      revision: 0,
      createdAt: this.#now,
      updatedAt: this.#now,
    };
    this.layouts = [...this.layouts, copy];
    return structuredClone(copy);
  }

  async deleteLayout(id: string): Promise<void> {
    this.layouts = this.layouts.filter((each) => each.id !== id);
  }
}

function makeLayout(id: string, name: string, revision = 0): Layout {
  return {
    id,
    name,
    revision,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...createDefaultLayoutContent('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
  };
}

function createSession(
  api: MemoryLayoutApi,
  timers: FakeTimers,
  extra: Partial<ConstructorParameters<typeof LayoutSession>[0]> = {},
) {
  let idNum = 0;
  return new LayoutSession({
    api,
    timer: timers.timer,
    initialSeed: { market: BTC, timeframe: '1h', chartType: 'candles' },
    readLegacyPineInstances: () => [],
    newChartId: () => {
      idNum += 1;
      return `c${idNum}`;
    },
    ...extra,
  });
}

describe('LayoutSession', () => {
  it('takes legacy Pine instances once when the server has no layouts, and never again', async () => {
    const api = new MemoryLayoutApi();
    const timers = new FakeTimers();
    const readLegacy = vi.fn(() => [script('legacy-1')]);
    const session = createSession(api, timers, { readLegacyPineInstances: readLegacy });

    await session.start();
    expect(readLegacy).toHaveBeenCalledTimes(1);
    expect(activeChartOf(session.getState())?.pineInstances.map((p) => p.id)).toEqual(['legacy-1']);
    expect(api.layouts).toHaveLength(1);
    expect(api.layouts[0]?.charts[0]?.pineInstances.map((p) => p.id)).toEqual(['legacy-1']);

    // Creating a second layout does NOT re-import legacy instances.
    await session.createLayout('Second');
    expect(readLegacy).toHaveBeenCalledTimes(1);
    expect(activeChartOf(session.getState())?.pineInstances).toEqual([]);

    // Reopening against the same server never reads legacy instances again.
    const readLegacyReload = vi.fn(() => [script('legacy-1')]);
    const reloaded = createSession(api, timers, { readLegacyPineInstances: readLegacyReload });
    await reloaded.start();
    expect(readLegacyReload).not.toHaveBeenCalled();
  });

  it('debounces rapid edits and sends one PUT with the server revision', async () => {
    const api = new MemoryLayoutApi([makeLayout('l1', 'Main', 3)]);
    const timers = new FakeTimers();
    const session = createSession(api, timers);
    await session.start();

    session.setTimeframe('c1', '4h');
    timers.advance(LAYOUT_SAVE_DELAY - 1);
    expect(api.puts).toHaveLength(0);

    session.setScaleMode('c1', 'logarithmic');
    timers.advance(LAYOUT_SAVE_DELAY - 1);
    expect(api.puts).toHaveLength(0);

    timers.advance(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(api.puts).toHaveLength(1);
    expect(api.puts[0]?.body.revision).toBe(3);
    expect(api.puts[0]?.body.charts[0]?.timeframe).toBe('4h');
    expect(api.puts[0]?.body.charts[0]?.scaleMode).toBe('logarithmic');
    expect(session.getState().active?.revision).toBe(4);
    expect(session.getState().save).toBe('saved');

    // A follow-up edit uses revision 4.
    session.setChartType('c1', 'area');
    timers.advance(LAYOUT_SAVE_DELAY);
    await Promise.resolve();
    await Promise.resolve();
    expect(api.puts).toHaveLength(2);
    expect(api.puts[1]?.body.revision).toBe(4);
    expect(session.getState().active?.revision).toBe(5);
  });

  it('reloads the layout on 409 revision_conflict without losing the chart', async () => {
    const api = new MemoryLayoutApi([makeLayout('l1', 'Main', 1)]);
    const timers = new FakeTimers();
    const session = createSession(api, timers);
    await session.start();

    // Another tab changes the layout to ETHUSDT 1D at revision 2.
    api.writeElsewhere('l1', (layout) => ({
      ...layout,
      charts: layout.charts.map((c) => ({ ...c, market: ETH, timeframe: '1D' })),
    }));

    session.setTimeframe('c1', '15m');
    timers.advance(LAYOUT_SAVE_DELAY);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    const state = session.getState();
    expect(state.phase).toBe('ready');
    expect(state.active?.id).toBe('l1');
    expect(state.active?.revision).toBe(2);
    expect(activeChartOf(state)?.market).toEqual(ETH);
    expect(activeChartOf(state)?.timeframe).toBe('1D');
    expect(state.conflictNotice).toContain('reloaded');

    // Subsequent edits save cleanly on top of revision 2.
    session.setTimeframe('c1', '4h');
    timers.advance(LAYOUT_SAVE_DELAY);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(session.getState().active?.revision).toBe(3);
    expect(session.getState().conflictNotice).toBeNull();
  });

  it('flushes pending edits at once, and a conflict reload keeps the active chart and drops undo', async () => {
    const api = new MemoryLayoutApi([makeLayout('l1', 'Main', 1)]);
    const timers = new FakeTimers();
    const session = createSession(api, timers, { newChartId: () => 'c2' });
    await session.start();

    expect(session.addChart()).toBe('c2');
    session.setActiveChart('c2');
    // Switching layouts or leaving the page flushes: the edit is saved without the delay.
    await session.flush();
    expect(api.puts).toHaveLength(1);
    expect(api.layouts[0]?.charts.map((chart) => chart.id)).toEqual(['c1', 'c2']);
    expect(session.getState().canUndo).toBe(true);

    // Another tab moves the first chart to ETH, so this tab's next save is refused and reloads.
    api.writeElsewhere('l1', (layout) => ({
      ...layout,
      charts: layout.charts.map((chart) => (chart.id === 'c1' ? { ...chart, market: ETH } : chart)),
    }));
    session.setTimeframe('c2', '15m');
    await session.flush();
    const state = session.getState();
    expect(state.conflictNotice).toContain('reloaded');
    expect(state.activeChartId).toBe('c2');
    expect(state.active?.charts[0]?.market).toEqual(ETH);
    // Undoing now would put back what the other tab replaced.
    expect(state.canUndo).toBe(false);
  });

  it('remembers the focused chart for the next session, and falls back when it is gone', async () => {
    const api = new MemoryLayoutApi([makeLayout('l1', 'Main', 1)]);
    const timers = new FakeTimers();
    const memoryStorage = new Map<string, string>();
    const storage = {
      getItem: (k: string) => memoryStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memoryStorage.set(k, v);
      },
    } as unknown as Storage;
    const first = createSession(api, timers, { storage, newChartId: () => 'c2' });
    await first.start();
    first.addChart();
    first.setActiveChart('c2');
    await first.flush();
    first.dispose();

    // Another page (the Pine editor) or a reload opens the same layout on the chart last focused.
    const second = createSession(api, timers, { storage });
    await second.start();
    expect(second.getState().activeChartId).toBe('c2');
    second.dispose();

    // A remembered chart the layout no longer has falls back to its first chart.
    memoryStorage.set(ACTIVE_CHART_STORAGE_KEY, 'l1 gone');
    const third = createSession(api, timers, { storage });
    await third.start();
    expect(third.getState().activeChartId).toBe('c1');
  });

  it('creates, renames, duplicates, switches, and deletes layouts while keeping revisions in sync', async () => {
    const api = new MemoryLayoutApi([makeLayout('l1', 'Alpha', 0)]);
    const timers = new FakeTimers();
    const memoryStorage = new Map<string, string>();
    const storage = {
      getItem: (k: string) => memoryStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memoryStorage.set(k, v);
      },
    } as unknown as Storage;

    const session = createSession(api, timers, { storage });
    await session.start();

    // Rename bumps revision; a subsequent edit must send the bumped revision.
    await session.renameLayout('l1', 'Alpha Renamed');
    expect(session.getState().active?.name).toBe('Alpha Renamed');
    expect(session.getState().active?.revision).toBe(1);
    session.setTimeframe('c1', '4h');
    timers.advance(LAYOUT_SAVE_DELAY);
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
    expect(api.puts.at(-1)?.body.revision).toBe(1);

    // Duplicate creates a new layout and activates it.
    const copy = await session.duplicateLayout('l1');
    expect(copy?.name).toBe('Alpha Renamed copy');
    expect(session.getState().active?.id).toBe(copy?.id);
    expect(memoryStorage.get(ACTIVE_LAYOUT_STORAGE_KEY)).toBe(copy?.id);

    // Switch back to l1.
    await session.switchLayout('l1');
    expect(session.getState().active?.id).toBe('l1');

    // Delete l1 switches to the remaining layout.
    await session.deleteLayout('l1');
    expect(session.getState().active?.id).toBe(copy?.id);
    expect(session.getState().layouts).toHaveLength(1);

    // Deleting the last remaining layout creates a fresh Default layout so a chart stays visible.
    if (copy !== null) await session.deleteLayout(copy.id);
    expect(session.getState().active?.name).toBe('Default');
    expect(session.getState().layouts).toHaveLength(1);
  });

  it('recovers from save failures via retrySave and from load failures via start()', async () => {
    const api = new MemoryLayoutApi([makeLayout('l1', 'Main', 0)]);
    api.failList = 'storage_unavailable';
    const timers = new FakeTimers();
    const session = createSession(api, timers);

    await session.start();
    expect(session.getState().phase).toBe('failed');
    api.failList = null;
    await session.start();
    expect(session.getState().phase).toBe('ready');

    api.failUpdate = 'storage_unavailable';
    session.setTimeframe('c1', '4h');
    timers.advance(LAYOUT_SAVE_DELAY);
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
    expect(session.getState().save).toBe('failed');

    api.failUpdate = null;
    session.retrySave();
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
    expect(session.getState().save).toBe('saved');
    expect(session.getState().active?.revision).toBe(1);
  });

  it('walks undo and redo across market, timeframe, grid, and Pine instance edits', async () => {
    const api = new MemoryLayoutApi([
      {
        ...makeLayout('l1', 'Main', 0),
        linking: { ...DEFAULT_LAYOUT_LINKING, symbol: false, interval: false },
        timeSync: { ...DEFAULT_TIME_SYNC },
      },
    ]);
    const timers = new FakeTimers();
    const session = createSession(api, timers);
    await session.start();

    session.setMarket('c1', ETH);
    session.setTimeframe('c1', '4h');
    session.setGridPreset(
      GRID_PRESETS.find((p) => p.id === '2-cols') as (typeof GRID_PRESETS)[number],
    );
    session.setPineInstances('c1', [script('p1')]);

    expect(session.getState().active?.charts).toHaveLength(2);
    expect(activeChartOf(session.getState())?.pineInstances).toHaveLength(1);

    expect(session.undo()).toBe(true);
    expect(activeChartOf(session.getState())?.pineInstances).toHaveLength(0);

    expect(session.undo()).toBe(true);
    expect(session.getState().active?.charts).toHaveLength(1);

    expect(session.undo()).toBe(true);
    expect(activeChartOf(session.getState())?.timeframe).toBe('1h');

    expect(session.undo()).toBe(true);
    expect(activeChartOf(session.getState())?.market).toEqual(BTC);
    expect(session.undo()).toBe(false);

    // Redo walks forward through all four steps.
    expect(session.redo()).toBe(true);
    expect(activeChartOf(session.getState())?.market).toEqual(ETH);
    expect(session.redo()).toBe(true);
    expect(activeChartOf(session.getState())?.timeframe).toBe('4h');
    expect(session.redo()).toBe(true);
    expect(session.getState().active?.charts).toHaveLength(2);
    expect(session.redo()).toBe(true);
    expect(activeChartOf(session.getState())?.pineInstances).toHaveLength(1);
    expect(session.redo()).toBe(false);
  });
});

describe('the page’s one undo order: the layout’s steps and the drawings’', () => {
  it('ends the layout’s redo line on a drawing, and drops both histories when another layout opens', async () => {
    const api = new MemoryLayoutApi([makeLayout('A', 'Alpha', 0), makeLayout('B', 'Beta', 0)]);
    const session = createSession(api, new FakeTimers());
    await session.start();
    const drawings = new UndoHistory<DrawingStep>(session.timeline);
    drawings.join();
    const step: DrawingStep = {
      kind: 'drawings',
      market: 'BINANCE:BTCUSDT',
      forward: [{ kind: 'lock', id: 'line', locked: true, previous: false }],
      inverse: [{ kind: 'lock', id: 'line', locked: false, previous: true }],
    };

    expect(session.setChartType('c1', 'line')).toBe(true);
    expect(session.undo()).toBe(true);
    expect(session.getState().canRedo).toBe(true);
    drawings.record(step);
    expect(session.getState().canRedo, 'the state says so at once').toBe(false);
    expect(session.redoStamp).toBeNull();
    expect(session.undoStamp).toBeNull();
    expect(drawings.undoStamp).not.toBeNull();

    expect(await session.switchLayout('B')).toBe(true);
    expect(drawings.canUndo, 'the drawings’ steps go with the layout’s').toBe(false);
  });
});

describe('the Astra review, finding 2: a failed save keeps the edit across a layout change', () => {
  /** Layout A, edited from Candles to Line with its save failing, and layout B beside it. */
  async function failedEdit() {
    const api = new MemoryLayoutApi([makeLayout('A', 'Alpha', 0), makeLayout('B', 'Beta', 0)]);
    const timers = new FakeTimers();
    const session = createSession(api, timers);
    await session.start();
    expect(session.getState().active?.id).toBe('A');
    api.failUpdate = 'storage_unavailable';
    expect(session.setChartType('c1', 'line')).toBe(true);
    const settle = async () => {
      for (let round = 0; round < 8; round += 1) await Promise.resolve();
    };
    return { api, session, timers, settle };
  }

  /** What must still hold of A after the refused change: the edit, its failure and its undo. */
  function keptA(page: Awaited<ReturnType<typeof failedEdit>>): void {
    const state = page.session.getState();
    expect(state.active?.id).toBe('A');
    expect(activeChartOf(state)?.chartType).toBe('line');
    expect(state.save).toBe('failed');
    expect(state.saveError).not.toBeNull();
    expect(state.canUndo).toBe(true);
    expect(state.busy).toBe(false);
  }

  it('says the flush failed, and saved once a retry goes through', async () => {
    const page = await failedEdit();
    expect(await page.session.flush()).toBe('failed');
    page.api.failUpdate = null;
    expect(await page.session.flush()).toBe('saved');
    expect(await page.session.flush()).toBe('saved');
    expect(page.api.layouts.find((layout) => layout.id === 'A')?.charts[0]?.chartType).toBe('line');
  });

  it('keeps A open with its edit, error and undo when the switch’s save fails, and says so', async () => {
    const page = await failedEdit();
    expect(await page.session.switchLayout('B')).toBe(false);
    keptA(page);
    expect(page.session.getState().actionError).toBe(
      '“Alpha” stays open because its latest changes aren’t saved. Choose Try again to save them, then switch layouts.',
    );
    // The retry saves A, and the switch then goes through with A's edit on the server.
    page.api.failUpdate = null;
    page.session.retrySave();
    await page.settle();
    expect(page.session.getState().save).toBe('saved');
    expect(await page.session.switchLayout('B')).toBe(true);
    expect(page.session.getState().active?.id).toBe('B');
    expect(page.session.getState().actionError).toBeNull();
    expect(await page.session.switchLayout('A')).toBe(true);
    expect(activeChartOf(page.session.getState())?.chartType).toBe('line');
  });

  it('makes no new layout when the save before Create fails, and keeps A as it was', async () => {
    const page = await failedEdit();
    expect(await page.session.createLayout('Gamma')).toBeNull();
    keptA(page);
    expect(page.api.layouts.map((layout) => layout.name)).toEqual(['Alpha', 'Beta']);
    expect(page.session.getState().actionError).toBe(
      'No new layout was made because the latest changes to “Alpha” aren’t saved. Choose Try again to save them, then make it again.',
    );
  });

  it('makes no copy when the save before Duplicate fails, of A or of another layout', async () => {
    const page = await failedEdit();
    expect(await page.session.duplicateLayout('A')).toBeNull();
    keptA(page);
    // Duplicating B opens the copy too, so A's edit is saved first all the same.
    expect(await page.session.duplicateLayout('B')).toBeNull();
    keptA(page);
    expect(page.api.layouts.map((layout) => layout.name)).toEqual(['Alpha', 'Beta']);
    expect(page.session.getState().actionError).toBe(
      'No copy was made because the latest changes to “Alpha” aren’t saved. Choose Try again to save them, then duplicate again.',
    );
  });

  it('saves A’s waiting edit before duplicating another layout opens the copy', async () => {
    const api = new MemoryLayoutApi([makeLayout('A', 'Alpha', 0), makeLayout('B', 'Beta', 0)]);
    const timers = new FakeTimers();
    const session = createSession(api, timers);
    await session.start();
    session.setChartType('c1', 'line');
    const copy = await session.duplicateLayout('B');
    expect(session.getState().active?.id).toBe(copy?.id);
    expect(api.layouts.find((layout) => layout.id === 'A')?.charts[0]?.chartType).toBe('line');
  });
});

describe('the second charts review: R12, where each chart looks', () => {
  const SAVED = {
    visibleBars: 60,
    rightOffset: 4,
    autoscaleZoom: 1.5,
    priceRange: { minimum: 100, maximum: 200 },
  };

  /** A session on a layout whose chart looks at `SAVED`, and how its views are written. */
  async function looking() {
    const layout = makeLayout('l1', 'Main', 3);
    const chart = layout.charts[0];
    if (chart === undefined) throw new Error('a chart');
    const api = new MemoryLayoutApi([{ ...layout, charts: [{ ...chart, viewport: SAVED }] }]);
    const timers = new FakeTimers();
    const session = createSession(api, timers);
    await session.start();
    const settle = async () => {
      timers.advance(VIEW_SAVE_DELAY);
      for (let round = 0; round < 4; round += 1) await Promise.resolve();
    };
    return { api, session, settle };
  }

  it('R12: a view that changes its autoscale zoom alone, or its price range’s top alone, is written', async () => {
    const page = await looking();
    page.session.setViewport('c1', { ...SAVED, autoscaleZoom: 2 });
    await page.settle();
    expect(page.api.puts.at(-1)?.body.charts[0]?.viewport).toEqual({ ...SAVED, autoscaleZoom: 2 });
    const top = { ...SAVED, autoscaleZoom: 2, priceRange: { minimum: 100, maximum: 250 } };
    page.session.setViewport('c1', top);
    await page.settle();
    expect(page.api.puts).toHaveLength(2);
    expect(page.api.puts.at(-1)?.body.charts[0]?.viewport).toEqual(top);
  });

  it('R12: a view put back where it is saved writes nothing', async () => {
    const page = await looking();
    page.session.setViewport('c1', { ...SAVED, priceRange: { ...SAVED.priceRange } });
    await page.settle();
    expect(page.api.puts).toHaveLength(0);
    expect(page.session.getState().save).toBe('saved');
  });
});
