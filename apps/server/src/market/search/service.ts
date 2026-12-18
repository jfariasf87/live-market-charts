// Ported from DegenView src/ui/chart/symbol_picker/search.rs (`Scope`, `PROVIDERS`,
// `PREDICTION_PROVIDERS`, `popular`), src/ui/chart/picker_kit/suggestions.rs and each exchange's
// `search_tickers` (GPL-3.0-only).
// The server's grouped market search: every enabled provider of a scope asked at once, filtered by
// asset class, country and instrument kind (`spot | perp`), each keeping its best hits after
// ranking, and merged into one ranked list (`search_rank::merge_ranked`). A failing provider is
// reported without hiding the others; a disabled provider is never called.
import { withoutHiddenControls } from '@md/core/format';
import { mergeRanked, rankResults, searchResultAssetClass } from '@md/core/market/search';
import type { SourceId } from '@md/protocol/base';
import {
  type AssetClass,
  type ProviderFailure,
  type SearchInstrumentFilter,
  type SearchQuery,
  type SearchResponse,
  SearchResult,
  type SearchScope,
} from '@md/protocol/market';
import type {
  FetchOptions,
  MarketListing,
  MarketProvider,
  ProviderError,
  ProviderResult,
} from '@md/providers/provider';
import type { Clock } from '../../contracts/clock.ts';
import type { Logger } from '../../contracts/logger.ts';
import type { ProviderSourceInput } from '../candles/service.ts';
import { Catalog, type CatalogStore } from './catalog.ts';
import { matchingListings, searchNeedle } from './matching.ts';

/**
 * The market providers in the order they are asked, which is also the order exchanges that list
 * the same market appear in (`PROVIDERS`).
 */
export const SEARCH_PROVIDERS: readonly SourceId[] = Object.freeze([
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
  'alpaca',
  'coin_market_cap',
]);

/** The prediction markets, in the order their answers are listed (`PREDICTION_PROVIDERS`). */
export const PREDICTION_PROVIDERS: readonly SourceId[] = Object.freeze(['polymarket', 'kalshi']);

/** Sources that list multi-asset TradFi perpetuals in addition to crypto perpetuals. */
const PERP_MULTI_ASSET_PROVIDERS: readonly SourceId[] = [
  'binance_futures',
  'bybit_perp',
  'hyperliquid',
];

/**
 * Whether a scope's tab asks `source` (`Scope::includes`). Prediction markets and CoinMarketCap
 * gauges never leak into the `all`, `crypto` or `stocks` tabs.
 */
export function scopeIncludes(scope: SearchScope, source: SourceId): boolean {
  switch (scope) {
    case 'all':
      return SEARCH_PROVIDERS.includes(source) && source !== 'coin_market_cap';
    case 'crypto':
      return (
        SEARCH_PROVIDERS.includes(source) &&
        source !== 'alpaca' &&
        source !== 'frankfurter' &&
        source !== 'coin_market_cap'
      );
    case 'stocks':
      return source === 'alpaca' || PERP_MULTI_ASSET_PROVIDERS.includes(source);
    case 'etfs':
      return source === 'alpaca' || PERP_MULTI_ASSET_PROVIDERS.includes(source);
    case 'indices':
      return PERP_MULTI_ASSET_PROVIDERS.includes(source) || source === 'coin_market_cap';
    case 'commodities':
      return PERP_MULTI_ASSET_PROVIDERS.includes(source) || source === 'frankfurter';
    case 'forex':
      return (
        source === 'kraken' ||
        source === 'frankfurter' ||
        PERP_MULTI_ASSET_PROVIDERS.includes(source)
      );
    case 'predictions':
      return PREDICTION_PROVIDERS.includes(source);
  }
}

function scopeAssetClass(scope: SearchScope): AssetClass | undefined {
  switch (scope) {
    case 'all':
      return undefined;
    case 'crypto':
      return 'crypto';
    case 'stocks':
      return 'stock';
    case 'etfs':
      return 'etf';
    case 'indices':
      return 'index';
    case 'commodities':
      return 'commodity';
    case 'forex':
      return 'forex';
    case 'predictions':
      return 'prediction';
  }
}

