// Three-tier candle service: in-memory LRU -> SQLite candle cache -> MarketProvider.
// Folds base candles into any supported timeframe (`@md/core/market`), refreshes stale tails
// (`TAIL_LIMIT`), deduplicates concurrent identical requests, and pages older history through
// `@md/core/market/history` (one page in flight per series, 15 s backoff, empty-page exhaustion,
// 100k-candle cap).
import {
  baseCount,
  bucketStartMs,
  type FoldPlan,
  foldWithPlan,
  isNativePlan,
  nextBucketStartMs,
} from '@md/core/market/bucket';
import {
  HISTORY_RETRY_AFTER_MS,
  INITIAL_OLDER_HISTORY,
  MAX_HISTORY_CANDLES,
  type OlderHistoryState,
  prependPage,
  stepOlderHistory,
} from '@md/core/market/history';
import { lineRefreshMs } from '@md/core/market/line';
import { supportsOlderHistory } from '@md/core/market/natives';
import { normalizeCandles } from '@md/core/market/normalize';
import { nominalMs, timeframeLabel } from '@md/core/market/timeframe';
import {
  type Candle,
  type EpochMs,
  SOURCE_DISPLAY_NAMES,
  type SourceId,
  type Timeframe,
  UNCONFIRMED_CLOSE_TIME,
} from '@md/protocol/base';
import {
  type CandlesPage,
  type CandlesQuery,
  DEFAULT_CANDLE_LIMIT,
  MAX_CANDLE_LIMIT,
} from '@md/protocol/market';
import {
  disabledError,
  type FetchOptions,
  type HistoryDepth,
  type MarketProvider,
  otherError,
  type ProviderError,
  type ProviderResult,
  unsupportedTimeframe,
} from '@md/providers/provider';
import type { Clock } from '../../contracts/clock.ts';
import type { Logger } from '../../contracts/logger.ts';
import type { CandleService } from '../../contracts/market.ts';
import type { Database } from '../../db/index.ts';
import {
  cachePolicy,
  LruCache,
  MAX_LRU_ENTRIES,
  MAX_PATCH_AGE_MS,
  patched,
  TAIL_LIMIT,
} from './lru.ts';
import {
  buildProviderMap,
  foldPlanFor,
  isPointLine,
  type ProviderSourceInput,
} from './providers.ts';
import { CandleSqliteStore, type SeriesMeta } from './schema.ts';

export type { ProviderSourceInput } from './providers.ts';

/** Default freshness window for exchanges when no source-specific policy overrides it (5 s). */
export const DEFAULT_EXCHANGE_FRESH_MS = 5_000;

/** Default number of newest base candles kept hot in each LRU entry. */
export const DEFAULT_MAX_LRU_CANDLES = MAX_CANDLE_LIMIT;

export interface CandleServiceLimits {
  /** Maximum base series held in the in-memory LRU. Default `MAX_LRU_ENTRIES` (64). */
  readonly maxLruEntries: number;
  /** Maximum newest base candles retained per LRU entry. Default `MAX_CANDLE_LIMIT` (5,000). */
  readonly maxLruCandles: number;
  /** Maximum base candles stored per series in SQLite. Default `MAX_HISTORY_CANDLES` (100,000). */
  readonly maxHistoryCandles: number;
  /** Base candles requested for a tail refresh. Default `TAIL_LIMIT` (4). */
  readonly tailLimit: number;
  /** Maximum age for tail patching before doing a whole refresh. Default `MAX_PATCH_AGE_MS` (600 s). */
  readonly maxPatchAgeMs: number;
  /** Backoff after a failed older-history page. Default `HISTORY_RETRY_AFTER_MS` (15 s). */
  readonly historyRetryAfterMs: number;
  /**
   * Freshness window in milliseconds (or resolver by source and base timeframe). Defaults to
   * DegenView's policy (CoinGecko 120 s, DexScreener 30 s) and `DEFAULT_EXCHANGE_FRESH_MS` (5 s)
   * for exchanges; a line of points (a prediction market) for its point spacing, at least a minute.
   */
  readonly freshMs?: number | ((source: SourceId, baseTf: Timeframe) => number);
}

export const DEFAULT_CANDLE_SERVICE_LIMITS: Readonly<CandleServiceLimits> = Object.freeze({
  maxLruEntries: MAX_LRU_ENTRIES,
  maxLruCandles: DEFAULT_MAX_LRU_CANDLES,
  maxHistoryCandles: MAX_HISTORY_CANDLES,
  tailLimit: TAIL_LIMIT,
  maxPatchAgeMs: MAX_PATCH_AGE_MS,
  historyRetryAfterMs: HISTORY_RETRY_AFTER_MS,
});

export interface CandleServiceOptions {
  readonly providers: ProviderSourceInput;
  readonly cache: Database;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly limits?: Partial<CandleServiceLimits>;
  readonly isEnabled?: (source: SourceId) => boolean;
  readonly onProviderOutcome?: (source: SourceId, error?: ProviderError) => void;
}

/** `CandleService` with cache-clearing controls for maintenance and tests. */
export interface ManagedCandleService extends CandleService {
  /**
   * The provider requests `query` would cost because no cache holds its series: 0 when memory or
   * SQLite holds the base series it folds from (or the query reaches no provider at all), else the
   * pages of a whole first fetch. Nothing is fetched or changed.
   */
  firstFetchCost(query: CandlesQuery): number;
  /** Empties the in-memory LRU without touching SQLite. */
  clearMemory(): void;
  /** Empties both the in-memory LRU and SQLite tables. */
  clear(): void;
}

