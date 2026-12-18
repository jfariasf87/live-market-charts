// Ported from DegenView src/model/watchlist/text.rs (GPL-3.0-only).
// Plain-text watchlist exchange: `SLUG:SYMBOL` lines, `###Title` sections, `SLUG:ID|Title` for
// prediction markets, and single-line comma-separated TradingView exports.
import {
  type MarketRef,
  SOURCE_DISPLAY_NAMES,
  SOURCE_SLUGS,
  type SourceId,
} from '@md/protocol/base';
import { isPredictionSource } from '@md/protocol/market';
import {
  type ImportReport,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_LINES,
  MAX_SKIPPED_SHOWN,
  MAX_WATCHLIST_NAME_CHARS,
  type SkippedLine,
  type Watchlist,
  type WatchlistEntryAdd,
  type WatchlistMarket,
} from '@md/protocol/watchlist';
import { apiSymbol, marketKey, marketRef } from '../market/instrument/instrument.ts';
import { splitOnce } from '../market/instrument/source.ts';
import { parseVenueQuery } from '../market/instrument/venue.ts';
import { ok, type WatchlistResult } from './errors.ts';
import {
  addMarketChecked,
  addSection,
  CONTROL_CHAR,
  collapseWhitespace,
  type IdGenerator,
  isPortfolioCardEntry,
  sanitizeWatchlistName,
  watchlistMarkets,
  watchlistSections,
} from './watchlist.ts';

/** A row the text names, as `POST /watchlists/:id/entries` would add it (no row id yet). */
export type ParsedWatchlistRow = WatchlistEntryAdd['entry'];

/** A market row the text names. */
export type ParsedWatchlistMarket = Extract<ParsedWatchlistRow, { kind: 'market' }>;

/** What `parseWatchlistText` read (`text::Parsed`). */
export interface ParsedWatchlistText {
  readonly rows: readonly ParsedWatchlistRow[];
  /** Every line left out, in order; `importWatchlistText` lists the first `MAX_SKIPPED_SHOWN`. */
  readonly skipped: readonly SkippedLine[];
  /** The text was longer than `MAX_IMPORT_BYTES` or `MAX_IMPORT_LINES`; the rest was left unread. */
  readonly truncated: boolean;
}

/** The longest symbol a caller may name; real ones (a DEX address) are well under this. */
const MAX_SYMBOL_LEN = 128;

/** The longest symbol a `MarketRef` holds. */
const MAX_STORED_SYMBOL_CHARS = 200;

/** The most characters of an unknown venue prefix a reason repeats, so it fits `SkippedLine`. */
const MAX_PREFIX_SHOWN = 50;

const EXPORT_UNSAFE_FILE_CHARS = /[/\\:*?"<>|]/;

/** Truncates `text` to at most `maxBytes` UTF-8 bytes without splitting a Unicode scalar value. */
function truncateUtf8(
  text: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean } {
  let bytes = 0;
  let index = 0;
  while (index < text.length) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) {
      break;
    }
    const charBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes + charBytes > maxBytes) {
      return { text: text.slice(0, index), truncated: true };
    }
    bytes += charBytes;
    index += codePoint > 0xffff ? 2 : 1;
  }
  return { text, truncated: false };
}

/** Matches Rust's `str::lines()` (splits on `\n` or `\r\n`, omitting a single trailing newline). */
function splitRustLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function takeChars(text: string, maxChars: number): string {
  return Array.from(text).slice(0, maxChars).join('');
}

function capitalized(word: string): string {
  const chars = Array.from(word);
  const first = chars[0];
  if (first === undefined) {
    return '';
  }
  return first.toUpperCase() + chars.slice(1).join('');
}

// MARK: Report summary

