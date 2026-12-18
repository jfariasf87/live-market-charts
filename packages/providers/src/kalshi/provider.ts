// Ported from DegenView src/service/market/kalshi.rs (GPL-3.0-only).
// Kalshi MarketProvider: probability lines, 12h-cached `/series` search + open events, keyless
// REST quotes, and optional signed WebSocket v2 ticker stream when the user saves credentials.
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import type { ProviderErrorKind } from '@md/protocol/market';
import {
  type CandlesRangeRequest,
  type CandlesRequest,
  type FailedQuotes,
  type FetchOptions,
  type MarketCatalog,
  type MarketListing,
  type MarketProvider,
  otherError,
  type ProviderLimits,
  type ProviderResult,
  type QuoteOutcome,
  type QuoteSource,
  type QuoteSubscription,
  type SourceQuote,
  type StreamQuote,
  type StreamSpec,
} from '../provider/index.ts';
import {
  createRateLimiter,
  type FetchLike,
  getText,
  type ProviderClock,
  type RateLimiter,
  systemClock,
} from '../shared/index.ts';
import { buildKalshiAuthHeaders, isValidKalshiPrivateKey, type KalshiCredentials } from './auth.ts';
import {
  downsampleCandles,
  KALSHI_REST_BASE_URL,
  type KalshiSeries,
  kalshiCandlesticksUrl,
  kalshiEventResults,
  kalshiEventsUrl,
  kalshiMarketUrl,
  kalshiSeriesUrl,
  kalshiWindow,
  parseKalshiCandlesticks,
  parseKalshiMarketAsk,
  parseKalshiSeriesList,
  rankKalshiSeries,
  replaceLastPrice,
  splitKalshiSymbol,
} from './parse.ts';
import { createKalshiQuoteStreamSpec, KALSHI_STREAM_URL, kalshiMarketTicker } from './stream.ts';

const SERIES_CACHE_TTL_MS = 12 * 3_600 * 1_000;
const SERIES_MAX_BODY_BYTES = 32 * 1024 * 1024;
export const KALSHI_MAX_QUOTE_SYMBOLS = 100;

export const KALSHI_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 20, refillMs: 100 }),
  pageSize: 1_000,
  maxPages: 1,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'duration', ms: 364 * 86_400_000 }),
});

export interface KalshiProviderOptions {
  readonly baseUrl?: string;
  readonly streamUrl?: string;
  readonly getCredentials?: () => KalshiCredentials | undefined;
  readonly clock?: ProviderClock;
  readonly fetch?: FetchLike;
  readonly limiter?: RateLimiter;
  readonly random?: () => number;
}

export class KalshiProvider implements MarketProvider {
  readonly source = 'kalshi' as const;
  readonly natives: readonly Timeframe[] = Object.freeze([]);
  readonly limits: ProviderLimits = KALSHI_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;

  readonly #baseUrl: string;
  readonly #getCredentials: () => KalshiCredentials | undefined;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;
  readonly #quoteStreamSpec: StreamSpec<QuoteSubscription, StreamQuote>;
  #seriesCache: { readonly fetchedAt: EpochMs; readonly list: readonly KalshiSeries[] } | undefined;