interface LruSeriesEntry {
  readonly meta: SeriesMeta;
  /** Newest base candles kept hot in memory, ascending by open time. */
  readonly candles: readonly Candle[];
  /** Total base candles stored in SQLite for this series. */
  readonly totalCount: number;
  /** True when `candles` holds every row SQLite stores for this series. */
  readonly completeInMemory: boolean;
}

interface OlderPagingTracker {
  state: OlderHistoryState;
  lastError: ProviderError | null;
}

interface SharedFlight {
  readonly promise: Promise<ProviderResult<CandlesPage>>;
  readonly controller: AbortController;
  waiters: number;
}

function baseSeriesKey(source: SourceId, symbol: string, baseTf: Timeframe): string {
  return `${source}\u0000${symbol}\u0000${baseTf}`;
}

function requestDedupKey(
  source: SourceId,
  symbol: string,
  targetTf: Timeframe,
  limit: number,
  before: EpochMs | undefined,
  from: EpochMs | undefined,
  to: EpochMs | undefined,
): string {
  return `${source}\u0000${symbol}\u0000${targetTf}\u0000${limit}\u0000${before ?? ''}\u0000${from ?? ''}\u0000${to ?? ''}`;
}

function resolvePlan(provider: MarketProvider, target: Timeframe): ProviderResult<FoldPlan> {
  const plan = foldPlanFor(provider, target);
  return plan === null
    ? { ok: false, error: unsupportedTimeframe(provider.source, timeframeLabel(target)) }
    : { ok: true, value: plan };
}

/**
 * How long a series is served without a provider request: DegenView's per-source policy, and a
 * line of points for its point spacing, since each refresh downloads the whole line (R9).
 */
function defaultFreshMsFor(source: SourceId, baseTf: Timeframe): number {
  if (isPointLine(source)) return lineRefreshMs(baseTf);
  const dvPolicy = cachePolicy(source, baseTf);
  if (dvPolicy !== null && dvPolicy.freshMs > 0) {
    return dvPolicy.freshMs;
  }
  return DEFAULT_EXCHANGE_FRESH_MS;
}

function historyReachStartMs(history: HistoryDepth, baseTf: Timeframe, nowMs: EpochMs): EpochMs {
  switch (history.kind) {
    case 'unbounded':
      return 0;
    case 'duration':
      return Math.max(0, nowMs - history.ms);
    case 'candles':
      return Math.max(0, nowMs - history.count * nominalMs(baseTf));
  }
}

function canPageOlder(provider: MarketProvider, targetTf: Timeframe): boolean {
  return (
    provider.fetchCandlesRange !== undefined && supportsOlderHistory(provider.source, targetTf)
  );
}

/**
 * Sanitizes provider candles through `@md/core/market/normalize` and guarantees `CandlesPage`
 * invariants: `closeTime >= openTime`, and only the newest bar may carry `UNCONFIRMED_CLOSE_TIME`.
 */
function sanitizeBaseCandles(raw: readonly Candle[], baseTf: Timeframe): Candle[] {
  const normalized = normalizeCandles(raw);
  const lastIndex = normalized.length - 1;
  return normalized.map((candle, index) => {
    let closeTime = candle.closeTime;
    if (closeTime === UNCONFIRMED_CLOSE_TIME && index !== lastIndex) {
      closeTime = nextBucketStartMs(baseTf, candle.openTime) - 1;
    }
    if (closeTime < candle.openTime) {
      closeTime = Math.max(candle.openTime, nextBucketStartMs(baseTf, candle.openTime) - 1);
    }
    return closeTime === candle.closeTime ? candle : { ...candle, closeTime };
  });
}

function buildPage(candles: readonly Candle[], historyExhausted: boolean): CandlesPage {
  const first = candles[0];
  return first === undefined
    ? { candles: [], historyExhausted }
    : {
        candles: candles.map((candle) => ({ ...candle })),
        historyExhausted,
        oldestCompleteOpenTime: first.openTime,
      };
}

function awaitWithCallerSignal(
  flight: SharedFlight,
  signal: AbortSignal | undefined,
): Promise<ProviderResult<CandlesPage>> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason);
  }
  flight.waiters += 1;
  if (signal === undefined) {
    return flight.promise.finally(() => {
      flight.waiters = Math.max(0, flight.waiters - 1);
    });
  }
  return new Promise<ProviderResult<CandlesPage>>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      flight.waiters = Math.max(0, flight.waiters - 1);
      if (flight.waiters === 0) {
        flight.controller.abort(signal.reason);
      }
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    flight.promise.then(
      (result) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        flight.waiters = Math.max(0, flight.waiters - 1);
        resolve(result);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        flight.waiters = Math.max(0, flight.waiters - 1);
        reject(error);
      },
    );
  });
}

/**
 * Creates the server's `CandleService` over a provider map, SQLite cache (`openCandleCache`),
 * injected `Clock`, `Logger`, and optional `CandleServiceLimits`.
 */
