// Pure Hyperliquid Info API request builders, HIP-3 builder DEX classification, candle/quote
// parsers and symbol normalization.
import { apiSymbol } from '@md/core/market/instrument';
import { sourceNatives } from '@md/core/market/natives';
import { timeframeInterval } from '@md/core/market/timeframe';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import type { AssetClass } from '@md/protocol/market';
import {
  dataError,
  type MarketListing,
  type ProviderResult,
  type SourceQuote,
} from '../provider/index.ts';
import { finiteNumber } from '../shared/numbers.ts';

/** Default Hyperliquid public Info API endpoint. */
export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';

/** Hyperliquid native candle intervals (`sourceNatives('hyperliquid')`). */
export const HYPERLIQUID_NATIVES: readonly Timeframe[] = sourceNatives('hyperliquid');

/** Maximum candles Hyperliquid returns for any single coin/interval (`candleSnapshot`). */
export const HYPERLIQUID_MAX_CANDLES = 5_000;

/** Known commodity symbols on Hyperliquid HIP-3 builder DEXs. */
const HIP3_COMMODITIES: ReadonlySet<string> = new Set([
  'GOLD',
  'SILVER',
  'XAU',
  'XAG',
  'XPT',
  'XPD',
  'PLATINUM',
  'PALLADIUM',
  'COPPER',
  'OIL',
  'CL',
  'WTI',
  'BRENT',
  'USOIL',
  'UKOIL',
  'NATGAS',
  'NG',
  'URANIUM',
]);

/** Known forex symbols on Hyperliquid HIP-3 builder DEXs. */
const HIP3_FOREX: ReadonlySet<string> = new Set([
  'EUR',
  'GBP',
  'JPY',
  'CHF',
  'CAD',
  'AUD',
  'NZD',
  'CNH',
  'USDJPY',
  'EURUSD',
  'GBPUSD',
  'USDCHF',
  'USDCAD',
  'AUDUSD',
  'USDKRW',
]);

/** Known ETF symbols on Hyperliquid HIP-3 builder DEXs. */
const HIP3_ETFS: ReadonlySet<string> = new Set([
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
  'EWY',
  'EWJ',
  'EEM',
  'SMH',
  'XLF',
  'XLE',
  'XLK',
  'IBIT',
  'ETHA',
]);

/** Known index symbols on Hyperliquid HIP-3 builder DEXs. */
const HIP3_INDICES: ReadonlySet<string> = new Set([
  'SPX',
  'SPX500',
  'US500',
  'XYZ100',
  'NDX',
  'NDX100',
  'NAS100',
  'DJI',
  'US30',
  'RUT',
  'VIX',
  'DXY',
  'JP225',
  'NIKKEI',
  'KR200',
  'KOSPI',
  'HSI',
  'DAX',
  'FTSE',
  'MAG7',
  'SEMI',
  'TECH',
]);

/** Known non-US international equity symbols on HIP-3 builder DEXs (country + exchange). */
const HIP3_INTL_STOCKS: Readonly<
  Record<string, { readonly country: string; readonly exchange?: string; readonly name?: string }>
> = {
  SAMSUNG: { country: 'KR', exchange: 'KRX', name: 'Samsung Electronics' },
  HYNIX: { country: 'KR', exchange: 'KRX', name: 'SK Hynix' },
  SKHYNIX: { country: 'KR', exchange: 'KRX', name: 'SK Hynix' },
  HYUNDAI: { country: 'KR', exchange: 'KRX', name: 'Hyundai Motor' },
  SONY: { country: 'JP', exchange: 'TSE', name: 'Sony Group' },
  TOYOTA: { country: 'JP', exchange: 'TSE', name: 'Toyota Motor' },
  SOFTBANK: { country: 'JP', exchange: 'TSE', name: 'SoftBank Group' },
  NINTENDO: { country: 'JP', exchange: 'TSE', name: 'Nintendo' },
  RELIANCE: { country: 'IN', exchange: 'NSE', name: 'Reliance Industries' },
  TCS: { country: 'IN', exchange: 'NSE', name: 'Tata Consultancy Services' },
  INFY: { country: 'IN', exchange: 'NSE', name: 'Infosys' },
  TENCENT: { country: 'HK', exchange: 'HKEX', name: 'Tencent Holdings' },
  BABA: { country: 'CN', exchange: 'NYSE', name: 'Alibaba Group' },
  BYD: { country: 'HK', exchange: 'HKEX', name: 'BYD Company' },
  TSM: { country: 'TW', exchange: 'NYSE', name: 'TSMC' },
  ASML: { country: 'NL', exchange: 'NASDAQ', name: 'ASML Holding' },
  LVMH: { country: 'FR', exchange: 'EURONEXT', name: 'LVMH' },
  SAP: { country: 'DE', exchange: 'XETRA', name: 'SAP SE' },
};

