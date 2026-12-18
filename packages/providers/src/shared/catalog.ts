// Ported from DegenView src/service/market/catalog.rs (GPL-3.0-only).
// Keeps a provider's full market list in memory (and mirrored to an optional backing store),
// refreshes it after TTL, deduplicates concurrent downloads, and falls back to the stale list for
// `CATALOG_FAILURE_BACKOFF_MS` when a refresh fails or returns empty.
import type { EpochMs, SourceId } from '@md/protocol/base';
import { otherError, type ProviderResult } from '../provider/index.ts';
import { type ProviderClock, systemClock } from './clock.ts';

/** How long a downloaded list is served without asking the provider again (24 hours). */
export const CATALOG_TTL_MS = 24 * 3_600 * 1_000;
/** How long to serve a stale list after a failed (or empty) refresh (5 minutes). */
export const CATALOG_FAILURE_BACKOFF_MS = 300 * 1_000;

/** A persisted catalog entry and its age relative to `ttlMs`. */
export interface CatalogCacheHit<T> {
  readonly value: readonly T[];
  readonly ageMs: number;
  readonly fresh: boolean;
}

/** Persistence hook backing `Catalog` (implemented by the server's search index or in-memory in tests). */
export interface CatalogStore<T> {
  get(namespace: string, ttlMs: number): CatalogCacheHit<T> | undefined;
  put(namespace: string, items: readonly T[]): void;
}

export interface CatalogOptions<T> {
  readonly source: SourceId;
  readonly namespace: string;
  readonly ttlMs?: number;
  readonly failureBackoffMs?: number;
  readonly clock?: ProviderClock;
  readonly store?: CatalogStore<T>;
}

interface Loaded<T> {
  readonly items: readonly T[];
  readonly freshUntil: EpochMs;
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * In-memory (plus optional persistent store) cache for a listed provider's market catalog
 * (`catalog::Catalog`). Concurrent callers share a single in-flight refresh.
 */
export class Catalog<T> {
  readonly #source: SourceId;
  readonly #namespace: string;
  readonly #ttlMs: number;
  readonly #failureBackoffMs: number;
  readonly #clock: ProviderClock;
  readonly #store?: CatalogStore<T>;
  #memory: Loaded<T> | undefined;
  #inFlight: Promise<ProviderResult<readonly T[]>> | undefined;

  constructor(options: CatalogOptions<T>) {
    this.#source = options.source;
    this.#namespace = options.namespace;
    this.#ttlMs = options.ttlMs ?? CATALOG_TTL_MS;
    this.#failureBackoffMs = options.failureBackoffMs ?? CATALOG_FAILURE_BACKOFF_MS;
    this.#clock = options.clock ?? systemClock;
    this.#store = options.store;
  }

  /**
   * Returns the list from memory, the backing store, or — only when neither is fresh — `download`.
   * Aborting `signal` stops waiting for this call without cancelling another caller's refresh.
   */
  async get(
    download: () => Promise<ProviderResult<readonly T[]>>,
    signal?: AbortSignal,
  ): Promise<ProviderResult<readonly T[]>> {
    if (signal?.aborted) {
      throw signal.reason;
    }
    const fresh = this.#fresh();
    if (fresh !== undefined) {
      return { ok: true, value: fresh };
    }
    if (this.#inFlight === undefined) {
      const refresh = this.#refresh(download).finally(() => {
        if (this.#inFlight === refresh) {
          this.#inFlight = undefined;
        }
      });
      this.#inFlight = refresh;
    }
    return awaitWithSignal(this.#inFlight, signal);
  }

  /** Forgets the in-memory copy so the next lookup reads from the store or re-downloads. */
  clearMemory(): void {
    this.#memory = undefined;
  }

  async #refresh(
    download: () => Promise<ProviderResult<readonly T[]>>,
  ): Promise<ProviderResult<readonly T[]>> {
    const fresh = this.#fresh();
    if (fresh !== undefined) {
      return { ok: true, value: fresh };
    }

    let stale: readonly T[] | undefined = this.#memory?.items;
    if (stale === undefined && this.#store !== undefined) {
      const hit = this.#store.get(this.#namespace, this.#ttlMs);
      if (hit !== undefined) {
        if (hit.fresh) {
          const remaining = Math.max(0, this.#ttlMs - hit.ageMs);
          this.#keep(hit.value, remaining);
          return { ok: true, value: hit.value };
        }
        stale = hit.value;
      }
    }

    const downloaded = await download();
    if (downloaded.ok) {
      if (downloaded.value.length > 0) {
        const items = [...downloaded.value];
        this.#store?.put(this.#namespace, items);
        this.#keep(items, this.#ttlMs);
        return { ok: true, value: items };
      }
      // An empty list is a provider hiccup, not an answer worth a day.
      return this.#fallBack(stale, {
        ok: false,
        error: otherError(this.#source, 'the provider returned no symbols'),
      });
    }
    return this.#fallBack(stale, downloaded);
  }

  #fallBack(
    stale: readonly T[] | undefined,
    failure: ProviderResult<readonly T[]>,
  ): ProviderResult<readonly T[]> {
    if (stale === undefined) {
      return failure;
    }
    this.#keep(stale, this.#failureBackoffMs);
    return { ok: true, value: stale };
  }

  #fresh(): readonly T[] | undefined {
    if (this.#memory === undefined) return undefined;
    return this.#clock.now() < this.#memory.freshUntil ? this.#memory.items : undefined;
  }

  #keep(items: readonly T[], freshForMs: number): void {
    this.#memory = {
      items,
      freshUntil: this.#clock.now() + freshForMs,
    };
  }
}

interface StoredEntry<T> {
  readonly atMs: EpochMs;
  readonly value: readonly T[];
}

/**
 * Simple in-memory `CatalogStore` keyed by namespace, stamped by an injected `ProviderClock`, for
 * tests and ephemeral runs.
 */
export class MemoryCatalogStore<T> implements CatalogStore<T> {
  readonly #clock: ProviderClock;
  readonly #entries = new Map<string, StoredEntry<T>>();

  constructor(clock: ProviderClock = systemClock) {
    this.#clock = clock;
  }

  get(namespace: string, ttlMs: number): CatalogCacheHit<T> | undefined {
    const entry = this.#entries.get(namespace);
    if (entry === undefined) return undefined;
    const ageMs = Math.max(0, this.#clock.now() - entry.atMs);
    return {
      value: entry.value,
      ageMs,
      fresh: ageMs < ttlMs,
    };
  }

  put(namespace: string, items: readonly T[]): void {
    this.#entries.set(namespace, { atMs: this.#clock.now(), value: [...items] });
  }
}
