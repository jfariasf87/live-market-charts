// Ported from DegenView src/model/watchlist/mod.rs (GPL-3.0-only).
// Pure operations over the protocol `Watchlist` shapes: adding with market-key deduplication,
// removal, reordering, section management, limits, display settings and repair.
import type { EntityId, EpochMs, MarketRef, SourceId } from '@md/protocol/base';
import { isPredictionSource } from '@md/protocol/market';
import {
  MAX_WATCHLIST_ENTRIES,
  MAX_WATCHLIST_NAME_CHARS,
  MAX_WATCHLISTS,
  WATCHLIST_DISPLAY_DEFAULTS,
  Watchlist,
  WatchlistColumn,
  type WatchlistDisplay,
  type WatchlistEntry,
  type WatchlistFlag,
  type WatchlistMarket,
  type WatchlistSection,
  type WatchlistSortKey,
} from '@md/protocol/watchlist';
import { marketKey, marketRef } from '../market/instrument/instrument.ts';
import { err, ok, type WatchlistResult } from './errors.ts';

/** Pure id source injected by callers (no `Date.now()` or randomness in `@md/core`). */
export type IdGenerator = () => EntityId;

/**
 * Deterministic strictly increasing id generator (16-digit zero-padded decimal strings, so ids
 * sort in order both numerically and lexicographically).
 */
export function createIdGenerator(start = 1): IdGenerator {
  let next = Math.max(1, Math.trunc(start));
  return () => {
    const id = String(next).padStart(16, '0');
    next += 1;
    return id;
  };
}

// MARK: Columns, sort and flags metadata

/** A column's heading (`WatchlistColumn::title`). */
export function watchlistColumnTitle(column: WatchlistColumn): string {
  switch (column) {
    case 'last':
      return 'Last';
    case 'change':
      return 'Chg';
    case 'change_percent':
      return 'Chg%';
    case 'volume':
      return 'Vol';
    case 'exchange':
      return 'Exchange';
    case 'status':
      return 'Status';
  }
}

/** Spoken column name, since the header is abbreviated (`WatchlistColumn::accessibility_title`). */
export function watchlistColumnAccessibilityTitle(column: WatchlistColumn): string {
  switch (column) {
    case 'last':
      return 'Last price';
    case 'change':
      return 'Change';
    case 'change_percent':
      return 'Change percent';
    case 'volume':
      return 'Volume';
    case 'exchange':
      return 'Exchange';
    case 'status':
      return 'Market status';
  }
}

/** The sort a click on this column's heading selects, if it can sort (`WatchlistColumn::sort_key`). */
export function watchlistColumnSortKey(column: WatchlistColumn): WatchlistSortKey | undefined {
  switch (column) {
    case 'last':
      return 'last';
    case 'change':
      return 'change';
    case 'change_percent':
      return 'change_percent';
    case 'volume':
      return 'volume';
    case 'exchange':
    case 'status':
      return undefined;
  }
}

/** A sort's name in the sort menu (`WatchlistSortKey::title`). */
export function watchlistSortKeyTitle(key: WatchlistSortKey): string {
  switch (key) {
    case 'manual':
      return 'Manual';
    case 'symbol':
      return 'Symbol';
    case 'last':
      return 'Last';
    case 'change':
      return 'Change';
    case 'change_percent':
      return 'Change %';
    case 'volume':
      return 'Volume';
  }
}

export type WatchlistSort = WatchlistDisplay['sort'];

export const WATCHLIST_SORT_MANUAL: Readonly<WatchlistSort> = {
  key: 'manual',
  ascending: true,
};

/**
 * A click on a column heading: first click sorts (largest first for numbers, A to Z for symbols),
 * the next flips, the next returns to Manual (`WatchlistSort::after_clicking`).
 */
export function sortAfterClicking(current: WatchlistSort, key: WatchlistSortKey): WatchlistSort {
  if (current.key !== key) {
    return { key, ascending: key === 'symbol' };
  }
  const firstAscending = key === 'symbol';
  if (current.ascending === firstAscending) {
    return { key, ascending: !firstAscending };
  }
  return { ...WATCHLIST_SORT_MANUAL };
}

