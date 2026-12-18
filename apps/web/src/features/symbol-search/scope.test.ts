// Ported from DegenView src/ui/chart/symbol_picker/search.rs (GPL-3.0-only).
// What each tab lists and offers. This app has two tabs, All and Watchlists, over the nine
// exchange sources; the asserts of DegenView's Stocks, Crypto, Predictions and Dashboards tabs are
// left out, and `tab_cycles_through_every_scope` is not ported (Tab moves the keyboard between the
// picker's controls here, as everywhere on the web, instead of cycling the tabs).
import { describe, expect, it } from 'vitest';
import {
  isPickerSource,
  PICKER_SOURCES,
  placeholder,
  scopeSearches,
  scopeSources,
  scopeSupportsCountryFilter,
  scopeSupportsKindFilter,
  scopeTabs,
} from './scope.ts';

describe('scope', () => {
  it('the_scopes_cover_their_own_markets', () => {
    expect(isPickerSource('binance')).toBe(true);
    expect(isPickerSource('binance_futures')).toBe(true);
    expect(isPickerSource('bybit_perp')).toBe(true);
    expect(isPickerSource('hyperliquid')).toBe(true);
    expect(isPickerSource('frankfurter')).toBe(true);
    expect(isPickerSource('polymarket')).toBe(true);
    expect(isPickerSource('kalshi')).toBe(true);
    expect(isPickerSource('dex_screener')).toBe(true);
    expect(isPickerSource('coinbase')).toBe(true);
    expect(scopeSearches('watchlists')).toBe(false);
    expect(scopeSearches('all')).toBe(true);
    expect(scopeSearches('predictions')).toBe(true);
    // Connectors without a market search provider here never leak into the picker.
    for (const source of ['coin_market_cap', 'alpaca'] as const) {
      expect(isPickerSource(source)).toBe(false);
    }
  });

  it('a_mode_offers_only_the_tabs_it_can_use', () => {
    expect(scopeTabs('chart')).toEqual([
      'all',
      'crypto',
      'stocks',
      'etfs',
      'indices',
      'commodities',
      'forex',
      'predictions',
      'watchlists',
    ]);
    // A watchlist's own markets are already in the list being added to.
    expect(scopeTabs('add')).not.toContain('watchlists');
    expect(scopeTabs('add')).toContain('predictions');
  });

  it('a_scope_offers_only_its_own_venues', () => {
    expect(PICKER_SOURCES).toHaveLength(15);
    expect(PICKER_SOURCES).not.toContain('alpaca');
    expect(scopeSources('predictions')).toEqual(['polymarket', 'kalshi']);
    expect(scopeSources('commodities')).toContain('frankfurter');
    expect(scopeSources('commodities')).toContain('binance_futures');
    expect(scopeSources('forex')).toContain('frankfurter');
    expect(scopeSources('forex')).toContain('kraken');
    expect(scopeSources('all')).not.toContain('polymarket');
    expect(scopeSources('all')).not.toContain('kalshi');
    expect(scopeSupportsCountryFilter('stocks')).toBe(true);
    expect(scopeSupportsCountryFilter('crypto')).toBe(false);
    expect(scopeSupportsKindFilter('crypto')).toBe(true);
    expect(scopeSupportsKindFilter('predictions')).toBe(false);
  });

  it('asks for what the tab does, and names the list a picker adds to', () => {
    expect(placeholder('all', 'chart', '')).toBe('Search symbol…');
    expect(placeholder('watchlists', 'chart', '')).toBe('Filter your watchlists');
    expect(placeholder('predictions', 'chart', '')).toBe('Search prediction markets…');
    expect(placeholder('all', 'add', 'Favorites')).toBe('Search to add to Favorites…');
  });
});
