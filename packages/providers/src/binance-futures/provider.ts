// Binance USDⓈ-M Perpetual Futures MarketProvider: 1,500-bar klines, exchangeInfo catalog with
// crypto & TradFi asset classification, REST 24hr tickers, and kline + miniTicker WebSocket specs.
import { baseCount, shapeAnswer } from '@md/core/market/bucket';
import { nominalMs, timeframeInterval } from '@md/core/market/timeframe';
import type { Candle, Timeframe } from '@md/protocol/base';
import type {
  CandleSubscription,
  CandlesRangeRequest,
  CandlesRequest,
  FetchOptions,
  MarketCatalog,
  MarketProvider,
  ProviderLimits,
  ProviderResult,
  QuoteOutcome,
  QuoteSource,
  QuoteSubscription,
  StreamKline,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';
import {
  createRateLimiter,
  type FetchLike,
  getText,
  type ProviderClock,
  pageRangeParallel,
  planForSource,
  type RateLimiter,
  systemClock,
} from '../shared/index.ts';
import {
  BINANCE_FUTURES_NATIVES,
  BINANCE_FUTURES_REST_BASE_URL,
  binanceFuturesExchangeInfoUrl,
  binanceFuturesKlinesRangeUrl,
  binanceFuturesKlinesUrl,
  binanceFuturesTickerUrl,
  classifyBinanceFuturesStatus,
  parseBinanceFuturesExchangeInfo,
  parseBinanceFuturesKlines,
  parseBinanceFuturesQuotes,
} from './parse.ts';
import {
  BINANCE_FUTURES_STREAM_BASE_URL,
  createBinanceFuturesCandleStreamSpec,
  createBinanceFuturesQuoteStreamSpec,
} from './stream.ts';

export { BINANCE_FUTURES_NATIVES };

/** One `/fapi/v1/ticker/24hr` call returns every active perpetual symbol. */
export const BINANCE_FUTURES_MAX_QUOTE_SYMBOLS = 2_000;

/** `/fapi/v1/exchangeInfo` can exceed 8 MiB uncompressed. */
const EXCHANGE_INFO_MAX_BODY_BYTES = 32 * 1024 * 1024;

/**
 * Binance USDⓈ-M Futures public REST limits: 1,500 candles per request, up to 8 parallel window
 * requests, unbounded history depth.
 */
export const BINANCE_FUTURES_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 60, refillMs: 50 }),
  pageSize: 1_500,
  maxPages: 100,
  parallelRequests: 8,
  history: Object.freeze({ kind: 'unbounded' }),
});

export interface BinanceFuturesProviderOptions {
  readonly baseUrl?: string;
  readonly streamBaseUrl?: string;
  readonly clock?: ProviderClock;
  readonly fetch?: FetchLike;
  readonly limiter?: RateLimiter;
  readonly random?: () => number;
}

function mapSymbolStatus(status: number) {
  return status === 400 ? classifyBinanceFuturesStatus(400) : undefined;
}

export class BinanceFuturesProvider implements MarketProvider {
  readonly source = 'binance_futures' as const;
  readonly natives: readonly Timeframe[] = BINANCE_FUTURES_NATIVES;
  readonly limits: ProviderLimits = BINANCE_FUTURES_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;

  readonly #baseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: BinanceFuturesProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? BINANCE_FUTURES_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    const streamBaseUrl = options.streamBaseUrl ?? BINANCE_FUTURES_STREAM_BASE_URL;
    this.candleStream = createBinanceFuturesCandleStreamSpec({ baseUrl: streamBaseUrl });
    this.quoteStream = createBinanceFuturesQuoteStreamSpec({ baseUrl: streamBaseUrl });

    this.markets = {
      kind: 'listed',
      list: (fetchOptions) => this.#fetchMarkets(fetchOptions),
    };

    this.quotes = {
      maxSymbols: BINANCE_FUTURES_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('binance_futures', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const requested = baseCount(plan, request.limit);
    if (requested > this.limits.pageSize) {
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

    const url = binanceFuturesKlinesUrl(
      request.symbol,
      timeframeInterval(plan.base),
      requested,
      this.#baseUrl,
    );
    const body = await getText(url, this.#httpOptions(options, 'transient', mapSymbolStatus));
    if (!body.ok) return body;

    const parsed = parseBinanceFuturesKlines(body.value);
    if (!parsed.ok) return parsed;
    return { ok: true, value: shapeAnswer(plan, parsed.value, requested, request.limit) };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('binance_futures', request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const interval = timeframeInterval(plan.base);
    const maxCandles = this.limits.pageSize * this.limits.maxPages;
    const requested = Math.min(baseCount(plan, request.max), maxCandles);

    const paged = await pageRangeParallel(
      {
        startMs: request.startMs,
        endMs: request.endMs,
        requested,
        stepMs: nominalMs(plan.base),
        pageSize: this.limits.pageSize,
        parallelRequests: this.limits.parallelRequests,
        maxPages: this.limits.maxPages,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
      async (from, to, limit) => {
        const url = binanceFuturesKlinesRangeUrl(
          request.symbol,
          interval,
          from,
          to,
          limit,
          this.#baseUrl,
        );
        const body = await getText(url, this.#httpOptions(options, 'transient', mapSymbolStatus));
        if (!body.ok) return body;
        return parseBinanceFuturesKlines(body.value);
      },
    );
    if (!paged.ok) return paged;

    return { ok: true, value: shapeAnswer(plan, paged.value, requested, request.max) };
  }

  async #fetchMarkets(options: FetchOptions) {
    const url = binanceFuturesExchangeInfoUrl(this.#baseUrl);
    const body = await getText(url, {
      ...this.#httpOptions(options, 'transient'),
      maxBodyBytes: EXCHANGE_INFO_MAX_BODY_BYTES,
    });
    if (!body.ok) return body;
    return parseBinanceFuturesExchangeInfo(body.value);
  }

  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    if (symbols.length === 0) {
      return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
    }
    const url =
      symbols.length === 1
        ? binanceFuturesTickerUrl(symbols[0], this.#baseUrl)
        : binanceFuturesTickerUrl(undefined, this.#baseUrl);
    const body = await getText(
      url,
      this.#httpOptions(options, 'never', symbols.length === 1 ? mapSymbolStatus : undefined),
    );
    if (!body.ok) return body;
    const parsed = parseBinanceFuturesQuotes(body.value, symbols);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { quotes: parsed.value, rejected: [], failed: [] } };
  }

  #httpOptions(
    options: FetchOptions,
    retry: 'never' | 'transient',
    mapStatus?: (
      status: number,
      headers: Headers,
    ) => ReturnType<typeof classifyBinanceFuturesStatus> | undefined,
  ) {
    return {
      source: this.source,
      retry,
      limiter: this.#limiter,
      lane: options.lane,
      clock: this.#clock,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(this.#fetch !== undefined ? { fetch: this.#fetch } : {}),
      ...(this.#random !== undefined ? { random: this.#random } : {}),
      ...(mapStatus !== undefined ? { mapStatus } : {}),
    };
  }
}

export function createBinanceFuturesProvider(
  options: BinanceFuturesProviderOptions = {},
): BinanceFuturesProvider {
  return new BinanceFuturesProvider(options);
}
