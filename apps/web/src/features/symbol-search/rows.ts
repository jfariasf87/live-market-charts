// Ported from DegenView src/ui/chart/symbol_picker/mod.rs (`Rows`, `rows`, `step`, `held`,
// `return_hint`) (GPL-3.0-only).
// What the list holds and what the keys do with it, including event grouping for predictions.
import { searchResultAssetClass } from '@md/core/market/search';
import type { SourceId } from '@md/protocol/base';
import type { ProviderFailure, SearchResponse, SearchResult } from '@md/protocol/market';
import { describeProviderError, en, type Messages } from '../../i18n/index.ts';
import { type Lookup, shortName } from './lookup.ts';
import { marketLabel } from './names.ts';
import { isPickerSource, type Scope } from './scope.ts';
import { matchesWatchlist, type WatchlistGroup } from './watchlists.ts';

export interface Head {
  readonly at: number;
  readonly title: string;
}

export interface Rows {
  readonly items: readonly SearchResult[];
  readonly heads: readonly Head[];
  readonly note: string | null;
}

function rowsOf(items: readonly SearchResult[], head: string | null, note: string | null): Rows {
  return {
    items,
    heads: head === null || items.length === 0 ? [] : [{ at: 0, title: head }],
    note,
  };
}

/** Groups consecutive prediction outcomes that share an event title under one header. */
function predictionRowsOf(items: readonly SearchResult[], note: string | null): Rows {
  const heads: Head[] = [];
  let lastKey: string | null = null;
  items.forEach((item, index) => {
    const title = item.event?.title;
    if (title === undefined || title === '') return;
    const groupKey = `${item.market.source}\u0000${title}`;
    if (groupKey !== lastKey) {
      heads.push({ at: index, title });
      lastKey = groupKey;
    }
  });
  return { items, heads, note };
}

function inScope(result: SearchResult, venue: SourceId | null): boolean {
  const { source } = result.market;
  return isPickerSource(source) && (venue === null || venue === source);
}

function matchesTab(result: SearchResult, scope: Scope): boolean {
  if (scope === 'all' || scope === 'watchlists') return true;
  const cls = searchResultAssetClass(result);
  switch (scope) {
    case 'crypto':
      return cls === 'crypto';
    case 'stocks':
      return cls === 'stock';
    case 'etfs':
      return cls === 'etf';
    case 'indices':
      return cls === 'index';
    case 'commodities':
      return cls === 'commodity';
    case 'forex':
      return cls === 'forex';
    case 'predictions':
      return cls === 'prediction';
  }
}

function namesOf(sources: readonly SourceId[], m: Messages): string {
  const names = sources.map(shortName);
  const last = names.pop();
  return names.length === 0
    ? (last ?? '')
    : m.symbolSearch.rows.andJoin(names.join(', '), last ?? '');
}

function failureNote(failures: readonly ProviderFailure[], m: Messages): string | null {
  const [first] = failures;
  if (first === undefined) return null;
  if (failures.length === 1) {
    return m.symbolSearch.rows.oneSourceFailed(
      shortName(first.source),
      describeProviderError(first.kind, m),
    );
  }
  return m.symbolSearch.rows.manySourcesFailed(
    namesOf(
      failures.map((failure) => failure.source),
      m,
    ),
  );
}

/** The answers to a typed query, under word of a prefix that was not understood. */
export function answerRows(
  response: SearchResponse,
  lookup: Lookup,
  scope: Scope = 'all',
  m: Messages = en,
): Rows {
  const items = response.results.filter((result) => inScope(result, lookup.venue));
  const note = items.length === 0 ? null : failureNote(response.failures, m);
  if (scope === 'predictions') {
    return predictionRowsOf(items, note);
  }
  const head =
    lookup.unsupported === null ? null : m.symbolSearch.rows.unsupportedHead(lookup.unsupported);
  return rowsOf(items, head, note);
}

/** The recent picks of the tab and venue asked for, newest first; `null` when there is none. */
export function recentRows(
  recents: readonly SearchResult[],
  lookup: Lookup,
  scope: Scope = 'all',
  m: Messages = en,
): Rows | null {
  const items = recents.filter(
    (result) => inScope(result, lookup.venue) && matchesTab(result, scope),
  );
  return items.length === 0 ? null : rowsOf(items, m.symbolSearch.rows.recent, null);
}

/** The popular (or trending prediction) markets the server offers an empty box. */
export function popularRows(
  response: SearchResponse,
  lookup: Lookup,
  scope: Scope = 'all',
  m: Messages = en,
): Rows {
  const items = response.results.filter((result) => inScope(result, lookup.venue));
  if (scope === 'predictions') {
    return predictionRowsOf(items, items.length === 0 ? null : failureNote(response.failures, m));
  }
  return rowsOf(items, m.symbolSearch.rows.popular, null);
}

export function watchlistRows(groups: readonly WatchlistGroup[], lookup: Lookup): Rows {
  const items: SearchResult[] = [];
  const heads: Head[] = [];
  for (const group of groups) {
    const shown = group.markets.filter(
      (market) => inScope(market, lookup.venue) && matchesWatchlist(market, lookup.query),
    );
    if (shown.length === 0) continue;
    heads.push({ at: items.length, title: group.name });
    items.push(...shown);
  }
  return { items, heads, note: null };
}

export function step(highlight: number, count: number, down: boolean): number {
  if (count === 0) return highlight;
  return down ? (highlight + 1) % count : (highlight + count - 1) % count;
}

export type ReturnHintInput =
  | {
      readonly purpose: 'chart';
      readonly replacing: string | null;
    }
  | {
      readonly purpose: 'add';
      readonly target: string;
      readonly highlighted: SearchResult | null;
      readonly held: boolean;
    };

export function returnHint(input: ReturnHintInput, m: Messages = en): string {
  const r = m.symbolSearch.rows;
  if (input.purpose === 'chart') {
    return input.replacing === null ? r.openChart : r.replaceChart(input.replacing);
  }
  if (input.highlighted === null) return r.addToTarget(input.target);
  return input.held
    ? r.alreadyInTarget(input.target)
    : r.addMarketToTarget(marketLabel(input.highlighted), input.target);
}
