// Pure Bybit V5 Linear Perpetuals REST URL builders, symbol mapping, asset classification,
// response parsers and status classification.
import { apiSymbol } from '@md/core/market/instrument';
import { sourceNatives } from '@md/core/market/natives';
import { timeframeLabel } from '@md/core/market/timeframe';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import type { AssetClass, VolumeUnit } from '@md/protocol/market';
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

/** Default Bybit V5 public REST API origin. */
export const BYBIT_PERP_REST_BASE_URL = 'https://api.bybit.com';

/** Bybit linear perpetual native candle intervals (`sourceNatives('bybit_perp')`). */
export const BYBIT_PERP_NATIVES: readonly Timeframe[] = sourceNatives('bybit_perp');

const DOLLAR_QUOTES = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'USD'] as const;

const KNOWN_COMMODITY_BASES: ReadonlySet<string> = new Set([
  'XAU',
  'XAG',
  'XPT',
  'XPD',
  'WTI',
  'BRENT',
  'USOIL',
  'UKOIL',
  'NATGAS',
  'COPPER',
]);

const KNOWN_FOREX_BASES: ReadonlySet<string> = new Set([
  'EUR',
  'GBP',
  'JPY',
  'CHF',
  'CAD',
  'AUD',
  'NZD',
  'CNH',
  'HKD',
  'SGD',
]);

const KNOWN_ETF_BASES: ReadonlySet<string> = new Set(['SPY', 'QQQ', 'IWM', 'DIA', 'GLD', 'SLV']);

const KNOWN_INDEX_BASES: ReadonlySet<string> = new Set([
  'SPX',
  'NDX',
  'DJI',
  'VIX',
  'DXY',
  'US500',
  'NAS100',
  'US30',
]);

const INTERVAL_MAP: ReadonlyMap<Timeframe, string> = new Map([
  ['1m', '1'],
  ['3m', '3'],
  ['5m', '5'],
  ['15m', '15'],
  ['30m', '30'],
  ['1h', '60'],
  ['2h', '120'],
  ['4h', '240'],
  ['6h', '360'],
  ['12h', '720'],
  ['1D', 'D'],
  ['1W', 'W'],
  ['1M', 'M'],
]);

const REVERSE_INTERVAL_MAP: ReadonlyMap<string, Timeframe> = new Map(
  [...INTERVAL_MAP.entries()].map(([tf, iv]) => [iv, tf]),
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

/** Canonical Bybit linear API symbol (`BTC/USDT` → `BTCUSDT`). */
export function bybitPerpSymbolId(symbol: string): string {
  return apiSymbol({ source: 'bybit_perp', symbol });
}

/** Bybit V5 interval token (`'1'`, `'60'`, `'D'`, `'W'`, `'M'`), or `undefined`. */
export function bybitPerpInterval(timeframe: Timeframe): string | undefined {
  return INTERVAL_MAP.get(timeframeLabel(timeframe));
}

/** Maps a Bybit V5 interval token back to a canonical `Timeframe`. */
export function bybitPerpIntervalToTimeframe(interval: string): Timeframe | undefined {
  return REVERSE_INTERVAL_MAP.get(interval);
}

/** Classifies a Bybit HTTP status error (`403`/`451` → `region_blocked`, `429` → `rate_limited`). */
export function classifyBybitPerpStatus(status: number, retryAfterMs?: number): ProviderError {
  return mapHttpStatus('bybit_perp', status, retryAfterMs);
}

/** Classifies a non-zero Bybit JSON `retCode`. */
export function classifyBybitPerpRetCode(retCode: number, retMsg: string): ProviderError {
  if (retCode === 10006 || retCode === 10018) {
    return statusError('bybit_perp', 429);
  }
  const lower = retMsg.toLowerCase();
  if (
    retCode === 10001 &&
    (lower.includes('symbol') || lower.includes('invalid') || lower.includes('not exist'))
  ) {
    return unknownMarketError('bybit_perp', retMsg || 'Unknown Bybit linear symbol');
  }
  return otherError('bybit_perp', `Bybit Perp: ${retMsg || `error ${retCode}`}`);
}

function unwrapBybitResult(body: string): ProviderResult<Record<string, unknown>> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('bybit_perp', errorMessage(error)) };
  }
  if (!isRecord(value)) {
    return { ok: false, error: dataError('bybit_perp', 'expected a JSON object') };
  }
  const retCode = typeof value.retCode === 'number' ? value.retCode : undefined;
  const retMsg = typeof value.retMsg === 'string' ? value.retMsg : '';
  if (retCode !== undefined && retCode !== 0) {
    return { ok: false, error: classifyBybitPerpRetCode(retCode, retMsg) };
  }
  if (!isRecord(value.result)) {
    return { ok: false, error: dataError('bybit_perp', 'missing result object') };
  }
  return { ok: true, value: value.result };
}

