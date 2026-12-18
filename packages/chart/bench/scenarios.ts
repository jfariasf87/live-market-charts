// Chart performance benchmark scenarios (K-09), plus the 100k-candle layout-time cases moved out
// of `src/engine/engine.test.ts` so wall-clock timings never flake under CI load.
// Pure over `@md/chart`, `@md/core`, and `@md/protocol` so it runs identically in Chromium and Node.
import { addOverlay, setOverlayScale } from '@md/core/chart/overlay';
import { fixed } from '@md/core/format';
import { BAR_STRIDE } from '@md/protocol/base';
import type { StoredDrawing } from '@md/protocol/drawing';
import { type Decoded, DISPLAY, type LabelOutput, type PlotOutput } from '@md/protocol/pine';
import {
  type ChartPalette,
  type DrawingPort,
  FRAME_PARTS,
  fixedAdvanceMetrics,
  LAYERS,
  type Layer,
  type PineOutputView,
  RecordingContext,
} from '../src/api/index.ts';
import { ChartEngine, createChart } from '../src/engine/index.ts';
import { attachOverlays } from '../src/overlay/index.ts';
import { attachPineSeries } from '../src/pine/series/index.ts';
import { useLine } from '../src/render/index.ts';
import { attachSeries } from '../src/series/index.ts';

export const SCENARIO_IDS = [
  'candles-100k',
  'plots-20-labels-300',
  'drawings-200',
  'plots-5-zoomed-out-100k',
] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

/**
 * How each scenario looks at its bars: how many it holds, how many are in view and how far each
 * frame pans. The zoomed-out one (the second charts review's R11) holds a long history and shows
 * 2,500 bars, two to a pixel column, under five Pine lines.
 */
const SCENARIO_VIEWS = {
  'candles-100k': { bars: 100_000, visible: 160, pan: 1, plots: 0, labels: 0 },
  'plots-20-labels-300': { bars: 2_000, visible: 160, pan: 1, plots: 20, labels: 300 },
  'drawings-200': { bars: 2_000, visible: 160, pan: 1, plots: 0, labels: 0 },
  'plots-5-zoomed-out-100k': { bars: 100_000, visible: 2_500, pan: 15, plots: 5, labels: 0 },
} as const satisfies Record<
  ScenarioId,
  {
    readonly bars: number;
    readonly visible: number;
    readonly pan: number;
    readonly plots: number;
    readonly labels: number;
  }
>;

/** Performance budgets from K-09 (p95 frame time in milliseconds). */
export const DESKTOP_P95_BUDGET_MS = 8;
export const THROTTLED_4X_P95_BUDGET_MS = 16;

const HOUR_MS = 3_600_000;
const BENCH_SIZE = { cssWidth: 1280, cssHeight: 720, dpr: 1 } as const;
const LATE_CLOCK = Date.UTC(2100, 0, 1);

export const BENCH_PALETTE: ChartPalette = {
  surface: '#16181c',
  grid: '#2b2f36',
  text: '#e8eaed',
  textSecondary: '#9aa0a6',
  border: '#3c4048',
  watermark: 'rgba(255, 255, 255, 0.086)',
  crosshair: 'rgba(135, 135, 135, 0.6)',
  gradientBottom: '#191c22',
  fontFamily: 'Inter, system-ui, sans-serif',
};

const PLOT_COLORS: readonly number[] = [
  0x26a69aff, 0xef5350ff, 0xff9800ff, 0x9c27b0ff, 0x00bcd4ff, 0x8bc34aff, 0xffc107ff, 0xe91e63ff,
  0x4caf50ff, 0xff5722ff,
];

/** Deterministic hourly candle block (`count` bars) matching `engine/testing.ts`'s series. */
export function createBenchBars(count: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let index = 0; index < count; index += 1) {
    const close = 100 + Math.sin(index * 0.7) * 20 + index * 0.5;
    block.set(
      [
        index * HOUR_MS,
        (index + 1) * HOUR_MS - 1,
        close - 1,
        close + 2,
        close - 3,
        close,
        10 + index,
      ],
      index * BAR_STRIDE,
    );
  }
  return block;
}

