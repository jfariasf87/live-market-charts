import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CHART_KINDS,
  COMMISSION_TYPES,
  DISPLAY,
  LABEL_STYLES,
  LINE_EXTENDS,
  LINE_STYLES,
  MARKER_KINDS,
  MARKER_LOCATIONS,
  MARKER_SHAPES,
  NAMED_SIZES,
  OutputDelta,
  type PineOutputSnapshot,
  PLOT_STYLES,
  type PlotOutput,
  QUANTITY_TYPES,
  type Size,
  type StrategyReport,
  TABLE_POSITIONS,
  TEXT_ALIGNS,
  type Trade,
  Y_LOCATIONS,
} from '@md/protocol/pine';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { decodeSnapshot } from '../decode/index.ts';
import { PineOutputStore } from '../output-store/index.ts';
import { encodeSnapshot } from '../worker/transfer.ts';
import { DeltaState } from './differ.ts';

const RUNS_DIR = resolve(import.meta.dirname, '../../../protocol/test/fixtures/pine/runs');

interface RunFixture {
  readonly script: string;
  readonly deltas: OutputDelta[];
  readonly snapshot: PineOutputSnapshot;
}

function emptySnapshot(overrides: Partial<PineOutputSnapshot> = {}): PineOutputSnapshot {
  return {
    overlay: false,
    barCount: 0,
    behindChart: false,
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
    ...overrides,
  };
}

function sampleStrategy(overrides: Partial<StrategyReport> = {}): StrategyReport {
  return {
    settings: {
      initialCapital: 10_000,
      quantityType: 'fixed',
      quantityValue: 1,
      commissionType: 'percent',
      commissionValue: 0.1,
      slippage: 0,
      pyramiding: 1,
      currency: null,
      processOrdersOnClose: false,
      calcOnEveryTick: false,
    },
    trades: [],
    openTrades: [],
    equity: [10_000, 10_050],
    openProfit: 0,
    chart: 'standard',
    ...overrides,
  };
}

function sampleTrade(id: number, profit: number): Trade {
  return {
    id,
    entryId: `E${id}`,
    entryComment: '',
    exitComment: '',
    exitId: `X${id}`,
    isLong: true,
    quantity: 1,
    entryBar: id * 2,
    entryTime: 1_700_000_000_000 + id * 60_000,
    entryPrice: 100,
    exitBar: id * 2 + 1,
    exitTime: 1_700_000_030_000 + id * 60_000,
    exitPrice: 100 + profit,
    commission: 0.2,
    profit,
    maxRunup: Math.max(0, profit),
    maxDrawdown: Math.max(0, -profit),
  };
}

