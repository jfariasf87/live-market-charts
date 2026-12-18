// The chart accuracy review's cross-layer findings, each named after its ID: a script runs
// on the real PineTS adapter, its output goes through the output store (and, for R1, the chart's
// runs), and a real chart engine paints it with its own Pine painters, as the page does.
import {
  type ChartPalette,
  type DisplayOp,
  FRAME_PARTS,
  fixedAdvanceMetrics,
  type PineOutputView,
  RecordingContext,
} from '@md/chart/api';
import { ChartEngine } from '@md/chart/engine';
import { attachPineSeries } from '@md/chart/pine/series';
import { createPineStoreView } from '@md/chart/pine/store-adapter';
import { PineOutputStore } from '@md/pine-bridge/output-store';
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import { CHART_THEME_DARK, type SymbolInfo } from '@md/protocol/pine';
import { toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { FakeTimers } from '../../app/testing.tsx';
import { ChartBarsTap } from './bars.ts';
import { ChartPineRuntime, type RunContext } from './runtime.ts';
import { flush, instance, testEngine } from './testing.ts';

const MINUTE = 60_000;
/** Each bar's slot on the test chart, in CSS pixels. */
const SLOT = 20;

const SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: null,
  chart: 'standard',
};

const PALETTE: ChartPalette = {
  surface: '#16181c',
  grid: '#2b2f36',
  text: '#e8eaed',
  textSecondary: '#9aa0a6',
  border: '#3c4048',
  watermark: 'rgba(255, 255, 255, 0.086)',
  crosshair: 'rgba(135, 135, 135, 0.6)',
  gradientBottom: '#191c22',
  fontFamily: 'Inter',
};

const CONTEXT: RunContext = {
  market: { source: 'binance', symbol: 'BTCUSDT' },
  chartType: 'candles',
  style: {},
  theme: CHART_THEME_DARK,
  takesIndicators: true,
  cap: null,
};

/** A one-minute candle at `close`, closed at the end of its minute. */
function minute(index: number, close: number): Candle {
  return {
    openTime: index * MINUTE,
    closeTime: (index + 1) * MINUTE,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1,
  };
}

/** Runs `source` over `bars` at `nowMs` on the adapter, its output kept by an output store. */
async function ran(source: string, bars: readonly Candle[], nowMs: number) {
  const engine = createPineTsEngine();
  await engine.createFeed('chart', SYMBOL, toBarBlock(bars));
  const created = await engine.createInstance('i', {
    feed: 'chart',
    source,
    inputs: {},
    theme: CHART_THEME_DARK,
    alertMode: false,
    logs: false,
    styleOverrides: {},
    visibleRange: null,
  });
  expect(created.kind).toBe('created');
  const result = await engine.run('i', { nowMs });
  if (result.kind !== 'output') throw new Error(`the run failed: ${JSON.stringify(result)}`);
  const store = new PineOutputStore();
  expect(store.apply(result.delta).kind).toBe('applied');
  return store;
}

/** A real chart, its clock at `nowMs`, painting Pine outputs. */
function chart(nowMs: number): ChartEngine {
  const engine = new ChartEngine({
    palette: PALETTE,
    size: { cssWidth: 400, cssHeight: 124, dpr: 1 },
    measure: (text, font) => fixedAdvanceMetrics(text, font).width,
    now: () => 0,
    wallClock: () => nowMs,
  });
  attachPineSeries(engine);
  engine.setCanvas({ margins: { top: 0, bottom: 0, right: 0 } });
  return engine;
}

/**
 * Every bar of `engine` in view in a `SLOT`-wide slot, prices 0 to 100 over a plot 100 px high.
 */
function showAll(engine: ChartEngine, count: number): void {
  engine.moveViewport(
    {
      horizontal: { visible: count, rightOffset: 0 },
      vertical: { zoom: 1, manual: { minimum: 0, maximum: 100 } },
    },
    'api',
  );
  engine.resize({
    cssWidth: count * SLOT + engine.frame().priceAxis.width,
    cssHeight: 124,
    dpr: 1,
  });
}

/** A real chart over `bars` showing `view`. */
function chartOf(bars: readonly Candle[], view: PineOutputView): ChartEngine {
  const engine = chart((bars.at(-1)?.closeTime ?? 0) + MINUTE);
  engine.setBars(toBarBlock(bars));
  engine.setPine('script', view, {
    name: 'Script',
    visible: true,
    visualOrder: 'script',
    paneCollapsed: false,
    order: 0,
  });
  showAll(engine, bars.length);
  return engine;
}

