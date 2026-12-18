// Ported from DegenView src/service/market/bybit.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// Pure Bybit Spot REST URL builders, interval/symbol helpers, response parsers and error mapping.
import { nextBucketStartMs } from '@md/core/market/bucket';
import { apiSymbol } from '@md/core/market/instrument';
import { sourceNatives } from '@md/core/market/natives';
import { nominalMs, timeframeLabel } from '@md/core/market/timeframe';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import {
  dataError,
  type MarketListing,
  otherError,
  type ProviderError,
  type ProviderResult,
  type SourceQuote,
  statusError,
} from '../provider/index.ts';
import { mapHttpStatus } from '../shared/index.ts';
import { finiteNumber, strictNumber } from '../shared/numbers.ts';

/** Default Bybit Spot REST API origin. */
export const BYBIT_REST_BASE_URL = 'https://api.bybit.com';

/** Bybit's native candle intervals (`sourceNatives('bybit')`). */
export const BYBIT_NATIVES: readonly Timeframe[] = sourceNatives('bybit');

const BYBIT_NATIVE_SET: ReadonlySet<Timeframe> = new Set(BYBIT_NATIVES);

/** Dollar-pegged quote assets whose 24h turnover is reported in quote currency (`DOLLAR_QUOTES`). */
const DOLLAR_QUOTES = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'USD'] as const;

const STRICT_INT_RE = /^-?\d+$/;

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

/** Strict integer string parser matching Rust `str::parse::<i64>()` for kline timestamps. */
function parseStrictIntString(value: unknown): number | undefined {
  if (typeof value !== 'string' || !STRICT_INT_RE.test(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function parseSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

/**
 * Bybit's `interval` token for a candle length it serves itself: minutes (`"1"`, `"60"`, `"720"`),
 * or `"D"`, `"W"` and `"M"` (`bybit.rs::interval`). Returns `undefined` for non-native lengths.
 */
export function bybitInterval(timeframe: Timeframe): string | undefined {
  const canonical = timeframeLabel(timeframe);
  if (!BYBIT_NATIVE_SET.has(canonical)) return undefined;
  if (canonical === '1D') return 'D';
  if (canonical === '1W') return 'W';
  if (canonical === '1M') return 'M';
  return String(nominalMs(canonical) / 60_000);
}

const BYBIT_INTERVAL_TO_TIMEFRAME: ReadonlyMap<string, Timeframe> = new Map(
  BYBIT_NATIVES.map((timeframe) => [bybitInterval(timeframe) as string, timeframe]),
);

/** Reverse lookup from a Bybit wire interval token (`"60"`, `"D"`) to its canonical `Timeframe`. */
export function bybitIntervalToTimeframe(token: string): Timeframe | undefined {
  return BYBIT_INTERVAL_TO_TIMEFRAME.get(token);
}

/**
 * Bybit's name of a market, `BTCUSDT`, which its REST API and WebSocket take (`bybit.rs::symbol_id`).
 * Accepts `BTC/USDT`, `btc-usdt` and bare assets like `BTC` or `WBTC` (quoted in USDT).
 */
export function bybitSymbolId(symbol: string): string {
  return apiSymbol({ source: 'bybit', symbol });
}

/** Whether a Bybit `retCode` signals rate limiting: 10006 (too many visits) or 10018 (IP limit). */
export function isBybitRateLimitCode(code: number): boolean {
  return code === 10_006 || code === 10_018;
}

/**
 * Classifies an HTTP error status from Bybit:
 * - 403 and 451 -> `region_blocked` (Bybit refuses restricted countries and aggressive clients with 403);
 * - 429 -> `rate_limited`, carrying `retryAfterMs`;
 * - everything else -> `network` with `status`.
 */
export function classifyBybitStatus(status: number, retryAfterMs?: number): ProviderError {
  return mapHttpStatus('bybit', status, retryAfterMs);
}

/** Bybit v5 spot kline URL (`/v5/market/kline?category=spot&symbol=…&interval=…&limit=…[&end=…]`). */
export function bybitKlinesUrl(
  symbol: string,
  interval: string,
  limit: number,
  endMs?: EpochMs,
  baseUrl: string = BYBIT_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  const id = bybitSymbolId(symbol);
  const url = `${origin}/v5/market/kline?category=spot&symbol=${encodeURIComponent(id)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  return endMs === undefined ? url : `${url}&end=${endMs}`;
}

/** Bybit v5 spot instruments catalog URL (`/v5/market/instruments-info?category=spot&limit=1000[&cursor=…]`). */
export function bybitInstrumentsUrl(
  cursor?: string,
  baseUrl: string = BYBIT_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  const url = `${origin}/v5/market/instruments-info?category=spot&limit=1000`;
  return cursor !== undefined && cursor !== ''
    ? `${url}&cursor=${encodeURIComponent(cursor)}`
    : url;
}

/** Bybit v5 spot tickers URL (`/v5/market/tickers?category=spot`). */
export function bybitTickersUrl(baseUrl: string = BYBIT_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/v5/market/tickers?category=spot`;
}

/**
 * Extracts `result` from a Bybit v5 JSON envelope, mapping non-zero `retCode` to `rate_limited`
 * (10006/10018) or `other` with Bybit's refusal message (`bybit.rs::result_of`).
 */
function extractBybitResult(
  body: string,
  refusalFormat: 'market' | 'quote',
): ProviderResult<Record<string, unknown>> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('bybit', errorMessage(error)) };
  }
  if (!isRecord(value)) {
    return {
      ok: false,
      error: dataError(
        'bybit',
        refusalFormat === 'quote' ? 'Unexpected Bybit response' : 'expected a retCode',
      ),
    };
  }
  const code = parseSafeInt(value.retCode);
  if (code === undefined) {
    return {
      ok: false,
      error: dataError(
        'bybit',
        refusalFormat === 'quote' ? 'Unexpected Bybit response' : 'expected a retCode',
      ),
    };
  }
  if (code !== 0) {
    if (isBybitRateLimitCode(code)) {
      return { ok: false, error: statusError('bybit', 429) };
    }
    const rawMsg = typeof value.retMsg === 'string' ? value.retMsg : '';
    if (refusalFormat === 'quote') {
      return { ok: false, error: otherError('bybit', `Bybit error: ${rawMsg}`) };
    }
    const message = rawMsg !== '' ? rawMsg : 'The request failed';
    return { ok: false, error: otherError('bybit', `Bybit: ${message}`) };
  }
  if (!isRecord(value.result)) {
    return {
      ok: false,
      error: dataError(
        'bybit',
        refusalFormat === 'quote' ? 'Unexpected Bybit response' : 'expected a result',
      ),
    };
  }
  return { ok: true, value: value.result };
}