describe('DeltaState golden fixtures', () => {
  const files = readdirSync(RUNS_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort();

  it('finds all 33 run fixtures', () => {
    expect(files.length).toBe(33);
  });

  for (const file of files) {
    it(`matches every Rust-emitted delta for ${file}`, () => {
      const fixture = JSON.parse(readFileSync(resolve(RUNS_DIR, file), 'utf8')) as RunFixture;
      const store = new PineOutputStore();
      const differ = new DeltaState();

      for (const [step, expected] of fixture.deltas.entries()) {
        const applied = store.apply(expected);
        expect(applied.kind, `${fixture.script} step ${step}`).toBe('applied');
        expect(store.output, `${fixture.script} step ${step}`).not.toBeNull();
        if (store.output === null) throw new Error('missing output');

        const snapshot = encodeSnapshot(store.output);
        const actual = differ.encode(snapshot, false);
        expect(actual, `${fixture.script} step ${step} rev ${expected.rev}`).toEqual(expected);
      }
    });
  }
});

describe('DeltaState unit rules', () => {
  it('emits a full delta first, keeps rev on identical full(), and advances rev when changed', () => {
    const state = new DeltaState();
    const s1 = emptySnapshot({ barCount: 2 });
    const d1 = state.full(s1);
    expect(d1).toEqual({ rev: 1, base: null, full: s1 });

    // Identical full() keeps rev at 1.
    const d2 = state.full(emptySnapshot({ barCount: 2 }));
    expect(d2).toEqual({ rev: 1, base: null, full: s1 });

    // Changed full() moves rev to 2.
    const s3 = emptySnapshot({ barCount: 3 });
    const d3 = state.full(s3);
    expect(d3).toEqual({ rev: 2, base: null, full: s3 });
  });

  it('emits a tail from bar k when a series changes from bar k (minimum across channels)', () => {
    const state = new DeltaState();
    const basePlot = {
      id: 1,
      title: 'SMA',
      color: 0xff0000ff,
      lineWidth: 1,
      style: 'line' as const,
      display: DISPLAY.all,
      histBase: null,
      forceOverlay: false,
      values: [10, 20, 30, 40],
      colors: [0xff0000ff, 0xff0000ff, 0xff0000ff, 0xff0000ff],
    };
    const base = emptySnapshot({ barCount: 4, plots: [basePlot] });
    expect(state.encode(base, false).base).toBeNull();

    // `values` changes at bar 3, `colors` changes earlier at bar 2 -> tail starts at bar 2.
    const next = emptySnapshot({
      barCount: 4,
      plots: [
        {
          ...basePlot,
          values: [10, 20, 30, 45],
          colors: [0xff0000ff, 0xff0000ff, 0x00ff00ff, 0xff0000ff],
        },
      ],
    });
    const delta = state.encode(next, false);
    expect(delta).toEqual({
      rev: 2,
      base: 1,
      barCount: 4,
      series: [
        {
          kind: 'plot',
          from: 2,
          id: 1,
          title: 'SMA',
          color: 0xff0000ff,
          lineWidth: 1,
          style: 'line',
          display: DISPLAY.all,
          histBase: null,
          forceOverlay: false,
          values: [30, 45],
          colors: [0x00ff00ff, 0xff0000ff],
        },
      ],
      drawings: [],
      removed: [],
      strategy: null,
    });
  });

  it('emits a tail from the previous end when a series only grows, and empty tail when it shrinks', () => {
    const state = new DeltaState();
    const s1 = emptySnapshot({
      barCount: 2,
      backgrounds: [{ id: 1, title: null, colors: [0x112233ff, null] }],
    });
    state.encode(s1, false);

    // Grows from 2 to 4 bars.
    const s2 = emptySnapshot({
      barCount: 4,
      backgrounds: [{ id: 1, title: null, colors: [0x112233ff, null, 0x445566ff, 0x778899ff] }],
    });
    const grown = state.encode(s2, false);
    expect(grown).toEqual({
      rev: 2,
      base: 1,
      barCount: 4,
      series: [
        {
          kind: 'background',
          from: 2,
          id: 1,
          title: null,
          colors: [0x445566ff, 0x778899ff],
        },
      ],
      drawings: [],
      removed: [],
      strategy: null,
    });

    // Shrinks from 4 back to 1 bar.
    const s3 = emptySnapshot({
      barCount: 1,
      backgrounds: [{ id: 1, title: null, colors: [0x112233ff] }],
    });
    const shrunk = state.encode(s3, false);
    expect(shrunk).toEqual({
      rev: 3,
      base: 2,
      barCount: 1,
      series: [
        {
          kind: 'background',
          from: 1,
          id: 1,
          title: null,
          colors: [],
        },
      ],
      drawings: [],
      removed: [],
      strategy: null,
    });
  });

  it('emits an end tail with empty channels when only a series header changes (including Size points)', () => {
    const state = new DeltaState();
    const marker = {
      id: 7,
      markerKind: 'shape' as const,
      title: 'Signal',
      character: null,
      color: 0xffffffff,
      location: 'above_bar' as const,
      style: 'circle' as const,
      size: { points: 12 } as Size,
      display: DISPLAY.all,
      forceOverlay: false,
      values: [true, false, true],
      prices: [100, null, 102],
      colors: [0xffffffff, null, 0xffffffff],
      texts: ['A', null, 'B'],
      textColors: [0xffffffff, null, 0xffffffff],
    };
    const s1 = emptySnapshot({ barCount: 3, markers: [marker] });
    state.encode(s1, false);

    // Same point size in a distinct object is equal -> no change.
    const sSame = emptySnapshot({
      barCount: 3,
      markers: [{ ...marker, size: { points: 12 } }],
    });
    const noop = state.encode(sSame, false);
    expect(noop.base).toBe(1);
    expect(noop.rev).toBe(1);

    // Header-only change (`size.points` 12 -> 16) -> tail starts at end (bar 3) with empty channels.
    const sHeader = emptySnapshot({
      barCount: 3,
      markers: [{ ...marker, size: { points: 16 } }],
    });
    const headerDelta = state.encode(sHeader, false);
    expect(headerDelta).toEqual({
      rev: 2,
      base: 1,
      barCount: 3,
      series: [
        {
          kind: 'marker',
          from: 3,
          id: 7,
          markerKind: 'shape',
          title: 'Signal',
          character: null,
          color: 0xffffffff,
          location: 'above_bar',
          style: 'circle',
          size: { points: 16 },
          display: DISPLAY.all,
          forceOverlay: false,
          values: [],
          prices: [],
          colors: [],
          texts: [],
          textColors: [],
        },
      ],
      drawings: [],
      removed: [],
      strategy: null,
    });

    // Applying to PineOutputStore preserves all 3 bars and updates the header.
    const store = new PineOutputStore();
    store.apply(state.full(s1));
    const reState = new DeltaState();
    store.apply(reState.encode(s1, false));
    store.apply(reState.encode(sHeader, false));
    expect(store.output).toEqual(decodeSnapshot(sHeader));
  });

  it('handles adding and removing series', () => {
    const state = new DeltaState();
    const s1 = emptySnapshot({
      barCount: 2,
      barColors: [{ id: 10, title: 'Old', colors: [0x111111ff, 0x222222ff] }],
    });
    state.encode(s1, false);

    const s2 = emptySnapshot({
      barCount: 2,
      barColors: [{ id: 20, title: 'New', colors: [0x333333ff, null] }],
    });
    const delta = state.encode(s2, false);
    expect(delta).toEqual({
      rev: 2,
      base: 1,
      barCount: 2,
      series: [
        {
          kind: 'bar_color',
          from: 0,
          id: 20,
          title: 'New',
          colors: [0x333333ff, null],
        },
      ],
      drawings: [],
      removed: [{ kind: 'bar_color', id: 10 }],
      strategy: null,
    });
  });

  it('handles adding, changing, and removing drawings in Rust kind order', () => {
    const state = new DeltaState();
    const cell0 = {
      column: 0,
      row: 0,
      text: 'old',
      textColor: 0xffffffff,
      backgroundColor: null,
      textSize: 'normal' as const,
      columnSpan: 1,
      rowSpan: 1,
      textHorizontalAlign: 'center' as const,
      textVerticalAlign: 'center' as const,
      width: null,
      height: null,
      tooltip: null,
    };
    const table1 = {
      id: 3,
      position: 'top_right' as const,
      columns: 1,
      rows: 1,
      backgroundColor: null,
      borderColor: null,
      borderWidth: 0,
      frameColor: null,
      frameWidth: 0,
      cells: [cell0],
      forceOverlay: false,
    };
    const polyline1 = {
      id: 4,
      points: [{ index: 0, price: 10 }],
      closed: false,
      lineColor: 0xffffffff,
      fillColor: null,
      style: 'solid' as const,
      width: 1,
      curved: false,
      forceOverlay: false,
    };
    const s1 = emptySnapshot({
      barCount: 5,
      hlines: [{ id: 1, value: 50, color: 0xffffffff, title: 'Mid', style: 'dashed' }],
      lines: [
        {
          id: 2,
          x1: 0,
          y1: 10,
          x2: 4,
          y2: 20,
          color: 0xffffffff,
          width: 1,
          style: 'solid',
          extend: 'none',
          timeAnchored: false,
          forceOverlay: false,
        },
      ],
      tables: [table1],
      polylines: [polyline1],
    });
    state.encode(s1, false);

    // Remove hline 1, keep line 2 unchanged, mutate table 3 cell, add label 5, mutate polyline 4.
    const label5 = {
      id: 5,
      x: 4,
      y: 25,
      text: 'Hi',
      color: 0x00ff00ff,
      textColor: 0x000000ff,
      style: 'label_up' as const,
      size: { points: 10 } as Size,
      tooltip: null,
      textAlign: 'center' as const,
      yloc: 'price' as const,
      timeAnchored: false,
      forceOverlay: false,
    };
    const table1Updated = { ...table1, cells: [{ ...cell0, text: 'new' }] };
    const polyline1Updated = {
      ...polyline1,
      points: [
        { index: 0, price: 10 },
        { index: 1, price: 12 },
      ],
    };
    const s2 = emptySnapshot({
      barCount: 5,
      hlines: [],
      lines: s1.lines,
      labels: [label5],
      tables: [table1Updated],
      polylines: [polyline1Updated],
    });
    const delta = state.encode(s2, false);
    expect(delta).toEqual({
      rev: 2,
      base: 1,
      barCount: 5,
      series: [],
      drawings: [
        { kind: 'label', ...label5 },
        { kind: 'table', ...table1Updated },
        { kind: 'polyline', ...polyline1Updated },
      ],
      removed: [{ kind: 'hline', id: 1 }],
      strategy: null,
    });
  });

  it('diffs strategy trades from index k, equity from index m, and openTrades/openProfit whole', () => {
    const state = new DeltaState();
    const t0 = sampleTrade(0, 10);
    const t1 = sampleTrade(1, -5);
    const s1 = emptySnapshot({
      barCount: 2,
      strategy: sampleStrategy({
        trades: [t0, t1],
        equity: [10_000, 10_005],
        openProfit: 12,
      }),
    });
    state.encode(s1, false);

    // Trade 0 unchanged, trade 1 changed, trade 2 added; equity unchanged; openProfit changed.
    const t1Updated = { ...t1, profit: -4 };
    const t2 = sampleTrade(2, 20);
    const s2 = emptySnapshot({
      barCount: 2,
      strategy: sampleStrategy({
        trades: [t0, t1Updated, t2],
        equity: [10_000, 10_005],
        openProfit: 15,
      }),
    });
    const delta = state.encode(s2, false);
    expect(delta).toEqual({
      rev: 2,
      base: 1,
      barCount: 2,
      series: [],
      drawings: [],
      removed: [],
      strategy: {
        tradesFrom: 1,
        trades: [t1Updated, t2],
        openTrades: [],
        equityFrom: 2,
        equity: [],
        openProfit: 15,
      },
    });

    // Equity changes at bar 1 and an open trade is added; trades unchanged -> tradesFrom = 3, [].
    const openTrade = {
      entryId: 'L1',
      entryComment: '',
      isLong: true,
      quantity: 2,
      entryBar: 2,
      entryTime: 1_700_000_120_000,
      entryPrice: 110,
      entryCommission: 0.1,
      highestPrice: 112,
      lowestPrice: 109,
    };
    const s3 = emptySnapshot({
      barCount: 3,
      strategy: sampleStrategy({
        trades: [t0, t1Updated, t2],
        openTrades: [openTrade],
        equity: [10_000, 10_010, 10_020],
        openProfit: 15,
      }),
    });
    expect(state.encode(s3, false)).toEqual({
      rev: 3,
      base: 2,
      barCount: 3,
      series: [],
      drawings: [],
      removed: [],
      strategy: {
        tradesFrom: 3,
        trades: [],
        openTrades: [openTrade],
        equityFrom: 1,
        equity: [10_010, 10_020],
        openProfit: 15,
      },
    });
  });

  it('emits a full delta when overlay, behindChart, strategy presence, settings, or chart changes', () => {
    const state = new DeltaState();
    const s1 = emptySnapshot({ barCount: 1, overlay: false, behindChart: false, strategy: null });
    expect(state.encode(s1, false).rev).toBe(1);

    // overlay changes -> full
    const s2 = { ...s1, overlay: true };
    const d2 = state.encode(s2, false);
    expect(d2).toEqual({ rev: 2, base: null, full: s2 });

    // behindChart changes -> full
    const s3 = { ...s2, behindChart: true };
    const d3 = state.encode(s3, false);
    expect(d3).toEqual({ rev: 3, base: null, full: s3 });

    // strategy appears -> full
    const s4 = { ...s3, strategy: sampleStrategy() };
    const d4 = state.encode(s4, false);
    expect(d4).toEqual({ rev: 4, base: null, full: s4 });

    // strategy settings change -> full
    const s5 = {
      ...s4,
      strategy: sampleStrategy({
        settings: { ...sampleStrategy().settings, initialCapital: 25_000 },
      }),
    };
    const d5 = state.encode(s5, false);
    expect(d5).toEqual({ rev: 5, base: null, full: s5 });

    // strategy chart changes -> full
    const s6 = {
      ...s5,
      strategy: { ...s5.strategy, chart: 'heikin_ashi' as const },
    };
    const d6 = state.encode(s6, false);
    expect(d6).toEqual({ rev: 6, base: null, full: s6 });

    // strategy disappears -> full
    const s7 = { ...s6, strategy: null };
    const d7 = state.encode(s7, false);
    expect(d7).toEqual({ rev: 7, base: null, full: s7 });
  });

  it('emits a full delta when rebuilt is true, keeping rev if snapshot is unchanged', () => {
    const state = new DeltaState();
    const s1 = emptySnapshot({ barCount: 5 });
    expect(state.encode(s1, false)).toEqual({ rev: 1, base: null, full: s1 });

    // Rebuilt with identical snapshot -> full delta, rev stays 1.
    expect(state.encode(s1, true)).toEqual({ rev: 1, base: null, full: s1 });

    // Rebuilt with changed snapshot -> full delta, rev moves to 2.
    const s2 = emptySnapshot({ barCount: 6 });
    expect(state.encode(s2, true)).toEqual({ rev: 2, base: null, full: s2 });
  });

  it('keeps rev === base when nothing changed, and advances from that rev on the next change', () => {
    const state = new DeltaState();
    const s1 = emptySnapshot({ barCount: 3, strategy: sampleStrategy() });
    expect(state.encode(s1, false).rev).toBe(1);

    const noop1 = state.encode(s1, false);
    expect(noop1).toEqual({
      rev: 1,
      base: 1,
      barCount: 3,
      series: [],
      drawings: [],
      removed: [],
      strategy: null,
    });

    const noop2 = state.encode(s1, false);
    expect(noop2).toEqual(noop1);

    // Next real change moves from base 1 to rev 2.
    const s2 = emptySnapshot({ barCount: 4, strategy: sampleStrategy() });
    const next = state.encode(s2, false);
    expect(next).toEqual({
      rev: 2,
      base: 1,
      barCount: 4,
      series: [],
      drawings: [],
      removed: [],
      strategy: null,
    });
  });

  it('treats -0 as equal to 0 across channels, headers, drawings, and strategy', () => {
    const state = new DeltaState();
    const zeroPlot = {
      id: 1,
      title: null,
      color: 0xffffffff,
      lineWidth: 1,
      style: 'histogram' as const,
      display: DISPLAY.all,
      histBase: 0,
      forceOverlay: false,
      values: [0, null],
      colors: [0xffffffff, null],
    };
    const zeroHline = {
      id: 1,
      value: 0,
      color: 0xffffffff,
      title: null,
      style: 'solid' as const,
    };
    const withZero = emptySnapshot({
      barCount: 2,
      plots: [zeroPlot],
      hlines: [zeroHline],
      strategy: sampleStrategy({ equity: [0, 1], openProfit: 0 }),
    });
    const withNegZero = emptySnapshot({
      barCount: 2,
      plots: [{ ...zeroPlot, histBase: -0, values: [-0, null] }],
      hlines: [{ ...zeroHline, value: -0 }],
      strategy: sampleStrategy({ equity: [-0, 1], openProfit: -0 }),
    });

    expect(state.encode(withZero, false).rev).toBe(1);
    const delta = state.encode(withNegZero, false);
    expect(delta).toEqual({
      rev: 1,
      base: 1,
      barCount: 2,
      series: [],
      drawings: [],
      removed: [],
      strategy: null,
    });
    expect(state.full(withNegZero).rev).toBe(1);
  });

  it('isolates internal state from caller mutations to input snapshots and returned deltas', () => {
    const state = new DeltaState();
    const values = [1, 2];
    const snap = emptySnapshot({
      barCount: 2,
      plots: [
        {
          id: 1,
          title: 'P',
          color: 0xffffffff,
          lineWidth: 1,
          style: 'line',
          display: DISPLAY.all,
          histBase: null,
          forceOverlay: false,
          values,
          colors: [0xffffffff, 0xffffffff],
        },
      ],
    });
    const first = state.full(snap);
    // Mutate both the input and the emitted full delta.
    values[0] = 999;
    const firstPlot = first.full.plots[0];
    if (firstPlot !== undefined) {
      firstPlot.values[1] = 888;
    }

    // Encoding the mutated snapshot must see the change at bar 0 against the original [1, 2].
    const delta = state.encode(snap, false);
    expect(delta).toEqual({
      rev: 2,
      base: 1,
      barCount: 2,
      series: [
        {
          kind: 'plot',
          from: 0,
          id: 1,
          title: 'P',
          color: 0xffffffff,
          lineWidth: 1,
          style: 'line',
          display: DISPLAY.all,
          histBase: null,
          forceOverlay: false,
          values: [999, 2],
          colors: [0xffffffff, 0xffffffff],
        },
      ],
      drawings: [],
      removed: [],
      strategy: null,
    });

    // The snapshot a change delta stores is a copy too: changing the caller's arrays afterwards
    // must not move what the next encode compares against.
    const changedValues = [999, 3];
    const changed = emptySnapshot({
      barCount: 2,
      plots: [{ ...samplePlot(), values: changedValues }],
    });
    expect(state.encode(changed, false).rev).toBe(3);
    changedValues[1] = 777;
    const again = emptySnapshot({ barCount: 2, plots: [{ ...samplePlot(), values: [999, 3] }] });
    const unchanged = state.encode(again, false);
    expect(unchanged.rev).toBe(3);
    expect(unchanged.base).toBe(3);
  });

  const HEADER_CHANGES: readonly [string, Partial<PlotOutput>][] = [
    ['title', { title: 'Q' }],
    ['color', { color: 0xff0000ff }],
    ['lineWidth', { lineWidth: 3 }],
    ['style', { style: 'histogram' }],
    ['display', { display: DISPLAY.pane }],
    ['histBase', { histBase: 5 }],
    ['forceOverlay', { forceOverlay: true }],
  ];
  for (const [field, change] of HEADER_CHANGES) {
    it(`sends a plot whose ${field} alone changed as an end tail`, () => {
      const state = new DeltaState();
      state.encode(emptySnapshot({ barCount: 2, plots: [samplePlot()] }), false);
      const delta = state.encode(
        emptySnapshot({ barCount: 2, plots: [{ ...samplePlot(), ...change }] }),
        false,
      );
      expect(delta.rev).toBe(2);
      expect('series' in delta && delta.series).toEqual([
        { kind: 'plot', from: 2, ...samplePlot(), ...change, values: [], colors: [] },
      ]);
    });
  }

  it('sends a strategy whose open profit alone changed', () => {
    const state = new DeltaState();
    const trades = [sampleTrade(0, 10)];
    state.encode(
      emptySnapshot({ barCount: 2, strategy: sampleStrategy({ trades, openProfit: 3 }) }),
      false,
    );
    const delta = state.encode(
      emptySnapshot({ barCount: 2, strategy: sampleStrategy({ trades, openProfit: 4 }) }),
      false,
    );
    expect(delta).toEqual({
      rev: 2,
      base: 1,
      barCount: 2,
      series: [],
      drawings: [],
      removed: [],
      strategy: {
        tradesFrom: 1,
        trades: [],
        openTrades: [],
        equityFrom: 2,
        equity: [],
        openProfit: 4,
      },
    });
  });
});

function samplePlot(): PlotOutput {
  return {
    id: 1,
    title: 'P',
    color: 0xffffffff,
    lineWidth: 1,
    style: 'line',
    display: DISPLAY.all,
    histBase: null,
    forceOverlay: false,
    values: [1, 2],
    colors: [0xffffffff, 0xffffffff],
  };
}

// MARK: Property test arbitraries

const arbColor = fc.integer({ min: 0, max: 0xffff_ffff });
const arbOptColor = fc.option(arbColor, { nil: null });
// Canonical JSON finite numbers (`-0` normalized to `0`) so `decodeSnapshot` and `PineOutputStore`
// compare equal under strict `Object.is` Float64Array equality.
const arbNumber = fc
  .double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true })
  .map((n) => (n === 0 ? 0 : n));
