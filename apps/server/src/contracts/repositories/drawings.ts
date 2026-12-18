import type { MarketRef, Revision } from '@md/protocol/base';
import type { MarketDrawings } from '@md/protocol/drawing';
import type { StoreResult, Unrevisioned } from '../store.ts';

/**
 * Each market's drawings as one set (DegenView's `drawing` document table and `MarketDrawings`,
 * one set per market key). Rows a newer version wrote (`UnreadableDrawing`) and fields this
 * version does not know are stored and handed back exactly as written, in their places.
 *
 * Markets are matched by source and symbol as given: the service passes the canonical spelling
 * (`@md/core/market`'s key), so `BTC` and `BTCUSDT` on Binance share one set.
 */
export interface DrawingRepository {
  /** The market's set; an empty one at revision 0 for a market nobody drew on. */
  get(market: MarketRef): MarketDrawings;
  /**
   * Replaces the market's set if it is still at `basedOn` (0 for a market never drawn on). The
   * revision only goes up, also when the set is emptied, so a client holding an older one always
   * meets a conflict.
   */
  replace(
    set: Unrevisioned<MarketDrawings>,
    basedOn: Revision,
  ): StoreResult<MarketDrawings, 'revision_conflict'>;
}
