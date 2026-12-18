// Unit tests for pure layout grid, linking, overlay, undo stack, and shortcut modules.
import {
  DEFAULT_LAYOUT_LINKING,
  DEFAULT_TIME_SYNC,
  type LayoutContent,
  MAX_CHARTS_PER_LAYOUT,
  type PineInstanceConfig,
} from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import {
  addChartToGrid,
  applyGridPreset,
  createChartConfig,
  createDefaultLayoutContent,
  findActiveChart,
  GRID_PRESETS,
  matchingGridPreset,
  removeChartFromGrid,
  sameLayoutContent,
  validateLayoutName,
} from './grid.ts';
import { LayoutUndoStack } from './history.ts';
import {
  anyLinkActive,
  unlinkedChartNames,
  updateChartMarket,
  updateChartPineInstances,
  updateChartScaleMode,
  updateChartTimeframe,
  updateChartType,
  updateLinking,
  updateTimeSync,
} from './linking.ts';
import { addChartOverlay, editChartOverlays } from './overlays.ts';
import { layoutUndoLabel, layoutUndoShortcut } from './shortcuts.ts';

const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;
const ETH = { source: 'binance', symbol: 'ETHUSDT' } as const;
const SOL = { source: 'coinbase', symbol: 'SOL-USD' } as const;

function makeIdGen(prefix = 'c'): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `${prefix}${n}`;
  };
}

function twoChartLayout(): LayoutContent {
  return {
    grid: { columns: [['c1'], ['c2']] },
    charts: [
      createChartConfig('c1', { market: BTC, timeframe: '1h', chartType: 'candles' }),
      createChartConfig('c2', { market: ETH, timeframe: '4h', chartType: 'bars' }),
    ],
    linking: { ...DEFAULT_LAYOUT_LINKING },
    timeSync: { ...DEFAULT_TIME_SYNC },
    autosave: true,
  };
}