const arbPineNumber = fc.option(arbNumber, { nil: null });
const arbNonNegNumber = fc
  .double({ min: 0, max: 1e4, noNaN: true, noDefaultInfinity: true })
  .map((n) => (n === 0 ? 0 : n));
const arbBarCoord = fc.option(fc.integer({ min: 0, max: 500 }), { nil: null });
const arbOptString = fc.option(fc.string({ maxLength: 8 }), { nil: null });
const arbDisplay = fc.integer({ min: 0, max: DISPLAY.all });
const arbSize: fc.Arbitrary<Size> = fc.oneof(
  fc.constantFrom(...NAMED_SIZES),
  fc.integer({ min: 1, max: 72 }).map((points) => ({ points })),
);

function arbIds(maxCount: number): fc.Arbitrary<number[]> {
  return fc
    .uniqueArray(fc.integer({ min: 1, max: 6 }), { minLength: 0, maxLength: maxCount })
    .map((ids) => [...ids].sort((a, b) => a - b));
}

function arbPlot(id: number, maxBars: number) {
  return fc.integer({ min: 0, max: maxBars }).chain((bars) =>
    fc.record({
      id: fc.constant(id),
      title: arbOptString,
      color: arbColor,
      lineWidth: fc.integer({ min: 1, max: 4 }),
      style: fc.constantFrom(...PLOT_STYLES),
      display: arbDisplay,
      histBase: arbPineNumber,
      forceOverlay: fc.boolean(),
      values: fc.array(arbPineNumber, { minLength: bars, maxLength: bars }),
      colors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
    }),
  );
}

