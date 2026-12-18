import type { Revision } from '@md/protocol/base';
import type { MarketFlag, MarketFlags, Watchlist } from '@md/protocol/watchlist';
import type { WatchlistRepository } from '../repositories/watchlists.ts';
import type { StoreResult } from '../store.ts';
import { ok, refused } from '../store.ts';
import { MemoryDocumentStore } from './documents.ts';
import { copy, unavailable } from './shared.ts';

/** Watchlists and market flags in memory; `fault` refuses every write. */
export class MemoryWatchlistRepository
  extends MemoryDocumentStore<Watchlist>
  implements WatchlistRepository
{
  #flags: MarketFlags = { revision: 0, flags: [] };

  constructor() {
    super('watchlist');
  }

  flags(): MarketFlags {
    return copy(this.#flags);
  }

  saveFlags(
    flags: readonly MarketFlag[],
    basedOn: Revision,
  ): StoreResult<MarketFlags, 'revision_conflict'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const { revision } = this.#flags;
    if (revision !== basedOn) return refused({ code: 'revision_conflict', revision });
    this.#flags = { revision: revision + 1, flags: copy([...flags]) };
    return ok(copy(this.#flags));
  }
}
