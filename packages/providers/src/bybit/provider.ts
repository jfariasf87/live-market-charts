// Ported from DegenView src/service/market/bybit.rs, src/service/market/live/bybit.rs,
// src/service/watchlist_quotes/quote_stream/bybit.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// Bybit Spot MarketProvider: natives, planned and paged candle fetches, cursor-paged spot market
// list, REST spot tickers, and kline + ticker WebSocket specs with text ping/pong keepalive.
import { shapeAnswer } from '@md/core/market/bucket';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import {
  type CandleSubscription,
  type CandlesRangeRequest,
  type CandlesRequest,
  type FetchOptions,
  type MarketCatalog,
  type MarketListing,
  type MarketProvider,
  type ProviderLimits,
  type ProviderResult,
  type QuoteOutcome,
  type QuoteSource,
  type QuoteSubscription,
  type StreamKline,
  type StreamQuote,
  type StreamSpec,
  unsupportedTimeframe,
} from '../provider/index.ts';
import {
  createRateLimiter,
  type FetchLike,
  getText,
  type PagingConfig,
  type ProviderClock,
  pageBack,
  pagingFromLimits,
  planForSource,
  type RateLimiter,
  requestedCandles,
  systemClock,
} from '../shared/index.ts';
import {
  BYBIT_NATIVES,
  BYBIT_REST_BASE_URL,
  bybitInstrumentsUrl,
  bybitInterval,
  bybitKlinesUrl,
  bybitSymbolId,
  bybitTickersUrl,
  parseBybitCandles,
  parseBybitInstruments,
  parseBybitQuotes,
} from './parse.ts';
import {
  BYBIT_STREAM_BASE_URL,
  createBybitCandleStreamSpec,
  createBybitQuoteStreamSpec,
} from './stream.ts';

export { BYBIT_NATIVES };

/** One `/v5/market/tickers?category=spot` call answers every spot market (`provider::chunk_size`). */
export const BYBIT_MAX_QUOTE_SYMBOLS = 2_000;

/** The most pages of `/v5/market/instruments-info` followed (`bybit.rs::CATALOG_PAGES`). */
export const BYBIT_CATALOG_MAX_PAGES = 10;

/**
 * Bybit Spot public REST limits: 1,000 candles per request, up to 60 sequential pages (60,000 base
 * candles), unbounded history depth, and a token bucket staying within Bybit's 600 requests per 5 s
 * IP allowance (burst up to 100 + 500 refilled over 5 s = 600 per 5 s) so a 60-page fetch is never
 * artificially paced.
 */
export const BYBIT_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 100, refillMs: 10 }),
  pageSize: 1_000,
  maxPages: 60,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'unbounded' }),
});

/** Paging configuration derived from `BYBIT_LIMITS` (`bybit.rs::PAGING`: 1,000/page, 60,000 max). */
export const BYBIT_PAGING: PagingConfig = Object.freeze(pagingFromLimits(BYBIT_LIMITS, 0));

export interface BybitProviderOptions {
  /** Override REST API origin (default `https://api.bybit.com`). */
  readonly baseUrl?: string;
  /** Override WebSocket stream origin (default `wss://stream.bybit.com`). */
  readonly streamBaseUrl?: string;
  /** Injected clock for `now()`, timeouts, retries and limiter waits. Default `systemClock`. */
  readonly clock?: ProviderClock;
  /** Injected fetch transport for deterministic tests. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  /** Shared rate limiter override. Defaults to a limiter created from `BYBIT_LIMITS.rate`. */
  readonly limiter?: RateLimiter;
  /** Non-negative integer jitter seed for transient retries. */
  readonly random?: () => number;
}

/**
 * Bybit Spot `MarketProvider`.
 *
 * Serves spot candles via `/v5/market/kline`, the spot catalog via `/v5/market/instruments-info`,
 * REST quotes via `/v5/market/tickers`, and both kline and ticker WebSocket streams on
 * `wss://stream.bybit.com/v5/public/spot`.
 */
