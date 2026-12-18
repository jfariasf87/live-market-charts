// Ported from DegenView src/ui/chart/indicator_picker/sections.rs (GPL-3.0-only).
import type { ScriptSummary } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { allEntries, type CatalogEntry } from '../catalog/index.ts';
import {
  type Block,
  BUILT_IN_SECTIONS,
  FAMILY_SECTIONS,
  flattenBlocks,
  LIBRARY_SECTIONS,
  POPULAR_KEYS,
  searchBlocks,
  sectionBlocks,
  sectionCount,
  sectionEmptyMessage,
  sectionTitle,
  YOURS_SECTIONS,
} from './index.ts';

function sampleScript(id: string, name: string): ScriptSummary {
  return {
    id,
    name,
    kind: 'indicator',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    revision: 1,
  };
}

function catalog(): CatalogEntry[] {
  return allEntries([sampleScript('s1', 'My Script')]);
}

function titles(blocks: readonly Block[]): string[] {
  return flattenBlocks(blocks).map((entry) => entry.title);
}

describe('indicator picker sections', () => {
  it('overlays_and_panes_split_the_built_ins_and_leave_scripts_out', () => {
    const all = catalog();
    const none = new Set<string>();
    const overlays = sectionBlocks({ kind: 'overlays' }, all, none, 1);
    const panes = sectionBlocks({ kind: 'panes' }, all, none, 1);
    const builtIns = all.filter((entry) => entry.origin !== 'script').length;

    expect((overlays[0]?.entries.length ?? 0) + (panes[0]?.entries.length ?? 0)).toBe(builtIns);
    expect(titles(overlays)).toContain('Ichimoku Cloud');
    expect(titles(overlays)).toContain('EMA');
    expect(titles(panes)).toContain('MACD');
    expect(titles(panes)).toContain('RSI');
    expect(titles(panes)).not.toContain('My Script');
    expect(titles(sectionBlocks({ kind: 'my_scripts' }, all, none, 1))).toEqual(['My Script']);
  });

  it('a_family_section_lists_only_that_family', () => {
    const all = catalog();
    const momentum = sectionBlocks({ kind: 'family', family: 'momentum' }, all, new Set(), 1);
    expect(titles(momentum)).toContain('RSI');
    expect(titles(momentum)).not.toContain('ATR');
    for (const entry of flattenBlocks(momentum)) {
      expect(entry.family).toBe('momentum');
    }
  });

  it('favorites_list_what_was_starred_and_ignore_the_rest', () => {
    const all = catalog();
    const favorites = new Set(['bundled:macd', 'script:s1', 'bundled:gone']);
    const found = sectionBlocks({ kind: 'favorites' }, all, favorites, 1);
    expect(titles(found)).toEqual(['MACD', 'My Script']);
    expect(sectionCount({ kind: 'favorites' }, all, favorites)).toBe(2);
    expect(sectionBlocks({ kind: 'favorites' }, all, new Set(), 1)[0]?.entries).toEqual([]);
  });

  it('discover_leads_with_popular_and_shuffles_the_rest_repeatably', () => {
    const all = catalog();
    const none = new Set<string>();
    const first = sectionBlocks({ kind: 'discover' }, all, none, 1);
    expect(first[0]?.heading).toBe('Popular');
    expect(first[0]?.entries.length).toBe(POPULAR_KEYS.length);
    expect(first).toEqual(sectionBlocks({ kind: 'discover' }, all, none, 1));

    const other = sectionBlocks({ kind: 'discover' }, all, none, 2);
    expect(titles(first.slice(1))).not.toEqual(titles(other.slice(1)));

    // Nothing is listed twice, and saved scripts are not "discovered".
    const listed = titles(first);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).not.toContain('My Script');
    expect(sectionCount({ kind: 'discover' }, all, none)).toBeNull();
  });

  it('the_all_count_is_every_entry_and_search_spans_every_section', () => {
    const all = catalog();
    expect(sectionCount({ kind: 'all' }, all, new Set())).toBe(all.length);
    const found = searchBlocks(all, 'script');
    expect(titles(found)).toEqual(['My Script']);
  });

  it('sidebar groups, titles and empty messages match indicator-picker.md', () => {
    expect(YOURS_SECTIONS.map(sectionTitle)).toEqual(['Favorites', 'My scripts']);
    expect(BUILT_IN_SECTIONS.map(sectionTitle)).toEqual(['Overlays', 'Separate pane']);
    expect(LIBRARY_SECTIONS.map(sectionTitle)).toEqual(['Discover', 'All indicators']);
    expect(FAMILY_SECTIONS.map(sectionTitle)).toEqual([
      'Trend',
      'Momentum',
      'Volatility',
      'Volume & Flow',
      'Structure',
    ]);
    expect(sectionEmptyMessage({ kind: 'favorites' })).toContain('No favorites yet');
    expect(sectionEmptyMessage({ kind: 'my_scripts' })).toContain('No saved scripts yet');
    expect(sectionEmptyMessage({ kind: 'all' })).toBe('Nothing here.');
  });
});
