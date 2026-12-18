// Ported from DegenView src/service/market/coinbase.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// Coinbase Exchange MarketProvider: native granularities (1m, 5m, 15m, 1h, 6h, 1D), planned and
// window-paged candle fetches, cached online product catalog, per-product REST `/stats` quotes,
// and the `ticker` + `heartbeat` WebSocket stream (no kline WebSocket).
import { iso8601 } from '@md/core/format';
import { type FoldPlan, shapeAnswer, shapeWindowAnswer } from '@md/core/market/bucket';
import { sourceNatives } from '@md/core/market/natives';
import { nominalMs } from '@md/core/market/timeframe';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import type {
  CandlesRangeRequest,
  CandlesRequest,
  FailedQuotes,
  FetchOptions,
  MarketCatalog,
  MarketListing,
  MarketProvider,
  ProviderLimits,
  ProviderResult,
  QuoteOutcome,
  QuoteSource,
  QuoteSubscription,
  SourceQuote,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';
import {
  Catalog,
  type CatalogStore,
  createRateLimiter,
  type FetchLike,
  getText,
  type ProviderClock,
  pagingFromLimits,
  planForSource,
  type RateLimiter,
  requestedCandles,
  systemClock,
} from '../shared/index.ts';
import {
  coinbaseProductId,
  mapCoinbaseProductStatus,
  parseCoinbasePage,
  parseCoinbaseProducts,
  parseCoinbaseStats,
} from './parsers.ts';
import { COINBASE_WS_URL, createCoinbaseQuoteStreamSpec } from './stream.ts';

/** Coinbase Exchange public REST API base URL. */
export const COINBASE_REST_URL = 'https://api.exchange.coinbase.com';

/** Candles one `start`/`end` request spans (`coinbase::PAGE_BUCKETS`); Coinbase rejects spans > 300. */
export const COINBASE_PAGE_BUCKETS = 290;

/** Cap on backwards pages so a slow fold cannot loop forever (`coinbase::MAX_PAGES`). */
export const COINBASE_MAX_PAGES = 60;

/** Most base candles a single Coinbase request pages back to (`coinbase::MAX_CANDLES`). */
export const COINBASE_MAX_CANDLES = COINBASE_PAGE_BUCKETS * COINBASE_MAX_PAGES;

/**
 * Minimum spacing between Coinbase REST calls (8 req/s): stays under Coinbase's 10 req/s public
 * limit and satisfies both DegenView's 120 ms candle-page pause and 125 ms quote-stats pause.
 */
export const COINBASE_RATE_GAP_MS = 125;

/** Maximum symbols carried by one REST quote batch (`provider::chunk_size(Coinbase)`). */
export const COINBASE_MAX_QUOTE_SYMBOLS = 20;

/** Consecutive non-404 quote failures before aborting the rest of the batch (`CONSECUTIVE_FAILURES`). */
export const COINBASE_CONSECUTIVE_QUOTE_FAILURES = 3;

/** Coinbase's six native granularities: 60, 300, 900, 3600, 21600, 86400 seconds. */
export const COINBASE_NATIVES: readonly Timeframe[] = sourceNatives('coinbase');

/** Default rate and paging limits for Coinbase. */
export const COINBASE_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'spacing', gapMs: COINBASE_RATE_GAP_MS }),
  pageSize: COINBASE_PAGE_BUCKETS,
  maxPages: COINBASE_MAX_PAGES,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'unbounded' }),
});

/** Granularity in seconds and capped base-candle count for one planned Coinbase fetch (`Coinbase::request`). */
export interface CoinbaseCandleRequestPlan {
  readonly granularitySeconds: number;
  readonly needed: number;
}

/**
 * Plans the base granularity (seconds) and capped base candle count to obtain `limit` candles of
 * `plan.target` (`Coinbase::request`).
 */
export function coinbaseRequest(
  plan: FoldPlan,
  limit: number,
  limits: ProviderLimits = COINBASE_LIMITS,
): CoinbaseCandleRequestPlan {
  const granularitySeconds = Math.trunc(nominalMs(plan.base) / 1_000);
  const needed = requestedCandles(pagingFromLimits(limits), plan, limit);
  return { granularitySeconds, needed };
}

function shapeCoinbaseCandles(
  plan: FoldPlan,
  source: readonly Candle[],
  needed: number,
  windowStart: EpochMs | undefined,
  limit: number,
): Candle[] {
  return windowStart !== undefined
    ? shapeWindowAnswer(plan, source, needed, windowStart, limit)
    : shapeAnswer(plan, source, needed, limit);
}

export interface CoinbaseProviderOptions {
  /** Override REST API base URL. Default `COINBASE_REST_URL`. */
  readonly restUrl?: string;
  /** Override WebSocket feed URL. Default `COINBASE_WS_URL`. */
  readonly wsUrl?: string;
  /** Override rate/paging limits (useful in tests). Default `COINBASE_LIMITS`. */
  readonly limits?: Partial<ProviderLimits>;
  /** Injected clock for HTTP deadlines, retry sleeps, rate limiter, catalog TTL and quote timestamps. */
  readonly clock?: ProviderClock;
  /** Injected fetch implementation. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  /** Optional shared rate limiter; created from `limits.rate` and `clock` when omitted. */
  readonly limiter?: RateLimiter;
  /** Optional persistent backing store for the product catalog. */
  readonly catalogStore?: CatalogStore<MarketListing>;
  /** Optional deterministic jitter source for transient HTTP retries (tests). */
  readonly random?: () => number;
}