function matchesKind(hit: SearchResult, kind: SearchInstrumentFilter | undefined): boolean {
  if (kind === undefined) return true;
  if (kind === 'perp') return hit.kind === 'perp';
  return hit.kind !== 'perp';
}

function matchesScopeAndFilters(
  hit: SearchResult,
  scope: SearchScope,
  country: string | undefined,
  kind: SearchInstrumentFilter | undefined,
): boolean {
  const wantedClass = scopeAssetClass(scope);
  if (wantedClass !== undefined && searchResultAssetClass(hit) !== wantedClass) {
    return false;
  }
  if (!matchesKind(hit, kind)) {
    return false;
  }
  if (country !== undefined && country !== '') {
    const target = country.toUpperCase();
    const hitCountry = (hit.country ?? (hit.market.source === 'alpaca' ? 'US' : '')).toUpperCase();
    if (hitCountry !== target) return false;
  }
  return true;
}

/** The largest crypto assets and US shares an empty query offers (`picker_kit::suggestions`). */
export const CRYPTO_SUGGESTIONS = [
  'BTC',
  'ETH',
  'SOL',
  'BNB',
  'XRP',
  'ADA',
  'DOGE',
  'AVAX',
  'DOT',
  'LINK',
] as const;
export const STOCK_SUGGESTIONS = [
  'AAPL',
  'MSFT',
  'NVDA',
  'AMZN',
  'GOOGL',
  'META',
  'TSLA',
  'SPY',
  'QQQ',
  'AMD',
] as const;
const FOREX_SUGGESTIONS = [
  ['EUR', 'USD', 'Euro / US Dollar'],
  ['GBP', 'USD', 'British Pound / US Dollar'],
  ['USD', 'JPY', 'US Dollar / Japanese Yen'],
  ['USD', 'CHF', 'US Dollar / Swiss Franc'],
  ['USD', 'CAD', 'US Dollar / Canadian Dollar'],
  ['AUD', 'USD', 'Australian Dollar / US Dollar'],
] as const;
const COMMODITY_SUGGESTIONS = [
  ['XAU', 'USD', 'Gold (Troy Ounce) / US Dollar'],
  ['XAG', 'USD', 'Silver (Troy Ounce) / US Dollar'],
  ['XPT', 'USD', 'Platinum (Troy Ounce) / US Dollar'],
  ['XPD', 'USD', 'Palladium (Troy Ounce) / US Dollar'],
] as const;

/**
 * Markets offered before anything is typed (`popular`): spot crypto, perpetuals, US stocks, ETFs,
 * forex reference rates and precious metals.
 */
export function popular(): SearchResult[] {
  const crypto = CRYPTO_SUGGESTIONS.map(
    (base): SearchResult => ({
      market: { source: 'binance', symbol: `${base}USDT` },
      symbol: `${base}USDT`,
      base,
      quote: 'USDT',
      kind: 'spot',
      assetClass: 'crypto',
    }),
  );
  const cryptoPerps: SearchResult[] = ['BTC', 'ETH', 'SOL'].map((base) => ({
    market: { source: 'binance_futures', symbol: `${base}USDT` },
    symbol: `${base}/USDT`,
    base,
    quote: 'USDT',
    kind: 'perp',
    assetClass: 'crypto',
    currency: 'USDT',
    trades24_7: true,
  }));
  const stocks = STOCK_SUGGESTIONS.map(
    (ticker): SearchResult => ({
      market: { source: 'alpaca', symbol: ticker },
      symbol: ticker,
      kind: 'stock',
      assetClass: ticker === 'SPY' || ticker === 'QQQ' ? 'etf' : 'stock',
      country: 'US',
      currency: 'USD',
    }),
  );
  const forex = FOREX_SUGGESTIONS.map(
    ([base, quote, name]): SearchResult => ({
      market: { source: 'frankfurter', symbol: `${base}/${quote}` },
      symbol: `${base}/${quote}`,
      base,
      quote,
      name,
      kind: 'reference',
      assetClass: 'forex',
      currency: quote,
      trades24_7: false,
    }),
  );
  const commodities = COMMODITY_SUGGESTIONS.map(
    ([base, quote, name]): SearchResult => ({
      market: { source: 'frankfurter', symbol: `${base}/${quote}` },
      symbol: `${base}/${quote}`,
      base,
      quote,
      name,
      kind: 'reference',
      assetClass: 'commodity',
      currency: quote,
      trades24_7: false,
    }),
  );
  return [...crypto, ...cryptoPerps, ...stocks, ...forex, ...commodities];
}

