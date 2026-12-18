// Ported from DegenView src/ui/pine/chart_render.rs (`PineLayer`, `draw_background`,
// `draw_visuals`, `draw_plots`, `draw_candles`, `draw_fills`, `draw_horizontal_lines`,
// `draw_markers`, `draw_marker_shape`, `draw_arrows`) and src/ui/chart/card/frame.rs
// (`paint_frame`'s Pine passes) (GPL-3.0-only).
// Paints each Pine script on the price chart (behind or in front of the candles) and inside its own
// script pane, one pass per script: its series visuals and its drawing objects interleaved in
// DegenView's order, then its tables over the user's drawings.
import { BAR_STRIDE, type PackedColor } from '@md/protocol/base';
import type { PineInstanceId } from '@md/protocol/layout';
import {
  type Decoded,
  DISPLAY,
  type FillOutput,
  type MarkerLocation,
  type MarkerShape,
  type PlotOutput,
} from '@md/protocol/pine';
import {
  BAR_OFFSET,
  barCount,
  type CssColor,
  type Ctx2D,
  type DecodedPineOutput,
  type FrameState,
  LAYERS,
  type Layer,
  type Point,
  type Rect,
} from '../../api/index.ts';
import { MIN_PLOT_HEIGHT } from '../../layout/index.ts';
import { drawnExtremes } from '../../scale/index.ts';
import {
  ColumnFold,
  candleHalfWidth,
  foldColumns,
  sharesColumns,
  snapCandle,
  snapRows,
  WICK_WIDTH,
} from '../../series/index.ts';
import { packedCss } from '../../theme/index.ts';
import { labelLayout, rectFromCenterSize } from '../drawings/geometry.ts';
import {
  drawGlyph,
  drawLabelShape,
  paintBoxes,
  paintLabels,
  paintLinefills,
  paintLines,
  paintPolylines,
  paintTables,
} from '../drawings/paint.ts';
import { panePlotRect, resolvePineFrames } from '../panes/index.ts';
import { paintStrategyTrades } from '../strategy/paint.ts';
import {
  AREA_OPACITY,
  arrowHeight,
  arrowLargest,
  arrowShape,
  CROSS_HALF_SIZE,
  DIAMOND_RADIUS,
  diamondPoints,
  fadedCss,
  fontSize,
  isLocationBelow,
  isVisible,
  MARKER_GAP,
  MARKER_OFFSET,
  markerHalfHeight,
  outputTail,
  pineDashPattern,
  pointsDown,
  seriesIndex,
  shapeRadius,
  trianglePoints,
} from './geometry.ts';
import { fillPolygon, strokePolyline, strokeSegment } from './primitives.ts';

/** Everything a Pine series painter reads for one target area (the main plot or a script pane). */
export interface PineRenderTarget {
  readonly pine: DecodedPineOutput;
  /** The chart's drawn bars block (`frame.bars`), and the visible bar window `[start..end)`. */
  readonly bars: Float64Array;
  readonly start: number;
  readonly end: number;
  /**
   * How many of the output's bars lie past the last visible bar (`outputTail`): `total - end` for
   * an output whose last bar is the newest, one less for a strategy that skips the forming bar,
   * negative when the output ends before the bars in view.
   */
  readonly tail: number;
  /** In a script pane there are no candles to anchor `abovebar` / `belowbar` markers to. */
  readonly inPane: boolean;
  readonly plot: Rect;
  readonly slotWidth: number;
  readonly dpr: number;
  readonly fontFamily: string;
  /** The x of visible candle slot `i` (`0..end - start`). */
  readonly xForIndex: (visibleIndex: number) => number;
  /** The y of a price (or pane value). */
  readonly yFor: (price: number) => number;
}

const EMPTY_FLOAT64 = new Float64Array(0);
/** The corner radius of a `shape.square` marker (`draw_marker_shape`). */
const SQUARE_CORNER = 2;

function targetCount(target: PineRenderTarget): number {
  return Math.max(0, target.end - target.start);
}

function visibleSlot(
  seriesLen: number,
  target: PineRenderTarget,
  visibleIndex: number,
): number | null {
  return seriesIndex(seriesLen, targetCount(target) + target.tail, visibleIndex);
}

