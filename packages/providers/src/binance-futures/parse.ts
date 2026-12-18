// Pure Binance USDⓈ-M perpetual futures REST URL builders, symbol mapping, asset classification,
// response parsers and HTTP status classification.
import { apiSymbol } from '@md/core/market/instrument';
import { sourceNatives } from '@md/core/market/natives';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import type { AssetClass, VolumeUnit } from '@md/protocol/market';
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

/** Default Binance USDⓈ-M Futures public REST API origin. */
export const BINANCE_FUTURES_REST_BASE_URL = 'https://fapi.binance.com';

/** Binance USDⓈ-M Futures native candle intervals (`sourceNatives('binance_futures')`). */
export const BINANCE_FUTURES_NATIVES: readonly Timeframe[] = sourceNatives('binance_futures');

const DOLLAR_QUOTES = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'USD'] as const;

const KNOWN_COMMODITY_BASES: ReadonlySet<string> = new Set([
  'XAU',
  'XAG',
  'XPT',
  'XPD',
  'PAXG',
  'WTI',
  'BRENT',
  'CL',
  'NG',
  'XCU',
  'COPPER',
  'OIL',
]);

const KNOWN_ETF_BASES: ReadonlySet<string> = new Set([
  'SPY',
  'QQQ',
  'IWM',
  'DIA',
  'GLD',
  'SLV',
  'TLT',
  'USO',
  'VOO',
  'VTI',
  'ARKK',
  'EEM',
  'EWJ',
  'FXI',
  'XLF',
  'XLE',
  'XLK',
]);

const KNOWN_INDEX_BASES: ReadonlySet<string> = new Set([
  'SPX',
  'NDX',
  'DJI',
  'RUT',
  'VIX',
  'DXY',
  'HSI',
  'NKY',
  'DAX',
  'FTSE',
  'KOSPI',
  'DEFI',
  'BTCDOM',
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
  'SEK',
  'NOK',
  'MXN',
  'ZAR',
  'TRY',
]);

/** Where the shares of each `underlyingType` trade (Binance sends no exchange tag of its own). */
const EQUITY_MARKETS: Readonly<
  Record<string, { readonly country: string; readonly exchange?: string }>
> = {
  EQUITY: { country: 'US' },
  HK_EQUITY: { country: 'HK', exchange: 'HKEX' },
  KR_EQUITY: { country: 'KR', exchange: 'KRX' },
  CN_EQUITY: { country: 'CN' },
};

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

/** Canonical Binance USDⓈ-M API symbol (`BTC/USDT` → `BTCUSDT`). */
export function binanceFuturesSymbolId(symbol: string): string {
  return apiSymbol({ source: 'binance_futures', symbol });
}

/** Classifies a Binance Futures HTTP error status (>= 400). */
export function classifyBinanceFuturesStatus(status: number, retryAfterMs?: number): ProviderError {
  if (status === 400) {
    return unknownMarketError('binance_futures', 'Unknown symbol on Binance Futures');
  }
  return mapHttpStatus('binance_futures', status, retryAfterMs);
}

