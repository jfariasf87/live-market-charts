// Ported from DegenView src/service/mod.rs, src/service/market/error.rs, src/model/watchlist/quote.rs and src/model/market/history/mod.rs (GPL-3.0-only).
// Market data on the wire: search hits, quotes, candle pages and provider health, and the routes
// that serve them. Shapes only: ranking, identity keys and timeframe parsing live in @md/core.
import { z } from 'zod';
import {
  Candle,
  EpochMs,
  MarketRef,
  SourceId,
  Timeframe,
  UNCONFIRMED_CLOSE_TIME,
} from '../base/index.ts';
import { hasControlCharacter, QueryEpochMs, queryInt, SecretState } from '../rest/conventions.ts';
import { defineRoutes } from '../route/index.ts';

/** The sources whose prices are probabilities in 0…1 (DegenView's `DataSource::is_prediction_market`). */
export const PREDICTION_SOURCES = ['polymarket', 'kalshi'] as const satisfies readonly SourceId[];

/** Whether `source` quotes probabilities rather than prices. */
export function isPredictionSource(source: SourceId): boolean {
  return (PREDICTION_SOURCES as readonly SourceId[]).includes(source);
}

// MARK: Errors

/**
 * Why a provider gave nothing, as DegenView's `ProviderError` variants and
 * `provider::classify_status` tell them apart. Decide on the kind, never on the message.
 */
export const PROVIDER_ERROR_KINDS = [
  /** The request failed or the provider answered an error status (`Network`). */
  'network',
  /** The provider answered with something other than what it documents (`Data`). */
  'data',
  /** No API key is saved for a provider that needs one (`MissingKey`: Alpaca, CoinMarketCap). */
  'missing_key',
  /** No candle of the provider reaches the timeframe (`UnsupportedInterval`). */
  'unsupported_timeframe',
  /** HTTP 429 or the provider's own rate-limit code (`is_rate_limited`). */
  'rate_limited',
  /** The provider refuses the server's country (Bybit and Gate.io HTTP 403). */
  'region_blocked',
  /** A documented symbol-level refusal: Binance or Alpaca 400, Coinbase 404 (`Rejected`). */
  'unknown_market',
  /** The connector is turned off in Settings ▸ Connectors. */
  'disabled',
  /** The provider has nothing for this market, interval or range, in its own words (`Other`). */
  'other',
] as const;
export const ProviderErrorKind = z.enum(PROVIDER_ERROR_KINDS);
export type ProviderErrorKind = z.infer<typeof ProviderErrorKind>;

/** A provider's failure as the user sees it: the kind, and DegenView's message for it. */
export const ProviderFailure = z.object({
  source: SourceId,
  kind: ProviderErrorKind,
  /** Written for the user: "Polymarket has no 1m history", "Network error: HTTP 503". */
  message: z.string().min(1).max(500),
});
export type ProviderFailure = z.infer<typeof ProviderFailure>;

// MARK: Search

/**
 * What kind of asset a market represents, which decides the symbol picker tab it belongs to.
 */
export const ASSET_CLASSES = [
  'crypto',
  'stock',
  'etf',
  'index',
  'commodity',
  'forex',
  'prediction',
] as const;
export const AssetClass = z.enum(ASSET_CLASSES);
export type AssetClass = z.infer<typeof AssetClass>;

/**
 * How a market trades or is published, as badges and the Spot / Perps filter distinguish it
 * (`symbol_picker::search::market_kind` and `trading_kind`).
 */
export const MARKET_KINDS = [
  /** An exchange's spot pair: Binance, Coinbase, OKX, Kraken, Bybit, Gate.io, MEXC. */
  'spot',
  /** A perpetual contract: Binance Futures, Bybit Perps, Hyperliquid (24/7). */
  'perp',
  /** A DEX pool, served by GeckoTerminal under the `dex_screener` source. */
  'dex_pool',
  /** An aggregator's coin price across venues: CoinGecko ("Aggregate"). */
  'aggregate',
  /** A share or ETF listing (Alpaca). */
  'stock',
  /** A daily reference rate published by central banks (Frankfurter FX and metals). */
  'reference',
  /** A prediction-market choice on Polymarket or Kalshi; its price is a probability. */
  'prediction',
  /** A CoinMarketCap index or gauge (Fear & Greed, altcoin season, …), drawn as a line. */
  'index',
] as const;
export const MarketKind = z.enum(MARKET_KINDS);
export type MarketKind = z.infer<typeof MarketKind>;

