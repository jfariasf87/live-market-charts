// Ported from DegenView src/service/market/catalog.rs (GPL-3.0-only).
// A provider's list of tradable markets, downloaded once and searched here. Binance, Coinbase and
// the other exchanges have no search endpoint: they hand over the whole list (megabytes for
// Binance) and the server filters it. A `Catalog` keeps the list in memory, mirrors it to the cache
// database so a restart starts warm, and downloads it again after a day. When a refresh fails the
// list it had is served and the provider is left alone for five minutes, so an outage costs a
// search nothing and does not turn into a retry per keystroke.
import type { EpochMs, SourceId } from '@md/protocol/base';
import { otherError, type ProviderResult } from '@md/providers/provider';
import type { Clock } from '../../contracts/clock.ts';
import type { Database, Migration } from '../../db/index.ts';
import { CANDLE_MIGRATIONS } from '../candles/schema.ts';

/** How long a downloaded list is used without asking again (`TTL`). */
export const CATALOG_TTL_MS = 24 * 3_600_000;
/** How long a provider is left alone after a failed, or empty, download (`FAILURE_BACKOFF`). */
export const CATALOG_FAILURE_BACKOFF_MS = 300_000;

/** A list as it was saved. */
export interface StoredCatalog {
  readonly items: readonly unknown[];
  readonly savedAt: EpochMs;
}

/** Where catalogs outlive the process (`LookupCache`): the cache database, or memory in tests. */
export interface CatalogStore {
  load(namespace: string): StoredCatalog | undefined;
  save(namespace: string, items: readonly unknown[], savedAt: EpochMs): void;
}

/** A store that keeps lists for as long as it lives: a test's "relaunch" makes a new `Catalog` over it. */
export class MemoryCatalogStore implements CatalogStore {
  readonly #rows = new Map<string, StoredCatalog>();

  load(namespace: string): StoredCatalog | undefined {
    return this.#rows.get(namespace);
  }

  save(namespace: string, items: readonly unknown[], savedAt: EpochMs): void {
    this.#rows.set(namespace, { items: [...items], savedAt });
  }
}

/** The catalog table, the step after the candle cache's own. */
export const CATALOG_MIGRATIONS: readonly Migration[] = Object.freeze([
  {
    version: Math.max(0, ...CANDLE_MIGRATIONS.map((migration) => migration.version)) + 1,
    up(database: Database): void {
      database.exec(`
        CREATE TABLE market_catalog (
          namespace TEXT PRIMARY KEY,
          saved_at INTEGER NOT NULL,
          items TEXT NOT NULL
        ) WITHOUT ROWID, STRICT;
      `);
    },
  },
]);

/** Every migration of `cache/candles.sqlite`: the candle cache's, then the market catalogs'. */
export const CACHE_MIGRATIONS: readonly Migration[] = Object.freeze([
  ...CANDLE_MIGRATIONS,
  ...CATALOG_MIGRATIONS,
]);

/** Catalogs kept in the cache database (opened with `CACHE_MIGRATIONS`). */
export class SqliteCatalogStore implements CatalogStore {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  load(namespace: string): StoredCatalog | undefined {
    const row = this.#database.get(
      'SELECT saved_at, items FROM market_catalog WHERE namespace = ?',
      namespace,
    );
    if (row === undefined) return undefined;
    try {
      const items: unknown = JSON.parse(String(row.items));
      return Array.isArray(items) ? { items, savedAt: Number(row.saved_at) } : undefined;
    } catch {
      // A row that does not read is no list: the next download replaces it.
      return undefined;
    }
  }

  save(namespace: string, items: readonly unknown[], savedAt: EpochMs): void {
    this.#database.run(
      `INSERT INTO market_catalog (namespace, saved_at, items) VALUES (?, ?, ?)
       ON CONFLICT (namespace) DO UPDATE SET saved_at = excluded.saved_at, items = excluded.items`,
      namespace,
      savedAt,
      JSON.stringify(items),
    );
  }
}

/** One provider's list (`Catalog`). `revive` checks a saved list, which an older release may have written. */
export class Catalog<T> {
  readonly #source: SourceId;
  readonly #clock: Clock;
  readonly #store: CatalogStore | undefined;
  readonly #revive: (items: readonly unknown[]) => readonly T[] | undefined;
  #memory: { readonly items: readonly T[]; readonly freshUntil: EpochMs } | null = null;
  /** The download in flight, which concurrent searches share. */
  #refreshing: Promise<ProviderResult<readonly T[]>> | null = null;

  constructor(
    source: SourceId,
    clock: Clock,
    revive: (items: readonly unknown[]) => readonly T[] | undefined,
    store?: CatalogStore,
  ) {
    this.#source = source;
    this.#clock = clock;
    this.#revive = revive;
    this.#store = store;
  }

  /** The list: from memory, the store, or (only when neither is fresh) `download` (`get`). */
  get(download: () => Promise<ProviderResult<T[]>>): Promise<ProviderResult<readonly T[]>> {
    const fresh = this.#fresh();
    if (fresh !== null) return Promise.resolve({ ok: true, value: fresh });
    if (this.#refreshing === null) {
      this.#refreshing = this.#refresh(download).finally(() => {
        this.#refreshing = null;
      });
    }
    return this.#refreshing;
  }

  /** Forgets the list in memory; the next search reads the store again (`clear_memory`). */
  clearMemory(): void {
    this.#memory = null;
  }

  async #refresh(
    download: () => Promise<ProviderResult<T[]>>,
  ): Promise<ProviderResult<readonly T[]>> {
    let stale: readonly T[] | null = this.#memory?.items ?? null;
    if (stale === null) {
      const stored = this.#store?.load(this.#source);
      const items = stored === undefined ? undefined : this.#revive(stored.items);
      if (stored !== undefined && items !== undefined) {
        const age = this.#clock.now() - stored.savedAt;
        if (age < CATALOG_TTL_MS) {
          this.#keep(items, CATALOG_TTL_MS - age);
          return { ok: true, value: items };
        }
        stale = items;
      }
    }
    const result = await download();
    if (result.ok && result.value.length > 0) {
      this.#store?.save(this.#source, result.value, this.#clock.now());
      this.#keep(result.value, CATALOG_TTL_MS);
      return { ok: true, value: result.value };
    }
    // An empty list is a provider hiccup, not an answer worth a day.
    const error = result.ok
      ? otherError(this.#source, 'the provider returned no symbols')
      : result.error;
    if (stale === null) return { ok: false, error };
    this.#keep(stale, CATALOG_FAILURE_BACKOFF_MS);
    return { ok: true, value: stale };
  }

  #fresh(): readonly T[] | null {
    const memory = this.#memory;
    return memory !== null && this.#clock.now() < memory.freshUntil ? memory.items : null;
  }

  #keep(items: readonly T[], freshForMs: number): void {
    this.#memory = { items, freshUntil: this.#clock.now() + freshForMs };
  }
}
