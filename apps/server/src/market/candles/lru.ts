// Ported from DegenView src/service/cache/mod.rs (GPL-3.0-only).
// In-memory LRU candle cache, single-flight request deduplication, tail-refresh patching
// (`TAIL_LIMIT`), and DegenView's per-source freshness policy.
import { isNativePlan } from '@md/core/market/bucket';
import { sourcePlan } from '@md/core/market/natives';
import { timeframeLabel } from '@md/core/market/timeframe';
import type { Candle, EpochMs, SourceId, Timeframe } from '@md/protocol/base';
import type { ProviderResult } from '@md/providers/provider';
import type { Clock } from '../../contracts/clock.ts';

/**
 * Candles a refresh asks for when it only needs the end of a held series. Four is at least two
 * whole buckets of a folded interval, so the oldest (cut by the request) can be dropped.
 */
export const TAIL_LIMIT = 4;

/** Series kept in the in-memory LRU at once; the least recently used goes first. */
export const MAX_LRU_ENTRIES = 64;

/** A series older than this (600 s) is fetched whole again rather than patched by its tail. */
export const MAX_PATCH_AGE_MS = 600_000;

/** How one source's candles are cached in memory (DegenView's `cache::Policy`). */
export interface CachePolicy {
  /** Candles younger than this are served without a provider request. */
  readonly freshMs: number;
}

/**
 * DegenView's per-source in-memory cache policy (`service::cache::policy`): the slow providers and
 * folded series of fast exchanges, with CoinGecko fresh for 120 s and DexScreener for 30 s.
 */
export function cachePolicy(source: SourceId, timeframe: Timeframe): CachePolicy | null {
  switch (source) {
    case 'coin_gecko':
      return { freshMs: 120_000 };
    case 'dex_screener':
      return { freshMs: 30_000 };
    case 'frankfurter':
      return { freshMs: 60_000 };
    case 'coinbase':
    case 'okx':
    case 'alpaca':
      return { freshMs: 0 };
    case 'binance':
    case 'binance_futures':
    case 'bybit':
    case 'bybit_perp':
    case 'hyperliquid':
    case 'gate':
    case 'mexc': {
      const plan = sourcePlan(source, timeframe);
      return plan !== null && !isNativePlan(plan) ? { freshMs: 0 } : null;
    }
    default:
      return null;
  }
}

/** Canonical memory key for a `(source, symbol, timeframe)` series (`service::cache::key`). */
export function seriesKey(source: SourceId, symbol: string, timeframe: Timeframe): string {
  return `${source}:${symbol.toLowerCase()}:${timeframeLabel(timeframe)}`;
}

/** The newest `limit` candles of `candles` (shallow-copied so callers cannot mutate cache state). */
export function newestCandles(candles: readonly Candle[], limit: number): Candle[] {
  const start = Math.max(0, candles.length - limit);
  return candles.slice(start).map((candle) => ({ ...candle }));
}

