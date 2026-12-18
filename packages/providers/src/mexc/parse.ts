// Ported from DegenView src/service/market/mexc.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// Pure MEXC Spot REST URL builders, interval/window helpers, response parsers and status
// classification.
import { bucketStartMs, nextBucketStartMs } from '@md/core/market/bucket';
import { apiSymbol } from '@md/core/market/instrument';
import { nominalMs, timeframeLabel } from '@md/core/market/timeframe';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import {
  dataError,
  type MarketListing,
  otherError,
  type ProviderError,
  type ProviderResult,
  type SourceQuote,
  unknownMarketError,
} from '../provider/index.ts';
import { mapHttpStatus } from '../shared/index.ts';
import { finiteNumber, strictNumber } from '../shared/numbers.ts';

/** Default MEXC Spot REST API origin. */
export const MEXC_REST_BASE_URL = 'https://api.mexc.com';

/** The oldest start a `/klines` window may have: a `startTime` of 0 answers nothing. */
export const MEXC_EARLIEST_MS: EpochMs = 1_500_000_000_000;

/** Shortest month span in milliseconds, used so a monthly window never holds more than `wanted`. */
const SHORT_MONTH_MS = 28 * 86_400_000;

/** Dollar-pegged quote assets whose 24h turnover is reported in quote currency (`DOLLAR_QUOTES`). */
const DOLLAR_QUOTES = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'USD'] as const;

/** Plain ASCII alphanumeric check: drops tokenised stocks/commodities like `GOLD(XAUT)USDC`. */
const ASCII_ALPHANUMERIC = /^[A-Za-z0-9]+$/;

interface MexcIntervalEntry {
  readonly timeframe: Timeframe;
  readonly rest: string;
  readonly socket: string;
}

/**
 * MEXC's 10 native candle intervals with their REST query token and WebSocket topic suffix
 * (`mexc.rs::table`). Note `1h` -> `60m`/`Min60` and `1W` -> `1W`/`Week1`.
 */
const MEXC_INTERVAL_TABLE: readonly MexcIntervalEntry[] = [
  { timeframe: '1m', rest: '1m', socket: 'Min1' },
  { timeframe: '5m', rest: '5m', socket: 'Min5' },
  { timeframe: '15m', rest: '15m', socket: 'Min15' },
  { timeframe: '30m', rest: '30m', socket: 'Min30' },
  { timeframe: '1h', rest: '60m', socket: 'Min60' },
  { timeframe: '4h', rest: '4h', socket: 'Hour4' },
  { timeframe: '8h', rest: '8h', socket: 'Hour8' },
  { timeframe: '1D', rest: '1d', socket: 'Day1' },
  { timeframe: '1W', rest: '1W', socket: 'Week1' },
  { timeframe: '1M', rest: '1M', socket: 'Month1' },
];

const BY_TIMEFRAME = new Map<Timeframe, MexcIntervalEntry>(
  MEXC_INTERVAL_TABLE.map((entry) => [entry.timeframe, entry]),
);

const BY_SOCKET_INTERVAL = new Map<string, Timeframe>(
  MEXC_INTERVAL_TABLE.map((entry) => [entry.socket, entry.timeframe]),
);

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
 * MEXC's REST `interval` token for a native candle length (`mexc.rs::interval`):
 * `1m`, `5m`, `15m`, `30m`, `60m`, `4h`, `8h`, `1d`, `1W`, `1M`.
 */
export function mexcInterval(timeframe: Timeframe): string | undefined {
  return BY_TIMEFRAME.get(timeframeLabel(timeframe))?.rest;
}

/**
 * MEXC's WebSocket topic interval name for a native candle length (`mexc.rs::socket_interval`):
 * `Min1`, `Min5`, `Min15`, `Min30`, `Min60`, `Hour4`, `Hour8`, `Day1`, `Week1`, `Month1`.
 */
export function mexcSocketInterval(timeframe: Timeframe): string | undefined {
  return BY_TIMEFRAME.get(timeframeLabel(timeframe))?.socket;
}

/** Resolves a MEXC WebSocket interval suffix (`Min1`, `Hour4`, …) back to its canonical `Timeframe`. */
export function mexcTimeframeFromSocketInterval(socketInterval: string): Timeframe | undefined {
  return BY_SOCKET_INTERVAL.get(socketInterval);
}

