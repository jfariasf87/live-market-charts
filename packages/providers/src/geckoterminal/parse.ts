// Ported from DegenView src/service/market/geckoterminal.rs and src/service/market/dexscreener.rs
// (GPL-3.0-only).
// Pure GeckoTerminal OHLCV/pool URL builders, parsers, gap-filling/calendar-folding shaper,
// quote-side flip detection, and DEXScreener pool search parser.
import { baseCount, type FoldPlan, fillGaps, foldWithPlan } from '@md/core/market/bucket';
import { rankResults } from '@md/core/market/search';
import { nominalMs, timeframeParts } from '@md/core/market/timeframe';
import type { Candle, EpochMs } from '@md/protocol/base';
import {
  dataError,
  type MarketListing,
  otherError,
  type ProviderResult,
} from '../provider/index.ts';
import { strictNumber } from '../shared/numbers.ts';

/** Default GeckoTerminal public API v2 base URL. */
export const GECKOTERMINAL_REST_BASE_URL = 'https://api.geckoterminal.com/api/v2';

/** Default DEXScreener public search API base URL. */
export const DEXSCREENER_REST_BASE_URL = 'https://api.dexscreener.com/latest/dex';

/** The most candles one GeckoTerminal OHLCV request returns (`GECKOTERMINAL_PAGE`). */
export const GECKOTERMINAL_PAGE = 1_000;

/** How far back GeckoTerminal's free OHLCV API reaches, in days (`GECKOTERMINAL_HISTORY_DAYS`). */
export const GECKOTERMINAL_HISTORY_DAYS = 180;

/** Maximum search hits returned per DEXScreener `/search` query. */
export const GECKOTERMINAL_MAX_SEARCH_RESULTS = 20;

/**
 * Which token of a pool a chart follows (`geckoterminal::Side`). GeckoTerminal serves a pool's
 * candles for its base token unless asked for `token=quote`, and names the base by the token
 * contracts' order on chain, so a pool can list the stablecoin first ("USDT / MCADE"). DEXScreener
 * always puts the traded token first, so such a pool flips to `'quote'`.
 */
export type PoolSide = 'base' | 'quote';

/** GeckoTerminal OHLCV path timeframe unit (`minute`, `hour`, `day`). */
export type GeckoTerminalApiTimeframe = 'minute' | 'hour' | 'day';

/**
 * What one GeckoTerminal OHLCV request asks for: the native bucket a timeframe is made from and
 * how many of them (`geckoterminal::Window`).
 */
export interface GeckoTerminalWindow {
  readonly plan: FoldPlan;
  /** GeckoTerminal's `timeframe` (`minute`, `hour`, `day`). */
  readonly timeframe: GeckoTerminalApiTimeframe;
  /** GeckoTerminal's `aggregate` parameter for `timeframe`. */
  readonly aggregate: number;
  /** Number of native candles requested, clamped to `[1, GECKOTERMINAL_PAGE]`. */
  readonly fetchLimit: number;
  /** Nominal length of one native bucket in milliseconds. */
  readonly bucketMs: number;
}

/**
 * Tokens a pool is priced in rather than traded for: stablecoins and wrapped native coins
 * (`geckoterminal::QUOTE_ASSETS`).
 */
export const GECKOTERMINAL_QUOTE_ASSETS = [
  'USDT',
  'USDC',
  'USDC.E',
  'DAI',
  'USDE',
  'USDS',
  'FDUSD',
  'TUSD',
  'PYUSD',
  'BUSD',
  'USD1',
  'WETH',
  'ETH',
  'WBNB',
  'BNB',
  'WSOL',
  'SOL',
  'WAVAX',
  'WPOL',
  'WMATIC',
] as const;

const QUOTE_ASSET_SET: ReadonlySet<string> = new Set(GECKOTERMINAL_QUOTE_ASSETS);

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message;
  return String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function trimTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

/** Builds a `GeckoTerminalWindow` from a fold plan and target candle limit (`Window::new`). */
export function createGeckoTerminalWindow(plan: FoldPlan, limit: number): GeckoTerminalWindow {
  const base = timeframeParts(plan.base);
  const timeframe: GeckoTerminalApiTimeframe =
    base.unit === 'minute' ? 'minute' : base.unit === 'hour' ? 'hour' : 'day';
  const fetchLimit = Math.min(Math.max(baseCount(plan, limit), 1), GECKOTERMINAL_PAGE);
  return {
    plan,
    timeframe,
    aggregate: base.count,
    fetchLimit,
    bucketMs: nominalMs(plan.base),
  };
}

/**
 * Native buckets with their gaps filled flat up to `nowMs`, then folded to the target timeframe on
 * the calendar when coarser, oldest first (`geckoterminal::shape`).
 */
