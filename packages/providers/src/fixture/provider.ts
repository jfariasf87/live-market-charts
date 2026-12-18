// Deterministic fixture `MarketProvider` backed by the Knuth MMIX LCG walk (bit-for-bit equal
// to `@md/testkit/candles`) and a controllable stream (`push`, `drop`, `fail`), for D-10, D-11
// and end-to-end tests.
import {
  bucketStartMs,
  nextBucketStartMs,
  shapeAnswer,
  shapeWindowAnswer,
} from '@md/core/market/bucket';
import { nominalMs } from '@md/core/market/timeframe';
import type { Candle, EpochMs, SourceId, Timeframe } from '@md/protocol/base';
import type { ProviderErrorKind } from '@md/protocol/market';
import {
  type CandleSubscription,
  type CandlesRangeRequest,
  type CandlesRequest,
  type FetchOptions,
  type MarketCatalog,
  type MarketListing,
  type MarketProvider,
  type ProviderError,
  type ProviderLimits,
  type ProviderResult,
  type QuoteOutcome,
  type QuoteSource,
  type QuoteSubscription,
  type SourceQuote,
  type StreamKline,
  type StreamQuote,
  type StreamSpec,
  unknownMarketError,
} from '../provider/index.ts';
import {
  createRateLimiter,
  ManualClock,
  type ProviderClock,
  pagingFromLimits,
  planForNatives,
  type RateLimiter,
  requestedCandles,
} from '../shared/index.ts';
import { FixtureLcg, stepCandle, symbolSeed } from './lcg.ts';
import {
  createFixtureCandleStreamSpec,
  createFixtureQuoteStreamSpec,
  FixtureStream,
  fixtureErrorForKind,
} from './stream.ts';

/** 2024-01-01T00:00:00Z (Monday): aligned to every timeframe grid from 1m through 1Y. */
export const DEFAULT_FIXTURE_START_MS: EpochMs = Date.UTC(2024, 0, 1);

/** Default native candle intervals served directly by `FixtureProvider` (others fold). */
export const DEFAULT_FIXTURE_NATIVES: readonly Timeframe[] = Object.freeze([
  '1m',
  '5m',
  '15m',
  '1h',
  '4h',
  '1D',
]);

/** Default fixture provider limits: fast spacing, realistic page bounds. */
export const DEFAULT_FIXTURE_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'spacing', gapMs: 0 }),
  pageSize: 500,
  maxPages: 20,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'unbounded' }),
});

const DEFAULT_HISTORY_BARS = 2_000;
const INITIAL_PRICE = 100;

function defaultMarkets(source: SourceId): readonly MarketListing[] {
  return [
    {
      market: { source, symbol: 'BTCUSDT' },
      symbol: 'BTCUSDT',
      base: 'BTC',
      quote: 'USDT',
      kind: 'spot',
    },
    {
      market: { source, symbol: 'ETHUSDT' },
      symbol: 'ETHUSDT',
      base: 'ETH',
      quote: 'USDT',
      kind: 'spot',
    },
    {
      market: { source, symbol: 'SOLUSDT' },
      symbol: 'SOLUSDT',
      base: 'SOL',
      quote: 'USDT',
      kind: 'spot',
    },
  ];
}

export interface FixtureProviderOptions {
  /** Provider `SourceId`. Default `'binance'`. */
  readonly source?: SourceId;
  /** Native timeframes served directly (shortest first). Default `DEFAULT_FIXTURE_NATIVES`. */
  readonly natives?: readonly Timeframe[];
  /** Rate and paging limits. Default `DEFAULT_FIXTURE_LIMITS`. */
  readonly limits?: Partial<ProviderLimits>;
  /** Clock controlling "now" and rate-limiter waits. Default deterministic `ManualClock`. */
  readonly clock?: ProviderClock;
  /**
   * Explicit history start in UTC ms. When omitted, each base timeframe starts `historyBars`
   * buckets before the clock's initial timestamp so any clock (including wall time) stays O(N).
   */
  readonly startMs?: EpochMs;
  /** Bars of history generated before initial `clock.now()` when `startMs` is omitted. Default 2000. */
  readonly historyBars?: number;
  /** Fixed LCG seed used for every symbol; when omitted, each symbol uses `fnv1a64(symbol)`. */
  readonly seed?: bigint;
  /** Listed markets returned by `markets.list`. */
  readonly markets?: readonly MarketListing[];
  /** When `true`, symbols absent from `markets` fail with `unknown_market`. Default `false`. */
  readonly strictMarkets?: boolean;
  /** Base URL used in `candleStream` and `quoteStream` specs. */
  readonly streamUrl?: string;
}

