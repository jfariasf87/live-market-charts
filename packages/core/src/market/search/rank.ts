// Ported from DegenView src/service/market/search_rank.rs and src/service/mod.rs (GPL-3.0-only).
// Which search hit comes first. One rule serves a single provider's list and the merged list of
// every provider the symbol picker asks, so a market sorts the same way in both.
//
// A query names an asset ("btc"), a market ("BTCUSD", "BTC/USD", "BTC-USD" are one query) or a
// company ("apple"). Hits are placed in tiers, best first:
//
// 0. the market itself, or the asset in a dollar quote (every `BTC` market priced in USD, USDT,
//    USDC...), on every exchange that lists it;
// 1. a market whose name begins with the query where the query is its asset plus the start of a
//    dollar quote (`BTCUSD` finds `BTCUSDT`);
// 2. the asset in any other quote (`BTCTRY`, `BTCEUR`, `BTCETH`);
// 3. an asset or company that begins with the query (`BTCB`, `Apple Inc.`);
// 4. anything else that contains it;
// 5. the rest.
//
// Inside a tier the order is the order the providers were asked in, then the quote (the exchange's
// main dollar quote, then USD, USDT, USDC), then the provider's own order.
//
// Protocol boundary note: `@md/protocol/market`'s `SearchResult` stores the provider id under
// `market` (`{ source, symbol }`) and splits an equity's company into `name` instead of joining it
// onto `symbol` with ` — `. `searchResultTicker` and `searchResultCompany` read `name` first and
// still split ` — ` when present so both forms rank identically.
import type { SourceId } from '@md/protocol/base';
import type { AssetClass, SearchResult } from '@md/protocol/market';
import { baseAsset, eqIgnoreAsciiCase, splitOnce } from '../instrument/source.ts';

/** Quotes that read as US dollars, in the order they sort. */
export const DOLLAR_QUOTES = [
  'USD',
  'USDT',
  'USDC',
  'USDS',
  'FDUSD',
  'BUSD',
  'TUSD',
  'USDP',
  'DAI',
] as const;

/** What separates an equity's ticker from its company name in DegenView labels (`NAME_SEPARATOR`). */
export const NAME_SEPARATOR = ' — ';

/** Matches Rust's `!char::is_alphanumeric()` (`Alphabetic` | `General_Category=Number`). */
const NON_ALPHANUMERIC = /[^\p{Alphabetic}\p{Number}]+/gu;

/** The six match tiers, best (`0`) to worst (`5`). */
export type SearchTier = 0 | 1 | 2 | 3 | 4 | 5;

/** The sort key of one hit. */
interface RankKey {
  readonly tier: SearchTier;
  readonly group: number;
  readonly quote: number;
  readonly offset: number;
}

function dollarRank(quote: string): number | undefined {
  for (let index = 0; index < DOLLAR_QUOTES.length; index += 1) {
    const dollar = DOLLAR_QUOTES[index];
    if (dollar !== undefined && eqIgnoreAsciiCase(dollar, quote)) {
      return index;
    }
  }
  return undefined;
}

/** Whether `quote` is a dollar or a dollar-pegged coin (`search_rank::is_dollar_quote`). */
export function isDollarQuote(quote: string): boolean {
  return dollarRank(quote) !== undefined;
}

/**
 * Letters and digits only, upper-cased: `btc/usd`, `BTC-USD` and `BTC USD` are all `BTCUSD`
 * (`search_rank::normalize`).
 */
export function normalizeSearchText(text: string): string {
  return text.replace(NON_ALPHANUMERIC, '').toUpperCase();
}

/**
 * The market's own name, without a company: `AAPL` for both `{ symbol: 'AAPL', name: 'Apple Inc.' }`
 * and `{ symbol: 'AAPL — Apple Inc.' }` (`SearchResult::ticker`).
 */
export function searchResultTicker(result: SearchResult): string {
  const parts = splitOnce(result.symbol, NAME_SEPARATOR);
  return (parts === undefined ? result.symbol : parts[0]).trim();
}

/**
 * The company an equity belongs to, from `result.name` or after ` — ` in `result.symbol`
 * (`SearchResult::company`).
 */
export function searchResultCompany(result: SearchResult): string | undefined {
  const trimmedName = result.name?.trim();
  if (trimmedName !== undefined && trimmedName.length > 0) {
    return trimmedName;
  }
  const parts = splitOnce(result.symbol, NAME_SEPARATOR);
  if (parts === undefined) {
    return undefined;
  }
  const company = parts[1].trim();
  return company.length > 0 ? company : undefined;
}

/**
 * The asset the market trades: the provider's own `base`, else read out of `symbol`
 * (`SearchResult::base_asset`).
 */
export function searchResultBaseAsset(result: SearchResult): string {
  return result.base !== undefined
    ? result.base.toUpperCase()
    : baseAsset(result.market.source, result.symbol);
}

/**
 * `BASE/QUOTE` for a pair, else the symbol: the label portfolios keep for a market
 * (`SearchResult::pair_label`).
 */