/** Each provider keeps its first 20 hits after ranking (30 for stocks), so its dollar markets are never cut off. */
function keptOf(source: SourceId): number {
  return source === 'alpaca' ? 30 : 20;
}

/** The most hits a response lists. */
const MAX_RESULTS = 500;

/** `text` without hidden controls, or `fallback` when nothing else is left of it (never in practice). */
function shownText(text: string, fallback: string, lines = false): string {
  const shown = withoutHiddenControls(text, lines);
  return shown === '' ? fallback : shown;
}

/**
 * A hit as the app shows it and keeps it: what a provider wrote of a market (a token's name and
 * symbol, a DEX pair's, a prediction event's title and rules) without the controls and
 * text-direction characters that make one market read as another (`\u{202E}TDSU Tether` reads
 * `rehteT USDT`). The market's id (`market.symbol`) is the provider's own and is never changed:
 * the provider is asked for it exactly as it gave it.
 */
function shownListing(hit: MarketListing): MarketListing {
  const fallback = hit.market.symbol;
  const { event } = hit;
  return {
    ...hit,
    symbol: shownText(hit.symbol, fallback),
    ...(hit.name === undefined ? {} : { name: shownText(hit.name, fallback) }),
    ...(hit.base === undefined || hit.quote === undefined
      ? {}
      : { base: shownText(hit.base, '?'), quote: shownText(hit.quote, '?') }),
    ...(hit.currency === undefined ? {} : { currency: shownText(hit.currency, '?') }),
    ...(hit.exchange === undefined ? {} : { exchange: shownText(hit.exchange, '?') }),
    ...(event === undefined
      ? {}
      : {
          event: {
            ...event,
            title: shownText(event.title, fallback),
            stats: {
              ...event.stats,
              ...(event.stats.category === undefined
                ? {}
                : { category: shownText(event.stats.category, '?') }),
              ...(event.stats.about === undefined
                ? {}
                : { about: shownText(event.stats.about, '?', true) }),
            },
          },
        }),
  };
}
/** The longest message a failure carries. */
const MAX_FAILURE_CHARS = 500;

export interface SearchService {
  search(query: SearchQuery, options: FetchOptions): Promise<SearchResponse>;
}

export interface SearchServiceOptions {
  readonly providers: ProviderSourceInput;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Where the listed catalogs outlive a restart; memory only without one. */
  readonly catalogStore?: CatalogStore;
  /** Whether a connector is currently enabled in Settings. */
  readonly isEnabled?: (source: SourceId) => boolean;
  /** Optional hook to record provider health from search responses. */
  readonly onProviderOutcome?: (source: SourceId, error?: ProviderError) => void;
}

function providerMap(input: ProviderSourceInput): Map<SourceId, MarketProvider> {
  if (input instanceof Map) return new Map(input);
  if (Array.isArray(input)) return new Map(input.map((provider) => [provider.source, provider]));
  return new Map(
    Object.entries(input).filter(
      (entry): entry is [SourceId, MarketProvider] => entry[1] !== undefined,
    ),
  );
}

/** A saved list, kept only when every row still reads as a listing. */
function reviveListings(items: readonly unknown[]): readonly MarketListing[] | undefined {
  const listings: MarketListing[] = [];
  for (const item of items) {
    const parsed = SearchResult.safeParse(item);
    if (!parsed.success) return undefined;
    listings.push(parsed.data);
  }
  return listings;
}

function failureOf(source: SourceId, error: ProviderError): ProviderFailure {
  const message = error.message.trim() === '' ? 'The provider failed' : error.message;
  return { source, kind: error.kind, message: message.slice(0, MAX_FAILURE_CHARS) };
}