/** Human-readable summary of an import report (`ImportReport::summary`). */
export function formatImportReportSummary(report: ImportReport): string {
  const plural = (count: number) => (count === 1 ? '' : 's');
  const parts = [`Added ${report.added} symbol${plural(report.added)}`];
  if (report.sectionsAdded > 0) {
    parts.push(`${report.sectionsAdded} section${plural(report.sectionsAdded)}`);
  }
  if (report.duplicates > 0) {
    parts.push(`${report.duplicates} already in the list`);
  }
  const skipped = report.skipped.length + report.skippedNotShown;
  if (skipped > 0) {
    parts.push(`${skipped} skipped`);
  }
  if (report.truncated) {
    parts.push('stopped early: too much to import');
  }
  return parts.join(', ');
}

// MARK: Export

/**
 * A safe file name to suggest for exporting the list `name`: path separators, drive colons and
 * control characters become spaces (`text::export_file_name`).
 */
export function exportFileName(name: string): string {
  const spaced = Array.from(name, (char) =>
    CONTROL_CHAR.test(char) || EXPORT_UNSAFE_FILE_CHARS.test(char) ? ' ' : char,
  ).join('');
  // Collapsed, the text has no whitespace at its ends, so once the leading dots go only a space
  // can be left in front.
  const cleaned = collapseWhitespace(spaced).replace(/^\.+/, '').replace(/^ /, '');
  const stem = takeChars(cleaned, 100);
  return stem.length === 0 ? 'Watchlist.txt' : `${stem}.txt`;
}

function lineForMarket(item: WatchlistMarket): string {
  const qualified = `${SOURCE_SLUGS[item.market.source]}:${item.market.symbol}`;
  if (isPredictionSource(item.market.source)) {
    const title = item.name.replace(/\n/g, ' ');
    return `${qualified}|${title}`;
  }
  return qualified;
}

/** Formats a watchlist into the `SLUG:SYMBOL` / `###Title` exchange text (`text::export`). */
export function formatWatchlistText(list: Watchlist): string {
  return list.entries
    .filter((entry) => !isPortfolioCardEntry(entry))
    .map((entry) => (entry.kind === 'section' ? `###${entry.title}` : lineForMarket(entry)))
    .join('\n');
}

// MARK: Import & validation

type TokenParseResult =
  | { readonly ok: true; readonly row: ParsedWatchlistMarket }
  | { readonly ok: false; readonly reason: string };

function makeMarketRow(
  source: SourceId,
  symbol: string,
  name: string,
  label?: string,
): ParsedWatchlistMarket {
  return {
    kind: 'market',
    market: marketRef(source, symbol),
    name,
    ...(label !== undefined && label.length > 0 ? { label } : {}),
  };
}

function parseStock(symbol: string): TokenParseResult {
  const upper = symbol.toUpperCase();
  // 1-5 letters, optionally followed by `.` or `-` and one letter (`BRK.B`).
  const dotIndex = upper.indexOf('.');
  const dashIndex = upper.indexOf('-');
  let splitIndex = -1;
  if (dotIndex !== -1 && dashIndex !== -1) {
    splitIndex = Math.min(dotIndex, dashIndex);
  } else if (dotIndex !== -1) {
    splitIndex = dotIndex;
  } else if (dashIndex !== -1) {
    splitIndex = dashIndex;
  }

  const head = splitIndex === -1 ? upper : upper.slice(0, splitIndex);
  const shareClass = splitIndex === -1 ? undefined : upper.slice(splitIndex + 1);
  const valid =
    /^[A-Z]{1,5}$/.test(head) && (shareClass === undefined || /^[A-Z]$/.test(shareClass));
  if (!valid) {
    return { ok: false, reason: 'Not a US stock ticker' };
  }
  return { ok: true, row: makeMarketRow('alpaca', upper, upper, upper) };
}