/** A flag's colour name (`WatchlistFlag::title`). */
export function watchlistFlagTitle(flag: WatchlistFlag): string {
  switch (flag) {
    case 'red':
      return 'Red';
    case 'orange':
      return 'Orange';
    case 'yellow':
      return 'Yellow';
    case 'green':
      return 'Green';
    case 'blue':
      return 'Blue';
    case 'purple':
      return 'Purple';
  }
}

/** Shows or hides a column, keeping the canonical column order (`WatchlistDisplaySettings::set_column`). */
export function setDisplayColumn(
  display: WatchlistDisplay,
  column: WatchlistColumn,
  visible: boolean,
): WatchlistDisplay {
  const shown = display.columns.includes(column);
  if (visible === shown) {
    return display;
  }
  const columns = WatchlistColumn.options.filter((candidate) =>
    candidate === column ? visible : display.columns.includes(candidate),
  );
  return { ...display, columns };
}

// MARK: Portfolio card rows (placeholder identity matching DegenView `PortfolioCard`)

export type PortfolioCardKind = 'value_chart' | 'value' | 'allocation' | 'top_performers';

export interface PortfolioCardIdentity {
  readonly kind: PortfolioCardKind;
  readonly portfolioId?: EntityId | undefined;
  readonly range?: string | undefined;
}

const PORTFOLIO_CARD_META: Readonly<
  Record<PortfolioCardKind, { readonly slug: string; readonly title: string }>
> = {
  value_chart: { slug: 'value-chart', title: 'Portfolio Value Chart' },
  value: { slug: 'value', title: 'Portfolio Value' },
  allocation: { slug: 'allocation', title: 'Allocation' },
  top_performers: { slug: 'top-performers', title: 'Top Performers' },
};

/**
 * Placeholder `MarketRef` for a portfolio card favorite: range is view state, not identity, so
 * the same card at another range shares one identity (`PortfolioCard::instrument_id`).
 */
export function portfolioCardMarketRef(card: PortfolioCardIdentity): MarketRef {
  const { slug } = PORTFOLIO_CARD_META[card.kind];
  const scope = card.portfolioId !== undefined ? card.portfolioId : 'all';
  return { source: 'coin_market_cap', symbol: `portfolio:${slug}:${scope}` };
}

/** Whether a watchlist row is a portfolio card placeholder rather than a quotable market. */
export function isPortfolioCardEntry(entry: WatchlistEntry): boolean {
  return (
    entry.kind === 'market' &&
    entry.market.source === 'coin_market_cap' &&
    entry.market.symbol.startsWith('portfolio:')
  );
}

/** Builds a `WatchlistMarket` row for a portfolio card (`WatchlistInstrument::for_card`). */
export function createPortfolioCardRow(
  id: EntityId,
  card: PortfolioCardIdentity,
  scopeName: string,
): WatchlistMarket {
  return {
    kind: 'market',
    id,
    market: portfolioCardMarketRef(card),
    name: PORTFOLIO_CARD_META[card.kind].title,
    ...(scopeName.trim().length > 0 ? { label: scopeName.trim() } : {}),
  };
}

// MARK: Construction

export function createWatchlist(
  id: EntityId,
  name: string,
  nowMs: EpochMs,
  options?: { readonly isFavorites?: boolean | undefined; readonly revision?: number | undefined },
): Watchlist {
  return {
    id,
    revision: options?.revision ?? 0,
    name,
    entries: [],
    display: {
      columns: [...WATCHLIST_DISPLAY_DEFAULTS.columns],
      sort: { ...WATCHLIST_DISPLAY_DEFAULTS.sort },
      showsDescription: WATCHLIST_DISPLAY_DEFAULTS.showsDescription,
      showsChart: WATCHLIST_DISPLAY_DEFAULTS.showsChart,
    },
    isFavorites: options?.isFavorites ?? false,
    createdAt: nowMs,
    updatedAt: nowMs,
  };
}

