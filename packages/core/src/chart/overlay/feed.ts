// Ported from DegenView src/model/overlay/feed.rs (GPL-3.0-only).
// What the chart is told about one overlay market's data: the candles (shared, never copied per
// frame) and whether they are loading. Pure; the workspace produces these and the chart only reads
// them.
import type { Candle } from '@md/protocol/base';

/** Where an overlay market's data stands (`OverlayStatus`). */
export type OverlayStatus =
  /** Waiting for a free worker (only a few overlay requests run at once). */
  | { readonly kind: 'queued' }
  /** The first candles are on their way. */
  | { readonly kind: 'loading' }
  /** Candles are held (possibly none: the market has no history on this timeframe). */
  | { readonly kind: 'ready' }
  /** The last request failed. Candles from before it, if any, are kept. */
  | { readonly kind: 'error'; readonly message: string }
  /**
   * The overlay cannot be drawn on this chart, and why ("Same market as the chart", "Kalshi has no
   * 1m history"). Asking again would not change it, so it is not retried.
   */
  | { readonly kind: 'blocked'; readonly reason: string };

/** One overlay market's candles and their state (`OverlayFeed`). */
export interface OverlayFeed {
  readonly candles: readonly Candle[];
  /** Bumps on every change of the candles, a live tick included. */
  readonly revision: number;
  readonly status: OverlayStatus;
}

/** An empty feed with `status` and revision 0 (`OverlayFeed::empty`). */
export function emptyOverlayFeed(status: OverlayStatus): OverlayFeed {
  return {
    candles: [],
    revision: 0,
    status,
  };
}