interface SeriesCache {
  readonly originMs: EpochMs;
  readonly lcg: FixtureLcg;
  readonly bars: Candle[];
  nextOpenMs: EpochMs;
  lastClose: number;
}

/**
 * Deterministic `MarketProvider` backed by the corpus LCG walk, with a controllable `stream`
 * (`push`, `drop`, `fail`) and optional REST failure injection (`setFailure`).
 */
export class FixtureProvider implements MarketProvider {
  readonly source: SourceId;
  readonly natives: readonly Timeframe[];
  readonly limits: ProviderLimits;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;
  readonly stream: FixtureStream;

  readonly #clock: ProviderClock;
  readonly #limiter: RateLimiter;
  readonly #initialNowMs: EpochMs;
  readonly #explicitStartMs: EpochMs | undefined;
  readonly #historyBars: number;
  readonly #fixedSeed: bigint | undefined;
  readonly #listings: readonly MarketListing[];
  readonly #strictMarkets: boolean;
  readonly #series = new Map<string, SeriesCache>();
  #restFailure: ProviderError | null = null;

  constructor(options: FixtureProviderOptions = {}) {
    this.source = options.source ?? 'binance';
    this.natives = Object.freeze([...(options.natives ?? DEFAULT_FIXTURE_NATIVES)]);
    this.limits = Object.freeze({
      ...DEFAULT_FIXTURE_LIMITS,
      ...options.limits,
    });
    this.#clock =
      options.clock ?? new ManualClock(DEFAULT_FIXTURE_START_MS + DEFAULT_HISTORY_BARS * 60_000);
    this.#limiter = createRateLimiter(this.limits.rate, this.#clock);
    this.#initialNowMs = this.#clock.now();
    this.#explicitStartMs = options.startMs;
    this.#historyBars = Math.max(1, options.historyBars ?? DEFAULT_HISTORY_BARS);
    this.#fixedSeed = options.seed;
    this.#listings = options.markets ? [...options.markets] : defaultMarkets(this.source);
    this.#strictMarkets = options.strictMarkets ?? false;

    const streamBase = options.streamUrl ?? 'ws://fixture.local';
    this.stream = new FixtureStream(this.source);
    this.candleStream = createFixtureCandleStreamSpec({ baseUrl: `${streamBase}/kline` });
    this.quoteStream = createFixtureQuoteStreamSpec({ baseUrl: `${streamBase}/quote` });

    this.markets = {
      kind: 'listed',
      list: async (fetchOptions) => {
        await this.#waitGate(fetchOptions);
        if (this.#restFailure !== null) {
          return { ok: false, error: this.#restFailure };
        }
        return { ok: true, value: [...this.#listings] };
      },
    };

    this.quotes = {
      maxSymbols: 100,
      fetch: async (symbols, fetchOptions) => {
        await this.#waitGate(fetchOptions);
        if (this.#restFailure !== null) {
          return { ok: false, error: this.#restFailure };
        }
        return { ok: true, value: this.#buildQuotes(symbols) };
      },
    };
  }

  /** Convenience delegate to `this.stream.push(kline)`. */
  push(kline: StreamKline): void {
    this.stream.push(kline);
  }

  /** Convenience delegate to `this.stream.pushQuote(quote)`. */
  pushQuote(quote: StreamQuote): void {
    this.stream.pushQuote(quote);
  }

  /** Convenience delegate to `this.stream.drop()`. */
  drop(): void {
    this.stream.drop();
  }

  /** Convenience delegate to `this.stream.fail(kind, message)`. */
  fail(kind: ProviderErrorKind, message?: string): void {
    this.stream.fail(kind, message);
  }

  /** Injects or clears (`null`) a REST error returned by `fetchCandles`, `fetchCandlesRange`, `markets`, and `quotes`. */
  setFailure(failure: ProviderError | ProviderErrorKind | null, message?: string): void {
    if (failure === null) {
      this.#restFailure = null;
    } else if (typeof failure === 'string') {
      this.#restFailure = fixtureErrorForKind(this.source, failure, message);
    } else {
      this.#restFailure = failure;
    }
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    await this.#waitGate(options);
    if (this.#restFailure !== null) {
      return { ok: false, error: this.#restFailure };
    }
    const unknown = this.#checkSymbol(request.symbol);
    if (unknown !== undefined) return { ok: false, error: unknown };

    const planned = planForNatives(this.source, this.natives, request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) return { ok: true, value: [] };

    const plan = planned.value;
    const paging = pagingFromLimits(this.limits);
    const requested = requestedCandles(paging, plan, request.limit);
    const nowMs = this.#clock.now();
    const allBase = this.#baseCandlesUntil(request.symbol, plan.base, nowMs);
    const slice = allBase.length > requested ? allBase.slice(allBase.length - requested) : allBase;
    return { ok: true, value: shapeAnswer(plan, slice, requested, request.limit) };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    await this.#waitGate(options);
    if (this.#restFailure !== null) {
      return { ok: false, error: this.#restFailure };
    }
    const unknown = this.#checkSymbol(request.symbol);
    if (unknown !== undefined) return { ok: false, error: unknown };

    const planned = planForNatives(this.source, this.natives, request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) {
      return { ok: true, value: [] };
    }

    const plan = planned.value;
    const paging = pagingFromLimits(this.limits);
    const requested = requestedCandles(paging, plan, request.max);
    const ceilingMs = Math.min(request.endMs, this.#clock.now() + 1);
    const allBase = this.#baseCandlesUntil(request.symbol, plan.base, ceilingMs);
    const inRange = allBase.filter(
      (candle) => candle.openTime >= request.startMs && candle.openTime < request.endMs,
    );
    const slice = inRange.length > requested ? inRange.slice(inRange.length - requested) : inRange;
    return {
      ok: true,
      value: shapeWindowAnswer(plan, slice, requested, request.startMs, request.max),
    };
  }

  async #waitGate(options: FetchOptions): Promise<void> {
    if (options.signal?.aborted) {
      throw options.signal.reason;
    }
    await this.#limiter.acquire(options.lane, options.signal);
    if (options.signal?.aborted) {
      throw options.signal.reason;
    }
  }

  #checkSymbol(symbol: string): ProviderError | undefined {
    if (!this.#strictMarkets) return undefined;
    const exists = this.#listings.some((entry) => entry.market.symbol === symbol);
    if (!exists) {
      return unknownMarketError(this.source, `Fixture provider does not list ${symbol}`);
    }
    return undefined;
  }

  #originFor(base: Timeframe): EpochMs {
    if (this.#explicitStartMs !== undefined) {
      return bucketStartMs(base, this.#explicitStartMs);
    }
    const step = nominalMs(base);
    const approx = Math.max(0, this.#initialNowMs - this.#historyBars * step);
    return bucketStartMs(base, approx);
  }

  #seriesFor(symbol: string, base: Timeframe): SeriesCache {
    const key = `${symbol}\u0000${base}`;
    const existing = this.#series.get(key);
    if (existing !== undefined) return existing;
    const originMs = this.#originFor(base);
    const seed = this.#fixedSeed ?? symbolSeed(symbol);
    const created: SeriesCache = {
      originMs,
      lcg: new FixtureLcg(seed),
      bars: [],
      nextOpenMs: originMs,
      lastClose: INITIAL_PRICE,
    };
    this.#series.set(key, created);
    return created;
  }

  #baseCandlesUntil(symbol: string, base: Timeframe, endExclusiveMs: EpochMs): readonly Candle[] {
    const series = this.#seriesFor(symbol, base);
    while (series.nextOpenMs < endExclusiveMs) {
      const openTime = series.nextOpenMs;
      const nextOpen = nextBucketStartMs(base, openTime);
      const candle = stepCandle(series.lcg, series.lastClose, openTime, nextOpen - 1);
      series.bars.push(candle);
      series.lastClose = candle.close;
      series.nextOpenMs = nextOpen;
    }
    // If endExclusiveMs is older than the latest cached bar, return only bars opening before it.
    const last = series.bars.at(-1);
    if (last === undefined || last.openTime < endExclusiveMs) {
      return series.bars;
    }
    let lo = 0;
    let hi = series.bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const bar = series.bars[mid];
      if (bar !== undefined && bar.openTime < endExclusiveMs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return series.bars.slice(0, lo);
  }

  #buildQuotes(symbols: readonly string[]): QuoteOutcome {
    const quotes = new Map<string, SourceQuote>();
    const rejected: string[] = [];
    const base = this.natives[0] ?? '1m';
    const nowMs = this.#clock.now();

    for (const symbol of symbols) {
      if (this.#checkSymbol(symbol) !== undefined) {
        rejected.push(symbol);
        continue;
      }
      const bars = this.#baseCandlesUntil(symbol, base, nowMs);
      const latest = bars.at(-1);
      if (latest === undefined) continue;
      const reference = bars[Math.max(0, bars.length - 25)] ?? latest;
      quotes.set(symbol, {
        price: latest.close,
        referencePrice: reference.open,
        volume24h: latest.volume * 24,
        volumeUnit: 'base',
        time: latest.closeTime,
      });
    }
    return { quotes, rejected, failed: [] };
  }
}

/** Factory creating a deterministic `FixtureProvider`. */
export function createFixtureProvider(options: FixtureProviderOptions = {}): FixtureProvider {
  return new FixtureProvider(options);
}
