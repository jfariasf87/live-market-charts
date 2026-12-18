// Ported from DegenView src/ui/chart/card/header.rs (the star) and src/workspace/grid.rs
// (`star_result`) (GPL-3.0-only).
// What the watchlists put on the chart page: the star in the toolbar, which adds the charted
// market to the current list or takes it out (filled while it is in, however its row is spelled);
// the toolbar's button that shows and hides the panel; and the panel beside the chart on a desktop
// or a tablet (a phone has the Watchlist tab instead), whose header hides it too. The panel is
// open at first on a desktop and closed on a tablet, then as it was last left on this device.
import type { WatchlistNotice } from '@md/core/watchlist';
import { PanelRight, Star, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { useLayout } from '../../app/media.ts';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { ToolbarButton } from '../chart/controls.tsx';
import type { ChartRequest } from '../chart/params.ts';
import { useWatchlistActions } from './actions.ts';
import { useWatchlistUi } from './store.ts';
import { WatchlistPanel } from './WatchlistPanel.tsx';

/** Keeps the chart shown, for the rows the Watchlist tab opens. */
function useRememberChart(chart: ChartRequest): void {
  const remember = useWatchlistUi((state) => state.rememberChart);
  useEffect(() => remember(chart), [remember, chart]);
}

/** Whether the panel beside the chart is open on this layout. */
function usePanelOpen(): boolean {
  const layout = useLayout();
  const stored = useWatchlistUi((state) => state.panelOpen);
  return stored ?? layout === 'desktop';
}

/** The toolbar's star for the charted market. */
export function WatchlistStar({ chart }: { readonly chart: ChartRequest }) {
  useRememberChart(chart);
  const m = useMessages();
  const actions = useWatchlistActions();
  const [notice, setNotice] = useState<WatchlistNotice | null>(null);
  const writing = useRef(false);
  const list = actions.list;
  const on = list !== undefined && actions.contains(chart.market);
  let label = m.watchlist.starUnavailable;
  if (list !== undefined) {
    label = on ? m.watchlist.removeFromList(list.name) : m.watchlist.addToList(list.name);
  }

  const toggle = async () => {
    if (list === undefined || writing.current) return;
    writing.current = true;
    const outcome = on ? await actions.remove(chart.market) : await actions.addMarket(chart.market);
    writing.current = false;
    // Finding the market already in, or already out, is no failure (`star_result`).
    if (
      !outcome.ok &&
      outcome.code !== 'watchlist_duplicate_market' &&
      outcome.code !== 'not_found'
    ) {
      setNotice(outcome.notice);
    }
  };

  return (
    <Popover.Root
      open={notice !== null}
      onOpenChange={(open) => {
        if (!open) setNotice(null);
      }}
    >
      <Popover.Anchor asChild>
        <ToolbarButton
          aria-label={label}
          title={label}
          aria-pressed={on}
          disabled={list === undefined}
          onClick={() => void toggle()}
          className={cx(on ? 'text-text' : 'text-text-secondary')}
        >
          <Star size={16} aria-hidden fill={on ? 'currentColor' : 'none'} />
        </ToolbarButton>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          role="alert"
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex max-w-[min(320px,calc(100vw-16px))] items-start gap-2 rounded-lg bg-surface p-3 shadow-float"
        >
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{notice?.title}</p>
            <p className="text-text-secondary">{notice?.message}</p>
          </div>
          <Popover.Close
            aria-label={m.common.dismiss}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
          >
            <X size={14} aria-hidden />
          </Popover.Close>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The toolbar's button that shows and hides the panel; none on a phone. */
export function WatchlistPanelToggle() {
  const m = useMessages();
  const layout = useLayout();
  const open = usePanelOpen();
  const setOpen = useWatchlistUi((state) => state.setPanelOpen);
  if (layout === 'phone') return null;
  const label = open ? m.watchlist.hideWatchlist : m.watchlist.showWatchlist;
  return (
    <ToolbarButton
      aria-label={label}
      title={label}
      onClick={() => setOpen(!open)}
      className={cx(open && 'bg-selected')}
    >
      <PanelRight size={16} aria-hidden />
    </ToolbarButton>
  );
}

/** The panel beside the chart, while it is open on a desktop or a tablet. */
export function WatchlistBeside({ chart }: { readonly chart: ChartRequest }) {
  const layout = useLayout();
  const open = usePanelOpen();
  if (layout === 'phone' || !open) return null;
  return <WatchlistPanel charted={chart.market} chart={chart} variant="side" />;
}
