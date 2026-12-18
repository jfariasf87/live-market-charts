// Ported from DegenView src/model/market/source.rs and src/model/market/cmc.rs (GPL-3.0-only).
import { SOURCE_IDS, SOURCE_SLUGS, type SourceId } from '@md/protocol/base';
import { isPredictionSource } from '@md/protocol/market';

/** CoinMarketCap's dashboard keys and their titles (`cmc::CHART_TYPES`). */
export const CMC_CHART_TITLES: Readonly<Record<string, string>> = {
  'cmc.altcoin_season_historical': 'Altcoin Season History',
  'cmc.altcoin_season_latest': 'Altcoin Season Index',
  'cmc.fear_and_greed_historical': 'Fear & Greed History',
  'cmc.fear_and_greed_latest': 'Fear & Greed Index',
};

/** The sources whose forming candle a chart takes from a socket instead of polling. */
export const CANDLE_STREAM_SOURCES: readonly SourceId[] = [
  'binance',
  'okx',
  'kraken',
  'bybit',
  'gate',
  'mexc',
  'binance_futures',
  'bybit_perp',
  'hyperliquid',
];

/** The sources whose watchlist prices come from a shared ticker socket, REST filling in. */
export const QUOTE_STREAM_SOURCES: readonly SourceId[] = [
  'coinbase',
  'okx',
  'kraken',
  'bybit',
  'gate',
  'binance_futures',
  'bybit_perp',
  'hyperliquid',
  'polymarket',
];

/** The sources whose markets are perpetual contracts (24/7). */
export const PERP_SOURCES: readonly SourceId[] = ['binance_futures', 'bybit_perp', 'hyperliquid'];

/** Whether `source` lists perpetual contracts. */
export function isPerpSource(source: SourceId): boolean {
  return PERP_SOURCES.includes(source);
}

/**
 * Quote assets Binance pairs end in, longest first so `BTCFDUSD` splits as `BTC`/`FDUSD` instead
 * of `BTCFD`/`USD`.
 */
export const BINANCE_QUOTES = [
  'FDUSD',
  'USDT',
  'USDC',
  'BUSD',
  'TUSD',
  'USDP',
  'DAI',
  'EUR',
  'GBP',
  'TRY',
  'BRL',
  'JPY',
  'USD',
  'BTC',
  'ETH',
  'BNB',
] as const;

/** Quote assets MEXC's spot catalog ends its ids in, the dollar stablecoins first. */
export const MEXC_QUOTES = [
  'USDT',
  'USDC',
  'USD1',
  'USDE',
  'USDF',
  'EUR',
  'BRL',
  'ETH',
  'BTC',
] as const;

/**
 * How many of `MEXC_QUOTES` are dollar stablecoins: a one-letter base is a real asset there
 * (`SUSDT`), whereas before another quote it is a wrapped one (`WBTC` is not `W`/`BTC`).
 */
const MEXC_STABLE_QUOTES = 5;

/** ASCII case-insensitive string equality (Rust `str::eq_ignore_ascii_case`). */
export function eqIgnoreAsciiCase(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    let ca = a.charCodeAt(i);
    let cb = b.charCodeAt(i);
    if (ca >= 65 && ca <= 90) ca += 32;
    if (cb >= 65 && cb <= 90) cb += 32;
    if (ca !== cb) {
      return false;
    }
  }
  return true;
}

/** Splits `text` at the first occurrence of `separator`, or `undefined` when absent. */
export function splitOnce(text: string, separator: string): readonly [string, string] | undefined {
  const index = text.indexOf(separator);
  if (index === -1) {
    return undefined;
  }
  return [text.slice(0, index), text.slice(index + separator.length)];
}

/** The source a `watchlist_slug` names, in any ASCII case (`DataSource::from_watchlist_slug`). */
export function sourceFromWatchlistSlug(slug: string): SourceId | undefined {
  return SOURCE_IDS.find((source) => eqIgnoreAsciiCase(SOURCE_SLUGS[source], slug));
}

/** Whether watchlist prices of this source come from a ticker socket. */
export function streamsQuotes(source: SourceId): boolean {
  return QUOTE_STREAM_SOURCES.includes(source);
}

/**
 * Whether this source reports per-candle turnover for volume bars. CoinGecko's OHLC endpoint has
 * no volume column, and line charts report none at all.
 */
export function providesVolume(source: SourceId): boolean {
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
    case 'dex_screener':
    case 'alpaca':
      return true;
    case 'coin_gecko':
    case 'frankfurter':
    case 'polymarket':
    case 'kalshi':
    case 'coin_market_cap':
      return false;
  }
}

/** Whether this source's data is drawn as a line rather than candles. */
export function isLineChart(source: SourceId): boolean {
  return isPredictionSource(source) || source === 'coin_market_cap' || source === 'frankfurter';
}

/** Whether a chart of this source can carry indicators and scripts. */
export function takesIndicators(source: SourceId): boolean {
  return !isLineChart(source);
}

/** The chart title for a CoinMarketCap key; unknown keys read as themselves (`cmc::title`). */
export function cmcTitle(symbol: string): string {
  // Own keys only: `constructor` or `toString` is an unknown key, not Object's function.
  return Object.hasOwn(CMC_CHART_TITLES, symbol) ? (CMC_CHART_TITLES[symbol] ?? symbol) : symbol;
}