/** Money is in whole dollars: Kalshi's contracts settle at $1, so its counts stand for dollars. */
const WholeDollars = z.number().int().min(0);

/** What a provider says about a prediction event beyond its choices (DegenView's `EventStats`). */
export const PredictionEventStats = z.object({
  /** Traded since the event opened, in whole dollars. */
  volume: WholeDollars.optional(),
  volume24h: WholeDollars.optional(),
  liquidity: WholeDollars.optional(),
  openInterest: WholeDollars.optional(),
  /** When the event closes. */
  endsAt: EpochMs.optional(),
  category: z.string().min(1).max(200).optional(),
  /** The provider's own description, usually how the event resolves. */
  about: z.string().min(1).max(20_000).optional(),
});
export type PredictionEventStats = z.infer<typeof PredictionEventStats>;

/**
 * The event a prediction-market choice belongs to (DegenView's `EventInfo`). The picker groups the
 * choices of one source that share an event title under one header.
 */
export const PredictionEvent = z.object({
  title: z.string().min(1).max(500),
  imageUrl: z.httpUrl().max(2048).optional(),
  stats: PredictionEventStats,
});
export type PredictionEvent = z.infer<typeof PredictionEvent>;

/**
 * One search hit (DegenView's `SearchResult`), carrying every field the ranking reads: the source,
 * the ticker, the base and quote, and the company.
 */
export const SearchResult = z
  .object({
    /** The provider and its own id (`full_symbol`): `BTCUSDT`, `BTC-USD`, a pool address, `SERIES/MARKET`. */
    market: MarketRef,
    /**
     * The market as its exchange names it (`BTCUSDT`, `BTC-USD`, `PEPE/WETH`, `AAPL`), never
     * rebuilt as `BTC/USDT`; a prediction choice's label; an index's title.
     */
    symbol: z.string().min(1).max(500),
    /** An equity's company ("Apple Inc."), the part DegenView writes after ` — ` in its label. */
    name: z.string().min(1).max(500).optional(),
    /** The asset the pair trades, as the provider lists it. A pair is never split by guessing. */
    base: z.string().min(1).max(64).optional(),
    /** What the pair is priced in (`USDT`, `USD`), as the provider lists it. */
    quote: z.string().min(1).max(64).optional(),
    kind: MarketKind,
    /** Asset class for grouped search tabs; absent on legacy entries and inferred from `kind`. */
    assetClass: AssetClass.optional(),
    /** Quote currency code (`USD`, `USDT`, `USDC`, `EUR`, …). */
    currency: z.string().min(1).max(16).optional(),
    /** Underlying ISO 3166-1 alpha-2 country code (`US`, `HK`, `KR`, `JP`, `IN`, …) when stated. */
    country: z
      .string()
      .regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2 country code')
      .optional(),
    /** Underlying primary exchange (`NASDAQ`, `NYSE`, `HKEX`, `KRX`, `TSE`, …) when stated. */
    exchange: z.string().min(1).max(64).optional(),
    /** Whether this market trades around the clock (crypto spot and perpetuals). */
    trades24_7: z.boolean().optional(),
    /** The price the provider gave with the hit, when it gave one; a probability for a prediction. */
    price: z.number().optional(),
    /** `prediction` hits only, and always there. */
    event: PredictionEvent.optional(),
  })
  .superRefine((hit, ctx) => {
    if ((hit.base === undefined) !== (hit.quote === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['quote'], message: 'base and quote come together' });
    }
    if ((hit.event !== undefined) !== (hit.kind === 'prediction')) {
      ctx.addIssue({ code: 'custom', path: ['event'], message: 'an event marks a prediction' });
    }
    if (hit.kind === 'prediction' && hit.price !== undefined && (hit.price < 0 || hit.price > 1)) {
      ctx.addIssue({ code: 'custom', path: ['price'], message: 'a probability is in 0…1' });
    }
  });
export type SearchResult = z.infer<typeof SearchResult>;

/**
 * Which markets a search asks for, as the picker's tabs split them. `all` covers every market tab
 * except prediction markets and gauges.
 */
export const SEARCH_SCOPES = [
  'all',
  'crypto',
  'stocks',
  'etfs',
  'indices',
  'commodities',
  'forex',
  'predictions',
] as const;
export const SearchScope = z.enum(SEARCH_SCOPES);
export type SearchScope = z.infer<typeof SearchScope>;

