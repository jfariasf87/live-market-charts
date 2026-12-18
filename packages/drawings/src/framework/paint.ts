// Ported from DegenView src/ui/drawing/layer/draw.rs (`stroke_path`, the halo of `paint`,
// `draw_handle`, `paint_locked_frame`, `paint_stroke_frame`, `paint_tag`) (GPL-3.0-only).
// What every drawing is painted with: a stroke in its colour, width and pattern, the halo of a
// hovered or selected drawing, a fill, the handles of the selected one, the frame of a locked or
// handle-less one, and the tags on the axes. Tools paint their own shapes with these, so a line, a
// box and a fork look alike where they should; the framework paints the handles, frames and tags.
import type { CssColor, Ctx2D, FrameState, Point, Rect } from '@md/chart/api';
import { type LastPriceBand, lastPriceBand } from '@md/chart/render';
import { dashPattern, opaque, packedCss, themeMetrics, withOpacity } from '@md/chart/theme';
import { resolveDrawingStyle } from '@md/core/drawing/style';
import type { DrawingStyle } from '@md/protocol/drawing';
import type { LineDash } from '@md/protocol/layout';
import {
  type DrawingTag,
  HANDLE_RADIUS,
  type Handle,
  type PaintState,
  type ToolContext,
} from '../api/index.ts';

/** A line as a drawing strokes it: its colour, its width in CSS pixels, its pattern. */
export interface StrokeLook {
  readonly color: CssColor;
  readonly width: number;
  readonly dash: LineDash;
}

/** How much wider than its stroke a halo is (`width + 5.0`). */
export const HALO_EXTRA_WIDTH = 5;
/** A halo's alpha, of the drawing's colour (`with_alpha_byte(color, 40)`). */
export const HALO_ALPHA = 40 / 255;
/** A handle's ring (`Stroke::new(1.5, color)`). */
export const HANDLE_RING_WIDTH = 1.5;
/** A control point's fill, of the surface (`with_alpha_byte(surface, 120)`). */
export const CONTROL_FILL_ALPHA = 120 / 255;
/** A locked selection's frame (`with_alpha_byte(color, 120)`, radius 2). */
export const LOCKED_FRAME_ALPHA = 120 / 255;
/** A hovered freehand stroke's frame (`with_alpha_byte(color, 90)`). */
export const STROKE_FRAME_ALPHA = 90 / 255;

/** The drawing's stroke, its sparse style resolved against the defaults. */
export function strokeLook(style: DrawingStyle | undefined): StrokeLook {
  const { stroke } = resolveDrawingStyle(style);
  return { color: packedCss(stroke.color), width: stroke.width, dash: stroke.dash };
}

/** Traces `points` as one path, closed back to the first when `closed`. */
export function tracePath(ctx: Ctx2D, points: readonly Point[], closed = false): void {
  ctx.beginPath();
  points.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  if (closed) ctx.closePath();
}

/** Strokes `points` in `look`: its colour, width and pattern, round joins and caps. */
export function strokePath(
  ctx: Ctx2D,
  points: readonly Point[],
  look: StrokeLook,
  closed = false,
): void {
  if (points.length < 2) return;
  ctx.save();
  ctx.strokeStyle = look.color;
  ctx.lineWidth = look.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash(dashPattern(look.dash, look.width) ?? []);
  tracePath(ctx, points, closed);
  ctx.stroke();
  ctx.restore();
}

/**
 * The halo behind a hovered or selected drawing's stroke (`Emphasis::halo`): solid, five pixels
 * wider, in its colour at 40/255. Painted before the stroke, when `state.hovered || state.selected`.
 */
export function paintHalo(
  ctx: Ctx2D,
  points: readonly Point[],
  look: StrokeLook,
  closed = false,
): void {
  strokePath(
    ctx,
    points,
    {
      color: withOpacity(look.color, HALO_ALPHA),
      width: look.width + HALO_EXTRA_WIDTH,
      dash: 'solid',
    },
    closed,
  );
}

/** Whether a drawing painted in `state` wears its halo. */
export function emphasized(state: PaintState): boolean {
  return state.hovered || state.selected;
}

/** Fills the region `points` bound, by the even-odd rule (drawing-tools.md, Geometry). */
export function fillPath(ctx: Ctx2D, points: readonly Point[], color: CssColor): void {
  if (points.length < 3) return;
  ctx.save();
  ctx.fillStyle = color;
  tracePath(ctx, points, true);
  ctx.fill('evenodd');
  ctx.restore();
}

/**
 * One handle (`draw_handle`): a disc in the surface colour ringed in the drawing's colour; a
 * control point's disc is translucent.
 */
export function paintHandle(ctx: Ctx2D, handle: Handle, color: CssColor, surface: CssColor): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(handle.x, handle.y, HANDLE_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = handle.control ? withOpacity(surface, CONTROL_FILL_ALPHA) : surface;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = HANDLE_RING_WIDTH;
  ctx.setLineDash([]);
  ctx.stroke();
  ctx.restore();
}