export function createWatchlistSection(
  id: EntityId,
  title: string,
  collapsed = false,
): WatchlistSection {
  return { kind: 'section', id, title, collapsed };
}

/**
 * A market row (`WatchlistInstrument::new`). The name and label are trimmed as the protocol stores
 * them; an empty name falls back to the symbol, and an empty label is left out.
 */
export function createWatchlistMarket(
  id: EntityId,
  market: MarketRef,
  name: string,
  label?: string,
  options?: { readonly imageUrl?: string | undefined; readonly note?: string | undefined },
): WatchlistMarket {
  const ref = marketRef(market.source, market.symbol);
  const trimmedName = name.trim();
  const trimmedLabel = label?.trim();
  return {
    kind: 'market',
    id,
    market: ref,
    name: trimmedName.length > 0 ? trimmedName : ref.symbol,
    ...(trimmedLabel !== undefined && trimmedLabel.length > 0 ? { label: trimmedLabel } : {}),
    ...(options?.imageUrl !== undefined ? { imageUrl: options.imageUrl } : {}),
    ...(options?.note !== undefined ? { note: options.note } : {}),
  };
}

function titleCaseWord(word: string): string {
  const chars = Array.from(word);
  const first = chars[0];
  if (first === undefined) {
    return '';
  }
  return first.toUpperCase() + chars.slice(1).join('').toLowerCase();
}

/**
 * A row for a search hit or a chart's market (`WatchlistInstrument::from_market`). `symbol` is
 * what the hit displays (`BTCUSDT`, `AAPL — Apple Inc.`, a market's question); `fullSymbol` is
 * the provider's own id and becomes the identity.
 */
export function watchlistMarketFromSearch(
  id: EntityId,
  source: SourceId,
  symbol: string,
  fullSymbol: string,
): WatchlistMarket {
  if (isPredictionSource(source)) {
    // The provider id is an opaque token, not a useful row label; omit `label` as in protocol.
    return createWatchlistMarket(id, marketRef(source, fullSymbol), symbol);
  }
  if (source === 'alpaca') {
    const parts = symbol.split(' — ');
    const name = parts.length > 1 ? parts.slice(1).join(' — ') : symbol;
    return createWatchlistMarket(id, marketRef(source, fullSymbol), name, fullSymbol.toUpperCase());
  }
  if (source === 'coin_gecko') {
    const name = fullSymbol
      .split('-')
      .filter((word) => word.length > 0)
      .map(titleCaseWord)
      .join(' ');
    return createWatchlistMarket(
      id,
      marketRef(source, fullSymbol),
      name.length > 0 ? name : fullSymbol,
      symbol.toUpperCase(),
    );
  }
  return createWatchlistMarket(id, marketRef(source, fullSymbol), symbol, symbol.toUpperCase());
}

// MARK: Name validation & sanitization

/** Unicode general category Cc: C0, DEL and C1 (Rust's `char::is_control`). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this detects.
export const CONTROL_CHAR = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Unicode `White_Space`, which Rust's `char::is_whitespace` and `str::split_whitespace` use. It is
 * not JavaScript's `\s`: that adds U+FEFF and leaves out U+0085 (next line).
 */
function isWhitespace(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0x85 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  );
}

/** `text.split_whitespace().collect::<Vec<_>>().join(" ")`: runs of whitespace become one space. */
export function collapseWhitespace(text: string): string {
  const words: string[] = [];
  let word = '';
  for (const char of text) {
    if (isWhitespace(char)) {
      if (word.length > 0) {
        words.push(word);
        word = '';
      }
    } else {
      word += char;
    }
  }
  if (word.length > 0) {
    words.push(word);
  }
  return words.join(' ');
}

/**
 * `text` cut to at most `max` UTF-16 code units without splitting a character. DegenView counts
 * characters; the protocol's `WatchlistName` counts code units, so a name past either is refused
 * and the stricter count (they differ only outside the Basic Multilingual Plane) decides.
 */
