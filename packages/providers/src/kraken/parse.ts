// Ported from DegenView src/service/market/kraken.rs and src/service/watchlist_quotes/provider.rs
// (GPL-3.0-only).
// Pure Kraken REST URL builders, symbol/interval mapping, response parsers, window shaping and
// error classification (HTTP status and HTTP 200 JSON `error` codes).
import {
  baseCount,
  bucketStartMs,
  type FoldPlan,
  foldWithPlan,
  nextBucketStartMs,
} from '@md/core/market/bucket';
import { apiSymbol } from '@md/core/market/instrument';
import { sourceNatives } from '@md/core/market/natives';
import { nominalMs, timeframeLabel } from '@md/core/market/timeframe';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import type { VolumeUnit } from '@md/protocol/market';
import {
  dataError,
  type MarketListing,
  otherError,
  type ProviderError,
  type ProviderResult,
  type SourceQuote,
  statusError,
  unknownMarketError,
} from '../provider/index.ts';
import { mapHttpStatus } from '../shared/index.ts';
import { finiteNumber, strictNumber } from '../shared/numbers.ts';

/** Default Kraken public REST API base URL (`kraken.rs::BASE_URL`). */
export const KRAKEN_REST_BASE_URL = 'https://api.kraken.com/0/public';

/**
 * The candles Kraken's `OHLC` endpoint answers with (`natives::KRAKEN_BARS`): always at most the
 * newest 720, whatever `since` says.
 */
export const KRAKEN_BARS = 720;

/** Kraken's native candle intervals (`sourceNatives('kraken')`; Thursday week and 15-day excluded). */
export const KRAKEN_NATIVES: readonly Timeframe[] = sourceNatives('kraken');

/** Dollar-pegged quote assets whose 24h turnover is reported in quote currency (`DOLLAR_QUOTES`). */
const DOLLAR_QUOTES = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'USD'] as const;

/** Fiat currencies listed on Kraken Spot; a pair whose base and quote are both fiat is FX. */
const KRAKEN_FIAT_CODES: ReadonlySet<string> = new Set([
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CHF',
  'CAD',
  'AUD',
  'NZD',
  'AED',
  'PLN',
  'SEK',
  'NOK',
  'DKK',
  'SGD',
  'HKD',
  'MXN',
  'TRY',
  'ZAR',
  'CNY',
  'CNH',
  'BRL',
  'INR',
  'KRW',
  'TWD',
  'CZK',
  'HUF',
  'ILS',
]);

