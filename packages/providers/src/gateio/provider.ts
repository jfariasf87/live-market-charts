// Ported from DegenView src/service/market/gateio.rs, src/service/market/live/gateio.rs,
// src/service/watchlist_quotes/quote_stream/gateio.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// Gate.io Spot MarketProvider: natives, planned and lookback-bounded paged candles, market catalog,
// REST quotes and both candle (`spot.candlesticks`) and quote (`spot.tickers`) WebSocket specs.
import { type FoldPlan, shapeAnswer } from '@md/core/market/bucket';
import { sourceNatives } from '@md/core/market/natives';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import {
  type CandleSubscription,
  type CandlesRangeRequest,
  type CandlesRequest,
  type FetchOptions,
  type MarketCatalog,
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
  planForSource,
  type RateLimiter,
  requestedCandles,
  systemClock,
} from '../shared/index.ts';
import {
  classifyGateStatus,
  GATE_MAX_CANDLES,
  GATE_REST_BASE_URL,
  gateCandlesticksUrl,
  gateCurrencyPairsUrl,
  gateInterval,
  gateReachLeft,
  gateTickersUrl,
  parseGateCandles,
  parseGatePairs,
  parseGateQuotes,
} from './parse.ts';
import {
  createGateCandleStreamSpec,
  createGateQuoteStreamSpec,
  GATE_STREAM_URL,
} from './stream.ts';

/** Gate.io's documented native candle intervals (`sourceNatives('gate')`). */
export const GATE_NATIVES: readonly Timeframe[] = sourceNatives('gate');

/**
 * The most symbols one `/spot/tickers` call prices (`provider::chunk_size(DataSource::Gate)`).
 * Gate.io returns every spot market in one response, so a round is one request.
 */
export const GATE_MAX_QUOTE_SYMBOLS = 2_500;

/**
 * Gate.io paging parameters (`gateio.rs::PAGING`): 1,000 rows per request, 8,900 base candles max
 * (keeping clear of Gate.io's 10,000-point lookback refusal), no inter-page pause.
 */
export const GATE_PAGING: PagingConfig = Object.freeze({
  page: 1_000,
  maxCandles: GATE_MAX_CANDLES,
  maxPages: Math.ceil(GATE_MAX_CANDLES / 1_000),
  pauseMs: 0,
});

/**
 * Gate.io Spot public REST limits: 200 requests per 10 s (token bucket with 50 ms refill and burst
 * of 100 staying within the 10 s window across boundaries), 1,000 candles per page, up to 9
 * sequential pages, and an 8,900-candle base history depth.
 */
export const GATE_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 100, refillMs: 50 }),
  pageSize: GATE_PAGING.page,
  maxPages: GATE_PAGING.maxPages ?? 9,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'candles', count: GATE_MAX_CANDLES }),
});

export interface CollectGateCandlesOptions {
  readonly plan: FoldPlan;
  readonly nowMs: EpochMs;
  readonly startMs: EpochMs;
  readonly endMs: EpochMs;
  readonly max: number;
  readonly clock?: ProviderClock;
  readonly signal?: AbortSignal;
}

/**
 * The newest `max` candles of `plan.target` that open in `[startMs, endMs)`, paged back from
 * `endMs` within Gate.io's lookback reach (`gateio.rs::collect`).
 *
 * `fetch(toSeconds, limit)` answers up to `limit` base candles that open at `toSeconds` or before,
 * oldest first.
 */
export async function collectGateCandles(
  options: CollectGateCandlesOptions,
  fetch: (toSeconds: number, limit: number) => Promise<ProviderResult<Candle[]>>,
): Promise<ProviderResult<Candle[]>> {
  const { plan, nowMs, startMs, endMs, max, clock, signal } = options;
  if (max <= 0 || endMs <= startMs) {
    return { ok: true, value: [] };
  }
  // What cannot be reached is not asked for: an answer that fills this is one the reach cut short,
  // so its oldest fold is dropped as a fragment; a shorter one is the market's start.
  const requested = Math.min(
    requestedCandles(GATE_PAGING, plan, max),
    gateReachLeft(nowMs, endMs, plan.base),
  );
  if (requested === 0) {
    return { ok: true, value: [] };
  }
  const paged = await pageBack(
    GATE_PAGING,
    {
      startMs,
      endMs,
      requested,
      ...(clock !== undefined ? { clock } : {}),
      ...(signal !== undefined ? { signal } : {}),
    },
    async (after, wanted) => {
      // A gap in the candles moves `after` back past what was counted: never ask Gate.io for more
      // than it reaches (HTTP 400); the end of history is an empty answer.
      const allowed = Math.min(wanted, gateReachLeft(nowMs, after, plan.base));
      if (allowed === 0) {
        return { ok: true, value: [] };
      }
      // `to` includes the candle that opens at it, in seconds; `after` is exclusive.
      return fetch(Math.trunc((after - 1) / 1_000), allowed);
    },
  );
  if (!paged.ok) return paged;
  return { ok: true, value: shapeAnswer(plan, paged.value, requested, max) };
}