function takeCodeUnits(text: string, max: number): string {
  let end = 0;
  for (const char of text) {
    if (end + char.length > max) {
      break;
    }
    end += char.length;
  }
  return text.slice(0, end);
}

/**
 * A list or section name as it is stored: runs of whitespace (a pasted newline, a tab) become
 * one space, and an empty, over-long or control-character name is refused (`Watchlist::validated`).
 */
export function validateWatchlistName(name: string): WatchlistResult<string> {
  const clean = collapseWhitespace(name);
  if (clean.length === 0) {
    return err({ kind: 'empty_name' });
  }
  if (CONTROL_CHAR.test(clean)) {
    return err({ kind: 'invalid_name' });
  }
  if (clean.length > MAX_WATCHLIST_NAME_CHARS) {
    return err({ kind: 'name_too_long' });
  }
  return ok(clean);
}

/**
 * Imported or pasted text made fit for a name: control characters dropped, whitespace collapsed,
 * cut at `MAX_WATCHLIST_NAME_CHARS`. Empty if nothing is left (`Watchlist::sanitized_name`).
 */
export function sanitizeWatchlistName(text: string): string {
  const kept = Array.from(text)
    .filter((char) => !CONTROL_CHAR.test(char) || isWhitespace(char))
    .join('');
  // Cutting can leave a trailing space where a word was cut off; Rust keeps it too.
  return takeCodeUnits(collapseWhitespace(kept), MAX_WATCHLIST_NAME_CHARS);
}

// MARK: Reading

export function watchlistMarkets(list: Watchlist): WatchlistMarket[] {
  return list.entries.filter((entry): entry is WatchlistMarket => entry.kind === 'market');
}

export function watchlistSections(list: Watchlist): WatchlistSection[] {
  return list.entries.filter((entry): entry is WatchlistSection => entry.kind === 'section');
}

export function findWatchlistMarket(
  list: Watchlist,
  market: MarketRef,
): WatchlistMarket | undefined {
  const key = marketKey(market);
  return watchlistMarkets(list).find((item) => marketKey(item.market) === key);
}

export function watchlistContains(list: Watchlist, market: MarketRef): boolean {
  return findWatchlistMarket(list, market) !== undefined;
}

export function indexOfEntry(list: Watchlist, entryId: EntityId): number {
  return list.entries.findIndex((entry) => entry.id === entryId);
}

/** The section an entry sits under, or `undefined` at the root (`Watchlist::owning_section`). */
export function owningSection(list: Watchlist, entryId: EntityId): WatchlistSection | undefined {
  const index = indexOfEntry(list, entryId);
  if (index === -1) {
    return undefined;
  }
  for (let i = index - 1; i >= 0; i -= 1) {
    const entry = list.entries[i];
    if (entry?.kind === 'section') {
      return entry;
    }
  }
  return undefined;
}

// MARK: Block geometry

function blockEnd(entries: readonly WatchlistEntry[], sectionIndex: number): number {
  let index = sectionIndex + 1;
  while (index < entries.length && entries[index]?.kind !== 'section') {
    index += 1;
  }
  return index;
}

function blockStart(entries: readonly WatchlistEntry[], index: number): number {
  let cursor = index;
  while (cursor > 0 && entries[cursor]?.kind !== 'section') {
    cursor -= 1;
  }
  return entries[cursor]?.kind === 'section' ? cursor : 0;
}

// MARK: Invariants and repair

/** Reasons this list breaks an invariant. Empty for a healthy list (`Watchlist::validate`). */
export function validateWatchlistInvariants(list: Watchlist): string[] {
  const problems: string[] = [];
  const ids = new Set<EntityId>();
  const markets = new Set<string>();
  for (const entry of list.entries) {
    if (ids.has(entry.id)) {
      problems.push(`duplicate entry id ${entry.id}`);
    } else {
      ids.add(entry.id);
    }
    if (entry.kind === 'market') {
      const key = marketKey(entry.market);
      if (markets.has(key)) {
        problems.push(`duplicate market ${key}`);
      } else {
        markets.add(key);
      }
    }
  }
  return problems;
}