/** Builds a decoded `PineOutputView` holding `plotCount` plots and `labelCount` labels. */
export function createPlotsAndLabelsView(
  barCount: number,
  plotCount = 20,
  labelCount = 300,
): PineOutputView {
  const plots: Decoded<PlotOutput>[] = [];
  for (let p = 0; p < plotCount; p += 1) {
    const values = new Float64Array(barCount);
    const colors = new Float64Array(barCount);
    const color = PLOT_COLORS[p % PLOT_COLORS.length] ?? 0x26a69aff;
    const offset = (p - plotCount / 2) * 1.5;
    for (let i = 0; i < barCount; i += 1) {
      values[i] = 100 + Math.sin(i * 0.7 + p * 0.15) * 20 + i * 0.5 + offset;
      colors[i] = color;
    }
    plots.push({
      id: p + 1,
      title: `Plot ${p + 1}`,
      color,
      lineWidth: 1,
      style: 'line',
      display: DISPLAY.all,
      histBase: null,
      forceOverlay: false,
      values,
      colors,
    });
  }

  const labels: LabelOutput[] = [];
  const startBar = Math.max(0, barCount - labelCount);
  for (let i = 0; i < labelCount; i += 1) {
    const bar = Math.min(barCount - 1, startBar + i);
    const price = 100 + Math.sin(bar * 0.7) * 20 + bar * 0.5 + ((i % 7) - 3) * 2;
    labels.push({
      id: i + 1,
      x: bar,
      y: price,
      text: `L${i}`,
      color: PLOT_COLORS[i % PLOT_COLORS.length] ?? 0x26a69aff,
      textColor: 0xffffffff,
      style: i % 2 === 0 ? 'label_up' : 'label_down',
      size: 'small',
      tooltip: null,
      textAlign: 'center',
      yloc: 'price',
      timeAnchored: false,
      forceOverlay: false,
    });
  }

  return {
    revision: 1,
    overlay: true,
    barCount,
    behindChart: false,
    plots,
    hlines: [],
    markers: [],
    arrows: [],
    backgrounds: [],
    barColors: [],
    fills: [],
    candles: [],
    lines: [],
    labels,
    boxes: [],
    linefills: [],
    polylines: [],
    tables: [],
    strategy: null,
  };
}

interface BenchLine {
  readonly id: string;
  readonly bar1: number;
  readonly price1: number;
  readonly bar2: number;
  readonly price2: number;
  readonly color: string;
}

function buildBenchLines(barCount: number, count: number): BenchLine[] {
  const lines: BenchLine[] = [];
  const span = Math.min(barCount - 10, 240);
  const baseBar = Math.max(0, barCount - span);
  for (let i = 0; i < count; i += 1) {
    const bar1 = baseBar + (i % Math.max(1, span - 20));
    const bar2 = Math.min(barCount - 1, bar1 + 15 + (i % 35));
    const p1 = 100 + Math.sin(bar1 * 0.7) * 20 + bar1 * 0.5 + ((i % 9) - 4) * 1.2;
    const p2 = 100 + Math.sin(bar2 * 0.7) * 20 + bar2 * 0.5 + (((i + 3) % 9) - 4) * 1.2;
    lines.push({
      id: `bench-line-${i}`,
      bar1,
      price1: p1,
      bar2,
      price2: p2,
      color: i % 2 === 0 ? '#9aa0a6' : '#d2a106',
    });
  }
  return lines;
}

/**
 * Lightweight `DrawingPort` painting `count` trend-line drawings onto `LAYERS.drawings` through
 * the chart's real projection so the 200-drawing scenario works inside `@md/chart` without
 * violating package layering.
 */
