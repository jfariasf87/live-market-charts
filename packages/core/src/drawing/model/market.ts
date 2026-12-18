// Ported from DegenView src/model/drawings/market.rs (GPL-3.0-only).
// Pure helpers over `@md/protocol/drawing`'s per-market `MarketDrawings` documents: group
// `StoredDrawing`s by canonical market, flatten back to market-tagged entries, and read or update
// a collection of per-market sets while keeping order, preserving unreadable rows verbatim in
// place, and leaving no empty entries behind.
//
// Edge difference vs DegenView: DegenView stored every market's drawings in one flat JSON array
// whose rows carried `market` and a `since` format version, and tracked a numeric `highest_id`.
// This app persists one `MarketDrawings` document per market (`{ market, revision, drawings }`)
// with client-picked string `DrawingId`s, validated strictly by `StoredDrawing` and
// `MarketDrawings`, so `highestId` is omitted.
import { MarketRef, type Revision } from '@md/protocol/base';
import type { MarketDrawings, StoredDrawing } from '@md/protocol/drawing';
import { canonicalMarket, marketKey } from '../../market/instrument/index.ts';

/** A stored drawing paired with its canonical market. */
export interface MarketDrawingEntry {
  readonly market: MarketRef;
  readonly drawing: StoredDrawing;
}

/**
 * Input to `groupDrawingsByMarket`: a `StoredDrawing` paired with the market it belongs to.
 * Entries whose `market` is missing or not a valid `MarketRef` are dropped.
 */
export interface TaggedDrawing {
  readonly market?: MarketRef | null;
  readonly drawing: StoredDrawing;
}

function normalizeMarket(market: MarketRef | null | undefined): MarketRef | undefined {
  const parsed = MarketRef.safeParse(market);
  return parsed.success ? canonicalMarket(parsed.data) : undefined;
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedSets(byKey: ReadonlyMap<string, MarketDrawings>): MarketDrawings[] {
  return [...byKey.entries()].sort(([a], [b]) => compareKeys(a, b)).map(([, set]) => set);
}

function indexByMarket(sets: readonly MarketDrawings[]): Map<string, MarketDrawings> {
  const byKey = new Map<string, MarketDrawings>();
  for (const set of sets) {
    if (set.drawings.length === 0) continue;
    const market = normalizeMarket(set.market);
    if (market === undefined) continue;
    const key = marketKey(market);
    const existing = byKey.get(key);
    if (existing) {
      byKey.set(key, {
        ...existing,
        market,
        revision: Math.max(existing.revision, set.revision),
        drawings: [...existing.drawings, ...set.drawings],
      });
    } else {
      byKey.set(key, { ...set, market, drawings: [...set.drawings] });
    }
  }
  return byKey;
}

/**
 * Groups market-tagged `StoredDrawing` rows into one `MarketDrawings` per canonical market,
 * sorted deterministically by `marketKey`:
 * - Entries without a valid `MarketRef` are dropped.
 * - Aliases of one market (`BTC`, `btcusdt`, `BTC/USDT` on Binance) share one set.
 * - Drawing order within each market is preserved, with unreadable rows kept verbatim in place.
 * - Every returned set has `revision: 0` and at least one drawing (no empty entries).
 */
export function groupDrawingsByMarket(entries: readonly TaggedDrawing[]): MarketDrawings[] {
  const byKey = new Map<string, MarketDrawings>();
  for (const entry of entries) {
    const market = normalizeMarket(entry.market);
    if (market === undefined) continue;
    const key = marketKey(market);
    const existing = byKey.get(key);
    if (existing) {
      existing.drawings.push(entry.drawing);
    } else {
      byKey.set(key, { market, revision: 0, drawings: [entry.drawing] });
    }
  }
  return sortedSets(byKey);
}

/**
 * Flattens a collection of `MarketDrawings` into `{ market, drawing }` entries in sorted
 * `marketKey` order, keeping each market's drawing order and unreadable rows verbatim in place.
 * Empty sets and invalid markets produce no entries.
 */
export function flattenMarketDrawings(sets: readonly MarketDrawings[]): MarketDrawingEntry[] {
  const flat: MarketDrawingEntry[] = [];
  for (const set of sortedSets(indexByMarket(sets))) {
    for (const drawing of set.drawings) {
      flat.push({ market: set.market, drawing });
    }
  }
  return flat;
}

/** Total stored rows (readable and unreadable) across every market (`MarketDrawings::count`). */
export function countMarketDrawings(sets: readonly MarketDrawings[]): number {
  let total = 0;
  for (const set of sets) {
    total += set.drawings.length;
  }
  return total;
}

/** Drawings of `market`, bottom first, or `[]` if absent (`MarketDrawings::get`). */
export function drawingsForMarket(
  sets: readonly MarketDrawings[],
  market: MarketRef,
): readonly StoredDrawing[] {
  const canonical = normalizeMarket(market);
  if (canonical === undefined) return [];
  const key = marketKey(canonical);
  return indexByMarket(sets).get(key)?.drawings ?? [];
}

/** Every stored drawing across all markets in sorted `marketKey` order (`MarketDrawings::all`). */
export function allMarketDrawings(sets: readonly MarketDrawings[]): StoredDrawing[] {
  const out: StoredDrawing[] = [];
  for (const set of sortedSets(indexByMarket(sets))) {
    out.push(...set.drawings);
  }
  return out;
}

/**
 * Returns a new sorted collection with `market`'s drawings replaced by `drawings`
 * (`MarketDrawings::put`). An empty `drawings` list removes `market` (leaving no empty entry).
 * Unreadable rows stay verbatim in place, and an existing set's `revision` is kept unless a new
 * `revision` is supplied (defaulting to `0` for a new market).
 */
export function putMarketDrawings(
  sets: readonly MarketDrawings[],
  market: MarketRef,
  drawings: readonly StoredDrawing[],
  revision?: Revision,
): MarketDrawings[] {
  const byKey = indexByMarket(sets);
  const canonical = normalizeMarket(market);
  if (canonical === undefined) return sortedSets(byKey);
  const key = marketKey(canonical);
  if (drawings.length === 0) {
    byKey.delete(key);
  } else {
    const existing = byKey.get(key);
    byKey.set(key, {
      ...existing,
      market: canonical,
      revision: revision ?? existing?.revision ?? 0,
      drawings: [...drawings],
    });
  }
  return sortedSets(byKey);
}

/**
 * Removes `market` from `sets`, returning its drawings (`[]` if absent) and the remaining sets
 * with no empty entry left behind (`MarketDrawings::take`).
 */
export function takeMarketDrawings(
  sets: readonly MarketDrawings[],
  market: MarketRef,
): { readonly taken: StoredDrawing[]; readonly sets: MarketDrawings[] } {
  const byKey = indexByMarket(sets);
  const canonical = normalizeMarket(market);
  if (canonical === undefined) return { taken: [], sets: sortedSets(byKey) };
  const key = marketKey(canonical);
  const existing = byKey.get(key);
  byKey.delete(key);
  return {
    taken: existing ? [...existing.drawings] : [],
    sets: sortedSets(byKey),
  };
}