const INTERVAL_TO_TIMEFRAME: ReadonlyMap<number, Timeframe> = new Map(
  KRAKEN_NATIVES.map((timeframe) => [Math.trunc(nominalMs(timeframe) / 60_000), timeframe]),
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

function parseSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

function encodeKrakenPair(pair: string): string {
  return pair
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Kraken's name of a market, `BTC/USD`, which both its REST API and WebSocket v2 take
 * (`kraken.rs::pair`). `BTC-USD`, bare `BTC` (USD) and legacy `XBT`/`XDG` aliases are normalized.
 */
export function krakenPair(symbol: string): string {
  return apiSymbol({ source: 'kraken', symbol });
}

/**
 * Kraken's `interval` (in minutes) for a candle length it serves itself (`kraken.rs::interval`),
 * or `undefined` when Kraken has no matching native interval.
 */
export function krakenInterval(timeframe: Timeframe): number | undefined {
  const canonical = timeframeLabel(timeframe);
  if (!KRAKEN_NATIVES.includes(canonical)) {
    return undefined;
  }
  return Math.trunc(nominalMs(canonical) / 60_000);
}

/** Maps a Kraken minute `interval` back to its canonical native `Timeframe`, or `undefined`. */
export function krakenTimeframeFromInterval(intervalMinutes: number): Timeframe | undefined {
  return INTERVAL_TO_TIMEFRAME.get(intervalMinutes);
}

/**
 * Whether a Kraken JSON `error` code says to slow down (`kraken.rs::is_rate_limit`):
 * `EAPI:Rate limit exceeded`, `EGeneral:Too many requests`, `EService:Throttled`,
 * `EGeneral:Temporary lockout`.
 */
export function isKrakenRateLimit(code: string): boolean {
  return (
    code.startsWith('EAPI:Rate limit') ||
    code.startsWith('EService:Throttled') ||
    code.startsWith('EGeneral:Temporary lockout') ||
    code.startsWith('EGeneral:Too many requests')
  );
}

function krakenErrorText(code: string): string {
  const colon = code.indexOf(':');
  return colon === -1 ? code : code.slice(colon + 1);
}

/**
 * Classifies a Kraken HTTP error status (>= 400):
 * - 429 / 418 → `rate_limited`, carrying `retryAfterMs`;
 * - 451 → `region_blocked`;
 * - everything else → `network` with `status`.
 */
export function classifyKrakenStatus(status: number, retryAfterMs?: number): ProviderError {
  return mapHttpStatus('kraken', status, retryAfterMs);
}

/**
 * Classifies a Kraken JSON `error` entry from `/OHLC` or `/AssetPairs` (`kraken.rs::refusal`):
 * - rate-limit codes → `rate_limited` (`statusError('kraken', 429)`);
 * - `EQuery:*` (such as `EQuery:Unknown asset pair`) → `unknown_market` ("Kraken: Unknown asset pair");
 * - any other code → `other` ("Kraken: <text>").
 */
export function classifyKrakenRefusal(code: string): ProviderError {
  if (isKrakenRateLimit(code)) {
    return statusError('kraken', 429);
  }
  const text = krakenErrorText(code);
  if (code.startsWith('EQuery:')) {
    return unknownMarketError('kraken', `Kraken: ${text}`);
  }
  return otherError('kraken', `Kraken: ${text}`);
}

/**
 * Classifies a Kraken JSON `error` entry from `/Ticker` (`provider.rs::parse_kraken`):
 * - rate-limit codes → `rate_limited`;
 * - `EQuery:*` → `unknown_market` with the suffix text ("Unknown asset pair"), signalling the
 *   quotes service to bisect the batch;
 * - any other code → `other` ("Kraken error: <text>").
 */
export function classifyKrakenQuoteRefusal(code: string): ProviderError {
  if (isKrakenRateLimit(code)) {
    return statusError('kraken', 429);
  }
  const text = krakenErrorText(code);
  if (code.startsWith('EQuery:')) {
    return unknownMarketError('kraken', text);
  }
  return otherError('kraken', `Kraken error: ${text}`);
}

/** Extracts the first Kraken error code from a parsed JSON envelope, if any. */
function firstKrakenErrorCode(body: unknown): string | undefined {
  if (!isRecord(body) || !Array.isArray(body.error)) return undefined;
  const first = body.error[0];
  return typeof first === 'string' && first.length > 0 ? first : undefined;
}

/**
 * Extracts `result` from a Kraken JSON response body (`kraken.rs::result_of`), or returns the
 * typed refusal / data error.
 */
function krakenResultOf(body: string): ProviderResult<unknown> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('kraken', errorMessage(error)) };
  }
  const code = firstKrakenErrorCode(value);
  if (code !== undefined) {
    return { ok: false, error: classifyKrakenRefusal(code) };
  }
  if (!isRecord(value) || value.result === undefined) {
    return { ok: false, error: dataError('kraken', 'expected a result') };
  }
  return { ok: true, value: value.result };
}

/** Builds `/OHLC?pair=…&interval=…[&since=…]`. */
export function krakenOhlcUrl(
  symbol: string,
  intervalMinutes: number,
  sinceSec?: number,
  baseUrl: string = KRAKEN_REST_BASE_URL,
): string {
  const origin = trimTrailingSlash(baseUrl);
  const pair = encodeKrakenPair(krakenPair(symbol));
  const base = `${origin}/OHLC?pair=${pair}&interval=${intervalMinutes}`;
  return sinceSec !== undefined ? `${base}&since=${sinceSec}` : base;
}

