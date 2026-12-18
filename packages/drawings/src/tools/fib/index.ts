// Ported from DegenView src/ui/drawing/layer/fib_shapes.rs (GPL-3.0-only).
// The two v1 Fibonacci drawing tools: Fib retracement (`fib_retracement`, 2 anchors) and
// trend-based Fib extension (`fib_extension`, 3 anchors). Levels are worked from stored prices,
// never from pixels, and projected to screen lines, backdrop fill bands and aligned ratio/price
// labels.
import type { Ctx2D, Point, Rect } from '@md/chart/api';
import { packedCss, withOpacity } from '@md/chart/theme';
import {
  activeFibLevels,
  allFinitePoints,
  bounds,
  distanceToPolyline,
  extensionPrice,
  levelLabel,
  rectBottom,
  rectContains,
  rectExpand,
  rectLeft,
  rectRight,
  rectTop,
  retracementPrice,
} from '@md/core/drawing/geometry';
import {
  type ResolvedDrawingStyle,
  type ResolvedFibStyle,
  resolveDrawingStyle,
  withAlpha,
} from '@md/core/drawing/style';
import type { PackedColor } from '@md/protocol/base';
import type { Drawing, FibLevel } from '@md/protocol/drawing';
import type { LineDash } from '@md/protocol/layout';
import type { Handle, PaintState, ToolContext, ToolSpec } from '../../api/index.ts';
import {
  emphasized,
  fillPath,
  intersects,
  paintHalo,
  pointOf,
  strokeLook,
  strokePath,
} from '../../framework/index.ts';

/** How far (px) beyond the plot a level may be and still be built (`OFF_PLOT`). */
const OFF_PLOT = 12;
/** The space (px) between a level's line and its label, and from the line's end (`LABEL_GAP`). */
const LABEL_GAP = 3;
/** Space (px) kept between two labels that would meet (`LABEL_CLEARANCE`). */
const LABEL_CLEARANCE = 2;
/** How many times a label gives way to ones already placed before staying put (`LABEL_TRIES`). */
const LABEL_TRIES = 5;
/** Extra margin (px) around a projected Fibonacci shape's bounds (`finish`). */
const BOUNDS_EXTRA_MARGIN = 8;
/** A label's halo, the chart surface at 210/255, so a level's text reads over fills and lines. */
const LABEL_HALO_ALPHA = 210 / 255;
/** The four one-pixel offsets the halo is drawn at (`draw_labels`). */
const LABEL_HALO_OFFSETS: readonly Point[] = [
  { x: -1, y: 0 },
  { x: 1, y: 0 },
  { x: 0, y: -1 },
  { x: 0, y: 1 },
];

/** A horizontal level line with its own colour, width and dash pattern (`shape::Styled`). */
export interface FibStyledLine {
  readonly path: readonly [Point, Point];
  readonly color: PackedColor;
  readonly width: number;
  readonly dash: LineDash;
}

/** A filled rectangle between two neighbouring levels, clipped to the plot (`shape::Band`). */
export interface FibBand {
  readonly polygon: readonly Point[];
  readonly color: PackedColor;
}

/** A ratio and/or price label pinned to a level line (`shape::PivotLabel` with `LabelLook::Ink`). */
export interface FibLabel {
  readonly at: Point;
  readonly text: string;
  readonly color: PackedColor;
  readonly push: Point;
  readonly edge: Point;
}

/** The projected screen shape of a Fibonacci drawing (`shape::Screen`). */
export interface FibGeometry {
  readonly lines: readonly (readonly Point[])[];
  readonly styled: readonly FibStyledLine[];
  readonly bands: readonly FibBand[];
  readonly labels: readonly FibLabel[];
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
}

interface LevelRow {
  readonly ratio: number;
  readonly price: number;
  readonly y: number;
  readonly level: FibLevel;
}

/** How a level is drawn: its own colour, or the drawing's when `useOneColor` is set (`look`). */
function levelColor(level: FibLevel, style: ResolvedDrawingStyle): PackedColor {
  return style.useOneColor ? style.stroke.color : level.color;
}

/** Whether `projection` maps prices logarithmically (geometric midpoint vs arithmetic midpoint). */
function isLogarithmicProjection(ctx: ToolContext): boolean {
  const y100 = ctx.projection.y(100);
  const y400 = ctx.projection.y(400);
  const y200 = ctx.projection.y(200);
  const y250 = ctx.projection.y(250);
  const mid = (y100 + y400) / 2;
  return Number.isFinite(mid) && y100 !== y400 && Math.abs(y200 - mid) < Math.abs(y250 - mid);
}