/** A chart's runs on the real adapter, the chart a real one, its clock `nowMs`. */
async function runs(options: { readonly nowMs: number; readonly cap?: number | null }) {
  const test = await testEngine();
  const engine = chart(options.nowMs);
  const tap = new ChartBarsTap(engine);
  const timers = new FakeTimers();
  timers.now = options.nowMs;
  const runtime = new ChartPineRuntime({
    chart: engine,
    bars: tap,
    engine: () => test.engine,
    now: () => timers.now,
    timer: timers.timer,
    onStatus: () => {},
  });
  runtime.setContext({ ...CONTEXT, cap: options.cap ?? null });
  return { test, engine, tap, runtime };
}

/**
 * What the Pine layers painted: the chart's own layers never clip, so the ops inside a clip are
 * the scripts'.
 */
function pineOps(engine: ChartEngine): DisplayOp[] {
  const scene = new RecordingContext();
  engine.layers.changed([...FRAME_PARTS]);
  engine.paint({ scene, overlay: new RecordingContext() });
  const ops: DisplayOp[] = [];
  let depth = 0;
  for (const op of scene.displayList()) {
    if (op.op === 'clip') depth = 1;
    else if (depth > 0 && op.op === 'save') depth += 1;
    else if (depth > 0 && op.op === 'restore') depth -= 1;
    else if (depth > 0) ops.push(op);
  }
  return ops;
}

/** The bar an x stands on. */
function barAtX(engine: ChartEngine, x: number): number {
  return Math.round((x - engine.frame().projection.x(0)) / SLOT);
}

/** The bar each filled column stands on. */
function columnBars(engine: ChartEngine, ops: readonly DisplayOp[]): number[] {
  return ops.flatMap((op) =>
    op.op === 'fillRect' ? [barAtX(engine, Number(op.args[0]) + Number(op.args[2]) / 2)] : [],
  );
}

/**
 * The bars the stroked paths' points stand on, and the prices there (`y = 100 - price`): a line
 * plot's; a label's filled pointer is left out.
 */
function linePoints(engine: ChartEngine, ops: readonly DisplayOp[]): [number, number][] {
  const points: [number, number][] = [];
  let path: [number, number][] = [];
  for (const op of ops) {
    if (op.op === 'beginPath') path = [];
    else if (op.op === 'moveTo' || op.op === 'lineTo') {
      path.push([barAtX(engine, Number(op.args[0])), 100 - Number(op.args[1])]);
    } else if (op.op === 'stroke') points.push(...path);
  }
  return points;
}

/** The bars the texts drawn stand on, by text. */
function textBars(engine: ChartEngine, ops: readonly DisplayOp[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const op of ops) {
    if (op.op === 'fillText') out[String(op.args[0])] = barAtX(engine, Number(op.args[1]));
  }
  return out;
}

const STRATEGY = [
  '//@version=6',
  'strategy("alignment", overlay=true)',
  'plot(close)',
  'if barstate.islast',
  '    label.new(bar_index, close, "last")',
].join('\n');