/**
 * Puts the rows right where it can without losing one: a repeated market (same `marketKey`) goes
 * while the first stays, and a repeated row id gets a fresh one (`Watchlist::repair`).
 */
export function repairWatchlist(
  list: Watchlist,
  nextId: IdGenerator,
): { readonly watchlist: Watchlist; readonly changed: boolean } {
  const seenMarkets = new Set<string>();
  const deduped: WatchlistEntry[] = [];
  let changed = false;

  for (const entry of list.entries) {
    if (entry.kind === 'market') {
      const key = marketKey(entry.market);
      if (seenMarkets.has(key)) {
        changed = true;
        continue;
      }
      seenMarkets.add(key);
    }
    deduped.push(entry);
  }

  const seenIds = new Set<EntityId>();
  const repaired: WatchlistEntry[] = [];
  for (const entry of deduped) {
    if (seenIds.has(entry.id)) {
      let fresh = nextId();
      while (seenIds.has(fresh)) {
        fresh = nextId();
      }
      seenIds.add(fresh);
      repaired.push({ ...entry, id: fresh });
      changed = true;
    } else {
      seenIds.add(entry.id);
      repaired.push(entry);
    }
  }

  if (!changed) {
    return { watchlist: list, changed: false };
  }
  return { watchlist: { ...list, entries: repaired }, changed: true };
}

/** Records that the list's content was edited (rows or names, not display settings). */
export function touchWatchlist(list: Watchlist, nowMs: EpochMs): Watchlist {
  return { ...list, updatedAt: Math.max(nowMs, list.updatedAt) };
}

/** Checks whether another watchlist can be created within `MAX_WATCHLISTS`. */
export function checkWatchlistCountLimit(lists: readonly Watchlist[]): WatchlistResult<void> {
  if (lists.length >= MAX_WATCHLISTS) {
    return err({ kind: 'too_many_lists' });
  }
  return ok(undefined);
}

/**
 * Decodes a stored watchlist object, supplying DegenView's defaults for fields omitted by older
 * saved records (`entries`, `display`, `display.showsChart`, `isFavorites`, timestamps).
 */
export function decodeWatchlistWithDefaults(raw: unknown): Watchlist {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return Watchlist.parse(raw);
  }
  const obj = raw as Record<string, unknown>;
  const rawDisplay =
    typeof obj.display === 'object' && obj.display !== null && !Array.isArray(obj.display)
      ? (obj.display as Record<string, unknown>)
      : undefined;

  const display = {
    columns: rawDisplay?.columns ?? [...WATCHLIST_DISPLAY_DEFAULTS.columns],
    sort: rawDisplay?.sort ?? { ...WATCHLIST_DISPLAY_DEFAULTS.sort },
    showsDescription: rawDisplay?.showsDescription ?? WATCHLIST_DISPLAY_DEFAULTS.showsDescription,
    showsChart: rawDisplay?.showsChart ?? WATCHLIST_DISPLAY_DEFAULTS.showsChart,
  };

  return Watchlist.parse({
    revision: 0,
    entries: [],
    isFavorites: false,
    createdAt: 0,
    updatedAt: 0,
    ...obj,
    display,
  });
}

// MARK: Instruments (markets)

/**
 * Internal insert for callers that already ruled out a duplicate market (`Watchlist::add_checked`).
 */
export function addMarketChecked(
  list: Watchlist,
  market: WatchlistMarket,
  sectionId?: EntityId,
): WatchlistResult<Watchlist> {
  if (list.entries.length >= MAX_WATCHLIST_ENTRIES) {
    return err({ kind: 'list_full' });
  }
  let index: number;
  if (sectionId !== undefined) {
    const sectionIndex = indexOfEntry(list, sectionId);
    if (sectionIndex === -1 || list.entries[sectionIndex]?.kind !== 'section') {
      return err({ kind: 'not_found' });
    }
    index = blockEnd(list.entries, sectionIndex);
  } else {
    index = list.entries.length;
  }
  const entries = [...list.entries.slice(0, index), market, ...list.entries.slice(index)];
  return ok({ ...list, entries });
}