export function searchResultPairLabel(result: SearchResult): string {
  return result.base !== undefined && result.quote !== undefined
    ? `${result.base}/${result.quote}`
    : result.symbol;
}

/**
 * The exchange's main dollar quote: `USDT` on Binance, OKX, Bybit, Gate.io, MEXC and the USDT
 * perpetual venues, `USDC` on Hyperliquid, `USD` on Coinbase and Kraken, and `undefined` otherwise.
 */
export function homeDollarQuote(source: SourceId): string | undefined {
  switch (source) {
    case 'binance':
    case 'okx':
    case 'bybit':
    case 'gate':
    case 'mexc':
    case 'binance_futures':
    case 'bybit_perp':
      return 'USDT';
    case 'hyperliquid':
      return 'USDC';
    case 'coinbase':
    case 'kraken':
      return 'USD';
    default:
      return undefined;
  }
}

/**
 * The asset class of `result`, falling back from `kind` when a hit carries no explicit
 * `assetClass` (legacy saved catalogs or tests).
 */
export function searchResultAssetClass(result: SearchResult): AssetClass {
  if (result.assetClass !== undefined) return result.assetClass;
  switch (result.kind) {
    case 'stock':
      return 'stock';
    case 'prediction':
      return 'prediction';
    case 'reference':
      return 'forex';
    case 'index':
      return 'index';
    case 'spot':
    case 'perp':
    case 'dex_pool':
    case 'aggregate':
      return 'crypto';
  }
}

/**
 * An exchange's main dollar quote first, then the other dollar quotes in their own order; a hit
 * with no quote (a coin, a share) after the exchange pairs; other quotes last.
 */
function quoteOrder(result: SearchResult): number {
  const quote = result.quote;
  if (quote === undefined) {
    return DOLLAR_QUOTES.length + 1;
  }
  const home = homeDollarQuote(result.market.source);
  if (home !== undefined && eqIgnoreAsciiCase(home, quote)) {
    return 0;
  }
  const rank = dollarRank(quote);
  return rank === undefined ? DOLLAR_QUOTES.length + 2 : rank + 1;
}

/** The match tier of `result` against an already-normalized non-empty `needle`. */
function matchTier(result: SearchResult, needle: string): SearchTier {
  const ticker = normalizeSearchText(searchResultTicker(result));
  const base = normalizeSearchText(searchResultBaseAsset(result));
  const pair = result.quote !== undefined ? `${base}${normalizeSearchText(result.quote)}` : ticker;
  const companyText = searchResultCompany(result);
  const company = companyText !== undefined ? normalizeSearchText(companyText) : '';
  // A coin or a share has no quote; it is priced in dollars.
  const dollar = result.quote === undefined || isDollarQuote(result.quote);

  if (pair === needle || ticker === needle || (base === needle && dollar)) {
    return 0;
  }
  if (dollar && needle.startsWith(base) && pair.startsWith(needle)) {
    return 1;
  }
  if (base === needle) {
    return 2;
  }
  if (base.startsWith(needle) || pair.startsWith(needle) || company.startsWith(needle)) {
    return 3;
  }
  if (pair.includes(needle) || ticker.includes(needle) || company.includes(needle)) {
    return 4;
  }
  return 5;
}

function rankKeyOf(result: SearchResult, needle: string, group: number, offset: number): RankKey {
  if (needle.length === 0) {
    return { tier: 0, group, quote: 0, offset };
  }
  return {
    tier: matchTier(result, needle),
    group,
    quote: quoteOrder(result),
    offset,
  };
}

function compareKeys(a: RankKey, b: RankKey): number {
  return a.tier - b.tier || a.group - b.group || a.quote - b.quote || a.offset - b.offset;
}

/**
 * One provider's hits, best first. Hits that rank alike keep the provider's order
 * (`search_rank::rank_results`). Input is left untouched.
 */
export function rankResults(results: readonly SearchResult[], query: string): SearchResult[] {
  return mergeRanked([results], query);
}

/**
 * The hits of several providers as one list (`search_rank::merge_ranked`). `groups` are in the
 * order the providers were asked, which breaks ties between exchanges that list the same market.
 * Inputs are left untouched.
 */
export function mergeRanked(
  groups: readonly (readonly SearchResult[])[],
  query: string,
): SearchResult[] {
  const needle = normalizeSearchText(query);
  const keyed: { readonly key: RankKey; readonly result: SearchResult }[] = [];
  for (let group = 0; group < groups.length; group += 1) {
    const results = groups[group];
    if (results === undefined) {
      continue;
    }
    for (let offset = 0; offset < results.length; offset += 1) {
      const result = results[offset];
      if (result === undefined) {
        continue;
      }
      keyed.push({ key: rankKeyOf(result, needle, group, offset), result });
    }
  }
  keyed.sort((a, b) => compareKeys(a.key, b.key));
  return keyed.map((entry) => entry.result);
}
