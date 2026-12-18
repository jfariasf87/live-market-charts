// The recent picks: newest first, one row per market, at most 24, no price kept, and a browser
// that holds something unreadable or refuses to store is no failure.
import { describe, expect, it } from 'vitest';
import { loadRecents, RECENT_LIMIT, RECENTS_KEY, recordRecent, storeRecents } from './recents.ts';
import { pair } from './testing.tsx';

/** A storage over a plain map, which can be told to refuse. */
function memoryStorage(refuse = false): Storage {
  const held = new Map<string, string>();
  return {
    get length() {
      return held.size;
    },
    clear: () => held.clear(),
    key: (index) => [...held.keys()][index] ?? null,
    getItem: (key) => held.get(key) ?? null,
    removeItem: (key) => {
      held.delete(key);
    },
    setItem: (key, value) => {
      if (refuse) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      held.set(key, value);
    },
  };
}

describe('recents', () => {
  it('puts a pick first, once, without its price, and keeps at most the limit', () => {
    const btc = { ...pair('binance', 'BTCUSDT', 'BTC', 'USDT'), price: 76_000 };
    const eth = pair('binance', 'ETHUSDT', 'ETH', 'USDT');
    const once = recordRecent(recordRecent([], btc), eth);
    expect(recordRecent(once, btc).map((each) => each.symbol)).toEqual(['BTCUSDT', 'ETHUSDT']);
    expect(recordRecent([], btc)[0]).not.toHaveProperty('price');
    const many = Array.from({ length: 30 }, (_, index) =>
      pair('binance', `C${index}USDT`, `C${index}`, 'USDT'),
    ).reduce(recordRecent, [] as ReturnType<typeof recordRecent>);
    expect(many).toHaveLength(RECENT_LIMIT);
    expect(many[0]?.symbol).toBe('C29USDT');
  });

  it('keeps no prediction market or index', () => {
    const kept = [pair('binance', 'BTCUSDT', 'BTC', 'USDT')];
    const index = {
      market: { source: 'coin_market_cap', symbol: 'fear' },
      symbol: 'Fear',
      kind: 'index',
    } as const;
    expect(recordRecent(kept, index)).toBe(kept);
  });

  it('reads back what it stored, and nothing from what it cannot read', () => {
    const storage = memoryStorage();
    const recents = [pair('coinbase', 'BTC-USD', 'BTC', 'USD')];
    storeRecents(storage, recents);
    expect(loadRecents(storage)).toEqual(recents);
    storage.setItem(RECENTS_KEY, JSON.stringify([{ nonsense: true }, ...recents]));
    expect(loadRecents(storage)).toEqual(recents);
    storage.setItem(RECENTS_KEY, '{not json');
    expect(loadRecents(storage)).toEqual([]);
    storeRecents(storage, []);
    expect(storage.getItem(RECENTS_KEY)).toBeNull();
    expect(loadRecents(null)).toEqual([]);
  });

  it('carries on when the browser refuses to store', () => {
    expect(() =>
      storeRecents(memoryStorage(true), [pair('binance', 'BTCUSDT', 'BTC', 'USDT')]),
    ).not.toThrow();
  });
});