function arbMarker(id: number, maxBars: number) {
  return fc.integer({ min: 0, max: maxBars }).chain((bars) =>
    fc.record({
      id: fc.constant(id),
      markerKind: fc.constantFrom(...MARKER_KINDS),
      title: arbOptString,
      character: arbOptString,
      color: arbColor,
      location: fc.constantFrom(...MARKER_LOCATIONS),
      style: fc.constantFrom(...MARKER_SHAPES),
      size: arbSize,
      display: arbDisplay,
      forceOverlay: fc.boolean(),
      values: fc.array(fc.boolean(), { minLength: bars, maxLength: bars }),
      prices: fc.array(arbPineNumber, { minLength: bars, maxLength: bars }),
      colors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
      texts: fc.array(arbOptString, { minLength: bars, maxLength: bars }),
      textColors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
    }),
  );
}

function arbArrow(id: number, maxBars: number) {
  return fc.integer({ min: 0, max: maxBars }).chain((bars) =>
    fc.record({
      id: fc.constant(id),
      title: arbOptString,
      minHeight: arbNonNegNumber,
      maxHeight: arbNonNegNumber,
      display: arbDisplay,
      forceOverlay: fc.boolean(),
      values: fc.array(arbPineNumber, { minLength: bars, maxLength: bars }),
      upColors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
      downColors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
    }),
  );
}

