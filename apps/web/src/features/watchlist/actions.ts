// Ported from DegenView src/workspace/chart/symbol_picker.rs (`add_pick_to_watchlist`) and
// src/workspace/chart/collection.rs (`favorite_item`) (GPL-3.0-only).
// What the rest of the app asks of the watchlists: the list the panel shows, which the chart's star
// and the symbol picker's add mode add to, whether a market is in it, and adding and removing. A row
// is named as DegenView names it: a search hit as the hit reads, the chart's market as its
// exchange writes it.
import { displaySymbol, marketKey } from '@md/core/market/instrument';
import { watchlistMarketFromSearch } from '@md/core/watchlist';
import type { MarketRef } from '@md/protocol/base';
import type { SearchResult } from '@md/protocol/market';
import type { Watchlist, WatchlistMarket } from '@md/protocol/watchlist';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/services.tsx';
import { type Messages, useMessages } from '../../i18n/index.ts';
import { type NewMarket, useWatchlistWriter, watchlistsQuery } from './api.ts';
import { marketKeys, resolveList } from './model.ts';
import type { WriteOutcome } from './notices.ts';
import { useWatchlistUi } from './store.ts';

/** What DegenView writes between a stock's ticker and its company (`service::NAME_SEPARATOR`). */
const NAME_SEPARATOR = ' — ';

/** A row's fields from a stored row, to add it to another list. */
export function entryOf(item: WatchlistMarket): NewMarket {
  const { id: _id, ...entry } = item;
  return entry;
}

/**
 * A row for a search hit (`add_pick_to_watchlist`): DegenView's hit reads `AAPL — Apple Inc.` for a
 * stock, which the protocol carries as its symbol and its company; a prediction market takes its
 * event's artwork.
 */
export function entryForHit(hit: SearchResult): NewMarket {
  const shown =
    hit.market.source === 'alpaca' && hit.name !== undefined
      ? `${hit.symbol}${NAME_SEPARATOR}${hit.name}`
      : hit.symbol;
  const entry = entryOf(
    watchlistMarketFromSearch('new', hit.market.source, shown, hit.market.symbol),
  );
  const imageUrl = hit.event?.imageUrl;
  return imageUrl === undefined ? entry : { ...entry, imageUrl };
}

/** A row for the chart's market, named as its exchange writes it (`favorite_item`). */
export function entryForChart(market: MarketRef): NewMarket {
  return entryOf(
    watchlistMarketFromSearch(
      'new',
      market.source,
      displaySymbol(market.source, market.symbol),
      market.symbol,
    ),
  );
}

/** What a write without a list says. */
function noListOutcome(m: Messages): WriteOutcome {
  return {
    ok: false,
    code: null,
    notice: {
      title: m.watchlist.notices.noWatchlistTitle,
      message: m.watchlist.notices.noWatchlistMessage,
    },
  };
}

/** The watchlists, as the star and the symbol picker use them. */
export interface WatchlistActions {
  /**
   * The list the panel shows, and the one `add` adds to: the list picked, else Favorites. Absent
   * while the lists load, or when they did not.
   */
  readonly list: Watchlist | undefined;
  /** Whether `market` is in `list`, however its row is spelled. */
  readonly contains: (market: MarketRef) => boolean;
  /** Adds a search hit to `list`; a market already in it is refused (`watchlist_duplicate_market`). */
  readonly add: (hit: SearchResult) => Promise<WriteOutcome>;
  /** Adds the chart's market to `list`. */
  readonly addMarket: (market: MarketRef) => Promise<WriteOutcome>;
  /** Removes `market` from `list`; a market not in it is left as it is. */
  readonly remove: (market: MarketRef) => Promise<WriteOutcome>;
}

/** The current list and the writes to it. */
export function useWatchlistActions(): WatchlistActions {
  const m = useMessages();
  const api = useApi();
  const lists = useQuery(watchlistsQuery(api));
  const picked = useWatchlistUi((state) => state.picked);
  const writer = useWatchlistWriter();
  const list =
    lists.data === undefined ? undefined : resolveList(lists.data.watchlists, picked).list;
  const keys = marketKeys(list);
  const addEntry = (entry: NewMarket) =>
    list === undefined ? Promise.resolve(noListOutcome(m)) : writer.addEntry(list.id, entry);
  return {
    list,
    contains: (market) => keys.has(marketKey(market)),
    add: (hit) => addEntry(entryForHit(hit)),
    addMarket: (market) => addEntry(entryForChart(market)),
    remove: (market) =>
      list === undefined ? Promise.resolve(noListOutcome(m)) : writer.removeMarket(list.id, market),
  };
}
