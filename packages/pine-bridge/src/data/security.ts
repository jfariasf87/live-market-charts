// Ported from DegenView src/host/pine/mod.rs (GPL-3.0-only).
// Real `SecurityDataSource` for the Pine bridge: resolves `SLUG:SYMBOL` (bare symbols default to
// Binance), fetches intrabar ranges folded from `INTRABAR_BASES` (capped at 60,000 base candles,
// page by page within the fetcher's page limit) with fallback to clamped `500..1000` latest-bar
// fetches, and caches series for 30 s. With a live feed of bars (`LiveBars`), a series of another
// market follows its live bars while a script reads it instead of going 30 s stale, its older bars
// as fetched (the second charts review's R15).
import { foldBase, foldCandles } from '@md/core/market/bucket';
import { sourceFromWatchlistSlug } from '@md/core/market/instrument';
import { nominalMs, parseTimeframe } from '@md/core/market/timeframe';
import {
  BAR_STRIDE,
  type Candle,
  type EpochMs,
  type MarketRef,
  type SourceId,
  type Timeframe,
} from '@md/protocol/base';
import type { ChartSpan, SecurityDataSource, SecurityRequest } from '@md/protocol/pine';

/** Cache TTL so repeated runs do not re-fetch a foreign symbol on every bar (~30 s). */
export const SECURITY_CACHE_TTL_MS = 30_000;

/** Maximum base candles fetched for one intrabar series (`pine::runtime::support::MAX_INTRABAR_CANDLES`). */
export const MAX_INTRABAR_CANDLES = 60_000;

/**
 * The candle sizes intrabar series are built from: a `request.security_lower_tf` series is folded
 * from the coarsest of these that nests in its target length (12m from 1m, 4h from 1h).
 */
export const INTRABAR_BASES: readonly Timeframe[] = Object.freeze([
  '1D',
  '1h',
  '30m',
  '15m',
  '5m',
  '1m',
]);

/** Default bar count when no chart span is provided (`candles`). */
export const DEFAULT_SECURITY_LIMIT = 500;

/** Lower bound of `clamp(500..=1000)` when sizing a series over a chart span. */
export const MIN_SECURITY_LIMIT = 500;

/** Upper bound of `clamp(500..=1000)` when sizing a series over a chart span. */
export const MAX_SECURITY_LIMIT = 1_000;

/** Lookback margin added on top of the bars covering the chart's span. */
export const SECURITY_LOOKBACK_BARS = 300;

/** Default cap on live entries held in the security TTL cache. */
const DEFAULT_MAX_CACHE_ENTRIES = 512;

/** A series no script read for this long stops following its live bars (5 minutes). */
export const LIVE_SECURITY_IDLE_MS = 300_000;

/** What a market's live bars tell the series that follows them. */
export interface LiveBarHandlers {
  /** The forming bar each time it changes, and the next when it opens. */
  bar(candle: Candle): void;
  /** Bars were missed: the series is fetched again on its next read. */
  reset(): void;
  /** The bars stopped coming: the series goes stale again, and is fetched as without them. */
  end(): void;
}

/**
 * Follows `market`'s live bars at `timeframe` (the page's socket); the function returned stops.
 * `null` when there is nothing to follow them with: the series goes stale as without live bars.
 */
export type LiveBars = (
  market: MarketRef,
  timeframe: Timeframe,
  handlers: LiveBarHandlers,
) => (() => void) | null;

/** Arguments for fetching the newest `limit` candles of a market. */
export interface LatestCandlesRequest {
  readonly source: SourceId;
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly limit: number;
}

/** Arguments for fetching candles inside `[startMs, endMs)`, keeping at most `limit` newest. */
export interface RangeCandlesRequest {
  readonly source: SourceId;
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly startMs: EpochMs;
  readonly endMs: EpochMs;
  readonly limit: number;
}

/**
 * Injected market-data backend for `createSecurityDataSource`: implemented over `CandleService` on
 * the server or over `GET /market/candles` in the browser.
 */
