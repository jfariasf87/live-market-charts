// Ported from DegenView src/model/indicators/catalog.rs and
// src/ui/chart/indicator_picker/mod.rs (availability) (GPL-3.0-only).
// The one list of indicators the add-indicator UIs draw from: native Volume, the bundled Pine
// indicators, and the user's saved scripts. Pure data and search; no I/O or DOM.
import type { EntityId } from '@md/protocol/base';
import type { BundledIndicatorId } from '@md/protocol/layout';
import type { ScriptSummary } from '@md/protocol/pine';
import {
  BUNDLED_INDICATORS,
  type BundledIndicator,
  FAMILIES,
  FAMILY_TITLES,
  type Family,
  familyTitle,
  findBundled,
  SCRIPT_ID_PREFIX,
} from '../bundled/index.ts';

export { FAMILIES, FAMILY_TITLES, type Family, familyTitle };

/** Native chart series that are not Pine scripts (Volume only in Live Market Charts). */
export const NATIVE_INDICATOR_IDS = ['volume'] as const;
export type NativeIndicatorId = (typeof NATIVE_INDICATOR_IDS)[number];

/** Where an indicator comes from. */
export const ORIGINS = ['native', 'bundled', 'script'] as const;
export type Origin = (typeof ORIGINS)[number];

/** A stable identity for a catalog row: tells one row from another and backs favorites. */
export type EntryKey =
  | { readonly kind: 'native'; readonly id: NativeIndicatorId }
  | { readonly kind: 'bundled'; readonly id: BundledIndicatorId }
  | { readonly kind: 'script'; readonly id: EntityId };

/** The text stored in the favorites list: `native:volume`, `bundled:macd`, `script:<id>`. */
export function storedEntryKey(key: EntryKey): string {
  return `${key.kind}:${key.id}`;
}

/** The key a stored string names, or `null` when it no longer names a known entry. */
export function parseEntryKey(stored: string): EntryKey | null {
  const colon = stored.indexOf(':');
  if (colon <= 0) return null;
  const kind = stored.slice(0, colon);
  const id = stored.slice(colon + 1);
  if (id.length === 0) return null;
  if (kind === 'native') {
    const known = NATIVE_INDICATOR_IDS.find((candidate) => candidate === id);
    return known !== undefined ? { kind: 'native', id: known } : null;
  }
  if (kind === 'bundled') {
    const indicator = findBundled(id);
    return indicator !== undefined ? { kind: 'bundled', id: indicator.id } : null;
  }
  if (kind === 'script') {
    return { kind: 'script', id };
  }
  return null;
}

/** Whether two `EntryKey` values identify the same catalog row. */
export function entryKeysEqual(a: EntryKey, b: EntryKey): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** Drops stored favorite keys that this build no longer knows, preserving order. */
export function filterKnownFavorites(storedKeys: readonly string[]): string[] {
  return storedKeys.filter((stored) => parseEntryKey(stored) !== null);
}

/** One row the add-indicator picker and search surfaces can show and add. */
export interface CatalogEntry {
  readonly key: EntryKey;
  readonly storedKey: string;
  readonly title: string;
  readonly summary: string;
  readonly description: string;
  readonly family: Family | null;
  readonly aliases: readonly string[];
  /** Draws on the price pane (`true`) or in a pane of its own (`false`). */
  readonly overlay: boolean;
  readonly origin: Origin;
  readonly author: string;
  readonly license: string;
  /** Present for `origin === 'bundled'`; `null` otherwise. */
  readonly bundled: BundledIndicator | null;
  /** Present for `origin === 'script'`; `null` otherwise. */
  readonly script: ScriptSummary | null;
  /** Volume has nothing to draw on a line chart (prediction markets, CoinMarketCap). */
  readonly supportsLineCharts: boolean;
}

function nativeEntry(id: NativeIndicatorId): CatalogEntry {
  const key: EntryKey = { kind: 'native', id };
  return {
    key,
    storedKey: storedEntryKey(key),
    title: 'Volume',
    summary: 'Traded volume under the candles.',
    description:
      'Bars of the volume traded in each candle, coloured by whether the candle closed up or down. Not available on line charts, which carry no volume.',
    family: 'volume_flow',
    aliases: ['vol'],
    overlay: false,
    origin: 'native',
    author: 'Live Market Charts',
    license: 'GPL-3.0-only',
    bundled: null,
    script: null,
    supportsLineCharts: false,
  };
}