/** Narrow a tab where both spot/reference and perpetual instruments exist. */
export const SearchInstrumentFilter = z.enum(['spot', 'perp']);
export type SearchInstrumentFilter = z.infer<typeof SearchInstrumentFilter>;

/** The longest search text. */
export const MAX_SEARCH_CHARS = 100;

/** The query of `GET /market/search`. */
export const SearchQuery = z.object({
  /**
   * What was typed, without a `VENUE:` prefix (the client reads that into `source`). Absent or
   * empty lists popular markets, or for `predictions` what is trending on Polymarket.
   */
  q: z.string().trim().max(MAX_SEARCH_CHARS).optional(),
  /** Default `all`. */
  scope: SearchScope.optional(),
  /** Only this provider (the picker's venue filter, or a typed prefix). */
  source: SourceId.optional(),
  /** Only markets whose underlying belongs to this ISO 3166-1 alpha-2 country (`US`, `HK`, `KR`). */
  country: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/, 'ISO 3166-1 alpha-2 country code')
    .transform((code) => code.toUpperCase())
    .optional(),
  /** Only spot/reference listings or only perpetuals, where a tab lists both. */
  kind: SearchInstrumentFilter.optional(),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

/** Hits ranked across providers, and the providers that failed, which hide none of the others. */
export const SearchResponse = z.object({
  /** Best first, by DegenView's `search_rank` (prediction hits keep their provider's order). */
  results: z.array(SearchResult).max(500),
  failures: z.array(ProviderFailure).max(32),
});
export type SearchResponse = z.infer<typeof SearchResponse>;

// MARK: Quotes

/**
 * What a quote's change is measured against (DegenView's `ChangeBasis`): crypto exchanges and
 * aggregators the last 24 hours, stocks the previous session's close, prediction markets and
 * indices the provider's own comparison window.
 */
export const QuoteReferenceKind = z.enum(['rolling_24h', 'previous_close', 'window']);
export type QuoteReferenceKind = z.infer<typeof QuoteReferenceKind>;

/** How current a quote is (DegenView's `Freshness`). */
export const QuoteFreshness = z.enum([
  /** Refreshed within the source's window (`maximum_age_secs`). */
  'live',
  /** Older than the source's window: the last known value, shown dimmed. */
  'stale',
  /** A stock outside US hours: its last price is the close, still current. */
  'market_closed',
  /** No quote has arrived yet, or the market was forgotten after going unrequested. */
  'unavailable',
  /** The provider has no quotes for this market; `note` says why when it said. */
  'unsupported',
]);
export type QuoteFreshness = z.infer<typeof QuoteFreshness>;

/** What a quote's volume counts (DegenView's `VolumeKind`). */
export const VolumeUnit = z.enum(['quote', 'shares', 'base']);
export type VolumeUnit = z.infer<typeof VolumeUnit>;

/** The freshness values that come with a price. */
const PRICED: readonly QuoteFreshness[] = ['live', 'stale', 'market_closed'];

/**
 * One market's price and its move (DegenView's `WatchlistQuote`). Transient: never stored with a
 * watchlist. A value the provider did not supply is absent, never zero, so a row shows a dash.
 */
export const Quote = z
  .object({
    market: MarketRef,
    freshness: QuoteFreshness,
    /** The last price; a probability in 0…1 for a prediction market. */
    last: z.number().optional(),
    /** `last` minus the reference price. */
    change: z.number().optional(),
    /** The change in percent; in percentage points of probability for a prediction market. */
    changePercent: z.number().optional(),
    /** What the change is measured against. Absent when the provider gave no reference. */
    reference: z
      .object({
        kind: QuoteReferenceKind,
        /** The reference price: the price 24 hours ago, or the previous close. */
        price: z.number().min(0).optional(),
        /** When the reference price held: 24 hours before `time`, or the previous session's close. */
        time: EpochMs.optional(),
      })
      .optional(),
    /** Traded over the last 24 hours, in `volumeUnit`. */
    volume24h: z.number().min(0).optional(),
    volumeUnit: VolumeUnit.optional(),
    /** The provider's timestamp for the price, else when the server received it. */
    time: EpochMs.optional(),
    /** Why a quote is missing, when the provider said ("Add your Alpaca API key in Settings"). */
    note: z.string().min(1).max(500).optional(),
  })
  .superRefine((quote, ctx) => {
    if ((quote.last !== undefined) !== PRICED.includes(quote.freshness)) {
      ctx.addIssue({
        code: 'custom',
        path: ['last'],
        message: 'a price comes with live, stale or market_closed, and only with them',
      });
    }
    if ((quote.change === undefined) !== (quote.changePercent === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['changePercent'], message: 'change comes in pairs' });
    }
    if (
      quote.change !== undefined &&
      (quote.last === undefined || quote.reference?.price === undefined)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['change'],
        message: 'a change needs a price and a reference price',
      });
    }
    // DegenView: a zero reference is no reference, except for a probability that was zero.
    if (quote.reference?.price === 0 && !isPredictionSource(quote.market.source)) {
      ctx.addIssue({
        code: 'custom',
        path: ['reference', 'price'],
        message: 'a missing reference is absent, never zero',
      });
    }
    if (quote.volumeUnit !== undefined && quote.volume24h === undefined) {
      ctx.addIssue({ code: 'custom', path: ['volumeUnit'], message: 'a unit needs a volume' });
    }
  });
