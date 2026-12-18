// Ported from DegenView src/ui/drawing/layer/forecast_shapes.rs (`measurement`) and the `Screen`
// hooks in shape.rs and draw.rs (GPL-3.0-only).
// The Date and price range tool: a rectangle between two anchors, an arrow across the price move
// and one along the time, and a label of what it measures that hangs beyond the box on the side
// the price went. The numbers come from the stored prices and the bars the chart draws, never from
// pixels, so they read the same on a linear, logarithmic, percent or indexed axis.
import type { Ctx2D, Point, Rect } from '@md/chart/api';
import { packedCss } from '@md/chart/theme';
import {
  allFinitePoints,
  distanceToPolyline,
  percentChange,
  rectCenter,
  rectContains,
  rectExpand,
  ticksBetween,
} from '@md/core/drawing/geometry';
import { type ResolvedMeasureOptions, resolveDrawingStyle } from '@md/core/drawing/style';
import { volumeText } from '@md/core/watchlist';
import type { Anchor, Drawing } from '@md/protocol/drawing';
import {
  DRAWING_TEXT_EN,
  type Handle,
  type PaintState,
  type ToolContext,
  type ToolSpec,
} from '../../api/index.ts';
import {
  barsText,
  duration,
  emphasized,
  fillPath,
  paintHalo,
  percentText,
  pointOf,
  priceText,
  readoutBetween,
  strokeLook,
  strokePath,
} from '../../framework/index.ts';
import {
  finishBounds,
  hitsSolids,
  paintShapeText,
  paintSolids,
  paintSolidsHalo,
  vertexHandles,
  withHeads,
} from '../shapes/shared.ts';
import { volumeBetween } from './bars.ts';
import { type PlateLabel, paintPlateLabels } from './labels.ts';
import { stepsText, tickSize } from './numbers.ts';
import { corners, POSITION_REACH } from './position.ts';

/** The ink of a label on its plate. */
const LABEL_INK = '#ffffff';
/** An arrow needs more than this (px) of move to be drawn. */
const MIN_ARROW = 1;

/** What a Date and price range drawing projects to for one frame. */
export interface MeasureGeometry {
  /** The box between the anchors: its handles' frame, its fill and where a click lands. */
  readonly rect: Rect;
  /** The box as a closed outline, stroked and filled. */
  readonly outline: readonly Point[];
  /** The shafts of the arrows: across the price move, then along the time. */
  readonly lines: readonly (readonly Point[])[];
  /** Their heads. */
  readonly solids: readonly (readonly Point[])[];
  readonly labels: readonly PlateLabel[];
  /** Where a note of the user's sits: above the middle of the box's top edge. */
  readonly note: Point;
  readonly fillEnabled: boolean;
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
}

/** What the box says, a line each for the price, the time and the volume. */
function readoutLines(
  a: Anchor,
  b: Anchor,
  ctx: ToolContext,
  options: ResolvedMeasureOptions,
): string[] {
  const text = ctx.text ?? DRAWING_TEXT_EN;
  const readout = readoutBetween(a, b, ctx);
  const lines: string[] = [];

  const price: string[] = [];
  if (options.price) price.push(priceText(readout, ctx.format.price));
  if (options.percent && percentChange(a.price, b.price) !== null) {
    price.push(`(${percentText(readout)})`);
  }
  if (options.ticks) {
    const ticks = ticksBetween(a.price, b.price, tickSize(a.price, ctx));
    if (ticks !== null) price.push(`${Math.round(ticks) > 0 ? '+' : ''}${stepsText(ticks)}`);
  }
  if (price.length > 0) lines.push(price.join(' '));

  const time: string[] = [];
  if (options.bars) time.push(barsText(readout, text));
  const span = duration(readout.spanSecs);
  if (options.time && span !== '') time.push(span);
  if (time.length > 0) lines.push(time.join(', '));

  if (options.volume) {
    const volume = volumeBetween(
      ctx.projection.indexOfTime(a.time),
      ctx.projection.indexOfTime(b.time),
      ctx.bars,
    );
    // The compact figure of a volume is the watchlist's, without its quote-currency sign.
    if (volume !== null)
      lines.push(text.volume(volumeText({ volume24h: volume, volumeUnit: 'base' })));
  }
  return lines;
}

