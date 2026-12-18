// Ported from DegenView src/service/market/binance.rs, src/service/market/live/binance.rs and
// src/service/watchlist_quotes/provider.rs (GPL-3.0-only).
// Binance Spot MarketProvider: natives, planned single/parallel-paged candles, market catalog,
// batched REST mini-ticker quotes and the combined kline WebSocket spec.
import { baseCount, shapeAnswer } from '@md/core/market/bucket';
import { sourceNatives } from '@md/core/market/natives';
import { nominalMs, timeframeInterval } from '@md/core/market/timeframe';
import type { Candle, Timeframe } from '@md/protocol/base';
import type {
  CandleSubscription,
  CandlesRangeRequest,
  CandlesRequest,
  FailedQuotes,
  FetchOptions,
  MarketCatalog,
  MarketProvider,
  ProviderLimits,
  ProviderResult,
  QuoteOutcome,
  QuoteSource,
  SourceQuote,
  StreamKline,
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
  BINANCE_REST_BASE_URL,
  binanceExchangeInfoUrl,
  binanceKlinesRangeUrl,
  binanceKlinesUrl,
  binanceTickerUrl,
  classifyBinanceStatus,
  parseBinanceExchangeInfo,
  parseBinanceKlines,
  parseBinanceQuotes,
} from './parse.ts';
import { BINANCE_STREAM_BASE_URL, createBinanceCandleStreamSpec } from './stream.ts';

/** Binance's native candle intervals (`sourceNatives('binance')`; `3d` is excluded). */
export const BINANCE_NATIVES: readonly Timeframe[] = sourceNatives('binance');

/** The most symbols one `/api/v3/ticker/24hr` batch carries (`provider::chunk_size`). */
export const BINANCE_MAX_QUOTE_SYMBOLS = 100;

/**
 * `/api/v3/exchangeInfo` carries every symbol and its filter table uncompressed and routinely
 * exceeds the default 8 MiB response ceiling.
 */
const EXCHANGE_INFO_MAX_BODY_BYTES = 32 * 1024 * 1024;

/**
 * Binance Spot public REST limits: 1,000 candles per request, up to 8 parallel window requests,
 * unbounded history depth, and a token bucket sized to stay within Binance's public IP allowance
 * while keeping parallel bursts immediate.
 */
export const BINANCE_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 60, refillMs: 50 }),
  pageSize: 1_000,
  maxPages: 100,
  parallelRequests: 8,
  history: Object.freeze({ kind: 'unbounded' }),
});

export interface BinanceProviderOptions {
  /** Override REST API origin (default `https://api.binance.com`). */
  readonly baseUrl?: string;
  /** Override WebSocket stream origin (default `wss://stream.binance.com`). */
  readonly streamBaseUrl?: string;
  /** Injected clock for `now()`, timeouts, retries and limiter waits. Default `systemClock`. */
  readonly clock?: ProviderClock;
  /** Injected fetch transport for deterministic tests. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  /** Shared rate limiter override. Defaults to a limiter created from `BINANCE_LIMITS.rate`. */
  readonly limiter?: RateLimiter;
  /** Non-negative integer jitter seed for transient retries. */
  readonly random?: () => number;
}

function mapSymbolStatus(status: number): ReturnType<typeof classifyBinanceStatus> | undefined {
  return status === 400 ? classifyBinanceStatus(400) : undefined;
}

/**
 * Binance Spot `MarketProvider`.
 *
 * Binance has a kline WebSocket (`candleStream`) and REST mini-ticker quotes (`quotes`), and no
 * ticker WebSocket (`quoteStream` is omitted, matching DegenView's `DataSource::QUOTE_STREAMS`).
 */
export class BinanceProvider implements MarketProvider {
  readonly source = 'binance' as const;
  readonly natives: readonly Timeframe[] = BINANCE_NATIVES;
  readonly limits: ProviderLimits = BINANCE_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;

