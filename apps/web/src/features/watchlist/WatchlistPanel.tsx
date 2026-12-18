// Ported from DegenView src/ui/watchlist/sidebar/{mod.rs,content.rs,header.rs} (`show`, `content`,
// `header`, `filter_field`, `empty_state`) and src/workspace/watchlist.rs (acting on what the
// sidebar reports) (GPL-3.0-only).
// The watchlist panel: the list's title (its menu holds every list), a filter and the options; the
// column titles; then the rows, with their prices live. A click on a row charts it, keeping the
// chart's timeframe, type and scale, and the charted market's row is lit. Rows move by drag (a
// mouse anywhere on the row, a finger by its grip) and by ⌥↑/⌥↓; ↑↓ walk them, Return charts and
// Delete removes. A refused change says why under the title. The panel's own state (the filter,
// the lit row, the open prompt) is its own; which list it shows is remembered on this device.
import { marketKey } from '@md/core/market/instrument';
import {
  type FlagLookup,
  isFilterActive,
  isPortfolioCardEntry,
  type LayoutRow,
  layoutRowKey,
  layoutWatchlistRows,
  resolveRowMove,
  resolveSectionMove,
  sortAfterClicking,
  WATCHLIST_SORT_MANUAL,
  type WatchlistFilter,
  type WatchlistNotice,
} from '@md/core/watchlist';
import type { EntityId, MarketRef } from '@md/protocol/base';
import {
  WATCHLIST_DISPLAY_DEFAULTS,
  type Watchlist,
  type WatchlistMarket,
  type WatchlistSection,
} from '@md/protocol/watchlist';
import { useQuery } from '@tanstack/react-query';
import {
  CircleX,
  List,
  PanelRightClose,
  Plus,
  Search,
  SearchX,
  Star,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { isApiFailure } from '../../api/client.ts';
import { useMediaQuery } from '../../app/media.ts';
import { useApi } from '../../app/services.tsx';
import { describeError, useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import type { ChartRequest } from '../chart/params.ts';
import { useSymbolPicker } from '../symbol-search/api.ts';
import { entryOf, useWatchlistActions } from './actions.ts';
import { useWatchlistWriter, watchlistsQuery } from './api.ts';
import { useRowDrag } from './drag.ts';
import { chartLink } from './links.ts';
import { ListMenu, OptionsMenu, PanelButton, RowMenu, SectionMenu } from './menus.tsx';
import {
  minimumPanelWidth,
  NO_SELECTION,
  type Prompt,
  promptNewListWith,
  quoteDemand,
  type RowSelection,
  reconcileSelection,
  resolveList,
  sectionEnd,
  syncSelection,
} from './model.ts';
import { NamePrompt } from './NamePrompt.tsx';
import type { WriteOutcome } from './notices.ts';
import { useLiveQuotes } from './quotes.ts';
import { ColumnHeader, EmptySectionRow, MarketRow, SectionRow } from './rows.tsx';
import { useWatchlistUi } from './store.ts';

/** The narrowest the panel beside the chart is (`show_watchlist_panel`'s default size). */
const MIN_PANEL_WIDTH = 270;
/** What a touch screen's rows add: the grip at the start, the menu button at the end. */
const TOUCH_EXTRA = 36 + 36;
/** No row carries a flag here: flags are not shown yet. */
const NO_FLAGS: FlagLookup = new Map();
const NO_QUOTES = () => undefined;

export interface WatchlistPanelProps {
  /** The market the chart shows, or last showed: its row is lit. */
  readonly charted: MarketRef | undefined;
  /** The chart shown or last shown, whose timeframe, type and scale a row's chart keeps. */
  readonly chart: ChartRequest | null;
  /** Beside the chart (as wide as its columns) or a page of its own. */
  readonly variant: 'side' | 'page';
}

/** The watchlist panel. */
export function WatchlistPanel({ charted, chart, variant }: WatchlistPanelProps) {
  const m = useMessages();
  const api = useApi();
  const query = useQuery(watchlistsQuery(api));
  const coarse = useMediaQuery('(pointer: coarse)');
  const picked = useWatchlistUi((state) => state.picked);
  const pick = useWatchlistUi((state) => state.pick);
  const setPanelOpen = useWatchlistUi((state) => state.setPanelOpen);
  const lists = query.data?.watchlists;
  const resolved = lists === undefined ? undefined : resolveList(lists, picked);
  const fallback = resolved?.picked;
  useEffect(() => {
    // The list picked was deleted elsewhere: remember what shows instead.
    if (fallback !== undefined && fallback !== picked) pick(fallback);
  }, [fallback, picked, pick]);
  const display = resolved?.list?.display ?? WATCHLIST_DISPLAY_DEFAULTS;
  const width =
    variant === 'side'
      ? Math.max(minimumPanelWidth(display), MIN_PANEL_WIDTH) + (coarse ? TOUCH_EXTRA : 0)
      : undefined;
  let body: ReactNode;
  if (query.isPending) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <LoadingIndicator size={24} label={m.watchlist.loading} />
      </div>
    );
  } else if (query.isError) {
    const unavailable = isApiFailure(query.error, 'storage_unavailable');
    body = (
      <EmptyState
        icon={<TriangleAlert size={28} aria-hidden />}
        title={unavailable ? m.watchlist.unavailableTitle : m.watchlist.loadFailedTitle}
        message={
          unavailable
            ? m.watchlist.notices.persistenceUnavailableMessage
            : describeError(query.error, m)
        }
        action={<Button onClick={() => void query.refetch()}>{m.watchlist.reloadAction}</Button>}
      />
    );
  } else {
    body = (
      <ListView
        lists={query.data.watchlists}
        list={resolved?.list}
        charted={charted}
        chart={chart}
        {...(variant === 'side' ? { onHide: () => setPanelOpen(false) } : {})}
      />
    );
  }
  return (
    <section
      aria-label={m.watchlist.ariaLabel}
      className={cx(
        'flex h-full min-h-0 shrink-0 flex-col bg-chrome',
        variant === 'side' ? 'border-s border-separator' : 'w-full',
      )}
      style={width === undefined ? undefined : { width }}
    >
      {body}
    </section>
  );
}

