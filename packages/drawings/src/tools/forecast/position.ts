// Ported from DegenView src/ui/drawing/layer/forecast_shapes.rs (`position`, `sized_position`,
// `sizing`, `signed_money`) and the `Screen` hooks in shape.rs (GPL-3.0-only).
// The Long position and Short position tools: a zone of profit and a zone of loss around the entry,
// the entry, target and stop levels across them, tags saying what the trade works out to, and the
// three prices on the axis. A position is a drawing of a hypothetical trade: nothing here can
// place, change or cancel an order, and the account it is sized against is the one typed into its
// settings.
import type { CssColor, Ctx2D, Point, Rect } from '@md/chart/api';
import { opaque, packedCss } from '@md/chart/theme';
import {
  allFinitePoints,
  distanceToPolyline,
  type PositionOutcome,
  type PositionSide,
  type PositionSizing,
  type PositionStats,
  positionOutcome,
  positionSideSign,
  positionStats,
  profitAt,
  rectContains,
  rectExpand,
  sizingFromPositionOptions,
  ticksBetween,
} from '@md/core/drawing/geometry';
import { isAnchorFinite } from '@md/core/drawing/model';
import { type ResolvedPositionOptions, resolveDrawingStyle } from '@md/core/drawing/style';
import { fixed } from '@md/core/format';
import type { PackedColor } from '@md/protocol/base';
import type { Anchor, Drawing } from '@md/protocol/drawing';
import {
  DRAWING_TEXT_EN,
  type DrawingTag,
  type DrawingText,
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
import { finishBounds, vertexHandles } from '../shapes/shared.ts';
import { barIndex, barsWindow } from './bars.ts';
import { type PlateLabel, paintPlateLabels } from './labels.ts';
import { money, NO_FIGURE, offsetText, quantityText, signedMoney, tickSize } from './numbers.ts';

/** How far (px) beyond a position its stats may reach, for its bounds: they are wide. */
export const POSITION_REACH = 260;
/** How tall, as a fraction of the plot, a new position's target and stop are, and how wide it is. */
const TARGET_HEIGHT = 0.1;
const STOP_HEIGHT = 0.05;
const WIDTH_FRACTION = 0.2;
/** The least width (px) a new position has. */
const MIN_WIDTH = 60;
/** The least width (px) at which a position still shows its zones. */
const MIN_ZONE_WIDTH = 0.5;

/** A solid rectangle in a colour of its own, painted whether or not the drawing has a fill. */
export interface ColorBox {
  readonly rect: Rect;
  readonly color: CssColor;
}

/** What a Long or Short position drawing projects to for one frame. */
export interface PositionGeometry {
  /** The profit zone, then the loss zone; clicking inside one is clicking the drawing. */
  readonly boxes: readonly ColorBox[];
  /** The entry, target and stop levels, each across the zones. */
  readonly lines: readonly (readonly [Point, Point])[];
  /** The target's and the stop's tags, then the middle plate. */
  readonly labels: readonly PlateLabel[];
  /** The entry, target and stop prices on the axis. */
  readonly tags: readonly DrawingTag[];
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
}

/**
 * The entry, target and stop of a new position at `entry`, sized from the view: the target a
 * tenth of the plot's height away, the stop half that, the right edge a fifth of its width on
 * (inferred: TradingView does not say how it sizes one). `null` for a point that is not on screen
 * (`sized_position`).
 */
export function sizedPosition(
  side: PositionSide,
  entry: Anchor,
  ctx: ToolContext,
): [Anchor, Anchor, Anchor] | null {
  const at = pointOf(entry, ctx);
  const sign = positionSideSign(side);
  const x = at.x + Math.max(ctx.plot.width * WIDTH_FRACTION, MIN_WIDTH);
  // The target and the stop share the right edge, which is the position's width, so one time.
  const target = anchorAt({ x, y: at.y - sign * ctx.plot.height * TARGET_HEIGHT }, ctx);
  const stop = anchorAt({ x, y: at.y + sign * ctx.plot.height * STOP_HEIGHT }, ctx);
  const sized: [Anchor, Anchor, Anchor] = [entry, target, stop];
  return sized.every(isAnchorFinite) ? sized : null;
}

/** The corners of a rectangle, as a closed outline. */
export function corners(rect: Rect): Point[] {
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height },
  ];
}