  readonly #baseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: BinanceProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? BINANCE_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    this.candleStream = createBinanceCandleStreamSpec({
      baseUrl: options.streamBaseUrl ?? BINANCE_STREAM_BASE_URL,
    });

    this.markets = {
      kind: 'listed',
      list: (fetchOptions) => this.#fetchMarkets(fetchOptions),
    };

    this.quotes = {
      maxSymbols: BINANCE_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('binance', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const requested = baseCount(plan, request.limit);
    if (requested > this.limits.pageSize) {
      // More finer candles than one request holds: page back from now in parallel windows.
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

    const url = binanceKlinesUrl(
      request.symbol,
      timeframeInterval(plan.base),
      requested,
      this.#baseUrl,
    );
    const body = await getText(url, this.#httpOptions(options, 'transient', mapSymbolStatus));
    if (!body.ok) return body;

    const parsed = parseBinanceKlines(body.value);
    if (!parsed.ok) return parsed;
    return { ok: true, value: shapeAnswer(plan, parsed.value, requested, request.limit) };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('binance', request.timeframe);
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
        const url = binanceKlinesRangeUrl(request.symbol, interval, from, to, limit, this.#baseUrl);
        const body = await getText(url, this.#httpOptions(options, 'transient', mapSymbolStatus));
        if (!body.ok) return body;
        return parseBinanceKlines(body.value);
      },
    );
    if (!paged.ok) return paged;

    return { ok: true, value: shapeAnswer(plan, paged.value, requested, request.max) };
  }

  async #fetchMarkets(options: FetchOptions) {
    const url = binanceExchangeInfoUrl(this.#baseUrl);
    const body = await getText(url, {
      ...this.#httpOptions(options, 'transient'),
      maxBodyBytes: EXCHANGE_INFO_MAX_BODY_BYTES,
    });
    if (!body.ok) return body;
    return parseBinanceExchangeInfo(body.value);
  }

  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    if (symbols.length === 0) {
      return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
    }

    // Standard single-batch call (<= maxSymbols): a whole-batch failure (including HTTP 400
    // `unknown_market`) is returned as an error so the quotes service can bisect or back off.
    if (symbols.length <= BINANCE_MAX_QUOTE_SYMBOLS) {
      const batch = await this.#fetchQuoteBatch(symbols, options);
      if (!batch.ok) return batch;
      return { ok: true, value: { quotes: batch.value, rejected: [], failed: [] } };
    }

    // Defensive chunking when a caller exceeds `maxSymbols`: keep good batches and report partial
    // failures per batch instead of losing already-fetched prices.
    const quotes = new Map<string, SourceQuote>();
    const failed: FailedQuotes[] = [];
    for (let index = 0; index < symbols.length; index += BINANCE_MAX_QUOTE_SYMBOLS) {
      const chunk = symbols.slice(index, index + BINANCE_MAX_QUOTE_SYMBOLS);
      const batch = await this.#fetchQuoteBatch(chunk, options);
      if (batch.ok) {
        for (const [symbol, quote] of batch.value) {
          quotes.set(symbol, quote);
        }
      } else {
        failed.push({ symbols: chunk, error: batch.error });
        if (batch.error.kind === 'rate_limited' || batch.error.kind === 'region_blocked') {
          const rest = symbols.slice(index + BINANCE_MAX_QUOTE_SYMBOLS);
          if (rest.length > 0) {
            failed.push({ symbols: rest, error: batch.error });
          }
          break;
        }
      }
    }
    return { ok: true, value: { quotes, rejected: [], failed } };
  }

  async #fetchQuoteBatch(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<Map<string, SourceQuote>>> {
    const url = binanceTickerUrl(symbols, this.#baseUrl);
    // Quotes use `retry: 'never'` (matching `provider.rs::get`): the quotes service owns backoff
    // and symbol-refusal bisection.
    const body = await getText(url, this.#httpOptions(options, 'never', mapSymbolStatus));
    if (!body.ok) return body;
    return parseBinanceQuotes(body.value, symbols);
  }

  #httpOptions(
    options: FetchOptions,
    retry: 'never' | 'transient',
    mapStatus?: (
      status: number,
      headers: Headers,
    ) => ReturnType<typeof classifyBinanceStatus> | undefined,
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

/** Creates a Binance Spot `MarketProvider`. */
export function createBinanceProvider(options: BinanceProviderOptions = {}): BinanceProvider {
  return new BinanceProvider(options);
}
