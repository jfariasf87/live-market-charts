import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  MAX_MARKET_FLAGS,
  MAX_WATCHLIST_ENTRIES,
  MAX_WATCHLIST_NAME_CHARS,
  MarketFlag,
  MarketFlags,
  routes,
  WATCHLIST_DISPLAY_DEFAULTS,
  Watchlist,
  WatchlistDisplay,
  WatchlistEntry,
  WatchlistEntryAdd,
  WatchlistEntryUpdate,
  WatchlistFlag,
  WatchlistImport,
  WatchlistImportResult,
  WatchlistList,
  WatchlistMarket,
  WatchlistName,
  WatchlistReorder,
  WatchlistUpdate,
} from './index.ts';

function roundTrip<T extends z.ZodType>(schema: T, value: z.output<T>): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
}

/** Refused, with an issue at `path`: the refinement under test fired, not some other check. */
function refused(schema: z.ZodType, value: unknown, path: (string | number)[]): void {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
}

const T0 = 1_763_700_000_000;

const entries = {
  market: {
    kind: 'market',
    id: 'e_btc',
    market: { source: 'binance', symbol: 'BTCUSDT' },
    name: 'BTCUSDT',
    label: 'BTC',
    note: 'Breakout above 100k?',
  },
  section: { kind: 'section', id: 'e_majors', title: 'Majors', collapsed: false },
} as const satisfies Record<WatchlistEntry['kind'], WatchlistEntry>;

const favorites: Watchlist = {
  id: 'w_fav',
  revision: 7,
  name: 'Favorites',
  entries: [
    entries.section,
    entries.market,
    {
      kind: 'market',
      id: 'e_eth',
      market: { source: 'coinbase', symbol: 'ETH-USD' },
      name: 'ETH-USD',
      label: 'ETH-USD',
    },
    { kind: 'section', id: 'e_events', title: 'Events', collapsed: true },
    {
      kind: 'market',
      id: 'e_fed',
      market: {
        source: 'polymarket',
        symbol: '21742633143463906290569050155826241533067272736897614950488156847949938836455',
      },
      name: 'Fed decision in December? · Hold',
      imageUrl: 'https://polymarket-upload.s3.us-east-2.amazonaws.com/fed.png',
    },
  ],
  display: WATCHLIST_DISPLAY_DEFAULTS,
  isFavorites: true,
  createdAt: T0 - 86_400_000,
  updatedAt: T0,
};

const crypto: Watchlist = {
  ...favorites,
  id: 'w_crypto',
  name: 'Crypto',
  isFavorites: false,
  entries: [entries.market],
  display: {
    columns: ['last', 'change', 'change_percent', 'volume'],
    sort: { key: 'change_percent', ascending: false },
    showsDescription: false,
    showsChart: true,
  },
};

