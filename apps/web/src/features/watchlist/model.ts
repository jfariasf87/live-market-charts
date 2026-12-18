// Ported from DegenView src/ui/watchlist/sidebar/{mod.rs,content.rs}, src/ui/watchlist/rows.rs,
// src/ui/watchlist/style.rs and src/workspace/grid.rs (GPL-3.0-only).
// The watchlist panel's rules apart from React: which list a panel shows, which row is lit, which
// markets the drawn rows ask quotes for, where a dragged row lands, the line under a row's name,
// the name prompts, how wide the columns are, and which markets the chart's star finds in a list.
import { marketKey } from '@md/core/market/instrument';
import { isPortfolioCardEntry, type LayoutRow } from '@md/core/watchlist';
import { type EntityId, type MarketRef, SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import { isPredictionSource } from '@md/protocol/market';
import type {
  Watchlist,
  WatchlistColumn,
  WatchlistDisplay,
  WatchlistMarket,
} from '@md/protocol/watchlist';
import { en, type Messages } from '../../i18n/en.ts';

// MARK: The list a panel shows

/**
 * The list a panel shows: its pick if it still exists, else Favorites, else the first; and the pick
 * to remember, so a list deleted elsewhere falls back once (`WatchlistSidebarState::resolved`).
 */
export function resolveList(
  lists: readonly Watchlist[],
  picked: EntityId | null,
): { readonly list: Watchlist | undefined; readonly picked: EntityId | null } {
  const list =
    lists.find((candidate) => candidate.id === picked) ??
    lists.find((candidate) => candidate.isFavorites) ??
    lists[0];
  return { list, picked: list?.id ?? null };
}

// MARK: The lit row

/** The row the keyboard acts on, and what it last followed. */
export interface RowSelection {
  readonly entry: EntityId | undefined;
  /** The key of the charted market the highlight last followed. */
  readonly syncedFocus: string | undefined;
  /** The list it last followed it in. */
  readonly syncedList: EntityId | undefined;
}

export const NO_SELECTION: RowSelection = {
  entry: undefined,
  syncedFocus: undefined,
  syncedList: undefined,
};

/**
 * The highlight follows the charted market, but only when that market or the list changes: a
 * click elsewhere stays lit while the chart stays put (`WatchlistSidebarState::sync_selection`).
 */
export function syncSelection(
  selection: RowSelection,
  list: Watchlist,
  charted: MarketRef | undefined,
): RowSelection {
  const key = charted === undefined ? undefined : marketKey(charted);
  if (selection.syncedFocus === key && selection.syncedList === list.id) return selection;
  const row =
    key === undefined
      ? undefined
      : list.entries.find((entry) => entry.kind === 'market' && marketKey(entry.market) === key);
  return { entry: row?.id, syncedFocus: key, syncedList: list.id };
}

/**
 * Keeps the highlight on a row that is drawn: a filter, a collapsed section or another list can
 * hide it, and the keys act on it (`WatchlistSidebarState::reconcile_selection`).
 */
export function reconcileSelection(
  selection: RowSelection,
  rows: readonly LayoutRow[],
): RowSelection {
  if (selection.entry === undefined) return selection;
  const drawn = rows.some((row) => row.kind === 'market' && row.item.id === selection.entry);
  return drawn ? selection : { ...selection, entry: undefined };
}

// MARK: Quotes

/**
 * The markets whose quotes the drawn rows need: nothing for another list, a collapsed section, a
 * filtered-out row or a portfolio card (`WatchlistSidebarState::quote_demand`).
 */
export function quoteDemand(rows: readonly LayoutRow[]): MarketRef[] {
  return rows.flatMap((row) =>
    row.kind === 'market' && !isPortfolioCardEntry(row.item) ? [row.item.market] : [],
  );
}

// MARK: Dragging

/** A drawn row's top and bottom, in the pointer's coordinates. */
export interface RowBounds {
  readonly top: number;
  readonly bottom: number;
}

/**
 * The row boundary the pointer is nearest to: before the first row whose middle is below it, or
 * the end (`content::insertion_index`).
 */
export function insertionIndex(rects: readonly RowBounds[], pointerY: number): number {
  const index = rects.findIndex((rect) => (rect.top + rect.bottom) / 2 > pointerY);
  return index === -1 ? rects.length : index;
}

// MARK: Rows

/** Whether two texts are equal ignoring the case of ASCII letters (`str::eq_ignore_ascii_case`). */
function equalIgnoringAsciiCase(a: string, b: string): boolean {
  const fold = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return fold(a) === fold(b);
}

/**
 * The line under a row's name: the provider ("Binance"). Where the short label says something the
 * name does not (a stock's ticker) it comes first: "AAPL · Alpaca (IEX)" (`rows::subtitle`).
 */
export function subtitle(item: WatchlistMarket): string {
  // A portfolio card's label is the portfolio it covers; there is no provider to name.
  if (isPortfolioCardEntry(item)) return item.label ?? '';
  const source = SOURCE_DISPLAY_NAMES[item.market.source];
  const label = item.label ?? '';
  // A prediction market's label would be the provider's opaque token: only the provider names it.
  if (
    isPredictionSource(item.market.source) ||
    label === '' ||
    equalIgnoringAsciiCase(label, item.name)
  ) {
    return source;
  }
  return `${label} · ${source}`;
}

/** Where left-aligned content starts, from the panel's left edge (`style::LEADING_INSET`). */
export const LEADING_INSET = 8;
/** Where right-aligned content ends, from the panel's right edge (`style::TRAILING_INSET`). */
export const TRAILING_INSET = 12;
/** A row with the line under its name (`style::ROW_HEIGHT_WITH_SUBTITLE`). */
export const ROW_HEIGHT_WITH_SUBTITLE = 46;
/** A row of its name alone (`style::ROW_HEIGHT_COMPACT`). */
export const ROW_HEIGHT_COMPACT = 30;
/** Between the value columns (`style::COLUMN_GAP`). */
export const COLUMN_GAP = 6;
/** What the name keeps when the panel is at its narrowest (`style::MIN_NAME_WIDTH`). */
export const MIN_NAME_WIDTH = 78;

/** A row's height for the list's look (`rows::row_height`). */
export function rowHeight(display: WatchlistDisplay): number {
  return display.showsDescription ? ROW_HEIGHT_WITH_SUBTITLE : ROW_HEIGHT_COMPACT;
}

/** A value column's width (`style::column_width`). */
export function columnWidth(column: WatchlistColumn): number {
  switch (column) {
    case 'last':
      return 76;
    case 'change':
      return 70;
    case 'change_percent':
      return 74;
    case 'volume':
      return 60;
    case 'exchange':
      return 82;
    case 'status':
      return 76;
  }
}

/**
 * The narrowest the panel can be and still show every column and room for a name
 * (`style::minimum_panel_width`). The rows draw no logo and no month's chart, so neither takes
 * room here.
 */
export function minimumPanelWidth(display: WatchlistDisplay): number {
  const values = display.columns.reduce((sum, column) => sum + columnWidth(column) + COLUMN_GAP, 0);
  return LEADING_INSET + MIN_NAME_WIDTH + values + TRAILING_INSET;
}

// MARK: The star

/**
 * The markets of `list`, by `marketKey`, so the star reads "on" for a market however its row was
 * spelled and agrees with what adding to the list refuses (`grid::favorite_keys`).
 */
export function marketKeys(list: Watchlist | undefined): ReadonlySet<string> {
  return new Set(
    (list?.entries ?? []).flatMap((entry) =>
      entry.kind === 'market' ? [marketKey(entry.market)] : [],
    ),
  );
}

// MARK: Name prompts

/** What a name prompt names (`PromptKind`). */
export type PromptKind =
  | { readonly kind: 'new_list' }
  /** "New Watchlist…" from a row's Add to Watchlist: the new list starts with that market. */
  | { readonly kind: 'new_list_with'; readonly item: WatchlistMarket }
  | { readonly kind: 'rename_list'; readonly list: EntityId }
  | { readonly kind: 'copy_list'; readonly list: EntityId }
  | { readonly kind: 'new_section'; readonly list: EntityId }
  | { readonly kind: 'rename_section'; readonly list: EntityId; readonly section: EntityId };

/** A prompt open with its text. */
export interface Prompt {
  readonly kind: PromptKind;
  readonly text: string;
}

/** The prompt's title (`PromptKind::title`). */
export function promptTitle(kind: PromptKind, m: Messages = en): string {
  switch (kind.kind) {
    case 'new_list':
    case 'new_list_with':
      return m.watchlist.prompts.titles.newList;
    case 'rename_list':
      return m.watchlist.prompts.titles.renameList;
    case 'copy_list':
      return m.watchlist.prompts.titles.copyList;
    case 'new_section':
      return m.watchlist.prompts.titles.newSection;
    case 'rename_section':
      return m.watchlist.prompts.titles.renameSection;
  }
}

/** The line under the title (`PromptKind::message`). */
export function promptMessage(kind: PromptKind, m: Messages = en): string {
  switch (kind.kind) {
    case 'new_list':
      return m.watchlist.prompts.messages.newList;
    case 'new_list_with':
      return m.watchlist.prompts.messages.newListWith(kind.item.name);
    case 'rename_list':
    case 'rename_section':
      return m.watchlist.prompts.messages.rename;
    case 'copy_list':
      return m.watchlist.prompts.messages.copyList;
    case 'new_section':
      return m.watchlist.prompts.messages.newSection;
  }
}

/** The confirming button's words (`PromptKind::confirm`). */
export function promptConfirm(kind: PromptKind, m: Messages = en): string {
  switch (kind.kind) {
    case 'new_list':
    case 'new_list_with':
    case 'new_section':
      return m.watchlist.prompts.confirm.create;
    case 'rename_list':
    case 'rename_section':
      return m.watchlist.prompts.confirm.rename;
    case 'copy_list':
      return m.watchlist.prompts.confirm.copy;
  }
}

/** The prompt for a new list that starts with `item`, empty (`prompt_new_list_with`). */
export function promptNewListWith(item: WatchlistMarket): Prompt {
  return { kind: { kind: 'new_list_with', item }, text: '' };
}

// MARK: Moving to a section

/**
 * The entry a market moves before to end up last in `section`'s block, or at the end of the
 * markets before any section when `section` is absent: the next section, or nothing at the end of
 * the list. `POST …/reorder` with it is DegenView's `Watchlist::move_instruments`.
 */
export function sectionEnd(list: Watchlist, section: EntityId | undefined): EntityId | undefined {
  const from = section === undefined ? -1 : list.entries.findIndex((entry) => entry.id === section);
  return list.entries.slice(from + 1).find((entry) => entry.kind === 'section')?.id;
}
