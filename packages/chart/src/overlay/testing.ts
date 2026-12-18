// Ported from DegenView src/ui/chart/card/overlay_tests.rs (`market`, `feed`, `harness`, `lines`)
// (GPL-3.0-only).
// Test support for compared markets: their candles on the chart's hours, a chart comparing them as
// `createChart` sets one up, and a reader of the polylines a display list stroked in one colour.
// Only tests import this file.
import { addOverlay } from '@md/core/chart/overlay';
import { BAR_STRIDE, type MarketRef } from '@md/protocol/base';
import type { CompareOverlay } from '@md/protocol/layout';
import type { DisplayOp, DisplayValue } from '../api/index.ts';
import type { ChartEngine } from '../engine/engine.ts';
import { HOUR, paintAll, series, testEngine } from '../engine/testing.ts';
import { attachSeries } from '../series/index.ts';
import { attachOverlays } from './index.ts';

/** The chart's own market in every overlay test. */
export const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
/** The colour of the first overlay added (`FIRST`), as the canvas is given it. */
export const FIRST = '#2962ff';
/** The second palette colour. */
export const SECOND = '#ff9800';

/**
 * An overlay market's candles on the same hours as the chart's `series` (`market`): `count` of
 * them, each at `value(n)`, leaving out those `keep` refuses.
 */
export function market(
  count: number,
  value: (n: number) => number,
  keep: (n: number) => boolean = () => true,
): Float64Array {
  const kept = Array.from({ length: count }, (_, n) => n).filter(keep);
  const block = new Float64Array(kept.length * BAR_STRIDE);
  kept.forEach((n, index) => {
    const close = value(n);
    block.set([n * HOUR, (n + 1) * HOUR - 1, close, close, close, close, 1], index * BAR_STRIDE);
  });
  return block;
}

/** `symbols` added to an empty list in turn, as the Compare picker adds them. */
export function compareList(symbols: readonly string[]): CompareOverlay[] {
  let list: CompareOverlay[] = [];
  for (const symbol of symbols) {
    list = addOverlay(list, BTC, { source: 'binance', symbol }).overlays;
  }
  return list;
}

/** What a test chart is made with. */
export interface HarnessOptions {
  readonly candles?: Float64Array;
}

/**
 * A chart comparing `markets` (each a symbol and its candles), as `createChart` sets one up:
 * BTCUSDT on Binance at 1h over `series(300)`, its bars and its compared markets attached.
 */
export function harness(
  markets: readonly (readonly [string, Float64Array])[],
  options: HarnessOptions = {},
): ChartEngine {
  const engine = testEngine();
  engine.setMarket({ market: BTC, timeframe: '1h' });
  engine.setBars(options.candles ?? series(300));
  attachSeries(engine);
  attachOverlays(engine);
  const list = compareList(markets.map(([symbol]) => symbol));
  engine.setOverlayList(list);
  markets.forEach(([, candles], index) => {
    const overlay = list[index];
    if (overlay !== undefined) engine.overlayBars(overlay.id).setBars(candles);
  });
  return engine;
}

/** Every polyline (a subpath of two points or more) stroked in `color` (`lines`). */
export function polylines(list: readonly DisplayOp[], color: string): [number, number][][] {
  const out: [number, number][][] = [];
  let stroke: DisplayValue = '#000000';
  const saved: DisplayValue[] = [];
  let path: [number, number][][] = [];
  for (const entry of list) {
    if (entry.op === 'set') {
      if (entry.prop === 'strokeStyle') stroke = entry.value;
      continue;
    }
    const [x, y] = entry.args.map(Number);
    switch (entry.op) {
      case 'save':
        saved.push(stroke);
        break;
      case 'restore':
        stroke = saved.pop() ?? stroke;
        break;
      case 'beginPath':
        path = [];
        break;
      case 'moveTo':
        path.push([[x ?? 0, y ?? 0]]);
        break;
      case 'lineTo':
        path.at(-1)?.push([x ?? 0, y ?? 0]);
        break;
      case 'stroke':
        if (stroke === color) out.push(...path.filter((points) => points.length > 1));
        break;
      default:
        break;
    }
  }
  return out;
}

/** The scene's display list, every layer painted afresh. */
export function scene(engine: ChartEngine): readonly DisplayOp[] {
  return paintAll(engine).scene.displayList();
}

/** The topmost and lowest heights of `points`. */
export function span(points: readonly [number, number][]): { top: number; bottom: number } {
  const ys = points.map(([, y]) => y);
  return { top: Math.min(...ys), bottom: Math.max(...ys) };
}
