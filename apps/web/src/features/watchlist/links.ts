// Where a row leads: the chart page on its market, keeping the timeframe, the type and the scale of
// the chart shown (or last shown, from the Watchlist tab). Without one, the chart page fills them in
// from the person's settings.
import type { MarketRef } from '@md/protocol/base';
import { type ChartRequest, chartSearch } from '../chart/params.ts';

/** The chart page's link for `market`, in the look of `chart` when there is one. */
export function chartLink(market: MarketRef, chart: ChartRequest | null): string {
  if (chart === null) {
    return `/chart?${new URLSearchParams({ source: market.source, symbol: market.symbol })}`;
  }
  return `/chart?${chartSearch({ ...chart, market })}`;
}
