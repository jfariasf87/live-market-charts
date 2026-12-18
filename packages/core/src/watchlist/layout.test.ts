// Ported from DegenView src/model/watchlist/layout.rs (GPL-3.0-only).
import type { EntityId, MarketRef } from '@md/protocol/base';
import type { Watchlist, WatchlistFlag, WatchlistMarket } from '@md/protocol/watchlist';
import { describe, expect, it } from 'vitest';
import { marketKey, marketRef } from '../market/instrument/index.ts';
import type { WatchlistResult } from './errors.ts';
import {
  type LayoutRow,
  layoutRowKey,
  layoutWatchlistRows,
  naturalCompare,
  resolveRowMove,
  resolveSectionMove,
} from './layout.ts';
import type { QuoteValues } from './quote.ts';
import {
  addMarket,
  addSection,
  createIdGenerator,
  createWatchlist,
  createWatchlistMarket,
  type IdGenerator,
  moveEntries,
  setSectionCollapsed,
  WATCHLIST_SORT_MANUAL,
} from './watchlist.ts';

const NOW = 1_763_700_000_000;

function unwrap<T>(result: WatchlistResult<T>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(`unexpected error: ${result.error.kind}`);
  }
  return result.value;
}

function item(nextId: IdGenerator, symbol: string): WatchlistMarket {
  return createWatchlistMarket(
    nextId(),
    marketRef('binance', symbol),
    `${symbol} coin`,
    symbol.replace(/USDT$/, ''),
  );
}

/** BTC ETH [Majors] SOL XRP [Watching] DOGE [Empty] */
function sample(): { readonly list: Watchlist; readonly ids: readonly EntityId[] } {
  const nextId = createIdGenerator();
  let list = createWatchlist(nextId(), 'Crypto', NOW);
  const ids: EntityId[] = [];
  for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
    const entry = item(nextId, symbol);
    ids.push(entry.id);
    list = unwrap(addMarket(list, entry));
  }
  const majors = unwrap(addSection(list, 'Majors', nextId));
  list = majors.watchlist;
  ids.push(majors.section.id);
  for (const symbol of ['SOLUSDT', 'XRPUSDT']) {
    const entry = item(nextId, symbol);
    ids.push(entry.id);
    list = unwrap(addMarket(list, entry));
  }
  const watching = unwrap(addSection(list, 'Watching', nextId));
  list = watching.watchlist;
  ids.push(watching.section.id);
  const doge = item(nextId, 'DOGEUSDT');
  ids.push(doge.id);
  list = unwrap(addMarket(list, doge));
  const empty = unwrap(addSection(list, 'Empty', nextId));
  list = empty.watchlist;
  ids.push(empty.section.id);
  return { list, ids };
}

const noQuotes = (): QuoteValues | undefined => undefined;
const emptyFlags: ReadonlyMap<string, WatchlistFlag> = new Map();

function manual(list: Watchlist): LayoutRow[] {
  return layoutWatchlistRows(list, { text: '' }, emptyFlags, WATCHLIST_SORT_MANUAL, noQuotes);
}

function rowLabel(row: LayoutRow): string {
  switch (row.kind) {
    case 'section':
      return `[${row.section.title} ${row.count}]`;
    case 'market':
      return row.item.label ?? row.item.name;
    case 'empty_section':
      return '(empty)';
  }
}

function labels(rows: readonly LayoutRow[]): string[] {
  return rows.map(rowLabel);
}

function quoteFor(
  prices: readonly (readonly [string, number, number])[],
): (market: MarketRef) => QuoteValues | undefined {
  return (market) => {
    const found = prices.find(([symbol]) => symbol === market.symbol);
    if (!found) return undefined;
    return { last: found[1], changePercent: found[2], freshness: 'live' };
  };
}

