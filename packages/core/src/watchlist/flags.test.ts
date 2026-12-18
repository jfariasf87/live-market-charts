// Ported from DegenView src/store/watchlist/{mod.rs,tests.rs} (GPL-3.0-only): the flag half of
// `rows_and_flags_saved_under_two_spellings_of_one_market_load_as_one`, and `set_flag`.
import { MAX_MARKET_FLAGS, type MarketFlag, MarketFlags } from '@md/protocol/watchlist';
import { describe, expect, it } from 'vitest';
import { marketRef } from '../market/instrument/index.ts';
import type { WatchlistResult } from './errors.ts';
import {
  clearMarketFlag,
  getMarketFlag,
  marketFlagsMap,
  rekeyMarketFlags,
  setMarketFlag,
} from './flags.ts';

function unwrap<T>(result: WatchlistResult<T>): T {
  if (!result.ok) {
    throw new Error(`unexpected error: ${result.error.kind}`);
  }
  return result.value;
}

describe('watchlist/flags', () => {
  it('sets, replaces and clears one flag per market, whichever spelling names it', () => {
    let state: MarketFlags = { revision: 0, flags: [] };

    const first = unwrap(setMarketFlag(state, marketRef('binance', 'btc'), 'red'));
    expect(first.changed).toBe(true);
    state = first.flags;
    expect(state.flags).toEqual([
      { market: { source: 'binance', symbol: 'BTCUSDT' }, color: 'red' },
    ]);
    expect(getMarketFlag(state, marketRef('binance', 'BTCUSDT'))).toBe('red');
    expect(getMarketFlag(state, marketRef('binance', 'btc/usdt'))).toBe('red');
    expect(getMarketFlag(state, marketRef('coinbase', 'BTC-USD'))).toBeUndefined();

    // The colour it already has, through another spelling: nothing to do.
    expect(unwrap(setMarketFlag(state, marketRef('binance', 'BTCUSDT'), 'red')).changed).toBe(
      false,
    );

    // Another colour replaces the one flag rather than adding a second.
    const blue = unwrap(setMarketFlag(state, marketRef('binance', 'BTC/USDT'), 'blue'));
    expect(blue.changed).toBe(true);
    state = blue.flags;
    expect(state.flags).toHaveLength(1);
    expect(getMarketFlag(state, marketRef('binance', 'BTC'))).toBe('blue');
    expect(MarketFlags.parse(state)).toEqual(state);

    const cleared = clearMarketFlag(state, marketRef('binance', 'btcusdt'));
    expect(cleared.changed).toBe(true);
    expect(cleared.flags.flags).toEqual([]);
    expect(clearMarketFlag(cleared.flags, marketRef('binance', 'BTC')).changed).toBe(false);
  });

  it('a new flag past the limit is refused; a flagged market can still change colour', () => {
    const flags: MarketFlag[] = Array.from({ length: MAX_MARKET_FLAGS }, (_, index) => ({
      market: { source: 'binance', symbol: `S${index}USDT` },
      color: 'red',
    }));
    const full: MarketFlags = { revision: 3, flags };
    expect(setMarketFlag(full, marketRef('binance', 'ETHUSDT'), 'red')).toEqual({
      ok: false,
      error: { kind: 'list_full' },
    });
    const recoloured = unwrap(setMarketFlag(full, marketRef('binance', 's0'), 'green'));
    expect(recoloured.flags.flags[0]).toEqual({
      market: { source: 'binance', symbol: 'S0USDT' },
      color: 'green',
    });
  });

  it('rows_and_flags_saved_under_two_spellings_of_one_market_load_as_one (the flags)', () => {
    // DegenView: `BINANCE:BTC` (Blue) moves to `BINANCE:BTCUSDT`; a flag already there wins.
    const legacy: MarketFlags = {
      revision: 2,
      flags: [
        { market: { source: 'binance', symbol: 'BTC' }, color: 'blue' },
        { market: { source: 'binance', symbol: 'ETHUSDT' }, color: 'red' },
        { market: { source: 'coinbase', symbol: 'eth/usd' }, color: 'yellow' },
        { market: { source: 'coinbase', symbol: 'ETH-USD' }, color: 'green' },
      ],
    };
    const rekeyed = rekeyMarketFlags(legacy);
    expect(rekeyed.changed).toBe(true);
    expect(rekeyed.flags.flags).toEqual([
      { market: { source: 'binance', symbol: 'BTCUSDT' }, color: 'blue' },
      { market: { source: 'binance', symbol: 'ETHUSDT' }, color: 'red' },
      { market: { source: 'coinbase', symbol: 'ETH-USD' }, color: 'green' },
    ]);
    expect(MarketFlags.parse(rekeyed.flags)).toEqual(rekeyed.flags);
    // Written back, the next load has nothing to repair.
    const again = rekeyMarketFlags(rekeyed.flags);
    expect(again.changed).toBe(false);
    expect(again.flags).toBe(rekeyed.flags);

    const map = marketFlagsMap(rekeyed.flags);
    expect(map.get('BINANCE:BTCUSDT')).toBe('blue');
    expect(map.get('COINBASE:ETH-USD')).toBe('green');
  });
});