/** Builds `/fapi/v1/klines?symbol=…&interval=…&limit=…`. */
export function binanceFuturesKlinesUrl(
  symbol: string,
  interval: string,
  limit: number,
  baseUrl: string = BINANCE_FUTURES_REST_BASE_URL,
): string {
  const id = encodeURIComponent(binanceFuturesSymbolId(symbol));
  return `${trimTrailingSlash(baseUrl)}/fapi/v1/klines?symbol=${id}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
}

/** Builds `/fapi/v1/klines` for a bounded `[startMs, endMs]` range. */
export function binanceFuturesKlinesRangeUrl(
  symbol: string,
  interval: string,
  startMs: EpochMs,
  endMs: EpochMs,
  limit: number,
  baseUrl: string = BINANCE_FUTURES_REST_BASE_URL,
): string {
  const id = encodeURIComponent(binanceFuturesSymbolId(symbol));
  return `${trimTrailingSlash(baseUrl)}/fapi/v1/klines?symbol=${id}&interval=${encodeURIComponent(interval)}&startTime=${startMs}&endTime=${endMs}&limit=${limit}`;
}

/** Builds `/fapi/v1/exchangeInfo`. */
export function binanceFuturesExchangeInfoUrl(
  baseUrl: string = BINANCE_FUTURES_REST_BASE_URL,
): string {
  return `${trimTrailingSlash(baseUrl)}/fapi/v1/exchangeInfo`;
}

/** Builds `/fapi/v1/ticker/24hr` (all symbols, or a single `?symbol=…`). */
export function binanceFuturesTickerUrl(
  symbol?: string,
  baseUrl: string = BINANCE_FUTURES_REST_BASE_URL,
): string {
  const root = `${trimTrailingSlash(baseUrl)}/fapi/v1/ticker/24hr`;
  if (symbol === undefined) return root;
  return `${root}?symbol=${encodeURIComponent(binanceFuturesSymbolId(symbol))}`;
}

function parseKlineRow(row: unknown): ProviderResult<Candle> {
  if (!Array.isArray(row)) {
    return { ok: false, error: dataError('binance_futures', 'kline row is not an array') };
  }
  const openTime = parseSafeInt(row[0]);
  if (openTime === undefined) {
    return { ok: false, error: dataError('binance_futures', 'missing open time') };
  }
  const open = strictNumber(row[1]);
  if (open === undefined) {
    return { ok: false, error: dataError('binance_futures', 'invalid field 1') };
  }
  const high = strictNumber(row[2]);
  if (high === undefined) {
    return { ok: false, error: dataError('binance_futures', 'invalid field 2') };
  }
  const low = strictNumber(row[3]);
  if (low === undefined) {
    return { ok: false, error: dataError('binance_futures', 'invalid field 3') };
  }
  const close = strictNumber(row[4]);
  if (close === undefined) {
    return { ok: false, error: dataError('binance_futures', 'invalid field 4') };
  }
  const volume = strictNumber(row[5]);
  if (volume === undefined) {
    return { ok: false, error: dataError('binance_futures', 'invalid field 5') };
  }
  const closeTime = parseSafeInt(row[6]) ?? openTime;
  return {
    ok: true,
    value: { openTime, closeTime, open, high, low, close, volume },
  };
}

/** Parses Binance USDⓈ-M `/fapi/v1/klines` rows into candles sorted oldest-first. */
export function parseBinanceFuturesKlines(body: string): ProviderResult<Candle[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('binance_futures', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('binance_futures', 'expected a JSON array') };
  }

  const candles: Candle[] = [];
  for (const row of value) {
    const parsed = parseKlineRow(row);
    if (!parsed.ok) return parsed;
    candles.push(parsed.value);
  }
  candles.sort((a, b) => a.openTime - b.openTime);
  return { ok: true, value: candles };
}

export interface BinanceFuturesClassification {
  readonly assetClass: AssetClass;
  readonly country?: string;
  readonly exchange?: string;
}

function countryAndExchangeFromSubTypes(subTypes: readonly string[]): {
  readonly country?: string;
  readonly exchange?: string;
} {
  let country: string | undefined;
  let exchange: string | undefined;
  for (const raw of subTypes) {
    const tag = raw.toUpperCase();
    if (tag === 'NASDAQ') {
      country = 'US';
      exchange = 'NASDAQ';
    } else if (tag === 'NYSE') {
      country = 'US';
      exchange = 'NYSE';
    } else if (tag === 'US' || tag === 'US_STOCK' || tag === 'US_EQUITY') {
      country ??= 'US';
    } else if (tag === 'HK' || tag === 'HK_STOCK' || tag === 'HKEX') {
      country = 'HK';
      exchange = 'HKEX';
    } else if (tag === 'KR' || tag === 'KR_STOCK' || tag === 'KRX') {
      country = 'KR';
      exchange = 'KRX';
    } else if (tag === 'CN' || tag === 'CN_STOCK' || tag === 'CHINA') {
      country ??= 'CN';
    } else if (tag === 'JP' || tag === 'JP_STOCK' || tag === 'TSE') {
      country = 'JP';
      exchange = 'TSE';
    } else if (tag === 'EU' || tag === 'DE') {
      country ??= tag === 'DE' ? 'DE' : 'EU';
    }
  }
  return {
    ...(country !== undefined ? { country } : {}),
    ...(exchange !== undefined ? { exchange } : {}),
  };
}

/**
 * Classifies a Binance USDⓈ-M perpetual contract from `underlyingType`, `underlyingSubType` and
 * base symbol. Non-crypto TradFi perps (stocks, ETFs, indices, commodities, FX) carry their asset
 * class and underlying country/exchange when known.
 */
export function classifyBinanceFuturesContract(
  base: string,
  underlyingType: string | undefined,
  underlyingSubTypes: readonly string[],
): BinanceFuturesClassification {
  const upperBase = base.toUpperCase();
  const upperType = (underlyingType ?? '').toUpperCase();
  const tags = underlyingSubTypes.map((tag) => tag.toUpperCase());
  const hasTag = (candidates: readonly string[]) =>
    candidates.some((candidate) => tags.includes(candidate));
  const geo = countryAndExchangeFromSubTypes(tags);

  if (
    upperType === 'COMMODITY' ||
    hasTag(['COMMODITY', 'METALS', 'PRECIOUS_METALS', 'ENERGY', 'GOLD', 'SILVER']) ||
    KNOWN_COMMODITY_BASES.has(upperBase)
  ) {
    return { assetClass: 'commodity' };
  }

  if (
    upperType === 'FOREX' ||
    upperType === 'FX' ||
    hasTag(['FOREX', 'FX']) ||
    KNOWN_FOREX_BASES.has(upperBase)
  ) {
    return { assetClass: 'forex' };
  }

  if (upperType === 'ETF' || hasTag(['ETF']) || KNOWN_ETF_BASES.has(upperBase)) {
    return {
      assetClass: 'etf',
      ...(geo.country !== undefined ? { country: geo.country } : { country: 'US' }),
      ...(geo.exchange !== undefined ? { exchange: geo.exchange } : {}),
    };
  }

  if (upperType === 'INDEX' || hasTag(['INDEX', 'INDICES']) || KNOWN_INDEX_BASES.has(upperBase)) {
    return {
      assetClass: 'index',
      ...(geo.country !== undefined ? { country: geo.country } : {}),
    };
  }

  // Binance names a share's market in its type (`HK_EQUITY`), and plain `EQUITY` is a US share.
  const listed = EQUITY_MARKETS[upperType];
  if (listed !== undefined) {
    const exchange = geo.exchange ?? listed.exchange;
    return {
      assetClass: 'stock',
      country: geo.country ?? listed.country,
      ...(exchange !== undefined ? { exchange } : {}),
    };
  }

  // A company before its listing (`PREMARKET`, tagged `TradFi`): a share with no market yet. A
  // `PREMARKET` contract without the tag is a token before its launch, which is crypto.
  if (upperType === 'PREMARKET') {
    return hasTag(['TRADFI']) ? { assetClass: 'stock' } : { assetClass: 'crypto' };
  }

  if (
    upperType === 'STOCK' ||
    upperType === 'TRADFI' ||
    hasTag([
      'STOCK',
      'EQUITY',
      'TRADFI',
      'US_STOCK',
      'HK_STOCK',
      'KR_STOCK',
      'CN_STOCK',
      'JP_STOCK',
    ])
  ) {
    return {
      assetClass: 'stock',
      country: geo.country ?? 'US',
      ...(geo.exchange !== undefined ? { exchange: geo.exchange } : {}),
    };
  }

  return { assetClass: 'crypto' };
}

/**
 * The perpetual contract types (`contractType`): crypto's `PERPETUAL`, and `TRADIFI_PERPETUAL` for
 * shares, commodities and currencies (on 2026-11-24, 249 of the 286 non-crypto contracts).
 */
const PERPETUAL_CONTRACTS: ReadonlySet<unknown> = new Set(['PERPETUAL', 'TRADIFI_PERPETUAL']);

/**
 * Parses `/fapi/v1/exchangeInfo`, keeping only active perpetual contracts (`status === 'TRADING'`).
 */
export function parseBinanceFuturesExchangeInfo(body: string): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('binance_futures', errorMessage(error)) };
  }
  if (!isRecord(value) || !Array.isArray(value.symbols)) {
    return { ok: false, error: dataError('binance_futures', 'expected a symbols list') };
  }

  const listings: MarketListing[] = [];
  for (const item of value.symbols) {
    if (!isRecord(item)) continue;
    if (item.status !== 'TRADING') continue;
    if (!PERPETUAL_CONTRACTS.has(item.contractType)) continue;
    if (typeof item.symbol !== 'string' || item.symbol === '') continue;
    if (typeof item.baseAsset !== 'string' || item.baseAsset === '') continue;
    if (typeof item.quoteAsset !== 'string' || item.quoteAsset === '') continue;

    const underlyingType =
      typeof item.underlyingType === 'string' ? item.underlyingType : undefined;
    const underlyingSubTypes = Array.isArray(item.underlyingSubType)
      ? item.underlyingSubType.filter((tag): tag is string => typeof tag === 'string')
      : [];
    const classified = classifyBinanceFuturesContract(
      item.baseAsset,
      underlyingType,
      underlyingSubTypes,
    );

    const display = `${item.baseAsset}/${item.quoteAsset}`;
    listings.push({
      market: { source: 'binance_futures', symbol: item.symbol },
      symbol: display,
      base: item.baseAsset,
      quote: item.quoteAsset,
      kind: 'perp',
      assetClass: classified.assetClass,
      currency: item.quoteAsset,
      trades24_7: true,
      ...(classified.country !== undefined ? { country: classified.country } : {}),
      ...(classified.exchange !== undefined ? { exchange: classified.exchange } : {}),
    });
  }
  return { ok: true, value: listings };
}

/** Volume turnover helper for Binance USDⓈ-M quotes (quote turnover for USD-quoted perps). */
export function binanceFuturesVolume(
  symbol: string,
  baseVolume: number,
  quoteVolume: number | undefined,
): readonly [volume: number, unit: VolumeUnit] {
  const upper = symbol.toUpperCase();
  if (
    quoteVolume !== undefined &&
    quoteVolume > 0 &&
    DOLLAR_QUOTES.some((quote) => upper.endsWith(quote))
  ) {
    return [quoteVolume, 'quote'];
  }
  return [baseVolume, 'base'];
}

/** Parses `/fapi/v1/ticker/24hr` (array or single object), keyed by caller symbol spelling. */
export function parseBinanceFuturesQuotes(
  body: string,
  symbols: readonly string[],
): ProviderResult<Map<string, SourceQuote>> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('binance_futures', errorMessage(error)) };
  }

  const items: unknown[] = Array.isArray(value) ? value : isRecord(value) ? [value] : [];
  if (items.length === 0 && !Array.isArray(value)) {
    return { ok: false, error: dataError('binance_futures', 'expected a ticker array') };
  }

  const byId = new Map<string, SourceQuote>();
  for (const item of items) {
    if (!isRecord(item) || typeof item.symbol !== 'string') continue;
    const price = finiteNumber(item.lastPrice);
    if (price === undefined || price <= 0) continue;

    const open = finiteNumber(item.openPrice);
    const referencePrice = open !== undefined && open > 0 ? open : undefined;
    const baseVolume = finiteNumber(item.volume);
    const quoteVolume = finiteNumber(item.quoteVolume);
    const volumeEntry =
      baseVolume !== undefined
        ? binanceFuturesVolume(item.symbol, baseVolume, quoteVolume)
        : undefined;
    const closeTime = parseSafeInt(item.closeTime);

    byId.set(item.symbol.toUpperCase(), {
      price,
      ...(referencePrice !== undefined ? { referencePrice } : {}),
      ...(volumeEntry !== undefined
        ? { volume24h: volumeEntry[0], volumeUnit: volumeEntry[1] }
        : {}),
      ...(closeTime !== undefined && closeTime > 0 ? { time: closeTime } : {}),
    });
  }

  const quotes = new Map<string, SourceQuote>();
  for (const asked of symbols) {
    const quote = byId.get(binanceFuturesSymbolId(asked));
    if (quote !== undefined) {
      quotes.set(asked, quote);
    }
  }
  return { ok: true, value: quotes };
}
