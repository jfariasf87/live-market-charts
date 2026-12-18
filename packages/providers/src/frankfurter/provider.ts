// Frankfurter v2 MarketProvider: daily central-bank FX & precious-metal reference rates.
// No intraday timeframes, no volume, no WebSocket streams.
import { baseCount, shapeAnswer } from '@md/core/market/bucket';
import type { Candle, Timeframe } from '@md/protocol/base';
import type {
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
  extractFrankfurterQuotes,
  FRANKFURTER_NATIVES,
  FRANKFURTER_REST_BASE_URL,
  formatIsoDateUtc,
  frankfurterCurrenciesUrl,
  frankfurterRatesUrl,
  frankfurterRowsToCandles,
  invalidFrankfurterPairError,
  parseFrankfurterCurrencies,
  parseFrankfurterPair,
  parseFrankfurterRates,
} from './parse.ts';

export { FRANKFURTER_NATIVES };

const DAY_MS = 86_400_000;
const MAX_HISTORY_YEARS_DAYS = 30 * 365;
/** The first day Frankfurter has rates for: the ECB's reference rates begin on 1999-01-04. */
export const FRANKFURTER_FIRST_DAY_MS = 915_408_000_000;

/** The calendar days that hold `count` daily rates: business days, weekends and holidays. */
function calendarDaysFor(count: number): number {
  return Math.min(Math.ceil(count * 1.6) + 14, MAX_HISTORY_YEARS_DAYS);
}
/** Lookback window for quotes: covers weekends and multi-day bank holidays plus prior day ref. */
const QUOTE_LOOKBACK_DAYS = 14;

export const FRANKFURTER_MAX_QUOTE_SYMBOLS = 200;

export const FRANKFURTER_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 30, refillMs: 100 }),
  pageSize: 3_650,
  maxPages: 10,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'unbounded' }),
});

export interface FrankfurterProviderOptions {
  readonly baseUrl?: string;
  readonly clock?: ProviderClock;
  readonly fetch?: FetchLike;
  readonly limiter?: RateLimiter;
  readonly random?: () => number;
}

export class FrankfurterProvider implements MarketProvider {
  readonly source = 'frankfurter' as const;
  readonly natives: readonly Timeframe[] = FRANKFURTER_NATIVES;
  readonly limits: ProviderLimits = FRANKFURTER_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;

  readonly #baseUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: FrankfurterProviderOptions = {}) {
    this.#baseUrl = options.baseUrl ?? FRANKFURTER_REST_BASE_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    this.markets = {
      kind: 'listed',
      list: (fetchOptions) => this.#fetchMarkets(fetchOptions),
    };

    this.quotes = {
      maxSymbols: FRANKFURTER_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('frankfurter', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) return { ok: true, value: [] };

    const pair = parseFrankfurterPair(request.symbol);
    if (pair === undefined) {
      return { ok: false, error: invalidFrankfurterPairError(request.symbol) };
    }
    const [base, quote] = pair;
    const plan = planned.value;
    const requested = baseCount(plan, request.limit);
    const nowMs = this.#clock.now();
    const from = formatIsoDateUtc(nowMs - calendarDaysFor(requested) * DAY_MS);
    const to = formatIsoDateUtc(nowMs);

    const url = frankfurterRatesUrl(base, [quote], { from, to }, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;

    const rows = parseFrankfurterRates(body.value);
    if (!rows.ok) return rows;
    const daily = frankfurterRowsToCandles(rows.value, base, quote);
    return { ok: true, value: shapeAnswer(plan, daily, requested, request.limit) };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('frankfurter', request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) return { ok: true, value: [] };

    const pair = parseFrankfurterPair(request.symbol);
    if (pair === undefined) {
      return { ok: false, error: invalidFrankfurterPairError(request.symbol) };
    }
    const [base, quote] = pair;
    const plan = planned.value;
    const requested = baseCount(plan, request.max);
    // Only the days that can hold `max` rates, and none before the first: a range back to 1970
    // makes Frankfurter read decades of rates, 25 s for a pair it has not cached, past the
    // request's deadline. A window with no rates answers empty, the start of the pair's history.
    const startMs = Math.max(
      request.startMs,
      request.endMs - calendarDaysFor(requested) * DAY_MS,
      FRANKFURTER_FIRST_DAY_MS,
    );
    if (request.endMs <= startMs) return { ok: true, value: [] };
    const from = formatIsoDateUtc(startMs);
    const to = formatIsoDateUtc(request.endMs - 1);

    const url = frankfurterRatesUrl(base, [quote], { from, to }, this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;

    const rows = parseFrankfurterRates(body.value);
    if (!rows.ok) return rows;
    const daily = frankfurterRowsToCandles(rows.value, base, quote).filter(
      (candle) => candle.openTime >= request.startMs && candle.openTime < request.endMs,
    );
    return { ok: true, value: shapeAnswer(plan, daily, requested, request.max) };
  }

  async #fetchMarkets(options: FetchOptions) {
    const url = frankfurterCurrenciesUrl(this.#baseUrl);
    const body = await getText(url, this.#httpOptions(options, 'transient'));
    if (!body.ok) return body;
    return parseFrankfurterCurrencies(body.value);
  }

  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    if (symbols.length === 0) {
      return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
    }

    const byBase = new Map<
      string,
      Array<{ readonly asked: string; readonly base: string; readonly quote: string }>
    >();
    const rejected: string[] = [];

    for (const asked of symbols) {
      const pair = parseFrankfurterPair(asked);
      if (pair === undefined) {
        rejected.push(asked);
        continue;
      }
      const [base, quote] = pair;
      const list = byBase.get(base);
      const entry = { asked, base, quote };
      if (list !== undefined) list.push(entry);
      else byBase.set(base, [entry]);
    }

    const nowMs = this.#clock.now();
    const from = formatIsoDateUtc(nowMs - QUOTE_LOOKBACK_DAYS * DAY_MS);
    const to = formatIsoDateUtc(nowMs);
    const quotes = new Map<string, SourceQuote>();
    const failed: FailedQuotes[] = [];

    for (const [base, targets] of byBase) {
      const uniqueQuotes = [...new Set(targets.map((t) => t.quote))];
      const url = frankfurterRatesUrl(base, uniqueQuotes, { from, to }, this.#baseUrl);
      const body = await getText(url, this.#httpOptions(options, 'never'));
      if (!body.ok) {
        failed.push({ symbols: targets.map((t) => t.asked), error: body.error });
        continue;
      }
      const parsed = parseFrankfurterRates(body.value);
      if (!parsed.ok) {
        failed.push({ symbols: targets.map((t) => t.asked), error: parsed.error });
        continue;
      }
      const extracted = extractFrankfurterQuotes(parsed.value, targets);
      for (const [asked, quote] of extracted) {
        quotes.set(asked, quote);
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

export function createFrankfurterProvider(
  options: FrankfurterProviderOptions = {},
): FrankfurterProvider {
  return new FrankfurterProvider(options);
}
