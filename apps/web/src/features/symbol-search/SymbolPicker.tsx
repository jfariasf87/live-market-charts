// Ported from DegenView src/ui/chart/symbol_picker/mod.rs (`SymbolPicker::show`, `layout`,
// `tab_row`, `footer`, `use_item`, `commit`, `claim_keys`, `Keys`), src/workspace/chart/
// symbol_picker.rs and src/workspace/input.rs (`SYMBOL_SEARCH`) (GPL-3.0-only).
// Grouped symbol picker: All, Crypto, Stocks, ETFs, Indices, Commodities, Forex, Predictions,
// and Watchlists; with Country and Spot/Perps filters, a row of connectors under the tabs (one
// searches that connector alone), and a link to Settings ▸ Connectors
// when every connector serving the active tab is turned off.
import { displaySymbol, marketKey, sameMarket } from '@md/core/market/instrument';
import type { SourceId } from '@md/protocol/base';
import {
  MAX_SEARCH_CHARS,
  type SearchInstrumentFilter,
  type SearchResult,
} from '@md/protocol/market';
import { useQuery } from '@tanstack/react-query';
import { Check, Search, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useLayout, useMediaQuery } from '../../app/media.ts';
import { useApi } from '../../app/services.tsx';
import { describeError, describeProviderError, useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { TextLink } from '../../ui/TextLink.tsx';
import type { Timer } from '../../ws/socket.ts';
import { DETAIL_MIN_VIEWPORT, DetailPanel } from './DetailPanel.tsx';
import { chartLinkFor, chartMarketOf } from './link.ts';
import { lookupIsEmpty, lookupOf, searchedVenues, shortName } from './lookup.ts';
import { marketName, pickerQuery } from './names.ts';
import { type ListView, PickerList } from './PickerList.tsx';
import { ConnectorRow, CountryFilter, KeyHint, KindFilter } from './parts.tsx';
import { loadRecents, recordRecent, storeRecents } from './recents.ts';
import {
  answerRows,
  popularRows,
  type Rows,
  recentRows,
  returnHint,
  step,
  watchlistRows,
} from './rows.ts';
import {
  placeholder,
  type Scope,
  scopeSearches,
  scopeSources,
  scopeSupportsCountryFilter,
  scopeSupportsKindFilter,
  scopeTabs,
  serverScopeOf,
} from './scope.ts';
import {
  providersStatusOptions,
  searchKey,
  searchOptions,
  useDebouncedText,
  watchlistsOptions,
} from './search.ts';
import { isPickerShortcut } from './shortcut.ts';
import { type AddPickRequest, type OpenPicker, usePickerStore } from './store.ts';
import { watchlistGroups } from './watchlists.ts';

export interface SymbolSearchSeams {
  readonly timer: Timer;
  readonly storage: () => Storage | null;
}

const NO_ROWS: Rows = { items: [], heads: [], note: null };

interface Ack {
  readonly added: boolean;
  readonly text: string;
}

function withKey(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  return new Set(keys).add(key);
}

function withoutKey(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(keys);
  next.delete(key);
  return next;
}

function PickerDialog({
  picker,
  seams,
}: {
  readonly picker: OpenPicker;
  readonly seams: SymbolSearchSeams;
}) {
  const m = useMessages();
  const s = m.symbolSearch;
  const { request } = picker;
  const api = useApi();
  const location = useLocation();
  const navigate = useNavigate();
  const closePicker = usePickerStore((state) => state.closePicker);
  const phone = useLayout() === 'phone';
  const wide = useMediaQuery(`(min-width: ${DETAIL_MIN_VIEWPORT}px)`);
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);

  const chartMarket = chartMarketOf(location);
  const [opening] = useState(() =>
    request.purpose === 'chart' && chartMarket !== null ? pickerQuery(chartMarket) : '',
  );
  const [text, setText] = useState(opening);
  const [scope, setScope] = useState<Scope>('all');
  const [venue, setVenue] = useState<SourceId | null>(null);
  const [country, setCountry] = useState<string | null>(null);
  const [kind, setKind] = useState<SearchInstrumentFilter | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [recents, setRecents] = useState(() => loadRecents(seams.storage()));
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());
  const [adding, setAdding] = useState<ReadonlySet<string>>(() => new Set());
  const [ack, setAck] = useState<Ack | null>(null);

  const tabSources = scopeSources(scope);
  const activeCountry = scopeSupportsCountryFilter(scope) ? country : null;
  const activeKind = scopeSupportsKindFilter(scope) ? kind : null;
  const lookup = lookupOf(text, scope, venue);
  const key = searchKey(lookup.query);
  const { asked, askNow } = useDebouncedText(key, seams.timer);
  const searches = scopeSearches(scope);
  const serverScope = serverScopeOf(scope);

  const providersStatus = useQuery(providersStatusOptions(api));
  // The tab's connectors as chips (on the Watchlists tab they filter the lists): one turned off
  // in Settings has none, unless it is the one picked (a typed `VENUE:` prefix), which the user
  // can then see and leave.
  const rowSources = tabSources.filter(
    (source) =>
      source === lookup.venue ||
      providersStatus.data?.providers.find((each) => each.source === source)?.state !== 'disabled',
  );
  const allTabConnectorsOff = (() => {
    if (!searches || providersStatus.data === undefined) return false;
    const statusMap = new Map(providersStatus.data.providers.map((p) => [p.source, p.state]));
    const relevant = lookup.venue !== null ? [lookup.venue] : tabSources;
    if (relevant.length === 0) return false;
    return relevant.every((source) => statusMap.get(source) === 'disabled');
  })();

  const recent =
    searches &&
    key === '' &&
    activeCountry === null &&
    activeKind === null &&
    scope !== 'predictions'
      ? recentRows(recents, lookup, scope, m)
      : null;
  const asking = key === '' ? '' : asked;
  const answer = useQuery({
    ...searchOptions(api, asking, lookup.venue, {
      scope: serverScope,
      country: activeCountry,
      kind: activeKind,
    }),
    enabled: searches && !allTabConnectorsOff && (asking !== '' || (key === '' && recent === null)),
  });
  const lists = useQuery({ ...watchlistsOptions(api), enabled: scope === 'watchlists' });

  const typed = !lookupIsEmpty(lookup);
  const waiting = searches && !allTabConnectorsOff && typed && asked !== key;
  const view = ((): ListView => {
    const shownText = text.trim();
    if (scope === 'watchlists') {
      if (lists.isError) {
        return {
          kind: 'failed',
          title: s.states.watchlistsFailed,
          message: describeError(lists.error, m),
          retry: () => void lists.refetch(),
        };
      }
      if (lists.data === undefined) return { kind: 'loading' };
      const groups = watchlistGroups(lists.data.watchlists);
      const rows = watchlistRows(groups, lookup);
      if (rows.items.length > 0) return { kind: 'rows', rows };
      return groups.length === 0
        ? {
            kind: 'empty',
            title: s.states.noWatchlistMarketsTitle,
            message: s.states.noWatchlistMarketsMessage,
          }
        : {
            kind: 'empty',
            title: s.states.noResultsTitle,
            message: s.states.noWatchlistMatch(shownText),
          };
    }
    if (allTabConnectorsOff) {
      return {
        kind: 'empty',
        title: s.states.connectorsOffTitle(s.scopes[scope]),
        message: s.states.connectorsOffMessage,
        action: (
          <TextLink to="/settings/connectors" onClick={() => closePicker()}>
            {s.states.openConnectorsLink}
          </TextLink>
        ),
      };
    }
    if (recent !== null) return { kind: 'rows', rows: recent };
    if (waiting) return { kind: 'loading' };
    if (answer.isError) {
      return {
        kind: 'failed',
        title: s.states.searchFailedTitle,
        message: describeError(answer.error, m),
        retry: () => void answer.refetch(),
      };
    }
    if (answer.data === undefined) return { kind: 'loading' };
    const rows = typed
      ? answerRows(answer.data, lookup, scope, m)
      : popularRows(answer.data, lookup, scope, m);
    if (rows.items.length > 0) return { kind: 'rows', rows };
    if (!typed) {
      return {
        kind: 'empty',
        title: s.states.searchGroupTitle(s.scopes[scope]),
        message: placeholder(scope, request.purpose, '', m),
      };
    }
    const failure = answer.data.failures[0];
    if (failure !== undefined) {
      return {
        kind: 'empty',
        title: s.states.sourceFailedTitle(shortName(failure.source)),
        message: describeProviderError(failure.kind, m),
      };
    }
    const searched = searchedVenues(lookup, scope).map(shortName).join(', ');
    return {
      kind: 'empty',
      title: s.states.noResultsTitle,
      message:
        lookup.unsupported === null
          ? s.states.noMatchWithSearched(shownText, searched)
          : s.states.unsupportedVenueSearched(lookup.unsupported, searched),
    };
  })();
  const rows = view.kind === 'rows' ? view.rows : NO_ROWS;
  const count = rows.items.length;
  const index = Math.min(highlight, Math.max(count - 1, 0));
  const highlighted = rows.items[index] ?? null;
  const busy = waiting || answer.isFetching || lists.isFetching;

  const held = (result: SearchResult): boolean => {
    if (request.purpose === 'chart') {
      return chartMarket !== null && sameMarket(chartMarket, result.market);
    }
    const market = marketKey(result.market);
    return added.has(market) || adding.has(market) || request.isAdded(result.market);
  };

  const add = async (target: AddPickRequest, result: SearchResult) => {
    setAck(null);
    if (held(result)) return;
    const market = marketKey(result.market);
    setAdding((keys) => withKey(keys, market));
    try {
      await target.onPick(result);
      setAdded((keys) => withKey(keys, market));
      setAck({ added: true, text: s.ack.added(marketName(result)) });
    } catch (error) {
      const message = error instanceof Error && error.message !== '' ? error.message : null;
      setAck({ added: false, text: message ?? s.ack.notAdded(marketName(result)) });
    } finally {
      setAdding((keys) => withoutKey(keys, market));
    }
  };

  const pick = (result: SearchResult) => {
    if (request.purpose === 'add') {
      void add(request, result);
      return;
    }
    const next = recordRecent(recents, result);
    if (next !== recents) {
      setRecents([...next]);
      storeRecents(seams.storage(), next);
    }
    void navigate(chartLinkFor(location, result.market));
    closePicker();
  };

  const optionId = (row: number) => `${ids}-option-${row}`;
  const changeText = (value: string) => {
    setText(value);
    setHighlight(0);
    setAck(null);
  };
  const changeScope = (next: Scope) => {
    if (next === scope) return;
    const nextSources = scopeSources(next);
    const nextVenue = venue !== null && nextSources.includes(venue) ? venue : null;
    setScope(next);
    setVenue(nextVenue);
    setCountry(null);
    setKind(null);
    setHighlight(0);
    askNow(searchKey(lookupOf(text, next, nextVenue).query));
  };
  const changeVenue = (next: SourceId | null) => {
    if (next === venue) return;
    setVenue(next);
    setHighlight(0);
    askNow(searchKey(lookupOf(text, scope, next).query));
  };
  const changeCountry = (next: string | null) => {
    if (next === country) return;
    setCountry(next);
    setHighlight(0);
    askNow(searchKey(lookup.query));
  };
  const changeKind = (next: SearchInstrumentFilter | null) => {
    if (next === kind) return;
    setKind(next);
    setHighlight(0);
    askNow(searchKey(lookup.query));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      if (count === 0) return;
      const next = step(index, count, event.key === 'ArrowDown');
      setHighlight(next);
      document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (highlighted !== null) pick(highlighted);
    }
  };

  const tabs = scopeTabs(request.purpose);
  const target = request.purpose === 'add' ? request.target : '';
  const hint = returnHint(
    request.purpose === 'add'
      ? {
          purpose: 'add',
          target: request.target,
          highlighted,
          held: highlighted !== null && held(highlighted),
        }
      : {
          purpose: 'chart',
          replacing:
            chartMarket === null ? null : displaySymbol(chartMarket.source, chartMarket.symbol),
        },
    m,
  );
  const listId = `${ids}-list`;

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) closePicker();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            input.current?.focus();
            if (opening !== '') input.current?.select();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (picker.returnFocus?.isConnected === true) picker.returnFocus.focus();
          }}
          className={cx(
            'fixed z-50 flex flex-col overflow-hidden bg-chrome text-text outline-none',
            phone
              ? 'inset-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
              : 'top-1/2 inset-x-0 mx-auto h-[min(660px,calc(100dvh-48px))] w-[min(1000px,calc(100vw-48px))] -translate-y-1/2 rounded-[12px] border border-card-border shadow-float',
          )}
        >
          <Dialog.Title className="sr-only">
            {request.purpose === 'add' ? s.dialogTitleAdd(target) : s.dialogTitleSearch}
          </Dialog.Title>
          <Dialog.Description className="sr-only">{s.dialogDescription}</Dialog.Description>
          <div className="flex shrink-0 items-center gap-2 px-4 pt-4 pb-1.5">
            <div className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-card-border bg-well px-3 focus-within:border-selected-stroke">
              <Search size={18} aria-hidden className="shrink-0 text-text-secondary" />
              <input
                ref={input}
                role="combobox"
                aria-label={
                  request.purpose === 'add' ? s.searchInputAddAria(target) : s.dialogTitleSearch
                }
                aria-expanded
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={highlighted === null ? undefined : optionId(index)}
                value={text}
                onChange={(event) => changeText(event.target.value)}
                onKeyDown={onKeyDown}
                placeholder={placeholder(scope, request.purpose, target, m)}
                maxLength={MAX_SEARCH_CHARS}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                className="h-full min-w-0 flex-1 bg-transparent text-[16px] text-text outline-none placeholder:text-text-tertiary"
              />
              {busy ? <LoadingIndicator size={16} /> : null}
              {text === '' ? null : (
                <button
                  type="button"
                  aria-label={s.clearAria}
                  onClick={() => {
                    changeText('');
                    input.current?.focus();
                  }}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
                >
                  <X size={16} aria-hidden />
                </button>
              )}
            </div>
            {phone ? (
              <Dialog.Close asChild>
                <Button tone="quiet">{m.common.cancel}</Button>
              </Dialog.Close>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2 border-b border-separator px-4">
            <div className="flex h-11 min-w-0 flex-1 items-stretch gap-0.5 overflow-x-auto coarse:h-12">
              {tabs.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={tab === scope}
                  onClick={() => changeScope(tab)}
                  className={cx(
                    'relative shrink-0 px-2.5 text-[14px] whitespace-nowrap select-none coarse:min-w-11',
                    tab === scope
                      ? 'font-semibold text-text'
                      : 'font-medium text-text-secondary hover:text-text',
                  )}
                >
                  {s.scopes[tab]}
                  {tab === scope ? (
                    <span
                      aria-hidden
                      className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-text"
                    />
                  ) : null}
                </button>
              ))}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              {scopeSupportsCountryFilter(scope) ? (
                <CountryFilter country={activeCountry} onPick={changeCountry} />
              ) : null}
              {scopeSupportsKindFilter(scope) ? (
                <KindFilter kind={activeKind} onPick={changeKind} />
              ) : null}
            </div>
          </div>
          {rowSources.length > 1 ? (
            <ConnectorRow venue={lookup.venue} sources={rowSources} onPick={changeVenue} />
          ) : null}
          <div className="flex min-h-0 flex-1">
            <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain">
              <PickerList
                view={view}
                id={listId}
                optionId={optionId}
                highlight={index}
                marks={{
                  held,
                  adding: (result) => adding.has(marketKey(result.market)),
                  adds: request.purpose === 'add',
                }}
                onHover={(row) => {
                  if (row !== index) setHighlight(row);
                }}
                onPick={(row) => {
                  const result = rows.items[row];
                  if (result === undefined) return;
                  setHighlight(row);
                  pick(result);
                }}
              />
            </div>
            {wide && highlighted !== null ? (
              <DetailPanel result={highlighted} onPick={pick} />
            ) : null}
          </div>
          <div
            className={cx(
              'flex h-11 shrink-0 items-center gap-4 border-t border-separator px-4 text-[13px] text-text-secondary',
              ack === null && 'coarse:hidden',
            )}
          >
            <div className="flex min-w-0 flex-1 items-center gap-4 overflow-hidden coarse:hidden">
              <KeyHint keys={['↑', '↓']} label={s.footer.navigate} />
              <KeyHint keys={['↵']} label={hint} />
              <KeyHint keys={['esc']} label={s.footer.close} />
            </div>
            {ack === null ? null : (
              <p
                role="status"
                className={cx(
                  'ms-auto flex min-w-0 items-center gap-1.5',
                  ack.added ? 'text-text-secondary' : 'text-down',
                )}
              >
                {ack.added ? <Check size={14} aria-hidden className="shrink-0 text-up" /> : null}
                <span className="truncate">{ack.text}</span>
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function SymbolPickerMount({ seams }: { readonly seams: SymbolSearchSeams }) {
  const current = usePickerStore((state) => state.current);
  useEffect(() => {
    const store = usePickerStore.getState();
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      if (!isPickerShortcut(event)) return;
      event.preventDefault();
      if (usePickerStore.getState().current === null) store.openPicker({ purpose: 'chart' });
    };
    globalThis.addEventListener('keydown', onKey);
    return () => {
      globalThis.removeEventListener('keydown', onKey);
      store.closePicker();
    };
  }, []);
  if (current === null) return null;
  return <PickerDialog key={current.id} picker={current} seams={seams} />;
}