export function createBenchDrawingPort(
  barCount: number,
  count = 200,
): {
  readonly port: DrawingPort;
  readonly drawings: readonly StoredDrawing[];
} {
  const items = buildBenchLines(barCount, count);
  const drawings = items.map(
    (item) =>
      ({
        id: item.id,
        tool: 'trend_line',
        points: [
          { time: item.bar1 * HOUR_MS, price: item.price1 },
          { time: item.bar2 * HOUR_MS, price: item.price2 },
        ],
      }) as unknown as StoredDrawing,
  );

  const layer: Layer = {
    id: 'bench-drawings',
    canvas: LAYERS.drawings.canvas,
    order: LAYERS.drawings.order,
    reads: ['bars', 'viewport', 'size', 'drawings'],
    paint(ctx, frame) {
      if (frame.scale === null) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(frame.plot.x, frame.plot.y, frame.plot.width, frame.plot.height);
      ctx.clip();
      for (const item of items) {
        const x1 = frame.projection.x(item.bar1);
        const y1 = frame.projection.y(item.price1);
        const x2 = frame.projection.x(item.bar2);
        const y2 = frame.projection.y(item.price2);
        if (!Number.isFinite(y1) || !Number.isFinite(y2)) continue;
        useLine(ctx, { color: item.color, width: 1 });
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.restore();
    },
  };

  const port: DrawingPort = {
    layers: [layer],
    pointer: () => null,
    key: () => null,
    hitTest: () => null,
    abandon: () => {},
  };

  return { port, drawings };
}

export interface BrowserScenarioHandle {
  /** Pans the chart by one bar and synchronously paints both canvases; returns duration in ms. */
  step(frameIndex: number): number;
  destroy(): void;
}

/** Mounts a real DOM `createChart` instance inside `host` for the given scenario. */
export function mountBrowserScenario(
  host: HTMLElement,
  scenarioId: ScenarioId,
): BrowserScenarioHandle {
  const shape = SCENARIO_VIEWS[scenarioId];
  const barCount = shape.bars;
  const bars = createBenchBars(barCount);
  const benchDrawings =
    scenarioId === 'drawings-200' ? createBenchDrawingPort(barCount, 200) : null;

  const chart = createChart(host, {
    palette: BENCH_PALETTE,
    ...(benchDrawings === null ? {} : { drawings: benchDrawings.port }),
  });
  if (!(chart instanceof ChartEngine)) {
    throw new TypeError('createChart did not return a ChartEngine instance');
  }
  chart.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
  chart.setBars(bars);

  if (shape.plots > 0) {
    chart.setPine('bench-pine', createPlotsAndLabelsView(barCount, shape.plots, shape.labels), {
      name: `${shape.plots} plots + ${shape.labels} labels`,
      visible: true,
      visualOrder: 'front',
      paneCollapsed: false,
      order: 0,
    });
  }
  if (benchDrawings !== null) {
    chart.setDrawings(benchDrawings.drawings);
  }

  const canvases = host.querySelectorAll('canvas');
  const sceneCanvas = canvases[0];
  const overlayCanvas = canvases[1];
  const sceneCtx = sceneCanvas?.getContext('2d') ?? null;
  const overlayCtx = overlayCanvas?.getContext('2d') ?? null;
  if (sceneCtx === null || overlayCtx === null) {
    chart.destroy();
    throw new Error('Chart canvases did not expose 2D rendering contexts');
  }

  const paintImmediate = (): void => {
    const { dpr } = chart.frame().size;
    sceneCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    chart.paint({ scene: sceneCtx, overlay: overlayCtx });
  };

  paintImmediate();

  return {
    step(frameIndex: number): number {
      const start = performance.now();
      chart.moveViewport(
        {
          ...chart.viewport,
          horizontal: { visible: shape.visible, rightOffset: ((frameIndex % 40) + 1) * shape.pan },
        },
        'user',
      );
      chart.layers.changed([...FRAME_PARTS]);
      paintImmediate();
      return performance.now() - start;
    },
    destroy() {
      chart.destroy();
    },
  };
}

export interface TimingSummary {
  readonly name: string;
  readonly samples: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly budgetMs: number;
  readonly pass: boolean;
}

/** Nearest-rank percentile on a non-empty array of durations in ms. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? Number.POSITIVE_INFINITY;
}

export function summarizeTimings(
  name: string,
  durations: readonly number[],
  budgetMs: number,
  metric: 'p50' | 'p95' = 'p95',
): TimingSummary {
  const p50Ms = percentile(durations, 50);
  const p95Ms = percentile(durations, 95);
  const maxMs = durations.length === 0 ? 0 : Math.max(...durations);
  const checked = metric === 'p50' ? p50Ms : p95Ms;
  return {
    name,
    samples: durations.length,
    p50Ms,
    p95Ms,
    maxMs,
    budgetMs,
    pass: checked < budgetMs,
  };
}

export function formatTimingRow(row: TimingSummary): string {
  const status = row.pass ? 'PASS' : 'FAIL';
  return `| ${row.name} | ${fixed(row.p50Ms, 2)} ms | ${fixed(row.p95Ms, 2)} ms | ${fixed(row.maxMs, 2)} ms | < ${row.budgetMs} ms | ${status} |`;
}

function nodeEngine(drawings?: DrawingPort): ChartEngine {
  return new ChartEngine({
    palette: BENCH_PALETTE,
    size: BENCH_SIZE,
    measure: (text, font) => fixedAdvanceMetrics(text, font).width,
    now: () => 0,
    wallClock: () => LATE_CLOCK,
    ...(drawings === undefined ? {} : { drawings }),
  });
}

/**
 * Runs the two 100k-candle layout-time benchmarks moved out of `engine.test.ts` plus RecordingContext
 * paint timings for all three K-09 scenarios in Node.
 */
export function runNodeBenchmarks(): TimingSummary[] {
  const results: TimingSummary[] = [];

  // 1. Moved from engine.test.ts: laying out 100k candles while panning.
  {
    const engine = nodeEngine();
    engine.setBars(createBenchBars(100_000));
    const times: number[] = [];
    for (let run = 0; run < 41; run += 1) {
      engine.moveViewport(
        { ...engine.viewport, horizontal: { visible: 120, rightOffset: run % 2 } },
        'user',
      );
      const start = performance.now();
      engine.frame();
      times.push(performance.now() - start);
    }
    results.push(summarizeTimings('layout-100k-pan (median)', times, 1, 'p50'));
  }

  // 2. Moved from engine.test.ts: re-laying out all 100k bars in view reuses scan.
  {
    const engine = nodeEngine();
    engine.setBars(createBenchBars(100_000));
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: 100_000, rightOffset: 0 } },
      'user',
    );
    engine.frame();
    const times: number[] = [];
    for (let run = 0; run < 41; run += 1) {
      engine.setTopInset(run % 2);
      const start = performance.now();
      engine.frame();
      times.push(performance.now() - start);
    }
    results.push(summarizeTimings('layout-100k-resize-reuse (median)', times, 1, 'p50'));
  }

  // 3. Full display-list paint timings for every scenario.
  for (const scenarioId of SCENARIO_IDS) {
    const shape = SCENARIO_VIEWS[scenarioId];
    const barCount = shape.bars;
    const benchDrawings =
      scenarioId === 'drawings-200' ? createBenchDrawingPort(barCount, 200) : null;
    const engine = nodeEngine(benchDrawings?.port);
    attachSeries(engine);
    attachPineSeries(engine);
    engine.setBars(createBenchBars(barCount));
    if (shape.plots > 0) {
      engine.setPine('bench-pine', createPlotsAndLabelsView(barCount, shape.plots, shape.labels), {
        name: `${shape.plots} plots + ${shape.labels} labels`,
        visible: true,
        visualOrder: 'front',
        paneCollapsed: false,
        order: 0,
      });
    }
    if (benchDrawings !== null) {
      engine.setDrawings(benchDrawings.drawings);
    }

    // Warm up 5 frames, then measure 40 pan+paint frames.
    for (let i = 0; i < 5; i += 1) {
      engine.moveViewport(
        {
          ...engine.viewport,
          horizontal: { visible: shape.visible, rightOffset: (i + 1) * shape.pan },
        },
        'user',
      );
      engine.layers.changed([...FRAME_PARTS]);
      engine.paint({ scene: new RecordingContext(), overlay: new RecordingContext() });
    }
    const times: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const start = performance.now();
      engine.moveViewport(
        {
          ...engine.viewport,
          horizontal: { visible: shape.visible, rightOffset: ((i % 30) + 1) * shape.pan },
        },
        'user',
      );
      engine.layers.changed([...FRAME_PARTS]);
      engine.paint({ scene: new RecordingContext(), overlay: new RecordingContext() });
      times.push(performance.now() - start);
    }
    results.push(summarizeTimings(`node:${scenarioId}`, times, DESKTOP_P95_BUDGET_MS, 'p95'));
  }

  return results;
}