export type Quote = z.infer<typeof Quote>;

/** The most markets one quote request or quote subscription may name. */
export const MAX_QUOTE_MARKETS = 500;

/** Markets named once each (the same source and symbol text); aliases are `@md/core`'s to merge. */
export const MarketList = z
  .array(MarketRef)
  .min(1)
  .max(MAX_QUOTE_MARKETS)
  .refine(
    (markets) =>
      new Set(markets.map((market) => `${market.source}\u0000${market.symbol}`)).size ===
      markets.length,
    'a market is named twice',
  );

/** The body of `POST /market/quotes`. */
export const QuotesRequest = z.object({ markets: MarketList });
export type QuotesRequest = z.infer<typeof QuotesRequest>;

/** One quote per market asked for, in the order asked. */
export const QuotesResponse = z.object({ quotes: z.array(Quote).max(MAX_QUOTE_MARKETS) });
export type QuotesResponse = z.infer<typeof QuotesResponse>;

// MARK: Candles

/** Candles a page holds when the query names no `limit`: the chart's first fetch in DegenView. */
export const DEFAULT_CANDLE_LIMIT = 500;
/** The most candles one request returns. */
export const MAX_CANDLE_LIMIT = 5_000;

/**
 * The query of `GET /market/candles`, in one of three modes:
 *
 * - the newest: `limit` alone;
 * - an older page: `before` (the oldest open time held, DegenView's `history::page_end`) and
 *   `limit`, for the `limit` candles that open before it;
 * - a range: `from` and `to`, for the candles that open in `[from, to)`, at most `limit` of them
 *   (the newest when there are more), as DegenView's `fetch_klines_range`.
 */
export const CandlesQuery = z
  .object({
    source: SourceId,
    /** The provider's own id, as in `MarketRef`. */
    symbol: z.string().trim().min(1).max(200),
    timeframe: Timeframe,
    /** Default `DEFAULT_CANDLE_LIMIT`. */
    limit: queryInt(1, MAX_CANDLE_LIMIT).optional(),
    before: QueryEpochMs.optional(),
    from: QueryEpochMs.optional(),
    to: QueryEpochMs.optional(),
  })
  .superRefine((query, ctx) => {
    if (query.before !== undefined && (query.from !== undefined || query.to !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['before'], message: 'before or a range, not both' });
    }
    if ((query.from === undefined) !== (query.to === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'a range needs from and to' });
    }
    if (query.from !== undefined && query.to !== undefined && query.from >= query.to) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must come after from' });
    }
  });
export type CandlesQuery = z.infer<typeof CandlesQuery>;

/**
 * A page of candles, oldest first, one per open time (DegenView's `service::normalize`). Every
 * candle is a whole bucket: a fold drops the fragment its first base candles cut. Only the newest
 * may still be forming.
 */
