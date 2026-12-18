// Ported from DegenView src/service/market/polymarket.rs (GPL-3.0-only).
// Polymarket MarketProvider: probability line charts, Gamma search & trending events, CLOB REST
// quotes, and keyless CLOB public market WebSocket stream.
import type { Candle, Timeframe } from '@md/protocol/base';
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
  createRateLimiter,
  type FetchLike,
  getText,
  type ProviderClock,
  type RateLimiter,
  systemClock,
} from '../shared/index.ts';
import {
  downsampleCandles,
  isValidPolymarketTokenId,
  POLYMARKET_CLOB_BASE_URL,
  POLYMARKET_GAMMA_BASE_URL,
  parsePolymarketAsk,
  parsePolymarketHistory,
  parsePolymarketSearch,
  parsePolymarketTrending,
  polymarketAskUrl,
  polymarketHistoryUrl,
  polymarketSearchUrl,
  polymarketTrendingUrl,
  polymarketWindow,
  replaceLastPrice,
} from './parse.ts';
import { createPolymarketQuoteStreamSpec, POLYMARKET_STREAM_URL } from './stream.ts';

export const POLYMARKET_MAX_QUOTE_SYMBOLS = 200;

export const POLYMARKET_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 30, refillMs: 100 }),
  pageSize: 1_000,
  maxPages: 1,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'duration', ms: 364 * 86_400_000 }),
});

export interface PolymarketProviderOptions {
  readonly gammaBaseUrl?: string;
  readonly clobBaseUrl?: string;
  readonly streamUrl?: string;
  readonly clock?: ProviderClock;
  readonly fetch?: FetchLike;
  readonly limiter?: RateLimiter;
  readonly random?: () => number;
}

export class PolymarketProvider implements MarketProvider {
  readonly source = 'polymarket' as const;
  readonly natives: readonly Timeframe[] = Object.freeze([]);
  readonly limits: ProviderLimits = POLYMARKET_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;

  readonly #gammaBaseUrl: string;
  readonly #clobBaseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: PolymarketProviderOptions = {}) {
    this.#gammaBaseUrl = options.gammaBaseUrl ?? POLYMARKET_GAMMA_BASE_URL;
    this.#clobBaseUrl = options.clobBaseUrl ?? POLYMARKET_CLOB_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    this.quoteStream = createPolymarketQuoteStreamSpec({
      streamUrl: options.streamUrl ?? POLYMARKET_STREAM_URL,
    });

    this.markets = {
      kind: 'searched',
      search: (query, fetchOptions) => this.#searchMarkets(query, 50, fetchOptions),
    };

    this.quotes = {
      maxSymbols: POLYMARKET_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    if (request.limit <= 0) return { ok: true, value: [] };
    const window = polymarketWindow(request.timeframe);
    const url = polymarketHistoryUrl(request.symbol, window, this.#clobBaseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;

    const parsed = parsePolymarketHistory(body.value, window.spanMs, this.#clock.now());
    if (!parsed.ok) return parsed;

    const thinned = downsampleCandles(parsed.value, request.limit);
    const ask = await this.#fetchCurrentAsk(request.symbol, options);
    return { ok: true, value: ask !== undefined ? replaceLastPrice(thinned, ask) : thinned };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    // Prediction-market lines have no older paging beyond the current line window.
    const recent = await this.fetchCandles(
      { symbol: request.symbol, timeframe: request.timeframe, limit: request.max },
      options,
    );
    if (!recent.ok) return recent;
    return {
      ok: true,
      value: recent.value.filter(
        (candle) => candle.openTime >= request.startMs && candle.openTime < request.endMs,
      ),
    };
  }

  /** Fetches the top active Polymarket events by 24h volume (`polymarket.rs::trending`). */
  async fetchTrending(
    limit: number,
    options: FetchOptions,
  ): Promise<ProviderResult<MarketListing[]>> {
    const url = polymarketTrendingUrl(Math.max(1, Math.min(limit, 50)), this.#gammaBaseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;
    return parsePolymarketTrending(body.value);
  }

  async #searchMarkets(
    query: string,
    limit: number,
    options: FetchOptions,
  ): Promise<ProviderResult<MarketListing[]>> {
    const trimmed = query.trim();
    if (trimmed === '') {
      return this.fetchTrending(Math.min(limit, 20), options);
    }
    const url = polymarketSearchUrl(trimmed, 10, this.#gammaBaseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;
    const parsed = parsePolymarketSearch(body.value);
    if (!parsed.ok) return parsed;
    return { ok: true, value: parsed.value.slice(0, Math.max(limit, 1)) };
  }

  async #fetchCurrentAsk(tokenId: string, options: FetchOptions): Promise<number | undefined> {
    const url = polymarketAskUrl(tokenId, this.#clobBaseUrl);
    const body = await getText(url, this.#httpOptions(options, 'never'));
    if (!body.ok) return undefined;
    return parsePolymarketAsk(body.value);
  }

  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    if (symbols.length === 0) {
      return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
    }
    const quotes = new Map<string, SourceQuote>();
    const rejected: string[] = [];
    const failed: FailedQuotes[] = [];
    const nowMs = this.#clock.now();

    for (const asked of symbols) {
      if (!isValidPolymarketTokenId(asked)) {
        rejected.push(asked);
        continue;
      }
      const url = polymarketAskUrl(asked, this.#clobBaseUrl);
      const body = await getText(url, this.#httpOptions(options, 'never'));
      if (!body.ok) {
        if (body.error.kind === 'unknown_market') {
          rejected.push(asked);
        } else {
          failed.push({ symbols: [asked], error: body.error });
        }
        continue;
      }
      const price = parsePolymarketAsk(body.value);
      if (price !== undefined && price > 0) {
        quotes.set(asked, { price, time: nowMs });
      }
    }
    return { ok: true, value: { quotes, rejected, failed } };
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

export function createPolymarketProvider(
  options: PolymarketProviderOptions = {},
): PolymarketProvider {
  return new PolymarketProvider(options);
}
