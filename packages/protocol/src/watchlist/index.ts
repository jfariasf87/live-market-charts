// Ported from DegenView src/model/watchlist/{mod.rs,text.rs} (GPL-3.0-only).
// Watchlists: named, ordered lists of markets and section dividers, with DegenView's limits, the
// `SLUG:SYMBOL` text exchange, and the flags that mark markets across every list. Identity (`BTC` and `BTCUSDT` are one Binance market),
// name normalisation and the text parser live in @md/core.
import { z } from 'zod';
import { EntityId, EpochMs, MarketRef, Revision } from '../base/index.ts';
import {
  hasControlCharacter,
  IdParams,
  isDistinct,
  RevisionField,
  RevisionQuery,
  TextFile,
} from '../rest/conventions.ts';
import { defineRoutes } from '../route/index.ts';

/** The most markets and sections one list holds (`MAX_ENTRIES_PER_LIST`). */
export const MAX_WATCHLIST_ENTRIES = 5_000;
/** The most characters in a list or section name, and in an imported title (`MAX_NAME_CHARS`). */
export const MAX_WATCHLIST_NAME_CHARS = 200;
/** The most lists (`MAX_LISTS`). */
export const MAX_WATCHLISTS = 200;
/** The most text one import reads, in bytes of UTF-8 (`text::MAX_IMPORT_BYTES`); the rest is reported as not read. */
export const MAX_IMPORT_BYTES = 1 << 20;
/** The most lines (or comma-separated items) one import reads (`text::MAX_IMPORT_LINES`). */
export const MAX_IMPORT_LINES = 10_000;
/** The skipped lines a report lists; the rest are only counted (`text::MAX_SKIPPED_SHOWN`). */
export const MAX_SKIPPED_SHOWN = 200;
/** The longest note on a row. */
export const MAX_NOTE_CHARS = 1_000;

/**
 * A list or section name as stored: trimmed, 1 to `MAX_WATCHLIST_NAME_CHARS` characters, no control
 * characters. A client collapses pasted runs of whitespace first, as DegenView's
 * `Watchlist::validated` does.
 */
export const WatchlistName = z
  .string()
  .trim()
  .min(1, "A name can't be empty.")
  // Characters as DegenView counts them (`chars().count()`: code points), not UTF-16 units, so a
  // name of emoji gets the same room as on the desktop app.
  .refine(
    (name) => [...name].length <= MAX_WATCHLIST_NAME_CHARS,
    `A name can be at most ${MAX_WATCHLIST_NAME_CHARS} characters.`,
  )
  .refine((name) => !hasControlCharacter(name), "A name can't contain control characters.");

/** A colour mark on a market (DegenView's `WatchlistFlag`). */
export const WatchlistFlag = z.enum(['red', 'orange', 'yellow', 'green', 'blue', 'purple']);
export type WatchlistFlag = z.infer<typeof WatchlistFlag>;

const Note = z.string().trim().min(1).max(MAX_NOTE_CHARS);

/**
 * One market in a list (DegenView's `WatchlistInstrument`). It carries what finds the market again
 * and labels it before a quote arrives; prices are never stored.
 */
export const WatchlistMarket = z.object({
  kind: z.literal('market'),
  /** The row's own id, so moving, selecting and removing never depend on positions. */
  id: EntityId,
  market: MarketRef,
  /** The title shown first: "Bitcoin", "BTCUSDT", a prediction market's question. */
  name: z.string().trim().min(1).max(500),
  /** The short secondary label: "BTC". Absent for a prediction market, whose symbol is an opaque id. */
  label: z.string().trim().min(1).max(200).optional(),
  /** The provider's artwork for the market (prediction events in particular). */
  imageUrl: z.httpUrl().max(2048).optional(),
  /** The user's note on the row. A row's flag is its market's, in `MarketFlags`. */
  note: Note.optional(),
});
export type WatchlistMarket = z.infer<typeof WatchlistMarket>;

/** A labelled divider: the markets after it, up to the next section, belong to it. */
export const WatchlistSection = z.object({
  kind: z.literal('section'),
  id: EntityId,
  title: WatchlistName,
  collapsed: z.boolean(),
});
export type WatchlistSection = z.infer<typeof WatchlistSection>;

