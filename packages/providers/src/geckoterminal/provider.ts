// Ported from DegenView src/service/market/geckoterminal.rs and src/service/market/dexscreener.rs
// (GPL-3.0-only).
// GeckoTerminal / DEXScreener `MarketProvider`: on-chain DEX pool OHLCV via GeckoTerminal (180-day
// free history with HTTP 401 end-of-history, 2.2 s spacing, flat gap filling, quote-side flip,
// cached network & side lookups) and pool search via DEXScreener.
import { sourceNatives } from '@md/core/market/natives';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import {
  type CandlesRangeRequest,
  type CandlesRequest,
  type FetchOptions,
  type MarketCatalog,
  type MarketProvider,
  otherError,
  type ProviderError,
  type ProviderLimits,
  type ProviderResult,
} from '../provider/index.ts';
import {
  createRateLimiter,
  type FetchLike,
  getText,
  type ProviderClock,
  planForSource,
  type RateLimiter,
  systemClock,
} from '../shared/index.ts';
import {
  createGeckoTerminalWindow,
  DEXSCREENER_REST_BASE_URL,
  dexscreenerSearchUrl,
  GECKOTERMINAL_HISTORY_DAYS,
  GECKOTERMINAL_PAGE,
  GECKOTERMINAL_REST_BASE_URL,
  type GeckoTerminalWindow,
  geckoterminalOhlcvUrl,
  geckoterminalPoolSearchUrl,
  geckoterminalPoolUrl,
  type PoolSide,
  parseDexScreenerSearch,
  parseGeckoTerminalOhlcv,
  parsePoolNetwork,
  parsePoolSymbols,
  shapeGeckoTerminalCandles,
  tradedSide,
} from './parse.ts';

const DAY_MS = 86_400_000;

/** GeckoTerminal's native OHLCV intervals (`sourceNatives('dex_screener')`). */
export const GECKOTERMINAL_NATIVES: readonly Timeframe[] = sourceNatives('dex_screener');

/** Minimum gap between GeckoTerminal API requests (`rate_limit::geckoterminal`, 2.2 s). */
export const GECKOTERMINAL_RATE_GAP_MS = 2_200;

/** TTL for cached pool-address → GeckoTerminal network lookups (`NETWORK_TTL`, 30 days). */
export const GECKOTERMINAL_NETWORK_TTL_MS = 30 * DAY_MS;

/** TTL for cached `(network, pool)` → traded-side lookups (`SIDE_TTL`, 90 days). */
export const GECKOTERMINAL_SIDE_TTL_MS = 90 * DAY_MS;

const NETWORK_NAMESPACE = 'geckoterminal_networks';
const SIDE_NAMESPACE = 'geckoterminal_sides';

/**
 * GeckoTerminal public REST limits: 2.2 s spacing, up to 1,000 candles per single OHLCV request,
 * and 180 days of free historical reach.
 */
export const GECKOTERMINAL_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'spacing', gapMs: GECKOTERMINAL_RATE_GAP_MS }),
  pageSize: GECKOTERMINAL_PAGE,
  maxPages: 1,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'duration', ms: GECKOTERMINAL_HISTORY_DAYS * DAY_MS }),
});

/** Cache hit returned by a `PoolLookupCache`. */
export interface PoolLookupHit {
  readonly value: string;
  readonly fresh: boolean;
}

/**
 * Persistence hook for pool network and traded-side lookups (mirrors DegenView's `cache::lookup`).
 * Defaults to an in-memory TTL map stamped by the provider's clock.
 */
export interface PoolLookupCache {
  get(namespace: string, key: string, ttlMs: number): PoolLookupHit | undefined;
  put(namespace: string, key: string, value: string): void;
}

interface StoredLookup {
  readonly atMs: EpochMs;
  readonly value: string;
}

/** Simple in-memory `PoolLookupCache` stamped by an injected `ProviderClock`. */
export class MemoryPoolLookupCache implements PoolLookupCache {
  readonly #clock: ProviderClock;
  readonly #entries = new Map<string, StoredLookup>();

  constructor(clock: ProviderClock = systemClock) {
    this.#clock = clock;
  }

