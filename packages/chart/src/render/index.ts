// Ported from DegenView src/ui/chart/card/paint.rs (`draw_grid`, `draw_time_axis`),
// src/ui/chart/card/frame.rs (`paint_frame`'s scale lines, pane separators and axis edges;
// `paint_pane_title`), src/ui/chart/card/scripts.rs (`draw_script_pane`'s grid and labels) and
// src/ui/chart/canvas.rs (`horizontal`, `vertical`, `stroke_segment`, `paint_scale_lines`,
// `paint_watermark`, `watermark_size`) (GPL-3.0-only).
// The engine's own layers: the background, the grid with the price axis' labels and the scale
// lines, the watermark, the time axis, and the script panes' frames (separator, grid, labels, axis
// edge, title). The bars, the Pine outputs, the drawings and the crosshair are other layers.
import { buttonsWanted, watermarkShows } from '@md/core/chart/canvas';
import { displaySymbol } from '@md/core/market/instrument';
import { timeframeLabel } from '@md/core/market/timeframe';
import { SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import {
  type Ctx2D,
  type FrameState,
  LAYERS,
  type Layer,
  type LineLook,
  type PriceScaleFrame,
  priceToY,
} from '../api/index.ts';
import { paneButtonsFit } from '../interaction/buttons.ts';
import { MIN_PLOT_HEIGHT, PANE_TITLE_CHARS, truncated } from '../layout/index.ts';
import { crisp, dashPattern, fontPixels, isTransparent } from '../theme/index.ts';
import { countdownLayer, countdownPlace } from './countdown.ts';

export { type LastPriceBand, lastPriceBand } from './countdown.ts';

// MARK: Lines

/** Gets `ctx` ready to stroke lines that look like `look`. */
export function useLine(ctx: Ctx2D, look: LineLook): void {
  ctx.strokeStyle = look.color;
  ctx.lineWidth = look.width;
  ctx.setLineDash(dashPattern(look.dash, look.width) ?? []);
}

/**
 * Strokes horizontal lines across `x0..x1`, one at each of `ys`, in one path (`horizontal`): each
 * snapped to the device pixel row that keeps it crisp at `dpr`. Nothing for an empty list.
 */
export function horizontalLines(
  ctx: Ctx2D,
  x0: number,
  x1: number,
  ys: readonly number[],
  look: LineLook,
  dpr: number,
): void {
  if (ys.length === 0) return;
  useLine(ctx, look);
  ctx.beginPath();
  for (const y of ys) {
    const at = crisp(y, look.width, dpr);
    ctx.moveTo(x0, at);
    ctx.lineTo(x1, at);
  }
  ctx.stroke();
}

/** Strokes vertical lines down `y0..y1`, one at each of `xs`, in one path (`vertical`). */
export function verticalLines(
  ctx: Ctx2D,
  xs: readonly number[],
  y0: number,
  y1: number,
  look: LineLook,
  dpr: number,
): void {
  if (xs.length === 0) return;
  useLine(ctx, look);
  ctx.beginPath();
  for (const x of xs) {
    const at = crisp(x, look.width, dpr);
    ctx.moveTo(at, y0);
    ctx.lineTo(at, y1);
  }
  ctx.stroke();
}

/** A one-pixel solid line in `color` (`canvas::solid`). */
function solid(color: string): LineLook {
  return { color, width: 1, dash: 'solid' };
}

// MARK: Geometry the layers share

/** The right edge every price label is set against: seven pixels in from the chart's right. */
const LABEL_INSET = 7;

/** Whether the frame has a price chart to draw on: a scale, and room for a plot. */
function mainShown(frame: FrameState): frame is FrameState & { scale: PriceScaleFrame } {
  return frame.scale !== null && frame.plot.height >= MIN_PLOT_HEIGHT;
}

/** The x of every time tick inside the plot, where the vertical grid stands. */
function tickXs(frame: FrameState): number[] {
  const left = frame.plot.x;
  const right = frame.plot.x + frame.plot.width;
  const xs: number[] = [];
  for (const tick of frame.timeTicks) {
    const x = frame.projection.x(tick.value);
    if (x >= left && x <= right) xs.push(x);
  }
  return xs;
}

/** Writes axis `labels` at heights `ys`, right-aligned seven pixels in from the chart's edge. */
function axisLabels(
  ctx: Ctx2D,
  frame: FrameState,
  ys: readonly number[],
  labels: readonly string[],
): void {
  if (ys.length === 0) return;
  ctx.font = frame.theme.priceFont;
  ctx.fillStyle = frame.theme.scaleText;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const x = frame.size.cssWidth - LABEL_INSET;
  // A label the countdown would touch gives way to it, whole: none shows cut beside it.
  const countdown = countdownPlace(frame);
  const reach = fontPixels(frame.theme.priceFont) / 2;
  ys.forEach((y, index) => {
    if (
      countdown !== null &&
      y + reach > countdown.top &&
      y - reach < countdown.top + countdown.height
    ) {
      return;
    }
    ctx.fillText(labels[index] ?? '', x, y);
  });
}

// MARK: The background

/**
 * Behind the plot, the scales and every pane, in one rectangle so there is no seam: a vertical
 * gradient, or the one colour of a solid background.
 */
export const backdropLayer: Layer = {
  id: 'backdrop',
  canvas: LAYERS.backdrop.canvas,
  order: LAYERS.backdrop.order,
  reads: ['layout', 'theme'],
  paint(ctx, frame) {
    const { cssWidth, cssHeight } = frame.size;
    const { top, bottom } = frame.theme.background;
    ctx.save();
    if (top === bottom) {
      ctx.fillStyle = top;
    } else {
      const gradient = ctx.createLinearGradient(0, 0, 0, cssHeight);
      gradient.addColorStop(0, top);
      gradient.addColorStop(1, bottom);
      ctx.fillStyle = gradient;
    }
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    ctx.restore();
  },
};

// MARK: The grid and the price axis

/**
 * The horizontal grid at the price axis' ticks, with their labels, and the vertical grid at the
 * time axis' (`draw_grid`): one tick list each, so a line never sits away from its label. Then the
 * lines bounding the scales (`paint_scale_lines`): the price axis' edge down the whole chart, and
 * the time axis' top across to the chart's right edge.
 */
export const gridLayer: Layer = {
  id: 'grid',
  canvas: LAYERS.grid.canvas,
  order: LAYERS.grid.order,
  // A compared market's tag can send the countdown elsewhere, and the label it touched back.
  reads: ['layout', 'theme', 'look', 'bars', 'view', 'overlays'],
  paint(ctx, frame) {
    const { plot, theme } = frame;
    const { dpr } = frame.size;
    const top = plot.y;
    const bottom = plot.y + plot.height;
    const right = plot.x + plot.width;
    ctx.save();
    if (mainShown(frame)) {
      const ys: number[] = [];
      const labels: string[] = [];
      for (const tick of frame.scale.ticks) {
        const y = priceToY(frame.scale, tick.value);
        if (!Number.isFinite(y) || y < top || y > bottom) continue;
        ys.push(y);
        labels.push(tick.label);
      }
      if (theme.horizontalGrid !== null) {
        horizontalLines(ctx, plot.x, right, ys, theme.horizontalGrid, dpr);
      }
      axisLabels(ctx, frame, ys, labels);
      if (theme.verticalGrid !== null) {
        verticalLines(ctx, tickXs(frame), top, bottom, theme.verticalGrid, dpr);
      }
    }
    const line = solid(theme.scaleLine);
    verticalLines(ctx, [right], top, frame.size.cssHeight, line, dpr);
    horizontalLines(ctx, plot.x, frame.size.cssWidth, [bottom], line, dpr);
    ctx.restore();
  },
};

// MARK: The watermark

/** The largest a watermark's title is set, and the smallest it is still worth setting. */
const WATERMARK_MAX_SIZE = 72;
const WATERMARK_MIN_SIZE = 16;
/** The share of the plot's width and height a watermark's title may take. */
const WATERMARK_WIDTH_SHARE = 0.7;
const WATERMARK_HEIGHT_SHARE = 0.24;

/**
 * The font size of a watermark title `widthAtMax` × `heightAtMax` at the largest size, fitted into
 * a `plotWidth` × `plotHeight` plot (`watermark_size`); `null` when it would not be legible.
 */
export function watermarkSize(
  plotWidth: number,
  plotHeight: number,
  widthAtMax: number,
  heightAtMax: number,
): number | null {
  if (
    ![plotWidth, plotHeight, widthAtMax, heightAtMax].every(
      (value) => Number.isFinite(value) && value > 0,
    )
  ) {
    return null;
  }
  const fit = Math.min(
    (plotWidth * WATERMARK_WIDTH_SHARE) / widthAtMax,
    (plotHeight * WATERMARK_HEIGHT_SHARE) / heightAtMax,
    1,
  );
  const size = WATERMARK_MAX_SIZE * fit;
  return size >= WATERMARK_MIN_SIZE ? size : null;
}

/** What a watermark says: the market's name, and its timeframe and source. */
export function watermarkText(frame: FrameState): { title: string; subtitle: string } | null {
  if (frame.market === null) return null;
  const { market, timeframe, title } = frame.market;
  return {
    title: title ?? displaySymbol(market.source, market.symbol),
    subtitle: `${timeframeLabel(timeframe)} · ${SOURCE_DISPLAY_NAMES[market.source]}`,
  };
}

/** How tall a line of text set in `ctx`'s font is: the font's box, the same for any text. */
function lineHeight(ctx: Ctx2D, text: string): number {
  const metrics = ctx.measureText(text);
  return metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
}

/**
 * A faint title and subtitle centred in the plot, behind everything the chart draws
 * (`paint_watermark`), while its mode shows one: the title as large as the plot allows up to 72 px,
 * the subtitle at 38 % of it but never under 11.
 */
export const watermarkLayer: Layer = {
  id: 'watermark',
  canvas: LAYERS.watermark.canvas,
  order: LAYERS.watermark.order,
  reads: ['layout', 'theme', 'look'],
  paint(ctx, frame) {
    const { watermark, palette } = frame.theme;
    // v1 has no replay, so a watermark kept for replays never shows.
    if (!mainShown(frame) || !watermarkShows(watermark.mode, false)) return;
    const text = watermarkText(frame);
    if (text === null || text.title === '' || isTransparent(watermark.color)) return;
    const { plot } = frame;
    const font = (size: number): string => `${size}px ${palette.fontFamily}`;
    ctx.save();
    ctx.font = font(WATERMARK_MAX_SIZE);
    const size = watermarkSize(
      plot.width,
      plot.height,
      ctx.measureText(text.title).width,
      lineHeight(ctx, text.title),
    );
    if (size !== null) {
      ctx.font = font(size);
      const titleHeight = lineHeight(ctx, text.title);
      const subtitleFont = font(Math.max(size * 0.38, 11));
      ctx.font = subtitleFont;
      const subtitleHeight = text.subtitle === '' ? 0 : lineHeight(ctx, text.subtitle);
      const gap = size * 0.08;
      const block = titleHeight + (text.subtitle === '' ? 0 : gap + subtitleHeight);
      const top = plot.y + plot.height / 2 - block / 2;
      const centre = plot.x + plot.width / 2;
      ctx.fillStyle = watermark.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = font(size);
      ctx.fillText(text.title, centre, top);
      if (text.subtitle !== '') {
        ctx.font = subtitleFont;
        ctx.fillText(text.subtitle, centre, top + titleHeight + gap);
      }
    }
    ctx.restore();
  },
};

// MARK: The time axis

/**
 * The time labels under the plot (`draw_time_axis`), centred on their bars in the axis' middle. A
 * label that would hang over the plot's right edge waits for the chart to move, as a price label
 * does at the plot's top and bottom: it would run into the price axis and the corner. So does one
 * cut by the chart's left edge. The axis' right end holds the time zone's short name, where a tap
 * opens the list of zones; a label stops short of it.
 */
export const timeAxisLayer: Layer = {
  id: 'time-axis',
  canvas: LAYERS.timeAxis.canvas,
  order: LAYERS.timeAxis.order,
  reads: ['layout', 'theme', 'look', 'bars', 'view'],
  paint(ctx, frame) {
    const { timeAxis, plot, theme, timeZone } = frame;
    const place = timeZone.place;
    if (frame.timeTicks.length === 0 && place === null) return;
    const y = timeAxis.y + timeAxis.height / 2;
    const right = place === null ? plot.x + plot.width : place.x;
    ctx.save();
    ctx.font = theme.timeFont;
    ctx.fillStyle = theme.scaleText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const tick of frame.timeTicks) {
      const x = frame.projection.x(tick.value);
      const half = ctx.measureText(tick.label).width / 2;
      if (!Number.isFinite(x) || x + half > right || x - half < 0) continue;
      ctx.fillText(tick.label, x, y);
    }
    if (place !== null) ctx.fillText(timeZone.name, place.x + place.width / 2, y);
    ctx.restore();
  },
};