/**
 * Adds a market at the end of a section's block, or at the end of the list when `sectionId` is
 * omitted (`Watchlist::add`). Deduplicates by canonical `marketKey` and by row id.
 */
export function addMarket(
  list: Watchlist,
  market: WatchlistMarket,
  sectionId?: EntityId,
): WatchlistResult<Watchlist> {
  if (
    watchlistContains(list, market.market) ||
    list.entries.some((entry) => entry.id === market.id)
  ) {
    return err({ kind: 'duplicate', name: market.name });
  }
  return addMarketChecked(list, market, sectionId);
}

/**
 * Adds a market before `before` (or at the end when omitted), enforcing market-key deduplication
 * and `MAX_WATCHLIST_ENTRIES`.
 */
export function addMarketBefore(
  list: Watchlist,
  market: WatchlistMarket,
  before?: EntityId,
): WatchlistResult<Watchlist> {
  if (
    watchlistContains(list, market.market) ||
    list.entries.some((entry) => entry.id === market.id)
  ) {
    return err({ kind: 'duplicate', name: market.name });
  }
  if (list.entries.length >= MAX_WATCHLIST_ENTRIES) {
    return err({ kind: 'list_full' });
  }
  const index = before !== undefined ? indexOfEntry(list, before) : -1;
  const destination = index !== -1 ? index : list.entries.length;
  const entries = [
    ...list.entries.slice(0, destination),
    market,
    ...list.entries.slice(destination),
  ];
  return ok({ ...list, entries });
}

/** Removes the first market matching `marketKey(market)` (`Watchlist::remove_instrument`). */
export function removeMarket(
  list: Watchlist,
  market: MarketRef,
): { readonly watchlist: Watchlist; readonly removed: boolean } {
  const key = marketKey(market);
  const index = list.entries.findIndex(
    (entry) => entry.kind === 'market' && marketKey(entry.market) === key,
  );
  if (index === -1) {
    return { watchlist: list, removed: false };
  }
  const entries = [...list.entries.slice(0, index), ...list.entries.slice(index + 1)];
  return { watchlist: { ...list, entries }, removed: true };
}

/** Removes a market row by its row id (`Watchlist::remove_entry`); refuses sections. */
export function removeMarketEntry(list: Watchlist, entryId: EntityId): WatchlistResult<Watchlist> {
  const index = indexOfEntry(list, entryId);
  if (index === -1 || list.entries[index]?.kind !== 'market') {
    return err({ kind: 'not_found' });
  }
  const entries = [...list.entries.slice(0, index), ...list.entries.slice(index + 1)];
  return ok({ ...list, entries });
}

// MARK: Ordering

/**
 * Moves a market or a whole section (header plus its block) to sit before `before`, or to the
 * end when `before` is omitted (`Watchlist::move_entry`). Dropping onto itself, or a section into
 * its own block, changes nothing.
 */
export function moveEntry(
  list: Watchlist,
  entryId: EntityId,
  before?: EntityId,
): WatchlistResult<Watchlist> {
  const from = indexOfEntry(list, entryId);
  if (from === -1) {
    return err({ kind: 'not_found' });
  }
  let target: number | undefined;
  if (before !== undefined) {
    const idx = indexOfEntry(list, before);
    if (idx === -1) {
      return err({ kind: 'not_found' });
    }
    target = idx;
  }
  if (before === entryId) {
    return ok(list);
  }

  const entries = [...list.entries];
  if (entries[from]?.kind === 'section') {
    const rangeEnd = blockEnd(entries, from);
    let destination = target !== undefined ? blockStart(entries, target) : entries.length;
    if ((destination >= from && destination < rangeEnd) || destination === rangeEnd) {
      return ok(list);
    }
    const block = entries.splice(from, rangeEnd - from);
    if (destination > from) {
      destination -= block.length;
    }
    entries.splice(destination, 0, ...block);
  } else {
    const [entry] = entries.splice(from, 1);
    if (entry === undefined) {
      return err({ kind: 'not_found' });
    }
    let destination = entries.length;
    if (before !== undefined) {
      const idx = entries.findIndex((candidate) => candidate.id === before);
      destination = idx !== -1 ? idx : entries.length;
    }
    entries.splice(destination, 0, entry);
  }
  return ok({ ...list, entries });
}

