// Ported from DegenView src/model/market/natives/mod.rs (GPL-3.0-only).
// The candle lengths each source serves itself, and from them which timeframes it can chart.
//
// Every provider plans its requests from these lists (`planFold`), and the symbol picker asks
// `sourceServes` before offering a timeframe, so the two agree by construction. A source folds the
// coarsest finer native candle for a timeframe it lacks and never substitutes a nearby length
// (`foldBase` says what nests).
import type { SourceId, Timeframe } from '@md/protocol/base';
import { type FoldPlan, planFold } from '../bucket/index.ts';
import { nominalMs } from '../timeframe/index.ts';

const DAY_MS = 86_400_000;

/** The most candles one GeckoTerminal request returns. */
const GECKOTERMINAL_PAGE = 1_000;
/** How far back GeckoTerminal's free API reaches, in days. */
const GECKOTERMINAL_HISTORY_DAYS = 180;

/**
 * The spacing of CoinGecko's `/market_chart` price samples (DegenView's `samples::TIERS`): every
 * five minutes for a day or less, every hour up to 90 days, every day up to 365. A candle is built
 * from the samples in its bucket, so one of the spacings must divide it.
 */
const COINGECKO_SAMPLE_SPACINGS_MS = [300_000, 3_600_000, 86_400_000] as const;

const NATIVES: Readonly<Record<SourceId, readonly Timeframe[]>> = Object.freeze({
  /**
   * Binance's kline intervals. Its `3d` is left out: Binance counts those from a day of its own
   * (not a multiple of three since 1970-01-01), so they would not match every other source's.
   * Weeks start on Monday, as here.
   */
  binance: Object.freeze([
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1h',
    '2h',
    '4h',
    '6h',
    '8h',
    '12h',
    '1D',
    '1W',
    '1M',
  ]),
  /** Coinbase's granularities: 60, 300, 900, 3600, 21600 and 86400 seconds. */
  coinbase: Object.freeze(['1m', '5m', '15m', '1h', '6h', '1D']),
  /**
   * OKX's candle bars. Its plain `6H`, `12H`, `1D`, `1W`, `1M` and `3M` are cut at UTC+8 midnight,
   * so the `utc` bars are the ones used: they are cut as everything else is. Left out: `8H` (OKX
   * has no such bar), `2D` and `3D` (counted from a day that is not a multiple of the length since
   * 1970-01-01, as Binance's `3d` is: they fold from days) and the year (it folds from the
   * quarter).
   */
  okx: Object.freeze([
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1h',
    '2h',
    '4h',
    '6h',
    '12h',
    '1D',
    '1W',
    '1M',
    '3M',
  ]),
  /**
   * Kraken's OHLC intervals in minutes: 1, 5, 15, 30, 60, 240 and 1440. Left out: its week
   * (`10080`) starts on a Thursday and its `21600` is a 15-day length counted from 1970-01-01, so
   * weeks, months and years fold from days.
   */
  kraken: Object.freeze(['1m', '5m', '15m', '30m', '1h', '4h', '1D']),
  /**
   * Bybit's kline intervals: 1, 3, 5, 15, 30, 60, 120, 240, 360 and 720 minutes, `D`, `W` and
   * `M`. All of them are cut where this app cuts: days at UTC midnight, weeks on Monday and months
   * on the calendar, so the quarter and the year fold from months.
   */
  bybit: Object.freeze([
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1h',
    '2h',
    '4h',
    '6h',
    '12h',
    '1D',
    '1W',
    '1M',
  ]),
  /**
   * Gate.io's documented candlestick intervals (it also answers `3m`, `2h`, `6h` and `12h`, which
   * its docs do not list, so they fold): 1, 5, 15, 30 minutes, 1, 4 and 8 hours, `1d`, `7d` and
   * `30d`. Its days are cut at UTC midnight, its `7d` weeks start on Monday and its `30d` is the
   * calendar month, so all of them are cut where this app cuts.
   */
  gate: Object.freeze(['1m', '5m', '15m', '30m', '1h', '4h', '8h', '1D', '1W', '1M']),
  /**
   * MEXC's kline intervals: 1, 5, 15, 30 and 60 minutes, 4 and 8 hours, `1d`, `1W` and `1M`. They
   * are cut where this app cuts, except in the oldest part of its history: the days, weeks and
   * months before about 2018-12 are cut at UTC+8 midnight, and those candles are left out.
   */
  mexc: Object.freeze(['1m', '5m', '15m', '30m', '1h', '4h', '8h', '1D', '1W', '1M']),
  /** CoinGecko has no candles: they are built from its price samples. */
  coin_gecko: Object.freeze([]),
  /**
   * GeckoTerminal's OHLCV aggregates (it indexes DEXScreener's pools): minute 1, 5 and 15, hour 1,
   * 4 and 12, and the day.
   */
  dex_screener: Object.freeze(['1m', '5m', '15m', '1h', '4h', '12h', '1D']),
  /**
   * Binance USDⓈ-M perpetuals share Binance's kline intervals (`3d` excluded so 3D folds on our
   * 1970-01-01 grid).
   */
  binance_futures: Object.freeze([
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1h',
    '2h',
    '4h',
    '6h',
    '8h',
    '12h',
    '1D',
    '1W',
    '1M',
  ]),
  /** Bybit linear perpetuals share Bybit's v5 kline intervals. */
  bybit_perp: Object.freeze([
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1h',
    '2h',
    '4h',
    '6h',
    '12h',
    '1D',
    '1W',
    '1M',
  ]),
  /**
   * Hyperliquid candleSnapshot intervals (`3d` excluded so 3D folds on our grid).
   */
  hyperliquid: Object.freeze([
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1h',
    '2h',
    '4h',
    '8h',
    '12h',
    '1D',
    '1W',
    '1M',
  ]),
  /** Frankfurter publishes daily central-bank reference rates; coarser timeframes fold from 1D. */
  frankfurter: Object.freeze(['1D']),
  /**
   * Alpaca serves any minute count to 59 and hour count to 23, but only the lengths that divide
   * the hour are used: it is not documented where its other bars start, and one that is not on our
   * midnight grid would cut buckets the other sources do not. Days, weeks and months are as it
   * stamps them (at New York midnight).
   */
  alpaca: Object.freeze(['1m', '5m', '15m', '30m', '1h', '1D', '1W', '1M']),
  /** The prediction markets and CoinMarketCap draw lines, not candles. */
  polymarket: Object.freeze([]),
  kalshi: Object.freeze([]),
  coin_market_cap: Object.freeze([]),
});

