// Bybit V5 Linear Perpetuals MarketProvider: candles, cursor-paged catalog with TradFi/crypto
// classification, REST linear tickers, and kline + ticker WebSocket specs.
import { nextBucketStartMs, shapeAnswer } from '@md/core/market/bucket';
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
  BYBIT_PERP_NATIVES,
  BYBIT_PERP_REST_BASE_URL,
  bybitPerpInstrumentsUrl,
  bybitPerpInterval,
  bybitPerpKlinesUrl,
  bybitPerpSymbolId,
  bybitPerpTickersUrl,
  parseBybitPerpCandles,
  parseBybitPerpInstruments,
  parseBybitPerpQuotes,
} from './parse.ts';
import {
  BYBIT_PERP_STREAM_BASE_URL,
  createBybitPerpCandleStreamSpec,
  createBybitPerpQuoteStreamSpec,
} from './stream.ts';

export { BYBIT_PERP_NATIVES };

export const BYBIT_PERP_MAX_QUOTE_SYMBOLS = 2_000;
export const BYBIT_PERP_CATALOG_MAX_PAGES = 10;

export const BYBIT_PERP_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 100, refillMs: 10 }),
  pageSize: 1_000,
  maxPages: 60,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'unbounded' }),
});

export const BYBIT_PERP_PAGING: PagingConfig = Object.freeze(
  pagingFromLimits(BYBIT_PERP_LIMITS, 0),
);

export interface BybitPerpProviderOptions {
  readonly baseUrl?: string;
  readonly streamBaseUrl?: string;
  readonly clock?: ProviderClock;
  readonly fetch?: FetchLike;
  readonly limiter?: RateLimiter;
  readonly random?: () => number;
}

export class BybitPerpProvider implements MarketProvider {
  readonly source = 'bybit_perp' as const;
  readonly natives: readonly Timeframe[] = BYBIT_PERP_NATIVES;
  readonly limits: ProviderLimits = BYBIT_PERP_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;

  readonly #baseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: BybitPerpProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? BYBIT_PERP_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    const streamBaseUrl = options.streamBaseUrl ?? BYBIT_PERP_STREAM_BASE_URL;
    this.candleStream = createBybitPerpCandleStreamSpec({ baseUrl: streamBaseUrl });
    this.quoteStream = createBybitPerpQuoteStreamSpec({ baseUrl: streamBaseUrl });

    this.markets = {
      kind: 'listed',
      list: (fetchOptions) => this.#fetchMarkets(fetchOptions),
    };

    this.quotes = {
      maxSymbols: BYBIT_PERP_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('bybit_perp', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) return { ok: true, value: [] };

    const plan = planned.value;
    const requested = requestedCandles(BYBIT_PERP_PAGING, plan, request.limit);
    if (requested > BYBIT_PERP_PAGING.page) {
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
      bybitPerpSymbolId(request.symbol),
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
    const planned = planForSource('bybit_perp', request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) return { ok: true, value: [] };

    const plan = planned.value;
    const requested = requestedCandles(BYBIT_PERP_PAGING, plan, request.max);
    const id = bybitPerpSymbolId(request.symbol);
    const paged = await pageBack(
      BYBIT_PERP_PAGING,
      {
        startMs: request.startMs,
        endMs: request.endMs,
        requested,
        clock: this.#clock,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
      (after, wanted) => this.#fetchPage(id, plan.base, wanted, after - 1, options),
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
    const interval = bybitPerpInterval(base);
    if (interval === undefined) {
      return { ok: false, error: unsupportedTimeframe('bybit_perp', base) };
    }
    const url = bybitPerpKlinesUrl(id, interval, limit, endMs, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;
    return parseBybitPerpCandles(body.value, base, nextBucketStartMs);
  }

  async #fetchMarkets(options: FetchOptions): Promise<ProviderResult<MarketListing[]>> {
    const listings: MarketListing[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < BYBIT_PERP_CATALOG_MAX_PAGES; page += 1) {
      const url = bybitPerpInstrumentsUrl(cursor, this.#baseUrl);
      const body = await getText(url, this.#httpOptions(options, 'transient'));
      if (!body.ok) return body;
      const parsed = parseBybitPerpInstruments(body.value);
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
    const url = bybitPerpTickersUrl(this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'never'));
    if (!body.ok) return body;
    const parsed = parseBybitPerpQuotes(body.value, symbols, this.#clock.now());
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

export function createBybitPerpProvider(options: BybitPerpProviderOptions = {}): BybitPerpProvider {
  return new BybitPerpProvider(options);
}
