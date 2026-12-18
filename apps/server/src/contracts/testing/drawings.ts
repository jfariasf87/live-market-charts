import type { MarketRef, Revision } from '@md/protocol/base';
import type { MarketDrawings } from '@md/protocol/drawing';
import type { DrawingRepository } from '../repositories/drawings.ts';
import type { StorageFault, StoreResult, Unrevisioned } from '../store.ts';
import { ok, refused } from '../store.ts';
import { copy, marketKey, unavailable } from './shared.ts';

/** Each market's drawings in memory, stored as written; `fault` refuses every write. */
export class MemoryDrawingRepository implements DrawingRepository {
  fault: StorageFault | undefined;
  readonly #sets = new Map<string, MarketDrawings>();

  get(market: MarketRef): MarketDrawings {
    const held = this.#sets.get(marketKey(market));
    return held === undefined ? { market: copy(market), revision: 0, drawings: [] } : copy(held);
  }

  replace(
    set: Unrevisioned<MarketDrawings>,
    basedOn: Revision,
  ): StoreResult<MarketDrawings, 'revision_conflict'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const key = marketKey(set.market);
    const revision = this.#sets.get(key)?.revision ?? 0;
    if (revision !== basedOn) return refused({ code: 'revision_conflict', revision });
    const stored = { ...copy(set), revision: revision + 1 } as MarketDrawings;
    this.#sets.set(key, stored);
    return ok(copy(stored));
  }
}
