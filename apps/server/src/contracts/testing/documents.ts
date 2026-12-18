// An in-memory `DocumentStore`, and the stores that are nothing more.
import type { PineAlert, PriceAlert } from '@md/protocol/alert';
import type { EntityId, Revision } from '@md/protocol/base';
import type { Layout } from '@md/protocol/layout';
import type { AlertRepository } from '../repositories/alerts.ts';
import type { LayoutRepository } from '../repositories/layouts.ts';
import type {
  DocumentStore,
  Draft,
  StorageFault,
  Stored,
  StoreResult,
  Unrevisioned,
} from '../store.ts';
import { ok, refused } from '../store.ts';
import { copy, IdSequence, stamp, unavailable } from './shared.ts';

/**
 * A `DocumentStore` in a map, in insertion order. Set `fault` to make every write refused with
 * `storage_unavailable`, as a store with an unreadable row or a failing disk refuses them.
 */
export class MemoryDocumentStore<T extends Stored> implements DocumentStore<T> {
  fault: StorageFault | undefined;
  protected readonly rows = new Map<EntityId, T>();
  readonly #ids: IdSequence;

  constructor(prefix: string) {
    this.#ids = new IdSequence(prefix);
  }

  list(): T[] {
    return [...this.rows.values()].map(copy);
  }

  get(id: EntityId): T | undefined {
    const row = this.rows.get(id);
    return row === undefined ? undefined : copy(row);
  }

  insert(draft: Draft<T>): StoreResult<T> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const row = stamp<T>(draft, this.#ids.next(), 0);
    this.rows.set(row.id, row);
    return ok(copy(row));
  }

  update(
    document: Unrevisioned<T>,
    basedOn: Revision,
  ): StoreResult<T, 'not_found' | 'revision_conflict'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const held = this.rows.get(document.id);
    if (held === undefined) return refused({ code: 'not_found' });
    if (held.revision !== basedOn) {
      return refused({ code: 'revision_conflict', revision: held.revision });
    }
    const row = { ...copy(document), revision: held.revision + 1 } as unknown as T;
    this.rows.set(row.id, row);
    return ok(copy(row));
  }

  remove(id: EntityId, basedOn: Revision): StoreResult<void, 'not_found' | 'revision_conflict'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const held = this.rows.get(id);
    if (held === undefined) return refused({ code: 'not_found' });
    if (held.revision !== basedOn) {
      return refused({ code: 'revision_conflict', revision: held.revision });
    }
    this.rows.delete(id);
    return ok(undefined);
  }
}

/** Saved layouts in memory. */
export class MemoryLayoutRepository
  extends MemoryDocumentStore<Layout>
  implements LayoutRepository
{
  constructor() {
    super('layout');
  }
}

/** Price and Pine alerts in memory, each kind in its own store. */
export class MemoryAlertRepository implements AlertRepository {
  readonly price = new MemoryDocumentStore<PriceAlert>('price-alert');
  readonly pine = new MemoryDocumentStore<PineAlert>('pine-alert');
}