/**
 * Moves several entries together to sit before `before` (or at the end), keeping their relative
 * order (`Watchlist::move_entries`). Nothing moves if any id is unknown.
 */
export function moveEntries(
  list: Watchlist,
  ids: readonly EntityId[],
  before?: EntityId,
): WatchlistResult<Watchlist> {
  if (ids.some((id) => indexOfEntry(list, id) === -1)) {
    return err({ kind: 'not_found' });
  }
  if (before !== undefined && indexOfEntry(list, before) === -1) {
    return err({ kind: 'not_found' });
  }
  if (before !== undefined && ids.includes(before)) {
    return ok(list);
  }
  let current = list;
  for (const id of ids) {
    const moved = moveEntry(current, id, before);
    if (!moved.ok) {
      return moved;
    }
    current = moved.value;
  }
  return ok(current);
}

/**
 * Moves one market to the end of a section's block, or to the end of the root block when
 * `sectionId` is omitted (`Watchlist::move_instrument`).
 */
export function moveMarketToSection(
  list: Watchlist,
  entryId: EntityId,
  sectionId?: EntityId,
): WatchlistResult<Watchlist> {
  const from = indexOfEntry(list, entryId);
  if (from === -1 || list.entries[from]?.kind !== 'market') {
    return err({ kind: 'not_found' });
  }
  if (sectionId !== undefined) {
    const secIdx = indexOfEntry(list, sectionId);
    if (secIdx === -1 || list.entries[secIdx]?.kind !== 'section') {
      return err({ kind: 'not_found' });
    }
  }
  const entries = [...list.entries];
  const [entry] = entries.splice(from, 1);
  if (entry === undefined) {
    return err({ kind: 'not_found' });
  }
  let destination: number;
  if (sectionId !== undefined) {
    const sectionIndex = entries.findIndex((candidate) => candidate.id === sectionId);
    if (sectionIndex === -1) {
      return err({ kind: 'not_found' });
    }
    destination = blockEnd(entries, sectionIndex);
  } else {
    const firstSection = entries.findIndex((candidate) => candidate.kind === 'section');
    destination = firstSection !== -1 ? firstSection : entries.length;
  }
  entries.splice(destination, 0, entry);
  return ok({ ...list, entries });
}

/**
 * Moves several markets to the end of a section's block (or the root block), in the order given
 * (`Watchlist::move_instruments`). Nothing moves if any id is not a market here, or the section
 * does not exist.
 */
export function moveMarketsToSection(
  list: Watchlist,
  ids: readonly EntityId[],
  sectionId?: EntityId,
): WatchlistResult<Watchlist> {
  const allMarkets = ids.every((id) => {
    const idx = indexOfEntry(list, id);
    return idx !== -1 && list.entries[idx]?.kind === 'market';
  });
  if (!allMarkets) {
    return err({ kind: 'not_found' });
  }
  if (sectionId !== undefined) {
    const secIdx = indexOfEntry(list, sectionId);
    if (secIdx === -1 || list.entries[secIdx]?.kind !== 'section') {
      return err({ kind: 'not_found' });
    }
  }
  let current = list;
  for (const id of ids) {
    const moved = moveMarketToSection(current, id, sectionId);
    if (!moved.ok) {
      return moved;
    }
    current = moved.value;
  }
  return ok(current);
}

// MARK: Sections