/** What a level's label says: its ratio, its price, or both (`0.618 (123.4)`) (`label_text`). */
function labelText(
  ctx: ToolContext,
  fib: ResolvedFibStyle,
  ratio: number,
  price: number | null,
): string | null {
  const value = fib.showLabels ? levelLabel(ratio, fib.asPercent) : null;
  const formattedPrice = fib.showPrices && price !== null ? ctx.format.price(price) : null;
  if (value !== null && formattedPrice !== null) {
    return `${value} (${formattedPrice})`;
  }
  return value ?? formattedPrice;
}

/**
 * The label of a level line from `from` to `to`, placed by the style's alignment against the part
 * of the line that lies on the plot (`segment_label`).
 */
function segmentLabel(
  text: (y: number) => string | null,
  color: PackedColor,
  ends: readonly [Point, Point],
  push: Point,
  fib: ResolvedFibStyle,
  plot: Rect,
): FibLabel | null {
  const [from, to] = ends[0].x <= ends[1].x ? [ends[0], ends[1]] : [ends[1], ends[0]];
  const low = Math.max(from.x, rectLeft(plot));
  const high = Math.min(to.x, rectRight(plot));
  if (low > high) return null;

  let x: number;
  let edgeX: number;
  switch (fib.labelH) {
    case 'left':
      x = low + LABEL_GAP;
      edgeX = -1;
      break;
    case 'center':
      x = (low + high) / 2;
      edgeX = 0;
      break;
    case 'right':
      x = high - LABEL_GAP;
      edgeX = 1;
      break;
  }

  const run = to.x - from.x;
  const y = Math.abs(run) > 1e-3 ? from.y + ((to.y - from.y) * (x - from.x)) / run : from.y;
  if (!Number.isFinite(y) || y < rectTop(plot) - OFF_PLOT || y > rectBottom(plot) + OFF_PLOT) {
    return null;
  }

  let dy: number;
  let edgeY: number;
  switch (fib.labelV) {
    case 'bottom':
      dy = -LABEL_GAP;
      edgeY = 1;
      break;
    case 'middle':
      dy = 0;
      edgeY = 0;
      break;
    case 'top':
      dy = LABEL_GAP;
      edgeY = -1;
      break;
  }

  const content = text(y);
  if (content === null) return null;

  return {
    at: { x, y: y + dy },
    text: content,
    color,
    push,
    edge: { x: edgeX, y: edgeY },
  };
}

/**
 * The horizontal span a drawing's level lines cover: between its anchors, prolonged to the plot's
 * edges where `extendLeft` or `extendRight` is set (`level_span`).
 */
function levelSpan(
  style: ResolvedDrawingStyle,
  plot: Rect,
  anchors: readonly Point[],
): [number, number] {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (const anchor of anchors) {
    if (anchor.x < left) left = anchor.x;
    if (anchor.x > right) right = anchor.x;
  }
  const minX = rectLeft(plot) - OFF_PLOT;
  const maxX = rectRight(plot) + OFF_PLOT;
  if (style.extendLeft) left = minX;
  if (style.extendRight) right = maxX;
  return [Math.min(Math.max(left, minX), maxX), Math.min(Math.max(right, minX), maxX)];
}

/** The rectangle between two horizontal levels over `span`, cut to the plot (`band_between`). */
function bandBetween(
  plot: Rect,
  span: readonly [number, number],
  ys: readonly [number, number],
  color: PackedColor,
  alpha: number,
): FibBand | null {
  const top = Math.min(ys[0], ys[1]);
  const bottom = Math.max(ys[0], ys[1]);
  const left = Math.max(span[0], rectLeft(plot));
  const right = Math.min(span[1], rectRight(plot));
  const clampedTop = Math.max(top, rectTop(plot));
  const clampedBottom = Math.min(bottom, rectBottom(plot));
  if (right <= left || clampedBottom <= clampedTop) return null;
  return {
    polygon: [
      { x: left, y: clampedTop },
      { x: right, y: clampedTop },
      { x: right, y: clampedBottom },
      { x: left, y: clampedBottom },
    ],
    color: withAlpha(color, alpha),
  };
}

function vertexHandles(anchors: readonly Point[]): Handle[] {
  return anchors.map((point, index) => ({
    part: { kind: 'anchor', index },
    x: point.x,
    y: point.y,
    control: false,
  }));
}