// MARK: Script panes

/** A pane title's size, and where it is set from the pane's top-left corner. */
/** A pane title's size, and where it sits in the pane (`paint_pane_title`). */
export const PANE_TITLE_SIZE = 11;
export const PANE_TITLE_INSET = { x: 8, y: 6 } as const;

/**
 * Each script pane's frame (`paint_frame`'s pane loop, `draw_script_pane`'s grid and labels): the
 * separator on its top edge, the canvas grid over its scale with its labels in the axis column,
 * the price axis' edge running on through it, and its title while its buttons are wanted
 * (`paint_pane_title`: always, or for a collapsed or maximized pane; on hover, the interaction
 * layer shows it). Its outputs are painted over this by the Pine layers.
 */
export const panesLayer: Layer = {
  id: 'panes',
  canvas: LAYERS.panes.canvas,
  order: LAYERS.panes.order,
  reads: ['layout', 'theme', 'bars', 'view', 'pine'],
  paint(ctx, frame) {
    if (frame.panes.length === 0) return;
    const { plot, theme } = frame;
    const { dpr, cssWidth } = frame.size;
    const right = plot.x + plot.width;
    const mainBottom = frame.timeAxis.y + frame.timeAxis.height;
    const anyMaximized = frame.panes.some((pane) => pane.maximized);
    const xs = tickXs(frame);
    ctx.save();
    frame.panes.forEach((pane, index) => {
      const { rect } = pane;
      if (theme.paneSeparator !== null && (index > 0 || !anyMaximized || rect.y > mainBottom)) {
        horizontalLines(ctx, rect.x, cssWidth, [rect.y], theme.paneSeparator, dpr);
      }
      const scale = pane.scale;
      if (!pane.collapsed && scale !== null && scale.height > 1) {
        const top = scale.top;
        const bottom = scale.top + scale.height;
        if (theme.verticalGrid !== null) {
          verticalLines(ctx, xs, top, bottom, theme.verticalGrid, dpr);
        }
        const ys: number[] = [];
        const labels: string[] = [];
        for (const tick of scale.ticks) {
          const y = priceToY(scale, tick.value);
          if (!Number.isFinite(y) || y < top - 0.5 || y > bottom + 0.5) continue;
          ys.push(y);
          labels.push(tick.label);
        }
        if (theme.horizontalGrid !== null) {
          horizontalLines(ctx, plot.x, right, ys, theme.horizontalGrid, dpr);
        }
        axisLabels(ctx, frame, ys, labels);
      }
      verticalLines(ctx, [right], rect.y, rect.y + rect.height, solid(theme.scaleLine), dpr);
      const titled = pane.collapsed || pane.maximized || buttonsWanted(theme.buttons.pane, false);
      // The title is the buttons' cue: it shows where they fit (`paint_pane_title`).
      if (titled && paneButtonsFit(rect, right)) {
        ctx.font = `${PANE_TITLE_SIZE}px ${theme.palette.fontFamily}`;
        ctx.fillStyle = theme.scaleText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(
          truncated(pane.name, PANE_TITLE_CHARS),
          rect.x + PANE_TITLE_INSET.x,
          rect.y + PANE_TITLE_INSET.y,
        );
      }
    });
    ctx.restore();
  },
};

/** The engine's own layers, back to front. */
export const ENGINE_LAYERS: readonly Layer[] = [
  backdropLayer,
  gridLayer,
  watermarkLayer,
  countdownLayer,
  timeAxisLayer,
  panesLayer,
];