export interface GateProviderOptions {
  /** Override REST API base URL (default `https://api.gateio.ws/api/v4/spot`). */
  readonly baseUrl?: string;
  /** Override WebSocket endpoint URL (default `wss://api.gateio.ws/ws/v4/`). */
  readonly streamUrl?: string;
  /** Injected clock for `now()`, timeouts, retries and limiter waits. Default `systemClock`. */
  readonly clock?: ProviderClock;
  /** Injected fetch transport for deterministic tests. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  /** Shared rate limiter override. Defaults to a limiter created from `GATE_LIMITS.rate`. */
  readonly limiter?: RateLimiter;
  /** Non-negative integer jitter seed for transient retries. */
  readonly random?: () => number;
}

function mapCandlestickStatus(status: number): ReturnType<typeof classifyGateStatus> | undefined {
  return status === 400 ? classifyGateStatus(400) : undefined;
}

/**
 * Gate.io Spot `MarketProvider`.
 *
 * Exposes documented natives, planned and reach-bounded paged candle fetches, the listed spot
 * market catalog, REST quotes (`/spot/tickers`), and both kline (`spot.candlesticks`) and ticker
 * (`spot.tickers`) WebSocket stream specs.
 */
export class GateProvider implements MarketProvider {
  readonly source = 'gate' as const;
  readonly natives: readonly Timeframe[] = GATE_NATIVES;
  readonly limits: ProviderLimits = GATE_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;

  readonly #baseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: GateProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? GATE_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    const streamUrl = options.streamUrl ?? GATE_STREAM_URL;
    this.candleStream = createGateCandleStreamSpec({ url: streamUrl });
    this.quoteStream = createGateQuoteStreamSpec({ url: streamUrl });

    this.markets = {
      kind: 'listed',
      list: (fetchOptions) => this.#fetchMarkets(fetchOptions),
    };

    this.quotes = {
      maxSymbols: GATE_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('gate', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const requested = requestedCandles(GATE_PAGING, plan, request.limit);
    if (requested > GATE_PAGING.page) {
      // More base candles than one request holds: page back from now within Gate.io's reach.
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
    const planned = planForSource('gate', request.timeframe);
    if (!planned.ok) return planned;

    const plan = planned.value;
    return collectGateCandles(
      {
        plan,
        nowMs: this.#clock.now(),
        startMs: request.startMs,
        endMs: request.endMs,
        max: request.max,
        clock: this.#clock,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
      (toSeconds, limit) => this.#fetchPage(request.symbol, plan.base, limit, toSeconds, options),
    );
  }

  async #fetchPage(
    symbol: string,
    base: Timeframe,
    limit: number,
    toSeconds: number | undefined,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const interval = gateInterval(base);
    if (interval === undefined) {
      return { ok: false, error: unsupportedTimeframe('gate', base) };
    }
    const url = gateCandlesticksUrl(symbol, interval, limit, toSeconds, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient', mapCandlestickStatus));
    if (!body.ok) return body;
    return parseGateCandles(body.value, base);
  }

  async #fetchMarkets(options: FetchOptions) {
    const url = gateCurrencyPairsUrl(this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;
    return parseGatePairs(body.value);
  }

  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    if (symbols.length === 0) {
      return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
    }
    // Quotes use `retry: 'never'` (matching `provider.rs::get`): the quotes service owns backoff.
    const url = gateTickersUrl(this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'never'));
    if (!body.ok) return body;
    const parsed = parseGateQuotes(body.value, symbols);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { quotes: parsed.value, rejected: [], failed: [] } };
  }

  #httpOptions(
    options: FetchOptions,
    retry: 'never' | 'transient',
    mapStatus?: (
      status: number,
      headers: Headers,
    ) => ReturnType<typeof classifyGateStatus> | undefined,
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

/** Creates a Gate.io Spot `MarketProvider`. */
export function createGateProvider(options: GateProviderOptions = {}): GateProvider {
  return new GateProvider(options);
}