/**
 * MEXC's name of a market, `BTCUSDT` (`mexc.rs::symbol_id`). `BTC/USDT`, `btc-usdt` and a bare
 * `BTC` (USDT) are accepted.
 */
export function mexcSymbolId(symbol: string): string {
  return apiSymbol({ source: 'mexc', symbol });
}

/**
 * The window `[start, end]` in milliseconds that holds `wanted` candles of `base` just before
 * `afterMs` (`mexc.rs::window_before`): MEXC ignores `endTime` without `startTime`. A month is
 * taken at its shortest (28 days), so the window never holds more than the 500 a request returns.
 */
export function mexcWindowBefore(
  afterMs: EpochMs,
  wanted: number,
  base: Timeframe,
): readonly [EpochMs, EpochMs] {
  const step = timeframeLabel(base) === '1M' ? SHORT_MONTH_MS : nominalMs(base);
  const end = afterMs - 1;
  const start = Math.max(afterMs - wanted * step, MEXC_EARLIEST_MS);
  return [start, end] as const;
}

/**
 * Classifies an HTTP error status from a whole-market MEXC endpoint (`/api/v3/exchangeInfo` or
 * `/api/v3/ticker/24hr`):
 * - 403 and 451 → `region_blocked`;
 * - 429 and 418 → `rate_limited`, carrying `retryAfterMs`;
 * - everything else → `network` with `status`.
 */
export function classifyMexcStatus(status: number, retryAfterMs?: number): ProviderError {
  return mapHttpStatus('mexc', status, retryAfterMs);
}

/**
 * Classifies an HTTP error status from MEXC's symbol-scoped `/api/v3/klines` endpoint
 * (`mexc.rs::get`):
 * - 400 → `unknown_market` ("MEXC refused the request (HTTP 400): it does not list this market");
 * - 403 / 451 → `region_blocked`;
 * - 429 / 418 → `rate_limited`;
 * - everything else → `network`.
 */
export function classifyMexcKlineStatus(status: number, retryAfterMs?: number): ProviderError {
  if (status === 400) {
    return unknownMarketError(
      'mexc',
      'MEXC refused the request (HTTP 400): it does not list this market',
    );
  }
  return classifyMexcStatus(status, retryAfterMs);
}

/** `/api/v3/klines` URL, with optional `[startTime, endTime]` window. */
export function mexcKlinesUrl(
  symbol: string,
  interval: string,
  limit: number,
  window?: readonly [EpochMs, EpochMs],
  baseUrl: string = MEXC_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  const id = encodeURIComponent(mexcSymbolId(symbol));
  const base = `${origin}/api/v3/klines?symbol=${id}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  if (window === undefined) return base;
  return `${base}&startTime=${window[0]}&endTime=${window[1]}`;
}

/** Spot market catalog URL (`/api/v3/exchangeInfo`). */
export function mexcExchangeInfoUrl(baseUrl: string = MEXC_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/api/v3/exchangeInfo`;
}