/** What one frame of the zoomed-out scenario draws, against what folding allows. */
export interface CallCount {
  readonly name: string;
  /** The canvas calls the five lines add to the frame. */
  readonly calls: number;
  /** Two points a pixel column a line, and the frame's own. */
  readonly budget: number;
  readonly pass: boolean;
}

/**
 * The second charts review's R11 in the harness: the canvas calls five Pine lines over 2,500
 * bars in view add to a frame follow the plot's width, not the bars.
 */
export function countZoomedOutCalls(): CallCount {
  const shape = SCENARIO_VIEWS['plots-5-zoomed-out-100k'];
  const calls = (plots: number): number => {
    const engine = nodeEngine();
    attachSeries(engine);
    attachPineSeries(engine);
    engine.setBars(createBenchBars(shape.bars));
    if (plots > 0) {
      engine.setPine('bench-pine', createPlotsAndLabelsView(shape.bars, plots, 0), {
        name: 'zoomed out',
        visible: true,
        visualOrder: 'front',
        paneCollapsed: false,
        order: 0,
      });
    }
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: shape.visible, rightOffset: 0 } },
      'user',
    );
    const scene = new RecordingContext();
    engine.layers.changed([...FRAME_PARTS]);
    engine.paint({ scene, overlay: new RecordingContext() });
    return scene.displayList().length;
  };
  const added = calls(shape.plots) - calls(0);
  const width = nodeEngine().layout().plot.width;
  // A line's own calls (its colour, width and dash) and two points a pixel column.
  const budget = shape.plots * (2 * (Math.ceil(width) + 2) + 8);
  return {
    name: 'node:plots-5-zoomed-out-100k canvas calls',
    calls: added,
    budget,
    pass: added <= budget,
  };
}