export interface CandleFetcher {
  /** Fetches up to `limit` newest candles, oldest first; `null` when unavailable. */
  fetchLatest(request: LatestCandlesRequest): Promise<readonly Candle[] | null>;
  /**
   * Fetches candles in `[startMs, endMs)` up to `limit` (newest kept), oldest first.
   * When omitted, or when it returns `null` or an empty list, intrabar requests fall back to
   * `fetchLatest` (matching DegenView's `intrabars(...).or_else(|| series(...))`).
   */
  fetchRange?(request: RangeCandlesRequest): Promise<readonly Candle[] | null>;
  /**
   * The most candles one `fetchRange` call answers (a REST route's page). A longer range is
   * fetched page by page, newest first, up to `MAX_INTRABAR_CANDLES`; absent, one call answers it.
   */
  readonly rangePageLimit?: number;
}

/**
 * An intrabar series that could not be loaded as far back as it was asked for: a page older than
 * the ones it has failed. The series is used as far as it goes, and asked for again on the next
 * run rather than kept.
 */
export class IncompleteCoverageError extends Error {
  readonly kind = 'incomplete_coverage';
  /** Where the series was asked to start. */
  readonly requestedFromMs: EpochMs;
  /** Where the candles it has start. */
  readonly coveredFromMs: EpochMs;

  constructor(symbol: string, requestedFromMs: EpochMs, coveredFromMs: EpochMs) {
    super(
      `Only part of ${symbol}'s lower-timeframe candles could be loaded: from ${coveredFromMs} rather than ${requestedFromMs}.`,
    );
    this.name = 'IncompleteCoverageError';
    this.requestedFromMs = requestedFromMs;
    this.coveredFromMs = coveredFromMs;
  }
}

/** Configuration for `createSecurityDataSource`. */
export interface SecurityDataSourceOptions {
  /** Cache entry TTL in milliseconds (default `SECURITY_CACHE_TTL_MS`, 30 s). */
  readonly cacheTtlMs?: number;
  /** Injectable wall clock in milliseconds (defaults to `Date.now`). */
  readonly nowMs?: () => number;
  /** Maximum cached series retained in memory (default 512). */
  readonly maxCacheEntries?: number;
  /**
   * Optional observer called when `CandleFetcher` throws instead of returning `null`, and with an
   * `IncompleteCoverageError` when a paged intrabar range could not be loaded in full.
   */
  readonly onError?: (error: unknown, request: SecurityRequest) => void;
  /**
   * The live bars of a market, which a series of the latest bars (not an intrabar range) follows
   * while a script reads it: it does not go stale, and its older bars stay as fetched, so a tick
   * brings it forward at its tail. A series no script read for `LIVE_SECURITY_IDLE_MS` stops.
   */
  readonly live?: LiveBars;
}

/** `SecurityDataSource` with cache invalidation for tests and lifecycle resets. */
export interface ManagedSecurityDataSource extends SecurityDataSource {
  /** Drops every cached series, and stops following live bars. */
  clearCache(): void;
}

/**
 * `SLUG:SYMBOL` resolves to that source (ASCII case-insensitive); a bare symbol defaults to
 * Binance, DegenView's default chart source. Returns `null` for an unknown slug or empty symbol.
 */
export function resolveSecuritySymbol(symbol: string): MarketRef | null {
  const colon = symbol.indexOf(':');
  if (colon !== -1) {
    const prefix = symbol.slice(0, colon);
    const rest = symbol.slice(colon + 1);
    if (rest.length === 0) return null;
    const source = sourceFromWatchlistSlug(prefix);
    if (source === undefined) return null;
    return { source, symbol: rest };
  }
  if (symbol.length === 0) return null;
  return { source: 'binance', symbol };
}

/**
 * How many candles a non-intrabar security request asks for: 500 without a span, else enough to
 * cover `span` plus `SECURITY_LOOKBACK_BARS`, clamped to `500..=1000`.
 */