/** Well-known US stocks traded on HIP-3 builder DEXs (`xyz`, `km`, `flx`, `cash`, etc.). */
const HIP3_US_STOCKS: ReadonlySet<string> = new Set([
  'AAPL',
  'MSFT',
  'NVDA',
  'AMZN',
  'GOOGL',
  'GOOG',
  'META',
  'TSLA',
  'AMD',
  'INTC',
  'NFLX',
  'PLTR',
  'COIN',
  'HOOD',
  'MSTR',
  'CRCL',
  'ORCL',
  'AVGO',
  'CRM',
  'COST',
  'JPM',
  'BAC',
  'GS',
  'V',
  'MA',
  'WMT',
  'DIS',
  'UBER',
  'ABNB',
  'ARM',
  'MU',
  'QCOM',
  'SMCI',
  'SOFI',
  'RIVN',
  'GME',
  'AMC',
  'UNH',
  'LLY',
  'XOM',
  'CVX',
  'BA',
  'CAT',
  'IBM',
  'KO',
  'PEP',
  'MCD',
  'NKE',
  'SBUX',
  'PYPL',
  'SQ',
  'SHOP',
  'SNOW',
  'NET',
  'CRWD',
  'PANW',
  'SPOT',
  'ROKU',
  'DELL',
  'HPE',
]);

/** Builder DEX names dedicated to TradFi/equities/commodities where unlisted coins are stocks. */
const TRADFI_DEX_NAMES: ReadonlySet<string> = new Set(['xyz', 'km', 'flx', 'cash', 'vntl', 'hyna']);

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message;
  return String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

/**
 * Canonical Hyperliquid coin identifier: main DEX is uppercase (`BTC`), HIP-3 builder DEXs keep
 * their lowercase `dex:` prefix (`xyz:NVDA`).
 */
export function hyperliquidCoin(symbol: string): string {
  return apiSymbol({ source: 'hyperliquid', symbol });
}

/** Splits a Hyperliquid coin into `{ dex?, ticker }` (e.g. `xyz:NVDA` → `{ dex: 'xyz', ticker: 'NVDA' }`). */
export function splitHyperliquidCoin(coin: string): {
  readonly dex?: string;
  readonly ticker: string;
} {
  const normalized = hyperliquidCoin(coin);
  const colon = normalized.indexOf(':');
  if (colon <= 0) {
    return { ticker: normalized };
  }
  return {
    dex: normalized.slice(0, colon),
    ticker: normalized.slice(colon + 1),
  };
}

/** Hyperliquid `candleSnapshot` interval token (`1m`, `1h`, `1d`, `1w`, `1M`). */
export function hyperliquidInterval(timeframe: Timeframe): string {
  return timeframeInterval(timeframe);
}

/** Builds the JSON body for `POST /info` `candleSnapshot`. */
export function hyperliquidCandleRequestBody(
  coin: string,
  interval: string,
  startTime: EpochMs,
  endTime: EpochMs,
): Record<string, unknown> {
  return {
    type: 'candleSnapshot',
    req: {
      coin: hyperliquidCoin(coin),
      interval,
      startTime,
      endTime,
    },
  };
}