function arbColorSeries(id: number, maxBars: number) {
  return fc.integer({ min: 0, max: maxBars }).chain((bars) =>
    fc.record({
      id: fc.constant(id),
      title: arbOptString,
      colors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
    }),
  );
}

function arbFill(id: number, plotIds: readonly number[], maxBars: number) {
  return fc.integer({ min: 0, max: maxBars }).chain((bars) =>
    fc
      .record({
        id: fc.constant(id),
        plotA: fc.constantFrom(...plotIds),
        plotB: fc.constantFrom(...plotIds),
        title: arbOptString,
        colors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
        gradientTops: fc.array(arbPineNumber, { minLength: bars, maxLength: bars }),
        gradientBottoms: fc.array(arbPineNumber, { minLength: bars, maxLength: bars }),
        gradientPairs: fc.array(fc.option(fc.tuple(arbColor, arbColor), { nil: null }), {
          minLength: bars,
          maxLength: bars,
        }),
      })
      .map(({ gradientPairs, ...rest }) => ({
        ...rest,
        gradientTopColors: gradientPairs.map((pair) => (pair === null ? null : pair[0])),
        gradientBottomColors: gradientPairs.map((pair) => (pair === null ? null : pair[1])),
      })),
  );
}

function arbCandle(id: number, maxBars: number) {
  return fc.integer({ min: 0, max: maxBars }).chain((bars) =>
    fc.record({
      id: fc.constant(id),
      title: arbOptString,
      display: arbDisplay,
      barStyle: fc.boolean(),
      editable: fc.boolean(),
      forceOverlay: fc.boolean(),
      opens: fc.array(arbPineNumber, { minLength: bars, maxLength: bars }),
      highs: fc.array(arbPineNumber, { minLength: bars, maxLength: bars }),
      lows: fc.array(arbPineNumber, { minLength: bars, maxLength: bars }),
      closes: fc.array(arbPineNumber, { minLength: bars, maxLength: bars }),
      colors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
      wickColors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
      borderColors: fc.array(arbOptColor, { minLength: bars, maxLength: bars }),
    }),
  );
}