/** Builds `/v5/market/kline?category=linear&symbol=…&interval=…&limit=…[&end=…]`. */
export function bybitPerpKlinesUrl(
  symbol: string,
  interval: string,
  limit: number,
  endMs?: EpochMs,
  baseUrl: string = BYBIT_PERP_REST_BASE_URL,
): string {
  const id = encodeURIComponent(bybitPerpSymbolId(symbol));
  const base = `${trimTrailingSlash(baseUrl)}/v5/market/kline?category=linear&symbol=${id}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  return endMs !== undefined ? `${base}&end=${endMs}` : base;
}

/** Builds `/v5/market/instruments-info?category=linear&limit=1000[&cursor=…]`. */
export function bybitPerpInstrumentsUrl(
  cursor?: string,
  baseUrl: string = BYBIT_PERP_REST_BASE_URL,
): string {
  const base = `${trimTrailingSlash(baseUrl)}/v5/market/instruments-info?category=linear&limit=1000`;
  return cursor !== undefined && cursor !== ''
    ? `${base}&cursor=${encodeURIComponent(cursor)}`
    : base;
}

/** Builds `/v5/market/tickers?category=linear`. */
export function bybitPerpTickersUrl(baseUrl: string = BYBIT_PERP_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/v5/market/tickers?category=linear`;
}

/** Parses `/v5/market/kline?category=linear` rows into candles sorted oldest-first. */
export function parseBybitPerpCandles(
  body: string,
  base: Timeframe,
  nextBucket: (timeframe: Timeframe, openTime: EpochMs) => EpochMs,
): ProviderResult<Candle[]> {
  const result = unwrapBybitResult(body);
  if (!result.ok) return result;
  if (!Array.isArray(result.value.list)) {
    return { ok: false, error: dataError('bybit_perp', 'expected a kline list') };
  }

  const candles: Candle[] = [];
  for (const row of result.value.list) {
    if (!Array.isArray(row) || row.length < 6) {
      return { ok: false, error: dataError('bybit_perp', 'malformed kline row') };
    }
    const openTime = strictNumber(row[0]);
    const open = strictNumber(row[1]);
    const high = strictNumber(row[2]);
    const low = strictNumber(row[3]);
    const close = strictNumber(row[4]);
    const volume = strictNumber(row[5]);
    if (
      openTime === undefined ||
      !Number.isSafeInteger(openTime) ||
      open === undefined ||
      high === undefined ||
      low === undefined ||
      close === undefined ||
      volume === undefined
    ) {
      return { ok: false, error: dataError('bybit_perp', 'invalid kline numeric field') };
    }
    candles.push({
      openTime,
      closeTime: nextBucket(base, openTime) - 1,
      open,
      high,
      low,
      close,
      volume,
    });
  }
  candles.sort((a, b) => a.openTime - b.openTime);
  return { ok: true, value: candles };
}

export interface BybitPerpClassification {
  readonly assetClass: AssetClass;
  readonly country?: string;
}

/** Classifies a Bybit V5 linear perpetual from `symbolType` and `baseCoin`. */
export function classifyBybitPerpInstrument(
  baseCoin: string,
  symbolType: string | undefined,
): BybitPerpClassification {
  const upperBase = baseCoin.toUpperCase();
  const lowerType = (symbolType ?? '').toLowerCase();

  if (lowerType === 'commodity' || KNOWN_COMMODITY_BASES.has(upperBase)) {
    return { assetClass: 'commodity' };
  }
  if (lowerType === 'forex' || lowerType === 'fx' || KNOWN_FOREX_BASES.has(upperBase)) {
    return { assetClass: 'forex' };
  }
  if (lowerType === 'etf' || KNOWN_ETF_BASES.has(upperBase)) {
    return { assetClass: 'etf', country: 'US' };
  }
  if (lowerType === 'index' || KNOWN_INDEX_BASES.has(upperBase)) {
    return { assetClass: 'index' };
  }
  if (lowerType === 'stock' || lowerType === 'equity') {
    return { assetClass: 'stock', country: 'US' };
  }
  return { assetClass: 'crypto' };
}

export interface BybitPerpInstrumentsPage {
  readonly listings: MarketListing[];
  readonly nextCursor?: string;
}

