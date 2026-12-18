// Ported from DegenView src/service/market/okx.rs, src/service/market/live/okx.rs,
// src/service/watchlist_quotes/quote_stream/okx.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// OKX spot `MarketProvider`: public REST candles (newest and `history-candles` paging), live spot
// market list, batched REST quotes, and candle/ticker WebSocket StreamSpecs.
import { shapeAnswer } from '@md/core/market/bucket';
import type { Candle, EpochMs, SourceId, Timeframe } from '@md/protocol/base';
import {
  type CandleSubscription,
  type CandlesRangeRequest,
  type CandlesRequest,
  type FetchOptions,
  type MarketCatalog,
  type MarketProvider,
  type ProviderLimits,
  type ProviderResult,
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
  mapOkxStatus,
  OKX_BASE_URL,
  OKX_LIMITS,
  OKX_MAX_QUOTE_SYMBOLS,
  OKX_NATIVES,
  okxBar,
  okxInstrumentId,
  parseOkxCandles,
  parseOkxInstruments,
  parseOkxTickers,
} from './parse.ts';
import { createOkxCandleStreamSpec, createOkxQuoteStreamSpec } from './stream.ts';

export interface OkxProviderOptions {
  /** Override REST API base URL (default `https://www.okx.com/api/v5`). */
  readonly baseUrl?: string;
  /** Override business WebSocket URL for candles (default `wss://ws.okx.com/ws/v5/business`). */
  readonly wsBusinessUrl?: string;
  /** Override public WebSocket URL for tickers (default `wss://ws.okx.com/ws/v5/public`). */
  readonly wsPublicUrl?: string;
  /** Injected fetch transport (default `globalThis.fetch`). */
  readonly fetch?: FetchLike;
  /** Injected clock for paging end timestamps, timeouts and limiter waits (default `systemClock`). */
  readonly clock?: ProviderClock;
  /** Shared rate limiter override; defaults to a 100 ms spacing limiter backed by `clock`. */
  readonly limiter?: RateLimiter;
  /** Deterministic jitter source for transient HTTP retry backoff. */
  readonly random?: () => number;
}

/** OKX spot `MarketProvider` implementation. */
export class OkxProvider implements MarketProvider {
  readonly source: SourceId = 'okx';
  readonly natives: readonly Timeframe[] = OKX_NATIVES;
  readonly limits: ProviderLimits = OKX_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;

  readonly #baseUrl: string;
  readonly #fetch?: FetchLike;
  readonly #clock: ProviderClock;
  readonly #limiter: RateLimiter;
  readonly #random?: () => number;
  readonly #paging: PagingConfig;

  constructor(options: OkxProviderOptions = {}) {
    this.#baseUrl = (options.baseUrl ?? OKX_BASE_URL).replace(/\/+$/, '');
    this.#fetch = options.fetch;
    this.#clock = options.clock ?? systemClock;
    this.#limiter = options.limiter ?? createRateLimiter(OKX_LIMITS.rate, this.#clock);
    this.#random = options.random;
    // Spacing between pages is enforced by the shared 100 ms limiter across all lanes.
    this.#paging = pagingFromLimits(OKX_LIMITS);

    this.candleStream = createOkxCandleStreamSpec({ url: options.wsBusinessUrl });
    this.quoteStream = createOkxQuoteStreamSpec({ url: options.wsPublicUrl });

    this.markets = {
      kind: 'listed',
      list: async (fetchOptions) => {
        const text = await getText(`${this.#baseUrl}/public/instruments?instType=SPOT`, {
          source: 'okx',
          retry: 'transient',
          lane: fetchOptions.lane,
          signal: fetchOptions.signal,
          limiter: this.#limiter,
          clock: this.#clock,
          fetch: this.#fetch,
          random: this.#random,
          mapStatus: mapOkxStatus,
        });
        if (!text.ok) return text;
        return parseOkxInstruments(text.value);
      },
    };

    this.quotes = {
      maxSymbols: OKX_MAX_QUOTE_SYMBOLS,
      fetch: async (symbols, fetchOptions) => {
        if (symbols.length === 0) {
          return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
        }
        // Quotes use `retry: 'never'` so the quotes engine owns source backoff.
        const text = await getText(`${this.#baseUrl}/market/tickers?instType=SPOT`, {
          source: 'okx',
          retry: 'never',
          lane: fetchOptions.lane,
          signal: fetchOptions.signal,
          limiter: this.#limiter,
          clock: this.#clock,
          fetch: this.#fetch,
          random: this.#random,
          mapStatus: mapOkxStatus,
        });
        if (!text.ok) return text;
        const parsed = parseOkxTickers(text.value, symbols);
        if (!parsed.ok) return parsed;
        return {
          ok: true,
          value: {
            quotes: parsed.value,
            rejected: [],
            failed: [],
          },
        };
      },
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('okx', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) return { ok: true, value: [] };

    const plan = planned.value;
    const requested = requestedCandles(this.#paging, plan, request.limit);
    if (requested > this.#paging.page) {
      // More base candles than one `/market/candles` request holds: page back from now.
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
      'candles',
      okxInstrumentId(request.symbol),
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
    const planned = planForSource('okx', request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const requested = requestedCandles(this.#paging, plan, request.max);
    const id = okxInstrumentId(request.symbol);
    const candles = await pageBack(
      this.#paging,
      {
        startMs: request.startMs,
        endMs: request.endMs,
        requested,
        clock: this.#clock,
        signal: options.signal,
      },
      (after, wanted) => this.#fetchPage('history-candles', id, plan.base, wanted, after, options),
    );
    if (!candles.ok) return candles;
    return { ok: true, value: shapeAnswer(plan, candles.value, requested, request.max) };
  }

  async #fetchPage(
    endpoint: 'candles' | 'history-candles',
    id: string,
    base: Timeframe,
    limit: number,
    after: EpochMs | undefined,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const bar = okxBar(base);
    if (bar === null) {
      return { ok: false, error: unsupportedTimeframe('okx', base) };
    }
    const afterParam = after === undefined ? '' : `&after=${after}`;
    const url = `${this.#baseUrl}/market/${endpoint}?instId=${encodeURIComponent(id)}&bar=${bar}&limit=${limit}${afterParam}`;
    const text = await getText(url, {
      source: 'okx',
      retry: 'transient',
      lane: options.lane,
      signal: options.signal,
      limiter: this.#limiter,
      clock: this.#clock,
      fetch: this.#fetch,
      random: this.#random,
      mapStatus: mapOkxStatus,
    });
    if (!text.ok) return text;
    return parseOkxCandles(text.value, base);
  }
}

/** Creates an OKX spot `MarketProvider`. */
export function createOkxProvider(options: OkxProviderOptions = {}): OkxProvider {
  return new OkxProvider(options);
}
