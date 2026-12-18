// Ported from DegenView src/ui/chart/symbol_picker/watchlists.rs (GPL-3.0-only).
// The Watchlists tab's rows: named as the exchanges name them, what the picker cannot open left
// out, lists kept in order, the box filtering by ticker, asset or company. DegenView's share row
// (`AAPL — Apple Inc.` from Alpaca) is left out here like a prediction market, since this app
// lists no shares.
import type { SourceId } from '@md/protocol/base';
import type { WatchlistMarket } from '@md/protocol/watchlist';
import { describe, expect, it } from 'vitest';
import { hit, pair, watchlist } from './testing.tsx';
import { matchesWatchlist, watchlistGroups, watchlistMarket } from './watchlists.ts';

function item(source: SourceId, id: string, name: string): WatchlistMarket {
  return { kind: 'market', id: `${source}-${id}`, market: { source, symbol: id }, name };
}

describe('watchlists', () => {
  it('watchlist_rows_read_as_the_exchange_names_them', () => {
    const btc = watchlistMarket(item('binance', 'BTCUSDT', 'BTC/USDT'));
    expect(btc?.symbol).toBe('BTCUSDT');
    expect([btc?.base, btc?.quote]).toEqual(['BTC', 'USDT']);
    const eth = watchlistMarket(item('coinbase', 'eth-usd', 'ETH/USD'));
    expect(eth?.symbol).toBe('ETH-USD');
    expect([eth?.base, eth?.quote]).toEqual(['ETH', 'USD']);
    const dex = watchlistMarket(item('dex_screener', '0xpair', 'PEPE/WETH'));
    expect(dex?.symbol).toBe('PEPE/WETH');
    expect(dex?.market.symbol).toBe('0xpair');
    expect(dex?.quote).toBe('WETH');
  });

  it('what_the_picker_cannot_open_is_left_out', () => {
    expect(watchlistMarket(item('coin_market_cap', 'fear-greed', 'Fear'))).toBeNull();
    expect(watchlistMarket(item('alpaca', 'AAPL', 'Apple Inc.'))).toBeNull();
    expect(watchlistMarket(item('polymarket', 'token', 'Will it?'))?.kind).toBe('prediction');
    expect(watchlistMarket(item('binance_futures', 'NVDAUSDT', 'NVDAUSDT'))?.kind).toBe('perp');
    expect(watchlistMarket(item('frankfurter', 'EUR/USD', 'EUR/USD'))?.kind).toBe('reference');
  });

  it('lists_with_nothing_to_open_are_dropped_and_order_is_kept', () => {
    const crypto = watchlist('Crypto', [
      { source: 'binance', symbol: 'ETHUSDT', name: 'ETH' },
      { source: 'binance', symbol: 'BTCUSDT', name: 'BTC' },
    ]);
    const unopenable = watchlist('Shares', [{ source: 'alpaca', symbol: 'AAPL', name: 'Apple' }]);
    const groups = watchlistGroups([crypto, unopenable, watchlist('Empty', [])]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.name).toBe('Crypto');
    expect(groups[0]?.markets.map((market) => market.symbol)).toEqual(['ETHUSDT', 'BTCUSDT']);
  });

  it('the_query_filters_by_ticker_asset_or_company', () => {
    const apple = hit('alpaca', 'AAPL — Apple Inc.', 'AAPL');
    const btc = pair('binance', 'BTCUSDT', 'BTC', 'USDT');
    expect(matchesWatchlist(apple, '')).toBe(true);
    expect(matchesWatchlist(apple, 'apple')).toBe(true);
    expect(matchesWatchlist(apple, 'aap')).toBe(true);
    expect(matchesWatchlist(apple, 'btc')).toBe(false);
    expect(matchesWatchlist(btc, 'btc-usdt')).toBe(true);
    expect(matchesWatchlist(btc, 'BTC')).toBe(true);
    expect(matchesWatchlist(btc, 'eth')).toBe(false);
  });

  it('reads Gate.io and Kraken pairs, and a CoinGecko coin by its label', () => {
    const gate = watchlistMarket(item('gate', 'btc_usdt', 'BTC_USDT'));
    expect([gate?.symbol, gate?.base, gate?.quote]).toEqual(['BTC_USDT', 'BTC', 'USDT']);
    const kraken = watchlistMarket(item('kraken', 'BTC/USD', 'BTC/USD'));
    expect([kraken?.base, kraken?.quote]).toEqual(['BTC', 'USD']);
    const coin = watchlistMarket({ ...item('coin_gecko', 'bitcoin', 'Bitcoin'), label: 'btc' });
    expect([coin?.symbol, coin?.market.symbol, coin?.kind]).toEqual([
      'BTC',
      'bitcoin',
      'aggregate',
    ]);
    // A bare asset has no quote to name.
    expect(watchlistMarket(item('binance', 'BTC', 'BTC'))?.quote).toBeUndefined();
  });
});
