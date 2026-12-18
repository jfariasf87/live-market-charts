// What a provider allows: how fast it may be asked, how much one request returns, how far back a
// fetch pages, and how far back its history reaches.

/**
 * How fast a provider may be asked, as the limiter in front of it enforces.
 *
 * - `spacing`: at least `gapMs` between two requests (DegenView's `net::rate_limit::RateLimiter`:
 *   CoinGecko 4 s, GeckoTerminal 2.2 s, Kraken 6 s; OKX's pages 100 ms apart, `Paging::pause`).
 * - `token-bucket`: bursts of up to `capacity` requests, then one more each `refillMs` (Kraken lets
 *   about nine through and then one in six seconds, as measured in DegenView). A documented
 *   allowance of "N per window" fits a bucket whose burst and refill stay inside it: Bybit's 600
 *   per 5 s, Gate.io's 200 per 10 s.
 */
export type RateLimit =
  | { readonly kind: 'spacing'; readonly gapMs: number }
  | { readonly kind: 'token-bucket'; readonly capacity: number; readonly refillMs: number };

/**
 * How far back a provider's candles reach (DegenView's `supports_older_history`, Gate.io's
 * `reach_left`, `KRAKEN_BARS`, `GECKOTERMINAL_HISTORY_DAYS`).
 *
 * - `unbounded`: back to the market's first candle (Binance, Coinbase, OKX, Bybit, MEXC);
 * - `candles`: at most `count` candles of the base timeframe back from now: Kraken answers only
 *   its newest 720 and cannot page past them, Gate.io refuses a request 10,000 points back, so
 *   8,900 keep clear of it;
 * - `duration`: nothing older than `ms` before now (GeckoTerminal's free API: 180 days).
 *
 * An older page past the reach is answered empty without asking, which marks the start of history
 * (`CandlesPage.historyExhausted`) so the chart stops asking.
 */
export type HistoryDepth =
  | { readonly kind: 'unbounded' }
  | { readonly kind: 'candles'; readonly count: number }
  | { readonly kind: 'duration'; readonly ms: number };

/**
 * A provider's limits (DegenView's `service::market::paging::Paging` with its `page`, `max_candles`
 * and `pause`, plus `net::rate_limit` and the reach of its history). The candle service plans what
 * it asks for from them; the adapter honours them in every request it makes.
 */
export interface ProviderLimits {
  /** How fast it may be asked, by every caller together. */
  readonly rate: RateLimit;
  /** The most candles one request returns: Binance 1,000, Coinbase 290, OKX 300, Kraken 720. */
  readonly pageSize: number;
  /**
   * The most requests one fetch makes paging back (`Paging::max_candles` over `page`): Coinbase
   * and Bybit 60, OKX 120, Kraken 1. A fetch the cap cuts short returns fewer candles, never
   * other ones.
   */
  readonly maxPages: number;
  /** Requests one fetch may have in flight at once: Binance pages 8 side by side, others 1. */
  readonly parallelRequests: number;
  readonly history: HistoryDepth;
}
