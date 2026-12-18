// Ported from DegenView src/model/watchlist/layout.rs (GPL-3.0-only).
// Turns a watchlist plus filter and sort into presentation rows, and turns row drops back into
// stored moves. Pure: never mutates the stored order.
import { type EntityId, type MarketRef, SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import type {
  Watchlist,
  WatchlistFlag,
  WatchlistMarket,
  WatchlistSection,
  WatchlistSortKey,
} from '@md/protocol/watchlist';
import { marketKey } from '../market/instrument/instrument.ts';
import type { QuoteValues } from './quote.ts';
import type { WatchlistSort } from './watchlist.ts';

export type LayoutRow =
  | { readonly kind: 'section'; readonly section: WatchlistSection; readonly count: number }
  | {
      readonly kind: 'market';
      readonly item: WatchlistMarket;
      readonly sectionId: EntityId | undefined;
    }
  | { readonly kind: 'empty_section'; readonly sectionId: EntityId };

export interface WatchlistFilter {
  readonly text: string;
  readonly flag?: WatchlistFlag | undefined;
}

/** Flag lookup by canonical `marketKey(market)`. */
export type FlagLookup = ReadonlyMap<string, WatchlistFlag>;

/** A drop in terms of stored entries: move `ids` in order before `before` (or end when absent). */
export interface ResolvedMove {
  readonly ids: readonly EntityId[];
  readonly before: EntityId | undefined;
}

/** A drop while the visible order is derived (sorted or filtered): markets change section only. */
export interface ResolvedSectionMove {
  readonly ids: readonly EntityId[];
  readonly sectionId: EntityId | undefined;
}

export function layoutRowKey(row: LayoutRow): string {
  switch (row.kind) {
    case 'section':
      return row.section.id;
    case 'market':
      return row.item.id;
    case 'empty_section':
      return `empty-${row.sectionId}`;
  }
}

export function layoutRowEntryId(row: LayoutRow): EntityId | undefined {
  switch (row.kind) {
    case 'section':
      return row.section.id;
    case 'market':
      return row.item.id;
    case 'empty_section':
      return undefined;
  }
}

export function layoutRowOwningSectionId(row: LayoutRow): EntityId | undefined {
  switch (row.kind) {
    case 'market':
      return row.sectionId;
    case 'section':
      return row.section.id;
    case 'empty_section':
      return row.sectionId;
  }
}

export function isFilterActive(filter: WatchlistFilter): boolean {
  return filter.text.trim().length > 0 || filter.flag !== undefined;
}

/** Filtering matches name, label, symbol and provider, ignoring case (`layout::matches`). */
export function matchesWatchlistFilter(
  item: WatchlistMarket,
  filter: WatchlistFilter,
  flags: FlagLookup,
): boolean {
  if (filter.flag !== undefined && flags.get(marketKey(item.market)) !== filter.flag) {
    return false;
  }
  const needle = filter.text.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  const fields = [
    item.name,
    item.label ?? '',
    item.market.symbol,
    SOURCE_DISPLAY_NAMES[item.market.source],
  ];
  return fields.some((field) => field.toLowerCase().includes(needle));
}

function isAsciiDigit(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

/**
 * Case-insensitive natural comparison with digit runs compared as numbers (`"ETH2" < "ETH10"`),
 * ported from `layout::natural_cmp`.
 */
export function naturalCompare(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  let i = 0;
  let j = 0;

  while (true) {
    const x = left[i];
    const y = right[j];
    if (x === undefined && y === undefined) return 0;
    if (x === undefined) return -1;
    if (y === undefined) return 1;

    if (isAsciiDigit(x) && isAsciiDigit(y)) {
      let leftRun = '';
      while (isAsciiDigit(left[i])) {
        leftRun += left[i];
        i += 1;
      }
      let rightRun = '';
      while (isAsciiDigit(right[j])) {
        rightRun += right[j];
        j += 1;
      }
      const l = leftRun.replace(/^0+/, '');
      const r = rightRun.replace(/^0+/, '');
      if (l.length !== r.length) {
        return l.length < r.length ? -1 : 1;
      }
      if (l !== r) {
        return l < r ? -1 : 1;
      }
    } else {
      const order = compareCodePoints(x.toLowerCase(), y.toLowerCase());
      if (order !== 0) {
        return order;
      }
      i += 1;
      j += 1;
    }
  }
}

/** Orders by code point, as Rust compares `char`s; `<` on strings compares UTF-16 code units. */
function compareCodePoints(a: string, b: string): number {
  const left = Array.from(a, (char) => char.codePointAt(0) ?? 0);
  const right = Array.from(b, (char) => char.codePointAt(0) ?? 0);
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference < 0 ? -1 : 1;
    }
  }
  return Math.sign(left.length - right.length);
}