/** One row of a list's flat, ordered entries. */
export const WatchlistEntry = z.discriminatedUnion('kind', [WatchlistMarket, WatchlistSection]);
export type WatchlistEntry = z.infer<typeof WatchlistEntry>;

/** A column the list can show beside the symbol, which always shows (`WatchlistColumn`). */
export const WatchlistColumn = z.enum([
  'last',
  'change',
  'change_percent',
  'volume',
  'exchange',
  'status',
]);
export type WatchlistColumn = z.infer<typeof WatchlistColumn>;

/** What orders the markets inside each section; `manual` is the stored order (`WatchlistSortKey`). */
export const WatchlistSortKey = z.enum([
  'manual',
  'symbol',
  'last',
  'change',
  'change_percent',
  'volume',
]);
export type WatchlistSortKey = z.infer<typeof WatchlistSortKey>;

/**
 * How one list looks (DegenView's `WatchlistDisplaySettings`). Sorting never rewrites the manual
 * order. Defaults: `WATCHLIST_DISPLAY_DEFAULTS`.
 */
export const WatchlistDisplay = z.object({
  /** In the canonical order of `WatchlistColumn`. */
  columns: z.array(WatchlistColumn).refine(isDistinct, 'a column is listed twice'),
  sort: z.object({ key: WatchlistSortKey, ascending: z.boolean() }),
  /** Whether rows show their name under the symbol. */
  showsDescription: z.boolean(),
  /** Whether rows draw the last month of daily closes. */
  showsChart: z.boolean(),
});
export type WatchlistDisplay = z.infer<typeof WatchlistDisplay>;

/** How a new list looks. */
export const WATCHLIST_DISPLAY_DEFAULTS: Readonly<WatchlistDisplay> = {
  columns: ['last', 'change_percent'],
  sort: { key: 'manual', ascending: true },
  showsDescription: true,
  showsChart: true,
};

const Entries = z
  .array(WatchlistEntry)
  .max(MAX_WATCHLIST_ENTRIES)
  .superRefine((entries, ctx) => {
    if (!isDistinct(entries.map((entry) => entry.id))) {
      ctx.addIssue({ code: 'custom', message: 'a row id is used twice' });
    }
    const markets = entries.flatMap((entry) =>
      entry.kind === 'market' ? [`${entry.market.source}\u0000${entry.market.symbol}`] : [],
    );
    if (!isDistinct(markets)) {
      ctx.addIssue({ code: 'custom', message: 'a market is in the list twice' });
    }
  });

/** A stored list (DegenView's `Watchlist`). */
export const Watchlist = z.object({
  id: EntityId,
  revision: Revision,
  name: WatchlistName,
  /** Rows in order. Repeated markets are refused; aliases of one market are `@md/core`'s to catch. */
  entries: Entries,
  display: WatchlistDisplay,
  /** The list the chart's star adds to. Exactly one list is it; it can be renamed, not deleted. */
  isFavorites: z.boolean(),
  createdAt: EpochMs,
  /** The last edit of its rows or names; display changes do not count (`Watchlist::touch`). */
  updatedAt: EpochMs,
});
export type Watchlist = z.infer<typeof Watchlist>;

/** Every list, in the order they were made. The server makes Favorites before any other. */
export const WatchlistList = z.object({
  watchlists: z
    .array(Watchlist)
    .max(MAX_WATCHLISTS)
    .refine(
      (lists) => lists.filter((list) => list.isFavorites).length === 1,
      'exactly one list is Favorites',
    ),
});
export type WatchlistList = z.infer<typeof WatchlistList>;

/** The body of `POST /watchlists`. Fails with `too_many_watchlists`. */
export const WatchlistCreate = z.object({ name: WatchlistName });
export type WatchlistCreate = z.infer<typeof WatchlistCreate>;

/** The body of `PATCH /watchlists/:id`: a new name or look, or both. */
export const WatchlistUpdate = z
  .object({
    ...RevisionField,
    name: WatchlistName.optional(),
    display: WatchlistDisplay.optional(),
  })
  .refine(
    (update) => update.name !== undefined || update.display !== undefined,
    'nothing to change',
  );
export type WatchlistUpdate = z.infer<typeof WatchlistUpdate>;