export function createCandleService(options: CandleServiceOptions): ManagedCandleService {
  const providers = buildProviderMap(options.providers);
  const store = new CandleSqliteStore(options.cache);
  const clock = options.clock;
  const log = options.logger.child({ module: 'candle-service' });
  const limits: CandleServiceLimits = {
    ...DEFAULT_CANDLE_SERVICE_LIMITS,
    ...options.limits,
  };

  const lru = new LruCache<string, LruSeriesEntry>(limits.maxLruEntries);
  const flights = new Map<string, SharedFlight>();
  const seriesLocks = new Map<string, Promise<void>>();
  const olderTrackers = new Map<string, OlderPagingTracker>();

  function freshMsFor(source: SourceId, baseTf: Timeframe): number {
    if (typeof limits.freshMs === 'number') return Math.max(0, limits.freshMs);
    if (typeof limits.freshMs === 'function') return Math.max(0, limits.freshMs(source, baseTf));
    return defaultFreshMsFor(source, baseTf);
  }

  function getTracker(key: string, meta: SeriesMeta | undefined): OlderPagingTracker {
    let tracker = olderTrackers.get(key);
    if (tracker === undefined) {
      tracker = {
        state: {
          ...INITIAL_OLDER_HISTORY,
          exhausted: meta?.historyExhausted ?? false,
        },
        lastError: null,
      };
      olderTrackers.set(key, tracker);
    } else if (meta?.historyExhausted && !tracker.state.exhausted) {
      tracker.state = { ...tracker.state, exhausted: true };
    }
    return tracker;
  }

  function updateLruFromStore(
    key: string,
    source: SourceId,
    symbol: string,
    baseTf: Timeframe,
    meta: SeriesMeta,
  ): LruSeriesEntry {
    const totalCount = store.countSeries(source, symbol, baseTf);
    const keep = Math.min(totalCount, limits.maxLruCandles);
    const candles = keep > 0 ? store.getNewest(source, symbol, baseTf, keep) : [];
    const entry: LruSeriesEntry = {
      meta,
      candles,
      totalCount,
      completeInMemory: candles.length >= totalCount,
    };
    lru.set(key, entry);
    return entry;
  }

  /** Reads Tier 1 (LRU), falling through to Tier 2 (SQLite) and warming the LRU on hit. */
  function readHotEntry(
    key: string,
    source: SourceId,
    symbol: string,
    baseTf: Timeframe,
  ): LruSeriesEntry | undefined {
    const mem = lru.get(key);
    if (mem !== undefined) return mem;
    const meta = store.getSeriesMeta(source, symbol, baseTf);
    if (meta === undefined) return undefined;
    return updateLruFromStore(key, source, symbol, baseTf, meta);
  }

  /** Reads newest `count` base candles from Tier 1 (LRU) when covered, else Tier 2 (SQLite). */
  function readNewestBase(
    entry: LruSeriesEntry,
    count: number,
  ): { readonly candles: readonly Candle[]; readonly hasOlder: boolean } {
    if (entry.completeInMemory || entry.candles.length >= count) {
      const slice =
        entry.candles.length > count
          ? entry.candles.slice(entry.candles.length - count)
          : entry.candles;
      const firstOpen = slice[0]?.openTime;
      const hasOlder =
        firstOpen !== undefined && (slice.length < entry.candles.length || !entry.completeInMemory);
      return { candles: slice, hasOlder };
    }
    const { source, symbol, baseTf } = entry.meta;
    const candles = store.getNewest(source, symbol, baseTf, count);
    const firstOpen = candles[0]?.openTime;
    const hasOlder =
      firstOpen !== undefined && store.hasOlderThan(source, symbol, baseTf, firstOpen);
    return { candles, hasOlder };
  }

  /** Reads newest `count` base candles strictly before `beforeMs` from Tier 1 or Tier 2. */
  function readBeforeBase(
    entry: LruSeriesEntry,
    beforeMs: EpochMs,
    count: number,
  ): { readonly candles: readonly Candle[]; readonly hasOlder: boolean } {
    const firstMem = entry.candles[0]?.openTime;
    // Serve from LRU when all candles are in memory, or when the requested window starts inside LRU.
    if (entry.completeInMemory || (firstMem !== undefined && firstMem < beforeMs)) {
      const filtered = entry.candles.filter((candle) => candle.openTime < beforeMs);
      if (entry.completeInMemory || filtered.length >= count) {
        const slice = filtered.length > count ? filtered.slice(filtered.length - count) : filtered;
        const firstOpen = slice[0]?.openTime;
        const hasOlder =
          firstOpen !== undefined && (slice.length < filtered.length || !entry.completeInMemory);
        return { candles: slice, hasOlder };
      }
    }
    const { source, symbol, baseTf } = entry.meta;
    const candles = store.getBefore(source, symbol, baseTf, beforeMs, count);
    const firstOpen = candles[0]?.openTime;
    const hasOlder =
      firstOpen !== undefined && store.hasOlderThan(source, symbol, baseTf, firstOpen);
    return { candles, hasOlder };
  }

  /** Reads newest `count` base candles in `[fromMs, toMs)` from Tier 1 or Tier 2. */
  function readRangeBase(
    entry: LruSeriesEntry,
    fromMs: EpochMs,
    toMs: EpochMs,
    count: number,
  ): { readonly candles: readonly Candle[]; readonly hasOlder: boolean } {
    const firstMem = entry.candles[0]?.openTime;
    if (entry.completeInMemory || (firstMem !== undefined && firstMem <= fromMs)) {
      const inRange = entry.candles.filter(
        (candle) => candle.openTime >= fromMs && candle.openTime < toMs,
      );
      const slice = inRange.length > count ? inRange.slice(inRange.length - count) : inRange;
      const firstOpen = slice[0]?.openTime;
      const hasOlder =
        firstOpen !== undefined &&
        (firstOpen > (entry.candles[0]?.openTime ?? firstOpen) || !entry.completeInMemory);
      return { candles: slice, hasOlder };
    }
    const { source, symbol, baseTf } = entry.meta;
    const candles = store.getRange(source, symbol, baseTf, fromMs, toMs, count);
    const firstOpen = candles[0]?.openTime;
    const hasOlder =
      firstOpen !== undefined && store.hasOlderThan(source, symbol, baseTf, firstOpen);
    return { candles, hasOlder };
  }

  function shapeTargetPage(
    plan: FoldPlan,
    baseCandles: readonly Candle[],
    limit: number,
    options: {
      readonly hasOlderCached: boolean;
      readonly seriesExhausted: boolean;
      readonly reachedCap: boolean;
      readonly olderSupported: boolean;
      readonly minOpenTime?: EpochMs;
      readonly maxOpenTimeExclusive?: EpochMs;
    },
  ): CandlesPage {
    // A fold's first bucket is truncated unless it starts at the exhausted origin of history.
    const atOrigin = !options.hasOlderCached && options.seriesExhausted;
    let folded = foldWithPlan(plan, baseCandles, !atOrigin);
    if (options.minOpenTime !== undefined) {
      const min = options.minOpenTime;
      folded = folded.filter((candle) => candle.openTime >= min);
    }
    if (options.maxOpenTimeExclusive !== undefined) {
      const max = options.maxOpenTimeExclusive;
      folded = folded.filter((candle) => candle.openTime < max);
    }
    const trimmed = folded.length > limit ? folded.slice(folded.length - limit) : folded;
    const droppedOlderFolded = trimmed.length < folded.length;
    const moreCachedBehind = options.hasOlderCached || droppedOlderFolded;
    const historyExhausted =
      !options.olderSupported ||
      (!moreCachedBehind && (options.seriesExhausted || options.reachedCap));
    return buildPage(trimmed, historyExhausted);
  }

  async function withSeriesLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = seriesLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    seriesLocks.set(key, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (seriesLocks.get(key) === tail) {
        seriesLocks.delete(key);
      }
    }
  }

  function isExhaustedByProviderReach(
    provider: MarketProvider,
    totalStored: number,
    oldestOpenTime: EpochMs | null,
    nowMs: EpochMs,
  ): boolean {
    if (provider.fetchCandlesRange === undefined) return true;
    const { history } = provider.limits;
    if (history.kind === 'candles') {
      return totalStored >= history.count;
    }
    if (history.kind === 'duration' && oldestOpenTime !== null) {
      return oldestOpenTime <= Math.max(0, nowMs - history.ms);
    }
    return false;
  }

  async function handleNewest(
    provider: MarketProvider,
    symbol: string,
    plan: FoldPlan,
    limit: number,
    fetchOptions: FetchOptions,
  ): Promise<ProviderResult<CandlesPage>> {
    const key = baseSeriesKey(provider.source, symbol, plan.base);
    const wantBase = Math.min(baseCount(plan, limit), limits.maxHistoryCandles);
    const olderSupported = canPageOlder(provider, plan.target);

    return withSeriesLock(key, async () => {
      const nowMs = clock.now();
      const freshMs = freshMsFor(provider.source, plan.base);
      const hot = readHotEntry(key, provider.source, symbol, plan.base);

      if (hot !== undefined) {
        const hasEnough =
          hot.totalCount >= wantBase ||
          hot.meta.requestedCount >= wantBase ||
          hot.meta.historyExhausted;
        const ageMs = Math.max(0, nowMs - hot.meta.lastRefreshAt);

        if (hasEnough && ageMs < freshMs) {
          const { candles, hasOlder } = readNewestBase(hot, wantBase);
          return {
            ok: true,
            value: shapeTargetPage(plan, candles, limit, {
              hasOlderCached: hasOlder,
              seriesExhausted: hot.meta.historyExhausted,
              reachedCap: hot.totalCount >= limits.maxHistoryCandles,
              olderSupported,
            }),
          };
        }

        // Stale but young enough to patch by its tail (`TAIL_LIMIT`).
        if (hasEnough && ageMs < limits.maxPatchAgeMs && hot.candles.length > 0) {
          const tailResult = await provider.fetchCandles(
            { symbol, timeframe: plan.base, limit: limits.tailLimit },
            fetchOptions,
          );
          if (tailResult.ok) {
            const normalizedTail = sanitizeBaseCandles(tailResult.value, plan.base);
            const merged = patched(hot.candles, normalizedTail);
            if (merged !== null) {
              const refreshNow = clock.now();
              const updatedMeta = store.upsertCandles(
                provider.source,
                symbol,
                plan.base,
                normalizedTail,
                {
                  lastRefreshAt: refreshNow,
                  requestedCount: Math.max(hot.meta.requestedCount, wantBase),
                },
                limits.maxHistoryCandles,
              );
              const refreshed = updateLruFromStore(
                key,
                provider.source,
                symbol,
                plan.base,
                updatedMeta,
              );
              const { candles, hasOlder } = readNewestBase(refreshed, wantBase);
              return {
                ok: true,
                value: shapeTargetPage(plan, candles, limit, {
                  hasOlderCached: hasOlder,
                  seriesExhausted: refreshed.meta.historyExhausted,
                  reachedCap: refreshed.totalCount >= limits.maxHistoryCandles,
                  olderSupported,
                }),
              };
            }
          } else if (tailResult.error.kind === 'rate_limited') {
            // Do not spend a whole fetch after a rate limit.
            return tailResult;
          }
          // Gap or non-rate-limit tail failure falls back to a whole fetch below.
        }
      }

      // Whole fetch from Tier 3 (provider).
      const fetched = await provider.fetchCandles(
        { symbol, timeframe: plan.base, limit: wantBase },
        fetchOptions,
      );
      if (!fetched.ok) return fetched;

      const refreshNow = clock.now();
      const baseCandles = sanitizeBaseCandles(fetched.value, plan.base);
      const existingNewest = hot?.meta.newestOpenTime ?? null;
      const fetchedFirst = baseCandles[0]?.openTime ?? null;
      const disjoint =
        existingNewest !== null && fetchedFirst !== null && fetchedFirst > existingNewest;

      const exhaustedFromFetch =
        !olderSupported ||
        baseCandles.length === 0 ||
        isExhaustedByProviderReach(
          provider,
          disjoint ? baseCandles.length : Math.max(hot?.totalCount ?? 0, baseCandles.length),
          baseCandles[0]?.openTime ?? null,
          refreshNow,
        );

      const updatedMeta = disjoint
        ? store.replaceSeries(
            provider.source,
            symbol,
            plan.base,
            baseCandles,
            {
              lastRefreshAt: refreshNow,
              historyExhausted: exhaustedFromFetch,
              requestedCount: wantBase,
            },
            limits.maxHistoryCandles,
          )
        : store.upsertCandles(
            provider.source,
            symbol,
            plan.base,
            baseCandles,
            {
              lastRefreshAt: refreshNow,
              historyExhausted: (hot?.meta.historyExhausted ?? false) || exhaustedFromFetch,
              requestedCount: wantBase,
            },
            limits.maxHistoryCandles,
          );

      if (disjoint) {
        olderTrackers.delete(key);
      } else if (updatedMeta.historyExhausted) {
        getTracker(key, updatedMeta);
      }

      const refreshed = updateLruFromStore(key, provider.source, symbol, plan.base, updatedMeta);
      const { candles, hasOlder } = readNewestBase(refreshed, wantBase);
      return {
        ok: true,
        value: shapeTargetPage(plan, candles, limit, {
          hasOlderCached: hasOlder,
          seriesExhausted: refreshed.meta.historyExhausted,
          reachedCap: refreshed.totalCount >= limits.maxHistoryCandles,
          olderSupported,
        }),
      };
    });
  }

  async function handleBefore(
    provider: MarketProvider,
    symbol: string,
    plan: FoldPlan,
    beforeMs: EpochMs,
    limit: number,
    fetchOptions: FetchOptions,
  ): Promise<ProviderResult<CandlesPage>> {
    const key = baseSeriesKey(provider.source, symbol, plan.base);
    const wantBase = Math.min(baseCount(plan, limit), limits.maxHistoryCandles);
    const olderSupported = canPageOlder(provider, plan.target);

    return withSeriesLock(key, async () => {
      const nowMs = clock.now();
      let hot = readHotEntry(key, provider.source, symbol, plan.base);

      // Tier 1 + Tier 2 check: can the cache already answer `beforeMs`?
      if (hot !== undefined) {
        const cached = readBeforeBase(hot, beforeMs, wantBase);
        const satisfiedByCache =
          cached.candles.length >= wantBase || hot.meta.historyExhausted || !olderSupported;
        if (satisfiedByCache) {
          return {
            ok: true,
            value: shapeTargetPage(plan, cached.candles, limit, {
              hasOlderCached: cached.hasOlder,
              seriesExhausted: hot.meta.historyExhausted,
              reachedCap: hot.totalCount >= limits.maxHistoryCandles,
              olderSupported,
              maxOpenTimeExclusive: beforeMs,
            }),
          };
        }
      }

      // Provider cannot serve older history at all.
      if (!olderSupported || provider.fetchCandlesRange === undefined) {
        const exhaustedMeta = store.markHistoryExhausted(provider.source, symbol, plan.base, nowMs);
        hot = updateLruFromStore(key, provider.source, symbol, plan.base, exhaustedMeta);
        const cached = readBeforeBase(hot, beforeMs, wantBase);
        return {
          ok: true,
          value: shapeTargetPage(plan, cached.candles, limit, {
            hasOlderCached: cached.hasOlder,
            seriesExhausted: true,
            reachedCap: hot.totalCount >= limits.maxHistoryCandles,
            olderSupported: false,
            maxOpenTimeExclusive: beforeMs,
          }),
        };
      }

      // Check provider's configured history depth reach (`ProviderLimits.history`).
      const reachStartMs = historyReachStartMs(provider.limits.history, plan.base, nowMs);
      const heldTotal = hot?.totalCount ?? 0;
      const existingBefore =
        hot !== undefined
          ? readBeforeBase(hot, beforeMs, wantBase)
          : { candles: [], hasOlder: false };
      const oldestCached = hot?.meta.oldestCompleteOpenTime ?? null;
      const fetchEndMs =
        oldestCached !== null && oldestCached < beforeMs && existingBefore.candles.length > 0
          ? oldestCached
          : beforeMs;

      const pastProviderReach =
        fetchEndMs <= reachStartMs ||
        (provider.limits.history.kind === 'candles' && heldTotal >= provider.limits.history.count);

      if (pastProviderReach) {
        const exhaustedMeta = store.markHistoryExhausted(provider.source, symbol, plan.base, nowMs);
        hot = updateLruFromStore(key, provider.source, symbol, plan.base, exhaustedMeta);
        getTracker(key, exhaustedMeta);
        const cached = readBeforeBase(hot, beforeMs, wantBase);
        return {
          ok: true,
          value: shapeTargetPage(plan, cached.candles, limit, {
            hasOlderCached: cached.hasOlder,
            seriesExhausted: true,
            reachedCap: hot.totalCount >= limits.maxHistoryCandles,
            olderSupported: true,
            maxOpenTimeExclusive: beforeMs,
          }),
        };
      }

      // Drive `@md/core/market/history`'s paging state machine: 15 s backoff, 100k cap, one in flight.
      const tracker = getTracker(key, hot?.meta);
      if (heldTotal >= limits.maxHistoryCandles) {
        return {
          ok: true,
          value: shapeTargetPage(plan, existingBefore.candles, limit, {
            hasOlderCached: existingBefore.hasOlder,
            seriesExhausted: hot?.meta.historyExhausted ?? false,
            reachedCap: true,
            olderSupported: true,
            maxOpenTimeExclusive: beforeMs,
          }),
        };
      }

      // Map the configurable cap onto `MAX_HISTORY_CANDLES` so `stepOlderHistory` enforces it too.
      const effectiveHeld =
        limits.maxHistoryCandles === MAX_HISTORY_CANDLES
          ? heldTotal
          : Math.min(
              MAX_HISTORY_CANDLES,
              heldTotal >= limits.maxHistoryCandles ? MAX_HISTORY_CANDLES : heldTotal,
            );
      const tick = stepOlderHistory(tracker.state, {
        type: 'tick',
        nowMs,
        context: {
          supported: true,
          nearOldest: true,
          heldCount: effectiveHeld,
          oldestOpenTime: fetchEndMs,
          prefetchFirst: false,
        },
      });
      tracker.state = tick.state;

      if (tick.request === null) {
        // Still inside the 15 s backoff after a failure.
        if (tracker.state.retryAtMs !== null && nowMs < tracker.state.retryAtMs) {
          const remainingMs = Math.max(0, tracker.state.retryAtMs - nowMs);
          if (tracker.lastError !== null) {
            if (tracker.lastError.kind === 'rate_limited') {
              return {
                ok: false,
                error: { ...tracker.lastError, retryAfterMs: remainingMs },
              };
            }
            return { ok: false, error: tracker.lastError };
          }
          return {
            ok: false,
            error: otherError(
              provider.source,
              `Waiting ${Math.ceil(remainingMs / 1000)}s before retrying older history`,
            ),
          };
        }
        return {
          ok: true,
          value: shapeTargetPage(plan, existingBefore.candles, limit, {
            hasOlderCached: existingBefore.hasOlder,
            seriesExhausted: tracker.state.exhausted,
            reachedCap: heldTotal >= limits.maxHistoryCandles,
            olderSupported: true,
            maxOpenTimeExclusive: beforeMs,
          }),
        };
      }

      const remainingCap = Math.max(1, limits.maxHistoryCandles - heldTotal);
      const missingCount = Math.max(1, wantBase - existingBefore.candles.length);
      const fetchMax = Math.min(missingCount, remainingCap);

      let rangeResult: ProviderResult<Candle[]>;
      try {
        rangeResult = await provider.fetchCandlesRange(
          {
            symbol,
            timeframe: plan.base,
            startMs: reachStartMs,
            endMs: fetchEndMs,
            max: fetchMax,
          },
          fetchOptions,
        );
      } catch (error) {
        // Aborted or unexpected throw: abandon in-flight slot so later callers are not wedged.
        tracker.state = stepOlderHistory(tracker.state, { type: 'abandoned' }).state;
        throw error;
      }

      if (!rangeResult.ok) {
        const failedAt = clock.now();
        const failedStep = stepOlderHistory(tracker.state, { type: 'failed', nowMs: failedAt });
        // Honor a custom backoff override if configured via `limits.historyRetryAfterMs`.
        const backoffMs =
          limits.historyRetryAfterMs !== HISTORY_RETRY_AFTER_MS
            ? limits.historyRetryAfterMs
            : HISTORY_RETRY_AFTER_MS;
        tracker.state = {
          ...failedStep.state,
          retryAtMs: failedAt + backoffMs,
        };
        tracker.lastError = rangeResult.error;
        log.warn(
          {
            source: provider.source,
            symbol,
            baseTf: plan.base,
            kind: rangeResult.error.kind,
            retryAtMs: tracker.state.retryAtMs,
          },
          'Older history page failed; backing off',
        );
        return rangeResult;
      }

      const normalized = sanitizeBaseCandles(rangeResult.value, plan.base).filter(
        (candle) => candle.openTime >= reachStartMs && candle.openTime < fetchEndMs,
      );

      // Compute how many strictly older candles arrived using `@md/core/market/history`'s `prependPage`.
      const anchor =
        oldestCached !== null
          ? [
              {
                openTime: oldestCached,
                closeTime: oldestCached,
                open: 0,
                high: 0,
                low: 0,
                close: 0,
                volume: 0,
              },
            ]
          : [];
      const prepended =
        anchor.length > 0
          ? prependPage(anchor, normalized)
          : { candles: normalized, added: normalized.length };
      const added = prepended.added;

      const arrivedAt = clock.now();
      const newTotal = Math.min(limits.maxHistoryCandles, heldTotal + added);
      const newOldest = normalized[0]?.openTime ?? oldestCached;
      const reachedLimit = isExhaustedByProviderReach(provider, newTotal, newOldest, arrivedAt);

      const arrivedStep = stepOlderHistory(tracker.state, {
        type: 'arrived',
        added,
        historyExhausted: reachedLimit,
      });
      tracker.state = arrivedStep.state;
      tracker.lastError = null;

      const updatedMeta =
        normalized.length > 0
          ? store.upsertCandles(
              provider.source,
              symbol,
              plan.base,
              normalized,
              {
                historyExhausted: tracker.state.exhausted,
                ...(hot === undefined ? { lastRefreshAt: 0 } : {}),
              },
              limits.maxHistoryCandles,
            )
          : store.markHistoryExhausted(provider.source, symbol, plan.base, arrivedAt);

      hot = updateLruFromStore(key, provider.source, symbol, plan.base, updatedMeta);
      const combined = readBeforeBase(hot, beforeMs, wantBase);

      return {
        ok: true,
        value: shapeTargetPage(plan, combined.candles, limit, {
          hasOlderCached: combined.hasOlder,
          seriesExhausted: hot.meta.historyExhausted,
          reachedCap: hot.totalCount >= limits.maxHistoryCandles,
          olderSupported: true,
          maxOpenTimeExclusive: beforeMs,
        }),
      };
    });
  }

  async function handleRange(
    provider: MarketProvider,
    symbol: string,
    plan: FoldPlan,
    fromMs: EpochMs,
    toMs: EpochMs,
    limit: number,
    fetchOptions: FetchOptions,
  ): Promise<ProviderResult<CandlesPage>> {
    const key = baseSeriesKey(provider.source, symbol, plan.base);
    const wantBase = Math.min(baseCount(plan, limit), limits.maxHistoryCandles);
    const olderSupported = canPageOlder(provider, plan.target);

    return withSeriesLock(key, async () => {
      const nowMs = clock.now();
      const freshMs = freshMsFor(provider.source, plan.base);
      const hot = readHotEntry(key, provider.source, symbol, plan.base);

      if (hot !== undefined) {
        const leftCovered =
          hot.meta.historyExhausted ||
          (hot.meta.oldestCompleteOpenTime !== null && hot.meta.oldestCompleteOpenTime <= fromMs);
        const ageMs = Math.max(0, nowMs - hot.meta.lastRefreshAt);
        const rightCovered =
          (hot.meta.newestOpenTime !== null && toMs <= hot.meta.newestOpenTime) ||
          (ageMs < freshMs && hot.meta.lastRefreshAt > 0);
        if (leftCovered && rightCovered) {
          const cached = readRangeBase(hot, fromMs, toMs, wantBase);
          return {
            ok: true,
            value: shapeTargetPage(plan, cached.candles, limit, {
              hasOlderCached: cached.hasOlder,
              seriesExhausted: hot.meta.historyExhausted,
              reachedCap: hot.totalCount >= limits.maxHistoryCandles,
              olderSupported,
              minOpenTime: fromMs,
              maxOpenTimeExclusive: toMs,
            }),
          };
        }
      }

      // Provider without range support falls back to newest candles filtered to `[fromMs, toMs)`.
      if (provider.fetchCandlesRange === undefined) {
        const fetched = await provider.fetchCandles(
          { symbol, timeframe: plan.base, limit: wantBase },
          fetchOptions,
        );
        if (!fetched.ok) return fetched;
        const baseCandles = sanitizeBaseCandles(fetched.value, plan.base);
        const updatedMeta = store.upsertCandles(
          provider.source,
          symbol,
          plan.base,
          baseCandles,
          { lastRefreshAt: clock.now(), historyExhausted: true, requestedCount: wantBase },
          limits.maxHistoryCandles,
        );
        const refreshed = updateLruFromStore(key, provider.source, symbol, plan.base, updatedMeta);
        const cached = readRangeBase(refreshed, fromMs, toMs, wantBase);
        return {
          ok: true,
          value: shapeTargetPage(plan, cached.candles, limit, {
            hasOlderCached: cached.hasOlder,
            seriesExhausted: true,
            reachedCap: refreshed.totalCount >= limits.maxHistoryCandles,
            olderSupported: false,
            minOpenTime: fromMs,
            maxOpenTimeExclusive: toMs,
          }),
        };
      }

      const fetched = await provider.fetchCandlesRange(
        { symbol, timeframe: plan.base, startMs: fromMs, endMs: toMs, max: wantBase },
        fetchOptions,
      );
      if (!fetched.ok) return fetched;

      const baseCandles = sanitizeBaseCandles(fetched.value, plan.base).filter(
        (candle) => candle.openTime >= fromMs && candle.openTime < toMs,
      );

      // Persist range candles only when cache is empty or contiguous/overlapping with existing rows,
      // so ad-hoc distant range queries never create a hidden gap inside the cached series.
      const stepMs = nominalMs(plan.base);
      const firstFetched = baseCandles[0]?.openTime;
      const lastFetched = baseCandles.at(-1)?.openTime;
      const canMergeIntoCache =
        baseCandles.length > 0 &&
        firstFetched !== undefined &&
        lastFetched !== undefined &&
        (hot === undefined ||
          hot.meta.oldestCompleteOpenTime === null ||
          hot.meta.newestOpenTime === null ||
          (lastFetched >= hot.meta.oldestCompleteOpenTime - stepMs &&
            firstFetched <= hot.meta.newestOpenTime + stepMs));

      if (canMergeIntoCache) {
        const updatedMeta = store.upsertCandles(
          provider.source,
          symbol,
          plan.base,
          baseCandles,
          hot === undefined ? { lastRefreshAt: toMs >= nowMs ? clock.now() : 0 } : {},
          limits.maxHistoryCandles,
        );
        updateLruFromStore(key, provider.source, symbol, plan.base, updatedMeta);
      }

      const beginsAtWindow =
        firstFetched !== undefined &&
        !isNativePlan(plan) &&
        fromMs > bucketStartMs(plan.target, firstFetched);
      const truncated = baseCandles.length >= wantBase || beginsAtWindow;
      let folded = foldWithPlan(plan, baseCandles, truncated);
      folded = folded.filter((candle) => candle.openTime >= fromMs && candle.openTime < toMs);
      const trimmed = folded.length > limit ? folded.slice(folded.length - limit) : folded;
      const reachedStart =
        !olderSupported ||
        baseCandles.length === 0 ||
        fromMs <= historyReachStartMs(provider.limits.history, plan.base, nowMs);

      return {
        ok: true,
        value: buildPage(trimmed, reachedStart),
      };
    });
  }

  return {
    async candles(
      query: CandlesQuery,
      fetchOptions: FetchOptions,
    ): Promise<ProviderResult<CandlesPage>> {
      if (fetchOptions.signal?.aborted) {
        throw fetchOptions.signal.reason;
      }

      if (options.isEnabled !== undefined && !options.isEnabled(query.source)) {
        return { ok: false, error: disabledError(query.source) };
      }

      const provider = providers.get(query.source);
      if (provider === undefined) {
        return {
          ok: false,
          error: otherError(
            query.source,
            `No provider is registered for ${SOURCE_DISPLAY_NAMES[query.source]}`,
          ),
        };
      }

      const planned = resolvePlan(provider, query.timeframe);
      if (!planned.ok) return planned;

      const plan = planned.value;
      const symbol = query.symbol.trim();
      const limit = Math.max(1, Math.min(query.limit ?? DEFAULT_CANDLE_LIMIT, MAX_CANDLE_LIMIT));
      const dedupKey = requestDedupKey(
        provider.source,
        symbol,
        plan.target,
        limit,
        query.before,
        query.from,
        query.to,
      );

      let flight = flights.get(dedupKey);
      if (flight === undefined) {
        const controller = new AbortController();
        const sharedOptions: FetchOptions = {
          lane: fetchOptions.lane,
          signal: controller.signal,
        };
        const run = async (): Promise<ProviderResult<CandlesPage>> => {
          const outcome =
            query.before !== undefined
              ? await handleBefore(provider, symbol, plan, query.before, limit, sharedOptions)
              : query.from !== undefined && query.to !== undefined
                ? await handleRange(
                    provider,
                    symbol,
                    plan,
                    query.from,
                    query.to,
                    limit,
                    sharedOptions,
                  )
                : await handleNewest(provider, symbol, plan, limit, sharedOptions);
          options.onProviderOutcome?.(provider.source, outcome.ok ? undefined : outcome.error);
          return outcome;
        };
        const promise = run().finally(() => {
          if (flights.get(dedupKey) === flight) {
            flights.delete(dedupKey);
          }
        });
        // Prevent unhandled rejection when all callers abort and detach from the shared flight.
        promise.catch(() => {});
        flight = { promise, controller, waiters: 0 };
        flights.set(dedupKey, flight);
      }

      return awaitWithCallerSignal(flight, fetchOptions.signal);
    },

    firstFetchCost(query: CandlesQuery): number {
      const provider = providers.get(query.source);
      if (provider === undefined || options.isEnabled?.(query.source) === false) return 0;
      const planned = resolvePlan(provider, query.timeframe);
      if (!planned.ok) return 0;
      const plan = planned.value;
      const symbol = query.symbol.trim();
      const key = baseSeriesKey(provider.source, symbol, plan.base);
      if (lru.peek(key) !== undefined) return 0;
      if (store.getSeriesMeta(provider.source, symbol, plan.base) !== undefined) return 0;
      const limit = Math.max(1, Math.min(query.limit ?? DEFAULT_CANDLE_LIMIT, MAX_CANDLE_LIMIT));
      const wantBase = Math.min(baseCount(plan, limit), limits.maxHistoryCandles);
      const pages = Math.ceil(wantBase / Math.max(1, provider.limits.pageSize));
      return Math.max(1, Math.min(provider.limits.maxPages, pages));
    },

    clearMemory(): void {
      lru.clear();
      olderTrackers.clear();
    },

    clear(): void {
      lru.clear();
      olderTrackers.clear();
      store.clear();
    },
  };
}