/**
 * The candle lengths the source serves itself, shortest first. Empty for a source that has no
 * candles to ask for (CoinGecko builds them from prices, the line charts are not candles).
 */
export function sourceNatives(source: SourceId): readonly Timeframe[] {
  return NATIVES[source];
}

/**
 * How `timeframe` is made from the source's own candles; `null` for a source that has none or
 * whose candles no fold of reaches it.
 */
export function sourcePlan(source: SourceId, timeframe: Timeframe): FoldPlan | null {
  return planFold(timeframe, NATIVES[source]);
}

/**
 * Whether the source can chart `timeframe`: its candles fold to it, CoinGecko's price samples are
 * fine enough, or the source draws a line that follows any timeframe.
 */
export function sourceServes(source: SourceId, timeframe: Timeframe): boolean {
  switch (source) {
    case 'binance':
    case 'coinbase':
    case 'okx':
    case 'kraken':
    case 'bybit':
    case 'gate':
    case 'mexc':
    case 'binance_futures':
    case 'bybit_perp':
    case 'hyperliquid':
    case 'frankfurter':
    case 'alpaca':
    case 'dex_screener':
      return sourcePlan(source, timeframe) !== null;
    case 'coin_gecko': {
      const length = nominalMs(timeframe);
      return COINGECKO_SAMPLE_SPACINGS_MS.some((spacing) => length % spacing === 0);
    }
    case 'polymarket':
    case 'kalshi':
    case 'coin_market_cap':
      return true;
  }
}

/**
 * Whether this source can serve the candles before a given time at `timeframe`, which scrolling
 * back past what a refresh brings needs. Kraken's OHLC answers the newest 720 candles whatever is
 * asked: the chart's first 500 leave the rest for the first older page, and a second page is
 * empty. GeckoTerminal's free API reaches back only 180 days: a page of its base candles that
 * already spans that has no older one.
 */
export function supportsOlderHistory(source: SourceId, timeframe: Timeframe): boolean {
  switch (source) {
    case 'binance':
    case 'coinbase':
    case 'okx':
    case 'kraken':
    case 'bybit':
    case 'gate':
    case 'mexc':
    case 'binance_futures':
    case 'bybit_perp':
    case 'hyperliquid':
    case 'alpaca':
      return true;
    case 'frankfurter':
      return sourcePlan(source, timeframe) !== null;
    case 'dex_screener': {
      const plan = sourcePlan(source, timeframe);
      if (plan === null) return false;
      const pageDays = Math.trunc((nominalMs(plan.base) * GECKOTERMINAL_PAGE) / DAY_MS);
      return pageDays < GECKOTERMINAL_HISTORY_DAYS;
    }
    case 'coin_gecko':
    case 'polymarket':
    case 'kalshi':
    case 'coin_market_cap':
      return false;
  }
}