export function securitySeriesLimit(intervalSeconds: number, span: ChartSpan | null): number {
  if (span === null || !Number.isFinite(intervalSeconds) || intervalSeconds <= 0) {
    return DEFAULT_SECURITY_LIMIT;
  }
  const stepMs = Math.max(Math.trunc(intervalSeconds) * 1_000, 1);
  const covering = Math.trunc((span.endMs - span.startMs) / stepMs);
  return Math.min(
    MAX_SECURITY_LIMIT,
    Math.max(MIN_SECURITY_LIMIT, covering + SECURITY_LOOKBACK_BARS),
  );
}

/** Encodes `candles` into a `Float64Array` bar block (`BAR_STRIDE` doubles per bar). */
export function candlesToBarBlock(candles: readonly Candle[]): Float64Array {
  const block = new Float64Array(candles.length * BAR_STRIDE);
  for (let i = 0; i < candles.length; i += 1) {
    const candle = candles[i];
    if (candle === undefined) continue;
    const offset = i * BAR_STRIDE;
    block[offset] = candle.openTime;
    block[offset + 1] = candle.closeTime;
    block[offset + 2] = candle.open;
    block[offset + 3] = candle.high;
    block[offset + 4] = candle.low;
    block[offset + 5] = candle.close;
    block[offset + 6] = candle.volume;
  }
  return block;
}

interface CacheEntry {
  block: Float64Array | null;
  readonly fetchedAt: number;
}

/** A series following its market's live bars. */
interface Following {
  readonly stop: () => void;
  /** When a script last read it. */
  readAt: number;
}

/**
 * `block` with a live `candle`: in place of its newest bar of the same open time, or after it;
 * `block` itself for a bar older than the newest.
 */
function withLiveBar(block: Float64Array, candle: Candle): Float64Array {
  const count = block.length / BAR_STRIDE;
  const newest = count > 0 ? (block[(count - 1) * BAR_STRIDE] ?? 0) : Number.NEGATIVE_INFINITY;
  if (candle.openTime < newest) return block;
  const at = candle.openTime === newest ? count - 1 : count;
  const next = new Float64Array(Math.max(count, at + 1) * BAR_STRIDE);
  next.set(block.subarray(0, Math.min(count, at + 1) * BAR_STRIDE));
  next.set(
    [
      candle.openTime,
      candle.closeTime,
      candle.open,
      candle.high,
      candle.low,
      candle.close,
      candle.volume,
    ],
    at * BAR_STRIDE,
  );
  return next;
}

/**
 * A fetch's answer; `complete: false` is a series used as far as it goes and not kept, and
 * `latest` one of the newest bars of a market, which its live bars bring forward.
 */
type FetchOutcome =
  | {
      readonly ok: true;
      readonly block: Float64Array | null;
      readonly complete: boolean;
      readonly latest: boolean;
    }
  | { readonly ok: false };

function cacheKeyOf(request: SecurityRequest): string {
  const span = request.span;
  return JSON.stringify([
    request.symbol,
    request.intervalSeconds,
    request.recentBars,
    span === null ? null : [span.startMs, span.endMs, span.spacingMs],
  ]);
}

/**
 * Creates a `SecurityDataSource` implementing DegenView's `KlineSecurityDataProvider` rules over
 * an injected `CandleFetcher`. Ticker constructions (`ticker.renko()`, etc.) are handled inside
 * the engine, so requests arrive as plain symbols and are served directly.
 */