/** Parses a Hyperliquid `candleSnapshot` array response into candles sorted oldest-first. */
export function parseHyperliquidCandles(body: string): ProviderResult<Candle[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('hyperliquid', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('hyperliquid', 'expected a candle array') };
  }

  const candles: Candle[] = [];
  for (const row of value) {
    if (!isRecord(row)) {
      return { ok: false, error: dataError('hyperliquid', 'candle row is not an object') };
    }
    const openTime = parseSafeInt(row.t);
    const closeTime = parseSafeInt(row.T);
    const open = finiteNumber(row.o);
    const high = finiteNumber(row.h);
    const low = finiteNumber(row.l);
    const close = finiteNumber(row.c);
    const volume = finiteNumber(row.v);
    if (
      openTime === undefined ||
      open === undefined ||
      high === undefined ||
      low === undefined ||
      close === undefined ||
      volume === undefined
    ) {
      return { ok: false, error: dataError('hyperliquid', 'invalid candle field') };
    }
    candles.push({
      openTime,
      closeTime: closeTime ?? openTime,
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

export interface HyperliquidDexInfo {
  readonly name: string;
  readonly fullName?: string;
}

/**
 * Parses `POST /info {"type":"perpDexs"}`. Entry 0 is `null` (the main validator-operated DEX);
 * remaining non-null objects describe builder-deployed HIP-3 DEXs (`{ name, fullName }`).
 */
export function parseHyperliquidPerpDexs(body: string): ProviderResult<HyperliquidDexInfo[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('hyperliquid', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('hyperliquid', 'expected a perpDexs array') };
  }

  const dexs: HyperliquidDexInfo[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.name !== 'string') continue;
    const name = entry.name.trim().toLowerCase();
    if (name === '') continue;
    const fullName =
      typeof entry.fullName === 'string' && entry.fullName.trim() !== ''
        ? entry.fullName.trim()
        : undefined;
    dexs.push(fullName !== undefined ? { name, fullName } : { name });
  }
  return { ok: true, value: dexs };
}

export interface HyperliquidClassification {
  readonly assetClass: AssetClass;
  readonly country?: string;
  readonly exchange?: string;
  readonly name?: string;
}

/**
 * Classifies a Hyperliquid coin (`BTC` on main DEX, or `xyz:NVDA`, `xyz:GOLD`, `km:SAMSUNG` on
 * HIP-3 builder DEXs) into its asset class and optional underlying country/exchange.
 */
export function classifyHyperliquidCoin(coin: string, dex?: string): HyperliquidClassification {
  const parts = splitHyperliquidCoin(coin);
  const resolvedDex = (dex ?? parts.dex)?.toLowerCase();
  const ticker = parts.ticker.toUpperCase();

  // Main DEX (validator-operated) lists crypto perpetuals.
  if (resolvedDex === undefined) {
    return { assetClass: 'crypto' };
  }

  if (HIP3_COMMODITIES.has(ticker)) {
    return { assetClass: 'commodity' };
  }
  if (HIP3_FOREX.has(ticker)) {
    return { assetClass: 'forex' };
  }
  if (HIP3_ETFS.has(ticker)) {
    return { assetClass: 'etf', country: 'US' };
  }
  if (HIP3_INDICES.has(ticker)) {
    return { assetClass: 'index' };
  }
  const intl = HIP3_INTL_STOCKS[ticker];
  if (intl !== undefined) {
    return {
      assetClass: 'stock',
      country: intl.country,
      ...(intl.exchange !== undefined ? { exchange: intl.exchange } : {}),
      ...(intl.name !== undefined ? { name: intl.name } : {}),
    };
  }
  if (HIP3_US_STOCKS.has(ticker)) {
    return { assetClass: 'stock', country: 'US' };
  }
  if (TRADFI_DEX_NAMES.has(resolvedDex)) {
    return { assetClass: 'stock', country: 'US' };
  }
  return { assetClass: 'crypto' };
}

/**
 * Parses `POST /info {"type":"meta"}` (or `{"type":"meta","dex":name}`) into `MarketListing[]`.
 * Skips delisted coins (`isDelisted: true`).
 */
export function parseHyperliquidMeta(
  body: string,
  dex?: HyperliquidDexInfo,
): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('hyperliquid', errorMessage(error)) };
  }
  if (!isRecord(value) || !Array.isArray(value.universe)) {
    return { ok: false, error: dataError('hyperliquid', 'expected meta.universe array') };
  }

  const listings: MarketListing[] = [];
  for (const item of value.universe) {
    if (!isRecord(item) || typeof item.name !== 'string') continue;
    if (item.isDelisted === true) continue;
    const rawName = item.name.trim();
    if (rawName === '') continue;

    // Builder DEX `meta` may return `xyz:NVDA` already prefixed or bare `NVDA`.
    const coinId =
      dex !== undefined && !rawName.includes(':')
        ? `${dex.name}:${rawName.toUpperCase()}`
        : hyperliquidCoin(rawName);
    const { ticker } = splitHyperliquidCoin(coinId);
    const classified = classifyHyperliquidCoin(coinId, dex?.name);
    const displayName =
      classified.name ?? (dex?.fullName !== undefined ? `${ticker} (${dex.fullName})` : undefined);

    listings.push({
      market: { source: 'hyperliquid', symbol: coinId },
      symbol: `${coinId}/USD`,
      base: ticker,
      quote: 'USD',
      kind: 'perp',
      assetClass: classified.assetClass,
      currency: 'USD',
      trades24_7: true,
      ...(displayName !== undefined ? { name: displayName } : {}),
      ...(classified.country !== undefined ? { country: classified.country } : {}),
      ...(classified.exchange !== undefined ? { exchange: classified.exchange } : {}),
    });
  }
  return { ok: true, value: listings };
}