  get(namespace: string, key: string, ttlMs: number): PoolLookupHit | undefined {
    const entry = this.#entries.get(`${namespace}\u0000${key}`);
    if (entry === undefined) return undefined;
    const ageMs = Math.max(0, this.#clock.now() - entry.atMs);
    return { value: entry.value, fresh: ageMs < ttlMs };
  }

  put(namespace: string, key: string, value: string): void {
    this.#entries.set(`${namespace}\u0000${key}`, { atMs: this.#clock.now(), value });
  }
}

export interface GeckoTerminalProviderOptions {
  /** Override GeckoTerminal API base URL (default `https://api.geckoterminal.com/api/v2`). */
  readonly baseUrl?: string;
  /** Override DEXScreener search API base URL (default `https://api.dexscreener.com/latest/dex`). */
  readonly dexScreenerBaseUrl?: string;
  /** Injected clock for `now()`, TTLs, timeouts, retries and limiter waits. Default `systemClock`. */
  readonly clock?: ProviderClock;
  /** Injected fetch transport for deterministic tests. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  /** Shared rate limiter override for GeckoTerminal requests. Defaults to a 2.2 s spacing limiter. */
  readonly limiter?: RateLimiter;
  /** Optional lookup cache for pool network and traded-side resolutions. */
  readonly lookupCache?: PoolLookupCache;
  /** Non-negative integer jitter seed for DEXScreener search transient retries. */
  readonly random?: () => number;
}

type OhlcvOutcome =
  | { readonly kind: 'ok'; readonly candles: Candle[] }
  | { readonly kind: 'beyond_history' }
  | { readonly kind: 'failed'; readonly error: ProviderError };

/**
 * GeckoTerminal / DEXScreener `MarketProvider` (serves `source = 'dex_screener'`).
 *
 * Has no REST quotes and no WebSocket streams (`quotes`, `candleStream` and `quoteStream` are
 * omitted).
 */
export class GeckoTerminalProvider implements MarketProvider {
  readonly source = 'dex_screener' as const;
  readonly natives: readonly Timeframe[] = GECKOTERMINAL_NATIVES;
  readonly limits: ProviderLimits = GECKOTERMINAL_LIMITS;
  readonly markets: MarketCatalog;

  readonly #baseUrl: string;
  readonly #dexScreenerBaseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #lookupCache: PoolLookupCache;
  readonly #random: (() => number) | undefined;

  constructor(options: GeckoTerminalProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? GECKOTERMINAL_REST_BASE_URL;
    this.#dexScreenerBaseUrl = options.dexScreenerBaseUrl ?? DEXSCREENER_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#lookupCache = options.lookupCache ?? new MemoryPoolLookupCache(this.#clock);
    this.#random = options.random;

    this.markets = {
      kind: 'searched',
      search: (query, fetchOptions) => this.#searchMarkets(query, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('dex_screener', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) {
      return { ok: true, value: [] };
    }

    const window = createGeckoTerminalWindow(planned.value, request.limit);
    const network = await this.#networkFor(request.symbol, options);
    if (!network.ok) return network;

    const side = await this.#sideFor(network.value, request.symbol, options);
    const fetched = await this.#fetchOhlcv(
      network.value,
      request.symbol,
      side,
      window,
      undefined,
      options,
    );
    if (fetched.kind === 'failed') return { ok: false, error: fetched.error };
    if (fetched.kind === 'beyond_history') {
      return {
        ok: false,
        error: otherError('dex_screener', 'GeckoTerminal has no older candles for this pool'),
      };
    }
    if (fetched.candles.length === 0) {
      return { ok: false, error: otherError('dex_screener', 'No chart data for this pool') };
    }

    const candles = shapeGeckoTerminalCandles(fetched.candles, window, this.#clock.now());
    const skip = Math.max(0, candles.length - request.limit);
    return { ok: true, value: candles.slice(skip) };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('dex_screener', request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) {
      return { ok: true, value: [] };
    }

    const window = createGeckoTerminalWindow(planned.value, request.max);
    const network = await this.#networkFor(request.symbol, options);
    if (!network.ok) return network;

    const side = await this.#sideFor(network.value, request.symbol, options);
    const beforeSeconds = Math.trunc(request.endMs / 1_000);
    const fetched = await this.#fetchOhlcv(
      network.value,
      request.symbol,
      side,
      window,
      beforeSeconds,
      options,
    );
    if (fetched.kind === 'beyond_history') {
      // Free API only serves the last 180 days: HTTP 401 with `before_timestamp` ends history.
      return { ok: true, value: [] };
    }
    if (fetched.kind === 'failed') {
      return { ok: false, error: fetched.error };
    }

