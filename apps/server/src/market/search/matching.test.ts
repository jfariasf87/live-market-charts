// Ported from DegenView src/service/market/{binance,okx,kraken,bybit,mexc}.rs (the pair-matching
// tests) (GPL-3.0-only).
import type { SourceId } from '@md/protocol/base';
import type { MarketListing } from '@md/providers/provider';
import { describe, expect, it } from 'vitest';
import { matchingListings, searchNeedle } from './matching.ts';

/** A listed pair as each exchange lists it: its id, base and quote. */
function pair(source: SourceId, id: string, base: string, quote: string): MarketListing {
  return { market: { source, symbol: id }, symbol: id, base, quote, kind: 'spot' };
}

function found(source: SourceId, pairs: MarketListing[], query: string): string[] {
  return matchingListings(pairs, searchNeedle(source, query)).map((listing) => listing.symbol);
}

describe('a pair is found however it is typed', () => {
  it('binance: a_pair_is_found_however_it_is_separated', () => {
    const pairs = [
      pair('binance', 'BTCUSDT', 'BTC', 'USDT'),
      pair('binance', 'ETHBTC', 'ETH', 'BTC'),
    ];
    for (const query of ['btcusdt', 'BTC-USDT', 'btc/usdt', 'BTC USDT']) {
      expect(found('binance', pairs, query), query).toEqual(['BTCUSDT']);
    }
    expect(matchingListings(pairs, 'BTC')).toHaveLength(2);
  });

  it('okx: a_pair_is_found_however_it_is_separated', () => {
    const pairs = [pair('okx', 'BTC-USDT', 'BTC', 'USDT'), pair('okx', 'ETH-BTC', 'ETH', 'BTC')];
    for (const query of ['btcusdt', 'BTC-USDT', 'btc/usdt', 'BTC USDT']) {
      expect(found('okx', pairs, query), query).toEqual(['BTC-USDT']);
    }
    expect(matchingListings(pairs, 'BTC')).toHaveLength(2);
  });

  it('kraken: a_pair_is_found_however_it_is_separated_or_spelled', () => {
    const pairs = [
      pair('kraken', 'BTC/USD', 'BTC', 'USD'),
      pair('kraken', 'ETH/BTC', 'ETH', 'BTC'),
    ];
    for (const query of ['btcusd', 'BTC/USD', 'btc-usd', 'BTC USD', 'xbtusd']) {
      expect(found('kraken', pairs, query), query).toEqual(['BTC/USD']);
    }
    expect(matchingListings(pairs, 'BTC')).toHaveLength(2);
  });

  it('bybit: a_pair_is_found_however_it_is_separated', () => {
    const pairs = [pair('bybit', 'BTCUSDT', 'BTC', 'USDT'), pair('bybit', 'ETHBTC', 'ETH', 'BTC')];
    for (const query of ['btcusdt', 'BTC-USDT', 'btc/usdt', 'BTC USDT']) {
      expect(found('bybit', pairs, query), query).toEqual(['BTCUSDT']);
    }
    expect(matchingListings(pairs, 'BTC')).toHaveLength(2);
  });

  it('mexc: a_pair_is_found_however_it_is_separated', () => {
    const pairs = [pair('mexc', 'BTCUSDT', 'BTC', 'USDT'), pair('mexc', 'ETHBTC', 'ETH', 'BTC')];
    for (const query of ['btcusdt', 'BTC-USDT', 'btc/usdt', 'BTC USDT']) {
      expect(found('mexc', pairs, query), query).toEqual(['BTCUSDT']);
    }
    expect(matchingListings(pairs, 'BTC')).toHaveLength(2);
  });

  it('only Kraken reads the legacy XBT and XDG names', () => {
    expect(searchNeedle('kraken', 'xdg/usd')).toBe('DOGEUSD');
    expect(searchNeedle('binance', 'xbtusd')).toBe('XBTUSD');
  });
});