/** The range `drawing` on this frame (`measurement`, for the date and price measurer). */
function projectMeasure(drawing: Drawing, ctx: ToolContext): MeasureGeometry | null {
  const [a, b] = drawing.anchors;
  if (a === undefined || b === undefined) return null;
  const pa = pointOf(a, ctx);
  const pb = pointOf(b, ctx);
  if (!allFinitePoints([pa, pb])) return null;

  const style = resolveDrawingStyle(drawing.style);
  const top = Math.min(pa.y, pb.y);
  const bottom = Math.max(pa.y, pb.y);
  const left = Math.min(pa.x, pb.x);
  const right = Math.max(pa.x, pb.x);
  const rect: Rect = { x: left, y: top, width: right - left, height: bottom - top };
  const outline = corners(rect);
  const middle = rectCenter(rect);

  // The arrows: one across the price move, one along the time.
  const lines: Point[][] = [];
  const solids: Point[][] = [];
  const arrow = (from: Point, to: Point): void => {
    const { line, heads } = withHeads([from, to], 'plain', 'arrow', style.stroke.width);
    lines.push(line);
    solids.push(...heads);
  };
  if (Math.abs(pb.y - pa.y) > MIN_ARROW) arrow({ x: middle.x, y: pa.y }, { x: middle.x, y: pb.y });
  if (Math.abs(pb.x - pa.x) > MIN_ARROW) arrow({ x: pa.x, y: middle.y }, { x: pb.x, y: middle.y });

  // What it says, hung beyond the box on the side the price went.
  const labels: PlateLabel[] = [];
  const words = readoutLines(a, b, ctx, style.measure);
  if (words.length > 0) {
    const up = pb.y <= pa.y;
    labels.push({
      at: { x: middle.x, y: up ? top : bottom },
      text: words.join('\n'),
      fill: packedCss(style.measure.label),
      ink: LABEL_INK,
      place: 'beside',
      push: up ? -1 : 1,
      onSelect: false,
    });
  }

  const handles = vertexHandles([pa, pb]);
  const bounds = finishBounds(
    [...lines.flat(), ...outline, ...solids.flat(), ...handles, ...labels.map((label) => label.at)],
    style.stroke.width / 2 + POSITION_REACH,
  );
  if (bounds === null) return null;
  return {
    rect,
    outline,
    lines,
    solids,
    labels,
    note: { x: middle.x, y: top },
    fillEnabled: style.fill.enabled,
    handles,
    bounds,
  };
}

/**
 * Whether a press at `point` is on the range (`Screen::hits_body`): anywhere in the box, painted
 * or not, or on an arrow's head.
 */
function hitTestMeasure(geometry: MeasureGeometry, point: Point, tolerance: number): boolean {
  if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
  return (
    geometry.lines.some((line) => distanceToPolyline(point, line, false) <= tolerance) ||
    rectContains(rectExpand(geometry.rect, tolerance), point) ||
    hitsSolids(geometry.solids, point, tolerance)
  );
}

/** Paints a range: its fill, the arrows and the box's border with their halo, the label, the note. */
function paintMeasure(
  ctx: Ctx2D,
  geometry: MeasureGeometry,
  drawing: Drawing,
  state: PaintState,
  tool: ToolContext,
): void {
  const style = resolveDrawingStyle(drawing.style);
  const look = strokeLook(drawing.style);
  if (geometry.fillEnabled) fillPath(ctx, geometry.outline, packedCss(style.fill.color));
  if (emphasized(state)) {
    for (const line of geometry.lines) paintHalo(ctx, line, look);
    paintHalo(ctx, geometry.outline, look, true);
    paintSolidsHalo(ctx, geometry.solids, look);
  }
  for (const line of geometry.lines) strokePath(ctx, line, look);
  strokePath(ctx, geometry.outline, look, true);
  paintSolids(ctx, geometry.solids, look);
  paintPlateLabels(ctx, geometry.labels, style.text, state.selected, tool);
  paintShapeText(
    ctx,
    { kind: 'at', point: geometry.note, above: true },
    drawing.text,
    style.text,
    style.hideText,
    style.middleLine.enabled,
    tool,
  );
}

/**
 * Date and price range: the rectangle between two anchors with both arrows and a label of the
 * price move (its change, percent and steps), the bars and time it spans, and its volume.
 */
export const DATE_AND_PRICE_RANGE: ToolSpec<MeasureGeometry> = {
  id: 'date_and_price_range',
  geometry: projectMeasure,
  hitTest: hitTestMeasure,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintMeasure,
};
