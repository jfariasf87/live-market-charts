// Pure Frankfurter v2 REST URL builders, ISO date formatting, currency/metal catalog builder,
// daily rate series parser and quote extractor.
import { apiSymbol } from '@md/core/market/instrument';
import { sourceNatives } from '@md/core/market/natives';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import {
  dataError,
  type MarketListing,
  type ProviderResult,
  type SourceQuote,
  unknownMarketError,
} from '../provider/index.ts';

/** Default Frankfurter v2 public REST API origin. */
export const FRANKFURTER_REST_BASE_URL = 'https://api.frankfurter.dev/v2';

/** Frankfurter publishes daily reference rates only; coarser timeframes fold from 1D. */
export const FRANKFURTER_NATIVES: readonly Timeframe[] = sourceNatives('frankfurter');

const DAY_MS = 86_400_000;

/** Precious metals published via central-bank reference feeds in Frankfurter v2. */
export const FRANKFURTER_METAL_CODES: ReadonlySet<string> = new Set(['XAU', 'XAG', 'XPT', 'XPD']);

/** Currencies quoted with USD as the quote currency by market convention (e.g. EUR/USD, XAU/USD). */
const USD_QUOTE_BASES: ReadonlySet<string> = new Set([
  'EUR',
  'GBP',
  'AUD',
  'NZD',
  'XAU',
  'XAG',
  'XPT',
  'XPD',
]);

/** Major cross pairs added in addition to USD pairs. */
const EXTRA_CROSS_PAIRS: readonly (readonly [string, string])[] = [
  ['EUR', 'GBP'],
  ['EUR', 'JPY'],
  ['EUR', 'CHF'],
  ['EUR', 'CAD'],
  ['EUR', 'AUD'],
  ['GBP', 'JPY'],
  ['GBP', 'CHF'],
  ['AUD', 'JPY'],
  ['CHF', 'JPY'],
  ['XAU', 'EUR'],
  ['XAG', 'EUR'],
];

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

/** Formats an epoch timestamp as UTC `YYYY-MM-DD`. */
export function formatIsoDateUtc(ms: EpochMs): string {
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Parses `YYYY-MM-DD` into UTC midnight epoch ms, or `undefined` if invalid. */
export function parseIsoDateUtc(text: string): EpochMs | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(ms)) return undefined;
  // Reject calendar rollovers like 2026-02-30.
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return undefined;
  }
  return ms;
}

/** Splits a Frankfurter symbol (`EUR/USD`, `eur-usd`, `XAU/USD`) into `[base, quote]`. */
export function parseFrankfurterPair(
  symbol: string,
): readonly [base: string, quote: string] | undefined {
  const trimmed = symbol.trim();
  if (!trimmed.includes('/') && !trimmed.includes('-')) return undefined;
  const normalized = apiSymbol({ source: 'frankfurter', symbol: trimmed });
  const slash = normalized.indexOf('/');
  if (slash <= 0 || slash === normalized.length - 1) return undefined;
  const base = normalized.slice(0, slash);
  const quote = normalized.slice(slash + 1);
  if (!/^[A-Z]{3}$/.test(base) || !/^[A-Z]{3}$/.test(quote) || base === quote) {
    return undefined;
  }
  return [base, quote];
}