export const CandlesPage = z
  .object({
    candles: z.array(Candle).max(MAX_CANDLE_LIMIT),
    /**
     * The provider has nothing older than these: an older page came back empty, or the provider
     * cannot page back past them (DegenView's `supports_older_history`, Kraken's 720-candle
     * window, Gate.io's reach).
     */
    historyExhausted: z.boolean(),
    /**
     * The open time of the oldest candle, which is complete: the `before` of the next older page.
     * Absent when `candles` is empty.
     */
    oldestCompleteOpenTime: EpochMs.optional(),
  })
  .superRefine((page, ctx) => {
    page.candles.forEach((candle, index) => {
      const previous = page.candles[index - 1];
      if (previous !== undefined && candle.openTime <= previous.openTime) {
        ctx.addIssue({
          code: 'custom',
          path: ['candles', index, 'openTime'],
          message: 'candles are ascending, one per open time',
        });
      }
      if (candle.closeTime < candle.openTime) {
        ctx.addIssue({
          code: 'custom',
          path: ['candles', index, 'closeTime'],
          message: 'a candle closes after it opens',
        });
      }
      if (candle.closeTime === UNCONFIRMED_CLOSE_TIME && index !== page.candles.length - 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['candles', index, 'closeTime'],
          message: 'only the newest candle may be forming',
        });
      }
    });
    if (page.oldestCompleteOpenTime !== page.candles[0]?.openTime) {
      ctx.addIssue({
        code: 'custom',
        path: ['oldestCompleteOpenTime'],
        message: 'the oldest complete open time is the first candle’s',
      });
    }
  });
export type CandlesPage = z.infer<typeof CandlesPage>;

// MARK: Provider status

/** When a provider last answered; part of every status. */
const StatusTimes = {
  /** The last successful answer since the server started. */
  lastSuccessAt: EpochMs.optional(),
};

/**
 * How a provider is doing right now, as the server's requests have found it (DegenView's
 * `AlertProviderHealth` and the watchlist quote engine's per-source back-off).
 */
export const ProviderStatus = z.discriminatedUnion('state', [
  /** Answering. */
  z.object({ state: z.literal('available'), source: SourceId, ...StatusTimes }),
  /** Turned off by the user in Settings ▸ Connectors. */
  z.object({ state: z.literal('disabled'), source: SourceId, ...StatusTimes }),
  /** Said too many requests; nothing is asked of it before `retryAt`. */
  z.object({
    state: z.literal('rate_limited'),
    source: SourceId,
    retryAt: EpochMs,
    ...StatusTimes,
  }),
  /** Refuses the server's country or region (Bybit and Gate.io answer HTTP 403). */
  z.object({ state: z.literal('region_blocked'), source: SourceId, ...StatusTimes }),
  /** Needs an API key and none is saved (Alpaca, CoinMarketCap). */
  z.object({ state: z.literal('missing_key'), source: SourceId, ...StatusTimes }),
  /** Its requests fail; `lastError` is the latest failure, `since` when the failures began. */
  z.object({
    state: z.literal('failing'),
    source: SourceId,
    lastError: ProviderErrorKind,
    message: z.string().min(1).max(500),
    since: EpochMs,
    ...StatusTimes,
  }),
]);
export type ProviderStatus = z.infer<typeof ProviderStatus>;

/** Path parameters of `PUT /market/providers/:source`. */
export const ProviderParams = z.object({ source: SourceId });
export type ProviderParams = z.infer<typeof ProviderParams>;

/** Body of `PUT /market/providers/:source`: turn a connector on or off. */
export const ProviderToggle = z.object({ enabled: z.boolean() });
export type ProviderToggle = z.infer<typeof ProviderToggle>;

/** Every provider's status, one per source. */
export const ProviderStatusList = z.object({
  providers: z
    .array(ProviderStatus)
    .max(32)
    .refine(
      (providers) => new Set(providers.map((status) => status.source)).size === providers.length,
      'a provider is listed twice',
    ),
});
export type ProviderStatusList = z.infer<typeof ProviderStatusList>;

// MARK: Provider API keys

/**
 * An API key as typed: no spaces or control characters (a pasted key often carries a stray
 * newline), at most 256 characters. DegenView keeps these in the Keychain
 * (`service::keychain::api_keys`); here they are write-only secrets.
 */
const ApiKey = z
  .string()
  .min(1)
  .max(256)
  .refine((key) => !/\s/.test(key) && !hasControlCharacter(key), 'a key has no spaces');

/**
 * A PEM-encoded or raw private key (Kalshi uses asymmetric RSA-PSS / Ed25519 signing for its live
 * WebSocket feed). Allows newlines in PEM blocks while rejecting null/control bytes.
 */
const PrivateKey = z
  .string()
  .trim()
  .min(1)
  .max(8_192)
  .refine(
    (key) => !hasControlCharacter(key.replace(/\r?\n/g, '')),
    'a private key has no control characters',
  );

/**
 * Whether each provider that takes a key has one saved: Alpaca (key id and secret), CoinMarketCap
 * (one key) and Kalshi (optional key id and private key for its live WebSocket feed). The values
 * never leave the server.
 */
