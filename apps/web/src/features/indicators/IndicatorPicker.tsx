// Ported from DegenView src/ui/chart/indicator_picker/mod.rs (`IndicatorPicker::show`, `header`,
// `sidebar`, `grid`, `detail`, `footer`) (GPL-3.0-only); its spec is DegenView's
// docs/indicator-picker.md.
// The indicator picker: the bundled scripts by section and family, the saved scripts, favorites
// and search. It adds to the chart it was opened from. A dialog on a desktop or a tablet, the whole
// screen on a phone; the detail panel shows from 900 px.
//
// Keys: ↑/↓ a row, ←/→ a card (left and right stay with the search field while it holds text),
// Return adds and closes, ⇧Return adds and stays open, F stars the selected one when nothing is
// being typed, Escape or Done closes. Return never takes an indicator off. A card's + adds it too,
// which is how a finger adds one.
import type { CatalogEntry, CatalogTarget } from '@md/indicators/catalog';
import { availability, targetHasEntry } from '@md/indicators/catalog';
import {
  BUILT_IN_SECTIONS,
  FAMILY_SECTIONS,
  flattenBlocks,
  LIBRARY_SECTIONS,
  type Section,
  searchBlocks,
  sectionBlocks,
  sectionCount,
  YOURS_SECTIONS,
} from '@md/indicators/sections';
import type { PineInstanceConfig } from '@md/protocol/layout';
import { API_ROUTES } from '@md/protocol/rest';
import { type UseQueryResult, useQuery } from '@tanstack/react-query';
import { ChartLine, Plus, Search, Star, Waves } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useLayout, useMediaQuery } from '../../app/media.ts';
import { useApi } from '../../app/services.tsx';
import { describeError, type Messages, useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import {
  actionFor,
  columnsFor,
  metaLine,
  moveSelection,
  newInstance,
  type PickerAction,
  pickerEntries,
  pickerKey,
  returnAction,
} from './picker.ts';
import { useIndicatorsStore } from './store.ts';

/** The saved scripts, as the picker lists them. */
export const SCRIPTS_KEY = ['indicators', 'scripts'] as const;

/** The viewport width from which the detail panel shows (DegenView's 900 pt window). */
const DETAIL_MIN_VIEWPORT = 900;

const SIDEBAR_GROUPS: readonly {
  readonly key: 'yours' | 'builtIn' | 'library' | 'families';
  readonly sections: readonly Section[];
}[] = [
  { key: 'yours', sections: YOURS_SECTIONS },
  { key: 'builtIn', sections: BUILT_IN_SECTIONS },
  { key: 'library', sections: LIBRARY_SECTIONS },
  { key: 'families', sections: FAMILY_SECTIONS },
];

function localizedSectionTitle(section: Section, m: Messages): string {
  return section.kind === 'family'
    ? m.indicators.families[section.family]
    : m.indicators.sections[section.kind];
}

function localizedEmptyMessage(section: Section, m: Messages): string {
  if (section.kind === 'favorites') return m.indicators.empty.favorites;
  if (section.kind === 'my_scripts') return m.indicators.empty.my_scripts;
  return m.indicators.empty.default;
}

function localizedBlockHeading(heading: string, m: Messages): string {
  if (heading === 'Popular') return m.indicators.blocks.popular;
  if (heading === 'More to explore') return m.indicators.blocks.moreToExplore;
  if (heading === 'Results') return m.indicators.blocks.results;
  return heading;
}

function localizedSummary(entry: CatalogEntry, m: Messages): string {
  if (entry.origin === 'script') {
    return entry.script?.kind === 'strategy'
      ? m.indicators.meta.scriptSummaryStrategy
      : m.indicators.meta.scriptSummaryIndicator;
  }
  return entry.summary;
}

function localizedDescription(entry: CatalogEntry, m: Messages): string {
  if (entry.origin === 'script') {
    return entry.script?.kind === 'strategy'
      ? m.indicators.meta.scriptDescStrategy
      : m.indicators.meta.scriptDescIndicator;
  }
  return entry.description;
}

/** The author the catalog gives this project's own indicators: its code name. */
const PROJECT_AUTHOR = 'market_dashboard';

/**
 * Who wrote `entry`, as the picker says it: "you" for the person's own scripts, and the app's name
 * for the project's own (Chartrooms online, Market Dashboard in the personal app), never its code
 * name. An indicator credited to anyone else keeps their name.
 */
function localizedAuthor(entry: CatalogEntry, m: Messages): string {
  if (entry.origin === 'script') return m.indicators.meta.authorYou;
  return entry.author === PROJECT_AUTHOR ? m.common.appName : entry.author;
}

function sectionKey(section: Section): string {
  return section.kind === 'family' ? `family:${section.family}` : section.kind;
}

export interface IndicatorPickerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The chart it adds to; `null` blocks every row. */
  readonly target: CatalogTarget | null;
  /** Puts a new instance on the chart, after the ones already there. */
  readonly onAdd: (instance: PineInstanceConfig) => void;
}

