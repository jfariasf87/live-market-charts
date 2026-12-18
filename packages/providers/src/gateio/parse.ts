// Ported from DegenView src/service/market/gateio.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// Pure Gate.io Spot REST URL builders, interval/symbol mapping, reach math, response parsers and
// HTTP status classification.
import { nextBucketStartMs } from '@md/core/market/bucket';
import { apiSymbol } from '@md/core/market/instrument';
import { nominalMs, timeframeLabel } from '@md/core/market/timeframe';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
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

/** Default Gate.io Spot v4 REST API base URL (`gateio.rs::BASE_URL`). */
export const GATE_REST_BASE_URL = 'https://api.gateio.ws/api/v4/spot';

/**
 * Maximum base candles Gate.io's `/spot/candlesticks` reaches back from now (`gateio.rs::PAGING`).
 * Gate.io refuses (HTTP 400, "Candlestick too long ago") a request reaching 10,000 points back,
 * counting the rows the request holds, so 8,900 keeps clear of it.
 */
export const GATE_MAX_CANDLES = 8_900;

/** Message DegenView reports when Gate.io answers HTTP 400 for an unlisted market. */
export const GATE_UNKNOWN_MARKET_MESSAGE =
  'Gate.io refused the request (HTTP 400): it does not list this market';

/** Dollar-pegged quote assets whose 24h turnover is reported in quote currency (`DOLLAR_QUOTES`). */
const DOLLAR_QUOTES = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'USD'] as const;

/**
 * Gate.io's documented spot candlestick intervals (`gateio.rs::interval`).
 * Gate.io also answers `3m`, `2h`, `6h` and `12h`, which its docs do not list, so they fold.
 */
const GATE_INTERVAL_ENTRIES = [
  ['1m', '1m'],
  ['5m', '5m'],
  ['15m', '15m'],
  ['30m', '30m'],
  ['1h', '1h'],
  ['4h', '4h'],
  ['8h', '8h'],
  ['1D', '1d'],
  ['1W', '7d'],
  ['1M', '30d'],
] as const satisfies readonly (readonly [Timeframe, string])[];

const TIMEFRAME_TO_GATE_INTERVAL: ReadonlyMap<Timeframe, string> = new Map(GATE_INTERVAL_ENTRIES);

const GATE_INTERVAL_TO_TIMEFRAME: ReadonlyMap<string, Timeframe> = new Map(
  GATE_INTERVAL_ENTRIES.map(([timeframe, token]) => [token, timeframe]),
);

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