describe('the chart accuracy review, through the adapter, the store and the painters', () => {
  it('R1: a strategy that skips the forming bar draws its bars on their own candles', async () => {
    const bars = [minute(0, 10), minute(1, 20), minute(2, 30)];
    const rig = await runs({ nowMs: 2 * MINUTE + 30_000 });
    rig.tap.setBars(toBarBlock(bars));
    rig.runtime.setInstances([instance('s', STRATEGY)]);
    await flush();
    showAll(rig.engine, 3);
    const ops = pineOps(rig.engine);
    expect(linePoints(rig.engine, ops)).toEqual([
      [0, 10],
      [1, 20],
    ]);
    expect(textBars(rig.engine, ops)).toEqual({ last: 1 });
  });

  it('R1: under a phone’s cap, the bars it leaves out stay apart from the forming one', async () => {
    const bars = [minute(0, 10), minute(1, 20), minute(2, 30), minute(3, 40), minute(4, 50)];
    const rig = await runs({ nowMs: 4 * MINUTE + 30_000, cap: 3 });
    rig.tap.setBars(toBarBlock(bars));
    rig.runtime.setInstances([instance('s', STRATEGY)]);
    await flush();
    showAll(rig.engine, 5);
    const ops = pineOps(rig.engine);
    // The cap runs the newest three; the strategy runs two of them, the third is forming.
    expect(linePoints(rig.engine, ops)).toEqual([
      [2, 30],
      [3, 40],
    ]);
    expect(textBars(rig.engine, ops)).toEqual({ last: 3 });
  });

  it('R1: an output stays on its candles while a newer bar waits for its run', async () => {
    const bars = [minute(0, 10), minute(1, 20), minute(2, 30)];
    const rig = await runs({ nowMs: 10 * MINUTE });
    rig.tap.setBars(toBarBlock(bars));
    rig.runtime.setInstances([
      instance('p', '//@version=6\nindicator("p", overlay=true)\nplot(close)'),
    ]);
    await flush();
    const held = rig.test.hold(rig.test.calls.find((c) => c.startsWith('run '))?.slice(4) ?? '');
    rig.tap.spliceBars(3, toBarBlock([minute(3, 40)]));
    await flush();
    showAll(rig.engine, 4);
    expect(linePoints(rig.engine, pineOps(rig.engine))).toEqual([
      [0, 10],
      [1, 20],
      [2, 30],
    ]);
    held.release();
    await flush();
    showAll(rig.engine, 4);
    expect(linePoints(rig.engine, pineOps(rig.engine))).toEqual([
      [0, 10],
      [1, 20],
      [2, 30],
      [3, 40],
    ]);
  });

  it('R1: an output kept while its script restarts stays on its candles as bars arrive', async () => {
    const bars = [minute(0, 10), minute(1, 20), minute(2, 30)];
    const rig = await runs({ nowMs: 10 * MINUTE });
    rig.tap.setBars(toBarBlock(bars));
    const source = '//@version=6\nindicator("p", overlay=true)\nlength = input.int(1)\nplot(close)';
    rig.runtime.setInstances([instance('p', source)]);
    await flush();
    const id = rig.test.calls.find((call) => call.startsWith('run '))?.slice(4) ?? '';
    const held = rig.test.hold(id);
    // New inputs restart the script: its last output stays on screen until the new one runs.
    rig.runtime.setInstances([
      instance('p', source, { inputs: { length: { kind: 'int', value: 2 } } }),
    ]);
    rig.tap.spliceBars(3, toBarBlock([minute(3, 40)]));
    await flush();
    showAll(rig.engine, 4);
    expect(linePoints(rig.engine, pineOps(rig.engine)).map(([bar]) => bar)).toEqual([0, 1, 2]);
    held.release();
    await flush();
    showAll(rig.engine, 4);
    expect(linePoints(rig.engine, pineOps(rig.engine)).map(([bar]) => bar)).toEqual([0, 1, 2, 3]);
  });

  it('R1: older bars put in front move the output’s first bar with them', async () => {
    const rig = await runs({ nowMs: 10 * MINUTE });
    rig.tap.setBars(toBarBlock([minute(2, 30), minute(3, 40), minute(4, 50)]));
    rig.runtime.setInstances([
      instance('p', '//@version=6\nindicator("p", overlay=true)\nplot(close)'),
    ]);
    await flush();
    rig.tap.prependBars(toBarBlock([minute(0, 10), minute(1, 20)]));
    await flush();
    showAll(rig.engine, 5);
    expect(linePoints(rig.engine, pineOps(rig.engine))).toEqual([
      [0, 10],
      [1, 20],
      [2, 30],
      [3, 40],
      [4, 50],
    ]);
  });

  it('R1: a run that stops part way draws the bars before it where they ran', async () => {
    const bars = [minute(0, 10), minute(1, 20), minute(2, 30), minute(3, 40)];
    const rig = await runs({ nowMs: 10 * MINUTE });
    rig.tap.setBars(toBarBlock(bars));
    rig.runtime.setInstances([
      instance(
        'f',
        '//@version=6\nindicator("f", overlay=true)\nif bar_index == 2\n    runtime.error("boom")\nplot(close)',
      ),
    ]);
    await flush();
    showAll(rig.engine, 4);
    expect(linePoints(rig.engine, pineOps(rig.engine))).toEqual([
      [0, 10],
      [1, 20],
    ]);
  });

  it('R3: bars whose plot colour is an explicit na paint no column', async () => {
    const bars = [minute(0, 10), minute(1, 20), minute(2, 30), minute(3, 40)];
    const store = await ran(
      '//@version=6\nindicator("hidden")\nplot(close, style=plot.style_columns, color=bar_index % 2 == 0 ? color.red : na)',
      bars,
      10 * MINUTE,
    );
    const engine = chartOf(bars, createPineStoreView(store, false));
    // Bars 0 and 2 are red; the script hid bars 1 and 3.
    expect(columnBars(engine, pineOps(engine))).toEqual([0, 2]);
  });

  it('R3: markers whose colour is an explicit na paint no shape', async () => {
    const bars = [minute(0, 10), minute(1, 20), minute(2, 30), minute(3, 40)];
    const store = await ran(
      '//@version=6\nindicator("hidden")\nplotshape(true, style=shape.circle, color=bar_index % 2 == 0 ? color.red : na)',
      bars,
      10 * MINUTE,
    );
    const engine = chartOf(bars, createPineStoreView(store, false));
    expect(pineOps(engine).filter((op) => op.op === 'arc')).toHaveLength(2);
  });
});