function arbHline(id: number) {
  return fc.record({
    id: fc.constant(id),
    value: arbPineNumber,
    color: arbColor,
    title: arbOptString,
    style: fc.constantFrom(...LINE_STYLES),
  });
}

function arbLine(id: number) {
  return fc.record({
    id: fc.constant(id),
    x1: arbBarCoord,
    y1: arbPineNumber,
    x2: arbBarCoord,
    y2: arbPineNumber,
    color: arbColor,
    width: fc.integer({ min: 0, max: 5 }),
    style: fc.constantFrom(...LINE_STYLES),
    extend: fc.constantFrom(...LINE_EXTENDS),
    timeAnchored: fc.boolean(),
    forceOverlay: fc.boolean(),
  });
}

function arbLabel(id: number) {
  return fc.record({
    id: fc.constant(id),
    x: arbBarCoord,
    y: arbPineNumber,
    text: fc.string({ maxLength: 8 }),
    color: arbOptColor,
    textColor: arbColor,
    style: fc.constantFrom(...LABEL_STYLES),
    size: arbSize,
    tooltip: arbOptString,
    textAlign: fc.constantFrom(...TEXT_ALIGNS),
    yloc: fc.constantFrom(...Y_LOCATIONS),
    timeAnchored: fc.boolean(),
    forceOverlay: fc.boolean(),
  });
}

