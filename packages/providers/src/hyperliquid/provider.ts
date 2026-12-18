// Hyperliquid MarketProvider: main validator DEX + builder-deployed HIP-3 perpetual DEXs via
// POST /info (`meta`, `perpDexs`, `metaAndAssetCtxs`, `candleSnapshot`) and WebSocket streams.
import { baseCount, shapeAnswer } from '@md/core/market/bucket';
import { nominalMs } from '@md/core/market/timeframe';
import type { Candle, Timeframe } from '@md/protocol/base';
import type {
  CandleSubscription,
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
  StreamKline,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';
import {
  createRateLimiter,
  type FetchLike,
  type ProviderClock,
  planForSource,
  postText,
  type RateLimiter,
  systemClock,
} from '../shared/index.ts';
import {
  HYPERLIQUID_INFO_URL,
  HYPERLIQUID_MAX_CANDLES,
  HYPERLIQUID_NATIVES,
  hyperliquidCandleRequestBody,
  hyperliquidInterval,
  parseHyperliquidAssetCtxs,
  parseHyperliquidCandles,
  parseHyperliquidMeta,
  parseHyperliquidPerpDexs,
  splitHyperliquidCoin,
} from './parse.ts';
import {
  createHyperliquidCandleStreamSpec,
  createHyperliquidQuoteStreamSpec,
  HYPERLIQUID_STREAM_URL,
} from './stream.ts';

export { HYPERLIQUID_NATIVES };

export const HYPERLIQUID_MAX_QUOTE_SYMBOLS = 1_000;

/**
 * Hyperliquid public Info API limits: 1,200 weight/min (candleSnapshot weight 20, meta weight 20),
 * 5,000-candle history ceiling per coin/interval.
 */
export const HYPERLIQUID_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'token-bucket', capacity: 30, refillMs: 100 }),
  pageSize: HYPERLIQUID_MAX_CANDLES,
  maxPages: 1,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'candles', count: HYPERLIQUID_MAX_CANDLES }),
});

export interface HyperliquidProviderOptions {
  readonly infoUrl?: string;
  readonly streamUrl?: string;
  readonly clock?: ProviderClock;
  readonly fetch?: FetchLike;
  readonly limiter?: RateLimiter;
  readonly random?: () => number;
}

export class HyperliquidProvider implements MarketProvider {
  readonly source = 'hyperliquid' as const;
  readonly natives: readonly Timeframe[] = HYPERLIQUID_NATIVES;
  readonly limits: ProviderLimits = HYPERLIQUID_LIMITS;
  readonly markets: MarketCatalog;
  readonly quotes: QuoteSource;
  readonly candleStream: StreamSpec<CandleSubscription, StreamKline>;
  readonly quoteStream: StreamSpec<QuoteSubscription, StreamQuote>;

  readonly #infoUrl: string;
  readonly #clock: ProviderClock;
  readonly #fetch: FetchLike | undefined;
  readonly #limiter: RateLimiter;
  readonly #random: (() => number) | undefined;

  constructor(options: HyperliquidProviderOptions = {}) {
    this.#infoUrl = options.infoUrl ?? HYPERLIQUID_INFO_URL;
    this.#clock = options.clock ?? systemClock;
    this.#fetch = options.fetch;
    this.#limiter = options.limiter ?? createRateLimiter(this.limits.rate, this.#clock);
    this.#random = options.random;

    const streamUrl = options.streamUrl ?? HYPERLIQUID_STREAM_URL;
    this.candleStream = createHyperliquidCandleStreamSpec({ streamUrl });
    this.quoteStream = createHyperliquidQuoteStreamSpec({ streamUrl });

    this.markets = {
      kind: 'listed',
      list: (fetchOptions) => this.#fetchMarkets(fetchOptions),
    };

    this.quotes = {
      maxSymbols: HYPERLIQUID_MAX_QUOTE_SYMBOLS,
      fetch: (symbols, fetchOptions) => this.#fetchQuotes(symbols, fetchOptions),
    };
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('hyperliquid', request.timeframe);
    if (!planned.ok) return planned;
    if (request.limit <= 0) return { ok: true, value: [] };

    const plan = planned.value;
    const requested = Math.min(baseCount(plan, request.limit), HYPERLIQUID_MAX_CANDLES);
    const endTime = this.#clock.now();
    const startTime = Math.max(0, endTime - requested * nominalMs(plan.base));
    const body = await postText(
      this.#infoUrl,
      JSON.stringify(
        hyperliquidCandleRequestBody(
          request.symbol,
          hyperliquidInterval(plan.base),
          startTime,
          endTime,
        ),
      ),
      this.#httpOptions(options, 'transient'),
    );
    if (!body.ok) return body;

    const parsed = parseHyperliquidCandles(body.value);
    if (!parsed.ok) return parsed;
    return { ok: true, value: shapeAnswer(plan, parsed.value, requested, request.limit) };
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    const planned = planForSource('hyperliquid', request.timeframe);
    if (!planned.ok) return planned;
    if (request.max <= 0 || request.endMs <= request.startMs) return { ok: true, value: [] };

    const plan = planned.value;
    const requested = Math.min(baseCount(plan, request.max), HYPERLIQUID_MAX_CANDLES);
    const spanStart = Math.max(request.startMs, request.endMs - requested * nominalMs(plan.base));
    const body = await postText(
      this.#infoUrl,
      JSON.stringify(
        hyperliquidCandleRequestBody(
          request.symbol,
          hyperliquidInterval(plan.base),
          spanStart,
          request.endMs - 1,
        ),
      ),
      this.#httpOptions(options, 'transient'),
    );
    if (!body.ok) return body;

    const parsed = parseHyperliquidCandles(body.value);
    if (!parsed.ok) return parsed;
    const bounded = parsed.value.filter(
      (candle) => candle.openTime >= request.startMs && candle.openTime < request.endMs,
    );
    return { ok: true, value: shapeAnswer(plan, bounded, requested, request.max) };
  }