/**
 * Parses one Bybit kline array row `[startMs, open, high, low, close, volume, turnover]`
 * (`bybit.rs::parse_row`), computing `closeTime` as 1 ms before the next bucket opens.
 */
export function parseBybitKlineRow(row: unknown, base: Timeframe): ProviderResult<Candle> {
  if (!Array.isArray(row)) {
    return { ok: false, error: dataError('bybit', 'invalid field 0') };
  }
  if (typeof row[0] !== 'string') {
    return { ok: false, error: dataError('bybit', 'invalid field 0') };
  }
  const openTime = parseStrictIntString(row[0]);
  if (openTime === undefined) {
    return { ok: false, error: dataError('bybit', 'invalid timestamp') };
  }
  const open = strictNumber(row[1]);
  if (open === undefined) {
    return { ok: false, error: dataError('bybit', 'invalid field 1') };
  }
  const high = strictNumber(row[2]);
  if (high === undefined) {
    return { ok: false, error: dataError('bybit', 'invalid field 2') };
  }
  const low = strictNumber(row[3]);
  if (low === undefined) {
    return { ok: false, error: dataError('bybit', 'invalid field 3') };
  }
  const close = strictNumber(row[4]);
  if (close === undefined) {
    return { ok: false, error: dataError('bybit', 'invalid field 4') };
  }
  const volume = strictNumber(row[5]);
  if (volume === undefined) {
    return { ok: false, error: dataError('bybit', 'invalid field 5') };
  }
  return {
    ok: true,
    value: {
      openTime,
      closeTime: nextBucketStartMs(base, openTime) - 1,
      open,
      high,
      low,
      close,
      volume,
    },
  };
}

/**
 * Parses a Bybit `/v5/market/kline` response (`bybit.rs::parse_candles`).
 * Bybit returns rows newest-first; this sorts them oldest-first.
 */
export function parseBybitCandles(body: string, base: Timeframe): ProviderResult<Candle[]> {
  const result = extractBybitResult(body, 'market');
  if (!result.ok) return result;
  const list = result.value.list;
  if (!Array.isArray(list)) {
    return { ok: false, error: dataError('bybit', 'expected a candle list') };
  }
  const candles: Candle[] = [];
  for (const row of list) {
    const parsed = parseBybitKlineRow(row, base);
    if (!parsed.ok) return parsed;
    candles.push(parsed.value);
  }
  candles.sort((a, b) => a.openTime - b.openTime);
  return { ok: true, value: candles };
}