function arbBox(id: number) {
  return fc.record({
    id: fc.constant(id),
    left: arbBarCoord,
    top: arbPineNumber,
    right: arbBarCoord,
    bottom: arbPineNumber,
    borderColor: arbOptColor,
    borderWidth: fc.integer({ min: 0, max: 5 }),
    backgroundColor: arbOptColor,
    borderStyle: fc.constantFrom(...LINE_STYLES),
    extend: fc.constantFrom(...LINE_EXTENDS),
    text: fc.string({ maxLength: 8 }),
    textColor: arbColor,
    textSize: arbSize,
    textHorizontalAlign: fc.constantFrom(...TEXT_ALIGNS),
    textVerticalAlign: fc.constantFrom(...TEXT_ALIGNS),
    timeAnchored: fc.boolean(),
    forceOverlay: fc.boolean(),
  });
}

const arbTableCell = fc.record({
  column: fc.integer({ min: 0, max: 3 }),
  row: fc.integer({ min: 0, max: 3 }),
  text: fc.string({ maxLength: 6 }),
  textColor: arbColor,
  backgroundColor: arbOptColor,
  textSize: arbSize,
  columnSpan: fc.integer({ min: 1, max: 2 }),
  rowSpan: fc.integer({ min: 1, max: 2 }),
  textHorizontalAlign: fc.constantFrom(...TEXT_ALIGNS),
  textVerticalAlign: fc.constantFrom(...TEXT_ALIGNS),
  width: arbPineNumber,
  height: arbPineNumber,
  tooltip: arbOptString,
});

function arbTable(id: number) {
  return fc.record({
    id: fc.constant(id),
    position: fc.constantFrom(...TABLE_POSITIONS),
    columns: fc.integer({ min: 0, max: 4 }),
    rows: fc.integer({ min: 0, max: 4 }),
    backgroundColor: arbOptColor,
    borderColor: arbOptColor,
    borderWidth: fc.integer({ min: 0, max: 4 }),
    frameColor: arbOptColor,
    frameWidth: fc.integer({ min: 0, max: 4 }),
    cells: fc.array(arbTableCell, { minLength: 0, maxLength: 3 }),
    forceOverlay: fc.boolean(),
  });
}

function arbLinefill(id: number, lineIds: readonly number[]) {
  return fc.record({
    id: fc.constant(id),
    line1: fc.constantFrom(...lineIds),
    line2: fc.constantFrom(...lineIds),
    color: arbColor,
  });
}

function arbPolyline(id: number) {
  return fc.record({
    id: fc.constant(id),
    points: fc.array(
      fc.record({
        index: fc.integer({ min: 0, max: 100 }),
        price: arbNumber,
      }),
      { minLength: 0, maxLength: 4 },
    ),
    closed: fc.boolean(),
    lineColor: arbOptColor,
    fillColor: arbOptColor,
    style: fc.constantFrom(...LINE_STYLES),
    width: fc.integer({ min: 0, max: 4 }),
    curved: fc.boolean(),
    forceOverlay: fc.boolean(),
  });
}

const arbStrategySettings = fc.record({
  initialCapital: fc
    .double({ min: 1, max: 1e6, noNaN: true, noDefaultInfinity: true })
    .map((n) => (n === 0 ? 1 : n)),
  quantityType: fc.constantFrom(...QUANTITY_TYPES),
  quantityValue: arbNonNegNumber,
  commissionType: fc.constantFrom(...COMMISSION_TYPES),
  commissionValue: arbNonNegNumber,
  slippage: fc.integer({ min: 0, max: 10 }),
  pyramiding: fc.integer({ min: 0, max: 5 }),
  currency: arbOptString,
  processOrdersOnClose: fc.boolean(),
  calcOnEveryTick: fc.boolean(),
});

const arbOpenTrade = fc.record({
  entryId: fc.string({ maxLength: 6 }),
  entryComment: fc.string({ maxLength: 6 }),
  isLong: fc.boolean(),
  quantity: arbNumber,
  entryBar: fc.integer({ min: 0, max: 100 }),
  entryTime: fc.integer({ min: 0, max: 1_800_000_000_000 }),
  entryPrice: arbNumber,
  entryCommission: arbNumber,
  highestPrice: arbNumber,
  lowestPrice: arbNumber,
});

const arbTrade = fc.record({
  id: fc.integer({ min: 0, max: 50 }),
  entryId: fc.string({ maxLength: 6 }),
  entryComment: fc.string({ maxLength: 6 }),
  exitComment: fc.string({ maxLength: 6 }),
  exitId: fc.string({ maxLength: 6 }),
  isLong: fc.boolean(),
  quantity: arbNumber,
  entryBar: fc.integer({ min: 0, max: 100 }),
  entryTime: fc.integer({ min: 0, max: 1_800_000_000_000 }),
  entryPrice: arbNumber,
  exitBar: fc.integer({ min: 0, max: 100 }),
  exitTime: fc.integer({ min: 0, max: 1_800_000_000_000 }),
  exitPrice: arbNumber,
  commission: arbNumber,
  profit: arbNumber,
  maxRunup: arbNumber,
  maxDrawdown: arbNumber,
});

const arbStrategyReport: fc.Arbitrary<StrategyReport> = fc.record({
  settings: arbStrategySettings,
  trades: fc.array(arbTrade, { minLength: 0, maxLength: 4 }),
  openTrades: fc.array(arbOpenTrade, { minLength: 0, maxLength: 3 }),
  equity: fc.array(arbPineNumber, { minLength: 0, maxLength: 6 }),
  openProfit: arbNumber,
  chart: fc.constantFrom(...CHART_KINDS),
});

