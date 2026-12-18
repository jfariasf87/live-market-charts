// Ported from DegenView src/service/market/coingecko.rs (GPL-3.0-only).
// Pure CoinGecko REST URL builders, `/market_chart` sample parser and folder, and `/search` parser.
import { bucketStartMs, nextBucketStartMs } from '@md/core/market/bucket';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import { dataError, type MarketListing, type ProviderResult } from '../provider/index.ts';

/** Default CoinGecko public REST API base URL. */
export const COINGECKO_REST_BASE_URL = 'https://api.coingecko.com/api/v3';

/** Maximum search hits returned per CoinGecko `/search` query. */
export const COINGECKO_MAX_SEARCH_RESULTS = 20;

/** One `(timestampMs, price)` sample from `/coins/{id}/market_chart`. */
export type CoinGeckoPriceSample = readonly [timeMs: EpochMs, price: number];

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

/** `/coins/{coinId}/market_chart?vs_currency=usd&days={days}` URL. */
export function coingeckoMarketChartUrl(
  coinId: string,
  days: number,
  baseUrl: string = COINGECKO_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  const id = encodeURIComponent(coinId.toLowerCase());
  return `${origin}/coins/${id}/market_chart?vs_currency=usd&days=${days}`;
}

/** `/search?query={q}` URL. */
export function coingeckoSearchUrl(
  query: string,
  baseUrl: string = COINGECKO_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  const encoded = encodeURIComponent(query.trim().toLowerCase());
  return `${origin}/search?query=${encoded}`;
}

/**
 * Parses `/market_chart` JSON `{"prices": [[timestamp_ms, price], ...]}` into ascending samples,
 * skipping rows with non-numeric or null entries (`coingecko.rs::parse_prices`).
 */
export function parseCoinGeckoPrices(body: string): ProviderResult<CoinGeckoPriceSample[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('coin_gecko', errorMessage(error)) };
  }
  if (!isRecord(value) || !Array.isArray(value.prices)) {
    return { ok: false, error: dataError('coin_gecko', 'expected a prices array') };
  }
  const prices: CoinGeckoPriceSample[] = [];
  for (const row of value.prices) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const rawMs = row[0];
    const rawPrice = row[1];
    if (
      typeof rawMs !== 'number' ||
      !Number.isFinite(rawMs) ||
      typeof rawPrice !== 'number' ||
      !Number.isFinite(rawPrice)
    ) {
      continue;
    }
    prices.push([Math.trunc(rawMs), rawPrice]);
  }
  prices.sort((a, b) => a[0] - b[0]);
  return { ok: true, value: prices };
}

/**
 * Folds an ascending price series into candles of `target`, one candle per calendar bucket
 * (`coingecko.rs::fold_prices`).
 *
 * Each candle opens at the previous one's close so the series is continuous and a bucket holding a
 * single sample still gets a body and a direction; only the first candle opens at its own first
 * sample. CoinGecko's `/market_chart` prices have no per-bucket volume, so `volume` is `0`.
 */
export function foldCoinGeckoPrices(
  prices: readonly CoinGeckoPriceSample[],
  target: Timeframe,
): Candle[] {
  const out: Candle[] = [];
  for (const [ms, price] of prices) {
    const bucket = bucketStartMs(target, ms);
    const last = out.at(-1);
    if (last !== undefined && last.openTime === bucket) {
      last.high = Math.max(last.high, price);
      last.low = Math.min(last.low, price);
      last.close = price;
    } else {
      const open = last === undefined ? price : last.close;
      out.push({
        openTime: bucket,
        closeTime: nextBucketStartMs(target, bucket) - 1,
        open,
        high: Math.max(open, price),
        low: Math.min(open, price),
        close: price,
        volume: 0,
      });
    }
  }
  return out;
}

/**
 * Parses `/search?query=...` into protocol `MarketListing`s (`coingecko.rs::search_tickers`),
 * capped at `COINGECKO_MAX_SEARCH_RESULTS` (20).
 */
export function parseCoinGeckoSearch(body: string): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('coin_gecko', errorMessage(error)) };
  }
  if (!isRecord(value) || !Array.isArray(value.coins)) {
    return { ok: true, value: [] };
  }
  const results: MarketListing[] = [];
  for (const coin of value.coins) {
    if (!isRecord(coin)) continue;
    const id = typeof coin.id === 'string' ? coin.id.trim() : '';
    const symbol = typeof coin.symbol === 'string' ? coin.symbol.trim() : '';
    if (id === '' || symbol === '') continue;
    results.push({
      market: { source: 'coin_gecko', symbol: id },
      symbol: symbol.toUpperCase(),
      kind: 'aggregate',
    });
    if (results.length >= COINGECKO_MAX_SEARCH_RESULTS) break;
  }
  return { ok: true, value: results };
}
