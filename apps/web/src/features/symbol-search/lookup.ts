// Ported from DegenView src/ui/chart/symbol_picker/lookup.rs (GPL-3.0-only).
// What the search box asks for: the text, or a `VENUE:SYMBOL` read as a venue and a symbol.
import { parseVenueQuery } from '@md/core/market/instrument';
import { SOURCE_DISPLAY_NAMES, type SourceId } from '@md/protocol/base';
import { isPickerSource, type Scope, scopeSearches, scopeSources } from './scope.ts';

/** A prefix this long or longer is a phrase with a colon in it, not a venue. */
const MAX_PREFIX_CHARS = 12;

/** The venue and the text one search asks for. */
export interface Lookup {
  /** What is searched for (or filtered by): the box's text, or the symbol after a prefix. */
  readonly query: string;
  /** The one venue searched: the prefix's, else the pull-down's; `null` is every venue of the tab. */
  readonly venue: SourceId | null;
  /** The prefix the text starts with when no source here serves it. */
  readonly unsupported: string | null;
}

/** A symbol is one word; a phrase after a colon ("Fed: rate cut") is a search for text. */
function isSymbol(symbol: string): boolean {
  return symbol !== '' && !/\s/u.test(symbol);
}

/** A venue's name is one short word: letters and digits, like `KUCOIN` or `HKEX`. */
function looksLikeVenue(prefix: string): boolean {
  const length = [...prefix].length;
  return length >= 2 && length <= MAX_PREFIX_CHARS && /^[A-Za-z0-9_]+$/.test(prefix);
}

/** Reads `text` as typed on `scope` with `chosen` in the pull-down (`Lookup::of`). */
export function lookupOf(text: string, scope: Scope, chosen: SourceId | null): Lookup {
  const plain: Lookup = { query: text, venue: chosen, unsupported: null };
  const parsed = parseVenueQuery(text);
  if (parsed === undefined) return plain;
  const { prefix, source, symbol } = parsed;
  if (source !== undefined && isPickerSource(source)) {
    return { query: symbol, venue: source, unsupported: null };
  }
  // A watchlist is filtered, not searched: its text is matched as typed.
  if (!scopeSearches(scope)) return plain;
  if (!isSymbol(symbol) || !looksLikeVenue(prefix)) return plain;
  return { query: symbol, venue: null, unsupported: prefix };
}

/** Whether the text has nothing to search for yet (`Lookup::is_empty`). */
export function lookupIsEmpty(lookup: Lookup): boolean {
  return lookup.query.trim() === '';
}

/** The venues one search asks, as the no-results card lists them (`Lookup::searched`). */
export function searchedVenues(lookup: Lookup, scope: Scope = 'all'): SourceId[] {
  return scopeSources(scope).filter((venue) => lookup.venue === null || lookup.venue === venue);
}

/** How a venue is named inside a sentence: "Alpaca (IEX)" is Alpaca there (`short_name`). */
export function shortName(source: SourceId): string {
  return SOURCE_DISPLAY_NAMES[source].split(' (')[0] ?? SOURCE_DISPLAY_NAMES[source];
}