/** Strict integer string parser matching Rust `str::parse::<i64>()`. */
function parseStrictIntString(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/**
 * Gate.io's `interval` token for a native candle length (`1m`…`8h`, `1d`, `7d`, `30d`), or
 * `undefined` when Gate.io does not document serving that length directly (`gateio.rs::interval`).
 */
export function gateInterval(timeframe: Timeframe): string | undefined {
  return TIMEFRAME_TO_GATE_INTERVAL.get(timeframeLabel(timeframe));
}

/**
 * Maps a Gate.io interval token (`1m`…`8h`, `1d`, `7d`, `30d`) back to its canonical `Timeframe`.
 * Explicit inverse table is required because `7d` is Monday-aligned `1W` and `30d` is calendar `1M`.
 */
export function gateIntervalToTimeframe(token: string): Timeframe | undefined {
  return GATE_INTERVAL_TO_TIMEFRAME.get(token);
}

/**
 * Gate.io's name of a market (`BTC_USDT`): `BTC/USDT`, `eth-usdc` and a bare `SOL` (USDT) are
 * accepted (`gateio.rs::pair_id`).
 */
export function gatePairId(symbol: string): string {
  return apiSymbol({ source: 'gate', symbol });
}

/**
 * How many more candles of `base` a request ending just before `afterMs` may hold and stay within
 * Gate.io's lookback reach (`gateio.rs::reach_left`); 0 once the request would pass it.
 */
export function gateReachLeft(nowMs: EpochMs, afterMs: EpochMs, base: Timeframe): number {
  const step = Math.max(nominalMs(base), 1);
  const pointsAgo = Math.trunc(Math.max(nowMs - afterMs, 0) / step) + 1;
  return Math.max(0, GATE_MAX_CANDLES - pointsAgo);
}

/**
 * Classifies an HTTP error status from a symbol-scoped Gate.io endpoint (`/spot/candlesticks`):
 * - 400 → `unknown_market` ("Gate.io refused the request (HTTP 400): it does not list this market");
 * - 403 → `region_blocked` (country restriction or aggressive client block);
 * - 429 → `rate_limited` with `retryAfterMs` when present;
 * - 451 → `region_blocked`;
 * - everything else → `network` with `status`.
 */
export function classifyGateStatus(status: number, retryAfterMs?: number): ProviderError {
  if (status === 400) {
    return unknownMarketError('gate', GATE_UNKNOWN_MARKET_MESSAGE);
  }
  return mapHttpStatus('gate', status, retryAfterMs);
}

/** Candlesticks URL (`/candlesticks?currency_pair=…&interval=…&limit=…[&to=…]`). */
export function gateCandlesticksUrl(
  symbol: string,
  interval: string,
  limit: number,
  toSeconds?: number,
  baseUrl: string = GATE_REST_BASE_URL,
): string {
  const id = gatePairId(symbol);
  const base = `${trimTrailingSlash(baseUrl)}/candlesticks?currency_pair=${encodeURIComponent(id)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  return toSeconds === undefined ? base : `${base}&to=${toSeconds}`;
}

/** Spot market catalog URL (`/currency_pairs`). */
export function gateCurrencyPairsUrl(baseUrl: string = GATE_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/currency_pairs`;
}

/** Spot tickers URL (`/tickers`: every spot market in one answer). */
export function gateTickersUrl(baseUrl: string = GATE_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/tickers`;
}

/**
 * Parses one Gate.io candlestick row (`gateio.rs::parse_row`):
 * `[start_s, quote_volume, close, high, low, open, base_volume, window_closed]`.
 */
export function parseGateCandleRow(row: unknown, base: Timeframe): ProviderResult<Candle> {
  if (!Array.isArray(row)) {
    return { ok: false, error: dataError('gate', 'invalid field 0') };
  }
  if (typeof row[0] !== 'string') {
    return { ok: false, error: dataError('gate', 'invalid field 0') };
  }
  const seconds = parseStrictIntString(row[0]);
  if (seconds === undefined || !Number.isSafeInteger(seconds * 1_000)) {
    return { ok: false, error: dataError('gate', 'invalid timestamp') };
  }
  const open = strictNumber(row[5]);
  if (open === undefined) {
    return { ok: false, error: dataError('gate', 'invalid field 5') };
  }
  const high = strictNumber(row[3]);
  if (high === undefined) {
    return { ok: false, error: dataError('gate', 'invalid field 3') };
  }
  const low = strictNumber(row[4]);
  if (low === undefined) {
    return { ok: false, error: dataError('gate', 'invalid field 4') };
  }
  const close = strictNumber(row[2]);
  if (close === undefined) {
    return { ok: false, error: dataError('gate', 'invalid field 2') };
  }
  const volume = strictNumber(row[6]);
  if (volume === undefined) {
    return { ok: false, error: dataError('gate', 'invalid field 6') };
  }
  const openTime = seconds * 1_000;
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
 * Parses the JSON array returned by Gate.io `/spot/candlesticks`, returning candles of length
 * `base` oldest first (`gateio.rs::parse_candles`).
 */
export function parseGateCandles(body: string, base: Timeframe): ProviderResult<Candle[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('gate', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('gate', 'expected a candle array') };
  }
  const candles: Candle[] = [];
  for (const row of value) {
    const parsed = parseGateCandleRow(row, base);
    if (!parsed.ok) return parsed;
    candles.push(parsed.value);
  }
  candles.sort((a, b) => a.openTime - b.openTime);
  return { ok: true, value: candles };
}

/**
 * Parses `/spot/currency_pairs`, keeping only `tradable` markets with non-empty `id`, `base` and
 * `quote` (`gateio.rs::parse_pairs`), mapped to protocol `MarketListing`s.
 */
export function parseGatePairs(body: string): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('gate', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('gate', 'expected a market list') };
  }
  const listings: MarketListing[] = [];
  for (const row of value) {
    if (!isRecord(row) || row.trade_status !== 'tradable') continue;
    const id = typeof row.id === 'string' && row.id !== '' ? row.id : null;
    const base = typeof row.base === 'string' && row.base !== '' ? row.base : null;
    const quote = typeof row.quote === 'string' && row.quote !== '' ? row.quote : null;
    if (id === null || base === null || quote === null) continue;
    listings.push({
      market: { source: 'gate', symbol: id },
      symbol: id,
      base,
      quote,
      kind: 'spot',
    });
  }
  return { ok: true, value: listings };
}

/**
 * Parses one Gate.io spot ticker object (`provider.rs::gateio_ticker`), shared by REST
 * `/spot/tickers` and the WebSocket `spot.tickers` channel.
 *
 * The 24h reference price is derived from `change_percentage`: `price / (1 + pct / 100)`, omitted
 * when `pct <= -100`. Dollar-quoted pairs report `quote_volume` as `quote`, other pairs report
 * `base_volume` as `base`.
 */
export function parseGateTicker(
  ticker: unknown,
): { readonly symbol: string; readonly quote: SourceQuote } | undefined {
  if (!isRecord(ticker) || typeof ticker.currency_pair !== 'string') {
    return undefined;
  }
  const symbol = ticker.currency_pair.toUpperCase();
  if (symbol === '') return undefined;

  const price = finiteNumber(ticker.last);
  if (price === undefined || price <= 0) return undefined;

  const changePercent = finiteNumber(ticker.change_percentage);
  const referencePrice =
    changePercent !== undefined && changePercent > -100
      ? price / (1 + changePercent / 100)
      : undefined;

  const dollarQuoted = DOLLAR_QUOTES.some((quote) => symbol.endsWith(quote));
  const turnover = dollarQuoted ? finiteNumber(ticker.quote_volume) : undefined;
  const units = turnover === undefined ? finiteNumber(ticker.base_volume) : undefined;

  const quote: SourceQuote = {
    price,
    ...(referencePrice !== undefined && Number.isFinite(referencePrice) && referencePrice > 0
      ? { referencePrice }
      : {}),
    ...(turnover !== undefined
      ? { volume24h: turnover, volumeUnit: 'quote' as const }
      : units !== undefined
        ? { volume24h: units, volumeUnit: 'base' as const }
        : {}),
  };
  return { symbol, quote };
}

/**
 * Parses `/spot/tickers` (every spot market in one response), keeping only the requested symbols
 * keyed by the caller's exact spelling (`provider.rs::parse_gateio`).
 */
export function parseGateQuotes(
  body: string,
  symbols: readonly string[],
): ProviderResult<Map<string, SourceQuote>> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('gate', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('gate', 'Unexpected Gate.io response') };
  }
  const tickers = new Map<string, SourceQuote>();
  for (const entry of value) {
    const parsed = parseGateTicker(entry);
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