/**
 * Lays out the horizontal levels `priceOf` gives as level lines, fill bands between neighbouring
 * levels (in ratio order, each in the farther level's colour) and aligned labels (`horizontal_levels`).
 */
function buildHorizontalFib(
  style: ResolvedDrawingStyle,
  ctx: ToolContext,
  anchors: readonly Point[],
  priceOf: (ratio: number) => number | null,
): FibGeometry | null {
  const { fib } = style;
  const span = levelSpan(style, ctx.plot, anchors);
  const lines: (readonly Point[])[] = fib.trendLine ? [[...anchors]] : [];
  const styled: FibStyledLine[] = [];
  const bands: FibBand[] = [];
  const labels: FibLabel[] = [];

  const rows: LevelRow[] = [];
  for (const level of activeFibLevels(fib.levels)) {
    const price = priceOf(level.ratio);
    if (price === null) continue;
    const y = ctx.projection.y(price);
    if (!Number.isFinite(y)) continue;
    rows.push({ ratio: level.ratio, price, y, level });
  }
  rows.sort((a, b) => a.ratio - b.ratio);

  const first = rows[0];
  const last = rows[rows.length - 1];
  const push: Point =
    first !== undefined && last !== undefined && last.y !== first.y
      ? { x: 0, y: Math.sign(last.y - first.y) }
      : { x: 0, y: -1 };

  const alpha = style.fill.color & 0xff;
  for (let i = 0; i < rows.length - 1; i += 1) {
    const near = rows[i];
    const far = rows[i + 1];
    if (near === undefined || far === undefined) continue;
    const color = levelColor(far.level, style);
    const band = bandBetween(ctx.plot, span, [near.y, far.y], color, alpha);
    if (band !== null) bands.push(band);
  }

  const plotTop = rectTop(ctx.plot);
  const plotBottom = rectBottom(ctx.plot);
  for (const row of rows) {
    const color = levelColor(row.level, style);
    const nearPlot = row.y >= plotTop - OFF_PLOT && row.y <= plotBottom + OFF_PLOT;
    const ends: readonly [Point, Point] = [
      { x: span[0], y: row.y },
      { x: span[1], y: row.y },
    ];
    if (nearPlot && span[0] < span[1]) {
      styled.push({
        path: ends,
        color,
        width: row.level.width,
        dash: row.level.dash,
      });
    }
    const label = segmentLabel(
      () => labelText(ctx, fib, row.ratio, row.price),
      color,
      ends,
      push,
      fib,
      ctx.plot,
    );
    if (label !== null) labels.push(label);
  }

  const handles = vertexHandles(anchors);
  const all: Point[] = [];
  for (const path of lines) all.push(...path);
  for (const item of styled) all.push(...item.path);
  for (const band of bands) all.push(...band.polygon);
  for (const handle of handles) all.push({ x: handle.x, y: handle.y });
  for (const label of labels) all.push(label.at);
  if (!allFinitePoints(all)) return null;
  const rawBounds = bounds(all);
  if (rawBounds === null) return null;

  return {
    lines,
    styled,
    bands,
    labels,
    handles,
    bounds: rectExpand(rawBounds, style.stroke.width / 2 + BOUNDS_EXTRA_MARGIN),
  };
}

/** Projects a Fib retracement drawing (`fib_shapes::retracement`). */
function retracementGeometry(drawing: Drawing, ctx: ToolContext): FibGeometry | null {
  if (drawing.anchors.length !== 2) return null;
  const [p0, p1] = drawing.anchors;
  if (p0 === undefined || p1 === undefined) return null;
  const anchors = [pointOf(p0, ctx), pointOf(p1, ctx)];
  if (!allFinitePoints(anchors)) return null;

  const style = resolveDrawingStyle(drawing.style);
  const { fib } = style;
  let start = p0.price;
  let end = p1.price;
  if (fib.reverse) {
    [start, end] = [end, start];
  }
  const log = fib.logLevels && isLogarithmicProjection(ctx);
  return buildHorizontalFib(style, ctx, anchors, (ratio) =>
    retracementPrice(start, end, ratio, log),
  );
}