export interface BybitInstrumentsPage {
  readonly listings: MarketListing[];
  readonly nextCursor: string | undefined;
}

/**
 * Parses one page of `/v5/market/instruments-info?category=spot`, keeping only `Trading` markets
 * that carry non-empty `symbol`, `baseCoin` and `quoteCoin`, plus `nextPageCursor` when non-empty
 * (`bybit.rs::parse_pairs`).
 */
export function parseBybitInstruments(body: string): ProviderResult<BybitInstrumentsPage> {
  const result = extractBybitResult(body, 'market');
  if (!result.ok) return result;
  const list = result.value.list;
  if (!Array.isArray(list)) {
    return { ok: false, error: dataError('bybit', 'expected a market list') };
  }
  const listings: MarketListing[] = [];
  for (const entry of list) {
    if (!isRecord(entry) || entry.status !== 'Trading') continue;
    const symbol = typeof entry.symbol === 'string' && entry.symbol !== '' ? entry.symbol : null;
    const base =
      typeof entry.baseCoin === 'string' && entry.baseCoin !== '' ? entry.baseCoin : null;
    const quote =
      typeof entry.quoteCoin === 'string' && entry.quoteCoin !== '' ? entry.quoteCoin : null;
    if (symbol === null || base === null || quote === null) continue;
    listings.push({
      market: { source: 'bybit', symbol },
      symbol,
      base,
      quote,
      kind: 'spot',
    });
  }
  const rawCursor = result.value.nextPageCursor;
  const nextCursor = typeof rawCursor === 'string' && rawCursor !== '' ? rawCursor : undefined;
  return { ok: true, value: { listings, nextCursor } };
}

export interface ParsedBybitTicker {
  readonly symbol: string;
  readonly quote: SourceQuote;
}

/**
 * Parses one Bybit spot ticker object (shared by `/v5/market/tickers` and the `tickers.<SYM>`
 * WebSocket topic, `provider.rs::bybit_ticker`).
 *
 * Uses `prevPrice24h` as the rolling 24h reference and reports `turnover24h` as `quote` volume on
 * dollar-quoted pairs, or `volume24h` as `base` units otherwise.
 */
export function parseBybitTicker(ticker: unknown): ParsedBybitTicker | undefined {
  if (!isRecord(ticker) || typeof ticker.symbol !== 'string' || ticker.symbol === '') {
    return undefined;
  }
  const symbol = ticker.symbol.toUpperCase();
  const price = finiteNumber(ticker.lastPrice);
  if (price === undefined || price <= 0) return undefined;

  const prevPrice24h = finiteNumber(ticker.prevPrice24h);
  const dollarQuoted = DOLLAR_QUOTES.some((quote) => symbol.endsWith(quote));
  const turnover = dollarQuoted ? finiteNumber(ticker.turnover24h) : undefined;
  const units = turnover === undefined ? finiteNumber(ticker.volume24h) : undefined;

  const quote: SourceQuote = {
    price,
    ...(prevPrice24h !== undefined && prevPrice24h > 0 ? { referencePrice: prevPrice24h } : {}),
    ...(turnover !== undefined
      ? { volume24h: turnover, volumeUnit: 'quote' as const }
      : units !== undefined
        ? { volume24h: units, volumeUnit: 'base' as const }
        : {}),
  };
  return { symbol, quote };
}

/**
 * Parses `/v5/market/tickers?category=spot` (`provider.rs::parse_bybit`), keeping only the requested
 * symbols keyed by the caller's exact spelling.
 */
export function parseBybitQuotes(
  body: string,
  symbols: readonly string[],
): ProviderResult<Map<string, SourceQuote>> {
  const result = extractBybitResult(body, 'quote');
  if (!result.ok) return result;
  const list = result.value.list;
  if (!Array.isArray(list)) {
    return { ok: false, error: dataError('bybit', 'Unexpected Bybit response') };
  }
  const tickers = new Map<string, SourceQuote>();
  for (const entry of list) {
    const parsed = parseBybitTicker(entry);
    if (parsed !== undefined) {
      tickers.set(parsed.symbol, parsed.quote);
    }
  }
  const quotes = new Map<string, SourceQuote>();
  for (const asked of symbols) {
    const quote = tickers.get(asked.toUpperCase());
    if (quote !== undefined) {
      quotes.set(asked, quote);
    }
  }
  return { ok: true, value: quotes };
}