/** How the trade stands: `Closed P&L` once the bars reached a level, else `Open P&L` (or `—`). */
function standing(
  outcome: PositionOutcome | null,
  stats: PositionStats,
  side: PositionSide,
  entry: Anchor,
  options: ResolvedPositionOptions,
  sizing: PositionSizing,
  text: DrawingText,
): { readonly text: string; readonly fill: PackedColor } {
  let label: string | null = null;
  let fill = options.label;
  if (outcome?.kind === 'target') {
    label = stats.profit === null ? null : text.closedPnl(signedMoney(stats.profit));
    fill = options.success;
  } else if (outcome?.kind === 'stop') {
    label = stats.loss === null ? null : text.closedPnl(signedMoney(stats.loss));
    fill = options.failure;
  } else if (outcome?.kind === 'open' && stats.quantity !== null) {
    const open = profitAt(side, entry.price, outcome.last, stats.quantity, sizing);
    label = open === null ? null : text.openPnl(signedMoney(open));
  }
  return { text: label ?? text.pnl(NO_FIGURE), fill };
}

/** The position `drawing` of `side` on this frame (`position`). */
function projectPosition(
  side: PositionSide,
  drawing: Drawing,
  ctx: ToolContext,
): PositionGeometry | null {
  const [entry, target, stop] = drawing.anchors;
  if (entry === undefined || target === undefined || stop === undefined) return null;
  const atEntry = pointOf(entry, ctx);
  const atTarget = pointOf(target, ctx);
  const atStop = pointOf(stop, ctx);
  const points = [atEntry, atTarget, atStop];
  if (!allFinitePoints(points)) return null;

  const style = resolveDrawingStyle(drawing.style);
  const options = style.position;
  const left = Math.min(atEntry.x, atTarget.x);
  const right = Math.max(atEntry.x, atTarget.x);
  const middle = (left + right) / 2;

  // The zones, and the three levels across them.
  const boxes: ColorBox[] = [];
  if (right - left >= MIN_ZONE_WIDTH) {
    for (const [end, color] of [
      [atTarget.y, options.profit],
      [atStop.y, options.stop],
    ] as const) {
      const top = Math.min(atEntry.y, end);
      boxes.push({
        rect: { x: left, y: top, width: right - left, height: Math.max(atEntry.y, end) - top },
        color: packedCss(color),
      });
    }
  }
  const lines = [atEntry.y, atTarget.y, atStop.y].map((y): readonly [Point, Point] => [
    { x: left, y },
    { x: right, y },
  ]);

  // What the trade works out to.
  const sizing = sizingFromPositionOptions(options);
  const stats = positionStats(side, entry.price, stop.price, target.price, sizing);
  const tick = tickSize(entry.price, ctx);
  const entryBar = barIndex(entry.time, ctx);
  const targetBar = barIndex(target.time, ctx);
  const outcome = positionOutcome(
    side,
    stop.price,
    target.price,
    barsWindow(ctx.bars, entryBar, targetBar),
    entryBar,
    targetBar,
  );
  const text = ctx.text ?? DRAWING_TEXT_EN;
  const ink = packedCss(style.text.color);
  const labels: PlateLabel[] = [];
  const tag = (
    y: number,
    name: string,
    distance: number,
    percent: number | null,
    balance: number | null,
  ): void => {
    let label = options.compact
      ? offsetText(distance, percent, null, ctx)
      : `${name}: ${offsetText(distance, percent, ticksBetween(0, distance, tick), ctx)}`;
    if (balance !== null && !options.compact) label += `, ${text.amount(money(balance))}`;
    labels.push({
      at: { x: middle, y },
      text: label,
      fill: packedCss(options.label),
      ink,
      place: 'beside',
      push: y < atEntry.y ? -1 : 1,
      onSelect: !options.alwaysStats,
    });
  };
  tag(atTarget.y, text.target, stats.targetDistance, stats.targetPercent, stats.balanceAtTarget);
  tag(atStop.y, text.stop, stats.stopDistance, stats.stopPercent, stats.balanceAtStop);

  // The middle: what it is, how it stands, its size and its reward over its risk.
  const how = standing(outcome, stats, side, entry, options, sizing, text);
  const quantity =
    stats.quantity === null ? NO_FIGURE : quantityText(stats.quantity, options.qtyPrecision);
  const ratio = stats.riskReward === null ? NO_FIGURE : fixed(stats.riskReward, 2);
  const middleLines = [side === 'long' ? text.longHypothetical : text.shortHypothetical];
  if (options.compact) {
    middleLines.push(how.text);
  } else {
    middleLines.push(`${how.text}, ${text.qty(quantity)}`, text.riskReward(ratio));
  }
  labels.push({
    at: { x: middle, y: atEntry.y },
    text: middleLines.join('\n'),
    fill: packedCss(how.fill),
    ink,
    place: 'on',
    push: -1,
    onSelect: !options.alwaysStats,
  });

  // The prices, on the axis.
  const tags: DrawingTag[] = [];
  if (style.priceLabels) {
    const { plot } = ctx;
    for (const [y, price, color] of [
      [atEntry.y, entry.price, packedCss(style.stroke.color)],
      [atTarget.y, target.price, opaque(packedCss(options.profit))],
      [atStop.y, stop.price, opaque(packedCss(options.stop))],
    ] as const) {
      if (y >= plot.y && y <= plot.y + plot.height)
        tags.push({ axis: 'price', value: price, color });
    }
  }

  const handles = vertexHandles(points);
  const bounds = finishBounds(
    [
      ...lines.flat(),
      ...handles,
      ...labels.map((label) => label.at),
      ...boxes.flatMap((box) => corners(box.rect)),
    ],
    style.stroke.width / 2 + POSITION_REACH,
  );
  return bounds === null ? null : { boxes, lines, labels, tags, handles, bounds };
}