/**
 * The market's name as its exchange writes it: `BTCUSDT` on Binance, `BTC-USD` on Coinbase,
 * `AAPL` on Alpaca. Nothing is reformatted, only upper-cased where the exchange's own ids are.
 */
export function displaySymbol(source: SourceId, symbol: string): string {
  const raw = symbol.trim();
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
    case 'frankfurter':
    case 'coin_gecko':
    case 'alpaca':
      return raw.toUpperCase();
    case 'hyperliquid': {
      const colon = raw.indexOf(':');
      if (colon > 0) {
        return `${raw.slice(0, colon).toLowerCase()}:${raw.slice(colon + 1).toUpperCase()}`;
      }
      return raw.toUpperCase();
    }
    case 'coin_market_cap':
      return cmcTitle(raw);
    case 'dex_screener':
    case 'polymarket':
    case 'kalshi':
      return raw;
  }
}

/**
 * The asset a market trades, for artwork and tickers: `BTC` for `BTCUSDT`, `BTC-USD`, `BTC/USDT`
 * and `BTC — Grayscale Bitcoin Mini Trust`. A symbol that names no pair is returned as it is.
 * Never shown as a market's name: use `displaySymbol` for that.
 */
export function baseAsset(source: SourceId, symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  if (source === 'hyperliquid') {
    const colon = upper.indexOf(':');
    return colon > 0 ? upper.slice(colon + 1) : upper;
  }
  const head = upper.split(/[/\- _]/)[0] ?? upper;
  switch (source) {
    // A one-letter "base" is a bare wrapped asset (WBTC, WETH), not a pair.
    case 'binance':
    case 'bybit':
    case 'binance_futures':
    case 'bybit_perp': {
      const split = splitBinancePair(head);
      return split !== undefined && split[0].length > 1 ? split[0] : head;
    }
    case 'mexc': {
      const split = splitMexcPair(head);
      return split !== undefined ? split[0] : head;
    }
    default:
      return head;
  }
}

/**
 * The quote asset of a pair the exchange itself spells out: `EUR` of Coinbase's `ADA-EUR`, of
 * Binance's `ADAEUR`. `undefined` for anything that does not name one (a stock, a prediction
 * market, an aggregator's coin id): a pair's parts are never guessed.
 */
export function quoteAsset(source: SourceId, symbol: string): string | undefined {
  const upper = symbol.trim().toUpperCase();
  switch (source) {
    case 'binance':
    case 'bybit':
    case 'binance_futures':
    case 'bybit_perp':
      return splitBinancePair(upper)?.[1];
    case 'mexc':
      return splitMexcPair(upper)?.[1];
    case 'hyperliquid':
      return 'USDC';
    case 'kraken':
    case 'frankfurter': {
      const parts = splitOnce(upper, '/');
      if (!parts) return undefined;
      const [base, quote] = parts;
      return base.length > 0 && quote.length > 0 && !/[-/ ]/.test(quote) ? quote : undefined;
    }
    case 'gate': {
      const parts = splitOnce(upper, '_');
      if (!parts) return undefined;
      const [base, quote] = parts;
      return base.length > 0 && quote.length > 0 && !/[-/ _]/.test(quote) ? quote : undefined;
    }
    case 'coinbase':
    case 'okx': {
      const parts = splitOnce(upper, '-');
      if (!parts) return undefined;
      const [base, quote] = parts;
      return base.length > 0 && quote.length > 0 && !/[-/ ]/.test(quote) ? quote : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Kraken's own spelling of an asset is the legacy one (`XBT`, `XDG`) in some places; its APIs take
 * the common ticker (`BTC`, `DOGE`) and refuse the legacy one.
 */
export function krakenAsset(asset: string): string {
  const upper = asset.toUpperCase();
  if (upper === 'XBT') return 'BTC';
  if (upper === 'XDG') return 'DOGE';
  return upper;
}

/**
 * Splits an upper-case Binance pair like `SOLBNB` into `['SOL', 'BNB']`, or `undefined` when no
 * known quote ends it (a bare asset such as `SOL`).
 */
export function splitBinancePair(
  symbol: string,
): readonly [base: string, quote: (typeof BINANCE_QUOTES)[number]] | undefined {
  for (const quote of BINANCE_QUOTES) {
    if (symbol.endsWith(quote)) {
      const base = symbol.slice(0, symbol.length - quote.length);
      if (base.length > 0) {
        return [base, quote];
      }
    }
  }
  return undefined;
}

/**
 * Splits an upper-case MEXC id like `BTCUSD1` into `['BTC', 'USD1']`, or `undefined` when no quote
 * of its catalog ends it (a bare asset such as `SOL` or `WBTC`).
 */
export function splitMexcPair(
  symbol: string,
): readonly [base: string, quote: (typeof MEXC_QUOTES)[number]] | undefined {
  for (let index = 0; index < MEXC_QUOTES.length; index += 1) {
    const quote = MEXC_QUOTES[index];
    if (quote !== undefined && symbol.endsWith(quote)) {
      const base = symbol.slice(0, symbol.length - quote.length);
      const minBaseLength = index >= MEXC_STABLE_QUOTES ? 2 : 1;
      if (base.length >= minBaseLength) {
        return [base, quote];
      }
    }
  }
  return undefined;
}