describe('the second charts review', () => {
  it('R16: a run that changed nothing leaves its output on the bars it ran on', async () => {
    const rig = await runs({ nowMs: 10 * MINUTE });
    rig.tap.setBars(toBarBlock([minute(2, 30), minute(3, 40), minute(4, 50)]));
    rig.runtime.setInstances([
      instance('p', '//@version=6\nindicator("p", overlay=true)\nplot(close)'),
    ]);
    await flush();
    const id = rig.test.calls.find((call) => call.startsWith('run '))?.slice(4) ?? '';
    // What the engine answers a run over what it already ran: nothing changed.
    const unchanged = await rig.test.engine.run(id, { nowMs: 10 * MINUTE, visibleRange: null });
    if (unchanged.kind !== 'output' || unchanged.delta.base === null) {
      throw new Error('expected a change delta');
    }
    expect(unchanged.delta.rev).toBe(unchanged.delta.base);
    // Older bars come in front, and the run over them answers that nothing changed (a skipped
    // tick, a run that never was): the output stays on the bars 2 to 4 it ran on.
    rig.test.answer(id, unchanged);
    rig.tap.prependBars(toBarBlock([minute(0, 10), minute(1, 20)]));
    await flush();
    showAll(rig.engine, 5);
    expect(linePoints(rig.engine, pineOps(rig.engine))).toEqual([
      [2, 30],
      [3, 40],
      [4, 50],
    ]);
  });
});