export function shapeGeckoTerminalCandles(
  raw: readonly Candle[],
  window: GeckoTerminalWindow,
  nowMs: EpochMs,
): Candle[] {
  const sorted = [...raw].sort((a, b) => a.openTime - b.openTime);
  // Matches Rust `Vec::dedup_by_key`: keep the first candle for each open time.
  const deduped: Candle[] = [];
  for (const candle of sorted) {
    if (deduped.at(-1)?.openTime !== candle.openTime) {
      deduped.push(candle);
    }
  }
  const truncated = deduped.length >= window.fetchLimit;
  const filled = fillGaps(deduped, window.bucketMs, nowMs);
  return foldWithPlan(window.plan, filled, truncated);
}

/** GeckoTerminal OHLCV URL (`/networks/{network}/pools/{pool}/ohlcv/{timeframe}?…`). */
export function geckoterminalOhlcvUrl(
  network: string,
  pool: string,
  side: PoolSide,
  window: GeckoTerminalWindow,
  beforeSeconds?: number,
  baseUrl: string = GECKOTERMINAL_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  let url = `${origin}/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/${window.timeframe}?aggregate=${window.aggregate}&limit=${window.fetchLimit}&currency=usd`;
  if (side === 'quote') {
    url += '&token=quote';
  }
  if (beforeSeconds !== undefined) {
    url += `&before_timestamp=${beforeSeconds}`;
  }
  return url;
}

/** GeckoTerminal pool metadata URL (`/networks/{network}/pools/{pool}?include=base_token,quote_token`). */
export function geckoterminalPoolUrl(
  network: string,
  pool: string,
  baseUrl: string = GECKOTERMINAL_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  return `${origin}/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}?include=base_token,quote_token`;
}

/** GeckoTerminal pool-search URL (`/search/pools?query={pairAddress}`). */
export function geckoterminalPoolSearchUrl(
  pairAddress: string,
  baseUrl: string = GECKOTERMINAL_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  return `${origin}/search/pools?query=${encodeURIComponent(pairAddress)}`;
}

/** DEXScreener search URL (`/search?q={q}`). */
export function dexscreenerSearchUrl(
  query: string,
  baseUrl: string = DEXSCREENER_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  return `${origin}/search?q=${encodeURIComponent(query.trim().toLowerCase())}`;
}

/**
 * Parses GeckoTerminal OHLCV JSON (`data.attributes.ohlcv_list`: `[timestamp_s, o, h, l, c, vol]`)
 * into candles (`geckoterminal::parse_ohlcv`). A bucket closes 1 ms before the next opens.
 */
export function parseGeckoTerminalOhlcv(body: string, bucketMs: number): ProviderResult<Candle[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('dex_screener', errorMessage(error)) };
  }
  const data = isRecord(value) && isRecord(value.data) ? value.data : undefined;
  const attributes = data !== undefined && isRecord(data.attributes) ? data.attributes : undefined;
  const rows =
    attributes !== undefined && Array.isArray(attributes.ohlcv_list)
      ? attributes.ohlcv_list
      : undefined;
  if (rows === undefined) {
    return { ok: false, error: otherError('dex_screener', 'No chart data for this pool') };
  }

  const candles: Candle[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const seconds = row[0];
    const open = row[1];
    const high = row[2];
    const low = row[3];
    const close = row[4];
    if (
      typeof seconds !== 'number' ||
      !Number.isFinite(seconds) ||
      typeof open !== 'number' ||
      !Number.isFinite(open) ||
      typeof high !== 'number' ||
      !Number.isFinite(high) ||
      typeof low !== 'number' ||
      !Number.isFinite(low) ||
      typeof close !== 'number' ||
      !Number.isFinite(close)
    ) {
      continue;
    }
    const rawVolume = row[5];
    const volume = typeof rawVolume === 'number' && Number.isFinite(rawVolume) ? rawVolume : 0;
    const openTime = Math.trunc(seconds * 1_000);
    candles.push({
      openTime,
      closeTime: openTime + bucketMs - 1,
      open,
      high,
      low,
      close,
      volume,
    });
  }
  return { ok: true, value: candles };
}

/** Whether `symbol` is a stablecoin or wrapped native quote asset (`geckoterminal::is_quote_asset`). */
export function isQuoteAsset(symbol: string): boolean {
  return QUOTE_ASSET_SET.has(symbol.trim().toUpperCase());
}

/**
 * The side of a pool holding the token being traded (`geckoterminal::traded_side`): `'quote'` only
 * when the base is a quote asset and the quote is not. A pool of two quote assets (ETH / USDC) or
 * two traded tokens keeps `'base'`.
 */
export function tradedSide(baseSymbol: string, quoteSymbol: string): PoolSide {
  return isQuoteAsset(baseSymbol) && !isQuoteAsset(quoteSymbol) ? 'quote' : 'base';
}

/**
 * `(base, quote)` token symbols of a pool from `/pools/{pool}?include=base_token,quote_token`
 * (`geckoterminal::parse_pool_symbols`).
 */