export class BybitProvider implements MarketProvider {
  readonly source = 'bybit' as const;
  readonly natives: readonly Timeframe[] = BYBIT_NATIVES;
  readonly limits: ProviderLimits = BYBIT_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;

  readonly #baseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: BybitProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? BYBIT_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    const streamBaseUrl = options.streamBaseUrl ?? BYBIT_STREAM_BASE_URL;
    this.candleStream = createBybitCandleStreamSpec({ baseUrl: streamBaseUrl });
    this.quoteStream = createBybitQuoteStreamSpec({ baseUrl: streamBaseUrl });

    this.markets = {
      kind: 'listed',
      list: (fetchOptions) => this.#fetchMarkets(fetchOptions),
    };

    this.quotes = {
      maxSymbols: BYBIT_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('bybit', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const requested = requestedCandles(BYBIT_PAGING, plan, request.limit);
    if (requested > BYBIT_PAGING.page) {
      // More base candles than one request holds: page back from now.
      const endMs = this.#clock.now() + 1;
      return this.fetchCandlesRange(
        {
          symbol: request.symbol,
          timeframe: request.timeframe,
          startMs: 0,
          endMs,
          max: request.limit,
        },
        options,
      );
    }

    const rows = await this.#fetchPage(
      bybitSymbolId(request.symbol),
      plan.base,
      requested,
      undefined,
      options,
    );
    if (!rows.ok) return rows;
    return { ok: true, value: shapeAnswer(plan, rows.value, requested, request.limit) };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('bybit', request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const requested = requestedCandles(BYBIT_PAGING, plan, request.max);
    const id = bybitSymbolId(request.symbol);
    const paged = await pageBack(
      BYBIT_PAGING,
      {
        startMs: request.startMs,
        endMs: request.endMs,
        requested,
        clock: this.#clock,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
      (after, wanted) =>
        // `end` includes the candle that opens at it; `after` is exclusive.
        this.#fetchPage(id, plan.base, wanted, after - 1, options),
    );
    if (!paged.ok) return paged;
    return { ok: true, value: shapeAnswer(plan, paged.value, requested, request.max) };
  }

  async #fetchPage(
    id: string,
    base: Timeframe,
    limit: number,
    endMs: EpochMs | undefined,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const interval = bybitInterval(base);
    if (interval === undefined) {
      return { ok: false, error: unsupportedTimeframe('bybit', base) };
    }
    const url = bybitKlinesUrl(id, interval, limit, endMs, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;
    return parseBybitCandles(body.value, base);
  }

  async #fetchMarkets(options: FetchOptions): Promise<ProviderResult<MarketListing[]>> {
    const listings: MarketListing[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < BYBIT_CATALOG_MAX_PAGES; page += 1) {
      const url = bybitInstrumentsUrl(cursor, this.#baseUrl);
      const body = await getText(url, this.#httpOptions(options, 'transient'));
      if (!body.ok) return body;
      const parsed = parseBybitInstruments(body.value);
      if (!parsed.ok) return parsed;
      listings.push(...parsed.value.listings);
      if (parsed.value.nextCursor === undefined) break;
      cursor = parsed.value.nextCursor;
    }
    return { ok: true, value: listings };
  }

  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    if (symbols.length === 0) {
      return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
    }
    // Quotes use `retry: 'never'` (matching `provider.rs::get`): the quotes service owns backoff.
    const url = bybitTickersUrl(this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'never'));
    if (!body.ok) return body;
    const parsed = parseBybitQuotes(body.value, symbols);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { quotes: parsed.value, rejected: [], failed: [] } };
  }

  #httpOptions(options: FetchOptions, retry: 'never' | 'transient') {
    return {
      source: this.source,
      retry,
      limiter: this.#limiter,
      lane: options.lane,
      clock: this.#clock,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(this.#fetch !== undefined ? { fetch: this.#fetch } : {}),
      ...(this.#random !== undefined ? { random: this.#random } : {}),
    };
  }
}

/** Creates a Bybit Spot `MarketProvider`. */
export function createBybitProvider(options: BybitProviderOptions = {}): BybitProvider {
  return new BybitProvider(options);
}