/** Whole-market 24h spot ticker URL (`/api/v3/ticker/24hr`). */
export function mexcTickerUrl(baseUrl: string = MEXC_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/api/v3/ticker/24hr`;
}

/**
 * Parses one `/api/v3/klines` row `[openMs, open, high, low, close, volume, closeMs, quoteVol]`
 * (`mexc.rs::parse_row`), setting `closeTime` to the last millisecond of its `base` bucket.
 */
export function parseMexcRow(row: unknown, base: Timeframe): ProviderResult<Candle> {
  if (!Array.isArray(row)) {
    return { ok: false, error: dataError('mexc', 'invalid timestamp') };
  }
  const openTime = parseSafeInt(row[0]);
  if (openTime === undefined) {
    return { ok: false, error: dataError('mexc', 'invalid timestamp') };
  }
  const open = strictNumber(row[1]);
  if (open === undefined) {
    return { ok: false, error: dataError('mexc', 'invalid field 1') };
  }
  const high = strictNumber(row[2]);
  if (high === undefined) {
    return { ok: false, error: dataError('mexc', 'invalid field 2') };
  }
  const low = strictNumber(row[3]);
  if (low === undefined) {
    return { ok: false, error: dataError('mexc', 'invalid field 3') };
  }
  const close = strictNumber(row[4]);
  if (close === undefined) {
    return { ok: false, error: dataError('mexc', 'invalid field 4') };
  }
  const volume = strictNumber(row[5]);
  if (volume === undefined) {
    return { ok: false, error: dataError('mexc', 'invalid field 5') };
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
 * Parses `/api/v3/klines` (`mexc.rs::parse_candles`), oldest first. The days, weeks and months
 * MEXC cut at UTC+8 midnight (its oldest history before ~2018-12) are not on this app's UTC grid
 * and are left out.
 */
export function parseMexcKlines(body: string, base: Timeframe): ProviderResult<Candle[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('mexc', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    if (isRecord(value) && typeof value.msg === 'string') {
      return { ok: false, error: otherError('mexc', `MEXC: ${value.msg}`) };
    }
    return { ok: false, error: dataError('mexc', 'expected a candle array') };
  }

  const candles: Candle[] = [];
  for (const row of value) {
    const parsed = parseMexcRow(row, base);
    if (!parsed.ok) return parsed;
    if (bucketStartMs(base, parsed.value.openTime) === parsed.value.openTime) {
      candles.push(parsed.value);
    }
  }
  candles.sort((a, b) => a.openTime - b.openTime);
  return { ok: true, value: candles };
}

/**
 * Parses `/api/v3/exchangeInfo` (`mexc.rs::parse_pairs`), keeping only enabled spot markets
 * (`status === "1"` and `isSpotTradingAllowed === true`) whose symbol is plain ASCII letters and
 * digits (filtering out tokenised stocks/commodities like `GOLD(XAUT)USDC`).
 */
export function parseMexcExchangeInfo(body: string): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('mexc', errorMessage(error)) };
  }
  if (!isRecord(value) || !Array.isArray(value.symbols)) {
    return { ok: false, error: dataError('mexc', 'expected a symbol list') };
  }

  const listings: MarketListing[] = [];
  for (const entry of value.symbols) {
    if (!isRecord(entry) || entry.status !== '1' || entry.isSpotTradingAllowed !== true) {
      continue;
    }
    const symbol = typeof entry.symbol === 'string' && entry.symbol !== '' ? entry.symbol : null;
    if (symbol === null || !ASCII_ALPHANUMERIC.test(symbol)) continue;
    const base =
      typeof entry.baseAsset === 'string' && entry.baseAsset !== '' ? entry.baseAsset : null;
    const quote =
      typeof entry.quoteAsset === 'string' && entry.quoteAsset !== '' ? entry.quoteAsset : null;
    if (base === null || quote === null) continue;
    listings.push({
      market: { source: 'mexc', symbol },
      symbol,
      base,
      quote,
      kind: 'spot',
    });
  }
  return { ok: true, value: listings };
}

/**
 * Parses `/api/v3/ticker/24hr` (`provider.rs::parse_mexc`), keeping only the requested symbols
 * keyed by the caller's spelling. `openPrice` is the rolling 24h reference when positive;
 * dollar-quoted pairs report `quoteVolume` as `quote`, and all other pairs report `volume` as
 * `base`.
 */
export function parseMexcQuotes(
  body: string,
  symbols: readonly string[],
): ProviderResult<Map<string, SourceQuote>> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('mexc', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('mexc', 'Unexpected MEXC response') };
  }

  const tickers = new Map<string, SourceQuote>();
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.symbol !== 'string') continue;
    const id = entry.symbol.toUpperCase();
    const price = finiteNumber(entry.lastPrice);
    if (price === undefined || price <= 0) continue;

    const openPrice = finiteNumber(entry.openPrice);
    const dollarQuoted = DOLLAR_QUOTES.some((quote) => id.endsWith(quote));
    const turnover = dollarQuoted ? finiteNumber(entry.quoteVolume) : undefined;
    const units = turnover === undefined ? finiteNumber(entry.volume) : undefined;

    const quote: SourceQuote = {
      price,
      ...(openPrice !== undefined && openPrice > 0 ? { referencePrice: openPrice } : {}),
      ...(turnover !== undefined
        ? { volume24h: turnover, volumeUnit: 'quote' as const }
        : units !== undefined
          ? { volume24h: units, volumeUnit: 'base' as const }
          : {}),
    };
    tickers.set(id, quote);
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