const arbSnapshot: fc.Arbitrary<PineOutputSnapshot> = fc
  .record({
    overlay: fc.boolean(),
    barCount: fc.integer({ min: 0, max: 8 }),
    behindChart: fc.boolean(),
    plotIds: arbIds(3),
    markerIds: arbIds(2),
    arrowIds: arbIds(2),
    bgIds: arbIds(2),
    barColorIds: arbIds(2),
    fillIds: arbIds(2),
    candleIds: arbIds(2),
    hlineIds: arbIds(2),
    lineIds: arbIds(3),
    labelIds: arbIds(2),
    boxIds: arbIds(2),
    tableIds: arbIds(2),
    linefillIds: arbIds(2),
    polylineIds: arbIds(2),
    strategy: fc.option(arbStrategyReport, { nil: null }),
  })
  .chain((shape) =>
    fc.record({
      overlay: fc.constant(shape.overlay),
      barCount: fc.constant(shape.barCount),
      behindChart: fc.constant(shape.behindChart),
      plots: fc.tuple(...shape.plotIds.map((id) => arbPlot(id, 6))),
      hlines: fc.tuple(...shape.hlineIds.map((id) => arbHline(id))),
      markers: fc.tuple(...shape.markerIds.map((id) => arbMarker(id, 6))),
      arrows: fc.tuple(...shape.arrowIds.map((id) => arbArrow(id, 6))),
      backgrounds: fc.tuple(...shape.bgIds.map((id) => arbColorSeries(id, 6))),
      barColors: fc.tuple(...shape.barColorIds.map((id) => arbColorSeries(id, 6))),
      fills:
        shape.plotIds.length === 0
          ? fc.constant([])
          : fc.tuple(...shape.fillIds.map((id) => arbFill(id, shape.plotIds, 6))),
      candles: fc.tuple(...shape.candleIds.map((id) => arbCandle(id, 6))),
      lines: fc.tuple(...shape.lineIds.map((id) => arbLine(id))),
      labels: fc.tuple(...shape.labelIds.map((id) => arbLabel(id))),
      boxes: fc.tuple(...shape.boxIds.map((id) => arbBox(id))),
      linefills:
        shape.lineIds.length === 0
          ? fc.constant([])
          : fc.tuple(...shape.linefillIds.map((id) => arbLinefill(id, shape.lineIds))),
      polylines: fc.tuple(...shape.polylineIds.map((id) => arbPolyline(id))),
      tables: fc.tuple(...shape.tableIds.map((id) => arbTable(id))),
      strategy: fc.constant(shape.strategy),
    }),
  );

const arbStep = fc.record({
  snapshot: arbSnapshot,
  mode: fc.constantFrom('encode' as const, 'rebuilt' as const, 'full' as const),
});

/**
 * Generates a sequence of snapshots that shares settings/flags across steps most of the time so
 * incremental change deltas (series edits, length changes, header changes, drawing upserts and
 * removals, strategy trade/equity updates) are heavily exercised alongside full deltas.
 */
const arbSequence = fc
  .tuple(
    fc.boolean(),
    fc.boolean(),
    fc.option(
      fc.record({
        settings: arbStrategySettings,
        chart: fc.constantFrom(...CHART_KINDS),
      }),
      { nil: null },
    ),
    fc.array(
      fc.record({
        step: arbStep,
        keepEnvelope: fc.boolean(),
        repeatPrev: fc.integer({ min: 0, max: 5 }).map((n) => n === 0),
      }),
      { minLength: 1, maxLength: 8 },
    ),
  )
  .map(([overlay, behindChart, strategyEnvelope, entries]) => {
    const steps: { snapshot: PineOutputSnapshot; mode: 'encode' | 'rebuilt' | 'full' }[] = [];
    for (const entry of entries) {
      const prev = steps.at(-1);
      if (entry.repeatPrev && prev !== undefined) {
        steps.push({ snapshot: prev.snapshot, mode: entry.step.mode });
        continue;
      }
      if (!entry.keepEnvelope) {
        steps.push(entry.step);
        continue;
      }
      const raw = entry.step.snapshot;
      const strategy: StrategyReport | null =
        strategyEnvelope === null
          ? null
          : {
              settings: strategyEnvelope.settings,
              chart: strategyEnvelope.chart,
              trades: raw.strategy?.trades ?? [],
              openTrades: raw.strategy?.openTrades ?? [],
              equity: raw.strategy?.equity ?? [],
              openProfit: raw.strategy?.openProfit ?? 0,
            };
      steps.push({
        mode: entry.step.mode,
        snapshot: { ...raw, overlay, behindChart, strategy },
      });
    }
    return steps;
  });

describe('DeltaState properties', () => {
  it('random sequences applied to PineOutputStore always equal decodeSnapshot and parse with OutputDelta', () => {
    fc.assert(
      fc.property(arbSequence, (steps) => {
        const differ = new DeltaState();
        const store = new PineOutputStore();

        for (const { snapshot, mode } of steps) {
          const delta =
            mode === 'full' ? differ.full(snapshot) : differ.encode(snapshot, mode === 'rebuilt');
          const parsed = OutputDelta.parse(delta);
          const applied = store.apply(parsed);
          expect(applied.kind).toBe('applied');
          expect(store.output).toEqual(decodeSnapshot(snapshot));
        }
      }),
      { numRuns: 100 },
    );
  });
});