/**
 * The canvas calls one compared market's line (on its own scale, without its tag) adds to a frame
 * of a chart `cssWidth` wide showing `visible` of 100k bars, against two points a pixel column.
 */
function compareCalls(name: string, cssWidth: number, visible: number): CallCount {
  const main = { source: 'binance', symbol: 'BTCUSDT' } as const;
  const size = { ...BENCH_SIZE, cssWidth };
  const make = () =>
    new ChartEngine({
      palette: BENCH_PALETTE,
      size,
      measure: (text, font) => fixedAdvanceMetrics(text, font).width,
      now: () => 0,
      wallClock: () => LATE_CLOCK,
    });
  const calls = (compared: boolean): number => {
    const engine = make();
    attachSeries(engine);
    attachOverlays(engine);
    engine.setMarket({ market: main, timeframe: '1h' });
    engine.setBars(createBenchBars(100_000));
    if (compared) {
      const added = addOverlay([], main, { source: 'binance', symbol: 'ETHUSDT' }).overlays;
      const id = added[0]?.id ?? '';
      const own = setOverlayScale(added, id, { kind: 'own' }).overlays;
      engine.setOverlayList(own.map((overlay) => ({ ...overlay, showLabel: false })));
      engine.overlayBars(id).setBars(createBenchBars(100_000));
    }
    engine.moveViewport({ ...engine.viewport, horizontal: { visible, rightOffset: 0 } }, 'user');
    const scene = new RecordingContext();
    engine.layers.changed([...FRAME_PARTS]);
    engine.paint({ scene, overlay: new RecordingContext() });
    return scene.displayList().length;
  };
  const added = calls(true) - calls(false);
  const width = make().layout().plot.width;
  // The line's own calls (its clip, colour, width and dash) and two points a pixel column.
  const budget = 2 * (Math.ceil(width) + 2) + 12;
  return { name, calls: added, budget, pass: added <= budget };
}

/**
 * The Astra review's eleventh finding in the harness: the canvas calls one compared market's line
 * adds to a zoomed-out frame follow the plot's width, not the bars, as a Pine line's do. Over the
 * R11 view (2,500 bars across the desktop plot), and over the review's own (2,010 bars across a
 * phone-wide chart's plot, about 320 pixels).
 */
export function countZoomedOutCompareCalls(): CallCount[] {
  const shape = SCENARIO_VIEWS['plots-5-zoomed-out-100k'];
  return [
    compareCalls('node:compare-zoomed-out-100k canvas calls', BENCH_SIZE.cssWidth, shape.visible),
    compareCalls('node:compare-2010-on-a-phone canvas calls', 390, 2_010),
  ];
}