function parseMarketToken(token: string): TokenParseResult {
  const venue = parseVenueQuery(token);
  if (!venue) {
    return { ok: false, reason: 'Missing exchange prefix, expected SOURCE:SYMBOL' };
  }

  let rest = venue.symbol;
  let title: string | undefined;
  const pipe = splitOnce(rest, '|');
  if (pipe) {
    const candidate = sanitizeWatchlistName(pipe[1]);
    title = candidate.length > 0 ? candidate : undefined;
    rest = pipe[0].trim();
  }
  if (rest.length === 0) {
    return { ok: false, reason: 'Missing symbol' };
  }

  const { source, prefix } = venue;
  if (!source) {
    // The prefix is whatever came before the colon, so a pasted paragraph is cut short.
    const shown = takeChars(prefix, MAX_PREFIX_SHOWN);
    return {
      ok: false,
      reason: `Unsupported exchange ${shown}${shown.length < prefix.length ? '…' : ''}`,
    };
  }
  const parsed = marketForSource(source, rest, title);
  // DegenView bounds no symbol here; a `MarketRef` holds at most 200 characters.
  if (parsed.ok && parsed.row.market.symbol.length > MAX_STORED_SYMBOL_CHARS) {
    return { ok: false, reason: 'Symbol is too long' };
  }
  return parsed;
}

/** The row `rest` names on `source`, by that provider's spelling rules (`text::instrument_from`). */
function marketForSource(
  source: SourceId,
  rest: string,
  title: string | undefined,
): TokenParseResult {
  switch (source) {
    case 'binance':
    case 'bybit':
    case 'mexc': {
      const symbol = rest.toUpperCase();
      if (symbol.length < 3 || symbol.length > 20 || !/^[A-Z0-9]+$/.test(symbol)) {
        return {
          ok: false,
          reason: `Not a ${SOURCE_DISPLAY_NAMES[source]} spot symbol (perpetuals and futures aren't supported)`,
        };
      }
      return { ok: true, row: makeMarketRow(source, symbol, symbol, symbol) };
    }
    case 'binance_futures':
    case 'bybit_perp': {
      const symbol = rest.toUpperCase();
      if (symbol.length < 3 || symbol.length > 24 || !/^[A-Z0-9]+$/.test(symbol)) {
        return {
          ok: false,
          reason: `Not a ${SOURCE_DISPLAY_NAMES[source]} perpetual symbol`,
        };
      }
      return { ok: true, row: makeMarketRow(source, symbol, symbol, symbol) };
    }
    case 'hyperliquid': {
      const symbol = apiSymbol({ source, symbol: rest });
      if (!/^(?:[a-z0-9_-]+:)?[A-Z0-9]+$/.test(symbol)) {
        return { ok: false, reason: 'Not a Hyperliquid symbol' };
      }
      return { ok: true, row: makeMarketRow(source, symbol, symbol, symbol) };
    }
    case 'frankfurter': {
      const parts = splitOnce(rest.toUpperCase(), '/');
      const valid =
        parts !== undefined && /^[A-Z]{3}$/.test(parts[0]) && /^[A-Z]{3}$/.test(parts[1]);
      if (!valid) {
        return { ok: false, reason: 'Frankfurter rates are written BASE/QUOTE, like EUR/USD' };
      }
      const symbol = `${parts[0]}/${parts[1]}`;
      return { ok: true, row: makeMarketRow(source, symbol, symbol, symbol) };
    }
    case 'coinbase':
    case 'okx': {
      const symbol = rest.toUpperCase();
      const parts = splitOnce(symbol, '-');
      const valid =
        parts !== undefined && /^[A-Z0-9]+$/.test(parts[0]) && /^[A-Z0-9]+$/.test(parts[1]);
      if (!valid) {
        return {
          ok: false,
          reason:
            source === 'okx'
              ? 'OKX spot markets are written BASE-QUOTE, like BTC-USDT'
              : 'Coinbase products are written BASE-QUOTE, like BTC-USD',
        };
      }
      return {
        ok: true,
        row: makeMarketRow(source, symbol, symbol.replace('-', '/'), symbol),
      };
    }
    case 'gate': {
      const symbol = rest.toUpperCase();
      const parts = splitOnce(symbol, '_');
      const valid =
        parts !== undefined && /^[A-Z0-9]+$/.test(parts[0]) && /^[A-Z0-9]+$/.test(parts[1]);
      if (!valid) {
        return { ok: false, reason: 'Gate.io markets are written BASE_QUOTE, like BTC_USDT' };
      }
      return {
        ok: true,
        row: makeMarketRow(source, symbol, symbol.replace('_', '/'), symbol),
      };
    }
    case 'kraken': {
      const parts = splitOnce(rest, '/');
      const valid =
        parts !== undefined && /^[A-Za-z0-9]+$/.test(parts[0]) && /^[A-Za-z0-9]+$/.test(parts[1]);
      if (!valid) {
        return { ok: false, reason: 'Kraken markets are written BASE/QUOTE, like BTC/USD' };
      }
      const symbol = apiSymbol({ source, symbol: rest });
      return { ok: true, row: makeMarketRow(source, symbol, symbol, symbol) };
    }
    case 'alpaca':
      return parseStock(rest);
    case 'coin_gecko': {
      const id = rest.toLowerCase();
      const name = id
        .split('-')
        .filter((word) => word.length > 0)
        .map(capitalized)
        .join(' ');
      return {
        ok: true,
        row: makeMarketRow(source, id, name.length > 0 ? name : id, id.toUpperCase()),
      };
    }
    case 'dex_screener': {
      // `chain/address`: the address alone is the identity; the chain is looked up.
      const parts = splitOnce(rest, '/');
      const address =
        parts !== undefined &&
        parts[0].length > 0 &&
        parts[1].length > 0 &&
        /^[a-z0-9_-]+$/.test(parts[0])
          ? parts[1]
          : rest;
      return { ok: true, row: makeMarketRow(source, address, address, address) };
    }
    case 'polymarket':
    case 'kalshi': {
      if (title === undefined) {
        return {
          ok: false,
          reason: 'Prediction markets need a title after |; add them from search instead',
        };
      }
      return { ok: true, row: makeMarketRow(source, rest, title) };
    }
    case 'coin_market_cap':
      return { ok: false, reason: "CoinMarketCap index charts aren't markets" };
  }
}

