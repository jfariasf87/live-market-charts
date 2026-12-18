// Ported from DegenView src/ui/drawing/layer/mod.rs (`Projection::point`, `Projection::anchor`,
// `anchor_for`) and src/ui/drawing/layer/snap.rs (`snap`) (GPL-3.0-only).
// Anchors are market coordinates (a time in milliseconds and a price); the screen is derived
// every frame. These are the two ways between them, and the magnet, which pulls a placed or
// dragged anchor to the open, high, low or close of the nearest bar the chart draws.
import type { Point } from '@md/chart/api';
import { nearestBarIndex, snapToBar } from '@md/core/drawing/magnet';
import type { Anchor } from '@md/protocol/drawing';
import type { ToolContext } from '../api/index.ts';

/** Where `anchor` is on screen this frame: its time's slot, its price on the price chart. */
export function pointOf(anchor: Anchor, ctx: ToolContext): Point {
  const { projection } = ctx;
  return { x: projection.x(projection.indexOfTime(anchor.time)), y: projection.y(anchor.price) };
}

/**
 * The anchor under `point`: the time of its slot (whole milliseconds, extrapolated past either end
 * of the data, and never before the epoch a stored time starts at) and the price on the scale.
 */
export function anchorAt(point: Point, ctx: ToolContext): Anchor {
  const { projection } = ctx;
  const time = projection.timeAt(projection.indexAt(point.x));
  return {
    time: Number.isFinite(time) ? Math.max(time, 0) : 0,
    price: projection.priceAt(point.y),
  };
}

/**
 * The anchor the magnet in force pulls `point` to (`snap`): the nearest of the open, high, low and
 * close of the bar under it, within 20 px on the weak magnet; `null` when it stays where it is
 * (the magnet off, no bars, the blank space past the data, or too far for the weak magnet). It
 * reads the bars the chart draws, so on a price-based type it takes a brick's prices.
 */
export function snapped(point: Point, ctx: ToolContext): Anchor | null {
  if (ctx.magnet === 'off') return null;
  const index = nearestBarIndex(ctx.projection.indexAt(point.x), ctx.bars.count);
  if (index === undefined) return null;
  const bar = ctx.bars.at(index);
  if (bar === null) return null;
  const anchor = snapToBar(point, bar, {
    barX: ctx.projection.x(index),
    priceToY: (price) => ctx.projection.y(price),
    mode: ctx.magnet,
  });
  return anchor ?? null;
}

/**
 * The anchor a placed or dragged point lands on (`anchor_for`): the magnet's pick, unless the tool
 * is freehand (its samples are the pointer's own) or Shift holds the shape (a constrained point is
 * not pulled off its line), else the point itself.
 */
export function placedAnchor(
  point: Point,
  ctx: ToolContext,
  freehand: boolean,
  shift: boolean,
): Anchor {
  if (!freehand && !shift) {
    const pulled = snapped(point, ctx);
    if (pulled !== null) return pulled;
  }
  return anchorAt(point, ctx);
}

/** The distance between two points on screen. */
export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