  constructor(options: KalshiProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? KALSHI_REST_BASE_URL;
    this.#getCredentials = options.getCredentials ?? (() => undefined);
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    this.#quoteStreamSpec = createKalshiQuoteStreamSpec({
      streamUrl: options.streamUrl ?? KALSHI_STREAM_URL,
      getCredentials: this.#getCredentials,
      clock: this.#clock,
    });

    this.markets = {
      kind: 'searched',
      search: (query, fetchOptions) => this.#searchMarkets(query, 50, fetchOptions),
    };

    this.quotes = {
      maxSymbols: KALSHI_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  /**
   * Exposes the authenticated WebSocket ticker stream only when Kalshi API credentials are saved;
   * otherwise `undefined` so `QuotesService` uses keyless REST polling.
   */
  get quoteStream(): StreamSpec<QuoteSubscription, StreamQuote> | undefined {
    return this.#getCredentials() !== undefined ? this.#quoteStreamSpec : undefined;
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    if (request.limit <= 0) return { ok: true, value: [] };
    const split = splitKalshiSymbol(request.symbol);
    if (split === undefined) {
      return { ok: false, error: otherError('kalshi', 'Unrecognized Kalshi market id') };
    }
    const [series, market] = split;
    const [period, spanSec] = kalshiWindow(request.timeframe);
    const nowSec = Math.trunc(this.#clock.now() / 1_000);
    const url = kalshiCandlesticksUrl(
      series,
      market,
      Math.max(0, nowSec - spanSec),
      nowSec,
      period,
      this.#baseUrl,
    );
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;

    const parsed = parseKalshiCandlesticks(body.value);
    if (!parsed.ok) return parsed;
    const thinned = downsampleCandles(parsed.value, request.limit);
    const ask = await this.#fetchCurrentAsk(market, options);
    return { ok: true, value: ask !== undefined ? replaceLastPrice(thinned, ask) : thinned };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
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

  async #seriesList(options: FetchOptions): Promise<ProviderResult<readonly KalshiSeries[]>> {
    const nowMs = this.#clock.now();
    if (
      this.#seriesCache !== undefined &&
      nowMs - this.#seriesCache.fetchedAt < SERIES_CACHE_TTL_MS
    ) {
      return { ok: true, value: this.#seriesCache.list };
    }
    const url = kalshiSeriesUrl(this.#baseUrl);
    const body = await getText(url, {
      ...this.#httpOptions(options, 'transient'),
      maxBodyBytes: SERIES_MAX_BODY_BYTES,
    });
    if (!body.ok) return body;
    const parsed = parseKalshiSeriesList(body.value);
    if (!parsed.ok) return parsed;
    this.#seriesCache = { fetchedAt: nowMs, list: parsed.value };
    return { ok: true, value: parsed.value };
  }

  async #openEvents(
    seriesTicker: string | undefined,
    limit: number,
    options: FetchOptions,
  ): Promise<ProviderResult<unknown[]>> {
    const url = kalshiEventsUrl(seriesTicker, limit, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;
    try {
      const parsed: unknown = JSON.parse(body.value);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        Array.isArray((parsed as { events?: unknown }).events)
      ) {
        return { ok: true, value: (parsed as { events: unknown[] }).events };
      }
      return { ok: true, value: [] };
    } catch (error) {
      return {
        ok: false,
        error: otherError('kalshi', error instanceof Error ? error.message : String(error)),
      };
    }
  }

  async #searchMarkets(
    query: string,
    limit: number,
    options: FetchOptions,
  ): Promise<ProviderResult<MarketListing[]>> {
    const trimmed = query.trim();
    if (trimmed === '') {
      const events = await this.#openEvents(undefined, Math.min(limit, 20), options);
      if (!events.ok) return events;
      const results: MarketListing[] = [];
      for (const event of events.value) {
        results.push(...kalshiEventResults(event));
      }
      return { ok: true, value: results.slice(0, Math.max(limit, 1)) };
    }

    const series = await this.#seriesList(options);
    if (!series.ok) return series;
    const matches = rankKalshiSeries(series.value, trimmed, 8);
    const results: MarketListing[] = [];
    for (const matched of matches) {
      const events = await this.#openEvents(matched.ticker, 20, options);
      if (!events.ok) return events;
      for (const event of events.value) {
        results.push(...kalshiEventResults(event, matched.ticker, matched.title));
      }
    }
    return { ok: true, value: results.slice(0, Math.max(limit, 1)) };
  }

  async #fetchCurrentAsk(market: string, options: FetchOptions): Promise<number | undefined> {
    const url = kalshiMarketUrl(market, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'never'));
    if (!body.ok) return undefined;
    return parseKalshiMarketAsk(body.value);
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
      const market = kalshiMarketTicker(asked);
      if (market === '') {
        rejected.push(asked);
        continue;
      }
      const url = kalshiMarketUrl(market, this.#baseUrl);
      const body = await getText(url, this.#httpOptions(options, 'never'));
      if (!body.ok) {
        if (body.error.kind === 'unknown_market') {
          rejected.push(asked);
        } else {
          failed.push({ symbols: [asked], error: body.error });
        }
        continue;
      }
      const price = parseKalshiMarketAsk(body.value);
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

export type KalshiCredentialsTestResult =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly kind: ProviderErrorKind; readonly message: string };

/** Verifies Kalshi credentials against an authenticated REST endpoint (`/portfolio/balance`). */
export async function testKalshiCredentials(
  credentials: KalshiCredentials,
  options: {
    readonly baseUrl?: string;
    readonly fetch?: FetchLike;
    readonly clock?: ProviderClock;
  } = {},
): Promise<KalshiCredentialsTestResult> {
  if (!isValidKalshiPrivateKey(credentials.privateKeyPem)) {
    return {
      ok: false,
      kind: 'missing_key',
      message: 'Private key must be a valid RSA or Ed25519 PEM private key.',
    };
  }
  const clock = options.clock ?? systemClock;
  const baseUrl = (options.baseUrl ?? KALSHI_REST_BASE_URL).replace(/\/$/, '');
  const path = '/trade-api/v2/portfolio/balance';
  const url = `${baseUrl}/portfolio/balance`;
  const headers = buildKalshiAuthHeaders(credentials, 'GET', path, clock.now());
  const transport = options.fetch ?? globalThis.fetch;
  try {
    const response = await transport(url, { method: 'GET', headers });
    if (response.ok) {
      return { ok: true, message: 'Connected to Kalshi authenticated API.' };
    }
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        kind: 'missing_key',
        message: 'Kalshi rejected the key ID or private key.',
      };
    }
    if (response.status === 429) {
      return { ok: false, kind: 'rate_limited', message: 'Kalshi asked us to slow down.' };
    }
    return { ok: false, kind: 'network', message: `Kalshi returned HTTP ${response.status}.` };
  } catch (error) {
    return {
      ok: false,
      kind: 'network',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export function createKalshiProvider(options: KalshiProviderOptions = {}): KalshiProvider {
  return new KalshiProvider(options);
}