/**
 * Coinbase Exchange `MarketProvider` (`coinbase.rs`, `watchlist_quotes/provider.rs`,
 * `watchlist_quotes/quote_stream/coinbase.rs`). Exposes `quoteStream` (ticker + heartbeat) and
 * intentionally omits `candleStream` because Coinbase has no kline WebSocket channel.
 */
export class CoinbaseProvider implements MarketProvider {
  readonly source = 'coinbase' as const;
  readonly natives: readonly Timeframe[] = COINBASE_NATIVES;
  readonly limits: ProviderLimits;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;

  readonly #restUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch?: FetchLike;
  readonly #limiter: RateLimiter;
  readonly #catalog: Catalog<MarketListing>;
  readonly #random?: () => number;

  constructor(options: CoinbaseProviderOptions = {}) {
    this.#restUrl = (options.restUrl ?? COINBASE_REST_URL).replace(/\/+$/, '');
    this.limits = Object.freeze({
      ...COINBASE_LIMITS,
      ...options.limits,
    });
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;
    this.#catalog = new Catalog<MarketListing>({
      source: this.source,
      namespace: 'catalog_coinbase',
      clock: this.#clock,
      store: options.catalogStore,
    });

    this.quoteStream = createCoinbaseQuoteStreamSpec(options.wsUrl ?? COINBASE_WS_URL);

    this.markets = {
      kind: 'listed',
      list: async (fetchOptions) => {
        const result = await this.#catalog.get(
          () => this.#downloadProducts(fetchOptions),
          fetchOptions.signal,
        );
        if (!result.ok) return result;
        return { ok: true, value: [...result.value] };
      },
    };

    this.quotes = {
      maxSymbols: COINBASE_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  /** Forgets the in-memory product catalog (`coinbase::clear_catalog`). */
  clearCatalog(): void {
    this.#catalog.clearMemory();
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource(this.source, request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) return { ok: true, value: [] };

    const plan = planned.value;
    const { granularitySeconds, needed } = coinbaseRequest(plan, request.limit, this.limits);
    const id = coinbaseProductId(request.symbol);
    const fetched = await this.#sourceCandles(id, granularitySeconds, needed, options);
    if (!fetched.ok) return fetched;
    return {
      ok: true,
      value: shapeCoinbaseCandles(
        plan,
        fetched.value.candles,
        needed,
        fetched.value.windowStart,
        request.limit,
      ),
    };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource(this.source, request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const { granularitySeconds, needed } = coinbaseRequest(plan, request.max, this.limits);
    const id = coinbaseProductId(request.symbol);
    const fetched = await this.#sourceCandlesBefore(
      id,
      granularitySeconds,
      request.startMs,
      request.endMs,
      needed,
      options,
    );
    if (!fetched.ok) return fetched;
    return {
      ok: true,
      value: shapeCoinbaseCandles(
        plan,
        fetched.value.candles,
        needed,
        fetched.value.windowStart,
        request.max,
      ),
    };
  }

  async #downloadProducts(options: FetchOptions): Promise<ProviderResult<MarketListing[]>> {
    const response = await getText(`${this.#restUrl}/products`, {
      source: this.source,
      retry: 'transient',
      limiter: this.#limiter,
      lane: options.lane,
      signal: options.signal,
      clock: this.#clock,
      fetch: this.#fetch,
      random: this.#random,
    });
    if (!response.ok) return response;
    return parseCoinbaseProducts(response.value);
  }

  /**
   * The newest `needed` base candles, oldest first, paged back from now (`Coinbase::source_candles`).
   * `windowStart` is where paging stopped when it stopped short of the product's history; it is
   * `undefined` when an empty older page marked the beginning of history.
   */
  async #sourceCandles(
    id: string,
    granularitySeconds: number,
    needed: number,
    options: FetchOptions,
  ): Promise<ProviderResult<{ readonly candles: Candle[]; readonly windowStart?: EpochMs }>> {
    const first = await this.#fetchPage(id, granularitySeconds, undefined, undefined, options);
    if (!first.ok) return first;

    const batches: Candle[][] = [];
    if (first.value.length > 0) {
      batches.push(first.value);
    }
    let collected = first.value.length;
    let oldest = first.value[0]?.openTime;
    let windowStart: EpochMs | undefined;
    const span = granularitySeconds * this.limits.pageSize * 1_000;

    for (let pages = 1; collected < needed && pages < this.limits.maxPages; pages += 1) {
      if (oldest === undefined || oldest <= 0) break;
      const boundary = oldest;
      const lower = Math.max(0, boundary - span);
      if (lower >= boundary) break;

      const page = await this.#fetchPage(id, granularitySeconds, lower, boundary, options);
      if (!page.ok) return page;

      const older = page.value.filter((candle) => candle.openTime < boundary);
      if (older.length === 0) {
        windowStart = undefined;
        break;
      }
      batches.push(older);
      collected += older.length;
      oldest = older[0]?.openTime;
      windowStart = lower;
    }

    batches.reverse();
    return { ok: true, value: { candles: batches.flat(), windowStart } };
  }

  /**
   * The newest `needed` base candles that open in `[startMs, endMs)`, oldest first, paged back
   * from `endMs` (`Coinbase::source_candles_before`). An empty page before `startMs` clears
   * `windowStart` to signal the start of the product's history.
   */
  async #sourceCandlesBefore(
    id: string,
    granularitySeconds: number,
    startMs: EpochMs,
    endMs: EpochMs,
    needed: number,
    options: FetchOptions,
  ): Promise<ProviderResult<{ readonly candles: Candle[]; readonly windowStart?: EpochMs }>> {
    const span = granularitySeconds * this.limits.pageSize * 1_000;
    const batches: Candle[][] = [];
    let collected = 0;
    let windowStart: EpochMs | undefined;
    let upper = endMs;

    for (let page = 0; page < this.limits.maxPages; page += 1) {
      if (collected >= needed || upper <= startMs) break;
      const lower = Math.max(upper - span, startMs, 0);
      if (lower >= upper) break;

      const response = await this.#fetchPage(id, granularitySeconds, lower, upper, options);
      if (!response.ok) return response;

      const batch = response.value.filter(
        (candle) => candle.openTime >= startMs && candle.openTime < upper,
      );
      windowStart = lower;
      const oldest = batch[0]?.openTime;
      if (oldest === undefined) {
        if (lower > startMs) {
          windowStart = undefined;
        }
        break;
      }
      upper = oldest;
      batches.push(batch);
      collected += batch.length;
    }

    batches.reverse();
    return { ok: true, value: { candles: batches.flat(), windowStart } };
  }

  async #fetchPage(
    id: string,
    granularitySeconds: number,
    startMs: EpochMs | undefined,
    endMs: EpochMs | undefined,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    let url = `${this.#restUrl}/products/${encodeURIComponent(id)}/candles?granularity=${granularitySeconds}`;
    if (startMs !== undefined && endMs !== undefined) {
      url += `&start=${iso8601(startMs)}&end=${iso8601(endMs)}`;
    }
    const response = await getText(url, {
      source: this.source,
      retry: 'transient',
      limiter: this.#limiter,
      lane: options.lane,
      signal: options.signal,
      clock: this.#clock,
      fetch: this.#fetch,
      random: this.#random,
      mapStatus: (status, headers) => mapCoinbaseProductStatus(status, headers, id),
    });
    if (!response.ok) return response;
    return parseCoinbasePage(response.value, granularitySeconds);
  }

  /**
   * Coinbase has no multi-product price endpoint; `/products/{id}/stats` is requested per product
   * through the shared rate limiter (`provider::coinbase`). A 404 rejects only that symbol; a rate
   * limit, region block or `COINBASE_CONSECUTIVE_QUOTE_FAILURES` consecutive failures stop the
   * batch and report the remaining symbols under that failure.
   */
  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    const quotes = new Map<string, SourceQuote>();
    const rejected: string[] = [];
    const failed: FailedQuotes[] = [];
    let streak = 0;

    for (let index = 0; index < symbols.length; index += 1) {
      if (options.signal?.aborted) {
        throw options.signal.reason;
      }
      const symbol = symbols[index];
      if (symbol === undefined) continue;
      const id = coinbaseProductId(symbol);
      const response = await getText(`${this.#restUrl}/products/${encodeURIComponent(id)}/stats`, {
        source: this.source,
        retry: 'never',
        limiter: this.#limiter,
        lane: options.lane,
        signal: options.signal,
        clock: this.#clock,
        fetch: this.#fetch,
        mapStatus: (status, headers) => mapCoinbaseProductStatus(status, headers, id),
      });

      if (response.ok) {
        streak = 0;
        const quote = parseCoinbaseStats(response.value, id, this.#clock.now());
        if (quote !== undefined) {
          quotes.set(symbol, quote);
        }
        continue;
      }

      const { error } = response;
      if (error.kind === 'unknown_market') {
        streak = 0;
        rejected.push(symbol);
        continue;
      }

      const stop =
        error.kind === 'rate_limited' ||
        error.kind === 'region_blocked' ||
        ++streak >= COINBASE_CONSECUTIVE_QUOTE_FAILURES;
      const upto = stop ? symbols.length : index + 1;
      failed.push({ symbols: symbols.slice(index, upto), error });
      if (stop) {
        break;
      }
    }

    return { ok: true, value: { quotes, rejected, failed } };
  }
}

/** Creates a Coinbase `MarketProvider` backed by the Exchange REST and WebSocket APIs. */
export function createCoinbaseProvider(options: CoinbaseProviderOptions = {}): CoinbaseProvider {
  return new CoinbaseProvider(options);
}
