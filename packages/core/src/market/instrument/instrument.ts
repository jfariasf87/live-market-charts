// Ported from DegenView src/model/market/instrument.rs (GPL-3.0-only).
import { type MarketRef, SOURCE_SLUGS, type SourceId } from '@md/protocol/base';
import {
  eqIgnoreAsciiCase,
  krakenAsset,
  sourceFromWatchlistSlug,
  splitBinancePair,
  splitMexcPair,
  splitOnce,
} from './source.ts';

/** Constructs a trimmed `MarketRef` (DegenView's `InstrumentId::new`). */
export function marketRef(source: SourceId, symbol: string): MarketRef {
  return { source, symbol: symbol.trim() };
}

/**
 * The id the provider's API takes (`InstrumentId::api_symbol`). A bare Binance asset (`BTC`) is
 * quoted in USDT, Coinbase ids are `BASE-QUOTE` (a bare asset is quoted in USD) and so are OKX's
 * (in USDT); Kraken's are `BASE/QUOTE` (USD) in the common tickers, never the legacy `XBT`.
 */
export function apiSymbol(ref: MarketRef): string {
  const symbol = ref.symbol.trim();
  switch (ref.source) {
    case 'mexc': {
      const upper = symbol.toUpperCase().replace(/[/\-_ ]/g, '');
      // Its own quotes (`USD1`, `USDE`), and a one-letter base is a real asset (`S`).
      return splitMexcPair(upper) !== undefined ? upper : `${upper}USDT`;
    }
    case 'binance':
    case 'bybit':
    case 'binance_futures':
    case 'bybit_perp': {
      const upper = symbol.toUpperCase().replace(/[/-]/g, '');
      // A one-letter "base" is a bare wrapped asset (WBTC, WETH), not a pair.
      const split = splitBinancePair(upper);
      return split !== undefined && split[0].length > 1 ? upper : `${upper}USDT`;
    }
    case 'hyperliquid': {
      const colon = symbol.indexOf(':');
      if (colon > 0) {
        return `${symbol.slice(0, colon).toLowerCase()}:${symbol.slice(colon + 1).toUpperCase()}`;
      }
      return symbol.toUpperCase();
    }
    case 'frankfurter': {
      const id = symbol.toUpperCase().replace(/[- ]/g, '/');
      return id.includes('/') ? id : `${id}/USD`;
    }
    case 'coinbase':
    case 'okx': {
      const id = symbol.toUpperCase().replace(/\//g, '-');
      if (id.includes('-')) {
        return id;
      }
      return ref.source === 'okx' ? `${id}-USDT` : `${id}-USD`;
    }
    case 'gate': {
      const id = symbol.toUpperCase().replace(/[/\- ]/g, '_');
      return id.includes('_') ? id : `${id}_USDT`;
    }
    case 'kraken': {
      const id = symbol.toUpperCase().replace(/[- ]/g, '/');
      const parts = splitOnce(id, '/');
      return parts !== undefined
        ? `${krakenAsset(parts[0])}/${krakenAsset(parts[1])}`
        : `${krakenAsset(id)}/USD`;
    }
    default:
      return symbol;
  }
}

/**
 * The market spelled the way its key spells it (`InstrumentId::normalized`): the provider's API
 * id where spellings alias, upper-cased for Alpaca, lower-cased for CoinGecko, otherwise as given
 * (trimmed). `marketKey(canonicalMarket(ref)) === marketKey(ref)`, and stored flags and rows are
 * written this way so each market has one spelling.
 */
export function canonicalMarket(ref: MarketRef): MarketRef {
  return { source: ref.source, symbol: normalizedSymbol(ref.source, ref.symbol) };
}

function normalizedSymbol(source: SourceId, symbol: string): string {
  const trimmed = symbol.trim();
  switch (source) {
    case 'binance':
    case 'bybit':
    case 'binance_futures':
    case 'bybit_perp':
    case 'hyperliquid':
    case 'frankfurter':
    case 'mexc':
    case 'coinbase':
    case 'okx':
    case 'kraken':
    case 'gate':
      return apiSymbol({ source, symbol: trimmed });
    case 'alpaca':
      return trimmed.toUpperCase();
    case 'coin_gecko':
      return trimmed.toLowerCase();
    default:
      return trimmed;
  }
}

/**
 * Stable identity for equality, flags, list membership, quote lookup and sync merging
 * (`InstrumentId::key`): the market, however it was spelled. Binance, Coinbase and OKX spellings
 * that the provider takes as one market (`BTC`, `btcusdt`, `BTC/USDT`; `ETH`, `ETH/USD`,
 * `eth-usd`) share a key, because it is built from `apiSymbol`. Otherwise case-insensitive where
 * the provider is: DEX addresses and prediction-market ids are case-sensitive.
 */
export function marketKey(ref: MarketRef): string {
  return `${SOURCE_SLUGS[ref.source]}:${normalizedSymbol(ref.source, ref.symbol)}`;
}

/**
 * Whether both name one market on one provider, comparing by the id the provider's API takes
 * (`InstrumentId::is_same_market`).
 */
export function sameMarket(a: MarketRef, b: MarketRef): boolean {
  return a.source === b.source && eqIgnoreAsciiCase(apiSymbol(a), apiSymbol(b));
}

/**
 * The key of the market a stored `marketKey` string names, spelled the way `marketKey` spells it
 * now; `undefined` for a string that is not a key (`InstrumentId::rekey`).
 */
export function rekeyMarket(key: string): string | undefined {
  const parts = splitOnce(key, ':');
  if (!parts) {
    return undefined;
  }
  const source = sourceFromWatchlistSlug(parts[0]);
  if (!source) {
    return undefined;
  }
  return marketKey({ source, symbol: parts[1] });
}