export function parsePoolSymbols(body: string): readonly [base: string, quote: string] | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isRecord(value) || !isRecord(value.data) || !isRecord(value.data.relationships)) {
    return null;
  }
  const relationships = value.data.relationships;
  const readTokenId = (key: string): string | undefined => {
    const rel = relationships[key];
    if (!isRecord(rel) || !isRecord(rel.data)) return undefined;
    return typeof rel.data.id === 'string' ? rel.data.id : undefined;
  };
  const baseId = readTokenId('base_token');
  const quoteId = readTokenId('quote_token');
  if (baseId === undefined || quoteId === undefined || !Array.isArray(value.included)) {
    return null;
  }
  const findSymbol = (id: string): string | undefined => {
    for (const token of value.included as unknown[]) {
      if (!isRecord(token) || token.id !== id) continue;
      if (isRecord(token.attributes) && typeof token.attributes.symbol === 'string') {
        return token.attributes.symbol;
      }
    }
    return undefined;
  };
  const base = findSymbol(baseId);
  const quote = findSymbol(quoteId);
  return base !== undefined && quote !== undefined ? [base, quote] : null;
}

/**
 * Extracts a pool's GeckoTerminal network id from `/search/pools?query={pairAddress}`
 * (`geckoterminal::lookup_network`).
 */
export function parsePoolNetwork(body: string, pairAddress: string): ProviderResult<string> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('dex_screener', errorMessage(error)) };
  }
  const key = pairAddress.toLowerCase();
  const suffix = `_${key}`;
  const pools = isRecord(value) && Array.isArray(value.data) ? value.data : [];

  for (const pool of pools) {
    if (!isRecord(pool) || typeof pool.id !== 'string') continue;
    const id = pool.id;
    const address =
      isRecord(pool.attributes) && typeof pool.attributes.address === 'string'
        ? pool.attributes.address
        : '';
    const idLower = id.toLowerCase();
    const matches = address.toLowerCase() === key || idLower.endsWith(suffix);
    if (!matches) continue;

    const position = idLower.lastIndexOf(suffix);
    if (position > 0) {
      return { ok: true, value: id.slice(0, position) };
    }
  }
  return { ok: false, error: otherError('dex_screener', 'Pool not indexed by GeckoTerminal') };
}

/**
 * Parses DEXScreener `/search?q=...` (`dexscreener.rs::parse_search`), deduplicating by
 * `BASE/QUOTE` symbol keeping the highest-liquidity pool, ranking with `@md/core/market/search`,
 * and capping at `GECKOTERMINAL_MAX_SEARCH_RESULTS` (20).
 */
export function parseDexScreenerSearch(
  body: string,
  query: string,
): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('dex_screener', errorMessage(error)) };
  }

  const pairs = isRecord(value) && Array.isArray(value.pairs) ? value.pairs : [];
  const byPair = new Map<string, { readonly liquidity: number; readonly result: MarketListing }>();

  for (const pair of pairs) {
    if (!isRecord(pair)) continue;
    const baseToken = isRecord(pair.baseToken) ? pair.baseToken : undefined;
    const quoteToken = isRecord(pair.quoteToken) ? pair.quoteToken : undefined;
    const rawBase =
      baseToken !== undefined && typeof baseToken.symbol === 'string'
        ? baseToken.symbol.trim()
        : '';
    const rawQuote =
      quoteToken !== undefined && typeof quoteToken.symbol === 'string'
        ? quoteToken.symbol.trim()
        : '';
    const pairAddress = typeof pair.pairAddress === 'string' ? pair.pairAddress.trim() : '';
    if (rawBase === '' || rawQuote === '' || pairAddress === '') continue;

    const base = rawBase.toUpperCase();
    const quote = rawQuote.toUpperCase();
    const key = `${base}/${quote}`;
    const rawLiquidity =
      isRecord(pair.liquidity) &&
      typeof pair.liquidity.usd === 'number' &&
      Number.isFinite(pair.liquidity.usd)
        ? pair.liquidity.usd
        : 0;
    const price = strictNumber(pair.priceUsd);

    const existing = byPair.get(key);
    if (existing !== undefined && existing.liquidity >= rawLiquidity) {
      continue;
    }

    const result: MarketListing = {
      market: { source: 'dex_screener', symbol: pairAddress },
      symbol: key,
      base,
      quote,
      kind: 'dex_pool',
      ...(price !== undefined ? { price } : {}),
    };
    byPair.set(key, { liquidity: rawLiquidity, result });
  }

  const sorted = [...byPair.values()].sort((a, b) => b.liquidity - a.liquidity);
  const ranked = rankResults(
    sorted.map((entry) => entry.result),
    query,
  );
  return { ok: true, value: ranked.slice(0, GECKOTERMINAL_MAX_SEARCH_RESULTS) };
}