/** Builds `/AssetPairs`. */
export function krakenAssetPairsUrl(baseUrl: string = KRAKEN_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/AssetPairs`;
}

/** Builds `/Ticker?pair=BTC/USD,ETH/USD` (`provider.rs::kraken`). */
export function krakenTickerUrl(
  symbols: readonly string[],
  baseUrl: string = KRAKEN_REST_BASE_URL,
): string {
  const pairs = symbols.map((symbol) => encodeKrakenPair(krakenPair(symbol))).join(',');
  return `${trimTrailingSlash(baseUrl)}/Ticker?pair=${pairs}`;
}

function parseOhlcRow(row: unknown, base: Timeframe): ProviderResult<Candle> {
  if (!Array.isArray(row)) {
    return { ok: false, error: dataError('kraken', 'invalid timestamp') };
  }
  const openSec = parseSafeInt(row[0]);
  if (openSec === undefined) {
    return { ok: false, error: dataError('kraken', 'invalid timestamp') };
  }
  const open = strictNumber(row[1]);
  if (open === undefined) {
    return { ok: false, error: dataError('kraken', 'invalid field 1') };
  }
  const high = strictNumber(row[2]);
  if (high === undefined) {
    return { ok: false, error: dataError('kraken', 'invalid field 2') };
  }
  const low = strictNumber(row[3]);
  if (low === undefined) {
    return { ok: false, error: dataError('kraken', 'invalid field 3') };
  }
  const close = strictNumber(row[4]);
  if (close === undefined) {
    return { ok: false, error: dataError('kraken', 'invalid field 4') };
  }
  // Row index 5 is vwap, index 6 is volume, index 7 is trade count.
  const volume = strictNumber(row[6]);
  if (volume === undefined) {
    return { ok: false, error: dataError('kraken', 'invalid field 6') };
  }
  const openTime = openSec * 1_000;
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
 * Parses Kraken's `/OHLC` response into candles of length `base`, oldest first
 * (`kraken.rs::parse_ohlc`). The `"last"` key in `result` is skipped.
 */
export function parseKrakenOhlc(body: string, base: Timeframe): ProviderResult<Candle[]> {
  const result = krakenResultOf(body);
  if (!result.ok) return result;
  if (!isRecord(result.value)) {
    return { ok: false, error: dataError('kraken', 'expected a candle array') };
  }
  let rows: unknown[] | undefined;
  for (const [key, value] of Object.entries(result.value)) {
    if (key !== 'last') {
      if (Array.isArray(value)) {
        rows = value;
      }
      break;
    }
  }
  if (rows === undefined) {
    return { ok: false, error: dataError('kraken', 'expected a candle array') };
  }

  const candles: Candle[] = [];
  for (const row of rows) {
    const parsed = parseOhlcRow(row, base);
    if (!parsed.ok) return parsed;
    candles.push(parsed.value);
  }
  candles.sort((a, b) => a.openTime - b.openTime);
  return { ok: true, value: candles };
}

/** Returns the last `count` candles (`kraken.rs::newest`). */
export function newestCandles(candles: readonly Candle[], count: number): Candle[] {
  if (count <= 0) return [];
  if (candles.length <= count) return [...candles];
  return candles.slice(candles.length - count);
}

/**
 * The candles of `plan`'s target that open in `[startMs, endMs)` out of everything Kraken holds
 * of the base candle (`rows`), the newest `max` (`kraken.rs::window`).
 *
 * A full 720-candle window was cut short of the market's beginning, so its first folded bucket is
 * a fragment and dropped — including when the range leaves only that lone fragment, so an older
 * page never resurrects the fragment the initial chart already dropped.
 */
export function krakenWindow(
  plan: FoldPlan,
  rows: readonly Candle[],
  startMs: EpochMs,
  endMs: EpochMs,
  max: number,
): Candle[] {
  if (max <= 0 || endMs <= startMs) return [];
  const cut = rows.length >= KRAKEN_BARS;
  const requested = Math.min(baseCount(plan, max), KRAKEN_BARS);
  const filtered = rows.filter((candle) => candle.openTime >= startMs && candle.openTime < endMs);
  const candles = newestCandles(filtered, requested);
  const firstOpen = candles[0]?.openTime;
  let shown = foldWithPlan(plan, candles, cut);
  // A fold keeps a lone bucket, whatever it is: a lone fragment is not a candle.
  if (
    cut &&
    shown.length === 1 &&
    firstOpen !== undefined &&
    firstOpen > bucketStartMs(plan.target, firstOpen)
  ) {
    shown = [];
  }
  return shown.slice(Math.max(shown.length - max, 0));
}

/**
 * Parses Kraken's `/AssetPairs` response (`kraken.rs::parse_pairs`), keeping only `online`
 * markets with a valid `wsname`, normalized to Kraken's common names (`BTC/USD`, `DOGE/USD`).
 */
export function parseKrakenPairs(body: string): ProviderResult<MarketListing[]> {
  const result = krakenResultOf(body);
  if (!result.ok) return result;
  if (!isRecord(result.value)) {
    return { ok: false, error: dataError('kraken', 'expected a pair list') };
  }

  const listings: MarketListing[] = [];
  for (const entry of Object.values(result.value)) {
    if (!isRecord(entry) || entry.status !== 'online') continue;
    if (typeof entry.wsname !== 'string' || entry.wsname === '') continue;
    const id = krakenPair(entry.wsname);
    const slash = id.indexOf('/');
    if (slash <= 0) continue;
    const base = id.slice(0, slash);
    const quote = id.slice(slash + 1);
    if (base.length === 0 || quote.length === 0 || quote.includes('/')) continue;
    const isFiatPair = KRAKEN_FIAT_CODES.has(base) && KRAKEN_FIAT_CODES.has(quote);
    listings.push({
      market: { source: 'kraken', symbol: id },
      symbol: id,
      base,
      quote,
      kind: 'spot',
      ...(isFiatPair ? { assetClass: 'forex' as const, currency: quote, trades24_7: true } : {}),
    });
  }
  return { ok: true, value: listings };
}

/**
 * 24h volume as a dollar turnover where the pair is dollar-quoted and `vwap > 0`, otherwise in
 * base units (`provider.rs::kraken_volume`). Kraken reports base volume and 24h vwap, so turnover
 * is their product.
 */
export function krakenVolume(
  pair: string,
  baseVolume: number,
  vwap: number,
): readonly [volume: number, unit: VolumeUnit] {
  const upper = pair.toUpperCase();
  if (vwap > 0 && DOLLAR_QUOTES.some((quote) => upper.endsWith(quote))) {
    return [baseVolume * vwap, 'quote'];
  }
  return [baseVolume, 'base'];
}

function parseTickerArrayNumber(
  ticker: Record<string, unknown>,
  key: string,
  index: number,
): number | undefined {
  const arr = ticker[key];
  if (!Array.isArray(arr)) return undefined;
  return finiteNumber(arr[index]);
}

/**
 * Parses `/Ticker?pair=BTC/USD,…` (`provider.rs::parse_kraken`), keyed by the caller's exact
 * symbol spelling.
 *
 * Kraken's REST `o` is the UTC day's open rather than the rolling 24h price, so `referencePrice`
 * is intentionally omitted; the WebSocket v2 `ticker` channel supplies the rolling 24h reference.
 */
export function parseKrakenQuotes(
  body: string,
  symbols: readonly string[],
  nowMs?: EpochMs,
): ProviderResult<Map<string, SourceQuote>> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('kraken', errorMessage(error)) };
  }
  const code = firstKrakenErrorCode(value);
  if (code !== undefined) {
    return { ok: false, error: classifyKrakenQuoteRefusal(code) };
  }
  if (!isRecord(value) || !isRecord(value.result)) {
    return { ok: false, error: dataError('kraken', 'Unexpected Kraken response') };
  }

  const tickers = value.result;
  const quotes = new Map<string, SourceQuote>();
  for (const asked of symbols) {
    const raw = tickers[asked] ?? tickers[krakenPair(asked)] ?? tickers[asked.toUpperCase()];
    if (!isRecord(raw)) continue;

    const price = parseTickerArrayNumber(raw, 'c', 0);
    if (price === undefined || price <= 0) continue;

    const baseVolume = parseTickerArrayNumber(raw, 'v', 1);
    const vwap = parseTickerArrayNumber(raw, 'p', 1);
    const volumeEntry =
      baseVolume !== undefined && vwap !== undefined
        ? krakenVolume(krakenPair(asked), baseVolume, vwap)
        : undefined;

    const quote: SourceQuote = {
      price,
      ...(volumeEntry !== undefined
        ? { volume24h: volumeEntry[0], volumeUnit: volumeEntry[1] }
        : {}),
      ...(nowMs !== undefined ? { time: nowMs } : {}),
    };
    quotes.set(asked, quote);
  }
  return { ok: true, value: quotes };
}
