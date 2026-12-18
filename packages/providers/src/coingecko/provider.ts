// Ported from DegenView src/service/market/coingecko.rs (GPL-3.0-only).
// CoinGecko `MarketProvider`: folds `/market_chart` price samples into candles with 4 s request
// spacing, no 1m support, no older-history paging, and per-query `/search`.
import { sourceNatives } from '@md/core/market/natives';
import type { Candle, Timeframe } from '@md/protocol/base';
import {
  type CandlesRequest,
  type FetchOptions,
  type MarketCatalog,
  type MarketProvider,
  type ProviderLimits,
  type ProviderResult,
  unsupportedTimeframe,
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
  COINGECKO_REST_BASE_URL,
  coingeckoMarketChartUrl,
  coingeckoSearchUrl,
  foldCoinGeckoPrices,
  parseCoinGeckoPrices,
  parseCoinGeckoSearch,
} from './parse.ts';
import { COINGECKO_MAX_HISTORY_DAYS, chartDays } from './samples.ts';

const DAY_MS = 86_400_000;

/** CoinGecko has no native candles: every supported timeframe is built from price samples. */
export const COINGECKO_NATIVES: readonly Timeframe[] = sourceNatives('coin_gecko');

/** Minimum gap between CoinGecko public API requests (`rate_limit::coingecko`, 4 s). */
export const COINGECKO_RATE_GAP_MS = 4_000;

/**
 * CoinGecko public REST limits: 4 s spacing between requests, single-request window (up to 90 days
 * of hourly samples = 2,160 candles), no older-history paging, 365-day maximum history depth.
 */
export const COINGECKO_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'spacing', gapMs: COINGECKO_RATE_GAP_MS }),
  pageSize: 2_160,
  maxPages: 1,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'duration', ms: COINGECKO_MAX_HISTORY_DAYS * DAY_MS }),
});

export interface CoinGeckoProviderOptions {
  /** Override REST API base URL (default `https://api.coingecko.com/api/v3`). */
  readonly baseUrl?: string;
  /** Injected clock for `now()`, timeouts and limiter waits. Default `systemClock`. */
  readonly clock?: ProviderClock;
  /** Injected fetch transport for deterministic tests. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  /** Shared rate limiter override. Defaults to a 4 s spacing limiter. */
  readonly limiter?: RateLimiter;
}

/**
 * CoinGecko `MarketProvider`.
 *
 * CoinGecko has no older-history paging (`fetchCandlesRange` is omitted), no REST quotes, and no
 * WebSocket streams (`quotes`, `candleStream` and `quoteStream` are omitted).
 */
export class CoinGeckoProvider implements MarketProvider {
  readonly source = 'coin_gecko' as const;
  readonly natives: readonly Timeframe[] = COINGECKO_NATIVES;
  readonly limits: ProviderLimits = COINGECKO_LIMITS;
  readonly markets: MarketCatalog;

  readonly #baseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;

  constructor(options: CoinGeckoProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? COINGECKO_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);

    this.markets = {
      kind: 'searched',
      search: (query, fetchOptions) => this.#searchMarkets(query, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const days = chartDays(request.timeframe, Math.max(0, request.limit));
    if (days === null) {
      return { ok: false, error: unsupportedTimeframe('coin_gecko', request.timeframe) };
    }
    if (request.limit <= 0) {
      return { ok: true, value: [] };
    }

    const url = coingeckoMarketChartUrl(request.symbol, days, this.#baseUrl);
    // `retry: 'never'` matches DegenView (`coingecko.rs`): strict 4 s spacing means callers own
    // backoff instead of burning extra slots inside a call.
    const body = await getText(url, this.#httpOptions(options));
    if (!body.ok) return body;

    const prices = parseCoinGeckoPrices(body.value);
    if (!prices.ok) return prices;

    const candles = foldCoinGeckoPrices(prices.value, request.timeframe);
    const start = Math.max(0, candles.length - request.limit);
    return { ok: true, value: candles.slice(start) };
  }

  async #searchMarkets(query: string, options: FetchOptions) {
    const trimmed = query.trim();
    if (trimmed === '') {
      return { ok: true as const, value: [] };
    }
    const url = coingeckoSearchUrl(trimmed, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options));
    if (!body.ok) return body;
    return parseCoinGeckoSearch(body.value);
  }

  #httpOptions(options: FetchOptions) {
    return {
      source: this.source,
      retry: 'never' as const,
      limiter: this.#limiter,
      lane: options.lane,
      clock: this.#clock,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(this.#fetch !== undefined ? { fetch: this.#fetch } : {}),
    };
  }
}

/** Creates a CoinGecko `MarketProvider`. */
export function createCoinGeckoProvider(options: CoinGeckoProviderOptions = {}): CoinGeckoProvider {
  return new CoinGeckoProvider(options);
}