/** Projects a trend-based Fib extension drawing (`fib_shapes::extension`). */
function extensionGeometry(drawing: Drawing, ctx: ToolContext): FibGeometry | null {
  if (drawing.anchors.length !== 3) return null;
  const [p0, p1, p2] = drawing.anchors;
  if (p0 === undefined || p1 === undefined || p2 === undefined) return null;
  const anchors = [pointOf(p0, ctx), pointOf(p1, ctx), pointOf(p2, ctx)];
  if (!allFinitePoints(anchors)) return null;

  const style = resolveDrawingStyle(drawing.style);
  const { fib } = style;
  let first = p0.price;
  let second = p1.price;
  if (fib.reverse) {
    [first, second] = [second, first];
  }
  const third = p2.price;
  const log = fib.logLevels && isLogarithmicProjection(ctx);
  return buildHorizontalFib(style, ctx, anchors, (ratio) =>
    extensionPrice(first, second, third, ratio, log),
  );
}

/**
 * Hit-tests a Fibonacci drawing (`Screen::hits_body` with `backdrop = true`): hits on the level
 * lines or the trend line within `tolerance`, never on the backdrop fill bands.
 */
function hitTestFib(geometry: FibGeometry, point: Point, tolerance: number): boolean {
  if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
  return (
    geometry.lines.some((path) => distanceToPolyline(point, path, false) <= tolerance) ||
    geometry.styled.some((line) => distanceToPolyline(point, line.path, false) <= tolerance)
  );
}

function paintLabels(
  ctx: Ctx2D,
  labels: readonly FibLabel[],
  style: ResolvedDrawingStyle,
  tool: ToolContext,
): void {
  if (labels.length === 0) return;
  const { text: textStyle } = style;
  const font = `${textStyle.italic ? 'italic ' : ''}${textStyle.bold ? 'bold ' : ''}${textStyle.size}px ${tool.theme.palette.fontFamily}`;
  const placed: Rect[] = [];
  const halo = withOpacity(tool.theme.palette.surface, LABEL_HALO_ALPHA);
  ctx.save();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const label of labels) {
    const metrics = tool.measure(label.text, font);
    const height = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent || textStyle.size;
    const outerWidth = metrics.width + 2;
    const outerHeight = height;
    const step = outerHeight + LABEL_CLEARANCE;
    const rectAt = (tries: number): Rect => {
      const along = tries * step;
      const centerX = label.at.x + label.push.x * along - (label.edge.x * outerWidth) / 2;
      const centerY = label.at.y + label.push.y * along - (label.edge.y * outerHeight) / 2;
      return {
        x: centerX - outerWidth / 2,
        y: centerY - outerHeight / 2,
        width: outerWidth,
        height: outerHeight,
      };
    };
    let rect = rectAt(0);
    for (let tries = 1; tries <= LABEL_TRIES; tries += 1) {
      if (!placed.some((other) => intersects(other, rect))) break;
      rect = rectAt(tries);
    }
    placed.push(rect);
    const centerX = rect.x + rect.width / 2;
    const centerY = rect.y + rect.height / 2;
    ctx.fillStyle = halo;
    for (const offset of LABEL_HALO_OFFSETS) {
      ctx.fillText(label.text, centerX + offset.x, centerY + offset.y);
    }
    ctx.fillStyle = packedCss(label.color);
    ctx.fillText(label.text, centerX, centerY);
  }
  ctx.restore();
}

/** Paints a projected Fibonacci drawing: backdrop bands, level lines, halo, trend line and labels. */
function paintFib(
  ctx: Ctx2D,
  geometry: FibGeometry,
  drawing: Drawing,
  state: PaintState,
  tool: ToolContext,
): void {
  const style = resolveDrawingStyle(drawing.style);
  if (style.fill.enabled) {
    for (const band of geometry.bands) {
      fillPath(ctx, band.polygon, packedCss(band.color));
    }
  }
  for (const line of geometry.styled) {
    strokePath(ctx, line.path, {
      color: packedCss(line.color),
      width: line.width,
      dash: line.dash,
    });
  }
  const look = strokeLook(drawing.style);
  if (emphasized(state)) {
    for (const path of geometry.lines) {
      paintHalo(ctx, path, look);
    }
  }
  for (const path of geometry.lines) {
    strokePath(ctx, path, look);
  }
  paintLabels(ctx, geometry.labels, style, tool);
}

/** Fib retracement tool specification (`Tool::FibRetracement`). */
export const FIB_RETRACEMENT: ToolSpec<FibGeometry> = {
  id: 'fib_retracement',
  geometry: retracementGeometry,
  hitTest: hitTestFib,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintFib,
};

/** Trend-based Fib extension tool specification (`Tool::FibExtension`). */
export const FIB_EXTENSION: ToolSpec<FibGeometry> = {
  id: 'fib_extension',
  geometry: extensionGeometry,
  hitTest: hitTestFib,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintFib,
};
