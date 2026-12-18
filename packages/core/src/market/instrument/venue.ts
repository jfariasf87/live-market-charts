// Ported from DegenView src/model/market/venue.rs (GPL-3.0-only).
// Venue prefixes: `BINANCE:BTCUSDT`, `nasdaq: aapl`. One reading for the watchlist import and
// the symbol picker, so a line that imports also finds its market when typed.
import type { SourceId } from '@md/protocol/base';
import { eqIgnoreAsciiCase, sourceFromWatchlistSlug, splitOnce } from './source.ts';

/** US listings on these venues map to Alpaca, which serves US equities. */
export const US_EXCHANGES = [
  'NASDAQ',
  'NYSE',
  'AMEX',
  'ARCA',
  'NYSEARCA',
  'BATS',
  'NYSEAMERICAN',
] as const;

/** What `PREFIX:SYMBOL` says (`venue::VenueQuery`). */
export interface VenueQuery {
  /** The text before the first colon, trimmed and upper-cased. */
  readonly prefix: string;
  /** The provider that serves the prefix; `undefined` for a venue none does. */
  readonly source: SourceId | undefined;
  /** What follows the colon, trimmed. May be empty while the user is still typing. */
  readonly symbol: string;
}

/**
 * The provider a venue prefix names, in any case and with stray spaces: a watchlist slug, or a US
 * stock exchange (Alpaca) (`venue::source_for_prefix`).
 */
export function sourceForPrefix(prefix: string): SourceId | undefined {
  const trimmed = prefix.trim();
  if (US_EXCHANGES.some((exchange) => eqIgnoreAsciiCase(exchange, trimmed))) {
    return 'alpaca';
  }
  return sourceFromWatchlistSlug(trimmed);
}

/**
 * Splits `text` at its first colon into a venue and a symbol. `undefined` when there is no colon
 * (`venue::parse`).
 */
export function parseVenueQuery(text: string): VenueQuery | undefined {
  const parts = splitOnce(text, ':');
  if (!parts) {
    return undefined;
  }
  const [prefix, symbol] = parts;
  return {
    source: sourceForPrefix(prefix),
    prefix: prefix.trim().toUpperCase(),
    symbol: symbol.trim(),
  };
}
