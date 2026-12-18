// Ported from DegenView src/ui/chart/symbol_picker/watchlists.rs (GPL-3.0-only).
// The Watchlists tab: the markets of the person's watchlists, in their order, grouped by list.
// Nothing is searched; the box filters what the lists already hold.
import { baseAsset, displaySymbol, isPerpSource } from '@md/core/market/instrument';
import {
  normalizeSearchText,
  searchResultBaseAsset,
  searchResultCompany,
  searchResultTicker,
} from '@md/core/market/search';
import type { SearchResult } from '@md/protocol/market';
import type { Watchlist, WatchlistMarket } from '@md/protocol/watchlist';
import { isPickerSource } from './scope.ts';

/** One watchlist and the markets of it the picker can open. */
export interface WatchlistGroup {
  readonly name: string;
  readonly markets: readonly SearchResult[];
}

/** A pair named `base` and `quote`, or neither when one of them is empty. */
function paired(result: SearchResult, base: string, quote: string): SearchResult {
  return quote === '' || base === '' ? result : { ...result, base, quote };
}

/**
 * A row of a watchlist as a search hit, named as its exchange names it. `null` for what the
 * picker does not open: a market of a source this app does not list (a share, a prediction
 * market, an index).
 */
export function watchlistMarket(entry: WatchlistMarket): SearchResult | null {
  const { market } = entry;
  const { source, symbol: id } = market;
  if (!isPickerSource(source)) return null;
  switch (source) {
    case 'dex_screener': {
      // A pool is named by its pair, not the address it is fetched by.
      const slash = entry.name.indexOf('/');
      const result: SearchResult = { market, symbol: entry.name, kind: 'dex_pool' };
      return slash === -1
        ? result
        : paired(result, entry.name.slice(0, slash), entry.name.slice(slash + 1));
    }
    case 'coin_gecko':
      return { market, symbol: (entry.label ?? id).toUpperCase(), kind: 'aggregate' };
    case 'polymarket':
    case 'kalshi':
      return { market, symbol: entry.name, kind: 'prediction', assetClass: 'prediction' };
    case 'frankfurter': {
      const symbol = displaySymbol(source, id);
      const base = baseAsset(source, id);
      const quote = symbol.startsWith(base) ? symbol.slice(base.length).replace(/^[-/_]+/, '') : '';
      return paired({ market, symbol, kind: 'reference', assetClass: 'forex' }, base, quote);
    }
    default: {
      // The exchanges: the name is the id, and the pair is read from it. Gate.io writes `BTC_USDT`.
      const symbol = displaySymbol(source, id);
      const base = baseAsset(source, id);
      const quote = symbol.startsWith(base) ? symbol.slice(base.length).replace(/^[-/_]+/, '') : '';
      const kind = isPerpSource(source) ? 'perp' : 'spot';
      return paired({ market, symbol, kind }, base, quote);
    }
  }
}

/**
 * The groups for `lists`, leaving out lists with nothing the picker can open (empty ones, and
 * ones holding only markets this app does not list), each list's markets in its own order.
 */
export function watchlistGroups(lists: readonly Watchlist[]): WatchlistGroup[] {
  return lists.flatMap((list) => {
    const markets = list.entries.flatMap((entry) => {
      const market = entry.kind === 'market' ? watchlistMarket(entry) : null;
      return market === null ? [] : [market];
    });
    return markets.length === 0 ? [] : [{ name: list.name, markets }];
  });
}

/**
 * Whether `result` answers `query` (letters and digits only; empty matches all): its ticker, its
 * asset or its company contains it (`matches`).
 */
export function matchesWatchlist(result: SearchResult, query: string): boolean {
  const needle = normalizeSearchText(query);
  if (needle === '') return true;
  const company = searchResultCompany(result);
  return (
    normalizeSearchText(searchResultTicker(result)).includes(needle) ||
    normalizeSearchText(searchResultBaseAsset(result)).includes(needle) ||
    (company !== undefined && normalizeSearchText(company).includes(needle))
  );
}
