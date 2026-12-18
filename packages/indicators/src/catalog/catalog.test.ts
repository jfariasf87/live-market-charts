// Ported from DegenView src/model/indicators/catalog.rs, src/model/indicators/mod.rs and
// src/ui/chart/indicator_picker/tests.rs (GPL-3.0-only).
import type { ScriptSummary } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { BUNDLED_INDICATORS, findBundled } from '../bundled/index.ts';
import {
  allEntries,
  availability,
  type CatalogTarget,
  type EntryKey,
  entryKeysEqual,
  FAMILIES,
  familyTitle,
  filterKnownFavorites,
  NATIVE_INDICATOR_IDS,
  parseEntryKey,
  searchCatalog,
  storedEntryKey,
} from './index.ts';

function sampleScript(
  id: string,
  name: string,
  kind: ScriptSummary['kind'] = 'indicator',
): ScriptSummary {
  return {
    id,
    name,
    kind,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    revision: 1,
  };
}

function scripts(): ScriptSummary[] {
  return [sampleScript('a', 'Squeeze Momentum', 'indicator')];
}

function target(takesIndicators: boolean): CatalogTarget {
  return {
    takesIndicators,
    showVolume: false,
    onChartScriptIds: [],
  };
}

describe('indicator catalog', () => {
  it('natives_come_first_then_bundled_then_scripts', () => {
    const found = allEntries(scripts());
    const origins = found.map((entry) => entry.origin);
    const firstBundled = origins.indexOf('bundled');
    const firstScript = origins.indexOf('script');
    expect(firstBundled).toBe(NATIVE_INDICATOR_IDS.length);
    expect(firstScript).toBe(NATIVE_INDICATOR_IDS.length + BUNDLED_INDICATORS.length);
    expect(found.length).toBe(firstScript + 1);
  });

  it('every_family_has_an_indicator', () => {
    const found = allEntries([]);
    for (const family of FAMILIES) {
      expect(
        found.some((entry) => entry.family === family),
        `${familyTitle(family)} is empty`,
      ).toBe(true);
    }
  });

  it('search_ranks_prefixes_before_aliases_and_finds_by_alias', () => {
    const found = allEntries([]);
    const titles = (query: string) => searchCatalog(found, query).map((entry) => entry.title);

    // "macd" is a prefix of a title; "trend flip" is only an alias of Supertrend.
    expect(titles('macd')).toEqual(['MACD']);
    expect(titles('supertrend')).toContain('Supertrend');
    expect(titles('trend flip')).toContain('Supertrend');
    expect(titles('zzzz')).toEqual([]);
    const rsi = titles('rsi');
    expect(rsi[0]).toBe('RSI');
    expect(rsi).toContain('Stochastic RSI');
    expect(searchCatalog(found, '   ').length).toBe(found.length);
  });

  it('stored_keys_round_trip_and_unknown_ones_are_dropped', () => {
    for (const entry of allEntries(scripts())) {
      const parsed = parseEntryKey(storedEntryKey(entry.key));
      expect(parsed).toEqual(entry.key);
      expect(parsed !== null && entryKeysEqual(parsed, entry.key)).toBe(true);
    }
    expect(parseEntryKey('bundled:gone')).toBeNull();
    expect(parseEntryKey('native:gone')).toBeNull();
    expect(parseEntryKey('nonsense')).toBeNull();
    expect(parseEntryKey('script:')).toBeNull();
    expect(parseEntryKey(':macd')).toBeNull();
  });

  it('built_in_ids_are_stable_and_describe_placement', () => {
    const found = allEntries([]);
    const byId = (kind: EntryKey['kind'], id: string) =>
      found.find((entry) => entry.key.kind === kind && entry.key.id === id);

    const volume = byId('native', 'volume');
    const rsi = byId('bundled', 'rsi');
    const ema = byId('bundled', 'ema');
    const bollinger = byId('bundled', 'bollinger');
    const supertrend = byId('bundled', 'supertrend');

    expect(volume?.overlay).toBe(false);
    expect(volume?.supportsLineCharts).toBe(false);
    expect(rsi?.overlay).toBe(false);
    expect(ema?.overlay).toBe(true);
    expect(bollinger?.overlay).toBe(true);
    expect(supertrend?.overlay).toBe(true);
    expect(findBundled('ema')?.overlay).toBe(true);
    expect(findBundled('bollinger')?.overlay).toBe(true);
    expect(findBundled('supertrend')?.overlay).toBe(true);
    expect(findBundled('rsi')?.overlay).toBe(false);
  });

  it('availability_follows_the_chart_and_the_indicator', () => {
    const found = allEntries([sampleScript('s1', 'My Script')]);
    const find = (key: EntryKey) => {
      const entry = found.find((candidate) => entryKeysEqual(candidate.key, key));
      if (entry === undefined) throw new Error(`missing entry ${storedEntryKey(key)}`);
      return entry;
    };
    const volume = find({ kind: 'native', id: 'volume' });
    const rsi = find({ kind: 'bundled', id: 'rsi' });
    const macd = find({ kind: 'bundled', id: 'macd' });
    const script = find({ kind: 'script', id: 's1' });

    const market = target(true);
    expect(availability(volume, market)).toEqual({ kind: 'add' });
    expect(availability(rsi, market)).toEqual({ kind: 'add' });
    expect(availability(macd, market)).toEqual({ kind: 'add' });
    expect(availability(script, market)).toEqual({ kind: 'add' });

    const busy: CatalogTarget = {
      takesIndicators: true,
      showVolume: true,
      onChartScriptIds: ['builtin:macd', 's1'],
    };
    expect(availability(volume, busy)).toEqual({ kind: 'remove' });
    expect(availability(macd, busy)).toEqual({ kind: 'add_another' });
    expect(availability(script, busy)).toEqual({ kind: 'add_another' });
    expect(availability(rsi, busy)).toEqual({ kind: 'add' });

    const line = target(false);
    for (const entry of [rsi, macd, volume, script]) {
      expect(availability(entry, line).kind, entry.title).toBe('blocked');
    }
    expect(availability(rsi, null).kind).toBe('blocked');
  });

  it('search is case-insensitive, trims whitespace and keeps catalog order inside each rank', () => {
    const found = allEntries([]);
    expect(searchCatalog(found, '  BoLlInGeR  ').map((e) => e.title)).toEqual(['Bollinger Bands']);
    // "ma" starts "Market Structure" and "MACD" (rank 0, in catalog order) and is contained in titles
    // and aliases like EMA, Moving Average Ribbon, etc. (rank 1).
    const ma = searchCatalog(found, 'ma');
    expect(ma.slice(0, 2).map((e) => e.title)).toEqual(['Market Structure', 'MACD']);
    expect(ma.some((e) => e.title === 'EMA')).toBe(true);
    expect(ma.some((e) => e.title === 'Moving Average Ribbon')).toBe(true);
  });

  it('saved scripts distinguish strategies from indicators and filterKnownFavorites drops stale keys', () => {
    const entries = allEntries([
      sampleScript('s1', 'My Indicator', 'indicator'),
      sampleScript('s2', 'My Strategy', 'strategy'),
    ]);
    const ind = entries.find((e) => e.storedKey === 'script:s1');
    const strat = entries.find((e) => e.storedKey === 'script:s2');
    expect(ind?.summary).toBe('Your saved Pine indicator.');
    expect(strat?.summary).toBe('Your saved Pine strategy.');

    expect(
      filterKnownFavorites([
        'native:volume',
        'bundled:macd',
        'bundled:gone',
        'native:rsi',
        'script:s1',
      ]),
    ).toEqual(['native:volume', 'bundled:macd', 'script:s1']);
  });
});
