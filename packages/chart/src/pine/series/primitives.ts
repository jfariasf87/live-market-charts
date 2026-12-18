// Ported from DegenView src/ui/pine/chart_render.rs (`stroke_path`, egui's convex polygons and line
// segments as the Pine painters use them) (GPL-3.0-only).
// The few canvas strokes and fills every Pine painter draws with: the series visuals, the drawing
// objects and the strategy's trades.
import type { CssColor, Ctx2D, Point } from '../../api/index.ts';

function tracePath(ctx: Ctx2D, points: readonly Point[], first: Point): void {
  ctx.moveTo(first.x, first.y);
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    if (point !== undefined) ctx.lineTo(point.x, point.y);
  }
}

/** A filled polygon; fewer than three points fill nothing. */
export function fillPolygon(ctx: Ctx2D, points: readonly Point[], color: CssColor): void {
  const first = points[0];
  if (points.length < 3 || first === undefined) return;
  ctx.fillStyle = color;
  ctx.beginPath();
  tracePath(ctx, points, first);
  ctx.closePath();
  ctx.fill();
}

/** A stroke along `points` in a dash pattern, solid when it is empty (`stroke_path`). */
export function strokePolyline(
  ctx: Ctx2D,
  points: readonly Point[],
  color: CssColor,
  width: number,
  dashes: readonly number[] = [],
): void {
  const first = points[0];
  if (points.length < 2 || first === undefined) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(width, 1);
  ctx.setLineDash(dashes);
  ctx.beginPath();
  tracePath(ctx, points, first);
  ctx.stroke();
}

/** One solid segment from `a` to `b`. */
export function strokeSegment(
  ctx: Ctx2D,
  a: Point,
  b: Point,
  color: CssColor,
  width: number,
): void {
  strokePolyline(ctx, [a, b], color, width);
}