/** The glyph of a card: a line for an overlay, a wave for a pane, a chart line for a saved one. */
function Glyph({ entry }: { readonly entry: CatalogEntry }) {
  if (entry.origin === 'script') return <ChartLine size={18} aria-hidden />;
  return entry.overlay ? <ChartLine size={18} aria-hidden /> : <Waves size={18} aria-hidden />;
}

/** The picker. */
export function IndicatorPicker({ open, onOpenChange, target, onAdd }: IndicatorPickerProps) {
  const m = useMessages();
  const api = useApi();
  const phone = useLayout() === 'phone';
  const detailShown = useMediaQuery(`(min-width: ${DETAIL_MIN_VIEWPORT}px)`) && !phone;
  const favorites = useIndicatorsStore((state) => state.favorites);
  const toggleFavorite = useIndicatorsStore((state) => state.toggleFavorite);
  const [query, setQuery] = useState('');
  const [section, setSection] = useState<Section>({ kind: 'discover' });
  const [selected, setSelected] = useState<string | null>(null);
  const [shuffle, setShuffle] = useState(1);
  const [notice, setNotice] = useState<{ readonly text: string; readonly failed: boolean } | null>(
    null,
  );
  const [adding, setAdding] = useState(false);
  const [gridWidth, setGridWidth] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const takesIndicators = target?.takesIndicators !== false;
  const scripts = useQuery({
    queryKey: SCRIPTS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.pine.list, {}, { signal }),
    enabled: open,
  });

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelected(null);
    setNotice(null);
  }, [open]);

  useEffect(() => {
    const element = grid.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setGridWidth(element.clientWidth));
    observer.observe(element);
    setGridWidth(element.clientWidth);
    return () => observer.disconnect();
  });

  // Saved scripts only run on charts that take indicators, so the others list none.
  const saved = takesIndicators ? (scripts.data?.scripts ?? []) : [];
  const all = pickerEntries(saved);
  const favoriteSet = new Set(favorites);
  const searching = query.trim().length > 0;
  const blocks = searching
    ? searchBlocks(all, query)
    : sectionBlocks(section, all, favoriteSet, shuffle);
  const flat = flattenBlocks(blocks);
  const columns = columnsFor(gridWidth);
  const current = moveSelection(flat, selected, null, columns);
  const chosen = flat.find((entry) => entry.storedKey === current) ?? null;

  const add = async (entry: CatalogEntry, action: PickerAction, keepOpen: boolean) => {
    if (action.kind === 'add_bundled') {
      const { indicator } = action;
      onAdd(newInstance(indicator.name, indicator.source, { kind: 'bundled', id: indicator.id }));
    } else {
      setAdding(true);
      try {
        const script = await api.call(API_ROUTES.pine.get, { params: { id: action.script.id } });
        onAdd(newInstance(script.name, script.source, { kind: 'library', id: script.id }));
      } catch (error) {
        setNotice({
          text: m.indicators.notices.loadFailed(entry.title, describeError(error, m)),
          failed: true,
        });
        return;
      } finally {
        setAdding(false);
      }
    }
    if (keepOpen) setNotice({ text: m.indicators.notices.added(entry.title), failed: false });
    else onOpenChange(false);
  };

  const press = (entry: CatalogEntry, keepOpen: boolean) => {
    const action = returnAction(entry, target);
    if (action !== null && !adding) void add(entry, action, keepOpen);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = pickerKey(event, document.activeElement === search.current, query.length === 0);
    if (key === null) return;
    event.preventDefault();
    if (key === 'enter' || key === 'shift_enter') {
      if (chosen !== null) press(chosen, key === 'shift_enter');
      return;
    }
    if (key === 'favorite') {
      if (chosen !== null) toggleFavorite(chosen.storedKey);
      return;
    }
    setSelected(moveSelection(flat, current, key, columns));
  };

  const pickSection = (next: Section) => {
    setSection(next);
    setQuery('');
    setSelected(null);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content
          onKeyDown={onKeyDown}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            search.current?.focus();
          }}
          className={cx(
            'fixed z-50 flex flex-col overflow-hidden bg-chrome text-text outline-none',
            phone
              ? 'inset-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
              : 'top-1/2 inset-x-0 mx-auto h-[min(680px,calc(100dvh-32px))] w-[min(1040px,calc(100vw-32px))] -translate-y-1/2 rounded-[12px] border border-card-border shadow-float',
          )}
        >
          <Dialog.Description className="sr-only">
            {m.indicators.dialogDescription}
          </Dialog.Description>
          <div className="flex h-14 shrink-0 items-center gap-4 border-b border-separator px-4 md:px-6">
            <Dialog.Title className="w-[176px] shrink-0 text-title font-semibold max-md:w-auto">
              {m.indicators.buttonLabel}
            </Dialog.Title>
            <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-card-border bg-well px-3 focus-within:border-selected-stroke coarse:h-11">
              <Search size={16} aria-hidden className="shrink-0 text-text-secondary" />
              <input
                ref={search}
                type="search"
                aria-label={m.indicators.searchLabel}
                value={query}
                placeholder={m.indicators.searchPlaceholder(all.length)}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelected(null);
                }}
                className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-text outline-none placeholder:text-text-tertiary"
              />
            </div>
            {phone ? (
              <Dialog.Close asChild>
                <Button tone="quiet">{m.common.cancel}</Button>
              </Dialog.Close>
            ) : null}
          </div>
          <div className={cx('flex min-h-0 flex-1', phone && 'flex-col')}>
            <nav
              aria-label={m.indicators.sectionsAria}
              className={cx(
                'shrink-0 overflow-auto',
                phone
                  ? 'flex gap-1 border-b border-separator px-3 py-2'
                  : 'w-[224px] border-e border-separator px-3 py-3',
              )}
            >
              {SIDEBAR_GROUPS.map((group) => (
                <div key={group.key} className={cx(phone ? 'contents' : 'mb-3')}>
                  {phone ? null : (
                    <h3 className="px-2 pb-1 text-caption font-semibold text-text-tertiary">
                      {m.indicators.sidebarGroups[group.key]}
                    </h3>
                  )}
                  {group.sections.map((each) => {
                    const count = sectionCount(each, all, favoriteSet);
                    const active = !searching && sectionKey(each) === sectionKey(section);
                    const title = localizedSectionTitle(each, m);
                    return (
                      <button
                        key={sectionKey(each)}
                        type="button"
                        aria-label={title}
                        aria-current={active ? 'true' : undefined}
                        onClick={() => pickSection(each)}
                        className={cx(
                          'flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-start whitespace-nowrap coarse:min-h-11',
                          phone ? '' : 'w-full',
                          active ? 'bg-selected text-text' : 'text-text-secondary hover:bg-hover',
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate">{title}</span>
                        {count === null ? null : (
                          <span className="text-caption text-text-tertiary">{count}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
            <div ref={grid} className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
              {blocks.map((block) => (
                <section key={block.heading ?? 'all'} className="mb-4">
                  {block.heading === null ? null : (
                    <div className="mb-2 flex items-center gap-2">
                      <h3 className="text-caption font-semibold text-text-secondary">
                        {localizedBlockHeading(block.heading, m)}
                      </h3>
                      {block.heading === 'More to explore' ? (
                        <Button tone="quiet" onClick={() => setShuffle((seed) => seed + 1)}>
                          {m.indicators.shuffle}
                        </Button>
                      ) : null}
                    </div>
                  )}
                  {block.entries.length === 0 ? (
                    <EmptyBlock
                      searching={searching}
                      query={query}
                      section={section}
                      scripts={scripts}
                    />
                  ) : (
                    <div
                      role="listbox"
                      aria-label={
                        block.heading === null
                          ? localizedSectionTitle(section, m)
                          : localizedBlockHeading(block.heading, m)
                      }
                      className="grid gap-3"
                      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                    >
                      {block.entries.map((entry) => (
                        <Card
                          key={entry.storedKey}
                          entry={entry}
                          target={target}
                          selected={entry.storedKey === current}
                          favorite={favoriteSet.has(entry.storedKey)}
                          onSelect={() => setSelected(entry.storedKey)}
                          onAdd={() => {
                            setSelected(entry.storedKey);
                            const action = actionFor(entry, availability(entry, target));
                            if (action !== null && !adding) void add(entry, action, false);
                          }}
                          onFavorite={() => toggleFavorite(entry.storedKey)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              ))}
            </div>
            {detailShown ? (
              <Detail
                entry={chosen}
                target={target}
                favorite={chosen !== null && favoriteSet.has(chosen.storedKey)}
                adding={adding}
                onAdd={() => chosen !== null && press(chosen, false)}
                onFavorite={() => chosen !== null && toggleFavorite(chosen.storedKey)}
              />
            ) : null}
          </div>
          <div className="flex h-11 shrink-0 items-center gap-3 border-t border-separator px-4 md:px-6">
            <span
              role="status"
              className={cx(
                'min-w-0 flex-1 truncate text-caption',
                notice?.failed === true ? 'text-down' : 'text-text-secondary',
              )}
            >
              {notice?.text ??
                `${m.indicators.footer.count(flat.length)}${phone ? '' : m.indicators.footer.shortcuts}`}
            </span>
            {phone ? null : (
              <Dialog.Close asChild>
                <Button>{m.common.done}</Button>
              </Dialog.Close>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What an empty block says: no match, nothing starred, no saved script, or why they are missing. */
function EmptyBlock({
  searching,
  query,
  section,
  scripts,
}: {
  readonly searching: boolean;
  readonly query: string;
  readonly section: Section;
  readonly scripts: UseQueryResult<unknown>;
}) {
  const m = useMessages();
  if (searching) {
    return (
      <p className="py-8 text-center text-text-secondary">
        {m.indicators.empty.noMatch(query.trim())}
      </p>
    );
  }
  if (section.kind === 'my_scripts' && scripts.isPending) {
    return (
      <div className="flex justify-center py-8">
        <LoadingIndicator size={24} label={m.indicators.empty.loadingScripts} />
      </div>
    );
  }
  if (section.kind === 'my_scripts' && scripts.isError) {
    return (
      <div className="flex flex-col items-center gap-2 py-8 text-center text-text-secondary">
        <p>{m.indicators.empty.scriptsFailed}</p>
        <Button onClick={() => void scripts.refetch()}>{m.common.tryAgain}</Button>
      </div>
    );
  }
  return (
    <p className="py-8 text-center text-text-secondary">{localizedEmptyMessage(section, m)}</p>
  );
}

/** One indicator's card. */
function Card({
  entry,
  target,
  selected,
  favorite,
  onSelect,
  onAdd,
  onFavorite,
}: {
  readonly entry: CatalogEntry;
  readonly target: CatalogTarget | null;
  readonly selected: boolean;
  readonly favorite: boolean;
  readonly onSelect: () => void;
  readonly onAdd: () => void;
  readonly onFavorite: () => void;
}) {
  const m = useMessages();
  const status = availability(entry, target);
  const blocked = status.kind === 'blocked';
  const onChart = target !== null && targetHasEntry(target, entry);
  const summary = localizedSummary(entry, m);
  const meta = metaLine(entry, m);
  return (
    <div
      role="option"
      tabIndex={-1}
      aria-selected={selected}
      aria-label={entry.title}
      title={entry.family === null ? summary : `${meta}. ${summary}`}
      className={cx(
        'flex min-h-[96px] gap-1 rounded-card border p-1',
        selected
          ? 'border-selected-stroke bg-selected'
          : 'border-card-border bg-card hover:bg-card-hover',
        blocked && 'opacity-50',
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-default flex-col gap-1.5 rounded-md p-2 text-start outline-none"
      >
        <span className="flex items-center gap-2">
          <span className="text-text-secondary">
            <Glyph entry={entry} />
          </span>
          <span className="min-w-0 flex-1 truncate font-medium">{entry.title}</span>
        </span>
        <span className="text-caption text-text-tertiary">
          {meta}
          {onChart ? m.indicators.meta.onChart : ''}
        </span>
        <span className="line-clamp-2 text-caption text-text-secondary">{summary}</span>
      </button>
      <span className="flex shrink-0 flex-col gap-1 p-1">
        <button
          type="button"
          aria-label={
            favorite ? m.indicators.card.unstar(entry.title) : m.indicators.card.star(entry.title)
          }
          aria-pressed={favorite}
          onClick={onFavorite}
          className="flex size-6 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
        >
          <Star size={14} aria-hidden fill={favorite ? 'currentColor' : 'none'} />
        </button>
        <button
          type="button"
          aria-label={m.indicators.card.add(entry.title)}
          disabled={blocked}
          onClick={onAdd}
          className="flex size-6 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text disabled:hover:bg-transparent coarse:size-11"
        >
          <Plus size={16} aria-hidden />
        </button>
      </span>
    </div>
  );
}

/** The selected indicator in full, with its button. */
function Detail({
  entry,
  target,
  favorite,
  adding,
  onAdd,
  onFavorite,
}: {
  readonly entry: CatalogEntry | null;
  readonly target: CatalogTarget | null;
  readonly favorite: boolean;
  readonly adding: boolean;
  readonly onAdd: () => void;
  readonly onFavorite: () => void;
}) {
  const m = useMessages();
  if (entry === null) {
    return (
      <aside className="w-[304px] shrink-0 border-s border-separator p-5 text-text-secondary">
        {m.indicators.detail.nothingToShow}
      </aside>
    );
  }
  const status = availability(entry, target);
  const blockedReason =
    target === null ? m.indicators.detail.blockedNoChart : m.indicators.detail.blockedUnsupported;
  return (
    <aside
      aria-label={entry.title}
      className="flex w-[304px] shrink-0 flex-col gap-3 overflow-y-auto border-s border-separator p-5"
    >
      <div className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 text-body font-semibold">{entry.title}</h3>
        <button
          type="button"
          aria-label={
            favorite ? m.indicators.detail.removeFavorite : m.indicators.detail.addFavorite
          }
          aria-pressed={favorite}
          onClick={onFavorite}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
        >
          <Star size={16} aria-hidden fill={favorite ? 'currentColor' : 'none'} />
        </button>
      </div>
      <p className="text-caption text-text-tertiary">{metaLine(entry, m)}</p>
      <p className="text-text-secondary">{localizedDescription(entry, m)}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption">
        <dt className="text-text-tertiary">{m.indicators.detail.author}</dt>
        <dd>{localizedAuthor(entry, m)}</dd>
        {entry.license.length === 0 ? null : (
          <>
            <dt className="text-text-tertiary">{m.indicators.detail.license}</dt>
            <dd>{entry.license}</dd>
          </>
        )}
      </dl>
      {status.kind === 'blocked' ? (
        <p className="text-caption text-text-secondary">{blockedReason}</p>
      ) : (
        <Button busy={adding} onClick={onAdd}>
          {status.kind === 'add_another'
            ? m.indicators.detail.addAnother
            : m.indicators.detail.addToChart}
        </Button>
      )}
    </aside>
  );
}