  async #fetchMarkets(options: FetchOptions): Promise<ProviderResult<MarketListing[]>> {
    // Main validator-operated DEX first.
    const mainBody = await postText(
      this.#infoUrl,
      JSON.stringify({ type: 'meta' }),
      this.#httpOptions(options, 'transient'),
    );
    if (!mainBody.ok) return mainBody;
    const mainParsed = parseHyperliquidMeta(mainBody.value);
    if (!mainParsed.ok) return mainParsed;

    const listings: MarketListing[] = [...mainParsed.value];
    const seen = new Set(listings.map((item) => item.market.symbol));

    // Discover builder-deployed HIP-3 DEXs; if perpDexs fails, still return main DEX markets.
    const dexsBody = await postText(
      this.#infoUrl,
      JSON.stringify({ type: 'perpDexs' }),
      this.#httpOptions(options, 'never'),
    );
    if (dexsBody.ok) {
      const dexs = parseHyperliquidPerpDexs(dexsBody.value);
      if (dexs.ok) {
        for (const dex of dexs.value) {
          if (options.signal?.aborted) break;
          const dexBody = await postText(
            this.#infoUrl,
            JSON.stringify({ type: 'meta', dex: dex.name }),
            this.#httpOptions(options, 'never'),
          );
          if (!dexBody.ok) continue;
          const parsedDex = parseHyperliquidMeta(dexBody.value, dex);
          if (!parsedDex.ok) continue;
          for (const listing of parsedDex.value) {
            if (!seen.has(listing.market.symbol)) {
              seen.add(listing.market.symbol);
              listings.push(listing);
            }
          }
        }
      }
    }

    return { ok: true, value: listings };
  }

  async #fetchQuotes(
    symbols: readonly string[],
    options: FetchOptions,
  ): Promise<ProviderResult<QuoteOutcome>> {
    if (symbols.length === 0) {
      return { ok: true, value: { quotes: new Map(), rejected: [], failed: [] } };
    }

    // Group symbols by DEX (undefined = main DEX; 'xyz', 'km', etc. = HIP-3 DEX).
    const byDex = new Map<string | undefined, string[]>();
    for (const symbol of symbols) {
      const { dex } = splitHyperliquidCoin(symbol);
      const list = byDex.get(dex);
      if (list !== undefined) list.push(symbol);
      else byDex.set(dex, [symbol]);
    }

    const quotes = new Map<string, SourceQuote>();
    const failed: FailedQuotes[] = [];
    const nowMs = this.#clock.now();

    for (const [dex, group] of byDex) {
      const payload =
        dex === undefined ? { type: 'metaAndAssetCtxs' } : { type: 'metaAndAssetCtxs', dex };
      const body = await postText(
        this.#infoUrl,
        JSON.stringify(payload),
        this.#httpOptions(options, 'never'),
      );
      if (!body.ok) {
        failed.push({ symbols: group, error: body.error });
        continue;
      }
      const parsed = parseHyperliquidAssetCtxs(body.value, group, dex, nowMs);
      if (!parsed.ok) {
        failed.push({ symbols: group, error: parsed.error });
        continue;
      }
      for (const [asked, quote] of parsed.value) {
        quotes.set(asked, quote);
      }
    }

    return { ok: true, value: { quotes, rejected: [], failed } };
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

export function createHyperliquidProvider(
  options: HyperliquidProviderOptions = {},
): HyperliquidProvider {
  return new HyperliquidProvider(options);
}