export function createSecurityDataSource(
  fetcher: CandleFetcher,
  options: SecurityDataSourceOptions = {},
): ManagedSecurityDataSource {
  const ttlMs = options.cacheTtlMs ?? SECURITY_CACHE_TTL_MS;
  const now = options.nowMs ?? (() => Date.now());
  const maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  const onError = options.onError;

  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<Float64Array | null>>();
  const following = new Map<string, Following>();
  let cacheEpoch = 0;

  /** Stops following the series no script read for a while. */
  function sweepIdle(at: number): void {
    for (const [key, follow] of following) {
      if (at - follow.readAt < LIVE_SECURITY_IDLE_MS) continue;
      follow.stop();
      following.delete(key);
    }
  }

  /** Follows `market`'s live bars into the cached series `key`, once it is there. */
  function follow(key: string, market: MarketRef, timeframe: Timeframe): void {
    const live = options.live;
    if (live === undefined || following.has(key)) return;
    const unfollow = (): void => {
      following.get(key)?.stop();
      following.delete(key);
    };
    const stop = live(market, timeframe, {
      bar: (candle) => {
        const entry = cache.get(key);
        if (entry?.block !== null && entry !== undefined)
          entry.block = withLiveBar(entry.block, candle);
      },
      reset: () => {
        cache.delete(key);
        unfollow();
      },
      end: unfollow,
    });
    if (stop !== null) following.set(key, { stop, readAt: now() });
  }

  function remember(key: string, block: Float64Array | null): void {
    const fetchedAt = now();
    cache.delete(key);
    if (cache.size >= maxCacheEntries) {
      for (const [entryKey, entry] of cache) {
        const age = fetchedAt - entry.fetchedAt;
        if (age < 0 || age >= ttlMs) {
          cache.delete(entryKey);
        }
      }
      while (cache.size >= maxCacheEntries) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        cache.delete(oldestKey);
      }
    }
    cache.set(key, { block, fetchedAt });
  }

  /** One page of a range: its candles, or `null` when the fetcher has none or failed. */
  async function rangePage(
    range: RangeCandlesRequest,
    request: SecurityRequest,
  ): Promise<readonly Candle[] | null> {
    try {
      return (await fetcher.fetchRange?.(range)) ?? null;
    } catch (error) {
      onError?.(error, request);
      return null;
    }
  }

  /**
   * The base candles of `[startMs, endMs)`, at most `MAX_INTRABAR_CANDLES` of the newest, page by
   * page within the fetcher's `rangePageLimit`, newest first: each page asks for the candles before
   * the oldest one held, so pages meet in order without repeats. A page that fails after the first
   * leaves the series short, which is said (`IncompleteCoverageError`) and not kept.
   */
  async function fetchRangePaged(
    resolved: MarketRef,
    base: Timeframe,
    request: SecurityRequest,
    startMs: EpochMs,
    endMs: EpochMs,
  ): Promise<{ readonly candles: readonly Candle[]; readonly complete: boolean } | null> {
    const pageLimit = Math.max(1, Math.trunc(fetcher.rangePageLimit ?? MAX_INTRABAR_CANDLES));
    const pages: (readonly Candle[])[] = [];
    let held = 0;
    let before = endMs;
    while (held < MAX_INTRABAR_CANDLES && before > startMs) {
      const limit = Math.min(pageLimit, MAX_INTRABAR_CANDLES - held);
      const page = await rangePage(
        {
          source: resolved.source,
          symbol: resolved.symbol,
          timeframe: base,
          startMs,
          endMs: before,
          limit,
        },
        request,
      );
      if (page === null) {
        const oldest = pages.at(-1)?.[0];
        if (oldest === undefined) return null;
        onError?.(new IncompleteCoverageError(request.symbol, startMs, oldest.openTime), request);
        return { candles: pages.reverse().flat(), complete: false };
      }
      const older = page.filter((candle) => candle.openTime >= startMs && candle.openTime < before);
      const first = older[0];
      if (first === undefined) break;
      pages.push(older);
      held += older.length;
      // A short page is the range's start: there is nothing older to ask for.
      if (page.length < limit) break;
      before = first.openTime;
    }
    if (pages.length === 0) return null;
    return { candles: pages.reverse().flat(), complete: true };
  }

  async function fetchIntrabars(
    resolved: MarketRef,
    target: Timeframe,
    request: SecurityRequest,
    span: ChartSpan,
  ): Promise<{ readonly block: Float64Array; readonly complete: boolean } | null> {
    if (fetcher.fetchRange === undefined) return null;
    const base = foldBase(target, INTRABAR_BASES);
    if (base === null) return null;

    const baseMs = nominalMs(base);
    let startMs = Math.max(span.startMs, span.endMs - baseMs * MAX_INTRABAR_CANDLES);
    if (request.recentBars > 0) {
      startMs = Math.max(startMs, span.endMs - span.spacingMs * request.recentBars);
    }
    if (startMs >= span.endMs) return null;

    const raw = await fetchRangePaged(resolved, base, request, startMs, span.endMs);
    if (raw === null || raw.candles.length === 0) return null;
    const candles = base === target ? raw.candles : foldCandles(raw.candles, target, false);
    if (candles.length === 0) return null;
    return { block: candlesToBarBlock(candles), complete: raw.complete };
  }

  async function fetchSeries(
    resolved: MarketRef,
    target: Timeframe,
    request: SecurityRequest,
    span: ChartSpan | null,
  ): Promise<FetchOutcome> {
    const limit = securitySeriesLimit(request.intervalSeconds, span);
    let candles: readonly Candle[] | null;
    try {
      candles = await fetcher.fetchLatest({
        source: resolved.source,
        symbol: resolved.symbol,
        timeframe: target,
        limit,
      });
    } catch (error) {
      onError?.(error, request);
      return { ok: false };
    }
    if (candles === null) return { ok: false };
    return {
      ok: true,
      block: candles.length === 0 ? null : candlesToBarBlock(candles),
      complete: true,
      latest: true,
    };
  }

  async function loadOutcome(
    resolved: MarketRef,
    target: Timeframe,
    request: SecurityRequest,
  ): Promise<FetchOutcome> {
    const span = request.span;
    if (span === null) {
      return fetchSeries(resolved, target, request, null);
    }
    const finer = request.intervalSeconds * 1_000 < span.spacingMs;
    if (finer) {
      const intrabars = await fetchIntrabars(resolved, target, request, span);
      if (intrabars !== null) {
        return { ok: true, block: intrabars.block, complete: intrabars.complete, latest: false };
      }
    }
    return fetchSeries(resolved, target, request, span);
  }

  return {
    async candles(request: SecurityRequest): Promise<Float64Array | null> {
      if (request.timeframe === null) return null;
      const parsedTf = parseTimeframe(request.timeframe);
      if (!parsedTf.ok) return null;
      const target = parsedTf.value;

      const resolved = resolveSecuritySymbol(request.symbol);
      if (resolved === null) return null;

      const key = cacheKeyOf(request);
      const readAt = now();
      sweepIdle(readAt);
      const hit = cache.get(key);
      const followed = following.get(key);
      if (followed !== undefined) followed.readAt = readAt;
      if (hit !== undefined) {
        const age = readAt - hit.fetchedAt;
        // A series following its live bars is as fresh as they are.
        if ((age >= 0 && age < ttlMs) || followed !== undefined) {
          return hit.block === null ? null : hit.block.slice();
        }
        cache.delete(key);
      }

      let flight = inFlight.get(key);
      if (flight === undefined) {
        const epoch = cacheEpoch;
        flight = loadOutcome(resolved, target, request).then((outcome) => {
          const keep = outcome.ok && outcome.complete;
          if (keep && epoch === cacheEpoch && ttlMs > 0 && maxCacheEntries > 0) {
            remember(key, outcome.block);
            // The latest bars of a market, not an intrabar range: they follow its live bars.
            if (outcome.latest && outcome.block !== null) follow(key, resolved, target);
          }
          return outcome.ok ? outcome.block : null;
        });
        inFlight.set(key, flight);
        flight.finally(() => {
          if (inFlight.get(key) === flight) {
            inFlight.delete(key);
          }
        });
      }

      const block = await flight;
      return block === null ? null : block.slice();
    },

    clearCache(): void {
      cacheEpoch += 1;
      cache.clear();
      for (const follow of following.values()) follow.stop();
      following.clear();
    },
  };
}