/**
 * Whether a press at `point` is on the position (`Screen::hits_body`): near a level, or inside a
 * zone, nothing painted there but the zone's colour.
 */
function hitTestPosition(geometry: PositionGeometry, point: Point, tolerance: number): boolean {
  if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
  return (
    geometry.lines.some((line) => distanceToPolyline(point, line, false) <= tolerance) ||
    geometry.boxes.some((box) => rectContains(rectExpand(box.rect, tolerance), point))
  );
}

/** Paints a position: the zones, the levels (with their halo while emphasized), the stats. */
function paintPosition(
  ctx: Ctx2D,
  geometry: PositionGeometry,
  drawing: Drawing,
  state: PaintState,
  tool: ToolContext,
): void {
  const style = resolveDrawingStyle(drawing.style);
  const look = strokeLook(drawing.style);
  for (const box of geometry.boxes) fillPath(ctx, corners(box.rect), box.color);
  if (emphasized(state)) {
    for (const line of geometry.lines) paintHalo(ctx, line, look);
  }
  for (const line of geometry.lines) strokePath(ctx, line, look);
  paintPlateLabels(ctx, geometry.labels, style.text, state.selected, tool);
}

function positionTool(
  id: 'long_position' | 'short_position',
  side: PositionSide,
): ToolSpec<PositionGeometry> {
  return {
    id,
    anchorsFor(placed, ctx) {
      const [entry] = placed;
      return entry === undefined ? null : sizedPosition(side, entry, ctx);
    },
    geometry: (drawing, ctx) => projectPosition(side, drawing, ctx),
    hitTest: hitTestPosition,
    handles: (geometry) => geometry.handles,
    bounds: (geometry) => geometry.bounds,
    paint: paintPosition,
    tags: (geometry) => geometry.tags,
  };
}

/** Long position: profit above the entry, the stop below. One click sizes it from the view. */
export const LONG_POSITION: ToolSpec<PositionGeometry> = positionTool('long_position', 'long');

/** Short position: the same turned over, profit below the entry, the stop above. */
export const SHORT_POSITION: ToolSpec<PositionGeometry> = positionTool('short_position', 'short');