/** Every handle of a selected drawing, in the drawing's colour made opaque (`to_opaque`). */
export function paintHandles(
  ctx: Ctx2D,
  handles: readonly Handle[],
  color: CssColor,
  surface: CssColor,
): void {
  const solid = opaque(color);
  for (const handle of handles) paintHandle(ctx, handle, solid, surface);
}

/** A rounded rectangle traced outside `rect` by half a pixel. */
function traceFrame(ctx: Ctx2D, rect: Rect, radius: number): void {
  ctx.beginPath();
  ctx.roundRect(rect.x - 0.5, rect.y - 0.5, rect.width + 1, rect.height + 1, radius);
}

/** The frame a selected locked drawing shows instead of handles (`paint_locked_frame`). */
export function paintLockedFrame(ctx: Ctx2D, bounds: Rect, color: CssColor): void {
  ctx.save();
  ctx.strokeStyle = withOpacity(color, LOCKED_FRAME_ALPHA);
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  traceFrame(ctx, bounds, 2);
  ctx.stroke();
  ctx.restore();
}

/**
 * What marks a selected or hovered drawing with no handles, a freehand stroke
 * (`paint_stroke_frame`): its bounds, dashed while selected, faint while hovered.
 */
export function paintStrokeFrame(
  ctx: Ctx2D,
  bounds: Rect,
  color: CssColor,
  state: PaintState,
): void {
  if (!state.selected && !state.hovered) return;
  ctx.save();
  ctx.lineWidth = 1;
  if (state.selected) {
    ctx.strokeStyle = opaque(color);
    ctx.setLineDash([4, 3]);
  } else {
    ctx.strokeStyle = withOpacity(color, STROKE_FRAME_ALPHA);
    ctx.setLineDash([]);
  }
  ctx.beginPath();
  ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height);
  ctx.stroke();
  ctx.restore();
}

/** Whether two rectangles overlap, their edges included. */
export function intersects(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
  );
}

/**
 * Where a drawing's price tag centred at `y` goes so it covers neither the chart's last-price tag
 * nor the countdown under it (`band`): where it is when clear of them, else just past them on
 * the side of the last price its line is on (a line at the price itself, under them), or on the
 * other side when that one leaves the plot. The line's price, the last price and the time left all
 * stay readable.
 */
export function clearOfBand(
  y: number,
  half: number,
  band: LastPriceBand | null,
  plot: Rect,
): number {
  if (band === null || y + half < band.top || y - half > band.bottom) return y;
  const above = band.top - 1 - half;
  const below = band.bottom + 1 + half;
  const aboveFits = above - half >= plot.y;
  const belowFits = below + half <= plot.y + plot.height;
  if (y < band.y) return aboveFits || !belowFits ? above : below;
  return belowFits || !aboveFits ? below : above;
}

/** A time tag's width at the time axis' text size (`116 * time_size / 9`). */
const TIME_TAG_WIDTH_AT_9 = 116;

/**
 * A drawing's tag on an axis (`paint_tag`): on the price axis a pill at the price, reading as the
 * axis reads (a change in Percent mode, the real price in Regular), stepping off the last price's
 * tag and countdown (`clearOfBand`); on the time axis a pill at the time, kept whole within the
 * plot. Filled with the drawing's colour, made opaque, lettered white.
 */
export function paintTag(ctx: Ctx2D, tag: DrawingTag, frame: FrameState, tool: ToolContext): void {
  const metrics = themeMetrics(frame.theme);
  const fill = opaque(tag.color);
  ctx.save();
  if (tag.axis === 'price') {
    const at = tool.projection.y(tag.value);
    if (!Number.isFinite(at)) {
      ctx.restore();
      return;
    }
    const half = metrics.tagHalfHeight;
    const y = clearOfBand(at, half, lastPriceBand(frame), frame.plot);
    const left = frame.plot.x + frame.plot.width + 3;
    const right = frame.priceAxis.x + frame.priceAxis.width - 3;
    ctx.beginPath();
    ctx.roundRect(left, y - half, Math.max(right - left, 0), half * 2, 3);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.font = frame.theme.priceFont;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(frame.format.tag(tag.value), (left + right) / 2, y);
  } else {
    const x = tool.projection.x(tool.projection.indexOfTime(tag.value));
    if (!Number.isFinite(x)) {
      ctx.restore();
      return;
    }
    const width = (TIME_TAG_WIDTH_AT_9 * metrics.timeSize) / 9;
    const height = Math.max(metrics.timeAxisHeight - 6, 0);
    const { plot, timeAxis } = frame;
    const centre = Math.min(Math.max(x, plot.x + width / 2), plot.x + plot.width - width / 2);
    const middle = timeAxis.y + metrics.timeAxisHeight / 2;
    ctx.beginPath();
    ctx.roundRect(centre - width / 2, middle - height / 2, width, height, 3);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.font = frame.theme.timeFont;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(frame.format.time(tag.value), centre, middle);
  }
  ctx.restore();
}
