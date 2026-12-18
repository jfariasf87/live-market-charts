// Ported from DegenView src/ui/drawing/layer/{line_shapes,edit,draw}.rs (`band`, `parallel`,
// `keep_channel_width`, the painting of a channel) (GPL-3.0-only).
// The parallel channel: the first edge's two ends, then a point on the second edge. The second edge
// keeps the first edge's times and sits a price offset away; a middle line and four optional levels
// sit at ratios of that offset, and the region between the edges is filled.
import type { Ctx2D, Point, Rect } from '@md/chart/api';
import { packedCss } from '@md/chart/theme';
import {
  addPoints,
  allFinitePoints,
  channelOffset,
  clipPolygon,
  lerpPoint,
  lineInRect,
  polygonContains,
  reach,
  rectContains,
  rectExpand,
  scaleVec,
  subPoints,
  type Vec2,
  vecLength,
  yAt,
} from '@md/core/drawing/geometry';
import { type ResolvedDrawingStyle, resolveDrawingStyle } from '@md/core/drawing/style';
import type { Anchor, Drawing } from '@md/protocol/drawing';
import {
  DRAWING_TEXT_EN,
  type EditDrag,
  type Handle,
  type PaintState,
  type ToolContext,
  type ToolSpec,
} from '../../api/index.ts';
import {
  anchorAt,
  emphasized,
  fillPath,
  paintHalo,
  pointOf,
  strokeLook,
  strokePath,
} from '../../framework/index.ts';
import { layoutLineText, paintLineText, type TextPlace, textColor } from '../lines/text.ts';
import {
  anchorHandle,
  finishBounds,
  nearStrokes,
  paintStyledLines,
  type StyledLine,
} from './shared.ts';

/** The projected screen shape of a parallel channel for one frame (`shape::Screen`). */
export interface ParallelChannelGeometry {
  /** The two edges, each as much of it as shows on the plot; an edge off the plot is left out. */
  readonly lines: readonly (readonly [Point, Point])[];
  /** The middle line and the extra levels that are on, as far as they show. */
  readonly styled: readonly StyledLine[];
  /** The region between the edges, cut to the plot; empty when the first edge has no length. */
  readonly fill: readonly Point[];
  /** Whether the style paints the fill, and so whether a press inside it picks the channel. */
  readonly fillEnabled: boolean;
  /** The first edge's ends and the middle of the second edge. */
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
  /** Where inline text follows the first edge; `null` when none of it can be reached. */
  readonly text: TextPlace | null;
  /** Where the editor opens: the text, or the invitation to add some. */
  readonly textBox: Rect | null;
}

/**
 * A parallelogram from the line `a`→`b` and its copy moved by `offset`, with either side run on
 * for as far as the plot reaches (`band`).
 */
function band(
  a: Point,
  b: Point,
  offset: Vec2,
  before: boolean,
  after: boolean,
  plot: Rect,
): Point[] {
  const edge = subPoints(b, a);
  const length = vecLength(edge);
  if (length < 1e-3) return [];
  const direction = scaleVec(edge, 1 / length);
  const run = reach(a, plot) + reach(b, plot) + length + vecLength(offset);
  const start = before ? subPoints(a, scaleVec(direction, run)) : a;
  const end = after ? addPoints(b, scaleVec(direction, run)) : b;
  return clipPolygon([start, end, addPoints(end, offset), addPoints(start, offset)], plot);
}

/** The box the editor opens in over the channel's text, or over the invitation to add some. */
function textBoxOf(
  place: TextPlace | null,
  drawing: Drawing,
  style: ResolvedDrawingStyle,
  ctx: ToolContext,
): Rect | null {
  if (place === null) return null;
  const raw = drawing.text ?? '';
  const empty = raw.trim() === '';
  // The invitation, and hidden text shown for editing, are laid out italic as they are painted.
  const layout = layoutLineText(
    place,
    empty ? (ctx.text ?? DRAWING_TEXT_EN).addText : raw,
    style.text,
    ctx.theme.palette.fontFamily,
    ctx.measure,
    empty || style.hideText,
  );
  return layout?.box ?? null;
}

