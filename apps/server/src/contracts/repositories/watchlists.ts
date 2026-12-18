import type { Revision } from '@md/protocol/base';
import type { MarketFlag, MarketFlags, Watchlist } from '@md/protocol/watchlist';
import type { DocumentStore, StoreResult } from '../store.ts';

/**
 * Watchlists, one document each in the order they were made, and the flags of every market
 * (DegenView's `WatchlistStore`: one ordered document row per list, and `watchlist.flags`).
 *
 * The service edits a copy of a list with `@md/core/watchlist` (add, remove, move, sections,
 * limits), validates it, writes it at the revision it read, and only then publishes it, as
 * `WatchlistStore::modify` does; a refused change leaves the list as it was. Favorites is the one
 * list with `isFavorites`, made before any other.
 */
export interface WatchlistRepository extends DocumentStore<Watchlist> {
  /** Every market's flag; `{ revision: 0, flags: [] }` until the first is set. */
  flags(): MarketFlags;
  /**
   * Replaces the flags, one per market under core's key, if they are still at `basedOn`. Setting
   * or clearing one flag is a keyed write: read, change with core, save, in one step.
   */
  saveFlags(
    flags: readonly MarketFlag[],
    basedOn: Revision,
  ): StoreResult<MarketFlags, 'revision_conflict'>;
}