    // Filled up to the slot before `endMs` so no gap opens between this page and what is held.
    const shaped = shapeGeckoTerminalCandles(fetched.candles, window, request.endMs - 1);
    const filtered = shaped.filter(
      (candle) => candle.openTime >= request.startMs && candle.openTime < request.endMs,
    );
    const skip = Math.max(0, filtered.length - request.max);
    return { ok: true, value: filtered.slice(skip) };
  }

  async #fetchOhlcv(
    network: string,
    pool: string,
    side: PoolSide,
    window: GeckoTerminalWindow,
    beforeSeconds: number | undefined,
    options: FetchOptions,
  ): Promise<OhlcvOutcome> {
    const url = geckoterminalOhlcvUrl(network, pool, side, window, beforeSeconds, this.#baseUrl);
    const body = await getText(url, this.#geckoHttpOptions(options));
    if (!body.ok) {
      if (
        beforeSeconds !== undefined &&
        body.error.kind === 'network' &&
        body.error.status === 401
      ) {
        return { kind: 'beyond_history' };
      }
      return { kind: 'failed', error: body.error };
    }
    const parsed = parseGeckoTerminalOhlcv(body.value, window.bucketMs);
    if (!parsed.ok) return { kind: 'failed', error: parsed.error };
    return { kind: 'ok', candles: parsed.value };
  }

  async #networkFor(pairAddress: string, options: FetchOptions): Promise<ProviderResult<string>> {
    const key = pairAddress.toLowerCase();
    const cached = this.#lookupCache.get(NETWORK_NAMESPACE, key, GECKOTERMINAL_NETWORK_TTL_MS);
    if (cached?.fresh) {
      return { ok: true, value: cached.value };
    }
    const url = geckoterminalPoolSearchUrl(pairAddress, this.#baseUrl);
    const body = await getText(url, this.#geckoHttpOptions(options));
    if (!body.ok) return body;

    const network = parsePoolNetwork(body.value, pairAddress);
    if (!network.ok) return network;

    this.#lookupCache.put(NETWORK_NAMESPACE, key, network.value);
    return network;
  }

  async #sideFor(network: string, pool: string, options: FetchOptions): Promise<PoolSide> {
    const key = `${network}:${pool.toLowerCase()}`;
    const cached = this.#lookupCache.get(SIDE_NAMESPACE, key, GECKOTERMINAL_SIDE_TTL_MS);
    if (cached?.fresh) {
      return cached.value === 'quote' ? 'quote' : 'base';
    }
    const url = geckoterminalPoolUrl(network, pool, this.#baseUrl);
    const body = await getText(url, this.#geckoHttpOptions(options));
    if (!body.ok) {
      // Unreadable tokens default to `'base'` without caching so the next call retries.
      return 'base';
    }
    const symbols = parsePoolSymbols(body.value);
    if (symbols === null) {
      return 'base';
    }
    const side = tradedSide(symbols[0], symbols[1]);
    this.#lookupCache.put(SIDE_NAMESPACE, key, side);
    return side;
  }

  async #searchMarkets(query: string, options: FetchOptions) {
    const trimmed = query.trim();
    if (trimmed === '') {
      return { ok: true as const, value: [] };
    }
    const url = dexscreenerSearchUrl(trimmed, this.#dexScreenerBaseUrl);
    // DEXScreener search hits `api.dexscreener.com` (separate host from GeckoTerminal) and uses
    // transient retry, matching `dexscreener.rs::search_tickers`.
    const body = await getText(url, {
      source: this.source,
      retry: 'transient',
      lane: options.lane,
      clock: this.#clock,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(this.#fetch !== undefined ? { fetch: this.#fetch } : {}),
      ...(this.#random !== undefined ? { random: this.#random } : {}),
    });
    if (!body.ok) return body;
    return parseDexScreenerSearch(body.value, query);
  }

  #geckoHttpOptions(options: FetchOptions) {
    return {
      source: this.source,
      retry: 'never' as const,
      limiter: this.#limiter,
      lane: options.lane,
      clock: this.#clock,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(this.#fetch !== undefined ? { fetch: this.#fetch } : {}),
    };
  }
}

/** Creates a GeckoTerminal / DEXScreener `MarketProvider`. */
export function createGeckoTerminalProvider(
  options: GeckoTerminalProviderOptions = {},
): GeckoTerminalProvider {
  return new GeckoTerminalProvider(options);
}