/**
 * Parses `SLUG:SYMBOL` / `###Title` text (or a single comma-separated TradingView line) into rows
 * and per-line skipped reports (`text::parse`).
 */
export function parseWatchlistText(input: string): ParsedWatchlistText {
  const { text, truncated: bytesTruncated } = truncateUtf8(input, MAX_IMPORT_BYTES);
  let truncated = bytesTruncated;

  const lines = splitRustLines(text);
  // One non-empty line holding commas is a comma-separated list; otherwise one item per line.
  let nonEmptyCount = 0;
  for (const line of lines) {
    if (line.trim().length > 0) {
      nonEmptyCount += 1;
      if (nonEmptyCount >= 2) break;
    }
  }
  const commaList = text.includes(',') && nonEmptyCount === 1;
  const tokens = commaList ? text.split(',') : lines;

  const rows: ParsedWatchlistRow[] = [];
  const skipped: SkippedLine[] = [];

  for (let offset = 0; offset < tokens.length; offset += 1) {
    if (offset >= MAX_IMPORT_LINES) {
      truncated = true;
      break;
    }
    const raw = tokens[offset];
    if (raw === undefined) {
      continue;
    }
    const token = raw.trim();
    if (token.length === 0) {
      continue;
    }
    if (token.startsWith('###')) {
      const title = sanitizeWatchlistName(token.slice(3));
      rows.push({ kind: 'section', title: title.length === 0 ? 'Section' : title });
      continue;
    }
    const parsed = parseMarketToken(token);
    if (parsed.ok) {
      rows.push(parsed.row);
    } else {
      skipped.push({
        line: offset + 1,
        text: takeChars(token, MAX_WATCHLIST_NAME_CHARS),
        reason: parsed.reason,
      });
    }
  }

  return { rows, skipped, truncated };
}