type SortValue =
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'text'; readonly value: string };

/** `f64::total_cmp` for the values a `Quote` holds: finite numbers, `-0` before `0`. */
function totalNumberCompare(a: number, b: number): number {
  if (a < b || (a === b && Object.is(a, -0) && Object.is(b, 0))) {
    return -1;
  }
  if (a > b || (a === b && Object.is(a, 0) && Object.is(b, -0))) {
    return 1;
  }
  return 0;
}

function compareSortValues(a: SortValue, b: SortValue): number {
  if (a.kind === 'number' && b.kind === 'number') {
    return totalNumberCompare(a.value, b.value);
  }
  if (a.kind === 'text' && b.kind === 'text') {
    return naturalCompare(a.value, b.value);
  }
  return a.kind === 'number' ? -1 : 1;
}

function sortValueOf(
  item: WatchlistMarket,
  key: WatchlistSortKey,
  quoteFor: (market: MarketRef) => QuoteValues | undefined,
): SortValue | undefined {
  switch (key) {
    case 'manual':
      return undefined;
    case 'symbol':
      // DegenView sorts by the label, which a prediction market has none of: those sort first.
      return { kind: 'text', value: item.label ?? '' };
    case 'last': {
      const v = quoteFor(item.market)?.last;
      return v !== undefined ? { kind: 'number', value: v } : undefined;
    }
    case 'change': {
      const v = quoteFor(item.market)?.change;
      return v !== undefined ? { kind: 'number', value: v } : undefined;
    }
    case 'change_percent': {
      const v = quoteFor(item.market)?.changePercent;
      return v !== undefined ? { kind: 'number', value: v } : undefined;
    }
    case 'volume': {
      const v = quoteFor(item.market)?.volume24h;
      return v !== undefined ? { kind: 'number', value: v } : undefined;
    }
  }
}

function sortItems(
  items: readonly WatchlistMarket[],
  sort: WatchlistSort,
  quoteFor: (market: MarketRef) => QuoteValues | undefined,
): WatchlistMarket[] {
  const keyed = items.map((item, offset) => ({
    offset,
    item,
    value: sortValueOf(item, sort.key, quoteFor),
  }));
  keyed.sort((lhs, rhs) => {
    if (lhs.value === undefined && rhs.value === undefined) return lhs.offset - rhs.offset;
    if (lhs.value === undefined) return 1;
    if (rhs.value === undefined) return -1;
    const order = compareSortValues(lhs.value, rhs.value);
    if (order === 0) return lhs.offset - rhs.offset;
    return sort.ascending ? order : -order;
  });
  return keyed.map((entry) => entry.item);
}

interface SectionBlock {
  readonly section: WatchlistSection | undefined;
  readonly items: WatchlistMarket[];
}

function blocksOf(list: Watchlist): SectionBlock[] {
  const blocks: SectionBlock[] = [{ section: undefined, items: [] }];
  for (const entry of list.entries) {
    if (entry.kind === 'section') {
      blocks.push({ section: entry, items: [] });
    } else {
      blocks[blocks.length - 1]?.items.push(entry);
    }
  }
  return blocks;
}

