// Ported from DegenView src/model/chart/{price_scale.rs,viewport/mod.rs} (GPL-3.0-only).
// The price-scale mode of a chart and what a saved chart restores of its view.
import { z } from 'zod';
import type { Known } from './known.ts';

/**
 * A chart's price-scale mode (`PriceScaleMode`), in its stored name and the order of the menu.
 * Exactly one is active, so percent and logarithmic cannot be combined.
 *
 * - `regular`: the axis shows prices; equal price differences take equal heights.
 * - `percent`: the axis shows `100 * (price - ref) / |ref|`, the change from the reference (the
 *   close of the first bar on screen, so it follows a pan).
 * - `indexed_to_100`: the same plus 100, so the reference reads `100`.
 * - `logarithmic`: the axis shows prices; equal ratios take equal heights.
 *
 * Percent and indexed move no pixel, only what the axis says: every stored price (drawing anchors,
 * alerts, orders) stays a real price. Whether the range is automatic or placed by hand is
 * `SavedViewport.priceRange`.
 */
export const PRICE_SCALE_MODES = ['regular', 'percent', 'indexed_to_100', 'logarithmic'] as const;
export const PriceScaleMode = z.enum(PRICE_SCALE_MODES);
export type PriceScaleMode = z.infer<typeof PriceScaleMode>;

/** A span of prices, `minimum < maximum`, in price units (`PriceRange`). */
export const PriceRange = z
  .looseObject({
    minimum: z.number(),
    maximum: z.number(),
  })
  .refine((range) => range.minimum < range.maximum, {
    message: 'A price range’s minimum is below its maximum.',
    path: ['maximum'],
  });
export type PriceRange = Known<z.infer<typeof PriceRange>>;

/** Bars across a freshly opened plot (`DEFAULT_VISIBLE`). */
export const DEFAULT_VISIBLE_BARS = 120;
/** The fewest bars a plot shows (`MIN_VISIBLE`). */
export const MIN_VISIBLE_BARS = 20;
/** The most bars a saved chart restores (`MAX_RESTORED_VISIBLE`). */
export const MAX_RESTORED_VISIBLE_BARS = 2000;
/** How far the price-axis drag may stretch the automatic range (`ZOOM_LIMITS`). */
export const AUTOSCALE_ZOOM_LIMITS = { min: 0.25, max: 20 } as const;

/**
 * What a saved chart restores of where it was looking: DegenView's `candle_count`, `y_zoom` and
 * `SavedViewport`. The horizontal view counts in bars, not pixels, so it restores the same way on
 * any width. Every field is optional; absent ones take `VIEWPORT_DEFAULTS`, which is a fresh chart
 * on the newest bars at autoscale.
 */
export const SavedViewport = z.looseObject({
  /**
   * Bars across the plot, not counting the free slots past the newest, 20 to 2000 (the zoom).
   * Absent is 120. Restoring clamps it to what the series holds.
   */
  visibleBars: z.number().int().min(MIN_VISIBLE_BARS).max(MAX_RESTORED_VISIBLE_BARS).optional(),
  /**
   * How far the view is scrolled back from the newest bar, in bars; fractional while a drag left
   * it between bars. Negative is empty space past the newest bar. Absent is `0`: following the
   * newest bar.
   */
  rightOffset: z.number().optional(),
  /**
   * The price-axis drag's stretch of the automatic range about its centre, 0.25 to 20; `1` is
   * none and the default. Read only while the range is automatic.
   */
  autoscaleZoom: z
    .number()
    .min(AUTOSCALE_ZOOM_LIMITS.min)
    .max(AUTOSCALE_ZOOM_LIMITS.max)
    .optional(),
  /**
   * The price range the user placed by dragging the chart: autoscale is off while it is set.
   * Absent is autoscale. A logarithmic scale that cannot draw it (a minimum at or below zero)
   * autoscales instead.
   */
  priceRange: PriceRange.optional(),
});
export type SavedViewport = Known<z.infer<typeof SavedViewport>>;

/** The value an absent `SavedViewport` field takes; an absent `priceRange` is autoscale. */
export const VIEWPORT_DEFAULTS = {
  visibleBars: DEFAULT_VISIBLE_BARS,
  rightOffset: 0,
  autoscaleZoom: 1,
} satisfies SavedViewport;