function bundledEntry(indicator: BundledIndicator): CatalogEntry {
  const key: EntryKey = { kind: 'bundled', id: indicator.id };
  return {
    key,
    storedKey: storedEntryKey(key),
    title: indicator.name,
    summary: indicator.summary,
    description: indicator.description,
    family: indicator.family,
    aliases: indicator.aliases,
    overlay: indicator.overlay,
    origin: 'bundled',
    author: indicator.author,
    license: indicator.license,
    bundled: indicator,
    script: null,
    supportsLineCharts: true,
  };
}

function scriptEntry(script: ScriptSummary): CatalogEntry {
  const kind = script.kind === 'strategy' ? 'strategy' : 'indicator';
  const key: EntryKey = { kind: 'script', id: script.id };
  return {
    key,
    storedKey: storedEntryKey(key),
    title: script.name,
    summary: `Your saved Pine ${kind}.`,
    description: `A Pine ${kind} from your Scripts folder.`,
    family: null,
    aliases: [],
    overlay: false,
    origin: 'script',
    author: 'You',
    license: '',
    bundled: null,
    script,
    supportsLineCharts: true,
  };
}

/**
 * Every native series, then every bundled Pine indicator, then the user's saved scripts, each in
 * its own order.
 */
export function allEntries(scripts: readonly ScriptSummary[] = []): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  for (const id of NATIVE_INDICATOR_IDS) {
    entries.push(nativeEntry(id));
  }
  for (const indicator of BUNDLED_INDICATORS) {
    entries.push(bundledEntry(indicator));
  }
  for (const script of scripts) {
    entries.push(scriptEntry(script));
  }
  return entries;
}

/**
 * 0 when `needle` (already lower-cased, non-empty) starts the title, 1 when it is inside the title
 * or any alias, `null` when it matches nothing.
 */
function matchRank(entry: CatalogEntry, needle: string): 0 | 1 | null {
  const title = entry.title.toLowerCase();
  if (title.startsWith(needle)) return 0;
  if (
    title.includes(needle) ||
    entry.aliases.some((alias) => alias.toLowerCase().includes(needle))
  ) {
    return 1;
  }
  return null;
}

/**
 * Entries matching `query` (case-insensitive, surrounding spaces ignored): titles that start with
 * it first, then titles or aliases that contain it, preserving catalog order within each group.
 * An empty query keeps everything.
 */
export function searchCatalog(entries: readonly CatalogEntry[], query: string): CatalogEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...entries];
  const ranked: Array<{ readonly rank: 0 | 1; readonly entry: CatalogEntry }> = [];
  for (const entry of entries) {
    const rank = matchRank(entry, needle);
    if (rank !== null) ranked.push({ rank, entry });
  }
  ranked.sort((a, b) => a.rank - b.rank);
  return ranked.map((item) => item.entry);
}

/** The focused chart an indicator would be added to. */
export interface CatalogTarget {
  /** Whether the chart's market source accepts indicators (false for prediction markets / gauges). */
  readonly takesIndicators: boolean;
  /** Whether the native Volume series is currently enabled on the chart. */
  readonly showVolume: boolean;
  /** Script ids already on the chart (`builtin:<id>` for bundled indicators, `<id>` for user scripts). */
  readonly onChartScriptIds: readonly string[];
}

/** Whether `target` already has an instance of `entry`. */
export function targetHasEntry(target: CatalogTarget, entry: CatalogEntry): boolean {
  if (entry.key.kind === 'native') {
    return target.showVolume;
  }
  if (entry.key.kind === 'bundled') {
    const expected = `${SCRIPT_ID_PREFIX}${entry.key.id}`;
    return target.onChartScriptIds.includes(expected);
  }
  return target.onChartScriptIds.includes(entry.key.id);
}

/** What the add button does for one catalog entry on a target chart. */
export type Availability =
  | { readonly kind: 'add' }
  | { readonly kind: 'add_another' }
  | { readonly kind: 'remove' }
  | { readonly kind: 'blocked'; readonly reason: string };

/** Computes what `entry` can do on `target` (or why it is blocked). */
export function availability(entry: CatalogEntry, target: CatalogTarget | null): Availability {
  if (target === null) {
    return { kind: 'blocked', reason: 'Open a chart to add indicators to it.' };
  }
  if (!target.takesIndicators) {
    return { kind: 'blocked', reason: 'This chart takes no indicators.' };
  }
  if (entry.key.kind === 'native' && target.showVolume) {
    return { kind: 'remove' };
  }
  if (targetHasEntry(target, entry)) {
    return { kind: 'add_another' };
  }
  return { kind: 'add' };
}
