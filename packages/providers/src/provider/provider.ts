// Ported from DegenView src/service/mod.rs (`MarketSource`, `SearchResult`), src/service/market/
// catalog.rs and src/model/market/natives/mod.rs (GPL-3.0-only).
// What every exchange adapter implements (D-02…D-09) and what the candle service, the stream
// manager, the quotes service and the search index ask of it.
import type { Candle, EpochMs, SourceId, Timeframe } from '@md/protocol/base';
import type { SearchResult } from '@md/protocol/market';
import type { ProviderLimits } from './limits.ts';
import type { QuoteSource } from './quote.ts';
import type { FetchOptions, ProviderResult } from './request.ts';
import type {
  CandleSubscription,
  QuoteSubscription,
  StreamKline,
  StreamQuote,
  StreamSpec,
} from './stream.ts';

/** The newest candles of one market (DegenView's `MarketSource::fetch_klines`). */
export interface CandlesRequest {
  /** The provider's own spelling (`MarketRef.symbol`). */
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly limit: number;
}

/**
 * The candles that open in `[startMs, endMs)` (DegenView's `MarketSource::fetch_klines_range`).
 */
export interface CandlesRangeRequest {
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly startMs: EpochMs;
  readonly endMs: EpochMs;
  /** At most this many: the newest of them when there are more. */
  readonly max: number;
}

/**
 * A market as the search index keeps it: the protocol's `SearchResult`, which carries every field
 * the ranking reads (DegenView's `SearchResult`: the label as the exchange writes it, the provider's
 * id, the base and quote when the provider says them). A listing's order is the provider's own,
 * which breaks ties in the ranking. A listed catalog is kept for a day, so it carries no `price`.
 */
export type MarketListing = SearchResult;

/**
 * How a provider's markets are found (DegenView's `service::market::catalog` and
 * `MarketSource::search_tickers`).
 *
 * - `listed`: the provider hands over every market (Binance, Coinbase and the other exchanges):
 *   the search index downloads the list once a day, keeps it and ranks it itself. A failed refresh
 *   keeps serving the list it has (`Catalog`'s stale-on-error and `FAILURE_BACKOFF`).
 * - `searched`: the provider is asked per query, since nobody can list every coin or pool
 *   (CoinGecko's and GeckoTerminal's search endpoints). An empty query answers nothing.
 */
export type MarketCatalog =
  | {
      readonly kind: 'listed';
      list(options: FetchOptions): Promise<ProviderResult<MarketListing[]>>;
    }
  | {
      readonly kind: 'searched';
      search(query: string, options: FetchOptions): Promise<ProviderResult<MarketListing[]>>;
    };

/**
 * One exchange behind one `SourceId` (DegenView's `MarketSource`, with its natives, its quote
 * adapter and its live sessions beside it). Every method answers failures as values.
 *
 * Candles come back oldest first, as the provider sent them; the candle service normalises them
 * (`service::normalize`: ascending, one per open time, finite, the range holding open and close),
 * folds, caches and pages. The newest candle may still be forming, with its real close time.
 */
export interface MarketProvider {
  readonly source: SourceId;
  /**
   * The candle lengths the provider serves itself, shortest first (`DataSource::natives`). The
   * candle service asks only for these and folds every other timeframe from the coarsest native
   * whose buckets nest in it (`bucket::fold_base`), and streams that base. Empty for a provider
   * that builds candles of any timeframe it can from price samples (CoinGecko): it is asked for the
   * chart's timeframe as it is and answers `unsupported_timeframe` where the samples are too coarse.
   */
  readonly natives: readonly Timeframe[];
  readonly limits: ProviderLimits;
  /**
   * The newest `limit` candles, paged within `limits`. A timeframe outside `natives` (when natives
   * are listed) is `unsupported_timeframe`, never a nearby one.
   */
  fetchCandles(request: CandlesRequest, options: FetchOptions): Promise<ProviderResult<Candle[]>>;
  /**
   * Older history: the candles that open in `[startMs, endMs)`, oldest first, the newest `max` of
   * them. Absent for a provider that only serves its newest candles (CoinGecko), whose history is
   * exhausted at the first page (`supports_older_history` false).
   */
  fetchCandlesRange?(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>>;
  readonly markets: MarketCatalog;
  /** REST prices; absent for a provider without a quote endpoint. */
  readonly quotes?: QuoteSource;
  /**
   * The kline socket (`DataSource::CANDLE_STREAMS`: Binance, OKX, Kraken, Bybit, Gate.io, MEXC).
   * Absent: the forming candle is refreshed over REST (Coinbase every 5 s).
   */
  readonly candleStream?: StreamSpec<CandleSubscription, StreamKline>;
  /**
   * The ticker socket (`DataSource::QUOTE_STREAMS`: Coinbase, OKX, Kraken, Bybit, Gate.io); REST
   * fills a market the socket has not answered.
   */
  readonly quoteStream?: StreamSpec<QuoteSubscription, StreamQuote>;
}
