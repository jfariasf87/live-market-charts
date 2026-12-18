// Ported from DegenView src/ui/pine/chart_render.rs (`WIN_COLOR`, `LOSS_COLOR`,
// `PineLayer::draw_strategy_trades`, `draw_trades`, `entry_arrow`) (GPL-3.0-only).
// A strategy's trades on the price chart: an arrow at each entry, a dot at each exit and a dashed
// connector between them coloured by the trade's result; a position still open has its entry arrow.
import type { PackedColor } from '@md/protocol/base';
import type { CssColor, Ctx2D, Point } from '../../api/index.ts';
import { packedCss, withOpacity } from '../../theme/index.ts';
import { barX } from '../drawings/paint.ts';
import type { PineRenderTarget } from '../series/paint.ts';
import { fillPolygon, strokePolyline } from '../series/primitives.ts';

/** The profit colour, shared with the strategy report (`WIN_COLOR`). */
export const WIN_COLOR = 0x26a69aff as PackedColor;
/** The loss colour, shared with the strategy report (`LOSS_COLOR`). */
export const LOSS_COLOR = 0xef5350ff as PackedColor;

/** Half the width of an entry arrow; its depth is 1.6 times that. */
const ENTRY_HALF_WIDTH = 5;
const ENTRY_DEPTH = 1.6;
/** The radius of an exit dot. */
const EXIT_RADIUS = 3;
/** The connector's dashes, and how strongly it shows against its trade's colour. */
const CONNECTOR_DASH = [3, 3] as const;
const CONNECTOR_OPACITY = 0.7;

/**
 * The triangle of an entry arrow whose tip is at the fill (`entry_arrow`): a long entry points up
 * from below its price, a short one down from above.
 */
export function entryArrow(tip: Point, long: boolean): readonly [Point, Point, Point] {
  const depth = ENTRY_HALF_WIDTH * ENTRY_DEPTH * (long ? 1 : -1);
  return [
    tip,
    { x: tip.x - ENTRY_HALF_WIDTH, y: tip.y + depth },
    { x: tip.x + ENTRY_HALF_WIDTH, y: tip.y + depth },
  ];
}

function finite(point: Point): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

/**
 * The strategy's round trips and open positions (`draw_strategy_trades`, `draw_trades`). A trade
 * is drawn when its entry or its exit is on a bar in view; its arrow takes the side's colour (long
 * profit-green, short loss-red), its connector and dot the result's. Prices are absolute, so a
 * script pane draws none.
 */
export function paintStrategyTrades(ctx: Ctx2D, target: PineRenderTarget): void {
  const report = target.pine.strategy;
  if (report === null || target.inPane) return;
  const end = target.pine.barCount - target.tail;
  const first = Math.max(0, end - Math.max(0, target.end - target.start));
  const visible = (bar: number): boolean => bar >= first && bar < end;
  const point = (bar: number, price: number): Point => ({
    x: barX(target, bar),
    y: target.yFor(price),
  });
  const win: CssColor = packedCss(WIN_COLOR);
  const loss: CssColor = packedCss(LOSS_COLOR);
  for (const trade of report.trades) {
    if (!visible(trade.entryBar) && !visible(trade.exitBar)) continue;
    const entry = point(trade.entryBar, trade.entryPrice);
    const exit = point(trade.exitBar, trade.exitPrice);
    if (!finite(entry) || !finite(exit)) continue;
    const tint = trade.profit >= 0 ? win : loss;
    strokePolyline(ctx, [entry, exit], withOpacity(tint, CONNECTOR_OPACITY), 1, CONNECTOR_DASH);
    fillPolygon(ctx, entryArrow(entry, trade.isLong), trade.isLong ? win : loss);
    ctx.fillStyle = tint;
    ctx.beginPath();
    ctx.arc(exit.x, exit.y, EXIT_RADIUS, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const trade of report.openTrades) {
    if (!visible(trade.entryBar)) continue;
    const entry = point(trade.entryBar, trade.entryPrice);
    if (!finite(entry)) continue;
    fillPolygon(ctx, entryArrow(entry, trade.isLong), trade.isLong ? win : loss);
  }
}
