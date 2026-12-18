// Ported from DegenView src/service/market/mexc.rs, src/service/market/live/mexc.rs and
// src/service/watchlist_quotes/provider.rs (GPL-3.0-only).
// MEXC Spot MarketProvider: natives, planned single/window-paged candles, market catalog,
// whole-market REST 24h quotes and the protobuf kline WebSocket spec.
import { shapeAnswer } from '@md/core/market/bucket';
import { sourceNatives } from '@md/core/market/natives';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import {
  type CandleSubscription,
  type CandlesRangeRequest,
  type CandlesRequest,
  type FetchOptions,
  type MarketCatalog,
  type MarketProvider,
  type ProviderError,
  type ProviderLimits,
  type ProviderResult,
  type QuoteOutcome,
  type QuoteSource,
  type StreamKline,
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
  classifyMexcKlineStatus,
  MEXC_REST_BASE_URL,
  mexcExchangeInfoUrl,
  mexcInterval,
  mexcKlinesUrl,
  mexcTickerUrl,
  mexcWindowBefore,
  parseMexcExchangeInfo,
  parseMexcKlines,
  parseMexcQuotes,
} from './parse.ts';
import { createMexcCandleStreamSpec, MEXC_STREAM_URL } from './stream.ts';

/** MEXC's 10 native candle intervals (`sourceNatives('mexc')`). */
export const MEXC_NATIVES: readonly Timeframe[] = sourceNatives('mexc');

/** One `/api/v3/ticker/24hr` call answers every spot market (`provider::chunk_size`). */
export const MEXC_MAX_QUOTE_SYMBOLS = 2_500;

/**
 * `/api/v3/exchangeInfo` carries every MEXC spot market and its filters uncompressed and can
 * exceed the default 8 MiB ceiling.
 */
const EXCHANGE_INFO_MAX_BODY_BYTES = 32 * 1024 * 1024;

/**
 * MEXC Spot public REST limits (`mexc.rs::PAGING`): 500 rows per request, up to 20,000 base
 * candles (40 sequential window pages, no inter-page pause), unbounded history depth, and a token
 * bucket sized for MEXC's 500 req / 10 s public IP allowance so a full 40-page fetch bursts
 * without stalling.
 */
export const MEXC_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 50, refillMs: 20 }),
  pageSize: 500,
  maxPages: 40,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'unbounded' }),
});

/** Paging configuration derived from `MEXC_LIMITS` (500 per page, 20,000 max base candles). */
export const MEXC_PAGING: PagingConfig = Object.freeze(pagingFromLimits(MEXC_LIMITS, 0));

export interface MexcProviderOptions {
  /** Override REST API origin (default `https://api.mexc.com`). */
  readonly baseUrl?: string;
  /** Override WebSocket stream URL (default `wss://wbs-api.mexc.com/ws`). */
  readonly streamUrl?: string;
  /** Injected clock for `now()`, timeouts, retries and limiter waits. Default `systemClock`. */
  readonly clock?: ProviderClock;
  /** Injected fetch transport for deterministic tests. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  /** Shared rate limiter override. Defaults to a limiter created from `MEXC_LIMITS.rate`. */
  readonly limiter?: RateLimiter;
  /** Non-negative integer jitter seed for transient retries. */
  readonly random?: () => number;
}

function mapKlineStatus(status: number): ProviderError | undefined {
  return status === 400 ? classifyMexcKlineStatus(400) : undefined;
}

/**
 * MEXC Spot `MarketProvider`.
 *
 * MEXC has a protobuf kline WebSocket (`candleStream`) and whole-market REST 24h quotes (`quotes`),
 * and no ticker WebSocket (`quoteStream` is omitted, matching DegenView's
 * `DataSource::QUOTE_STREAMS`).
 */
export class MexcProvider implements MarketProvider {
  readonly source = 'mexc' as const;
  readonly natives: readonly Timeframe[] = MEXC_NATIVES;
  readonly limits: ProviderLimits = MEXC_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;

  readonly #baseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: MexcProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? MEXC_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    this.candleStream = createMexcCandleStreamSpec({
      url: options.streamUrl ?? MEXC_STREAM_URL,
    });

    this.markets = {
      kind: 'listed',
      list: (fetchOptions) => this.#fetchMarkets(fetchOptions),
    };

    this.quotes = {
      maxSymbols: MEXC_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('mexc', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const requested = requestedCandles(MEXC_PAGING, plan, request.limit);
    if (requested > MEXC_PAGING.page) {
      // More base candles than one request holds: page back from now in start/end windows.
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

    const rows = await this.#fetchPage(request.symbol, plan.base, requested, undefined, options);
    if (!rows.ok) return rows;
    return { ok: true, value: shapeAnswer(plan, rows.value, requested, request.limit) };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('mexc', request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const requested = requestedCandles(MEXC_PAGING, plan, request.max);
    const paged = await pageBack(
      MEXC_PAGING,
      {
        startMs: request.startMs,
        endMs: request.endMs,
        requested,
        clock: this.#clock,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
      async (after, wanted) => {
        const window = mexcWindowBefore(after, wanted, plan.base);
        if (window[0] >= window[1]) {
          return { ok: true, value: [] };
        }
        return this.#fetchPage(request.symbol, plan.base, wanted, window, options);
      },
    );
    if (!paged.ok) return paged;

    return { ok: true, value: shapeAnswer(plan, paged.value, requested, request.max) };
  }

  async #fetchPage(
    symbol: string,
    base: Timeframe,
    limit: number,
    window: readonly [EpochMs, EpochMs] | undefined,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const interval = mexcInterval(base);
    if (interval === undefined) {
      return { ok: false, error: unsupportedTimeframe('mexc', base) };
    }
    const url = mexcKlinesUrl(symbol, interval, limit, window, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient', mapKlineStatus));
    if (!body.ok) return body;
    return parseMexcKlines(body.value, base);
  }

  async #fetchMarkets(options: FetchOptions) {
    const url = mexcExchangeInfoUrl(this.#baseUrl);
    const body = await getText(url, {
      ...this.#httpOptions(options, 'transient'),
      maxBodyBytes: EXCHANGE_INFO_MAX_BODY_BYTES,
    });
    if (!body.ok) return body;
    return parseMexcExchangeInfo(body.value);
  }

  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    if (symbols.length === 0) {
      return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
    }

    // One `/api/v3/ticker/24hr` call answers every spot market regardless of count; quotes use
    // `retry: 'never'` (matching `provider.rs::get`) so the quotes service owns backoff.
    const url = mexcTickerUrl(this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'never'));
    if (!body.ok) return body;

    const parsed = parseMexcQuotes(body.value, symbols);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { quotes: parsed.value, rejected: [], failed: [] } };
  }

  #httpOptions(
    options: FetchOptions,
    retry: 'never' | 'transient',
    mapStatus?: (status: number, headers: Headers) => ProviderError | undefined,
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

/** Creates a MEXC Spot `MarketProvider`. */
export function createMexcProvider(options: MexcProviderOptions = {}): MexcProvider {
  return new MexcProvider(options);
}