describe('watchlist/layout', () => {
  it('manual_rows_follow_stored_order_with_counts_and_placeholders', () => {
    const { list } = sample();
    expect(labels(manual(list))).toEqual([
      'BTC',
      'ETH',
      '[Majors 2]',
      'SOL',
      'XRP',
      '[Watching 1]',
      'DOGE',
      '[Empty 0]',
      '(empty)',
    ]);
  });

  it('collapsed_sections_hide_rows_but_keep_the_heading_count', () => {
    const { list: initial, ids } = sample();
    const majorsId = ids[2];
    expect(majorsId).toBeDefined();
    if (majorsId) {
      const list = unwrap(setSectionCollapsed(initial, majorsId, true));
      expect(labels(manual(list))).toEqual([
        'BTC',
        'ETH',
        '[Majors 2]',
        '[Watching 1]',
        'DOGE',
        '[Empty 0]',
        '(empty)',
      ]);
    }
  });

  it('sorting_orders_inside_sections_and_puts_missing_values_last', () => {
    const { list } = sample();
    const quotes = quoteFor([
      ['BTCUSDT', 100.0, 1.0],
      ['ETHUSDT', 50.0, 3.0],
      ['SOLUSDT', 10.0, -2.0],
      // XRP has no quote.
    ]);
    const byPercent = (ascending: boolean) =>
      labels(
        layoutWatchlistRows(
          list,
          { text: '' },
          emptyFlags,
          { key: 'change_percent', ascending },
          quotes,
        ),
      );
    expect(byPercent(false)).toEqual([
      'ETH',
      'BTC',
      '[Majors 2]',
      'SOL',
      'XRP',
      '[Watching 1]',
      'DOGE',
      '[Empty 0]',
      '(empty)',
    ]);
    // Ascending flips the values but the unquoted market is still last.
    expect(byPercent(true)).toEqual([
      'BTC',
      'ETH',
      '[Majors 2]',
      'SOL',
      'XRP',
      '[Watching 1]',
      'DOGE',
      '[Empty 0]',
      '(empty)',
    ]);
    // Sorting never touches the stored order.
    expect(list.entries).toHaveLength(8);
  });

  it('symbol_sort_is_natural_and_case_insensitive', () => {
    expect(naturalCompare('eth2', 'ETH10')).toBeLessThan(0);
    expect(naturalCompare('BTC', 'btc')).toBe(0);
    expect(naturalCompare('BTC', 'BTCB')).toBeLessThan(0);
    expect(naturalCompare('a007', 'a7')).toBe(0);

    const nextId = createIdGenerator();
    let list = createWatchlist(nextId(), 'X', NOW);
    for (const symbol of ['ZEC', 'ada', 'ETH10', 'ETH2']) {
      list = unwrap(
        addMarket(
          list,
          createWatchlistMarket(nextId(), marketRef('binance', `${symbol}USDT`), symbol, symbol),
        ),
      );
    }
    const sorted = labels(
      layoutWatchlistRows(
        list,
        { text: '' },
        emptyFlags,
        { key: 'symbol', ascending: true },
        noQuotes,
      ),
    );
    expect(sorted).toEqual(['ada', 'ETH2', 'ETH10', 'ZEC']);
  });

  it('filter_matches_name_symbol_provider_and_hides_emptied_sections', () => {
    const { list } = sample();
    const byText = (text: string) =>
      labels(layoutWatchlistRows(list, { text }, emptyFlags, WATCHLIST_SORT_MANUAL, noQuotes));
    expect(byText('btc')).toEqual(['BTC']);
    expect(byText('  SOLUSDT COIN ')).toEqual(['[Majors 1]', 'SOL']);
    expect(
      byText('binance'),
      'all five markets and the two sections that still hold one',
    ).toHaveLength(5 + 2);
    expect(byText('nothing')).toEqual([]);
  });

  it('flag_filter_reads_the_global_flag_map', () => {
    const { list } = sample();
    const flags = new Map<string, WatchlistFlag>([
      [marketKey(marketRef('binance', 'xrpusdt')), 'red'],
    ]);
    const filtered = layoutWatchlistRows(
      list,
      { text: '', flag: 'red' },
      flags,
      WATCHLIST_SORT_MANUAL,
      noQuotes,
    );
    expect(labels(filtered)).toEqual(['[Majors 1]', 'XRP']);
  });

  it('dropping_a_symbol_resolves_to_a_stored_move', () => {
    const { list, ids } = sample();
    const rows = manual(list);
    // rows: 0 BTC 1 ETH 2 [Majors] 3 SOL 4 XRP 5 [Watching] 6 DOGE 7 [Empty] 8 (empty)
    const [btcId, , , solId, xrpId, watchingId] = ids;
    expect(btcId && solId && xrpId && watchingId).toBeTruthy();
    if (btcId && solId && xrpId && watchingId) {
      // BTC dropped between SOL and XRP.
      expect(resolveRowMove(rows, [0], 4)).toEqual({ ids: [btcId], before: xrpId });
      // Dropped just before the next heading: end of Majors.
      expect(resolveRowMove(rows, [0], 5)).toEqual({ ids: [btcId], before: watchingId });
      // Dropped under a heading: first in the section.
      expect(resolveRowMove(rows, [0], 3)?.before).toBe(solId);
      // Dropped on the empty placeholder resolves to "the end", nothing follows it.
      expect(resolveRowMove(rows, [0], 8)).toEqual({ ids: [btcId], before: undefined });
      // Dropped where it already is: nothing to do.
      expect(resolveRowMove(rows, [0], 0)).toBeUndefined();
      expect(resolveRowMove(rows, [0], 1)).toBeUndefined();
      expect(resolveRowMove(rows, [], 3)).toBeUndefined();
      // A placeholder alone is not movable.
      expect(resolveRowMove(rows, [8], 0)).toBeUndefined();
    }
  });

  it('resolved_moves_apply_to_the_stored_list', () => {
    const { list: initial } = sample();
    const rows = manual(initial);
    const drop = resolveRowMove(rows, [0, 1], 5);
    expect(drop).toBeDefined();
    if (drop) {
      const list = unwrap(moveEntries(initial, drop.ids, drop.before));
      expect(labels(manual(list))).toEqual([
        '[Majors 4]',
        'SOL',
        'XRP',
        'BTC',
        'ETH',
        '[Watching 1]',
        'DOGE',
        '[Empty 0]',
        '(empty)',
      ]);
    }
  });

  it('sorted_or_filtered_drops_only_change_section', () => {
    const { list, ids } = sample();
    const rows = manual(list);
    const [btcId, , , solId, , watchingId, , emptyId] = ids;
    expect(btcId && solId && watchingId && emptyId).toBeTruthy();
    if (btcId && solId && watchingId && emptyId) {
      // BTC (root) dropped under the Watching heading (above row 6) -> Watching.
      expect(resolveSectionMove(rows, [0], 6)).toEqual({
        ids: [btcId],
        sectionId: watchingId,
      });
      // Dropped above everything: root. BTC and ETH are already there; SOL is not.
      expect(resolveSectionMove(rows, [0, 1, 3], 0)).toEqual({
        ids: [solId],
        sectionId: undefined,
      });
      // Dropped onto the empty section's placeholder.
      expect(resolveSectionMove(rows, [0], 9)?.sectionId).toBe(emptyId);
      // Same section: nothing.
      expect(resolveSectionMove(rows, [3], 5)).toBeUndefined();
      // Headings are not handled here.
      expect(resolveSectionMove(rows, [2], 0)).toBeUndefined();
    }
  });

  it('row_keys_are_distinct_including_placeholders', () => {
    const { list } = sample();
    const keys = new Set(manual(list).map(layoutRowKey));
    expect(keys.size).toBe(9);
  });
});