describe('watchlist', () => {
  it('round-trips lists of markets and sections', () => {
    expect(Object.keys(entries).sort()).toEqual(
      WatchlistEntry.options.map((option) => option.shape.kind.value).sort(),
    );
    roundTrip(Watchlist, favorites);
    roundTrip(WatchlistList, { watchlists: [favorites, crypto] });
    roundTrip(WatchlistDisplay, WATCHLIST_DISPLAY_DEFAULTS);
  });

  it('round-trips the write bodies', () => {
    roundTrip(WatchlistUpdate, { revision: 7, name: 'Watching' });
    const { id: _, ...market } = entries.market;
    roundTrip(WatchlistEntryAdd, { revision: 7, entry: market, before: 'e_eth' });
    roundTrip(WatchlistEntryAdd, { revision: 7, entry: { kind: 'section', title: 'Stocks' } });
    roundTrip(WatchlistEntryUpdate, { revision: 7, change: { kind: 'market', note: null } });
    roundTrip(WatchlistEntryUpdate, { revision: 7, change: { kind: 'market', name: 'Bitcoin' } });
    roundTrip(WatchlistEntryUpdate, { revision: 7, change: { kind: 'section', collapsed: true } });
    roundTrip(WatchlistReorder, { revision: 7, entryIds: ['e_eth', 'e_btc'], before: 'e_majors' });
    roundTrip(WatchlistImport, {
      revision: 7,
      text: '###Majors\nBINANCE:BTCUSDT\nCOINBASE:ETH-USD',
    });
  });

  it('round-trips an import and its report', () => {
    roundTrip(WatchlistImportResult, {
      watchlist: crypto,
      report: {
        added: 2,
        duplicates: 1,
        sectionsAdded: 1,
        skipped: [{ line: 4, text: 'KUCOIN:BTCUSDT', reason: 'KUCOIN isn’t supported' }],
        skippedNotShown: 0,
        truncated: false,
      },
    });
  });

  it('keeps names within DegenView’s rules', () => {
    expect(WatchlistName.parse('  Majors ')).toBe('Majors');
    refused(WatchlistName, '   ', []);
    refused(WatchlistName, 'x'.repeat(MAX_WATCHLIST_NAME_CHARS + 1), []);
    refused(WatchlistName, 'Line\u0007bell', []);
  });

  it('counts a name in characters, as DegenView does, not UTF-16 units', () => {
    // Each emoji is two UTF-16 units but one character.
    const atLimit = '🚀'.repeat(MAX_WATCHLIST_NAME_CHARS);
    expect(WatchlistName.parse(atLimit)).toBe(atLimit);
    refused(WatchlistName, `${atLimit}🚀`, []);
  });

  it('refuses a row id used twice', () => {
    const twice = { ...favorites, entries: [entries.market, { ...entries.section, id: 'e_btc' }] };
    refused(Watchlist, twice, ['entries']);
  });

  it('refuses a market in the list twice', () => {
    const again = { ...entries.market, id: 'e_btc_2' };
    refused(Watchlist, { ...favorites, entries: [entries.market, again] }, ['entries']);
  });

  it('refuses more rows than a list holds', () => {
    const rows = Array.from({ length: MAX_WATCHLIST_ENTRIES + 1 }, (_, i) => ({
      kind: 'section',
      id: `e_${i}`,
      title: `Section ${i}`,
      collapsed: false,
    }));
    refused(Watchlist, { ...favorites, entries: rows }, ['entries']);
  });

  it('refuses lists without exactly one Favorites', () => {
    refused(WatchlistList, { watchlists: [crypto] }, ['watchlists']);
    refused(WatchlistList, { watchlists: [favorites, { ...crypto, isFavorites: true }] }, [
      'watchlists',
    ]);
  });

  it('refuses a column shown twice', () => {
    const display = { ...WATCHLIST_DISPLAY_DEFAULTS, columns: ['last', 'last'] };
    refused(WatchlistDisplay, display, ['columns']);
  });

  it('refuses writes that change nothing', () => {
    refused(WatchlistUpdate, { revision: 7 }, []);
    refused(WatchlistEntryUpdate, { revision: 7, change: { kind: 'market' } }, ['change']);
    refused(WatchlistEntryUpdate, { revision: 7, change: { kind: 'section' } }, ['change']);
  });

  it('refuses a reorder naming an entry twice', () => {
    refused(WatchlistReorder, { revision: 7, entryIds: ['e_btc', 'e_btc'] }, ['entryIds']);
  });

  it('keeps flags on markets, not on rows', () => {
    expect('flag' in WatchlistMarket.shape).toBe(false);
    const { id: _, ...market } = entries.market;
    const added = WatchlistEntryAdd.parse({ revision: 7, entry: { ...market, flag: 'red' } });
    expect(added.entry).not.toHaveProperty('flag');
    refused(WatchlistEntryUpdate, { revision: 7, change: { kind: 'market', flag: 'red' } }, [
      'change',
    ]);
  });

  it('round-trips the flags of every market, one colour of each', () => {
    const flags = WatchlistFlag.options.map((color, i) => ({
      market: { source: 'binance' as const, symbol: `C${i}USDT` },
      color,
    }));
    expect(WatchlistFlag.options).toEqual(['red', 'orange', 'yellow', 'green', 'blue', 'purple']);
    roundTrip(MarketFlags, { revision: 3, flags });
    roundTrip(MarketFlags, { revision: 0, flags: [] });
    roundTrip(MarketFlag, { market: entries.market.market, color: 'green' });
    refused(MarketFlag, { market: entries.market.market, color: 'pink' }, ['color']);
  });

  it('refuses a market flagged twice', () => {
    const flags = [
      { market: entries.market.market, color: 'green' },
      { market: entries.market.market, color: 'red' },
    ];
    refused(MarketFlags, { revision: 3, flags }, ['flags']);
  });

  it('refuses more flags than the document holds', () => {
    const flags = Array.from({ length: MAX_MARKET_FLAGS + 1 }, (_, i) => ({
      market: { source: 'binance', symbol: `C${i}USDT` },
      color: 'blue',
    }));
    refused(MarketFlags, { revision: 3, flags }, ['flags']);
  });

  it('sets and clears one market’s flag without a revision', () => {
    expect(routes.setFlag.body).toBe(MarketFlag);
    expect(routes.clearFlag.query.parse({ source: 'coinbase', symbol: 'ETH-USD' })).toEqual({
      source: 'coinbase',
      symbol: 'ETH-USD',
    });
    expect(routes.flags.path).toBe('/watchlist-flags');
  });
});
