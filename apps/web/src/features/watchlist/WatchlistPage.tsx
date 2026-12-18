// The Watchlist tab: the panel as a page of its own, a phone's way to the lists (a desktop or a
// tablet also has it beside the chart). Its rows open the chart in the look the chart was last
// shown in, and the market last charted has its row lit.

import { useMessages } from '../../i18n/index.ts';
import { useWatchlistUi } from './store.ts';
import { WatchlistPanel } from './WatchlistPanel.tsx';

/** The watchlist page. */
export function WatchlistPage() {
  const m = useMessages();
  const chart = useWatchlistUi((state) => state.chart);
  return (
    <div className="flex h-full flex-col">
      <h1 className="sr-only">{m.watchlist.heading}</h1>
      <WatchlistPanel charted={chart?.market} chart={chart} variant="page" />
    </div>
  );
}
