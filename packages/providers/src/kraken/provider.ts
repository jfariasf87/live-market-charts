// Ported from DegenView src/service/market/kraken.rs, src/service/market/live/kraken.rs,
// src/service/watchlist_quotes/quote_stream/kraken.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// Kraken Spot MarketProvider: natives, planned OHLC fetches (720-bar window), market list,
// batched REST ticker quotes, and WebSocket v2 candle + quote stream specs.
import { baseCount, shapeAnswer } from '@md/core/market/bucket';
import type { Candle, Timeframe } from '@md/protocol/base';
import {
  type CandleSubscription,
  type CandlesRangeRequest,
  type CandlesRequest,
  type FailedQuotes,
  type FetchOptions,
  type MarketCatalog,
  type MarketProvider,
  type ProviderLimits,
  type ProviderResult,
  type QuoteOutcome,
  type QuoteSource,
  type QuoteSubscription,
  type SourceQuote,
  type StreamKline,
  type StreamQuote,
  type StreamSpec,
  unsupportedTimeframe,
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
  KRAKEN_BARS,
  KRAKEN_NATIVES,
  KRAKEN_REST_BASE_URL,
  krakenAssetPairsUrl,
  krakenInterval,
  krakenOhlcUrl,
  krakenTickerUrl,
  krakenWindow,
  newestCandles,
  parseKrakenOhlc,
  parseKrakenPairs,
  parseKrakenQuotes,
} from './parse.ts';
import {
  createKrakenCandleStreamSpec,
  createKrakenQuoteStreamSpec,
  KRAKEN_STREAM_URL,
} from './stream.ts';

/** The most symbols one `/Ticker` batch carries (`provider.rs::chunk_size`). */
export const KRAKEN_MAX_QUOTE_SYMBOLS = 100;

/**
 * Kraken public REST limits: bursts of up to 9 requests then 1 per 6 seconds (measured in
 * DegenView), 720 candles per `/OHLC` response with no older paging past them (`history: 720`).
 */
export const KRAKEN_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 9, refillMs: 6_000 }),
  pageSize: KRAKEN_BARS,
  maxPages: 1,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'candles', count: KRAKEN_BARS }),
});

export interface KrakenProviderOptions {
  /** Override REST API base URL (default `https://api.kraken.com/0/public`). */
  readonly baseUrl?: string;
  /** Override WebSocket v2 URL (default `wss://ws.kraken.com/v2`). */
  readonly streamUrl?: string;
  /** Injected clock for `now()`, timeouts, retries and limiter waits. Default `systemClock`. */
  readonly clock?: ProviderClock;
  /** Injected fetch transport for deterministic tests. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  /** Shared rate limiter override. Defaults to a limiter created from `KRAKEN_LIMITS.rate`. */
  readonly limiter?: RateLimiter;
  /** Non-negative integer jitter seed for transient retries. */
  readonly random?: () => number;
}

/**
 * Kraken Spot `MarketProvider`.
 *
 * Serves Kraken's 7 native intervals (folding weeks, months and years from days), up to 720 base
 * candles per `/OHLC` call, the online `/AssetPairs` catalog under common tickers (`BTC`, `DOGE`),
 * batched `/Ticker` quotes, and WebSocket v2 `ohlc` and `ticker` streams.
 */
export class KrakenProvider implements MarketProvider {
  readonly source = 'kraken' as const;
  readonly natives: readonly Timeframe[] = KRAKEN_NATIVES;
  readonly limits: ProviderLimits = KRAKEN_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;

  readonly #baseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: KrakenProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? KRAKEN_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    const streamUrl = options.streamUrl ?? KRAKEN_STREAM_URL;
    this.candleStream = createKrakenCandleStreamSpec({ url: streamUrl });
    this.quoteStream = createKrakenQuoteStreamSpec({ url: streamUrl });

    this.markets = {
      kind: 'listed',
      list: (fetchOptions) => this.#fetchMarkets(fetchOptions),
    };

    this.quotes = {
      maxSymbols: KRAKEN_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('kraken', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const requested = Math.min(baseCount(plan, request.limit), KRAKEN_BARS);
    const rows = await this.#fetchOhlc(request.symbol, plan.base, requested, options);
    if (!rows.ok) return rows;

    return {
      ok: true,
      value: shapeAnswer(plan, newestCandles(rows.value, requested), requested, request.limit),
    };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('kraken', request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    // Ask for the full 720-bar window (no `since`) and slice `[startMs, endMs)` locally.
    const rows = await this.#fetchOhlc(request.symbol, plan.base, undefined, options);
    if (!rows.ok) return rows;

    return {
      ok: true,
      value: krakenWindow(plan, rows.value, request.startMs, request.endMs, request.max),
    };
  }

  async #fetchOhlc(
    symbol: string,
    base: Timeframe,
    recent: number | undefined,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const minutes = krakenInterval(base);
    if (minutes === undefined) {
      return { ok: false, error: unsupportedTimeframe('kraken', base) };
    }

    // Keep small tail refreshes light with `since`; full fetches omit `since` to get all 720 bars.
    const sinceSec =
      recent !== undefined && recent < KRAKEN_BARS
        ? Math.trunc(this.#clock.now() / 1_000) - (recent + 1) * minutes * 60
        : undefined;
    const url = krakenOhlcUrl(symbol, minutes, sinceSec, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;
    return parseKrakenOhlc(body.value, base);
  }

  async #fetchMarkets(options: FetchOptions) {
    const url = krakenAssetPairsUrl(this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;
    return parseKrakenPairs(body.value);
  }

  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    if (symbols.length === 0) {
      return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
    }

    // Single batch (<= maxSymbols): return whole-batch failures directly so the quotes service
    // can bisect an `unknown_market` refusal or back off on `rate_limited`.
    if (symbols.length <= KRAKEN_MAX_QUOTE_SYMBOLS) {
      const batch = await this.#fetchQuoteBatch(symbols, options);
      if (!batch.ok) return batch;
      return { ok: true, value: { quotes: batch.value, rejected: [], failed: [] } };
    }

    // Defensive chunking when a caller exceeds `maxSymbols`: keep good batches and record per-chunk
    // failures without losing already-fetched prices.
    const quotes = new Map<string, SourceQuote>();
    const failed: FailedQuotes[] = [];
    for (let index = 0; index < symbols.length; index += KRAKEN_MAX_QUOTE_SYMBOLS) {
      const chunk = symbols.slice(index, index + KRAKEN_MAX_QUOTE_SYMBOLS);
      const batch = await this.#fetchQuoteBatch(chunk, options);
      if (batch.ok) {
        for (const [symbol, quote] of batch.value) {
          quotes.set(symbol, quote);
        }
      } else {
        failed.push({ symbols: chunk, error: batch.error });
        if (batch.error.kind === 'rate_limited' || batch.error.kind === 'region_blocked') {
          const rest = symbols.slice(index + KRAKEN_MAX_QUOTE_SYMBOLS);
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
    const url = krakenTickerUrl(symbols, this.#baseUrl);
    // Quotes use `retry: 'never'` (matching `provider.rs::get`): the quotes service owns backoff
    // and symbol-refusal bisection.
    const body = await getText(url, this.#httpOptions(options, 'never'));
    if (!body.ok) return body;
    return parseKrakenQuotes(body.value, symbols, this.#clock.now());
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

/** Creates a Kraken Spot `MarketProvider`. */
export function createKrakenProvider(options: KrakenProviderOptions = {}): KrakenProvider {
  return new KrakenProvider(options);
}
