// Ported from DegenView src/ui/chart/picker_kit/recents.rs (GPL-3.0-only).
// The markets picked before, so they can be picked again without searching. DegenView keeps them
// in its store; here they are kept in the browser (the settings have no field for them), so each
// device has its own. A stored row that no longer reads as a market is dropped.
import { isPredictionSource, SearchResult } from '@md/protocol/market';

/** Markets remembered as recent (`RECENT_LIMIT`). */
export const RECENT_LIMIT = 24;

/** Where they are kept in the browser's storage. */
export const RECENTS_KEY = 'md.recentMarkets';

/**
 * `result` first in `recents`, as one market however often it was picked (`record_recent`). The
 * price it came with is dropped, since it would be stale. Prediction markets and CoinMarketCap
 * indices are not kept: `recents` comes back as it was.
 */
export function recordRecent(
  recents: readonly SearchResult[],
  result: SearchResult,
): readonly SearchResult[] {
  const { source, symbol } = result.market;
  if (isPredictionSource(source) || source === 'coin_market_cap') return recents;
  const { price: _price, ...kept } = result;
  return [
    kept,
    ...recents.filter(
      (recent) => recent.market.source !== source || recent.market.symbol !== symbol,
    ),
  ].slice(0, RECENT_LIMIT);
}

/** The markets picked before, newest first (`load_recents`). */
export function loadRecents(storage: Storage | null): SearchResult[] {
  try {
    const text = storage?.getItem(RECENTS_KEY) ?? null;
    const stored: unknown = text === null ? [] : JSON.parse(text);
    if (!Array.isArray(stored)) return [];
    return stored.flatMap((item) => {
      const parsed = SearchResult.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}

/** Keeps `recents` for the next picker (`store_recents`); a browser that refuses keeps nothing. */
export function storeRecents(storage: Storage | null, recents: readonly SearchResult[]): void {
  try {
    if (recents.length === 0) storage?.removeItem(RECENTS_KEY);
    else storage?.setItem(RECENTS_KEY, JSON.stringify(recents));
  } catch {
    // Private windows and full storage refuse; the recents then last for this picker only.
  }
}