/**
 * Checks that `symbol` is shaped like a market on `source` and returns the row an import would
 * create (`text::market_item`).
 */
export function marketEntryFromSymbol(
  source: SourceId,
  symbol: string,
):
  | { readonly ok: true; readonly row: ParsedWatchlistMarket }
  | { readonly ok: false; readonly reason: string } {
  const trimmed = symbol.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: 'Missing symbol' };
  }
  if (
    Array.from(trimmed).length > MAX_SYMBOL_LEN ||
    CONTROL_CHAR.test(trimmed) ||
    trimmed.includes('|') ||
    trimmed.includes(':')
  ) {
    return { ok: false, reason: 'Symbol contains unsupported characters' };
  }
  if (isPredictionSource(source)) {
    return {
      ok: false,
      reason: 'Prediction markets need their event details; add them from search',
    };
  }
  return parseMarketToken(`${SOURCE_SLUGS[source]}:${trimmed}`);
}

/**
 * Checks that `symbol` is shaped like a market on `source` and returns its normalized `MarketRef`
 * (`text::validate_market`).
 */
export function validateMarketSymbol(
  source: SourceId,
  symbol: string,
):
  | { readonly ok: true; readonly market: MarketRef }
  | { readonly ok: false; readonly reason: string } {
  const result = marketEntryFromSymbol(source, symbol);
  if (!result.ok) {
    return result;
  }
  return { ok: true, market: result.row.market };
}

/**
 * Adds every valid row of `parsed` to `list` (`text::import_into`). Sections are reused by
 * title (case-insensitive), duplicates by `marketKey` are counted, bad rows are reported and
 * never block good ones, and a full list keeps what fit and sets `truncated`.
 */
export function importWatchlistText(
  list: Watchlist,
  parsed: ParsedWatchlistText,
  nextId: IdGenerator,
): WatchlistResult<{ readonly watchlist: Watchlist; readonly report: ImportReport }> {
  const skippedNotShown = Math.max(0, parsed.skipped.length - MAX_SKIPPED_SHOWN);
  const skipped = parsed.skipped.slice(0, MAX_SKIPPED_SHOWN);
  let added = 0;
  let duplicates = 0;
  let sectionsAdded = 0;
  let truncated = parsed.truncated;

  let current = list;
  let currentSectionId: string | undefined;
  const seenKeys = new Set<string>(watchlistMarkets(list).map((item) => marketKey(item.market)));

  for (const row of parsed.rows) {
    if (row.kind === 'section') {
      const needle = row.title.toLowerCase();
      const existing = watchlistSections(current).find(
        (section) => section.title.toLowerCase() === needle,
      );
      if (existing) {
        currentSectionId = existing.id;
      } else {
        const created = addSection(current, row.title, nextId);
        if (!created.ok) {
          if (created.error.kind === 'list_full') {
            truncated = true;
            break;
          }
          return created;
        }
        current = created.value.watchlist;
        currentSectionId = created.value.section.id;
        sectionsAdded += 1;
      }
    } else {
      const key = marketKey(row.market);
      if (seenKeys.has(key)) {
        duplicates += 1;
      } else {
        seenKeys.add(key);
        const entry: WatchlistMarket = { ...row, id: nextId() };
        const inserted = addMarketChecked(current, entry, currentSectionId);
        if (!inserted.ok) {
          if (inserted.error.kind === 'list_full') {
            truncated = true;
            break;
          }
          return inserted;
        }
        current = inserted.value;
        added += 1;
      }
    }
  }

  return ok({
    watchlist: current,
    report: {
      added,
      duplicates,
      sectionsAdded,
      skipped,
      skippedNotShown,
      truncated,
    },
  });
}