function pineScript(id: string): PineInstanceConfig {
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

describe('grid operations', () => {
  it('applies presets for 1, 2, 3, 4 and MAX_CHARTS_PER_LAYOUT (16) keeping grid order exact', () => {
    const base = createDefaultLayoutContent('c0', {
      market: BTC,
      timeframe: '1h',
      chartType: 'candles',
    });
    const nextId = makeIdGen('g');

    for (const presetId of ['1', '2-cols', '3-cols', '4-grid', '16-grid']) {
      const preset = GRID_PRESETS.find((p) => p.id === presetId);
      expect(preset).toBeDefined();
      if (preset === undefined) continue;
      const applied = applyGridPreset(base, preset, nextId, 'c0');
      expect(applied.charts).toHaveLength(preset.chartCount);
      expect(applied.grid.columns.flat()).toEqual(applied.charts.map((c) => c.id));
      expect(matchingGridPreset(applied.grid)?.id).toBe(preset.id);
    }
  });

  it('preserves existing chart configs when growing or shrinking the grid', () => {
    const start = twoChartLayout();
    const four = applyGridPreset(
      start,
      GRID_PRESETS.find((p) => p.id === '4-grid') as (typeof GRID_PRESETS)[number],
      makeIdGen('n'),
      'c2',
    );
    expect(four.charts[0]?.market).toEqual(BTC);
    expect(four.charts[1]?.market).toEqual(ETH);
    expect(four.charts[2]?.market).toEqual(ETH);
    expect(four.charts[3]?.timeframe).toBe('4h');

    const backToOne = applyGridPreset(
      four,
      GRID_PRESETS.find((p) => p.id === '1') as (typeof GRID_PRESETS)[number],
      makeIdGen('x'),
    );
    expect(backToOne.charts).toHaveLength(1);
    expect(backToOne.charts[0]?.id).toBe('c1');
    expect(backToOne.grid.columns).toEqual([['c1']]);
  });

  it('adds charts up to MAX_CHARTS_PER_LAYOUT and refuses beyond it', () => {
    let content = createDefaultLayoutContent('c0', {
      market: BTC,
      timeframe: '1h',
      chartType: 'candles',
    });
    const nextId = makeIdGen('a');
    for (let i = 1; i < MAX_CHARTS_PER_LAYOUT; i += 1) {
      const res = addChartToGrid(content, nextId);
      expect(res.addedId).not.toBeNull();
      content = res.content;
      expect(content.charts).toHaveLength(i + 1);
      expect(content.grid.columns.flat()).toEqual(content.charts.map((c) => c.id));
    }
    const overflow = addChartToGrid(content, nextId);
    expect(overflow.addedId).toBeNull();
    expect(overflow.content.charts).toHaveLength(MAX_CHARTS_PER_LAYOUT);
  });

  it('removes a chart and drops empty columns, refusing to remove the last chart', () => {
    const start = twoChartLayout();
    const removed = removeChartFromGrid(start, 'c2');
    expect(removed.removed).toBe(true);
    expect(removed.content.grid.columns).toEqual([['c1']]);
    expect(removed.content.charts.map((c) => c.id)).toEqual(['c1']);

    const last = removeChartFromGrid(removed.content, 'c1');
    expect(last.removed).toBe(false);
    expect(last.content.charts).toHaveLength(1);

    const missing = removeChartFromGrid(start, 'nope');
    expect(missing.removed).toBe(false);
  });

  it('resolves active chart with fallback to the first chart', () => {
    const start = twoChartLayout();
    expect(findActiveChart(start, 'c2')?.id).toBe('c2');
    expect(findActiveChart(start, 'missing')?.id).toBe('c1');
    expect(findActiveChart(start, null)?.id).toBe('c1');
  });

  it('validates layout names against empty, over-long, and control characters', () => {
    expect(validateLayoutName('  My Layout  ')).toEqual({ ok: true, value: 'My Layout' });
    expect(validateLayoutName('   ').ok).toBe(false);
    expect(validateLayoutName('a'.repeat(49)).ok).toBe(false);
    expect(validateLayoutName('bad\nname').ok).toBe(false);
  });

  it('treats viewport-only differences as identical layout content', () => {
    const a = twoChartLayout();
    const b: LayoutContent = {
      ...a,
      charts: a.charts.map((c, idx) =>
        idx === 0 ? { ...c, viewport: { visibleBars: 80, rightOffset: 5 } } : c,
      ),
    };
    expect(sameLayoutContent(a, b)).toBe(true);
    const c = updateChartScaleMode(a, 'c1', 'logarithmic');
    expect(sameLayoutContent(a, c)).toBe(false);
  });
});

describe('linking operations', () => {
  it('moves only the target chart when unlinked, and every chart when linked', () => {
    const unlinked: LayoutContent = {
      ...twoChartLayout(),
      linking: { symbol: false, interval: false, crosshair: true },
    };

    const m1 = updateChartMarket(unlinked, 'c1', SOL);
    expect(m1.charts[0]?.market).toEqual(SOL);
    expect(m1.charts[1]?.market).toEqual(ETH);

    const t1 = updateChartTimeframe(unlinked, 'c1', '15m');
    expect(t1.charts[0]?.timeframe).toBe('15m');
    expect(t1.charts[1]?.timeframe).toBe('4h');

    const linked: LayoutContent = {
      ...unlinked,
      linking: { symbol: true, interval: true, crosshair: true },
    };
    const m2 = updateChartMarket(linked, 'c1', SOL);
    expect(m2.charts.map((c) => c.market)).toEqual([SOL, SOL]);

    const t2 = updateChartTimeframe(linked, 'c1', '1D');
    expect(t2.charts.map((c) => c.timeframe)).toEqual(['1D', '1D']);
  });

  it('adopts the active chart market/timeframe when turning symbol or interval linking on', () => {
    const base: LayoutContent = {
      ...twoChartLayout(),
      linking: { symbol: false, interval: false, crosshair: false },
    };
    const synced = updateLinking(base, { symbol: true, interval: true }, 'c2');
    expect(synced.charts.map((c) => c.market)).toEqual([ETH, ETH]);
    expect(synced.charts.map((c) => c.timeframe)).toEqual(['4h', '4h']);
  });

  it('updates chart type, scale mode, Pine instances, and time sync without leaking across charts', () => {
    const base = twoChartLayout();
    const typed = updateChartType(base, 'c1', 'renko');
    expect(typed.charts[0]?.chartType).toBe('renko');
    expect(typed.charts[1]?.chartType).toBe('bars');
    expect(unlinkedChartNames(typed.charts)).toEqual(['BTCUSDT (Renko)']);

    const scaled = updateChartScaleMode(base, 'c2', 'percent');
    expect(scaled.charts[0]?.scaleMode).toBe('regular');
    expect(scaled.charts[1]?.scaleMode).toBe('percent');

    const scripted = updateChartPineInstances(base, 'c1', [pineScript('p1')]);
    expect(scripted.charts[0]?.pineInstances).toHaveLength(1);
    expect(scripted.charts[1]?.pineInstances).toHaveLength(0);

    const unsynced = updateTimeSync(base, { horizontalPosition: false, horizontalZoom: false });
    expect(unsynced.timeSync).toEqual({ horizontalPosition: false, horizontalZoom: false });
    expect(
      anyLinkActive({ symbol: false, interval: false, crosshair: false }, unsynced.timeSync),
    ).toBe(false);
  });
});

describe('compare overlay operations', () => {
  it('switches Regular to Percent on first overlay add, rejects self/duplicate, and reverts on last remove', () => {
    const base = twoChartLayout();
    const selfAttempt = addChartOverlay(base, 'c1', BTC);
    expect(selfAttempt.outcome).toEqual({ kind: 'main_market' });
    expect(selfAttempt.changed).toBe(false);

    const added = addChartOverlay(base, 'c1', ETH);
    expect(added.changed).toBe(true);
    expect(added.outcome.kind).toBe('added');
    expect(added.content.charts[0]?.overlays).toHaveLength(1);
    expect(added.content.charts[0]?.scaleMode).toBe('percent');

    const dup = addChartOverlay(added.content, 'c1', ETH);
    expect(dup.outcome.kind).toBe('duplicate');
    expect(dup.changed).toBe(false);

    const id = added.content.charts[0]?.overlays[0]?.id ?? '';
    const hidden = editChartOverlays(added.content, 'c1', {
      kind: 'set_visible',
      id,
      visible: false,
    });
    expect(hidden.changed).toBe(true);
    expect(hidden.content.charts[0]?.overlays[0]?.visible).toBe(false);
    expect(hidden.content.charts[0]?.scaleMode).toBe('percent');

    const removed = editChartOverlays(hidden.content, 'c1', { kind: 'remove', id });
    expect(removed.changed).toBe(true);
    expect(removed.content.charts[0]?.overlays).toHaveLength(0);
    expect(removed.content.charts[0]?.scaleMode).toBe('regular');
  });

  it('keeps Logarithmic scale mode when the last overlay is removed', () => {
    const log = updateChartScaleMode(twoChartLayout(), 'c1', 'logarithmic');
    const added = addChartOverlay(log, 'c1', SOL);
    expect(added.content.charts[0]?.scaleMode).toBe('logarithmic');
    const id = added.content.charts[0]?.overlays[0]?.id ?? '';
    const removed = editChartOverlays(added.content, 'c1', { kind: 'remove', id });
    expect(removed.content.charts[0]?.scaleMode).toBe('logarithmic');
  });
});

describe('LayoutUndoStack', () => {
  it('ignores no-op steps, walks back and forth, clears redo on new edit, and caps size', () => {
    const stack = new LayoutUndoStack(2);
    const s0 = twoChartLayout();
    const s1 = updateChartTimeframe(s0, 'c1', '4h');
    const s2 = updateChartScaleMode(s1, 'c1', 'percent');
    const s3 = updateChartType(s2, 'c1', 'line');

    expect(
      stack.record({ before: s0, after: s0, activeBefore: 'c1', activeAfter: 'c1', label: 'noop' }),
    ).toBe(false);
    expect(stack.canUndo).toBe(false);

    expect(
      stack.record({ before: s0, after: s1, activeBefore: 'c1', activeAfter: 'c1', label: 'tf' }),
    ).toBe(true);
    expect(
      stack.record({
        before: s1,
        after: s2,
        activeBefore: 'c1',
        activeAfter: 'c1',
        label: 'scale',
      }),
    ).toBe(true);
    expect(
      stack.record({ before: s2, after: s3, activeBefore: 'c1', activeAfter: 'c1', label: 'type' }),
    ).toBe(true);
    // Limit = 2 dropped the oldest step (`tf`).
    expect(stack.undoCount).toBe(2);
    expect(stack.nextUndoLabel).toBe('type');

    expect(stack.undo()?.label).toBe('type');
    expect(stack.canRedo).toBe(true);
    expect(stack.nextRedoLabel).toBe('type');
    expect(stack.redo()?.label).toBe('type');

    stack.undo();
    stack.record({ before: s2, after: s0, activeBefore: 'c1', activeAfter: 'c1', label: 'reset' });
    expect(stack.canRedo).toBe(false);

    stack.clear();
    expect(stack.canUndo).toBe(false);
    expect(stack.canRedo).toBe(false);
  });
});

describe('shortcuts', () => {
  it('matches Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y on non-Mac and Cmd+Z / Shift+Cmd+Z on Mac', () => {
    const press = (
      over: Partial<{
        key: string;
        shiftKey: boolean;
        altKey: boolean;
        ctrlKey: boolean;
        metaKey: boolean;
      }>,
    ) => ({
      key: 'z',
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      ...over,
    });
    expect(layoutUndoShortcut(press({ ctrlKey: true }), false)).toBe('undo');
    expect(layoutUndoShortcut(press({ ctrlKey: true, shiftKey: true }), false)).toBe('redo');
    expect(layoutUndoShortcut(press({ key: 'y', ctrlKey: true }), false)).toBe('redo');
    expect(layoutUndoShortcut(press({ metaKey: true }), false)).toBeNull();
    expect(layoutUndoShortcut(press({ ctrlKey: true, altKey: true }), false)).toBeNull();

    expect(layoutUndoShortcut(press({ metaKey: true }), true)).toBe('undo');
    expect(layoutUndoShortcut(press({ metaKey: true, shiftKey: true }), true)).toBe('redo');
    expect(layoutUndoShortcut(press({ ctrlKey: true }), true)).toBeNull();

    expect(layoutUndoLabel('undo', false)).toBe('Ctrl+Z');
    expect(layoutUndoLabel('redo', true)).toBe('⇧⌘Z');
  });
});