export const ProviderKeys = z.object({
  alpaca: SecretState,
  coin_market_cap: SecretState,
  kalshi: SecretState,
});
export type ProviderKeys = z.infer<typeof ProviderKeys>;

/** The body of `PUT /market/provider-keys/alpaca`: the IEX market-data keys of an Alpaca account. */
export const AlpacaKeys = z.object({ keyId: ApiKey, secretKey: ApiKey });
export type AlpacaKeys = z.infer<typeof AlpacaKeys>;

/** The body of `PUT /market/provider-keys/coin_market_cap`. */
export const CoinMarketCapKey = z.object({ apiKey: ApiKey });
export type CoinMarketCapKey = z.infer<typeof CoinMarketCapKey>;

/** The body of `PUT /market/provider-keys/kalshi`: key id and signing private key for live WS. */
export const KalshiKeys = z.object({ keyId: ApiKey, privateKey: PrivateKey });
export type KalshiKeys = z.infer<typeof KalshiKeys>;

/** What a connection test with the saved keys found (DegenView's API-key "Test" button). */
export const ProviderKeyTest = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    kind: ProviderErrorKind,
    message: z.string().min(1).max(500),
  }),
]);
export type ProviderKeyTest = z.infer<typeof ProviderKeyTest>;

// MARK: Routes

export const routes = defineRoutes({
  /** Searches the providers of a scope; a failing provider is reported, not fatal. */
  search: { method: 'GET', path: '/market/search', query: SearchQuery, response: SearchResponse },
  /** Candles of one market and timeframe. Fails with `unknown_market`, `unsupported_timeframe`, `provider_*`. */
  candles: { method: 'GET', path: '/market/candles', query: CandlesQuery, response: CandlesPage },
  /** The current quote of each market; a market without one comes back `unavailable` or `unsupported`. */
  quotes: { method: 'POST', path: '/market/quotes', body: QuotesRequest, response: QuotesResponse },
  /** Every provider's status. */
  providers: { method: 'GET', path: '/market/providers', response: ProviderStatusList },
  /** Turns a connector on or off; stops its streams and removes its markets from search when off. */
  setProviderEnabled: {
    method: 'PUT',
    path: '/market/providers/:source',
    params: ProviderParams,
    body: ProviderToggle,
    response: ProviderStatusList,
  },
  /** Which provider keys are saved. */
  providerKeys: { method: 'GET', path: '/market/provider-keys', response: ProviderKeys },
  /** Saves Alpaca's keys, replacing any saved. */
  setAlpacaKeys: {
    method: 'PUT',
    path: '/market/provider-keys/alpaca',
    body: AlpacaKeys,
    response: ProviderKeys,
  },
  /** Forgets Alpaca's keys. */
  removeAlpacaKeys: {
    method: 'DELETE',
    path: '/market/provider-keys/alpaca',
    response: ProviderKeys,
  },
  /** Asks Alpaca for one bar with the saved keys. */
  testAlpacaKeys: {
    method: 'POST',
    path: '/market/provider-keys/alpaca/test',
    response: ProviderKeyTest,
  },
  /** Saves CoinMarketCap's key, replacing any saved. */
  setCoinMarketCapKey: {
    method: 'PUT',
    path: '/market/provider-keys/coin_market_cap',
    body: CoinMarketCapKey,
    response: ProviderKeys,
  },
  /** Forgets CoinMarketCap's key. */
  removeCoinMarketCapKey: {
    method: 'DELETE',
    path: '/market/provider-keys/coin_market_cap',
    response: ProviderKeys,
  },
  /** Asks CoinMarketCap for one reading with the saved key. */
  testCoinMarketCapKey: {
    method: 'POST',
    path: '/market/provider-keys/coin_market_cap/test',
    response: ProviderKeyTest,
  },
  /** Saves Kalshi's keys for live WebSocket streaming, replacing any saved. */
  setKalshiKeys: {
    method: 'PUT',
    path: '/market/provider-keys/kalshi',
    body: KalshiKeys,
    response: ProviderKeys,
  },
  /** Forgets Kalshi's keys (Kalshi falls back to keyless REST polling). */
  removeKalshiKeys: {
    method: 'DELETE',
    path: '/market/provider-keys/kalshi',
    response: ProviderKeys,
  },
  /** Checks Kalshi's saved keys against Kalshi's authenticated API. */
  testKalshiKeys: {
    method: 'POST',
    path: '/market/provider-keys/kalshi/test',
    response: ProviderKeyTest,
  },
});