function visibleNumber(
  series: ArrayLike<number | null>,
  target: PineRenderTarget,
  visibleIndex: number,
): number | null {
  const slot = visibleSlot(series.length, target, visibleIndex);
  if (slot === null) return null;
  const value = series[slot];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function visibleBool(
  series: ArrayLike<number | boolean>,
  target: PineRenderTarget,
  visibleIndex: number,
): boolean {
  const slot = visibleSlot(series.length, target, visibleIndex);
  if (slot === null) return false;
  const value = series[slot];
  return value === 1 || value === true;
}

function visibleText(
  series: readonly (string | null)[],
  target: PineRenderTarget,
  visibleIndex: number,
): string | null {
  const slot = visibleSlot(series.length, target, visibleIndex);
  if (slot === null) return null;
  return series[slot] ?? null;
}

// MARK: Shapes the series share

function drawDiamond(ctx: Ctx2D, centre: Point, radius: number, color: CssColor): void {
  fillPolygon(ctx, diamondPoints(centre, radius), color);
}

function drawArrow(ctx: Ctx2D, tip: Point, up: boolean, height: number, color: CssColor): void {
  const arrow = arrowShape(tip, up, height);
  fillPolygon(ctx, arrow.head, color);
  if (arrow.shaft !== null) {
    ctx.fillStyle = color;
    ctx.fillRect(arrow.shaft.x, arrow.shaft.y, arrow.shaft.width, arrow.shaft.height);
  }
}

// MARK: Background (`bgcolor`)

/**
 * Behind the candles: one candle-width band for each non-empty `bgcolor()` result
 * (`PineLayer::draw_background`).
 */
export function paintBackground(ctx: Ctx2D, target: PineRenderTarget): void {
  const count = targetCount(target);
  const { plot, slotWidth } = target;
  for (const output of target.pine.backgrounds) {
    for (let i = 0; i < count; i += 1) {
      const color = visibleNumber(output.colors, target, i);
      if (color === null) continue;
      const x = target.xForIndex(i);
      if (!Number.isFinite(x)) continue;
      ctx.fillStyle = packedCss(color >>> 0);
      ctx.fillRect(x - slotWidth / 2, plot.y, slotWidth, plot.height);
    }
  }
}

// MARK: Plots (`plot` in 8 styles)

/** `points` folded to a pixel column's highest and lowest where bars share columns (R11). */
function folded(points: readonly Point[], target: PineRenderTarget): readonly Point[] {
  return foldColumns(
    points,
    (p) => p.x,
    (p) => p.y,
    target.slotWidth,
    target.dpr,
  );
}

function drawLinePlot(
  ctx: Ctx2D,
  target: PineRenderTarget,
  output: Decoded<PlotOutput>,
  count: number,
  point: (i: number) => Point | null,
  color: (i: number) => PackedColor,
): void {
  // Zoomed out past a pixel a bar, a step is narrower than a pixel: the line is its columns, each
  // column's highest and lowest point (R11).
  const folding = sharesColumns(target.slotWidth, target.dpr);
  const stepped = (output.style === 'stepline' || output.style === 'stepline_diamond') && !folding;
  const diamonds = output.style === 'stepline_diamond';
  const fold = folding ? new ColumnFold<Point>(target.dpr) : null;
  let i = 0;
  while (i < count) {
    const start = point(i);
    if (start === null) {
      i += 1;
      continue;
    }
    const runColor = i + 1 < count ? color(i + 1) : color(i);
    const path: Point[] = [];
    const add = (next: Point): void => {
      if (fold === null) path.push(next);
      else fold.add(next, next.x, next.y, path);
    };
    add(start);
    // Where the value is new: a run's first bar when no earlier run owns it (a run that follows
    // another starts on that one's last bar), and each bar whose value differs.
    const changes: Point[] = diamonds && (i === 0 || point(i - 1) === null) ? [start] : [];
    let j = i;
    let previous = start;
    while (j + 1 < count) {
      const next = point(j + 1);
      if (next === null || color(j + 1) !== runColor) break;
      if (stepped) {
        path.push({ x: next.x, y: previous.y });
      }
      if (diamonds && next.y !== previous.y) {
        changes.push(next);
      }
      add(next);
      previous = next;
      j += 1;
    }
    fold?.end(path);
    if (isVisible(runColor)) {
      const tint = packedCss(runColor);
      strokePolyline(ctx, path, tint, Math.max(output.lineWidth, 1));
      if (output.style === 'stepline_diamond') {
        const radius = Math.max(output.lineWidth * 2, DIAMOND_RADIUS);
        for (const centre of folded(changes, target)) {
          drawDiamond(ctx, centre, radius, tint);
        }
      }
    }
    i = j === i ? i + 1 : j;
  }
}

function drawAreaPlot(
  ctx: Ctx2D,
  target: PineRenderTarget,
  count: number,
  point: (i: number) => Point | null,
  color: (i: number) => PackedColor,
  base: number,
): void {
  if (!Number.isFinite(base)) return;
  let i = 0;
  while (i < count) {
    const first = point(i);
    if (first === null) {
      i += 1;
      continue;
    }
    const run: Point[] = [first];
    let j = i;
    while (j + 1 < count) {
      const next = point(j + 1);
      if (next === null) break;
      run.push(next);
      j += 1;
    }
    const last = run[run.length - 1];
    if (run.length >= 2 && last !== undefined && isVisible(color(j))) {
      const tint = fadedCss(color(j), AREA_OPACITY);
      const edge = folded(run, target);
      const polygon: Point[] = [...edge, { x: last.x, y: base }, { x: first.x, y: base }];
      fillPolygon(ctx, polygon, tint);
    }
    i = j + 1;
  }
}

function drawDiscretePlot(
  ctx: Ctx2D,
  target: PineRenderTarget,
  output: Decoded<PlotOutput>,
  count: number,
  point: (i: number) => Point | null,
  color: (i: number) => PackedColor,
): void {
  const base = target.yFor(output.histBase ?? 0);
  if (output.style === 'area') {
    drawAreaPlot(ctx, target, count, point, color, base);
    return;
  }
  const width =
    output.style === 'columns'
      ? Math.max(target.slotWidth * 0.8, 1)
      : Math.max(target.slotWidth * 0.35, 1);
  const size = Math.max(output.lineWidth, 1);
  const shown: ColoredPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const p = point(i);
    if (p === null) continue;
    const c = color(i);
    if (isVisible(c)) shown.push({ x: p.x, y: p.y, color: c });
  }
  const bars =
    output.style === 'histogram' || output.style === 'columns'
      ? columnBars(shown, base, target)
      : foldColumns(
          shown,
          (p) => p.x,
          (p) => p.y,
          target.slotWidth,
          target.dpr,
        );
  for (const p of bars) {
    const tint = packedCss(p.color);
    switch (output.style) {
      case 'histogram':
      case 'columns': {
        if (!Number.isFinite(base)) break;
        ctx.fillStyle = tint;
        const top = Math.min(p.y, p.base ?? base);
        const bottom = Math.max(p.y, p.base ?? base);
        ctx.fillRect(p.x - width / 2, top, width, Math.max(bottom - top, 1));
        break;
      }
      case 'circles': {
        ctx.fillStyle = tint;
        ctx.beginPath();
        ctx.arc(p.x, p.y, size + 1, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      default: {
        const h = CROSS_HALF_SIZE;
        strokeSegment(ctx, { x: p.x - h, y: p.y }, { x: p.x + h, y: p.y }, tint, size);
        strokeSegment(ctx, { x: p.x, y: p.y - h }, { x: p.x, y: p.y + h }, tint, size);
        break;
      }
    }
  }
}

/** A plot's point with its colour; a column's bar reaching from `base` when it is folded. */
interface ColoredPoint extends Point {
  readonly color: PackedColor;
  readonly base?: number;
}

/**
 * A histogram's or columns plot's bars, one a pixel column where bars share columns: from the
 * column's lowest to its highest reach, the base included, in its last bar's colour (as the
 * main series' columns fold).
 */
function columnBars(
  shown: readonly ColoredPoint[],
  base: number,
  target: PineRenderTarget,
): readonly ColoredPoint[] {
  if (!sharesColumns(target.slotWidth, target.dpr)) return shown;
  const ppp = target.dpr > 0 && Number.isFinite(target.dpr) ? target.dpr : 1;
  const out: ColoredPoint[] = [];
  let column = Number.NaN;
  for (const p of shown) {
    const at = Math.floor(p.x * ppp);
    const held = out.at(-1);
    if (held === undefined || at !== column) {
      column = at;
      out.push({ ...p, base });
      continue;
    }
    // `y` holds the column's top, `base` its bottom, whichever side of the base the bars are on.
    out[out.length - 1] = {
      x: p.x,
      y: Math.min(held.y, p.y, base),
      base: Math.max(held.base ?? base, p.y, base),
      color: p.color,
    };
  }
  return out;
}

/**
 * Contiguous `plot()` segments (`PineLayer::draw_plots`). A missing value ends the segment so Pine
 * gaps are not bridged; the segment ending at a bar takes that bar's colour.
 */
export function paintPlots(ctx: Ctx2D, target: PineRenderTarget): void {
  const count = targetCount(target);
  for (const output of target.pine.plots) {
    if ((output.display & DISPLAY.pane) === 0) continue;
    const point = (i: number): Point | null => {
      const value = visibleNumber(output.values, target, i);
      if (value === null) return null;
      const x = target.xForIndex(i);
      const y = target.yFor(value);
      return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    };
    const color = (i: number): PackedColor => {
      const c = visibleNumber(output.colors, target, i);
      return ((c ?? output.color) >>> 0) as PackedColor;
    };
    if (
      output.style === 'line' ||
      output.style === 'stepline' ||
      output.style === 'stepline_diamond'
    ) {
      drawLinePlot(ctx, target, output, count, point, color);
    } else {
      drawDiscretePlot(ctx, target, output, count, point, color);
    }
  }
}

// MARK: plotcandle and plotbar

/**
 * `plotcandle()` and `plotbar()` (`PineLayer::draw_candles`): the script's own OHLC, drawn over
 * (or behind) the chart's candles at the same width, sharing `snapCandle`, `snapRows` and
 * `candleHalfWidth` from `@md/chart/series`.
 */
export function paintCandles(ctx: Ctx2D, target: PineRenderTarget): void {
  const count = targetCount(target);
  const { slotWidth, dpr } = target;
  const halfWidth = candleHalfWidth(slotWidth);

  for (const output of target.pine.candles) {
    if ((output.display & DISPLAY.pane) === 0) continue;
    for (let i = 0; i < count; i += 1) {
      const open = visibleNumber(output.opens, target, i);
      const rawHigh = visibleNumber(output.highs, target, i);
      const rawLow = visibleNumber(output.lows, target, i);
      const close = visibleNumber(output.closes, target, i);
      if (open === null || rawHigh === null || rawLow === null || close === null) continue;
      const x = target.xForIndex(i);
      if (!Number.isFinite(x)) continue;
      const { high, low } = drawnExtremes(open, rawHigh, rawLow, close);
      const openY = target.yFor(open);
      const closeY = target.yFor(close);
      const highY = target.yFor(high);
      const lowY = target.yFor(low);
      if (
        !Number.isFinite(openY) ||
        !Number.isFinite(closeY) ||
        !Number.isFinite(highY) ||
        !Number.isFinite(lowY)
      ) {
        continue;
      }

      const bodyColor = visibleNumber(output.colors, target, i);
      if (output.barStyle) {
        if (bodyColor === null || !isVisible(bodyColor)) continue;
        const tint = packedCss(bodyColor >>> 0);
        const width = Math.min(Math.max(slotWidth * 0.12, 1), 2.5);
        const tick = Math.min(Math.max(slotWidth * 0.34, 1.5), 7);
        strokeSegment(ctx, { x, y: highY }, { x, y: lowY }, tint, width);
        strokeSegment(ctx, { x: x - tick, y: openY }, { x, y: openY }, tint, width);
        strokeSegment(ctx, { x, y: closeY }, { x: x + tick, y: closeY }, tint, width);
        continue;
      }

      const columns = snapCandle(x, halfWidth, WICK_WIDTH, slotWidth, dpr);
      const rows = snapRows(openY, closeY, highY, lowY, dpr);
      const wickColor = visibleNumber(output.wickColors, target, i);
      if (wickColor !== null && isVisible(wickColor)) {
        ctx.fillStyle = packedCss(wickColor >>> 0);
        ctx.fillRect(
          columns.wick[0],
          rows.wick[0],
          columns.wick[1] - columns.wick[0],
          rows.wick[1] - rows.wick[0],
        );
      }
      const bodyLeft = columns.body[0];
      const bodyTop = rows.body[0];
      const bodyWidth = columns.body[1] - columns.body[0];
      const bodyHeight = rows.body[1] - rows.body[0];
      if (bodyColor !== null && isVisible(bodyColor)) {
        ctx.fillStyle = packedCss(bodyColor >>> 0);
        ctx.fillRect(bodyLeft, bodyTop, bodyWidth, bodyHeight);
      }
      const borderColor = visibleNumber(output.borderColors, target, i);
      if (borderColor !== null && isVisible(borderColor)) {
        ctx.strokeStyle = packedCss(borderColor >>> 0);
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        const insetX = Math.min(0.5, bodyWidth / 2);
        const insetY = Math.min(0.5, bodyHeight / 2);
        ctx.strokeRect(
          bodyLeft + insetX,
          bodyTop + insetY,
          Math.max(bodyWidth - 2 * insetX, 0),
          Math.max(bodyHeight - 2 * insetY, 0),
        );
      }
    }
  }
}

// MARK: fill and hline

interface FillPair {
  readonly x: number;
  readonly topY: number;
  readonly bottomY: number;
}

function hasGradientChannel(fill: Decoded<FillOutput>): boolean {
  for (let index = 0; index < fill.gradientTopColors.length; index += 1) {
    const c = fill.gradientTopColors[index];
    if (typeof c === 'number' && Number.isFinite(c)) return true;
  }
  return false;
}

function drawFlatFill(
  ctx: Ctx2D,
  target: PineRenderTarget,
  colors: ArrayLike<number | null>,
  count: number,
  pair: (i: number) => FillPair | null,
): void {
  const color = (i: number): PackedColor | null => {
    const c = visibleNumber(colors, target, i);
    return c === null ? null : ((c >>> 0) as PackedColor);
  };
  let i = 0;
  while (i + 1 < count) {
    const runColor = color(i + 1);
    if (runColor === null || pair(i) === null || pair(i + 1) === null) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j + 1 < count && pair(j + 1) !== null && color(j + 1) === runColor) {
      j += 1;
    }
    if (isVisible(runColor)) {
      const points: FillPair[] = [];
      for (let k = i; k <= j; k += 1) {
        const p = pair(k);
        if (p !== null) points.push(p);
      }
      if (points.length >= 2) {
        const top = folded(
          points.map((p) => ({ x: p.x, y: p.topY })),
          target,
        );
        const bottom = folded(
          points.map((p) => ({ x: p.x, y: p.bottomY })),
          target,
        );
        fillPolygon(ctx, [...top, ...[...bottom].reverse()], packedCss(runColor));
      }
    }
    i = j;
  }
}

/** One quad of a gradient fill, from `left` to `right`, tinted from `topY` to `bottomY`. */
interface GradientQuad {
  readonly left: FillPair;
  readonly right: FillPair;
  /** How far the quad reaches, either edge: a folded column's whole span. */
  readonly high: number;
  readonly low: number;
  readonly topY: number;
  readonly bottomY: number;
  readonly topColor: number;
  readonly bottomColor: number;
}

function paintQuad(ctx: Ctx2D, quad: GradientQuad, folded: boolean): void {
  const { left: p, right: q, topY, bottomY, topColor, bottomColor } = quad;
  // DegenView tints each corner of the quad by its height between the gradient's top and
  // bottom (`color_at`, clamped at either end); a vertical canvas gradient over that span gives
  // every pixel the same colour, clamped the same way.
  if (Math.abs(bottomY - topY) < 1e-6) {
    ctx.fillStyle = packedCss(topColor >>> 0);
  } else {
    const gradient = ctx.createLinearGradient(0, topY, 0, bottomY);
    gradient.addColorStop(0, packedCss(topColor >>> 0));
    gradient.addColorStop(1, packedCss(bottomColor >>> 0));
    ctx.fillStyle = gradient;
  }
  ctx.beginPath();
  ctx.moveTo(p.x, folded ? quad.high : p.topY);
  ctx.lineTo(q.x, folded ? quad.high : q.topY);
  ctx.lineTo(q.x, folded ? quad.low : q.bottomY);
  ctx.lineTo(p.x, folded ? quad.low : p.bottomY);
  ctx.closePath();
  ctx.fill();
}

function drawGradientFill(
  ctx: Ctx2D,
  target: PineRenderTarget,
  fill: Decoded<FillOutput>,
  count: number,
  pair: (i: number) => FillPair | null,
): void {
  // Where bars share pixel columns, a column's quads are one, over its whole span (R11).
  const folding = sharesColumns(target.slotWidth, target.dpr);
  const ppp = target.dpr > 0 && Number.isFinite(target.dpr) ? target.dpr : 1;
  let held: GradientQuad | null = null;
  let column = Number.NaN;
  for (let i = 0; i + 1 < count; i += 1) {
    const p = pair(i);
    const q = pair(i + 1);
    if (p === null || q === null) continue;
    const top = visibleNumber(fill.gradientTops, target, i + 1);
    const bottom = visibleNumber(fill.gradientBottoms, target, i + 1);
    const topColor = visibleNumber(fill.gradientTopColors, target, i + 1);
    const bottomColor = visibleNumber(fill.gradientBottomColors, target, i + 1);
    if (top === null || bottom === null || topColor === null || bottomColor === null) continue;
    if (!isVisible(topColor) && !isVisible(bottomColor)) continue;
    const topY = target.yFor(top);
    const bottomY = target.yFor(bottom);
    if (!Number.isFinite(topY) || !Number.isFinite(bottomY)) continue;
    const quad: GradientQuad = {
      left: p,
      right: q,
      high: Math.min(p.topY, p.bottomY, q.topY, q.bottomY),
      low: Math.max(p.topY, p.bottomY, q.topY, q.bottomY),
      topY,
      bottomY,
      topColor,
      bottomColor,
    };
    if (!folding) {
      paintQuad(ctx, quad, false);
      continue;
    }
    const at = Math.floor(p.x * ppp);
    if (held !== null && at === column) {
      held = {
        ...quad,
        left: held.left,
        high: Math.min(held.high, quad.high),
        low: Math.max(held.low, quad.low),
      };
      continue;
    }
    if (held !== null) paintQuad(ctx, held, true);
    held = quad;
    column = at;
  }
  if (held !== null) paintQuad(ctx, held, true);
}

/**
 * `fill()` between two plots (`PineLayer::draw_fills`): one strip per run of bars where both plots
 * have values and the fill colour stays the same, or per-bar gradient quads.
 */
export function paintFills(ctx: Ctx2D, target: PineRenderTarget): void {
  const count = targetCount(target);
  for (const fill of target.pine.fills) {
    const a = target.pine.plots.find((plot) => plot.id === fill.plotA);
    const b = target.pine.plots.find((plot) => plot.id === fill.plotB);
    if (a === undefined || b === undefined) continue;
    const pair = (i: number): FillPair | null => {
      const top = visibleNumber(a.values, target, i);
      const bottom = visibleNumber(b.values, target, i);
      if (top === null || bottom === null) return null;
      const x = target.xForIndex(i);
      const topY = target.yFor(top);
      const bottomY = target.yFor(bottom);
      return Number.isFinite(x) && Number.isFinite(topY) && Number.isFinite(bottomY)
        ? { x, topY, bottomY }
        : null;
    };
    if (hasGradientChannel(fill)) {
      drawGradientFill(ctx, target, fill, count, pair);
    } else {
      drawFlatFill(ctx, target, fill.colors, count, pair);
    }
  }
}

/** `hline()` horizontal levels across the plot (`PineLayer::draw_horizontal_lines`). */
export function paintHorizontalLines(ctx: Ctx2D, target: PineRenderTarget): void {
  const { plot } = target;
  for (const line of target.pine.hlines) {
    if (line.value === null || !Number.isFinite(line.value) || !isVisible(line.color)) continue;
    const y = target.yFor(line.value);
    if (!Number.isFinite(y)) continue;
    strokePolyline(
      ctx,
      [
        { x: plot.x, y },
        { x: plot.x + plot.width, y },
      ],
      packedCss(line.color),
      1,
      pineDashPattern(line.style),
    );
  }
}

// MARK: Markers (`plotshape`, `plotchar`) and arrows (`plotarrow`)

/**
 * Where a marker's centre sits vertically (`PineLayer::marker_y`). A marker that hangs off a bar
 * keeps its near edge `MARKER_GAP` clear of the candle (or the pane's edge), so one taller than the
 * usual offset moves out instead of overlapping the candle or running off the pane.
 * `location.absolute` keeps its price.
 */
export function markerY(
  target: PineRenderTarget,
  location: MarkerLocation,
  prices: ArrayLike<number | null>,
  visibleIndex: number,
  halfHeight: number,
): number {
  if (location === 'absolute') {
    const price = visibleNumber(prices, target, visibleIndex);
    if (price !== null) return target.yFor(price);
  }
  const offset = Math.max(MARKER_OFFSET, halfHeight + MARKER_GAP);
  const below = isLocationBelow(location);
  if (target.inPane) {
    return below ? target.plot.y + target.plot.height - offset : target.plot.y + offset;
  }
  const barIndex = target.start + visibleIndex;
  const at = barIndex * BAR_STRIDE;
  const low = target.bars[at + BAR_OFFSET.low] ?? Number.NaN;
  const high = target.bars[at + BAR_OFFSET.high] ?? Number.NaN;
  return below ? target.yFor(low) + offset : target.yFor(high) - offset;
}

/**
 * Draws a `plotshape` marker (`shape.*`) centred on `centre` (`draw_marker_shape`): the crosses and
 * the flag are the label styles' glyphs in a square `2 * radius` wide, and a label marker is a
 * small bubble whose pointer and body together are centred on the point.
 */
export function drawMarkerShape(
  ctx: Ctx2D,
  style: MarkerShape,
  centre: Point,
  radius: number,
  color: CssColor,
): void {
  const glyphRect = rectFromCenterSize(centre, { width: 2 * radius, height: 2 * radius });
  switch (style) {
    case 'circle': {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(centre.x, centre.y, radius, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'triangle_up':
    case 'triangle_down': {
      fillPolygon(ctx, trianglePoints(centre, radius, pointsDown(style)), color);
      break;
    }
    case 'square': {
      const side = 1.6 * radius;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(centre.x - side / 2, centre.y - side / 2, side, side, SQUARE_CORNER);
      ctx.fill();
      break;
    }
    case 'diamond': {
      drawDiamond(ctx, centre, 1.1 * radius, color);
      break;
    }
    case 'arrow_up':
    case 'arrow_down': {
      const up = style === 'arrow_up';
      const height = 2 * radius + 6;
      const tip: Point = { x: centre.x, y: centre.y + (up ? -height : height) / 2 };
      drawArrow(ctx, tip, up, height, color);
      break;
    }
    case 'cross':
    case 'xcross':
    case 'flag': {
      drawGlyph(ctx, style, glyphRect, color);
      break;
    }
    case 'label_up':
    case 'label_down': {
      const down = pointsDown(style);
      const size = { width: 2 * radius, height: 1.6 * radius };
      const pointer = 0.5 * radius;
      const half = (size.height + pointer) / 2;
      const anchor: Point = { x: centre.x, y: centre.y + (down ? half : -half) };
      drawLabelShape(ctx, labelLayout(style, anchor, size, pointer), color);
      break;
    }
  }
}

/** `plotshape()` and `plotchar()` markers (`PineLayer::draw_markers`). */
export function paintMarkers(ctx: Ctx2D, target: PineRenderTarget): void {
  const count = targetCount(target);
  for (const marker of target.pine.markers) {
    if ((marker.display & DISPLAY.pane) === 0) continue;
    for (let i = 0; i < count; i += 1) {
      if (!visibleBool(marker.values, target, i)) continue;
      const x = target.xForIndex(i);
      if (!Number.isFinite(x)) continue;
      const radius = shapeRadius(marker.style, marker.size);
      const isChar = marker.character !== null;
      const reach = isChar ? 6 : markerHalfHeight(marker.style, radius);
      const y = markerY(target, marker.location, marker.prices, i, reach);
      if (!Number.isFinite(y)) continue;
      const rawColor = (visibleNumber(marker.colors, target, i) ?? marker.color) >>> 0;
      const color = packedCss(rawColor);
      const centre: Point = { x, y };
      let halfHeight: number;
      if (marker.character !== null) {
        if (marker.character.length > 0 && isVisible(rawColor)) {
          ctx.font = `12px ${target.fontFamily}`;
          ctx.fillStyle = color;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(marker.character, centre.x, centre.y);
        }
        halfHeight = 6;
      } else {
        if (isVisible(rawColor)) {
          drawMarkerShape(ctx, marker.style, centre, radius, color);
        }
        halfHeight = markerHalfHeight(marker.style, radius);
      }

      const text = visibleText(marker.texts, target, i);
      if (text !== null && text.length > 0) {
        const rawTextColor = (visibleNumber(marker.textColors, target, i) ?? marker.color) >>> 0;
        if (isVisible(rawTextColor)) {
          const textColor = packedCss(rawTextColor);
          const gap = 2;
          const size = fontSize(marker.size);
          ctx.font = `${size}px ${target.fontFamily}`;
          ctx.fillStyle = textColor;
          ctx.textAlign = 'center';
          if (isLocationBelow(marker.location)) {
            ctx.textBaseline = 'top';
            ctx.fillText(text, x, y + halfHeight + gap);
          } else {
            ctx.textBaseline = 'bottom';
            ctx.fillText(text, x, y - halfHeight - gap);
          }
        }
      }
    }
  }
}

/**
 * `plotarrow()` (`PineLayer::draw_arrows`): an up arrow whose tip sits just under a bar's low for
 * each positive value and a down arrow just over its high for each negative one.
 */
export function paintArrows(ctx: Ctx2D, target: PineRenderTarget): void {
  const count = targetCount(target);
  for (const arrow of target.pine.arrows) {
    if ((arrow.display & DISPLAY.pane) === 0) continue;
    const largest = arrowLargest(arrow);
    for (let i = 0; i < count; i += 1) {
      const value = visibleNumber(arrow.values, target, i);
      if (value === null || value === 0) continue;
      const up = value > 0;
      const colors = up ? arrow.upColors : arrow.downColors;
      const color = visibleNumber(colors, target, i);
      if (color === null || !isVisible(color)) continue;
      const x = target.xForIndex(i);
      if (!Number.isFinite(x)) continue;
      const location: MarkerLocation = up ? 'below_bar' : 'above_bar';
      const tipY = markerY(target, location, EMPTY_FLOAT64, i, 0);
      if (!Number.isFinite(tipY)) continue;
      drawArrow(
        ctx,
        { x, y: tipY },
        up,
        arrowHeight(arrow, value, largest),
        packedCss(color >>> 0),
      );
    }
  }
}

/**
 * Paints one script's visuals, its series and its drawing objects interleaved, in DegenView's
 * deterministic order (`PineLayer::draw_visuals`): fills, boxes, candles (`plotcandle` /
 * `plotbar`), plots, line fills, polylines, lines, horizontal lines (`hline`), markers
 * (`plotshape` / `plotchar`), arrows (`plotarrow`) and labels. Tables are painted later, over the
 * user's drawings (`paintTables`).
 */
export function paintVisuals(ctx: Ctx2D, target: PineRenderTarget): void {
  paintFills(ctx, target);
  paintBoxes(ctx, target);
  paintCandles(ctx, target);
  paintPlots(ctx, target);
  paintLinefills(ctx, target);
  paintPolylines(ctx, target);
  paintLines(ctx, target);
  paintHorizontalLines(ctx, target);
  paintMarkers(ctx, target);
  paintArrows(ctx, target);
  paintLabels(ctx, target);
}

// MARK: Frame targets and layers

/** Whether the price chart is drawn: it has a scale and is tall enough to draw in. */
export function mainShown(frame: FrameState): boolean {
  return frame.scale !== null && frame.plot.height >= MIN_PLOT_HEIGHT;
}

/** Builds a `PineRenderTarget` for an overlay output on the main price chart. */
export function targetForMain(frame: FrameState, pine: DecodedPineOutput): PineRenderTarget {
  const total = barCount(frame.bars);
  const start = Math.max(0, frame.window.start);
  const end = Math.min(total, frame.window.end);
  return {
    pine,
    bars: frame.bars,
    start,
    end,
    tail: outputTail(pine, frame.bars, end),
    inPane: false,
    plot: frame.plot,
    slotWidth: frame.window.slotWidth,
    dpr: frame.size.dpr,
    fontFamily: frame.theme.palette.fontFamily,
    xForIndex: (visibleIndex) => frame.projection.x(start + visibleIndex),
    yFor: (price) => frame.projection.y(price),
  };
}

/** Builds a `PineRenderTarget` for a non-overlay script inside its `pane`. */
export function targetForPane(
  frame: FrameState,
  instanceId: PineInstanceId,
  plot: Rect,
  pine: DecodedPineOutput,
): PineRenderTarget {
  const total = barCount(frame.bars);
  const start = Math.max(0, frame.window.start);
  const end = Math.min(total, frame.window.end);
  return {
    pine,
    bars: frame.bars,
    start,
    end,
    tail: outputTail(pine, frame.bars, end),
    inPane: true,
    plot,
    slotWidth: frame.window.slotWidth,
    dpr: frame.size.dpr,
    fontFamily: frame.theme.palette.fontFamily,
    xForIndex: (visibleIndex) => frame.projection.x(start + visibleIndex),
    yFor: (price) => frame.projection.y(price, instanceId),
  };
}

/**
 * `LAYERS.pineBehind`: every overlay script's `bgcolor()`, then the visuals of overlay scripts
 * ordered behind the chart (`behind_chart` or `VisualOrder` `'behind'`).
 */
export const pineBehindLayer: Layer = {
  id: 'pine-behind',
  canvas: LAYERS.pineBehind.canvas,
  order: LAYERS.pineBehind.order,
  reads: ['layout', 'theme', 'look', 'bars', 'view', 'pine'],
  paint(ctx, frame) {
    if (!mainShown(frame) || frame.pine.length === 0) return;
    const { overlayOutputs } = resolvePineFrames(frame.pine);
    if (overlayOutputs.length === 0) return;
    const { plot } = frame;
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.width, plot.height);
    ctx.clip();
    for (const entry of overlayOutputs) {
      paintBackground(ctx, targetForMain(frame, entry.output));
    }
    for (const entry of overlayOutputs) {
      if (entry.behind) {
        paintVisuals(ctx, targetForMain(frame, entry.output));
      }
    }
    ctx.restore();
  },
};

/**
 * `LAYERS.pineFront`: the visuals of overlay scripts ordered in front of the chart's candles, plus
 * `force_overlay` outputs split off from pane scripts unless their instance was sent behind, each
 * followed by its strategy's trades (`draw_foreground`). A script sent behind keeps its trades
 * here, in front of the candles (`draw_trades_in_front`).
 */
export const pineFrontLayer: Layer = {
  id: 'pine-front',
  canvas: LAYERS.pineFront.canvas,
  order: LAYERS.pineFront.order,
  reads: ['layout', 'theme', 'look', 'bars', 'view', 'pine'],
  paint(ctx, frame) {
    if (!mainShown(frame) || frame.pine.length === 0) return;
    const { overlayOutputs } = resolvePineFrames(frame.pine);
    if (overlayOutputs.length === 0) return;
    const { plot } = frame;
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.width, plot.height);
    ctx.clip();
    for (const entry of overlayOutputs) {
      const target = targetForMain(frame, entry.output);
      if (!entry.behind) paintVisuals(ctx, target);
      paintStrategyTrades(ctx, target);
    }
    ctx.restore();
  },
};

/**
 * `LAYERS.pineTables`: every overlay script's tables, behind the chart or not, in the scripts'
 * order, over the user's drawings (`paint_frame`'s `draw_tables` pass), clipped to the plot.
 */
export const pineTablesLayer: Layer = {
  id: 'pine-tables',
  canvas: LAYERS.pineTables.canvas,
  order: LAYERS.pineTables.order,
  reads: ['layout', 'theme', 'look', 'bars', 'view', 'pine'],
  paint(ctx, frame) {
    if (!mainShown(frame) || frame.pine.length === 0) return;
    const { overlayOutputs } = resolvePineFrames(frame.pine);
    if (!overlayOutputs.some((entry) => entry.output.tables.length > 0)) return;
    const { plot } = frame;
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.width, plot.height);
    ctx.clip();
    for (const entry of overlayOutputs) {
      paintTables(ctx, targetForMain(frame, entry.output));
    }
    ctx.restore();
  },
};

