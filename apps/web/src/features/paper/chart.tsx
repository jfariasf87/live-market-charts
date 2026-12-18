// What paper trading puts on the chart page: the toolbar's button that shows and hides the panel;
// the panel itself, beside the charts on a wide screen, over their right side on a narrower one
// (where it and the watchlist beside them would leave the charts too little room), and over the
// whole screen on a phone; and, whether the panel is open or not, the selected account's positions
// and working orders on the charts, read again every two seconds so a fill shows without a reload
// (the protocol has no push message for one), with the fill sound when the setting asks for it.
import type { MarketRef } from '@md/protocol/base';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Wallet } from 'lucide-react';
import { useEffect } from 'react';
import { useLayout, useMediaQuery } from '../../app/media.ts';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import type { Timer } from '../../ws/socket.ts';
import { ToolbarButton } from '../chart/controls.tsx';
import { accountStateQuery, accountsQuery, PAPER_KEY, POLL_MS } from './api.ts';
import { paperLines, showPaperLines } from './lines.ts';
import { PaperPanel } from './PaperPanel.tsx';
import { playFillChime, useFillSound } from './sound.ts';
import { usePaperUi } from './store.ts';

export { withPaperLines } from './lines.ts';

const browserTimer: Timer = (ms, callback) => {
  const handle = setTimeout(callback, ms);
  return () => clearTimeout(handle);
};

/** The toolbar's button that shows and hides the paper trading panel. */
export function PaperPanelToggle() {
  const m = useMessages();
  const open = usePaperUi((state) => state.panelOpen);
  const setOpen = usePaperUi((state) => state.setPanelOpen);
  const label = open ? m.paper.hidePanel : m.paper.showPanel;
  return (
    <ToolbarButton
      aria-label={label}
      title={label}
      aria-pressed={open}
      onClick={() => setOpen(!open)}
      className={cx(open && 'bg-selected')}
    >
      <Wallet size={15} aria-hidden />
      <span className="hidden sm:inline">{m.paper.toolbarLabel}</span>
    </ToolbarButton>
  );
}

/**
 * The narrowest screen the panel sits beside the charts on: below it the panel, the tool rail and
 * an open watchlist would leave the charts a few hundred pixels or less.
 */
const SIDE_MIN_WIDTH = 1280;

export interface PaperBesideProps {
  /** The market of the active chart: the ticket's. */
  readonly market: MarketRef;
  /** The page's timers (a test's); the browser's when absent. */
  readonly timer?: Timer | undefined;
  /** Plays the fill sound (a test's counter); the chime when absent. */
  readonly playFill?: (() => void) | undefined;
}

/** The panel while it is open, and the selected account's markers on the charts always. */
export function PaperBeside({ market, timer, playFill }: PaperBesideProps) {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const layout = useLayout();
  const wide = useMediaQuery(`(min-width: ${SIDE_MIN_WIDTH}px)`);
  const open = usePaperUi((state) => state.panelOpen);
  const setOpen = usePaperUi((state) => state.setPanelOpen);
  const accounts = useQuery(accountsQuery(api));
  const selectedId = accounts.data?.selectedId ?? accounts.data?.accounts[0]?.id;
  const state = useQuery({
    ...accountStateQuery(api, selectedId ?? ''),
    enabled: selectedId !== undefined,
  });
  useFillSound(selectedId, playFill ?? playFillChime);

  const wait = timer ?? browserTimer;
  const polling = open || selectedId !== undefined;
  useEffect(() => {
    if (!polling) return;
    let cancel = wait(POLL_MS, function poll() {
      void queryClient.invalidateQueries({ queryKey: PAPER_KEY });
      cancel = wait(POLL_MS, poll);
    });
    return () => cancel();
  }, [polling, queryClient, wait]);

  const book = selectedId === undefined ? undefined : state.data;
  useEffect(() => {
    showPaperLines(book === undefined ? [] : paperLines(book, m));
  }, [book, m]);
  useEffect(() => () => showPaperLines([]), []);

  if (!open) return null;
  return (
    <PaperPanel
      market={market}
      variant={layout === 'phone' ? 'sheet' : wide ? 'side' : 'overlay'}
      onClose={() => setOpen(false)}
      timer={wait}
    />
  );
}