/** The body of `POST /watchlists/:id/duplicate`: the copy's name. Its rows get new ids. */
export const WatchlistDuplicate = z.object({ name: WatchlistName });
export type WatchlistDuplicate = z.infer<typeof WatchlistDuplicate>;

/**
 * The body of `POST /watchlists/:id/entries`: a market or a section, placed before the entry
 * `before`, or at the end when absent. Fails with `watchlist_duplicate_market` or `watchlist_full`.
 */
export const WatchlistEntryAdd = z.object({
  ...RevisionField,
  entry: z.discriminatedUnion('kind', [
    WatchlistMarket.omit({ id: true }),
    WatchlistSection.omit({ id: true, collapsed: true }),
  ]),
  before: EntityId.optional(),
});
export type WatchlistEntryAdd = z.infer<typeof WatchlistEntryAdd>;

/**
 * The body of `PATCH /watchlists/:id/entries/:entryId`, for the kind of entry it names. A value sets
 * a field; `null` clears a note.
 */
export const WatchlistEntryUpdate = z.object({
  ...RevisionField,
  change: z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('market'),
        name: WatchlistMarket.shape.name.optional(),
        note: Note.nullable().optional(),
      })
      .refine(
        (change) => change.name !== undefined || change.note !== undefined,
        'nothing to change',
      ),
    z
      .object({
        kind: z.literal('section'),
        title: WatchlistName.optional(),
        collapsed: z.boolean().optional(),
      })
      .refine(
        (change) => change.title !== undefined || change.collapsed !== undefined,
        'nothing to change',
      ),
  ]),
});
export type WatchlistEntryUpdate = z.infer<typeof WatchlistEntryUpdate>;

/** Path parameters of a route on one entry of a list. */
export const WatchlistEntryParams = z.object({ id: EntityId, entryId: EntityId });
export type WatchlistEntryParams = z.infer<typeof WatchlistEntryParams>;

/**
 * The body of `POST /watchlists/:id/reorder` (DegenView's `Watchlist::move_entries`): the entries
 * move together, keeping their relative order, to sit before `before`, or at the end when absent. A
 * section moves with its block; nothing moves when an id is unknown.
 */
export const WatchlistReorder = z.object({
  ...RevisionField,
  entryIds: z
    .array(EntityId)
    .min(1)
    .max(MAX_WATCHLIST_ENTRIES)
    .refine(isDistinct, 'an id is named twice'),
  before: EntityId.optional(),
});
export type WatchlistReorder = z.infer<typeof WatchlistReorder>;

/**
 * The body of `POST /watchlists/:id/import`: text in the exchange format, one entry per line,
 * `SLUG:SYMBOL` (the slugs of `SOURCE_SLUGS`), `###Title` for a section, `SLUG:ID|Title` for a
 * prediction market; or one line of comma-separated entries, as TradingView exports. The server
 * reads at most `MAX_IMPORT_BYTES` and `MAX_IMPORT_LINES` of it; a client trims a paste to this
 * schema's length first.
 */
export const WatchlistImport = z.object({
  ...RevisionField,
  text: z.string().min(1).max(MAX_IMPORT_BYTES),
});
export type WatchlistImport = z.infer<typeof WatchlistImport>;

/** A line an import left out (DegenView's `text::Skipped`). */
export const SkippedLine = z.object({
  /** 1-based line, or comma-separated item, of the text. */
  line: z.number().int().min(1),
  text: z.string().max(1_000),
  /** Why, for the user: "KUCOIN isn't supported". */
  reason: z.string().min(1).max(500),
});
export type SkippedLine = z.infer<typeof SkippedLine>;

/** What an import did, so nothing is dropped silently (DegenView's `text::ImportReport`). */
export const ImportReport = z.object({
  added: z.number().int().min(0),
  /** Markets already in the list. */
  duplicates: z.number().int().min(0),
  sectionsAdded: z.number().int().min(0),
  skipped: z.array(SkippedLine).max(MAX_SKIPPED_SHOWN),
  /** Lines skipped beyond the `skipped` listed. */
  skippedNotShown: z.number().int().min(0),
  /** Some of the text was not imported: it was too long, or the list filled up. */
  truncated: z.boolean(),
});
export type ImportReport = z.infer<typeof ImportReport>;

