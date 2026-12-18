// Ported from DegenView src/model/market/venue.rs (GPL-3.0-only).
import type { SourceId } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { parseVenueQuery, US_EXCHANGES } from './venue.ts';

function sourceOf(text: string): SourceId | undefined {
  return parseVenueQuery(text)?.source;
}

describe('market/instrument/venue', () => {
  it('every_provider_slug_names_its_provider', () => {
    const cases: readonly [string, SourceId][] = [
      ['BINANCE', 'binance'],
      ['COINBASE', 'coinbase'],
      ['OKX', 'okx'],
      ['KRAKEN', 'kraken'],
      ['BYBIT', 'bybit'],
      ['GATEIO', 'gate'],
      ['MEXC', 'mexc'],
      ['COINGECKO', 'coin_gecko'],
      ['DEXSCREENER', 'dex_screener'],
      ['ALPACA', 'alpaca'],
      ['POLYMARKET', 'polymarket'],
      ['KALSHI', 'kalshi'],
      ['CMC', 'coin_market_cap'],
    ];
    for (const [slug, expected] of cases) {
      expect(sourceOf(`${slug}:X`), slug).toBe(expected);
    }
  });

  it('every_us_exchange_is_served_by_alpaca', () => {
    for (const exchange of US_EXCHANGES) {
      expect(sourceOf(`${exchange}:AAPL`), exchange).toBe('alpaca');
    }
  });

  it('a_prefix_is_read_in_any_case_and_with_spaces', () => {
    const query = parseVenueQuery('  Binance : btcusdt ');
    expect(query).toBeDefined();
    expect(query?.source).toBe('binance');
    expect(query?.prefix).toBe('BINANCE');
    expect(query?.symbol, 'the symbol keeps its case').toBe('btcusdt');
    expect(sourceOf('nYsE:ibm')).toBe('alpaca');
  });

  it('a_venue_no_provider_serves_keeps_its_prefix', () => {
    for (const prefix of ['KUCOIN', 'BITGET', 'HKEX', 'SSE', 'CME', 'FX']) {
      const query = parseVenueQuery(`${prefix.toLowerCase()}:BTCUSDT`);
      expect(query, prefix).toBeDefined();
      expect(query?.source, prefix).toBeUndefined();
      expect(query?.prefix).toBe(prefix);
      expect(query?.symbol).toBe('BTCUSDT');
    }
  });

  it('text_without_a_colon_is_no_venue_query', () => {
    expect(parseVenueQuery('BTCUSDT')).toBeUndefined();
    expect(parseVenueQuery('')).toBeUndefined();
  });

  it('only_the_first_colon_splits', () => {
    const query = parseVenueQuery('POLYMARKET:Fed: cut');
    expect(query).toBeDefined();
    expect(query?.source).toBe('polymarket');
    expect(query?.symbol).toBe('Fed: cut');
  });

  it('a_prefix_with_nothing_after_it_has_an_empty_symbol', () => {
    const query = parseVenueQuery('binance:');
    expect(query).toBeDefined();
    expect(query?.source).toBe('binance');
    expect(query?.symbol).toBe('');
    expect(parseVenueQuery(':BTC')?.source).toBeUndefined();
  });
});
