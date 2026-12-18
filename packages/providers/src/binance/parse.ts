// Ported from DegenView src/service/market/binance.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// Pure Binance REST URL builders, response parsers and status classification.
import type { Candle, EpochMs } from '@md/protocol/base';
import {
  dataError,
  type MarketListing,
  type ProviderError,
  type ProviderResult,
  type SourceQuote,
  unknownMarketError,
} from '../provider/index.ts';
import { mapHttpStatus } from '../shared/index.ts';
import { finiteNumber, strictNumber } from '../shared/numbers.ts';

/** Default Binance Spot REST API origin. */
export const BINANCE_REST_BASE_URL = 'https://api.binance.com';

/** Dollar-pegged quote assets whose 24h turnover is reported in quote currency (`DOLLAR_QUOTES`). */
const DOLLAR_QUOTES = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'USD'] as const;

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message;
  return String(error);
}

function parseSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function trimTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

/**
 * Classifies an HTTP error status from a symbol-scoped Binance endpoint (`/api/v3/klines` or
 * `/api/v3/ticker/24hr`):
 * - 400 → `unknown_market` (Binance answers an unknown symbol with HTTP 400);
 * - 429 and 418 → `rate_limited` (418 is Binance's IP auto-ban status), carrying `retryAfterMs`;
 * - 451 → `region_blocked` (Binance's restricted-location status);
 * - everything else → `network` with `status`.
 */
export function classifyBinanceStatus(status: number, retryAfterMs?: number): ProviderError {
  if (status === 400) {
    return unknownMarketError('binance', 'The provider answered HTTP 400');
  }
  return mapHttpStatus('binance', status, retryAfterMs);
}

/** Single-request klines URL (`api/v3/klines?symbol=…&interval=…&limit=…`). */
export function binanceKlinesUrl(
  symbol: string,
  interval: string,
  limit: number,
  baseUrl: string = BINANCE_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  return `${origin}/api/v3/klines?symbol=${encodeURIComponent(symbol.toUpperCase())}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
}

/** Time-bounded klines window URL (`api/v3/klines?symbol=…&interval=…&startTime=…&endTime=…&limit=…`). */
export function binanceKlinesRangeUrl(
  symbol: string,
  interval: string,
  startTime: EpochMs,
  endTime: EpochMs,
  limit: number,
  baseUrl: string = BINANCE_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  return `${origin}/api/v3/klines?symbol=${encodeURIComponent(symbol.toUpperCase())}&interval=${encodeURIComponent(interval)}&startTime=${startTime}&endTime=${endTime}&limit=${limit}`;
}

/** Spot market catalog URL (`/api/v3/exchangeInfo`). */
export function binanceExchangeInfoUrl(baseUrl: string = BINANCE_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/api/v3/exchangeInfo`;
}

/**
 * Batch mini-ticker URL (`/api/v3/ticker/24hr?symbols=%5B…%5D&type=MINI`).
 * `symbols` is a JSON array whose brackets, quotes and commas are percent-encoded so every
 * character is URL-safe (`provider.rs::binance_url`).
 */
export function binanceTickerUrl(
  symbols: readonly string[],
  baseUrl: string = BINANCE_REST_BASE_URL,
): string {
  const list = symbols
    .map((symbol) => `%22${encodeURIComponent(symbol.toUpperCase())}%22`)
    .join('%2C');
  return `${trimTrailingSlash(baseUrl)}/api/v3/ticker/24hr?symbols=%5B${list}%5D&type=MINI`;
}

function parseKlineRow(row: unknown): ProviderResult<Candle> {
  if (!Array.isArray(row)) {
    return { ok: false, error: dataError('binance', 'invalid timestamp 0') };
  }
  const openTime = parseSafeInt(row[0]);
  if (openTime === undefined) {
    return { ok: false, error: dataError('binance', 'invalid timestamp 0') };
  }
  const open = strictNumber(row[1]);
  if (open === undefined) {
    return { ok: false, error: dataError('binance', 'invalid field 1') };
  }
  const high = strictNumber(row[2]);
  if (high === undefined) {
    return { ok: false, error: dataError('binance', 'invalid field 2') };
  }
  const low = strictNumber(row[3]);
  if (low === undefined) {
    return { ok: false, error: dataError('binance', 'invalid field 3') };
  }
  const close = strictNumber(row[4]);
  if (close === undefined) {
    return { ok: false, error: dataError('binance', 'invalid field 4') };
  }
  const volume = strictNumber(row[5]);
  if (volume === undefined) {
    return { ok: false, error: dataError('binance', 'invalid field 5') };
  }
  const closeTime = parseSafeInt(row[6]);
  if (closeTime === undefined) {
    return { ok: false, error: dataError('binance', 'invalid timestamp 6') };
  }
  return {
    ok: true,
    value: { openTime, closeTime, open, high, low, close, volume },
  };
}