export function addSection(
  list: Watchlist,
  title: string,
  nextId: IdGenerator,
  before?: EntityId,
): WatchlistResult<{ readonly watchlist: Watchlist; readonly section: WatchlistSection }> {
  const validated = validateWatchlistName(title);
  if (!validated.ok) {
    return validated;
  }
  if (list.entries.length >= MAX_WATCHLIST_ENTRIES) {
    return err({ kind: 'list_full' });
  }
  const section = createWatchlistSection(nextId(), validated.value, false);
  const beforeIdx = before !== undefined ? indexOfEntry(list, before) : -1;
  const destination = beforeIdx !== -1 ? beforeIdx : list.entries.length;
  const entries = [
    ...list.entries.slice(0, destination),
    section,
    ...list.entries.slice(destination),
  ];
  return ok({ watchlist: { ...list, entries }, section });
}

/**
 * The section a caller means by `reference`: its id, or failing that its title (case ignored).
 * A title two sections share is refused rather than guessed (`Watchlist::resolve_section`).
 */
export function resolveSection(list: Watchlist, reference: string): WatchlistResult<EntityId> {
  const trimmed = reference.trim();
  const sections = watchlistSections(list);
  if (sections.some((section) => section.id === trimmed)) {
    return ok(trimmed);
  }
  const needle = trimmed.toLowerCase();
  const matches = sections.filter((section) => section.title.toLowerCase() === needle);
  if (matches.length === 0) {
    return err({ kind: 'not_found' });
  }
  if (matches.length > 1) {
    return err({ kind: 'ambiguous_section', title: trimmed });
  }
  const found = matches[0];
  return found !== undefined ? ok(found.id) : err({ kind: 'not_found' });
}

export function renameSection(
  list: Watchlist,
  sectionId: EntityId,
  title: string,
): WatchlistResult<Watchlist> {
  const validated = validateWatchlistName(title);
  if (!validated.ok) {
    return validated;
  }
  const index = indexOfEntry(list, sectionId);
  const current = list.entries[index];
  if (index === -1 || current?.kind !== 'section') {
    return err({ kind: 'not_found' });
  }
  const updated: WatchlistSection = { ...current, title: validated.value };
  const entries = [...list.entries.slice(0, index), updated, ...list.entries.slice(index + 1)];
  return ok({ ...list, entries });
}

export function setSectionCollapsed(
  list: Watchlist,
  sectionId: EntityId,
  collapsed: boolean,
): WatchlistResult<Watchlist> {
  const index = indexOfEntry(list, sectionId);
  const current = list.entries[index];
  if (index === -1 || current?.kind !== 'section') {
    return err({ kind: 'not_found' });
  }
  const updated: WatchlistSection = { ...current, collapsed };
  const entries = [...list.entries.slice(0, index), updated, ...list.entries.slice(index + 1)];
  return ok({ ...list, entries });
}

/**
 * Removes the section header only; its markets join the section above, or the root
 * (`Watchlist::delete_section`).
 */
export function deleteSection(list: Watchlist, sectionId: EntityId): WatchlistResult<Watchlist> {
  const index = indexOfEntry(list, sectionId);
  if (index === -1 || list.entries[index]?.kind !== 'section') {
    return err({ kind: 'not_found' });
  }
  const entries = [...list.entries.slice(0, index), ...list.entries.slice(index + 1)];
  return ok({ ...list, entries });
}

// MARK: Whole list

/**
 * A copy under new identities throughout, never sharing a row id with the original and never
 * marked as Favorites (`Watchlist::duplicated`).
 */
export function duplicateWatchlist(
  list: Watchlist,
  name: string,
  nextId: IdGenerator,
  nowMs: EpochMs,
): Watchlist {
  return {
    id: nextId(),
    revision: 0,
    name,
    entries: list.entries.map((entry) => ({ ...entry, id: nextId() })),
    display: {
      columns: [...list.display.columns],
      sort: { ...list.display.sort },
      showsDescription: list.display.showsDescription,
      showsChart: list.display.showsChart,
    },
    isFavorites: false,
    createdAt: nowMs,
    updatedAt: nowMs,
  };
}