/**
 * `LAYERS.panes` contents (`order: LAYERS.panes.order + 1`, right over the engine's pane grid and
 * separator layer): each expanded script pane's `bgcolor()` and visuals, clipped to the pane's plot
 * area, then its tables, which pin to that plot's corners and are never value-anchored, clipped to
 * the pane (`draw_script_pane`).
 */
export const pinePanesLayer: Layer = {
  id: 'pine-panes',
  canvas: LAYERS.panes.canvas,
  order: LAYERS.panes.order + 1,
  reads: ['layout', 'theme', 'look', 'bars', 'view', 'pine'],
  paint(ctx, frame) {
    if (frame.panes.length === 0 || frame.pine.length === 0) return;
    const { paneOutputs } = resolvePineFrames(frame.pine);
    if (paneOutputs.length === 0) return;
    for (const pane of frame.panes) {
      const rect = panePlotRect(frame.plot, pane);
      if (rect === null) continue;
      const entry = paneOutputs.find((candidate) => candidate.instanceId === pane.instanceId);
      if (entry === undefined) continue;
      const target = targetForPane(frame, pane.instanceId, rect, entry.output);
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, rect.width, rect.height);
      ctx.clip();
      paintBackground(ctx, target);
      paintVisuals(ctx, target);
      ctx.restore();
      if (target.pine.tables.length > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(pane.rect.x, pane.rect.y, pane.rect.width, pane.rect.height);
        ctx.clip();
        paintTables(ctx, target);
        ctx.restore();
      }
    }
  },
};
