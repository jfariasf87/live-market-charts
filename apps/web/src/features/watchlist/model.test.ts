// Ported from DegenView src/ui/watchlist/sidebar/tests.rs, src/ui/watchlist/rows.rs,
// src/ui/watchlist/style.rs and src/workspace/grid.rs (GPL-3.0-only).
// The panel's rules apart from React: which list a panel shows, the highlight following the chart,
// where a drag lands, the prompts' words, the line under a name, the widths, and the star's keys.
// Then this app's own: where a market goes to end a section, the rows a hit or a chart makes, a
// row's link, and the words of each refusal.
import { marketKey } from '@md/core/market/instrument';
import {
  addMarket,
  addSection,
  createWatchlist,
  createWatchlistMarket,
  setDisplayColumn,
} from '@md/core/watchlist';
import type { MarketRef } from '@md/protocol/base';
import { problemType } from '@md/protocol/errors';
import { WATCHLIST_DISPLAY_DEFAULTS, type Watchlist } from '@md/protocol/watchlist';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../api/client.ts';
import { entryForChart, entryForHit } from './actions.ts';
import { chartLink } from './links.ts';
import {
  COLUMN_GAP,
  columnWidth,
  insertionIndex,
  marketKeys,
  minimumPanelWidth,
  NO_SELECTION,
  promptConfirm,
  promptMessage,
  promptNewListWith,
  promptTitle,
  ROW_HEIGHT_COMPACT,
  ROW_HEIGHT_WITH_SUBTITLE,
  resolveList,
  rowHeight,
  sectionEnd,
  subtitle,
  syncSelection,
} from './model.ts';
import { failureNotice } from './notices.ts';

let made = 0;
const ids = () => {
  made += 1;
  return `id${made}`;
};

function list(name: string, isFavorites = false): Watchlist {
  return createWatchlist(ids(), name, 0, { isFavorites });
}

function lists(): Watchlist[] {
  return [list('Crypto'), list('Favorites', true)];
}

function item(symbol: string, source: MarketRef['source'] = 'binance') {
  return createWatchlistMarket(ids(), { source, symbol }, symbol, symbol);
}

function added(into: Watchlist, ...rows: ReturnType<typeof item>[]): Watchlist {
  return rows.reduce((current, row) => {
    const result = addMarket(current, row);
    if (!result.ok) throw new Error(result.error.kind);
    return result.value;
  }, into);
}

describe('the list a panel shows', () => {
  it('the_window_shows_its_pick_else_favorites_else_the_first', () => {
    const all = lists();
    const [crypto, favorites] = all as [Watchlist, Watchlist];
    expect(resolveList(all, null).list?.name).toBe('Favorites');
    expect(resolveList(all, crypto.id).list?.name).toBe('Crypto');
    // The picked list was deleted elsewhere: fall back, and remember the fallback.
    const fallback = resolveList(all, '999');
    expect(fallback.list?.name).toBe('Favorites');
    expect(fallback.picked).toBe(favorites.id);
    const none = resolveList([], fallback.picked);
    expect(none.list).toBeUndefined();
    expect(none.picked).toBeNull();
    expect(resolveList([list('Solo')], none.picked).list?.name).toBe('Solo');
  });
});

describe('the highlight', () => {
  it('highlight_follows_the_focused_chart_and_only_resyncs_on_change', () => {
    const btc = item('BTCUSDT');
    const eth = item('ETHUSDT');
    const l = added(list('L'), btc, eth);

    const focused = { source: 'binance', symbol: 'ethusdt' } as const;
    let state = syncSelection(NO_SELECTION, l, focused);
    expect(state.entry).toBe(eth.id);

    // A click selects BTC; with the same focus the next frame must not undo it.
    state = { ...state, entry: btc.id };
    state = syncSelection(state, l, focused);
    expect(state.entry).toBe(btc.id);

    // Focus moves to a market not in the list: nothing is highlighted.
    state = syncSelection(state, l, { source: 'coinbase', symbol: 'BTC-USD' });
    expect(state.entry).toBeUndefined();
    state = syncSelection(state, l, undefined);
    expect(state.entry).toBeUndefined();
  });
});

describe('dragging', () => {
  it('insertion_follows_row_middles', () => {
    const rect = (top: number) => ({ top, bottom: top + 40 });
    const rects = [rect(0), rect(40), rect(80)];
    expect(insertionIndex(rects, -10)).toBe(0);
    expect(insertionIndex(rects, 19)).toBe(0);
    expect(insertionIndex(rects, 21)).toBe(1);
    expect(insertionIndex(rects, 95)).toBe(2);
    expect(insertionIndex(rects, 105)).toBe(3);
    expect(insertionIndex([], 5)).toBe(0);
  });
});