/** Builds `/v2/currencies`. */
export function frankfurterCurrenciesUrl(baseUrl: string = FRANKFURTER_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/currencies`;
}

/** Builds `/v2/rates?base=…&quotes=…[&from=…&to=…]`. */
export function frankfurterRatesUrl(
  base: string,
  quotes: readonly string[],
  range?: { readonly from?: string; readonly to?: string },
  baseUrl: string = FRANKFURTER_REST_BASE_URL,
): string {
  const params = new URLSearchParams();
  params.set('base', base.toUpperCase());
  if (quotes.length > 0) {
    params.set('quotes', quotes.map((q) => q.toUpperCase()).join(','));
  }
  if (range?.from !== undefined) params.set('from', range.from);
  if (range?.to !== undefined) params.set('to', range.to);
  return `${trimTrailingSlash(baseUrl)}/rates?${params.toString()}`;
}

export interface FrankfurterCurrencyInfo {
  readonly code: string;
  readonly name: string;
  readonly isMetal: boolean;
}

/**
 * Parses `/v2/currencies` (array of `{ iso_code, name, type }`, or legacy `{ CODE: Name }` map)
 * into currency listings paired under FX market conventions (`EUR/USD`, `USD/JPY`, `XAU/USD`, etc.).
 */
export function parseFrankfurterCurrencies(body: string): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('frankfurter', errorMessage(error)) };
  }

  const currencies = new Map<string, FrankfurterCurrencyInfo>();
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isRecord(item) || typeof item.iso_code !== 'string') continue;
      const code = item.iso_code.trim().toUpperCase();
      if (code.length < 3) continue;
      const name =
        typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : code;
      const isMetal =
        FRANKFURTER_METAL_CODES.has(code) ||
        (typeof item.type === 'string' && item.type.toLowerCase().includes('metal'));
      currencies.set(code, { code, name, isMetal });
    }
  } else if (isRecord(value)) {
    for (const [rawCode, rawName] of Object.entries(value)) {
      if (typeof rawName !== 'string') continue;
      const code = rawCode.trim().toUpperCase();
      if (code.length < 3) continue;
      currencies.set(code, {
        code,
        name: rawName.trim() || code,
        isMetal: FRANKFURTER_METAL_CODES.has(code),
      });
    }
  } else {
    return { ok: false, error: dataError('frankfurter', 'expected a currency list') };
  }

  if (currencies.size === 0) {
    return { ok: false, error: dataError('frankfurter', 'no currencies returned') };
  }

  const seen = new Set<string>();
  const listings: MarketListing[] = [];

  const addPair = (base: string, quote: string) => {
    const baseInfo = currencies.get(base);
    const quoteInfo = currencies.get(quote);
    if (baseInfo === undefined || quoteInfo === undefined || base === quote) return;
    const id = `${base}/${quote}`;
    if (seen.has(id)) return;
    seen.add(id);
    const isCommodity = baseInfo.isMetal || quoteInfo.isMetal;
    listings.push({
      market: { source: 'frankfurter', symbol: id },
      symbol: id,
      base,
      quote,
      name: `${baseInfo.name} / ${quoteInfo.name}`,
      kind: 'reference',
      assetClass: isCommodity ? 'commodity' : 'forex',
      currency: quote,
      trades24_7: false,
    });
  };

  if (currencies.has('USD')) {
    for (const code of currencies.keys()) {
      if (code === 'USD') continue;
      if (USD_QUOTE_BASES.has(code)) {
        addPair(code, 'USD');
      } else {
        addPair('USD', code);
      }
    }
  }

  for (const [base, quote] of EXTRA_CROSS_PAIRS) {
    addPair(base, quote);
  }

  return { ok: true, value: listings };
}

export interface FrankfurterRateRow {
  readonly date: string;
  readonly openTime: EpochMs;
  readonly base: string;
  readonly quote: string;
  readonly rate: number;
}

/**
 * Parses Frankfurter v2 `/v2/rates` flat JSON array `[{ date, base, quote, rate }]`.
 */
export function parseFrankfurterRates(body: string): ProviderResult<FrankfurterRateRow[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('frankfurter', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('frankfurter', 'expected a rates array') };
  }

  const rows: FrankfurterRateRow[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    if (
      typeof item.date !== 'string' ||
      typeof item.base !== 'string' ||
      typeof item.quote !== 'string' ||
      typeof item.rate !== 'number' ||
      !Number.isFinite(item.rate) ||
      item.rate <= 0
    ) {
      continue;
    }
    const openTime = parseIsoDateUtc(item.date);
    if (openTime === undefined) continue;
    rows.push({
      date: item.date,
      openTime,
      base: item.base.toUpperCase(),
      quote: item.quote.toUpperCase(),
      rate: item.rate,
    });
  }
  rows.sort((a, b) => a.openTime - b.openTime);
  return { ok: true, value: rows };
}

/** Converts parsed daily Frankfurter rates for `quote` into line-chart daily candles. */
export function frankfurterRowsToCandles(
  rows: readonly FrankfurterRateRow[],
  base: string,
  quote: string,
): Candle[] {
  const upperBase = base.toUpperCase();
  const upperQuote = quote.toUpperCase();
  const candles: Candle[] = [];
  for (const row of rows) {
    if (row.base !== upperBase || row.quote !== upperQuote) continue;
    candles.push({
      openTime: row.openTime,
      closeTime: row.openTime + DAY_MS - 1,
      open: row.rate,
      high: row.rate,
      low: row.rate,
      close: row.rate,
      volume: 0,
    });
  }
  candles.sort((a, b) => a.openTime - b.openTime);
  return candles;
}

/**
 * Extracts latest quote and previous-business-day reference price from Frankfurter rate rows
 * for a set of `(asked, base, quote)` targets.
 */
export function extractFrankfurterQuotes(
  rows: readonly FrankfurterRateRow[],
  targets: readonly { readonly asked: string; readonly base: string; readonly quote: string }[],
): Map<string, SourceQuote> {
  const byPair = new Map<string, FrankfurterRateRow[]>();
  for (const row of rows) {
    const key = `${row.base}/${row.quote}`;
    const bucket = byPair.get(key);
    if (bucket !== undefined) {
      bucket.push(row);
    } else {
      byPair.set(key, [row]);
    }
  }

  const out = new Map<string, SourceQuote>();
  for (const target of targets) {
    const series = byPair.get(`${target.base}/${target.quote}`);
    if (series === undefined || series.length === 0) continue;
    series.sort((a, b) => a.openTime - b.openTime);
    const latest = series.at(-1);
    if (latest === undefined) continue;
    const previous = series.length >= 2 ? series.at(-2) : undefined;
    out.set(target.asked, {
      price: latest.rate,
      ...(previous !== undefined ? { referencePrice: previous.rate } : {}),
      time: latest.openTime,
    });
  }
  return out;
}

/** Returns an `unknown_market` error when a Frankfurter symbol cannot be parsed as `BASE/QUOTE`. */
export function invalidFrankfurterPairError(symbol: string) {
  return unknownMarketError('frankfurter', `Invalid exchange rate pair "${symbol}"`);
}
