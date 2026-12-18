// Ported from DegenView src/ui/chart/indicator_picker/sections.rs (GPL-3.0-only).
// What the indicator picker lists for a sidebar choice. Pure: entries in, blocks of entries out.
import {
  type CatalogEntry,
  type EntryKey,
  entryKeysEqual,
  FAMILIES,
  type Family,
  familyTitle,
  searchCatalog,
  storedEntryKey,
} from '../catalog/index.ts';

/** One sidebar row that lists indicators. */
export type Section =
  | { readonly kind: 'favorites' }
  | { readonly kind: 'my_scripts' }
  | { readonly kind: 'overlays' }
  | { readonly kind: 'panes' }
  | { readonly kind: 'discover' }
  | { readonly kind: 'all' }
  | { readonly kind: 'family'; readonly family: Family };

/** The sidebar's groups, in order. "Open Pine Studio" sits after `YOURS_SECTIONS`. */
export const YOURS_SECTIONS: readonly Section[] = [{ kind: 'favorites' }, { kind: 'my_scripts' }];
export const BUILT_IN_SECTIONS: readonly Section[] = [{ kind: 'overlays' }, { kind: 'panes' }];
export const LIBRARY_SECTIONS: readonly Section[] = [{ kind: 'discover' }, { kind: 'all' }];
export const FAMILY_SECTIONS: readonly Section[] = FAMILIES.map((family) => ({
  kind: 'family',
  family,
}));

/** User-facing title for a sidebar section. */
export function sectionTitle(section: Section): string {
  switch (section.kind) {
    case 'favorites':
      return 'Favorites';
    case 'my_scripts':
      return 'My scripts';
    case 'overlays':
      return 'Overlays';
    case 'panes':
      return 'Separate pane';
    case 'discover':
      return 'Discover';
    case 'all':
      return 'All indicators';
    case 'family':
      return familyTitle(section.family);
  }
}

/** What the grid shows when `section` has no entries. */
export function sectionEmptyMessage(section: Section): string {
  switch (section.kind) {
    case 'favorites':
      return 'No favorites yet. Star an indicator to keep it here.';
    case 'my_scripts':
      return 'No saved scripts yet. Open Pine Studio to write one.';
    default:
      return 'Nothing here.';
  }
}

function sectionContains(
  section: Section,
  entry: CatalogEntry,
  favorites: ReadonlySet<string>,
): boolean {
  const builtIn = entry.origin !== 'script';
  switch (section.kind) {
    case 'favorites':
      return favorites.has(entry.storedKey);
    case 'my_scripts':
      return entry.origin === 'script';
    case 'overlays':
      return builtIn && entry.overlay;
    case 'panes':
      return builtIn && !entry.overlay;
    case 'discover':
      return builtIn;
    case 'all':
      return true;
    case 'family':
      return entry.family === section.family;
  }
}

/** A run of cards under an optional heading. */
export interface Block {
  readonly heading: string | null;
  readonly entries: readonly CatalogEntry[];
}

/** Stored keys Discover leads with, when they exist in the catalog. */
export const POPULAR_KEYS: readonly string[] = [
  'bundled:rsi',
  'bundled:ema',
  'bundled:bollinger',
  'bundled:macd',
  'native:volume',
  'bundled:ichimoku-cloud',
  'bundled:vwap',
  'bundled:atr',
];

const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const U64_MASK = 0xffffffffffffffffn;

/** Encodes a JS string into UTF-8 bytes without relying on host globals (`TextEncoder`). */
function utf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.codePointAt(i) ?? 0;
    if (code > 0xffff) i += 1;
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
    code = 0;
  }
  return bytes;
}

/**
 * A stable pseudo-random order for a seed (64-bit FNV-1a over `seed` and `storedEntryKey(key)`),
 * so Discover's shuffle is repeatable and needs no random source.
 */
export function scramble(seed: bigint | number, key: EntryKey): bigint {
  const seedU64 = (typeof seed === 'bigint' ? seed : BigInt(Math.trunc(seed))) & U64_MASK;
  let hash = (FNV_OFFSET_BASIS ^ seedU64) & U64_MASK;
  for (const byte of utf8Bytes(storedEntryKey(key))) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & U64_MASK;
  }
  return hash;
}

/**
 * What the grid lists for `section`. Discover is a "Popular" row, then the rest in the order
 * `shuffle` gives; every other section is one block without a heading.
 */
export function sectionBlocks(
  section: Section,
  all: readonly CatalogEntry[],
  favorites: ReadonlySet<string>,
  shuffle: bigint | number,
): Block[] {
  if (section.kind !== 'discover') {
    return [
      {
        heading: null,
        entries: all.filter((entry) => sectionContains(section, entry, favorites)),
      },
    ];
  }
  const popular: CatalogEntry[] = [];
  for (const stored of POPULAR_KEYS) {
    const match = all.find((entry) => entry.storedKey === stored);
    if (match !== undefined) popular.push(match);
  }
  const rest = all.filter(
    (entry) =>
      entry.origin !== 'script' && !popular.some((pop) => entryKeysEqual(pop.key, entry.key)),
  );
  const scored = rest.map((entry) => ({ entry, score: scramble(shuffle, entry.key) }));
  scored.sort((a, b) => (a.score < b.score ? -1 : a.score > b.score ? 1 : 0));
  return [
    { heading: 'Popular', entries: popular },
    { heading: 'More to explore', entries: scored.map((item) => item.entry) },
  ];
}

/** The results of a search across everything, as one block. */
export function searchBlocks(all: readonly CatalogEntry[], query: string): Block[] {
  return [{ heading: 'Results', entries: searchCatalog(all, query) }];
}

/** The count shown beside a sidebar row (`null` for Discover). */
export function sectionCount(
  section: Section,
  all: readonly CatalogEntry[],
  favorites: ReadonlySet<string>,
): number | null {
  if (section.kind === 'discover') return null;
  let total = 0;
  for (const entry of all) {
    if (sectionContains(section, entry, favorites)) total += 1;
  }
  return total;
}

/** Every entry of `blocks`, in the order keyboard navigation walks them. */
export function flattenBlocks(blocks: readonly Block[]): CatalogEntry[] {
  return blocks.flatMap((block) => block.entries);
}