describe('the name prompts', () => {
  it('prompts_describe_themselves', () => {
    expect(promptConfirm({ kind: 'new_list' })).toBe('Create');
    expect(promptConfirm({ kind: 'rename_list', list: '1' })).toBe('Rename');
    expect(promptTitle({ kind: 'copy_list', list: '1' })).toBe('Make a Copy');
    expect(promptMessage({ kind: 'rename_section', list: '1', section: '2' })).toBe(
      'Enter a new name.',
    );
  });

  it('new_list_prompt_can_carry_a_market', () => {
    const prompt = promptNewListWith(item('SOLUSDT'));
    expect(prompt.kind.kind).toBe('new_list_with');
    expect(promptMessage(prompt.kind)).toBe('Name the new watchlist. SOLUSDT will be added to it.');
    expect(prompt.text).toBe('');
  });
});

describe('rows', () => {
  it('subtitle_leads_with_the_label_only_when_it_adds_something', () => {
    const row = (source: MarketRef['source'], symbol: string, name: string, label: string) =>
      createWatchlistMarket('r', { source, symbol }, name, label);
    expect(subtitle(row('binance', 'BTCUSDT', 'BTCUSDT', 'btcusdt'))).toBe('Binance');
    expect(subtitle(row('alpaca', 'AAPL', 'Apple Inc.', 'AAPL'))).toBe('AAPL · Alpaca (IEX)');
    expect(subtitle(row('binance', 'X', 'X coin', ''))).toBe('Binance');
    expect(subtitle(row('polymarket', 'opaque-token', 'Will it rain?', ''))).toBe('Polymarket');
    expect(subtitle(row('polymarket', 'opaque-token', 'Will it rain?', '0xdeadbeef'))).toBe(
      'Polymarket',
    );
  });

  it('row_height_follows_the_subtitle_setting', () => {
    const display = { ...WATCHLIST_DISPLAY_DEFAULTS };
    expect(rowHeight(display)).toBe(ROW_HEIGHT_WITH_SUBTITLE);
    expect(rowHeight({ ...display, showsDescription: false })).toBe(ROW_HEIGHT_COMPACT);
  });

  it('panel_minimum_grows_with_columns', () => {
    const two = { ...WATCHLIST_DISPLAY_DEFAULTS };
    const three = setDisplayColumn(two, 'volume', true);
    expect(minimumPanelWidth(three) - minimumPanelWidth(two)).toBe(
      columnWidth('volume') + COLUMN_GAP,
    );
  });

  it('is as wide as DegenView’s default columns need, without a logo or a chart', () => {
    // 8 + 78 for the name, Last 76 and Chg% 74 with their gaps, 12 at the end.
    expect(minimumPanelWidth(WATCHLIST_DISPLAY_DEFAULTS)).toBe(8 + 78 + 82 + 80 + 12);
  });
});

describe('the star', () => {
  it('the_star_is_on_for_a_favorite_spelled_differently_from_the_chart', () => {
    let favorites = list('Favorites', true);
    for (const [source, symbol] of [
      ['binance', 'btc'],
      ['coinbase', 'ETH/USD'],
    ] as const) {
      favorites = added(favorites, item(symbol, source));
    }
    const keys = marketKeys(resolveList([list('Other'), favorites], null).list);
    for (const [source, symbol] of [
      ['binance', 'BTCUSDT'],
      ['coinbase', 'ETH-USD'],
    ] as const) {
      expect(keys.has(marketKey({ source, symbol }))).toBe(true);
    }
    expect(keys.has(marketKey({ source: 'binance', symbol: 'ETHUSDT' }))).toBe(false);
  });

  it('a chart’s market is named as its exchange writes it', () => {
    expect(entryForChart({ source: 'binance', symbol: 'btcusdt' })).toEqual({
      kind: 'market',
      market: { source: 'binance', symbol: 'btcusdt' },
      name: 'BTCUSDT',
      label: 'BTCUSDT',
    });
    expect(entryForChart({ source: 'coin_gecko', symbol: 'bitcoin-cash' })).toEqual({
      kind: 'market',
      market: { source: 'coin_gecko', symbol: 'bitcoin-cash' },
      name: 'Bitcoin Cash',
      label: 'BITCOIN-CASH',
    });
  });
});