/** Parses the JSON array returned by Binance `/api/v3/klines` (`binance.rs::parse_klines`). */
export function parseBinanceKlines(body: string): ProviderResult<Candle[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('binance', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('binance', 'expected a candle array') };
  }
  const candles: Candle[] = [];
  for (const row of value) {
    const parsed = parseKlineRow(row);
    if (!parsed.ok) return parsed;
    candles.push(parsed.value);
  }
  return { ok: true, value: candles };
}

/**
 * Parses `/api/v3/exchangeInfo`, keeping only `TRADING` markets that carry `symbol`, `baseAsset`
 * and `quoteAsset` (`binance.rs::parse_pairs`), mapped to protocol `MarketListing`s.
 */
export function parseBinanceExchangeInfo(body: string): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('binance', errorMessage(error)) };
  }
  if (!isRecord(value) || !Array.isArray(value.symbols)) {
    return { ok: true, value: [] };
  }
  const listings: MarketListing[] = [];
  for (const entry of value.symbols) {
    if (!isRecord(entry) || entry.status !== 'TRADING') continue;
    const symbol = typeof entry.symbol === 'string' && entry.symbol !== '' ? entry.symbol : null;
    const base =
      typeof entry.baseAsset === 'string' && entry.baseAsset !== '' ? entry.baseAsset : null;
    const quote =
      typeof entry.quoteAsset === 'string' && entry.quoteAsset !== '' ? entry.quoteAsset : null;
    if (symbol === null || base === null || quote === null) continue;
    listings.push({
      market: { source: 'binance', symbol },
      symbol,
      base,
      quote,
      kind: 'spot',
    });
  }
  return { ok: true, value: listings };
}

/**
 * Parses `/api/v3/ticker/24hr?type=MINI`, keyed by the caller's exact symbol spelling
 * (`provider.rs::parse_binance`). `openPrice` is the rolling 24h reference; dollar-quoted pairs
 * report `quoteVolume` as `quote`, and all other pairs report `volume` as `base`.
 */
export function parseBinanceQuotes(
  body: string,
  symbols: readonly string[],
): ProviderResult<Map<string, SourceQuote>> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('binance', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('binance', 'Unexpected Binance response') };
  }
  const tickers = new Map<string, Record<string, unknown>>();
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.symbol !== 'string') continue;
    tickers.set(entry.symbol.toUpperCase(), entry);
  }

  const quotes = new Map<string, SourceQuote>();
  for (const asked of symbols) {
    const upper = asked.toUpperCase();
    const ticker = tickers.get(upper);
    if (ticker === undefined) continue;

    const price = finiteNumber(ticker.lastPrice);
    if (price === undefined || price <= 0) continue;

    const openPrice = finiteNumber(ticker.openPrice);
    const closeTime = parseSafeInt(ticker.closeTime);
    const dollarQuoted = DOLLAR_QUOTES.some((quote) => upper.endsWith(quote));
    const turnover = dollarQuoted ? finiteNumber(ticker.quoteVolume) : undefined;
    const units = turnover === undefined ? finiteNumber(ticker.volume) : undefined;

    const quote: SourceQuote = {
      price,
      ...(openPrice !== undefined && openPrice > 0 ? { referencePrice: openPrice } : {}),
      ...(turnover !== undefined
        ? { volume24h: turnover, volumeUnit: 'quote' as const }
        : units !== undefined
          ? { volume24h: units, volumeUnit: 'base' as const }
          : {}),
      ...(closeTime !== undefined && closeTime >= 0 ? { time: closeTime } : {}),
    };
    quotes.set(asked, quote);
  }
  return { ok: true, value: quotes };
}
