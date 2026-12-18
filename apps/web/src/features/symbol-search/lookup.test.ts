// Ported from DegenView src/ui/chart/symbol_picker/lookup.rs (GPL-3.0-only).
// What the box asks for: plain text, a served `VENUE:` prefix, a prefix nothing here serves, a
// colon inside a phrase, and the venues a search names. DegenView's tests of the Stocks,
// Predictions and Dashboards tabs have no tab here; where a test mixes them in, only its part for
// this app's tabs is ported, and the comment says what was left. Not ported:
// `dashboards_filter_titles_as_typed` (no Dashboards tab) and
// `a_venue_the_tab_does_not_list_is_reported` (every tab here lists every venue).
import { describe, expect, it } from 'vitest';
import { type Lookup, lookupIsEmpty, lookupOf, searchedVenues, shortName } from './lookup.ts';
import { type Scope, scopeSources } from './scope.ts';

function of(text: string, scope: Scope): Lookup {
  return lookupOf(text, scope, null);
}

describe('lookup', () => {
  it('plain_text_is_searched_as_typed', () => {
    const lookup = lookupOf('btc', 'all', 'coinbase');
    expect(lookup.query).toBe('btc');
    expect(lookup.venue).toBe('coinbase');
    expect(lookup.unsupported).toBeNull();
  });

  it('a_served_prefix_searches_the_symbol_on_that_venue_over_the_pull_down', () => {
    const lookup = lookupOf(' binance : BTCUSDT', 'all', 'coinbase');
    expect(lookup.query).toBe('BTCUSDT');
    expect(lookup.venue).toBe('binance');
    expect(lookup.unsupported).toBeNull();
    // DegenView reads `NASDAQ:AAPL` as Alpaca's; this app lists no shares, so NASDAQ is a venue
    // nothing here serves, and the symbol is searched everywhere.
    const stock = of('NASDAQ:AAPL', 'all');
    expect([stock.query, stock.venue, stock.unsupported]).toEqual(['AAPL', null, 'NASDAQ']);
  });

  it('a_prefix_alone_narrows_the_venue_and_waits_for_a_symbol', () => {
    const lookup = of('COINBASE:', 'all');
    expect(lookupIsEmpty(lookup)).toBe(true);
    expect(lookup.venue).toBe('coinbase');
  });

  it('a_venue_nothing_serves_is_named_and_searched_everywhere', () => {
    for (const prefix of ['kucoin', 'BITGET', 'HKEX', 'SSE', 'CME']) {
      const lookup = of(`${prefix}:BTCUSDT`, 'all');
      expect(lookup.unsupported).toBe(prefix.toUpperCase());
      expect(lookup.query).toBe('BTCUSDT');
      expect(lookup.venue).toBeNull();
    }
    // A venue picked in the pull-down does not narrow it: Binance's BTCUSDT must still show.
    const chosen = lookupOf('KUCOIN:BTCUSDT', 'all', 'coinbase');
    expect(chosen.unsupported).toBe('KUCOIN');
    expect(chosen.venue).toBeNull();
    expect(searchedVenues(chosen, 'all')).toHaveLength(scopeSources('all').length);
    // CoinMarketCap has indices, not markets to search.
    expect(of('CMC:BTC.D', 'all').unsupported).toBe('CMC');
  });

  it('a_colon_in_a_phrase_is_not_a_venue', () => {
    for (const text of ['KUCOIN:', 'Fed: rate cut', 'a:b', 'really long name:x', 'bad-venue:x']) {
      const lookup = of(text, 'all');
      expect(lookup.unsupported, text).toBeNull();
      expect(lookup.query, text).toBe(text);
    }
  });

  it('predictions_and_watchlists_read_only_a_prefix_they_know', () => {
    // The Predictions half (`Fed: cut`, `kalshi:fed`) has no tab here.
    const kucoin = of('KUCOIN:BTC', 'watchlists');
    expect([kucoin.query, kucoin.unsupported]).toEqual(['KUCOIN:BTC', null]);
    const listed = of('binance:btc', 'watchlists');
    expect([listed.query, listed.venue]).toEqual(['btc', 'binance']);
  });

  it('the_searched_venues_are_the_tabs_or_the_one_chosen', () => {
    const names = (lookup: Lookup, scope: Scope = 'all') =>
      searchedVenues(lookup, scope).map(shortName);
    expect(names(of('btc', 'all'))).toEqual([
      'Binance',
      'Binance Futures',
      'Coinbase',
      'OKX',
      'Kraken',
      'Bybit',
      'Bybit Perps',
      'Hyperliquid',
      'Gate.io',
      'MEXC',
      'DEXScreener',
      'CoinGecko',
      'Frankfurter',
    ]);
    expect(names(of('fed', 'predictions'), 'predictions')).toEqual(['Polymarket', 'Kalshi']);
    expect(names(of('coinbase:btc', 'all'))).toEqual(['Coinbase']);
  });

  it('names a venue the short way inside a sentence', () => {
    expect(shortName('alpaca')).toBe('Alpaca');
    expect(shortName('gate')).toBe('Gate.io');
  });
});
