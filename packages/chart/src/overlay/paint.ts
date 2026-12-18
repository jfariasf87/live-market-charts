// Ported from DegenView src/ui/chart/card/overlays.rs (`paint_overlay_lines`,
// `paint_overlay_tags`, `on_color`) and src/ui/chart/series.rs (the runs a gap breaks)
// (GPL-3.0-only).
// The compared markets on the canvas: their lines, over the grid and the scripts behind the chart
// and under the main series, and their last-value tags where `compareTags` puts them, on the price
// axis for a line on the chart's scale and in the plot's right edge for one on a scale of its own.
import { sanitizeOverlayWidth } from '@md/core/chart/overlay';
import type { PackedColor } from '@md/protocol/base';
import { type Ctx2D, type FrameState, LAYERS, type Layer, type Point } from '../api/index.ts';
import { MIN_PLOT_HEIGHT } from '../layout/index.ts';
import { useLine } from '../render/index.ts';
import { ColumnFold } from '../series/index.ts';
import { packedCss, themeMetrics } from '../theme/index.ts';
import { type OverlayLine, overlayFrameOf, overlayLineY } from './resolve.ts';
import { compareTags, type Tag } from './tags.ts';

/** How far a single isolated value's dot reaches, as a share of the line's width. */
export const LONE_DOT_SCALE = 1.2;
/** The gap left either side of a tag on the axis, and inside the plot's right edge. */
const AXIS_TAG_INSET = 3;
const PLOT_TAG_INSET = 4;
/** The room around a tag's text inside the plot. */
const PLOT_TAG_PADDING = 10;
/** Above this luminance a tag's text is black, else white (`on_color`). */
const LIGHT_FILL = 170;

function mainShown(frame: FrameState): boolean {
  return frame.scale !== null && frame.plot.height >= MIN_PLOT_HEIGHT;
}

/** Black or white text, whichever reads on `fill` (`on_color`). */
export function onColor(fill: PackedColor): string {
  const r = (fill >>> 24) & 0xff;
  const g = (fill >>> 16) & 0xff;
  const b = (fill >>> 8) & 0xff;
  return 0.299 * r + 0.587 * g + 0.114 * b > LIGHT_FILL ? '#000000' : '#ffffff';
}

/**
 * One compared market's line on the canvas: its look, and the run of bars being drawn. A run's
 * points are folded to each pixel column's highest and lowest, in the order they came (R11's
 * `ColumnFold`): zoomed out past a pixel a bar, the line costs the plot's width, not its bars; at a
 * pixel a bar or more every bar has a column of its own, and every point is drawn.
 */
class LinePainter {
  readonly #ctx: Ctx2D;
  readonly #line: OverlayLine;
  readonly #color: string;
  readonly #width: number;
  readonly #fold: ColumnFold<Point>;
  /** The run's points as they are drawn: each pixel column's one or two. */
  readonly #path: Point[] = [];
  #first: Point | null = null;
  #last: Point | null = null;
  /** How many bars with a value the run has. */
  #count = 0;

  constructor(ctx: Ctx2D, line: OverlayLine, dpr: number) {
    this.#ctx = ctx;
    this.#line = line;
    this.#color = packedCss(line.overlay.color);
    this.#width = sanitizeOverlayWidth(line.overlay.width);
    this.#fold = new ColumnFold<Point>(dpr);
  }

  /** The next bar's point, at or right of the one before. */
  add(point: Point): void {
    this.#first ??= point;
    this.#last = point;
    this.#count += 1;
    this.#fold.add(point, point.x, point.y, this.#path);
  }