/**
 * Parses `POST /info {"type":"metaAndAssetCtxs"}` (returns `[meta, assetCtxs[]]`) into quotes
 * keyed by caller's asked symbol spelling.
 */
export function parseHyperliquidAssetCtxs(
  body: string,
  symbols: readonly string[],
  dex?: string,
  nowMs?: EpochMs,
): ProviderResult<Map<string, SourceQuote>> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('hyperliquid', errorMessage(error)) };
  }
  if (!Array.isArray(value) || value.length < 2) {
    return { ok: false, error: dataError('hyperliquid', 'expected [meta, assetCtxs]') };
  }
  const [meta, ctxs] = value;
  if (!isRecord(meta) || !Array.isArray(meta.universe) || !Array.isArray(ctxs)) {
    return { ok: false, error: dataError('hyperliquid', 'invalid metaAndAssetCtxs shape') };
  }

  const byCoin = new Map<string, SourceQuote>();
  const count = Math.min(meta.universe.length, ctxs.length);
  for (let i = 0; i < count; i += 1) {
    const entry = meta.universe[i];
    const ctx = ctxs[i];
    if (!isRecord(entry) || typeof entry.name !== 'string' || !isRecord(ctx)) continue;

    const rawName = entry.name.trim();
    const coinId =
      dex !== undefined && !rawName.includes(':')
        ? `${dex.toLowerCase()}:${rawName.toUpperCase()}`
        : hyperliquidCoin(rawName);
    const price = finiteNumber(ctx.markPx) ?? finiteNumber(ctx.midPx);
    if (price === undefined || price <= 0) continue;

    const prev = finiteNumber(ctx.prevDayPx);
    const referencePrice = prev !== undefined && prev > 0 ? prev : undefined;
    const dayNtlVlm = finiteNumber(ctx.dayNtlVlm);
    const quote: SourceQuote = {
      price,
      ...(referencePrice !== undefined ? { referencePrice } : {}),
      ...(dayNtlVlm !== undefined && dayNtlVlm >= 0
        ? { volume24h: dayNtlVlm, volumeUnit: 'quote' as const }
        : {}),
      ...(nowMs !== undefined ? { time: nowMs } : {}),
    };
    byCoin.set(coinId, quote);
  }

  const out = new Map<string, SourceQuote>();
  for (const asked of symbols) {
    const quote = byCoin.get(hyperliquidCoin(asked));
    if (quote !== undefined) {
      out.set(asked, quote);
    }
  }
  return { ok: true, value: out };
}