function projectChannel(drawing: Drawing, ctx: ToolContext): ParallelChannelGeometry | null {
  const [a, b, c] = drawing.anchors;
  if (a === undefined || b === undefined || c === undefined) return null;
  const pa = pointOf(a, ctx);
  const pb = pointOf(b, ctx);
  const pc = pointOf(c, ctx);
  if (!allFinitePoints([pa, pb, pc])) return null;

  const style = resolveDrawingStyle(drawing.style);
  const { plot } = ctx;
  const before = style.extendLeft;
  const after = style.extendRight;
  const offset = channelOffset(pa, pb, pc);
  /** The first edge moved by `ratio` of the offset: 0 is the first edge, 1 the second. */
  const at = (ratio: number): readonly [Point, Point] => [
    addPoints(pa, scaleVec(offset, ratio)),
    addPoints(pb, scaleVec(offset, ratio)),
  ];

  const lines: (readonly [Point, Point])[] = [];
  for (const ratio of [0, 1]) {
    const [from, to] = at(ratio);
    const piece = lineInRect(from, to, plot, before, after);
    if (piece !== null) lines.push(piece);
  }

  const styled: StyledLine[] = [];
  const level = (ratio: number, look: Omit<StyledLine, 'path'>): void => {
    const [from, to] = at(ratio);
    const piece = lineInRect(from, to, plot, before, after);
    if (piece !== null) {
      styled.push({ path: piece, color: look.color, width: look.width, dash: look.dash });
    }
  };
  if (style.middleLine.enabled) level(0.5, style.middleLine);
  for (const extra of style.channelLevels) {
    if (extra.line.enabled) level(extra.ratio, extra.line);
  }

  const fill = band(pa, pb, offset, before, after, plot);
  const [secondA, secondB] = at(1);
  const handles = [
    anchorHandle(0, pa),
    anchorHandle(1, pb),
    anchorHandle(2, lerpPoint(secondA, secondB, 0.5)),
  ];
  const bounds = finishBounds(
    [...lines, ...styled.map((line) => line.path), fill, handles],
    style.stroke.width,
  );
  if (bounds === null) return null;

  // Text follows the stretch between the anchors, or what shows of the edge if that is out of view.
  const stretch = lineInRect(pa, pb, plot, false, false) ?? lineInRect(pa, pb, plot, before, after);
  const text: TextPlace | null =
    stretch === null ? null : { kind: 'line', from: stretch[0], to: stretch[1] };

  return {
    lines,
    styled,
    fill,
    fillEnabled: style.fill.enabled,
    handles,
    bounds,
    text,
    textBox: textBoxOf(text, drawing, style, ctx),
  };
}

function hitChannel(geometry: ParallelChannelGeometry, point: Point, tolerance: number): boolean {
  if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
  if (nearStrokes(geometry.lines, geometry.styled, point, tolerance)) return true;
  return geometry.fillEnabled && polygonContains(geometry.fill, point);
}

/**
 * The anchors a drag leaves a channel with, its width kept (`keep_channel_width`). Dragging an end
 * of the first edge keeps the price distance between the edges; the handle on the second edge
 * changes that distance by the pointer's vertical travel alone, wherever the pointer wanders
 * sideways. Both are worked in screen space, where the distance is a vertical offset, so they are
 * right on a logarithmic scale too. Moving the whole channel moves every anchor alike.
 */
function keepWidth(
  original: Drawing,
  anchors: readonly Anchor[],
  drag: EditDrag,
  ctx: ToolContext,
): readonly Anchor[] {
  const [a, b, c] = original.anchors;
  const [edgeA, edgeB] = anchors;
  if (a === undefined || b === undefined || c === undefined) return anchors;
  if (edgeA === undefined || edgeB === undefined || drag.part.kind !== 'anchor') return anchors;
  const [pa, pb, pc] = [pointOf(a, ctx), pointOf(b, ctx), pointOf(c, ctx)];
  // A vertical first edge has no price distance; the generic edit stands.
  if (Math.abs(pb.x - pa.x) < 1e-3) return anchors;
  const width = channelOffset(pa, pb, pc).y;
  let offset: number;
  if (drag.part.index === 2) offset = width + (drag.pointer.y - drag.press.y);
  else if (drag.part.index === 0 || drag.part.index === 1) offset = width;
  else return anchors;
  const y = yAt(pointOf(edgeA, ctx), pointOf(edgeB, ctx), pc.x);
  if (y === null) return anchors;
  return [edgeA, edgeB, anchorAt({ x: pc.x, y: y + offset }, ctx)];
}

/** The text of the channel: its own, or the faint invitation while it is selected (`draw_text`). */
function paintChannelText(
  ctx: Ctx2D,
  place: TextPlace,
  drawing: Drawing,
  style: ResolvedDrawingStyle,
  state: PaintState,
  tool: ToolContext,
): void {
  const invite = state.selected && !state.preview && drawing.locked !== true;
  if (style.hideText && !invite) return;
  const raw = drawing.text ?? '';
  const empty = raw.trim() === '';
  // The invitation, or hidden text shown for editing, is faint and italic.
  const faint = invite && (empty || style.hideText);
  if (empty && !faint) return;
  const layout = layoutLineText(
    place,
    empty ? (tool.text ?? DRAWING_TEXT_EN).addText : raw,
    style.text,
    tool.theme.palette.fontFamily,
    tool.measure,
    faint,
  );
  if (layout !== null) {
    paintLineText(ctx, layout, style.text.align, textColor(style.text, faint));
  }
}

function paintChannel(
  ctx: Ctx2D,
  geometry: ParallelChannelGeometry,
  drawing: Drawing,
  state: PaintState,
  tool: ToolContext,
): void {
  const style = resolveDrawingStyle(drawing.style);
  const look = strokeLook(drawing.style);
  if (style.fill.enabled) fillPath(ctx, geometry.fill, packedCss(style.fill.color));
  paintStyledLines(ctx, geometry.styled);
  if (emphasized(state)) {
    for (const edge of geometry.lines) paintHalo(ctx, edge, look);
  }
  for (const edge of geometry.lines) strokePath(ctx, edge, look);
  if (geometry.text !== null) paintChannelText(ctx, geometry.text, drawing, style, state, tool);
}

/** The parallel channel (`parallel_channel`). */
export const PARALLEL_CHANNEL: ToolSpec<ParallelChannelGeometry> = {
  id: 'parallel_channel',
  geometry: projectChannel,
  hitTest: hitChannel,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintChannel,
  textBox: (geometry) => geometry.textBox,
  edit: keepWidth,
};