describe('a search hit as a row', () => {
  it('names a stock by its company and keeps its ticker as the label', () => {
    expect(
      entryForHit({
        market: { source: 'alpaca', symbol: 'AAPL' },
        symbol: 'AAPL',
        name: 'Apple Inc.',
        kind: 'stock',
      }),
    ).toEqual({
      kind: 'market',
      market: { source: 'alpaca', symbol: 'AAPL' },
      name: 'Apple Inc.',
      label: 'AAPL',
    });
  });

  it('names a pair as the exchange does, and a prediction by its choice with its artwork', () => {
    expect(
      entryForHit({
        market: { source: 'coinbase', symbol: 'ETH-USD' },
        symbol: 'ETH-USD',
        base: 'ETH',
        quote: 'USD',
        kind: 'spot',
      }),
    ).toEqual({
      kind: 'market',
      market: { source: 'coinbase', symbol: 'ETH-USD' },
      name: 'ETH-USD',
      label: 'ETH-USD',
    });
    expect(
      entryForHit({
        market: { source: 'polymarket', symbol: '0xabc' },
        symbol: 'Yes',
        kind: 'prediction',
        event: { title: 'Will it rain?', imageUrl: 'https://example.com/rain.png', stats: {} },
      }),
    ).toEqual({
      kind: 'market',
      market: { source: 'polymarket', symbol: '0xabc' },
      name: 'Yes',
      imageUrl: 'https://example.com/rain.png',
    });
  });
});

describe('moving a market to a section', () => {
  it('moves before the next section, or to the very end after the last', () => {
    let l = added(list('L'), item('BTCUSDT'));
    const first = addSection(l, 'Alts', ids);
    if (!first.ok) throw new Error('no section');
    l = added(first.value.watchlist, item('SOLUSDT'));
    const second = addSection(l, 'Memes', ids);
    if (!second.ok) throw new Error('no section');
    l = second.value.watchlist;
    // No section: before the first one, the end of the markets above every section.
    expect(sectionEnd(l, undefined)).toBe(first.value.section.id);
    expect(sectionEnd(l, first.value.section.id)).toBe(second.value.section.id);
    expect(sectionEnd(l, second.value.section.id)).toBeUndefined();
  });
});

describe('a row’s link', () => {
  it('keeps the chart’s timeframe, type and scale, or lets the chart fill them in', () => {
    const market = { source: 'coinbase', symbol: 'ETH-USD' } as const;
    expect(
      chartLink(market, {
        market: { source: 'binance', symbol: 'BTCUSDT' },
        timeframe: '4h',
        chartType: 'heikin_ashi',
        scaleMode: 'logarithmic',
      }),
    ).toBe('/chart?source=coinbase&symbol=ETH-USD&timeframe=4h&type=heikin_ashi&scale=logarithmic');
    expect(chartLink(market, null)).toBe('/chart?source=coinbase&symbol=ETH-USD');
  });
});

describe('refusals in plain words', () => {
  const failure = (code: Parameters<typeof problemType>[0]) =>
    new ApiFailure('problem', 'detail', {
      type: problemType(code),
      title: 'title',
      status: 409,
      code,
    });

  it('says each watchlist code as DegenView’s notices do', () => {
    expect(failureNotice(failure('watchlist_duplicate_market'), 'BTCUSDT')).toEqual({
      title: 'Already in Watchlist',
      message: '“BTCUSDT” is already in this watchlist.',
    });
    expect(failureNotice(failure('watchlist_full'))).toEqual({
      title: 'Watchlist Full',
      message: 'A watchlist holds at most 5000 items.',
    });
    expect(failureNotice(failure('too_many_watchlists'))).toEqual({
      title: 'Too Many Watchlists',
      message: 'You can have at most 200 watchlists.',
    });
    expect(failureNotice(failure('favorites_not_deletable'))).toEqual({
      title: 'Favorites Can’t Be Deleted',
      message: 'Favorites can be renamed but not deleted.',
    });
    expect(failureNotice(failure('revision_conflict')).title).toBe('Changed Elsewhere');
    expect(failureNotice(failure('storage_unavailable')).title).toBe('Changes Turned Off');
  });

  it('passes on what the server or the network said for anything else', () => {
    expect(failureNotice(new ApiFailure('network', 'The server can’t be reached.'))).toEqual({
      title: 'Couldn’t Save',
      message: 'The server can’t be reached. Check the connection and try again.',
    });
  });
});
