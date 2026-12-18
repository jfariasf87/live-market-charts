// Zoomed out past a pixel a bar (the second charts review's R11): every line painter and the Pine
// scale scan fold the bars that share a pixel column, so what a frame costs follows the plot's
// width, not the bars in view. Counted, never timed: canvas calls in a recording context, values
// the scan hands the scale.

import type { ChartType } from '@md/protocol/layout';
import { type Decoded, DISPLAY, type PlotOutput } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import type { DisplayOp } from '../api/index.ts';
import { paintAll, series, testEngine } from '../engine/testing.ts';
import { overlayExtent } from '../pine/series/geometry.ts';
import { attachPineSeries } from '../pine/series/index.ts';
import { toPineOutputView } from '../pine/store-adapter/testing.ts';
import { foldColumns } from './geometry.ts';
import { attachSeries } from './index.ts';

type Style = PlotOutput['style'];

/** `count` plots of `bars` values each, in `style`. */
function plots(bars: number, count: number, style: Style = 'line'): Decoded<PlotOutput>[] {
  return Array.from({ length: count }, (_, plot) => {
    const values = new Float64Array(bars);
    const colors = new Float64Array(bars);
    for (let i = 0; i < bars; i += 1) {
      values[i] = 100 + Math.sin(i * 0.7 + plot) * 20 + i * 0.001 + plot;
      colors[i] = 0x26a69aff;
    }
    return {
      id: plot + 1,
      title: `Plot ${plot + 1}`,
      color: 0x26a69aff,
      lineWidth: 1,
      style,
      display: DISPLAY.all,
      histBase: style === 'line' ? null : 0,
      forceOverlay: false,
      values,
      colors,
    };
  });
}

/** The canvas calls of one frame of `bars` bars, every one in view. */
function frameCalls(
  bars: number,
  options: { readonly type?: ChartType; readonly plots?: number; readonly style?: Style } = {},
): DisplayOp[] {
  const engine = testEngine();
  attachSeries(engine);
  attachPineSeries(engine);
  engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
  engine.setChartType(options.type ?? 'candles');
  engine.setBars(series(bars));
  if ((options.plots ?? 0) > 0) {
    engine.setPine(
      'script',
      toPineOutputView({
        overlay: true,
        barCount: bars,
        plots: plots(bars, options.plots ?? 0, options.style),
      }),
      { name: 'Script', visible: true, visualOrder: 'script', paneCollapsed: false, order: 0 },
    );
  }
  engine.moveViewport(
    { ...engine.viewport, horizontal: { visible: bars, rightOffset: 0 } },
    'user',
  );
  return paintAll(engine).scene.displayList();
}

function strokedPoints(ops: readonly DisplayOp[]): number {
  return ops.filter((op) => op.op === 'lineTo' || op.op === 'moveTo').length;
}

describe('the second charts review', () => {
  it('R11: a Pine line costs the plot’s width, not the bars in view', () => {
    const plotWidth = testEngine().layout().plot.width;
    // What the five lines add to the frame's own strokes (the grid, the axes).
    const lines = (bars: number) =>
      strokedPoints(frameCalls(bars, { plots: 5 })) - strokedPoints(frameCalls(bars));
    const zoomedOut = lines(100_000);
    // Two points a pixel column a plot at most, whatever the bars in view.
    expect(zoomedOut).toBeLessThanOrEqual(5 * 2 * (plotWidth + 2));
    expect(Math.abs(lines(20_000) - zoomedOut)).toBeLessThan(zoomedOut * 0.2);
    // A pixel a bar or more draws every bar, as before.
    expect(lines(300)).toBe(5 * 300);
  });

  it('R11: the main series as a line, an area and a baseline costs the plot’s width', () => {
    const plotWidth = testEngine().layout().plot.width;
    for (const type of ['line', 'area', 'baseline'] as const) {
      const calls = strokedPoints(frameCalls(100_000, { type }));
      // A line and its fill: a few times two points a column.
      expect(calls, type).toBeLessThan(6 * (plotWidth + 2) + 50);
    }
  });

  it('R11: Pine areas, histograms and circles fold by pixel column too', () => {
    const plotWidth = testEngine().layout().plot.width;
    const drawn = (ops: readonly DisplayOp[]) =>
      ops.filter((op) => ['lineTo', 'fillRect', 'arc'].includes(op.op)).length;
    const own = drawn(frameCalls(100_000));
    for (const style of ['area', 'histogram', 'circles'] as const) {
      const added = drawn(frameCalls(100_000, { plots: 2, style })) - own;
      expect(added, style).toBeLessThanOrEqual(2 * 2 * (plotWidth + 2));
    }
  });

  it('R11: the scale’s scan hands over each plot’s lowest and highest, not every bar’s value', () => {
    const output = toPineOutputView({
      overlay: true,
      barCount: 100_000,
      plots: plots(100_000, 20),
    });
    const { values } = overlayExtent([output], 100_000);
    expect(values).toHaveLength(40);
    const all = output.plots.flatMap((plot) => [...plot.values]);
    expect(Math.min(...values)).toBe(all.reduce((low, value) => Math.min(low, value)));
    expect(Math.max(...values)).toBe(all.reduce((high, value) => Math.max(high, value)));
  });

  it('a column keeps its highest and its lowest point in the order they came', () => {
    const points: (readonly [number, number])[] = [
      [0.1, 5],
      [0.3, 9],
      [0.5, 1],
      [0.7, 4],
      [1.2, 3],
      [1.6, 3],
      [2.4, 7],
    ];
    const x = (point: readonly [number, number]) => point[0];
    const y = (point: readonly [number, number]) => point[1];
    expect(foldColumns(points, x, y, 0.2, 1)).toEqual([
      [0.3, 9],
      [0.5, 1],
      [1.2, 3],
      [2.4, 7],
    ]);
    // Half a pixel a slot at twice the pixels is a pixel a bar: nothing folds.
    expect(foldColumns(points, x, y, 0.5, 2)).toBe(points);
  });
});
