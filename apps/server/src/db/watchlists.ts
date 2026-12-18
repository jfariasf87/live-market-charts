// Watchlists, one document row each, and the flags of every market under one key (DegenView's
// `watchlist` table and `watchlist.flags` setting).
import type { Revision } from '@md/protocol/base';
import { type MarketFlag, MarketFlags, Watchlist } from '@md/protocol/watchlist';
import type { WatchlistRepository } from '../contracts/repositories/watchlists.ts';
import type { StoreResult } from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import { SqliteDocumentStore } from './documents.ts';
import { readKeyed, SETTING_KEYS, writeKeyed } from './keyed.ts';
import { type Context, checked, readable, unavailable, write } from './rows.ts';

/**
 * The lists and the flags are one collection, as DegenView's `WatchlistStore` loads them: when a
 * list or the flags cannot be read, every change to either is refused (`PersistenceUnavailable`).
 */
export class SqliteWatchlistRepository
  extends SqliteDocumentStore<Watchlist>
  implements WatchlistRepository
{
  constructor(context: Context) {
    super(context, 'watchlist', Watchlist);
  }

  flags(): MarketFlags {
    const held = readKeyed(this.context.database, SETTING_KEYS.watchlistFlags);
    if (held === undefined) return { revision: 0, flags: [] };
    return this.#flagsOf(held.revision, held.value) ?? { revision: held.revision, flags: [] };
  }

  saveFlags(
    flags: readonly MarketFlag[],
    basedOn: Revision,
  ): StoreResult<MarketFlags, 'revision_conflict'> {
    return write(this.context, 'watchlist.flags', () => {
      if (this.holdsUnreadable()) return unavailable('unreadable');
      const revision = readKeyed(this.context.database, SETTING_KEYS.watchlistFlags)?.revision ?? 0;
      if (revision !== basedOn) return refused({ code: 'revision_conflict', revision });
      const next = { revision: revision + 1, flags };
      const invalid = checked(this.context, 'watchlist.flags', MarketFlags, next);
      if (invalid !== undefined) return invalid;
      const saved = writeKeyed(
        this.context.database,
        SETTING_KEYS.watchlistFlags,
        [...flags],
        next.revision,
      );
      return ok({ revision: next.revision, flags: saved });
    });
  }

  protected override holdsUnreadable(): boolean {
    const held = readKeyed(this.context.database, SETTING_KEYS.watchlistFlags);
    const flagsUnreadable =
      held !== undefined && this.#flagsOf(held.revision, held.value) === undefined;
    return flagsUnreadable || super.holdsUnreadable();
  }

  #flagsOf(revision: Revision, flags: unknown): MarketFlags | undefined {
    return readable<MarketFlags>(MarketFlags, { revision, flags });
  }
}