  /** A bar without a value, or the end: the run so far is drawn, a dot for a value alone. */
  end(): void {
    const first = this.#first;
    const last = this.#last;
    if (first === null || last === null) return;
    this.#fold.end(this.#path);
    const ctx = this.#ctx;
    if (this.#count === 1) {
      ctx.beginPath();
      ctx.arc(first.x, first.y, Math.max(this.#width, 1) * LONE_DOT_SCALE, 0, Math.PI * 2);
      ctx.fillStyle = this.#color;
      ctx.fill();
    } else {
      // A run folded into one pixel column, flat, is one point: it still reaches its last bar.
      if (this.#path.length === 1) this.#path.push(last);
      useLine(ctx, { color: this.#color, width: this.#width, dash: this.#line.overlay.dash });
      ctx.lineJoin = 'round';
      ctx.beginPath();
      this.#path.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.stroke();
    }
    this.#path.length = 0;
    this.#first = null;
    this.#count = 0;
  }
}

/**
 * The compared markets' lines (`paint_overlay_lines`, `LAYERS.compare`): one per run of bars with
 * a value, so a bar without a candle breaks the line, and a dot for a value alone, in the list's
 * order, clipped to the plot. Zoomed out past a pixel a bar, a run is drawn through each pixel
 * column's highest and lowest point, in the order they came, as a Pine line is (the Astra review's
 * eleventh finding: one segment a bar made a line's cost its bars', not the plot's width).
 */
export const compareLinesLayer: Layer = {
  id: 'compare-lines',
  canvas: LAYERS.compare.canvas,
  order: LAYERS.compare.order,
  reads: ['layout', 'theme', 'look', 'bars', 'view', 'overlays'],
  paint(ctx, frame) {
    const { scale } = frame;
    if (!mainShown(frame) || scale === null) return;
    const lines = overlayFrameOf(frame).lines.filter((line) => line.state === 'drawn');
    if (lines.length === 0) return;
    const { plot, projection, window, size } = frame;
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.width, plot.height);
    ctx.clip();
    for (const line of lines) {
      const painter = new LinePainter(ctx, line, size.dpr);
      line.values.forEach((value, index) => {
        const y = value === null ? null : overlayLineY(line, value, scale);
        if (y === null) painter.end();
        else painter.add({ x: projection.x(window.start + index), y });
      });
      painter.end();
    }
    ctx.restore();
  },
};

function paintTagText(ctx: Ctx2D, tag: Tag, x: number, font: string): void {
  ctx.font = font;
  ctx.fillStyle = onColor(tag.fill);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tag.text, x, tag.y);
}

/**
 * The last value of each labelled line (`paint_overlay_tags`, after the last-price tag in
 * `LAYERS.lastPrice`): on the axis for a line on the chart's scale, which reads as the axis does,
 * pushed off the chart's own last-price tag; in the plot's right edge for one on a scale of its
 * own, which has no axis. A value off the plot has no tag.
 */
export const compareTagsLayer: Layer = {
  id: 'compare-tags',
  canvas: LAYERS.lastPrice.canvas,
  order: LAYERS.lastPrice.order + 1,
  reads: ['layout', 'theme', 'look', 'bars', 'view', 'overlays'],
  paint(ctx, frame) {
    const { axis, inside } = compareTags(frame);
    if (axis.length === 0 && inside.length === 0) return;
    const { plot, priceAxis, theme } = frame;
    const half = themeMetrics(theme).tagHalfHeight;
    ctx.save();
    const left = priceAxis.x + AXIS_TAG_INSET;
    const width = Math.max(priceAxis.width - 2 * AXIS_TAG_INSET, 0);
    for (const tag of axis) {
      ctx.fillStyle = packedCss(tag.fill);
      ctx.fillRect(left, tag.y - half, width, half * 2);
      paintTagText(ctx, tag, left + width / 2, theme.priceFont);
    }
    ctx.font = theme.priceFont;
    const right = plot.x + plot.width - PLOT_TAG_INSET;
    for (const tag of inside) {
      const tagWidth = ctx.measureText(tag.text).width + PLOT_TAG_PADDING;
      ctx.fillStyle = packedCss(tag.fill);
      ctx.fillRect(right - tagWidth, tag.y - half, tagWidth, half * 2);
      paintTagText(ctx, tag, right - tagWidth / 2, theme.priceFont);
    }
    ctx.restore();
  },
};
