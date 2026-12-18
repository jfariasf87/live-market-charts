// Ported from DegenView src/ui/chart/symbol_picker/search.rs (`Scope`, `PROVIDERS`, `tabs`,
// `placeholder`) (GPL-3.0-only).
// What the picker's grouped tabs list: All, Crypto, Stocks, ETFs, Indices, Commodities, Forex,
// Predictions, and Watchlists (omitted when adding to a watchlist).
import type { SourceId } from '@md/protocol/base';
import type { SearchScope } from '@md/protocol/market';
import { en, type Messages } from '../../i18n/en.ts';

/**
 * Every market connector the picker can list, in server search order.
 */
export const PICKER_SOURCES = [
  'binance',
  'binance_futures',
  'coinbase',
  'okx',
  'kraken',
  'bybit',
  'bybit_perp',
  'hyperliquid',
  'gate',
  'mexc',
  'dex_screener',
  'coin_gecko',
  'frankfurter',
  'polymarket',
  'kalshi',
] as const satisfies readonly SourceId[];

/** Legacy default search scope constant kept for tests. */
export const SEARCH_SCOPE: SearchScope = 'all';

/** The picker tabs, in display order. */
export const SCOPES = [
  'all',
  'crypto',
  'stocks',
  'etfs',
  'indices',
  'commodities',
  'forex',
  'predictions',
  'watchlists',
] as const;
export type Scope = (typeof SCOPES)[number];

export const SCOPE_TITLES: Readonly<Record<Scope, string>> = {
  all: 'All',
  crypto: 'Crypto',
  stocks: 'Stocks',
  etfs: 'ETFs',
  indices: 'Indices',
  commodities: 'Commodities',
  forex: 'Forex',
  predictions: 'Predictions',
  watchlists: 'Watchlists',
};

const PERP_MULTI_ASSET: readonly SourceId[] = ['binance_futures', 'bybit_perp', 'hyperliquid'];

const CRYPTO_SOURCES: readonly SourceId[] = [
  'binance',
  'binance_futures',
  'coinbase',
  'okx',
  'kraken',
  'bybit',
  'bybit_perp',
  'hyperliquid',
  'gate',
  'mexc',
  'dex_screener',
  'coin_gecko',
];

const SCOPE_SOURCES: Readonly<Record<Scope, readonly SourceId[]>> = {
  all: PICKER_SOURCES.filter((s) => s !== 'polymarket' && s !== 'kalshi'),
  crypto: CRYPTO_SOURCES,
  stocks: PERP_MULTI_ASSET,
  etfs: PERP_MULTI_ASSET,
  indices: PERP_MULTI_ASSET,
  commodities: ['frankfurter', ...PERP_MULTI_ASSET],
  forex: ['kraken', 'frankfurter', ...PERP_MULTI_ASSET],
  predictions: ['polymarket', 'kalshi'],
  watchlists: PICKER_SOURCES,
};

/** ISO 3166-1 alpha-2 countries offered in the Stocks country filter (plain codes, never flags). */
export const COUNTRY_OPTIONS = [
  { code: 'US', label: 'US · United States' },
  { code: 'KR', label: 'KR · South Korea' },
  { code: 'JP', label: 'JP · Japan' },
  { code: 'HK', label: 'HK · Hong Kong' },
  { code: 'CN', label: 'CN · China' },
  { code: 'IN', label: 'IN · India' },
  { code: 'DE', label: 'DE · Germany' },
  { code: 'FR', label: 'FR · France' },
  { code: 'NL', label: 'NL · Netherlands' },
  { code: 'TW', label: 'TW · Taiwan' },
] as const;

/** What the picker was opened for: to chart a market, or to add markets to a list. */
export type PickPurpose = 'chart' | 'add';

/** Whether the picker lists `source`'s markets (`Scope::includes`). */
export function isPickerSource(source: SourceId): boolean {
  return (PICKER_SOURCES as readonly SourceId[]).includes(source);
}

/** The venues serving `scope`, in display order. */
export function scopeSources(scope: Scope): readonly SourceId[] {
  return SCOPE_SOURCES[scope];
}

/** Whether `scope` has both spot/stock/reference and perpetual instruments. */
export function scopeSupportsKindFilter(scope: Scope): boolean {
  return (
    scope === 'all' ||
    scope === 'crypto' ||
    scope === 'stocks' ||
    scope === 'etfs' ||
    scope === 'commodities' ||
    scope === 'forex'
  );
}

/** Whether `scope` exposes the country filter (Stocks and ETFs). */
export function scopeSupportsCountryFilter(scope: Scope): boolean {
  return scope === 'stocks' || scope === 'etfs';
}

/** Server `SearchScope` for a picker `Scope` (`watchlists` maps to `'all'`). */
export function serverScopeOf(scope: Scope): SearchScope {
  return scope === 'watchlists' ? 'all' : scope;
}

/** Whether the tab asks the server; Watchlists reads the lists instead (`Scope::searches`). */
export function scopeSearches(scope: Scope): boolean {
  return scope !== 'watchlists';
}

/** The tabs a picker opened for `purpose` offers, in order (`Scope::tabs`). */
export function scopeTabs(purpose: PickPurpose): readonly Scope[] {
  return purpose === 'add' ? SCOPES.filter((scope) => scope !== 'watchlists') : SCOPES;
}

/** What the search box asks for; a picker adding to a list names it (`placeholder`). */
export function placeholder(
  scope: Scope,
  purpose: PickPurpose,
  target: string,
  m: Messages = en,
): string {
  const p = m.symbolSearch.placeholders;
  if (purpose === 'add' && scopeSearches(scope)) return p.addTo(target);
  switch (scope) {
    case 'watchlists':
      return p.watchlists;
    case 'predictions':
      return p.predictions;
    case 'forex':
      return p.forex;
    case 'commodities':
      return p.commodities;
    case 'stocks':
      return p.stocks;
    case 'etfs':
      return p.etfs;
    case 'indices':
      return p.indices;
    default:
      return p.default;
  }
}
