import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import {
  CHART_THEME_DARK,
  DISPLAY,
  type OutputDelta,
  type PineOutputSnapshot,
  type SymbolInfo,
} from '@md/protocol/pine';
import { syntheticBars, toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { type DecodedOutputSnapshot, decodeSnapshot } from '../decode/index.ts';
import { createPineTsEngine } from '../pinets/engine.ts';
import { PineOutputStore } from './index.ts';

const FIXTURES_DIR = resolve(import.meta.dirname, '../../../protocol/test/fixtures/pine');
const BUNDLED_DIR = resolve(import.meta.dirname, '../../../indicators/pine');

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

interface RunFixture {
  readonly script: string;
  readonly deltas: OutputDelta[];
  readonly snapshot: PineOutputSnapshot;
}

/** Exact equality on Float64Array / Uint8Array / nested objects, treating NaN === NaN. */
function assertSnapshotsEqual(
  actual: DecodedOutputSnapshot | null,
  expected: DecodedOutputSnapshot,
): void {
  expect(actual).not.toBeNull();
  expect(actual).toEqual(expected);
}

describe('PineOutputStore', () => {
  it('checks base against rev and asks for a snapshot on mismatch', () => {
    const store = new PineOutputStore();
    const emptySnapshot: PineOutputSnapshot = {
      overlay: false,
      barCount: 2,
      behindChart: false,
      plots: [
        {
          id: 1,
          title: 'Close',
          color: 0xffffffff,
          lineWidth: 1,
          style: 'line',
          display: DISPLAY.all,
          histBase: null,
          forceOverlay: false,
          values: [10, 20],
          colors: [0xffffffff, 0xffffffff],
        },
      ],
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

    // Change delta before any snapshot asks for snapshot.
    expect(
      store.apply({
        rev: 2,
        base: 1,
        barCount: 2,
        series: [],
        drawings: [],
        removed: [],
        strategy: null,
      }),
    ).toEqual({ kind: 'needs_snapshot', expectedBase: null, receivedBase: 1 });
    expect(store.rev).toBeNull();
    expect(store.output).toBeNull();

    // Full snapshot establishes rev 1.
    expect(store.apply({ rev: 1, base: null, full: emptySnapshot })).toEqual({
      kind: 'applied',
      rev: 1,
      changed: true,
    });
    expect(store.rev).toBe(1);

    // Unchanged delta (rev === base) keeps state intact and reports changed: false.
    expect(
      store.apply({
        rev: 1,
        base: 1,
        barCount: 2,
        series: [],
        drawings: [],
        removed: [],
        strategy: null,
      }),
    ).toEqual({ kind: 'applied', rev: 1, changed: false });

    // Stale/skipped base asks for snapshot without mutating store.
    expect(
      store.apply({
        rev: 4,
        base: 3,
        barCount: 3,
        series: [],
        drawings: [],
        removed: [],
        strategy: null,
      }),
    ).toEqual({ kind: 'needs_snapshot', expectedBase: 1, receivedBase: 3 });
    expect(store.rev).toBe(1);

    // Tail that shortens a series (e.g. halted script) works cleanly.
    expect(
      store.apply({
        rev: 2,
        base: 1,
        barCount: 1,
        series: [
          {
            kind: 'plot',
            from: 1,
            id: 1,
            title: 'Close',
            color: 0xffffffff,
            lineWidth: 2,
            style: 'line',
            display: DISPLAY.all,
            histBase: null,
            forceOverlay: false,
            values: [],
            colors: [],
          },
        ],
        drawings: [],
        removed: [],
        strategy: null,
      }),
    ).toEqual({ kind: 'applied', rev: 2, changed: true });
    expect(store.output?.plots[0]?.values.length).toBe(1);
    expect(store.output?.plots[0]?.lineWidth).toBe(2);
    expect(store.output?.barCount).toBe(1);
  });

  it('reaches the exact committed snapshot across every delta fixture', () => {
    const runsDir = resolve(FIXTURES_DIR, 'runs');
    const files = readdirSync(runsDir).filter((name) => name.endsWith('.json'));
    expect(files.length).toBe(33);

    for (const file of files) {
      const fixture = JSON.parse(readFileSync(resolve(runsDir, file), 'utf8')) as RunFixture;
      const store = new PineOutputStore();
      for (const delta of fixture.deltas) {
        const applied = store.apply(delta);
        expect(applied.kind, `${fixture.script} rev ${delta.rev}`).toBe('applied');
      }
      assertSnapshotsEqual(store.output, decodeSnapshot(fixture.snapshot));
    }
  });

  it('matches the whole output after every tick of 500 history bars and 200 ticks', async () => {
    const HISTORY = 500;
    const TICKS = 200;
    const SPACING_MS = 3_600_000;
    const bars = syntheticBars(HISTORY + 2, { spacingMs: SPACING_MS });

    const scripts = [
      {
        name: 'ichimoku-cloud',
        source: readFileSync(resolve(BUNDLED_DIR, 'ichimoku-cloud.pine'), 'utf8'),
      },
      { name: 'macd', source: readFileSync(resolve(BUNDLED_DIR, 'macd.pine'), 'utf8') },
      {
        name: 'strategy',
        source: readFileSync(resolve(FIXTURES_DIR, 'scripts/strategy.pine'), 'utf8'),
      },
      {
        name: 'labels',
        source: readFileSync(resolve(FIXTURES_DIR, 'scripts/labels.pine'), 'utf8'),
      },
    ];

    const engine = createPineTsEngine();
    await engine.createFeed('btc-1h', SYMBOL, toBarBlock(bars.slice(0, HISTORY)));

    const stores = new Map<string, PineOutputStore>();
    for (const script of scripts) {
      const created = await engine.createInstance(script.name, {
        feed: 'btc-1h',
        source: script.source,
        inputs: {},
        theme: CHART_THEME_DARK,
        alertMode: false,
        logs: false,
        styleOverrides: {},
        visibleRange: null,
      });
      expect(created.kind).toBe('created');
      stores.set(script.name, new PineOutputStore());
    }

    // `setStyle` with no choices answers the whole output as it stands: the fresh snapshot.
    const verifyAll = async (nowMs: number, label: string): Promise<void> => {
      for (const script of scripts) {
        const run = await engine.run(script.name, { nowMs });
        if (run.kind !== 'output') {
          throw new Error(`unexpected run result for ${script.name} at ${label}`);
        }
        expect(run.error, `${script.name} ${label}`).toBeNull();

        const store = stores.get(script.name);
        if (store === undefined) throw new Error('missing store');
        const applied = store.apply(run.delta);
        expect(applied.kind, `${script.name} ${label}`).toBe('applied');

        const fresh = await engine.setStyle(script.name, {});
        if (!('full' in fresh)) throw new Error('setStyle answered a change');
        assertSnapshotsEqual(store.output, decodeSnapshot(fresh.full));
      }
    };

    // Initial run over 500 history bars.
    const lastHistory = bars[HISTORY - 1];
    const nextBar = bars[HISTORY];
    if (lastHistory === undefined || nextBar === undefined) {
      throw new Error('missing test bars');
    }
    await verifyAll(lastHistory.closeTime, 'history');

    // 200 live ticks of bar 500 forming.
    let high = nextBar.open;
    let low = nextBar.open;
    for (let tick = 1; tick <= TICKS; tick += 1) {
      const progress = tick / TICKS;
      const wobble = Math.sin(tick * 0.7) * (nextBar.high - nextBar.low) * 0.4 * (1 - progress);
      const close = nextBar.open + (nextBar.close - nextBar.open) * progress + wobble;
      high = Math.max(high, close);
      low = Math.min(low, close);
      const forming: Candle = {
        openTime: nextBar.openTime,
        closeTime: UNCONFIRMED_CLOSE_TIME,
        open: nextBar.open,
        high,
        low,
        close,
        volume: nextBar.volume * progress,
      };
      await engine.spliceFeed('btc-1h', HISTORY, toBarBlock([forming]));
      const nowMs = nextBar.openTime + Math.trunc((tick * SPACING_MS) / (TICKS + 1));
      await verifyAll(nowMs, `tick-${tick}`);
    }

    // Bar 500 closes.
    await engine.spliceFeed('btc-1h', HISTORY, toBarBlock([nextBar]));
    await verifyAll(nextBar.closeTime, 'close');
  }, 120_000);
});

describe('the chart accuracy review', () => {
  const BARS = 20_000;

  function longPlot(id: number, values: (number | null)[]) {
    return {
      id,
      title: null,
      color: 0xffffffff,
      lineWidth: 1,
      style: 'line' as const,
      display: DISPLAY.all,
      histBase: null,
      forceOverlay: false,
      values,
      colors: values.map(() => 0xffffffff),
    };
  }

  function longSnapshot(plots: number): PineOutputSnapshot {
    const values = Array.from({ length: BARS }, (_, i) => i);
    return {
      overlay: true,
      barCount: BARS,
      behindChart: false,
      plots: Array.from({ length: plots }, (_, id) => longPlot(id, values)),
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

  /** A change delta from `rev` putting `value` at bar `from` of every plot, and nothing else. */
  function tail(rev: number, plots: number, from: number, value: number): OutputDelta {
    return {
      rev: rev + 1,
      base: rev,
      barCount: from + 1,
      series: Array.from({ length: plots }, (_, id) => ({
        kind: 'plot' as const,
        from,
        ...longPlot(id, [value]),
      })),
      drawings: [],
      removed: [],
      strategy: null,
    };
  }

  it('R7: a one-bar delta updates the long channels in place', () => {
    const store = new PineOutputStore();
    store.apply({ rev: 1, base: null, full: longSnapshot(3) });
    const before = store.output?.plots.map((plot) => [plot.values.buffer, plot.colors.buffer]);
    expect(store.apply(tail(1, 3, BARS - 1, -1))).toEqual({
      kind: 'applied',
      rev: 2,
      changed: true,
    });
    for (const [index, plot] of (store.output?.plots ?? []).entries()) {
      expect(plot.values.length).toBe(BARS);
      expect(plot.values[BARS - 2]).toBe(BARS - 2);
      expect(plot.values[BARS - 1]).toBe(-1);
      expect(plot.values.buffer).toBe(before?.[index]?.[0]);
      expect(plot.colors.buffer).toBe(before?.[index]?.[1]);
    }
    expect(store.rev).toBe(2);
  });

  it('R7: bars appended one at a time grow the channels geometrically', () => {
    const store = new PineOutputStore();
    store.apply({ rev: 1, base: null, full: longSnapshot(1) });
    const buffers = new Set<ArrayBufferLike>();
    let rev = 1;
    for (let bar = BARS; bar < BARS + 1_000; bar += 1) {
      expect(store.apply(tail(rev, 1, bar, bar)).kind).toBe('applied');
      rev += 1;
      const plot = store.output?.plots[0];
      if (plot !== undefined) buffers.add(plot.values.buffer);
    }
    const plot = store.output?.plots[0];
    expect(plot?.values.length).toBe(BARS + 1_000);
    expect(plot?.values[BARS + 999]).toBe(BARS + 999);
    expect(plot?.values[BARS - 1]).toBe(BARS - 1);
    // The first append doubles the room, which holds the other 999.
    expect(buffers.size).toBe(1);
  });

  it('R7: a frozen copy keeps its values while the store updates in place', () => {
    const store = new PineOutputStore();
    store.apply({ rev: 1, base: null, full: longSnapshot(1) });
    const frozen = new Float64Array(store.output?.plots[0]?.values ?? []);
    store.apply(tail(1, 1, BARS - 1, -1));
    expect(frozen[BARS - 1]).toBe(BARS - 1);
    expect(store.output?.plots[0]?.values[BARS - 1]).toBe(-1);
  });
});