/** The response of an import: the list as it now is, and the report. */
export const WatchlistImportResult = z.object({ watchlist: Watchlist, report: ImportReport });
export type WatchlistImportResult = z.infer<typeof WatchlistImportResult>;

// MARK: Flags

/**
 * The most flagged markets. DegenView sets no number; this bounds the document at twice the rows
 * one list holds.
 */
export const MAX_MARKET_FLAGS = 2 * MAX_WATCHLIST_ENTRIES;

/** One market's flag. */
export const MarketFlag = z.object({ market: MarketRef, color: WatchlistFlag });
export type MarketFlag = z.infer<typeof MarketFlag>;

/**
 * The flags of every market (DegenView's `watchlist.flags`): a flag belongs to the market, not to a
 * list, so it shows on the market's row in every list. A market without an entry has no flag. One
 * entry per market: aliases of one market (`BTC` and `BTCUSDT` on Binance) are `@md/core`'s to
 * merge, under the key `InstrumentId::key` gives, before the server stores them.
 */
export const MarketFlags = z.object({
  revision: Revision,
  flags: z
    .array(MarketFlag)
    .max(MAX_MARKET_FLAGS)
    .refine(
      (flags) => isDistinct(flags.map(({ market }) => `${market.source}\u0000${market.symbol}`)),
      'a market is flagged twice',
    ),
});
export type MarketFlags = z.infer<typeof MarketFlags>;

export const routes = defineRoutes({
  list: { method: 'GET', path: '/watchlists', response: WatchlistList },
  create: { method: 'POST', path: '/watchlists', body: WatchlistCreate, response: Watchlist },
  get: { method: 'GET', path: '/watchlists/:id', params: IdParams, response: Watchlist },
  update: {
    method: 'PATCH',
    path: '/watchlists/:id',
    params: IdParams,
    body: WatchlistUpdate,
    response: Watchlist,
  },
  /** Fails with `favorites_not_deletable` for the Favorites list. */
  remove: {
    method: 'DELETE',
    path: '/watchlists/:id',
    params: IdParams,
    query: RevisionQuery,
    response: null,
  },
  duplicate: {
    method: 'POST',
    path: '/watchlists/:id/duplicate',
    params: IdParams,
    body: WatchlistDuplicate,
    response: Watchlist,
  },
  addEntry: {
    method: 'POST',
    path: '/watchlists/:id/entries',
    params: IdParams,
    body: WatchlistEntryAdd,
    response: Watchlist,
  },
  updateEntry: {
    method: 'PATCH',
    path: '/watchlists/:id/entries/:entryId',
    params: WatchlistEntryParams,
    body: WatchlistEntryUpdate,
    response: Watchlist,
  },
  /** Removes a row. Removing a section removes its header only: its markets join the section above. */
  removeEntry: {
    method: 'DELETE',
    path: '/watchlists/:id/entries/:entryId',
    params: WatchlistEntryParams,
    query: RevisionQuery,
    response: Watchlist,
  },
  reorder: {
    method: 'POST',
    path: '/watchlists/:id/reorder',
    params: IdParams,
    body: WatchlistReorder,
    response: Watchlist,
  },
  /** Adds what the text names to the list. */
  importText: {
    method: 'POST',
    path: '/watchlists/:id/import',
    params: IdParams,
    body: WatchlistImport,
    response: WatchlistImportResult,
  },
  /** The list as text, and a file name for it (DegenView's `text::export` and `export_file_name`). */
  exportText: {
    method: 'GET',
    path: '/watchlists/:id/export',
    params: IdParams,
    response: TextFile,
  },
  /** Every market's flag. Under its own path, since `/watchlists/flags` would read as a list id. */
  flags: { method: 'GET', path: '/watchlist-flags', response: MarketFlags },
  /**
   * Flags a market, replacing its colour if it had one (DegenView's `set_flag`). A keyed write: it
   * names one market and cannot undo another's flag, so it sends no revision.
   */
  setFlag: { method: 'PUT', path: '/watchlist-flags', body: MarketFlag, response: MarketFlags },
  /** Clears the flag of the market in the query; a market without one is left as it is. */
  clearFlag: {
    method: 'DELETE',
    path: '/watchlist-flags',
    query: MarketRef,
    response: MarketFlags,
  },
});
