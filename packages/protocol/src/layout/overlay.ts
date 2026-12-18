// Ported from DegenView src/model/overlay/mod.rs (GPL-3.0-only).
// A market compared on a chart: drawn over it on the chart's time axis, owned by that chart. It is
// configuration only (candles are fetched for it), and nothing a script, an alert, a drawing or a
// paper order reads looks at it.
import { z } from 'zod';
import { MarketRef, PackedColor } from '../base/index.ts';
import { LineDash, PriceSource } from './chart-type.ts';
import { OverlayId } from './ids.ts';
import type { Known } from './known.ts';

/**
 * Which price scale a compared market is drawn against (`OverlayScale`).
 *
 * - `main`: the chart's own axis. The market is rebased onto the main series (its first value in
 *   view is drawn at the main series' reference price), so the Percent and Indexed modes compare
 *   the two. TradingView's "Same % scale".
 * - `price`: the chart's own axis at the market's own price, never rebased: the same asset on
 *   another exchange (BTCUSDT on Kraken over BTCUSDT on Binance) reads as the price it trades at.
 *   Not in DegenView.
 * - `own`: a scale of its own, fitted to the plot's height, with no second axis. Overlays that name
 *   the same `group` share one fit; the group is the id of the overlay that started it, and stays
 *   when that overlay is removed.
 */
export const OverlayScale = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('main') }),
  z.looseObject({ kind: z.literal('price') }),
  z.looseObject({ kind: z.literal('own'), group: OverlayId }),
]);
export type OverlayScale = Known<z.infer<typeof OverlayScale>>;

/** The thinnest and thickest a compared market's line may be, in points. */
export const OVERLAY_WIDTH_LIMITS = { min: 0.5, max: 6 } as const;

/**
 * One compared market on a chart (`ChartOverlay`). A chart's list is in visual order: later ones
 * are drawn on top. Nothing caps its length. A market that cannot be fetched, or that has become
 * the chart's own market, stays in the list and is not drawn.
 */
export const CompareOverlay = z.looseObject({
  id: OverlayId,
  market: MarketRef.loose(),
  /** A name shown instead of the provider's symbol (a DEX pair's `PEPE/WETH`). */
  title: z.string().trim().min(1).max(200).optional(),
  /** A hidden overlay keeps its place and settings. */
  visible: z.boolean(),
  /** The line's colour (DegenView stores `#RRGGBB`). New overlays take the next palette colour. */
  color: PackedColor,
  /** In points, 0.5 to 6. New overlays are 1.5. */
  width: z.number().min(OVERLAY_WIDTH_LIMITS.min).max(OVERLAY_WIDTH_LIMITS.max),
  dash: LineDash,
  /** Which value of each bar the line follows. */
  source: PriceSource,
  scale: OverlayScale,
  /** The last-value tag at the line's end. */
  showLabel: z.boolean(),
});
export type CompareOverlay = Known<z.infer<typeof CompareOverlay>>;