/** Builds visible watchlist rows with per-section sorting and filtering (`layout::rows`). */
export function layoutWatchlistRows(
  list: Watchlist,
  filter: WatchlistFilter,
  flags: FlagLookup,
  sort: WatchlistSort,
  quoteFor: (market: MarketRef) => QuoteValues | undefined,
): LayoutRow[] {
  const rows: LayoutRow[] = [];
  const active = isFilterActive(filter);

  for (const block of blocksOf(list)) {
    let items = block.items.filter((item) => matchesWatchlistFilter(item, filter, flags));
    if (sort.key !== 'manual') {
      items = sortItems(items, sort, quoteFor);
    }

    if (block.section === undefined) {
      for (const item of items) {
        rows.push({ kind: 'market', item, sectionId: undefined });
      }
      continue;
    }

    if (active && items.length === 0) {
      continue;
    }

    rows.push({ kind: 'section', section: block.section, count: items.length });
    if (block.section.collapsed) {
      continue;
    }
    if (items.length === 0) {
      rows.push({ kind: 'empty_section', sectionId: block.section.id });
    } else {
      for (const item of items) {
        rows.push({ kind: 'market', item, sectionId: block.section.id });
      }
    }
  }

  return rows;
}

/** Turns a row drag-and-drop into a stored move (`layout::resolve_move`). */
export function resolveRowMove(
  rows: readonly LayoutRow[],
  sources: readonly number[],
  destination: number,
): ResolvedMove | undefined {
  const sortedSources = [...sources].sort((a, b) => a - b);
  const moved: EntityId[] = [];
  for (const index of sortedSources) {
    const row = rows[index];
    const id = row !== undefined ? layoutRowEntryId(row) : undefined;
    if (id !== undefined) {
      moved.push(id);
    }
  }
  if (moved.length === 0) {
    return undefined;
  }
  const movedSet = new Set<EntityId>(moved);

  let before: EntityId | undefined;
  for (let i = destination; i < rows.length; i += 1) {
    const row = rows[i];
    const id = row !== undefined ? layoutRowEntryId(row) : undefined;
    if (id !== undefined && !movedSet.has(id)) {
      before = id;
      break;
    }
  }

  const current: EntityId[] = [];
  for (const row of rows) {
    const id = layoutRowEntryId(row);
    if (id !== undefined) {
      current.push(id);
    }
  }
  const result = current.filter((id) => !movedSet.has(id));
  const insertion = before !== undefined ? result.indexOf(before) : -1;
  result.splice(insertion !== -1 ? insertion : result.length, 0, ...moved);

  const unchanged =
    result.length === current.length && result.every((id, index) => id === current[index]);
  return unchanged ? undefined : { ids: moved, before };
}

/**
 * Turns a row drag-and-drop while sorted or filtered into a section reassignment
 * (`layout::resolve_section_move`).
 */
export function resolveSectionMove(
  rows: readonly LayoutRow[],
  sources: readonly number[],
  destination: number,
): ResolvedSectionMove | undefined {
  const sortedSources = [...sources].sort((a, b) => a - b);
  const moved: { readonly id: EntityId; readonly sectionId: EntityId | undefined }[] = [];
  for (const index of sortedSources) {
    const row = rows[index];
    if (row?.kind === 'market') {
      moved.push({ id: row.item.id, sectionId: row.sectionId });
    }
  }
  if (moved.length === 0) {
    return undefined;
  }
  const above = Math.min(destination, rows.length);
  const aboveRow = above > 0 ? rows[above - 1] : undefined;
  const target = aboveRow !== undefined ? layoutRowOwningSectionId(aboveRow) : undefined;

  const ids = moved.filter((entry) => entry.sectionId !== target).map((entry) => entry.id);
  return ids.length > 0 ? { ids, sectionId: target } : undefined;
}
