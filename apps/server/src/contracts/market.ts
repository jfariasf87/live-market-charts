// The server's market data: candles on demand, quotes on demand, and live bars and quotes on an
// in-process bus. The candle service (D-10), the stream manager (D-11) and the quotes service
// (D-12) implement these; the alert runners, paper trading, portfolio and the browser socket use
// them.
import type { Candle, EpochMs, MarketRef, Timeframe } from '@md/protocol/base';
import type { CandlesPage, CandlesQuery, Quote } from '@md/protocol/market';
import type { SeriesResetReason } from '@md/protocol/ws';
import type { FetchOptions, ProviderResult } from '@md/providers/provider';

/**
 * A hold on something kept running for its holder: a live series, a set of quotes. What it holds
 * runs while any lease names it and stops after the last is released. Releasing twice does nothing.
 * DegenView holds a feed by keeping its `LiveFeed` or `QuoteSocket` (dropping one closes it) and
 * quote demand by owner (`set_demand`); a lease is both, counted per holder.
 */
export interface Lease {
  release(): void;
}

/** One market at one timeframe: what DegenView keys a chart's candles and its live fold by. */
export interface Series {
  readonly market: MarketRef;
  readonly timeframe: Timeframe;
}

/**
 * Candles of any market at any timeframe the provider can reach (DegenView's `service::
 * fetch_klines` and `fetch_klines_range` behind `service::cache::fetch`, with the paging of
 * `model::market::history`).
 *
 * - The provider is asked for base candles only; every other timeframe is folded from the
 *   coarsest native that nests in it (`core/market`), never a nearby timeframe.
 * - Reads go to memory, then `cache/candles.sqlite`, then the provider. Concurrent requests for one
 *   series share one call, and a held series is refreshed by its tail (`TAIL_LIMIT`).
 * - Older pages: one in flight per series, 15 s apart after a failure. An empty page, or the
 *   provider's reach (`ProviderLimits.history`), marks the start of history. A series holds at
 *   most 100,000 candles.
 * - Every provider request waits in the provider's limiter on `options.lane`.
 *
 * The query is the protocol's `GET /market/candles`: the newest, a page `before` a time, or a
 * `from`/`to` range. A failure is the provider's error, unchanged.
 */
export interface CandleService {
  candles(query: CandlesQuery, options: FetchOptions): Promise<ProviderResult<CandlesPage>>;
}

/**
 * Current quotes, kept fresh while something needs them (DegenView's
 * `WatchlistQuoteCoordinator`): demand is merged by market across holders, batched per source,
 * streamed where the source has a ticker socket and polled over REST otherwise, with a backoff per
 * source after a failure (5–30 s) or a rate limit (15–60 s). A market nobody has asked for in 10
 * minutes is forgotten (`idle_grace_ms`), and shows no old price when it returns.
 *
 * Quotes are never stored.
 */
export interface QuotesService {
  /**
   * Keeps `markets` quoted until released (DegenView's `set_demand`, which never lapses: price
   * alerts, paper orders, portfolio holdings, a browser's quote subscription). Changes go out on
   * the `MarketBus`.
   */
  lease(markets: readonly MarketRef[]): Lease;
  /** The quote held for each market, in the order asked: `unavailable` when there is none yet. */
  current(markets: readonly MarketRef[]): Quote[];
  /**
   * The quote of each market, in the order asked, asking the providers now for those not held
   * fresh (`POST /market/quotes`, a paper order's price). Never fails as a whole: a market the
   * provider could not price comes back `unavailable` or `unsupported`, with a note when it said.
   */
  request(markets: readonly MarketRef[], options: FetchOptions): Promise<Quote[]>;
}

/**
 * A bar of a series: the forming bar's running state each time it changes (it replaces the held
 * bar of the same open time), and once more with `final` when it closes, with its real close time.
 * A bar older than the newest one sent does not come (DegenView's `LiveFold::apply`).
 */
export interface BarEvent extends Series {
  readonly type: 'bar';
  readonly candle: Candle;
  readonly final: boolean;
}

/**
 * The bars of a series from `since` (all of them when absent) may be wrong, so a holder fetches
 * them again: the upstream socket was down (`upstream_gap`: DegenView's feed reconnecting after
 * `run_linked` reported the link down), or a fold rebuilt a bucket from REST (`revised`:
 * `LiveFold::merge_fetched` replacing the forming bucket). A Pine runner rebuilds from here and
 * ignores what the rebuild replays.
 */
export interface SeriesResetEvent extends Series {
  readonly type: 'reset';
  readonly reason: SeriesResetReason;
  readonly since?: EpochMs;
}

/**
 * A market's quote changed: a ticker tick or a REST refresh landed in the book (DegenView's
 * `StreamTick` and `WatchlistQuoteBook`), already turned into the protocol's `Quote`.
 */
export interface QuoteEvent {
  readonly type: 'quote';
  readonly quote: Quote;
}

/** Everything the bus carries. */
export type MarketEvent = BarEvent | SeriesResetEvent | QuoteEvent;

/**
 * Live bars and quotes inside the server, whether or not a browser is open (DegenView's
 * `LiveFeed` with its `LiveInbox`, and the shared `QuoteSocket` per source). Subscribing is
 * demand: the stream manager keeps one upstream topic per series, streaming the base candle the
 * timeframe folds from, for as long as any lease holds it, and folds every kline into each
 * subscribed timeframe (`LiveFold`).
 *
 * Listeners run synchronously, in the order they subscribed, and must not throw: a runner keeps
 * its own failures (S-06's error state per subscription). After `release`, a listener hears
 * nothing more.
 */
export interface MarketBus {
  /** The bars and resets of one series. */
  bars(series: Series, listener: (event: BarEvent | SeriesResetEvent) => void): Lease;
  /** The quotes of `markets`, as each changes; the quotes service keeps them fresh meanwhile. */
  quotes(markets: readonly MarketRef[], listener: (event: QuoteEvent) => void): Lease;
}