/** The list a panel shows, with everything that acts on it. */
function ListView({
  lists,
  list,
  charted,
  chart,
  onHide,
}: {
  readonly lists: readonly Watchlist[];
  readonly list: Watchlist | undefined;
  readonly charted: MarketRef | undefined;
  readonly chart: ChartRequest | null;
  /**
   * Hides the panel beside the chart, from its own header, where it is easy to
   * find; absent on the Watchlist page.
   */
  readonly onHide?: () => void;
}) {
  const m = useMessages();
  const writer = useWatchlistWriter();
  const navigate = useNavigate();
  const location = useLocation();
  const pick = useWatchlistUi((state) => state.pick);
  const picker = useSymbolPicker();
  const actions = useWatchlistActions();
  // The picker keeps its request while it is open and asks `isAdded` on every draw: both read the
  // lists as they are then, not as they were when the plus was pressed.
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });
  /** The plus: the symbol picker, adding to the current list until it closes. */
  const addSymbols = () => {
    const target = latest.current.list;
    if (target === undefined) return;
    picker.open({
      purpose: 'add',
      target: target.name,
      onPick: async (hit) => {
        const outcome = await latest.current.add(hit);
        if (!outcome.ok) throw new Error(outcome.notice.message || outcome.notice.title);
      },
      isAdded: (market) => latest.current.contains(market),
    });
  };
  const [filterShown, setFilterShown] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [notice, setNotice] = useState<WatchlistNotice | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [deleting, setDeleting] = useState<Watchlist | null>(null);
  const [menuFor, setMenuFor] = useState<EntityId | null>(null);
  const [selection, setSelection] = useState<RowSelection>(NO_SELECTION);
  const listRef = useRef<HTMLUListElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const canCopy = globalThis.navigator?.clipboard !== undefined;

  const filter: WatchlistFilter = { text: filterText };
  const filtering = filterShown || isFilterActive(filter);
  // The markets drawn do not depend on the sort, so their quotes are asked for in stored order.
  const drawn =
    list === undefined
      ? []
      : layoutWatchlistRows(list, filter, NO_FLAGS, WATCHLIST_SORT_MANUAL, NO_QUOTES);
  const quotes = useLiveQuotes(quoteDemand(drawn));
  const rows: LayoutRow[] =
    list === undefined || list.display.sort.key === 'manual'
      ? drawn
      : layoutWatchlistRows(list, filter, NO_FLAGS, list.display.sort, quotes.quote);

  // The lit row follows the chart, and never stays on a row that is not drawn.
  const synced =
    list === undefined
      ? selection
      : reconcileSelection(syncSelection(selection, list, charted), rows);
  if (synced !== selection) setSelection(synced);
  const chartedKey = charted === undefined ? undefined : marketKey(charted);

  const report = useCallback((outcome: WriteOutcome) => {
    if (!outcome.ok) setNotice(outcome.notice);
  }, []);
  const write = (pending: Promise<WriteOutcome>) => {
    void pending.then(report);
  };

  const open = (item: WatchlistMarket) => {
    setSelection((current) => ({ ...current, entry: item.id }));
    // A portfolio card is no market: there is no chart of it to open.
    if (isPortfolioCardEntry(item)) return;
    void navigate(chartLink(item.market, chart), { replace: location.pathname === '/chart' });
  };

  const removeRow = (item: WatchlistMarket) => {
    if (list === undefined) return;
    setSelection((current) => ({ ...current, entry: undefined }));
    write(writer.removeEntry(list.id, item.id));
  };

  /** Moves row `from` to the boundary `destination` of the rows as shown (`content`'s drop). */
  const moveRow = (from: number, destination: number) => {
    if (list === undefined) return;
    const to = Math.max(0, Math.min(rows.length, destination));
    // Order on screen is the stored order only in Manual with no filter: otherwise a market can
    // only change section.
    const derived = list.display.sort.key !== 'manual' || isFilterActive(filter);
    if (derived && rows[from]?.kind === 'market') {
      const move = resolveSectionMove(rows, [from], to);
      if (move !== undefined) {
        write(writer.move(list.id, move.ids, sectionEnd(list, move.sectionId)));
      }
      return;
    }
    const move = resolveRowMove(rows, [from], to);
    if (move !== undefined) write(writer.move(list.id, move.ids, move.before));
  };
  const drag = useRowDrag(listRef, moveRow);

  /** Lights the row `id` and gives it the keyboard. */
  const focusRow = (id: EntityId) => {
    setSelection((current) => ({ ...current, entry: id }));
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-entry]') ?? [])].find(
      (element) => element.dataset.entry === id,
    );
    row?.querySelector<HTMLButtonElement>('[data-row-main]')?.focus();
  };

  const markets = rows.flatMap((row, index) =>
    row.kind === 'market' ? [{ item: row.item, index }] : [],
  );
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    // Keys reach the lit row from the list or a row, never from a row's menu.
    const target = event.target as HTMLElement;
    if (target !== event.currentTarget && !target.hasAttribute('data-row-main')) return;
    const at = markets.findIndex(({ item }) => item.id === synced.entry);
    const current = markets[at];
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowDown': {
        event.preventDefault();
        const up = event.key === 'ArrowUp';
        if (event.altKey) {
          if (current !== undefined) moveRow(current.index, current.index + (up ? -1 : 2));
          return;
        }
        const next = at === -1 ? (up ? markets.at(-1) : markets[0]) : markets[at + (up ? -1 : 1)];
        if (next !== undefined) focusRow(next.item.id);
        return;
      }
      case 'Home':
      case 'End': {
        const next = event.key === 'Home' ? markets[0] : markets.at(-1);
        if (next === undefined) return;
        event.preventDefault();
        focusRow(next.item.id);
        return;
      }
      case 'Enter':
        if (current === undefined) return;
        event.preventDefault();
        open(current.item);
        return;
      case 'Delete':
      case 'Backspace':
        if (current === undefined) return;
        event.preventDefault();
        removeRow(current.item);
        return;
      case 'ContextMenu':
      case 'F10':
        // The menu key, or ⇧F10, opens the lit row's menu.
        if (current === undefined || (event.key === 'F10' && !event.shiftKey)) return;
        event.preventDefault();
        setMenuFor(current.item.id);
        return;
    }
  };

  const commit = (done: Prompt, name: string) => {
    setPrompt(null);
    const kind = done.kind;
    switch (kind.kind) {
      case 'new_list':
        void writer.create(name).then((outcome) => {
          report(outcome);
          if (outcome.ok && outcome.list !== undefined) pick(outcome.list.id);
        });
        return;
      case 'new_list_with':
        void writer.create(name).then((outcome) => {
          report(outcome);
          // A market the new list refuses still leaves it made, as in DegenView.
          if (outcome.ok && outcome.list !== undefined) {
            write(writer.addEntry(outcome.list.id, entryOf(kind.item)));
          }
        });
        return;
      case 'rename_list':
        write(writer.rename(kind.list, name));
        return;
      case 'copy_list':
        void writer.duplicate(kind.list, name).then((outcome) => {
          report(outcome);
          if (outcome.ok && outcome.list !== undefined) pick(outcome.list.id);
        });
        return;
      case 'new_section':
        write(writer.addEntry(kind.list, { kind: 'section', title: name }));
        return;
      case 'rename_section':
        write(writer.renameSection(kind.list, kind.section, name));
        return;
    }
  };

  const toggleFilter = () => {
    if (filterShown) {
      setFilterShown(false);
      setFilterText('');
    } else {
      setFilterShown(true);
    }
  };

  const tabbableId = synced.entry ?? markets[0]?.item.id;

  let content: ReactNode;
  if (list === undefined) {
    content = (
      <EmptyState
        icon={<List size={28} aria-hidden />}
        title={m.watchlist.noWatchlistsTitle}
        message={m.watchlist.noWatchlistsMessage}
      />
    );
  } else if (rows.length === 0) {
    content = isFilterActive(filter) ? (
      <EmptyState
        icon={<SearchX size={28} aria-hidden />}
        title={m.watchlist.noMatchesTitle}
        message={m.watchlist.noMatchesMessage(list.name)}
        action={<Button onClick={() => setFilterText('')}>{m.watchlist.clearFilterAction}</Button>}
      />
    ) : (
      <EmptyState
        icon={<Star size={28} aria-hidden />}
        title={m.watchlist.noSymbolsTitle}
        message={m.watchlist.noSymbolsMessage(list.name)}
        action={<Button onClick={addSymbols}>{m.watchlist.addSymbol}</Button>}
      />
    );
  } else {
    const currentList = list;
    const sectionActions = (section: WatchlistSection) => ({
      toggle: () =>
        write(writer.setSectionCollapsed(currentList.id, section.id, !section.collapsed)),
      rename: () =>
        setPrompt({
          kind: { kind: 'rename_section', list: currentList.id, section: section.id },
          text: section.title,
        }),
      addSection: () =>
        setPrompt({ kind: { kind: 'new_section', list: currentList.id }, text: '' }),
      remove: () => write(writer.removeEntry(currentList.id, section.id)),
    });
    const rowActions = (item: WatchlistMarket) => ({
      open: () => open(item),
      toggleIn: (target: Watchlist, member: boolean) =>
        write(
          member
            ? writer.removeMarket(target.id, item.market)
            : writer.addEntry(target.id, entryOf(item)),
        ),
      newListWith: () => setPrompt(promptNewListWith(item)),
      moveTo: (section: WatchlistSection | undefined) =>
        write(writer.move(currentList.id, [item.id], sectionEnd(currentList, section?.id))),
      copy: (text: string) => {
        globalThis.navigator.clipboard.writeText(text).catch(() =>
          setNotice({
            title: m.watchlist.notices.couldNotCopyTitle,
            message: m.watchlist.notices.couldNotCopyMessage,
          }),
        );
      },
      remove: () => removeRow(item),
    });
    content = (
      <>
        <ColumnHeader
          display={list.display}
          onSort={(key) =>
            write(
              writer.setDisplay(list.id, {
                ...list.display,
                sort: sortAfterClicking(list.display.sort, key),
              }),
            )
          }
        />
        <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          <ul
            ref={listRef}
            aria-label={m.watchlist.symbolsAria(list.name)}
            className="relative"
            onKeyDown={onKeyDown}
          >
            {rows.map((row, index) => {
              const dragged = drag.state?.from === index;
              switch (row.kind) {
                case 'section':
                  return (
                    <SectionRow
                      key={layoutRowKey(row)}
                      section={row.section}
                      count={row.count}
                      first={index === 0}
                      dragged={dragged}
                      onToggle={() => {
                        if (!drag.endedDrag()) sectionActions(row.section).toggle();
                      }}
                      onPointerDown={(event, grip) => drag.start(event, index, grip)}
                      onContextMenu={() => setMenuFor(row.section.id)}
                      menu={
                        <SectionMenu
                          section={row.section}
                          shown={menuFor === row.section.id}
                          open={menuFor === row.section.id}
                          onOpenChange={(opened) => setMenuFor(opened ? row.section.id : null)}
                          actions={sectionActions(row.section)}
                        />
                      }
                    />
                  );
                case 'market':
                  return (
                    <MarketRow
                      key={layoutRowKey(row)}
                      item={row.item}
                      display={list.display}
                      quote={quotes.quote(row.item.market)}
                      charted={
                        chartedKey !== undefined && marketKey(row.item.market) === chartedKey
                      }
                      selected={synced.entry === row.item.id}
                      dragged={dragged}
                      tabbable={tabbableId === row.item.id}
                      onClick={() => {
                        if (!drag.endedDrag()) open(row.item);
                      }}
                      onFocus={() =>
                        setSelection((current) => ({ ...current, entry: row.item.id }))
                      }
                      onPointerDown={(event, grip) => drag.start(event, index, grip)}
                      onContextMenu={() => setMenuFor(row.item.id)}
                      menu={
                        <RowMenu
                          item={row.item}
                          list={list}
                          lists={lists}
                          shown={synced.entry === row.item.id || menuFor === row.item.id}
                          open={menuFor === row.item.id}
                          onOpenChange={(opened) => setMenuFor(opened ? row.item.id : null)}
                          actions={rowActions(row.item)}
                          canCopy={canCopy}
                        />
                      }
                    />
                  );
                default:
                  return <EmptySectionRow key={layoutRowKey(row)} />;
              }
            })}
            {drag.state === null ? null : (
              <li
                aria-hidden
                className="pointer-events-none absolute inset-x-2 h-0.5 rounded-full bg-text"
                style={{ top: drag.state.line - 1 }}
              />
            )}
          </ul>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="flex shrink-0 flex-col border-b border-separator">
        <div className="flex h-11 items-center gap-1 pe-2 ps-3 coarse:h-14">
          <div className="flex min-w-0 flex-1">
            <ListMenu
              lists={lists}
              current={list}
              actions={{
                pick: (each) => {
                  pick(each.id);
                  setSelection(NO_SELECTION);
                },
                create: () => setPrompt({ kind: { kind: 'new_list' }, text: '' }),
                rename: (each) =>
                  setPrompt({ kind: { kind: 'rename_list', list: each.id }, text: each.name }),
                copy: (each) =>
                  setPrompt({
                    kind: { kind: 'copy_list', list: each.id },
                    text: m.watchlist.copySuffix(each.name),
                  }),
                remove: (each) => setDeleting(each),
              }}
            />
          </div>
          <PanelButton
            aria-label={m.watchlist.addSymbol}
            title={m.watchlist.addSymbol}
            disabled={list === undefined}
            onClick={addSymbols}
          >
            <Plus size={15} aria-hidden />
          </PanelButton>
          <PanelButton
            aria-label={m.watchlist.filterWatchlist}
            title={m.watchlist.filterWatchlist}
            aria-pressed={filtering}
            disabled={list === undefined}
            onClick={toggleFilter}
          >
            <Search size={15} aria-hidden />
          </PanelButton>
          <OptionsMenu
            display={list?.display ?? WATCHLIST_DISPLAY_DEFAULTS}
            disabled={list === undefined}
            onAddSection={() => {
              if (list !== undefined) {
                setPrompt({ kind: { kind: 'new_section', list: list.id }, text: '' });
              }
            }}
            onDisplay={(display) => {
              if (list !== undefined) write(writer.setDisplay(list.id, display));
            }}
          />
          {onHide === undefined ? null : (
            <PanelButton
              aria-label={m.watchlist.hideWatchlist}
              title={m.watchlist.hideWatchlist}
              onClick={onHide}
            >
              <PanelRightClose size={15} aria-hidden />
            </PanelButton>
          )}
        </div>
        {filterShown ? (
          <div className="flex h-8 items-center gap-2 pe-2 ps-3 coarse:h-11">
            <Search size={14} aria-hidden className="shrink-0 text-text-secondary" />
            <input
              ref={filterRef}
              // biome-ignore lint/a11y/noAutofocus: the field opens because the person asked for it.
              autoFocus
              type="text"
              aria-label={m.watchlist.filterSymbols}
              placeholder={m.watchlist.filterSymbols}
              value={filterText}
              onChange={(event) => setFilterText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setFilterShown(false);
                  setFilterText('');
                }
              }}
              className="h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-tertiary"
            />
            {isFilterActive(filter) ? (
              <PanelButton
                aria-label={m.watchlist.clearFilter}
                title={m.watchlist.clearFilter}
                onClick={() => {
                  setFilterText('');
                  filterRef.current?.focus();
                }}
              >
                <CircleX size={14} aria-hidden />
              </PanelButton>
            ) : null}
          </div>
        ) : null}
      </div>
      {notice === null ? null : (
        <div
          role="alert"
          className="flex shrink-0 items-start gap-2 border-b border-separator py-2 pe-2 ps-3"
        >
          <TriangleAlert size={16} aria-hidden className="mt-px shrink-0 text-caution" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{notice.title}</p>
            <p className="text-text-secondary">{notice.message}</p>
          </div>
          <PanelButton
            aria-label={m.common.dismiss}
            title={m.common.dismiss}
            onClick={() => setNotice(null)}
          >
            <X size={14} aria-hidden />
          </PanelButton>
        </div>
      )}
      {quotes.stopped === null ? null : (
        <div className="flex shrink-0 items-center gap-2 border-b border-separator py-1.5 pe-2 ps-3 text-caption text-text-secondary">
          <span className="min-w-0 flex-1">{m.watchlist.livePricesStopped(quotes.stopped)}</span>
          <Button onClick={quotes.resume}>{m.watchlist.resumePrices}</Button>
        </div>
      )}
      {content}
      <NamePrompt prompt={prompt} onCancel={() => setPrompt(null)} onCommit={commit} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(opened) => {
          if (!opened) setDeleting(null);
        }}
        title={m.watchlist.deleteTitle(deleting?.name ?? '')}
        message={m.watchlist.deleteMessage}
        action={m.common.delete}
        destructive
        onAction={() => {
          const target = deleting;
          setDeleting(null);
          if (target !== null) write(writer.remove(target.id));
        }}
      />
    </>
  );
}