function lowerBoundOpenTime(candles: readonly Candle[], target: EpochMs): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >>> 1);
    const bar = candles[mid];
    if (bar !== undefined && bar.openTime < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * `candles` brought up to date with `tail`, a fetch of its end (`service::cache::patched`).
 * Returns `null` when the tail does not reach back to the series (the gap between them is unknown),
 * so it must be fetched whole.
 *
 * Across the overlap the tail's copy of a candle wins, and a candle the series holds that the tail
 * lacks stays: a tail with a gap in it does not erase what is already known.
 */
export function patched(candles: readonly Candle[], tail: readonly Candle[]): Candle[] | null {
  const last = candles.at(-1);
  const first = tail[0];
  const tailLast = tail.at(-1);
  if (last === undefined || first === undefined || tailLast === undefined) {
    return null;
  }
  // The tail must start inside the series and not end before it does.
  if (first.openTime > last.openTime || tailLast.openTime < last.openTime) {
    return null;
  }
  const keep = lowerBoundOpenTime(candles, first.openTime);
  const merged: Candle[] = [];
  for (let i = 0; i < keep; i += 1) {
    const candle = candles[i];
    if (candle !== undefined) merged.push({ ...candle });
  }
  let overlapIndex = keep;
  for (const candle of tail) {
    while (overlapIndex < candles.length) {
      const held = candles[overlapIndex];
      if (held === undefined || held.openTime >= candle.openTime) break;
      merged.push({ ...held });
      overlapIndex += 1;
    }
    const atOverlap = candles[overlapIndex];
    if (atOverlap !== undefined && atOverlap.openTime === candle.openTime) {
      overlapIndex += 1;
    }
    merged.push({ ...candle });
  }
  return merged;
}

/** Bounded O(1) least-recently-used map backed by JavaScript Map insertion order. */
export class LruCache<K, V> {
  readonly #maxEntries: number;
  readonly #entries = new Map<K, V>();

  constructor(maxEntries: number = MAX_LRU_ENTRIES) {
    this.#maxEntries = Math.max(0, maxEntries);
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: K): V | undefined {
    const value = this.#entries.get(key);
    if (value === undefined) return undefined;
    // Refresh recency to MRU position.
    this.#entries.delete(key);
    this.#entries.set(key, value);
    return value;
  }

  /** Reads without changing recency order. */
  peek(key: K): V | undefined {
    return this.#entries.get(key);
  }

  set(key: K, value: V): void {
    if (this.#maxEntries === 0) return;
    if (this.#entries.has(key)) {
      this.#entries.delete(key);
    } else if (this.#entries.size >= this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) {
        this.#entries.delete(oldest);
      }
    }
    this.#entries.set(key, value);
  }

  delete(key: K): boolean {
    return this.#entries.delete(key);
  }

  deleteWhere(predicate: (key: K, value: V) => boolean): void {
    for (const [key, value] of this.#entries) {
      if (predicate(key, value)) {
        this.#entries.delete(key);
      }
    }
  }

  clear(): void {
    this.#entries.clear();
  }
}

interface MemoryEntry {
  readonly fetchedAt: EpochMs;
  readonly requested: number;
  readonly candles: readonly Candle[];
}

export interface InMemoryCandleCacheOptions {
  readonly clock: Clock;
  readonly maxEntries?: number;
  readonly maxPatchAgeMs?: number;
  readonly tailLimit?: number;
}

/**
 * In-memory single-flight and tail-patching cache ported from DegenView's `service::cache::fetch`.
 * Serializes concurrent calls for the same series so later callers see what the first fetched.
 */
export class InMemoryCandleCache {
  readonly #clock: Clock;
  readonly #entries: LruCache<string, MemoryEntry>;
  readonly #maxPatchAgeMs: number;
  readonly #tailLimit: number;
  readonly #locks = new Map<string, Promise<void>>();

  constructor(options: InMemoryCandleCacheOptions) {
    this.#clock = options.clock;
    this.#entries = new LruCache(options.maxEntries ?? MAX_LRU_ENTRIES);
    this.#maxPatchAgeMs = options.maxPatchAgeMs ?? MAX_PATCH_AGE_MS;
    this.#tailLimit = options.tailLimit ?? TAIL_LIMIT;
  }

  async fetch(
    source: SourceId,
    symbol: string,
    timeframe: Timeframe,
    limit: number,
    policy: CachePolicy,
    fetcher: (requestedLimit: number) => Promise<ProviderResult<Candle[]>>,
  ): Promise<ProviderResult<Candle[]>> {
    const key = seriesKey(source, symbol, timeframe);
    return this.#withSeriesLock(key, async () => {
      const current = this.#entries.get(key);
      if (current !== undefined && current.requested >= limit) {
        const ageMs = Math.max(0, this.#clock.now() - current.fetchedAt);
        if (ageMs < policy.freshMs) {
          return { ok: true, value: newestCandles(current.candles, limit) };
        }
        if (ageMs < this.#maxPatchAgeMs) {
          const tailResult = await fetcher(this.#tailLimit);
          if (tailResult.ok) {
            const merged = patched(current.candles, tailResult.value);
            if (merged !== null) {
              return { ok: true, value: this.#store(key, current.requested, merged, limit) };
            }
          } else if (tailResult.error.kind === 'rate_limited') {
            // Asking again whole would only spend the limit that was just refused.
            return tailResult;
          }
          // Any other tail error or gap falls through to a whole fetch.
        }
      }

      const whole = await fetcher(limit);
      if (!whole.ok) return whole;
      return { ok: true, value: this.#store(key, limit, whole.value, limit) };
    });
  }

  clear(): void {
    this.#entries.clear();
  }

  forgetWhere(predicate: (key: string) => boolean): void {
    this.#entries.deleteWhere((key) => predicate(key));
  }

  #store(key: string, requested: number, candles: readonly Candle[], limit: number): Candle[] {
    const trimmed =
      candles.length > requested ? candles.slice(candles.length - requested) : [...candles];
    const shown = newestCandles(trimmed, limit);
    this.#entries.set(key, {
      fetchedAt: this.#clock.now(),
      requested,
      candles: trimmed,
    });
    return shown;
  }

  async #withSeriesLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.#locks.set(key, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.#locks.get(key) === tail) {
        this.#locks.delete(key);
      }
    }
  }
}