describe('R17: outputs belong to the market they ran on', () => {
  const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;
  const ETH = { source: 'binance', symbol: 'ETHUSDT' } as const;
  const RATE = { source: 'frankfurter', symbol: 'USD/COP' } as const;
  const DAY = 86_400_000;
  const BANDS =
    '//@version=6\nindicator("bands", overlay=true)\nplot(close + 500)\nplot(close - 500)';

  /** The rig on BTC's minutes near 59,000, a script on it run. */
  async function onBitcoin() {
    const rig = await runs({ nowMs: 10 * MINUTE });
    rig.tap.setMarket({ market: BTC, timeframe: '1m' });
    rig.tap.setBars(toBarBlock(Array.from({ length: 5 }, (_, i) => minute(i, 59_000 + i))));
    rig.runtime.setInstances([instance('b', BANDS)]);
    await flush();
    expect(rig.engine.frame().scale?.maximum).toBeGreaterThan(59_000);
    return rig;
  }

  /** Each day at `close`, opening at midnight. */
  function days(count: number, close: number): Candle[] {
    return Array.from({ length: count }, (_, i) => ({
      ...minute(0, close + i),
      openTime: i * DAY,
      closeTime: (i + 1) * DAY - 1,
    }));
  }

  it('R17: a day’s rate after a market whose bars failed shows no output of the market before', async () => {
    const rig = await onBitcoin();
    // USD/COP at a minute: the load fails, no bars come. A day's rate takes no indicators.
    rig.tap.setMarket({ market: RATE, timeframe: '1m' });
    rig.runtime.setContext({ ...CONTEXT, market: RATE, takesIndicators: false });
    await flush();
    expect(rig.engine.frame().pine).toEqual([]);
    // At a day, its bars come: the axis reads them alone.
    rig.tap.setMarket({ market: RATE, timeframe: '1D' });
    rig.tap.setBars(toBarBlock(days(20, 3_600)));
    await flush();
    expect(rig.engine.frame().pine).toEqual([]);
    expect(rig.engine.frame().scale?.maximum).toBeLessThan(4_000);
  });

  it('R17: the next market’s bars never show the outputs of the one before, while its scripts run', async () => {
    const rig = await onBitcoin();
    rig.tap.setMarket({ market: ETH, timeframe: '1m' });
    rig.runtime.setContext({ ...CONTEXT, market: ETH });
    // Taken off at once, before any bar of ETH comes.
    expect(rig.engine.frame().pine).toEqual([]);
    await flush();
    const id = rig.test.calls.find((call) => call.startsWith('run '))?.slice(4) ?? '';
    const held = rig.test.hold(id);
    rig.tap.setBars(toBarBlock(Array.from({ length: 5 }, (_, i) => minute(i, 3_000 + i))));
    await flush();
    expect(rig.engine.frame().scale?.maximum).toBeLessThan(4_000);
    held.release();
    await flush();
    // ETH's own run: its bands, and nothing of BTC's.
    expect(rig.engine.frame().scale?.maximum).toBeGreaterThan(3_400);
    expect(rig.engine.frame().scale?.maximum).toBeLessThan(4_000);
  });

  it('R17: an output kept while its script restarts leaves with its market too', async () => {
    const rig = await runs({ nowMs: 10 * MINUTE });
    rig.tap.setMarket({ market: BTC, timeframe: '1m' });
    rig.tap.setBars(toBarBlock(Array.from({ length: 5 }, (_, i) => minute(i, 59_000 + i))));
    const source = `${BANDS}\nlength = input.int(1)`;
    rig.runtime.setInstances([instance('b', source)]);
    await flush();
    const id = rig.test.calls.find((call) => call.startsWith('run '))?.slice(4) ?? '';
    const held = rig.test.hold(id);
    // New inputs: BTC's output is kept on screen while the new run is due.
    rig.runtime.setInstances([
      instance('b', source, { inputs: { length: { kind: 'int', value: 2 } } }),
    ]);
    await flush();
    expect(rig.engine.frame().scale?.maximum).toBeGreaterThan(59_000);
    // The market goes before that run comes: what was kept goes with it.
    rig.tap.setMarket({ market: ETH, timeframe: '1m' });
    rig.runtime.setContext({ ...CONTEXT, market: ETH });
    rig.tap.setBars(toBarBlock(Array.from({ length: 5 }, (_, i) => minute(i, 3_000 + i))));
    await flush();
    expect(rig.engine.frame().scale?.maximum).toBeLessThan(4_000);
    // The script is made on ETH's bars, its first run there held: still nothing of BTC's.
    held.release();
    const first = rig.test.hold(id);
    await flush();
    expect(rig.engine.frame().pine.map((each) => each.instanceId)).toEqual(['b']);
    expect(rig.engine.frame().scale?.maximum).toBeLessThan(4_000);
    first.release();
    await flush();
    expect(rig.engine.frame().scale?.maximum).toBeLessThan(4_000);
  });

  it('R17: another timeframe of the same market takes the outputs off too', async () => {
    const rig = await onBitcoin();
    // The context names the market alone: the bars' timeframe is the chart's to say.
    rig.tap.setMarket({ market: BTC, timeframe: '1h' });
    expect(rig.engine.frame().pine).toEqual([]);
    await flush();
    expect(rig.engine.frame().pine).toEqual([]);
  });

  it('R17: a chart that turns Heikin Ashi takes its candles’ outputs off at once', async () => {
    const rig = await onBitcoin();
    rig.runtime.setContext({ ...CONTEXT, chartType: 'heikin_ashi' });
    expect(rig.engine.frame().pine).toEqual([]);
    await flush();
    expect(rig.engine.frame().pine.map((each) => each.instanceId)).toEqual(['b']);
  });

  it('R17: a new brick size takes the outputs of the old bricks off at once', async () => {
    const rig = await onBitcoin();
    const renko = (amount: number): RunContext => ({
      ...CONTEXT,
      chartType: 'renko',
      style: { renko: { size: { method: 'traditional', amount } } },
    });
    rig.runtime.setContext(renko(1));
    await flush();
    expect(rig.engine.frame().pine.map((each) => each.instanceId)).toEqual(['b']);
    // The same type, other bricks: what ran on the old ones goes.
    rig.runtime.setContext(renko(2));
    expect(rig.engine.frame().pine).toEqual([]);
    await flush();
    expect(rig.engine.frame().pine.map((each) => each.instanceId)).toEqual(['b']);
  });

  it('R17: a chart that turns price-based takes its candles’ outputs off until they run on its bricks', async () => {
    const rig = await onBitcoin();
    rig.runtime.setContext({
      ...CONTEXT,
      chartType: 'renko',
      style: { renko: { size: { method: 'traditional', amount: 1 } } },
    });
    expect(rig.engine.frame().pine).toEqual([]);
    await flush();
    expect(rig.engine.frame().pine.map((each) => each.instanceId)).toEqual(['b']);
  });
});
