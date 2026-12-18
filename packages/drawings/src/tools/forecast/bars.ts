// Ported from DegenView src/ui/drawing/layer/forecast_shapes.rs (`bar_at`) (GPL-3.0-only).
// The bars a position or a measurement reads: the ones the chart draws, and only those. During a
// replay that is what the replay has shown, so a position never knows a bar it has not revealed.
import { volumeOver } from '@md/core/drawing/geometry';
import type { Candle } from '@md/protocol/base';
import type { BarAccess, ToolContext } from '../../api/index.ts';

/** The bar a time falls on, as an index into the bars the chart draws (never before the first). */
export function barIndex(time: number, ctx: ToolContext): number {
  const index = Math.round(ctx.projection.indexOfTime(time));
  return Number.isFinite(index) ? Math.max(index, 0) : 0;
}

/**
 * The bars `first` to `last` and the newest, in an array as long as the chart's own. The model
 * reads a position's bars by index and only from the entry bar to the target's, plus the last
 * close, so the rest are left empty: a chart of 100,000 bars never copies them all to measure a
 * position the pan moves each frame. Reading outside the window finds nothing, as past the data.
 */
export function barsWindow(bars: BarAccess, first: number, last: number): readonly Candle[] {
  const view: Candle[] = [];
  view.length = bars.count;
  const newest = bars.count - 1;
  const from = Math.max(Math.floor(first), 0);
  const to = Math.min(Math.ceil(last), newest);
  for (let index = from; index <= to; index += 1) {
    const bar = bars.at(index);
    if (bar !== null) view[index] = bar;
  }
  const latest = bars.at(newest);
  if (latest !== null) view[newest] = latest;
  return view;
}

/**
 * The volume of the bars the two fractional indices fall on, both included, or `null` when there
 * is none to report: a market with no volume has no volume to say, never a made-up zero
 * (`volume_over`).
 */
export function volumeBetween(first: number, second: number, bars: BarAccess): number | null {
  const newest = Math.max(bars.count - 1, 0);
  const clamp = (index: number): number => Math.min(Math.max(index, 0), newest);
  const low = clamp(Math.min(first, second));
  const high = clamp(Math.max(first, second));
  return volumeOver(barsWindow(bars, low - 1, high + 1), first, second);
}