/** The grouped search over `options.providers`. */
export function createSearchService(options: SearchServiceOptions): SearchService {
  const providers = providerMap(options.providers);
  const log = options.logger.child({ module: 'search' });
  const isEnabled = (source: SourceId): boolean =>
    options.isEnabled === undefined ? true : options.isEnabled(source);
  const catalogs = new Map<SourceId, Catalog<MarketListing>>();
  const catalogOf = (source: SourceId): Catalog<MarketListing> => {
    let catalog = catalogs.get(source);
    if (catalog === undefined) {
      catalog = new Catalog(source, options.clock, reviveListings, options.catalogStore);
      catalogs.set(source, catalog);
    }
    return catalog;
  };

  /** One provider's best hits for `text` (`search_tickers`), filtered to `scope`/`country`/`kind`. */
  const answerOf = async (
    provider: MarketProvider,
    text: string,
    scope: SearchScope,
    country: string | undefined,
    kind: SearchInstrumentFilter | undefined,
    fetchOptions: FetchOptions,
  ): Promise<ProviderResult<readonly MarketListing[]>> => {
    const { source, markets } = provider;
    if (markets.kind === 'listed') {
      const listed = await catalogOf(source).get(() => markets.list(fetchOptions));
      if (!listed.ok) return listed;
      const scoped = listed.value.filter((hit) =>
        matchesScopeAndFilters(hit, scope, country, kind),
      );
      if (text === '') {
        return { ok: true, value: scoped.slice(0, keptOf(source)) };
      }
      const needle = searchNeedle(source, text);
      if (needle === '') return { ok: true, value: [] };
      const hits = matchingListings(scoped, needle);
      // Kraken ranks by the name it reads, so `xbtusd` ranks its `BTC/USD` as an exact market.
      return {
        ok: true,
        value: rankResults(hits, source === 'kraken' ? needle : text).slice(0, keptOf(source)),
      };
    }
    const found = await markets.search(text, fetchOptions);
    if (!found.ok) return found;
    const scoped = found.value.filter((hit) => matchesScopeAndFilters(hit, scope, country, kind));
    if (PREDICTION_PROVIDERS.includes(source)) return { ok: true, value: scoped };
    return {
      ok: true,
      value:
        text === ''
          ? scoped.slice(0, keptOf(source))
          : rankResults(scoped, text).slice(0, keptOf(source)),
    };
  };

  return {
    async search(query: SearchQuery, fetchOptions: FetchOptions): Promise<SearchResponse> {
      const scope = query.scope ?? 'all';
      const text = query.q?.trim() ?? '';
      const order = scope === 'predictions' ? PREDICTION_PROVIDERS : SEARCH_PROVIDERS;
      const asked = order.filter(
        (source) =>
          scopeIncludes(scope, source) &&
          (query.source === undefined || query.source === source) &&
          isEnabled(source) &&
          providers.has(source),
      );

      if (text === '' && scope !== 'predictions') {
        const results = popular().filter(
          (hit) =>
            asked.includes(hit.market.source) &&
            matchesScopeAndFilters(hit, scope, query.country, query.kind),
        );
        return { results, failures: [] };
      }

      const answers = await Promise.all(
        asked.map(async (source) => {
          const provider = providers.get(source);
          if (provider === undefined) return { source, result: { ok: true, value: [] } as const };
          try {
            const result = await answerOf(
              provider,
              text,
              scope,
              query.country,
              query.kind,
              fetchOptions,
            );
            options.onProviderOutcome?.(source, result.ok ? undefined : result.error);
            return { source, result };
          } catch (error) {
            log.error({ source, err: String(error) }, 'Search failed');
            const message = error instanceof Error ? error.message : String(error);
            const err: ProviderError = { kind: 'other', source, message };
            options.onProviderOutcome?.(source, err);
            return { source, result: { ok: false, error: err } as const };
          }
        }),
      );
      const failures: ProviderFailure[] = [];
      const groups: (readonly MarketListing[])[] = [];
      for (const { source, result } of answers) {
        if (result.ok) groups.push(result.value);
        else failures.push(failureOf(source, result.error));
      }
      const results =
        scope === 'predictions' || text === '' ? groups.flat() : mergeRanked(groups, text);
      return { results: results.slice(0, MAX_RESULTS).map(shownListing), failures };
    },
  };
}