/**
 * Parses one page of `/v5/market/instruments-info?category=linear`, keeping only active
 * `LinearPerpetual` contracts (`status === 'Trading'`).
 */
export function parseBybitPerpInstruments(body: string): ProviderResult<BybitPerpInstrumentsPage> {
  const result = unwrapBybitResult(body);
  if (!result.ok) return result;
  if (!Array.isArray(result.value.list)) {
    return { ok: false, error: dataError('bybit_perp', 'expected an instruments list') };
  }

  const listings: MarketListing[] = [];
  for (const item of result.value.list) {
    if (!isRecord(item)) continue;
    if (item.status !== 'Trading') continue;
    if (item.contractType !== 'LinearPerpetual') continue;
    if (typeof item.symbol !== 'string' || item.symbol === '') continue;
    if (typeof item.baseCoin !== 'string' || item.baseCoin === '') continue;
    if (typeof item.quoteCoin !== 'string' || item.quoteCoin === '') continue;

    const symbolType = typeof item.symbolType === 'string' ? item.symbolType : undefined;
    const classified = classifyBybitPerpInstrument(item.baseCoin, symbolType);
    listings.push({
      market: { source: 'bybit_perp', symbol: item.symbol },
      symbol: `${item.baseCoin}/${item.quoteCoin}`,
      base: item.baseCoin,
      quote: item.quoteCoin,
      kind: 'perp',
      assetClass: classified.assetClass,
      currency: item.quoteCoin,
      trades24_7: true,
      ...(classified.country !== undefined ? { country: classified.country } : {}),
    });
  }

  const nextCursor =
    typeof result.value.nextPageCursor === 'string' && result.value.nextPageCursor !== ''
      ? result.value.nextPageCursor
      : undefined;
  return {
    ok: true,
    value: nextCursor !== undefined ? { listings, nextCursor } : { listings },
  };
}

/** Volume turnover helper for Bybit linear quotes. */
export function bybitPerpVolume(
  symbol: string,
  baseVolume: number,
  turnover: number | undefined,
): readonly [volume: number, unit: VolumeUnit] {
  const upper = symbol.toUpperCase();
  if (
    turnover !== undefined &&
    turnover > 0 &&
    DOLLAR_QUOTES.some((quote) => upper.endsWith(quote))
  ) {
    return [turnover, 'quote'];
  }
  return [baseVolume, 'base'];
}

/** Parses one Bybit linear ticker object (shared by REST and WebSocket). */
export function parseBybitPerpTicker(
  item: unknown,
): { readonly symbol: string; readonly quote: SourceQuote } | undefined {
  if (!isRecord(item) || typeof item.symbol !== 'string' || item.symbol === '') return undefined;
  const price = finiteNumber(item.lastPrice);
  if (price === undefined || price <= 0) return undefined;

  const prev = finiteNumber(item.prevPrice24h);
  const referencePrice = prev !== undefined && prev > 0 ? prev : undefined;
  const baseVolume = finiteNumber(item.volume24h);
  const turnover = finiteNumber(item.turnover24h);
  const volumeEntry =
    baseVolume !== undefined ? bybitPerpVolume(item.symbol, baseVolume, turnover) : undefined;

  return {
    symbol: item.symbol.toUpperCase(),
    quote: {
      price,
      ...(referencePrice !== undefined ? { referencePrice } : {}),
      ...(volumeEntry !== undefined
        ? { volume24h: volumeEntry[0], volumeUnit: volumeEntry[1] }
        : {}),
    },
  };
}

/** Parses `/v5/market/tickers?category=linear`, keyed by caller symbol spelling. */
export function parseBybitPerpQuotes(
  body: string,
  symbols: readonly string[],
  nowMs?: EpochMs,
): ProviderResult<Map<string, SourceQuote>> {
  const result = unwrapBybitResult(body);
  if (!result.ok) return result;
  if (!Array.isArray(result.value.list)) {
    return { ok: false, error: dataError('bybit_perp', 'expected a ticker list') };
  }

  const byId = new Map<string, SourceQuote>();
  for (const item of result.value.list) {
    const parsed = parseBybitPerpTicker(item);
    if (parsed === undefined) continue;
    byId.set(parsed.symbol, nowMs !== undefined ? { ...parsed.quote, time: nowMs } : parsed.quote);
  }

  const quotes = new Map<string, SourceQuote>();
  for (const asked of symbols) {
    const quote = byId.get(bybitPerpSymbolId(asked));
    if (quote !== undefined) {
      quotes.set(asked, quote);
    }
  }
  return { ok: true, value: quotes };
}
