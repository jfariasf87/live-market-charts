// The chart a pick opens, read from and written into the chart page's link (`/chart?source=&
// symbol=&timeframe=&type=&scale=`, W-02a's `params.ts`). On the chart page a pick replaces the
// chart's market and keeps the rest of its link: the timeframe, the type and the scale. Elsewhere
// it opens the chart page on the market, which fills in the person's defaults.
import { MarketRef } from '@md/protocol/base';
import { DEFAULT_MARKET } from '../chart/params.ts';

/** Where the router is: a path and its query. */
export interface Place {
  readonly pathname: string;
  readonly search: string;
}

const CHART_PATH = '/chart';

/**
 * The market the chart page at `place` shows: the link's, or the page's own default when the
 * link names none. `null` off the chart page, or for a link that names a market wrongly.
 */
export function chartMarketOf(place: Place): MarketRef | null {
  if (place.pathname !== CHART_PATH) return null;
  const search = new URLSearchParams(place.search);
  const source = search.get('source');
  const symbol = search.get('symbol');
  if (source === null && symbol === null) return DEFAULT_MARKET;
  const named = MarketRef.safeParse({ source, symbol });
  return named.success ? named.data : null;
}

/** The link of the chart of `market`, from `place` (DegenView's `replace_focused_market`). */
export function chartLinkFor(place: Place, market: MarketRef): string {
  const search = new URLSearchParams(place.pathname === CHART_PATH ? place.search : '');
  search.set('source', market.source);
  search.set('symbol', market.symbol);
  return `${CHART_PATH}?${search.toString()}`;
}
