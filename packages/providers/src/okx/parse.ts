// Ported from DegenView src/service/market/okx.rs and OKX's part of
// src/service/watchlist_quotes/provider.rs (GPL-3.0-only).
// Pure OKX v5 protocol helpers: bar tokens, instrument ids, HTTP/envelope error classification,
// and parsers for candles, live spot instruments and spot tickers.
import { nextBucketStartMs } from '@md/core/market/bucket';
import { apiSymbol } from '@md/core/market/instrument';
import { sourceNatives } from '@md/core/market/natives';
import { timeframeLabel, timeframeParts } from '@md/core/market/timeframe';
import type { Candle, Timeframe } from '@md/protocol/base';
import type { VolumeUnit } from '@md/protocol/market';
import {
  dataError,
  type MarketListing,
  otherError,
  type ProviderError,
  type ProviderLimits,
  type ProviderResult,
  regionBlockedError,
  type SourceQuote,
  unknownMarketError,
} from '../provider/index.ts';
import { finiteNumber } from '../shared/numbers.ts';

/** Public OKX v5 REST API root (no API key required). */
export const OKX_BASE_URL = 'https://www.okx.com/api/v5';

/** Native candle lengths OKX serves itself, shortest first (`DataSource::Okx.natives()`). */
export const OKX_NATIVES: readonly Timeframe[] = sourceNatives('okx');

/**
 * OKX rate and paging limits (`okx::PAGING` and design §2):
 * 300 rows per request, 120 pages (36,000 base candles), 20 requests per 2 s (100 ms spacing).
 */
export const OKX_LIMITS: ProviderLimits = Object.freeze({
  rate: Object.freeze({ kind: 'spacing', gapMs: 100 }),
  pageSize: 300,
  maxPages: 120,
  parallelRequests: 1,
  history: Object.freeze({ kind: 'unbounded' }),
});

/** One `/market/tickers?instType=SPOT` call answers every spot market (`provider::chunk_size`). */
export const OKX_MAX_QUOTE_SYMBOLS = 2_000;

/** Quote assets whose 24h turnover (`volCcy24h`) reads as a dollar figure (`DOLLAR_QUOTES`). */
const DOLLAR_QUOTES = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'USD'] as const;

const OKX_NATIVE_SET = new Set<Timeframe>(OKX_NATIVES);

/**
 * OKX's bar token for a candle length it serves itself: `5m`, `4H`, and the `utc` bars from six
 * hours up (`6Hutc`, `12Hutc`, `1Dutc`, `1Wutc`, `1Mutc`, `3Mutc`), because its plain ones are cut
 * at UTC+8 and this app's buckets are UTC. Returns `null` when `timeframe` is not an OKX native.
 */
export function okxBar(timeframe: Timeframe): string | null {
  const canonical = timeframeLabel(timeframe);
  if (!OKX_NATIVE_SET.has(canonical)) {
    return null;
  }
  const { count, unit } = timeframeParts(canonical);
  switch (unit) {
    case 'minute':
      return `${count}m`;
    case 'hour':
      return count < 6 ? `${count}H` : `${count}Hutc`;
    case 'day':
      return `${count}Dutc`;
    case 'week':
      return `${count}Wutc`;
    case 'month':
      return `${count}Mutc`;
  }
}

const BAR_TO_TIMEFRAME: ReadonlyMap<string, Timeframe> = new Map(
  OKX_NATIVES.flatMap((tf) => {
    const token = okxBar(tf);
    return token === null ? [] : [[token, tf] as const];
  }),
);

/** Inverse of `okxBar`: maps an OKX bar token (`"1H"`, `"1Dutc"`) back to a canonical `Timeframe`. */
export function okxTimeframeFromBar(bar: string): Timeframe | null {
  return BAR_TO_TIMEFRAME.get(bar) ?? null;
}

/** OKX's id of a market: `BTC-USDT`. `BTC/USDT` and a bare `BTC` (USDT) are accepted. */
export function okxInstrumentId(symbol: string): string {
  return apiSymbol({ source: 'okx', symbol });
}

/**
 * Provider-specific HTTP status hook for OKX public endpoints: HTTP 403 on unauthenticated public
 * endpoints signals regional/WAF blocking; other statuses fall through to `mapHttpStatus` (429/418
 * rate-limited, 451 region-blocked, everything else network).
 */
export function mapOkxStatus(status: number, _headers: Headers): ProviderError | undefined {
  if (status === 403) {
    return regionBlockedError(
      'okx',
      'OKX refused the request (HTTP 403): it is not available in every country',
    );
  }
  return undefined;
}

/** Whether an OKX v5 API error `code` signals rate limiting (50011, 50061). */
export function isOkxRateLimitCode(code: string): boolean {
  return code === '50011' || code === '50061';
}

/** Whether an OKX v5 API error `code` signals an unknown instrument (`51001`). */
export function isOkxUnknownMarketCode(code: string): boolean {
  return code === '51001';
}

/** Maps an OKX non-`"0"` API error `code` and `msg` to a typed `ProviderError`. */
export function classifyOkxApiError(code: string, msg: unknown): ProviderError {
  const detail = typeof msg === 'string' && msg !== '' ? msg : 'The request failed';
  const message = `OKX: ${detail}`;
  if (isOkxRateLimitCode(code)) {
    return { kind: 'rate_limited', source: 'okx', message };
  }
  if (isOkxUnknownMarketCode(code)) {
    return unknownMarketError('okx', message);
  }
  return otherError('okx', message);
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts the `data` rows of an OKX v5 JSON response (`okx::data_rows`), or maps a non-`"0"`
 * `code` to a typed `ProviderError`.
 */
export function extractOkxData(body: string): ProviderResult<unknown[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: dataError('okx', detail) };
  }
  if (!isObjectRecord(parsed)) {
    return { ok: false, error: dataError('okx', 'expected a JSON object') };
  }
  const code = parsed.code;
  if (typeof code !== 'string') {
    return { ok: false, error: dataError('okx', 'expected a string code') };
  }
  if (code !== '0') {
    return { ok: false, error: classifyOkxApiError(code, parsed.msg) };
  }
  if (!Array.isArray(parsed.data)) {
    return { ok: false, error: dataError('okx', 'expected a data array') };
  }
  return { ok: true, value: parsed.data };
}

function parseStrictInt(raw: string): number | null {
  if (!/^[+-]?\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseStrictFinite(raw: string): number | null {
  if (raw === '' || raw.trim() !== raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Parses one OKX candle array `[ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]`
 * (`okx::parse_row`), computing `closeTime` as 1 ms before the next bucket opens.
 */
export function parseOkxCandleRow(row: unknown, base: Timeframe): ProviderResult<Candle> {
  if (!Array.isArray(row)) {
    return { ok: false, error: dataError('okx', 'expected a candle row array') };
  }
  const text = (index: number): ProviderResult<string> => {
    const value = row[index];
    if (typeof value !== 'string') {
      return { ok: false, error: dataError('okx', `invalid field ${index}`) };
    }
    return { ok: true, value };
  };
  const number = (index: number): ProviderResult<number> => {
    const raw = text(index);
    if (!raw.ok) return raw;
    const parsed = parseStrictFinite(raw.value);
    if (parsed === null) {
      return { ok: false, error: dataError('okx', `invalid field ${index}`) };
    }
    return { ok: true, value: parsed };
  };

  const tsText = text(0);
  if (!tsText.ok) return tsText;
  const openTime = parseStrictInt(tsText.value);
  if (openTime === null) {
    return { ok: false, error: dataError('okx', 'invalid timestamp') };
  }

  const open = number(1);
  if (!open.ok) return open;
  const high = number(2);
  if (!high.ok) return high;
  const low = number(3);
  if (!low.ok) return low;
  const close = number(4);
  if (!close.ok) return close;
  const volume = number(5);
  if (!volume.ok) return volume;

  return {
    ok: true,
    value: {
      openTime,
      closeTime: nextBucketStartMs(base, openTime) - 1,
      open: open.value,
      high: high.value,
      low: low.value,
      close: close.value,
      volume: volume.value,
    },
  };
}

/** Parses an OKX `/market/candles` or `/market/history-candles` response, sorted oldest first. */
export function parseOkxCandles(body: string, base: Timeframe): ProviderResult<Candle[]> {
  const rows = extractOkxData(body);
  if (!rows.ok) return rows;

  const candles: Candle[] = [];
  for (const row of rows.value) {
    const parsed = parseOkxCandleRow(row, base);
    if (!parsed.ok) return parsed;
    candles.push(parsed.value);
  }
  candles.sort((a, b) => a.openTime - b.openTime);
  return { ok: true, value: candles };
}

/**
 * Parses `/public/instruments?instType=SPOT` (`okx::parse_pairs`), keeping only `live` markets
 * with non-empty `instId`, `baseCcy` and `quoteCcy`.
 */
export function parseOkxInstruments(body: string): ProviderResult<MarketListing[]> {
  const rows = extractOkxData(body);
  if (!rows.ok) return rows;

  const listings: MarketListing[] = [];
  for (const row of rows.value) {
    if (!isObjectRecord(row) || row.state !== 'live') continue;
    const id = typeof row.instId === 'string' && row.instId !== '' ? row.instId : undefined;
    const base = typeof row.baseCcy === 'string' && row.baseCcy !== '' ? row.baseCcy : undefined;
    const quote =
      typeof row.quoteCcy === 'string' && row.quoteCcy !== '' ? row.quoteCcy : undefined;
    if (id === undefined || base === undefined || quote === undefined) continue;
    listings.push({
      market: { source: 'okx', symbol: id },
      symbol: id,
      base,
      quote,
      kind: 'spot',
    });
  }
  return { ok: true, value: listings };
}

/**
 * Parses one OKX spot ticker object (`/market/tickers` and the `tickers` WebSocket channel carry
 * the same fields; `provider::okx_ticker`). Returns `[upperInstId, SourceQuote]` or `null` when
 * the price is missing or non-positive.
 */
export function parseOkxTicker(ticker: unknown): readonly [string, SourceQuote] | null {
  if (!isObjectRecord(ticker)) return null;
  if (typeof ticker.instId !== 'string' || ticker.instId === '') return null;
  const id = ticker.instId.toUpperCase();
  const price = finiteNumber(ticker.last);
  if (price === undefined || price <= 0) return null;

  const open24h = finiteNumber(ticker.open24h);
  const referencePrice = open24h !== undefined && open24h > 0 ? open24h : undefined;

  const rawTs = finiteNumber(ticker.ts);
  const truncatedTs = rawTs !== undefined ? Math.trunc(rawTs) : undefined;
  const time =
    truncatedTs !== undefined && truncatedTs >= 0 && Number.isSafeInteger(truncatedTs)
      ? truncatedTs
      : undefined;

  // Turnover is only a dollar figure on a dollar-quoted pair; otherwise report units traded.
  const dollarQuoted = DOLLAR_QUOTES.some((quote) => id.endsWith(quote));
  const turnover = dollarQuoted ? finiteNumber(ticker.volCcy24h) : undefined;
  const units = finiteNumber(ticker.vol24h);

  let volume24h: number | undefined;
  let volumeUnit: VolumeUnit | undefined;
  if (turnover !== undefined && turnover >= 0) {
    volume24h = turnover;
    volumeUnit = 'quote';
  } else if (units !== undefined && units >= 0) {
    volume24h = units;
    volumeUnit = 'base';
  }

  const quote: {
    price: number;
    referencePrice?: number;
    volume24h?: number;
    volumeUnit?: VolumeUnit;
    time?: number;
  } = { price };
  if (referencePrice !== undefined) quote.referencePrice = referencePrice;
  if (volume24h !== undefined && volumeUnit !== undefined) {
    quote.volume24h = volume24h;
    quote.volumeUnit = volumeUnit;
  }
  if (time !== undefined) quote.time = time;

  return [id, quote];
}

/**
 * Parses `/market/tickers?instType=SPOT` (`provider::parse_okx`) and returns only the requested
 * `symbols`, keyed by each requested symbol as asked.
 */
export function parseOkxTickers(
  body: string,
  symbols: readonly string[],
): ProviderResult<Map<string, SourceQuote>> {
  const rows = extractOkxData(body);
  if (!rows.ok) return rows;

  const tickers = new Map<string, SourceQuote>();
  for (const row of rows.value) {
    const entry = parseOkxTicker(row);
    if (entry !== null) {
      tickers.set(entry[0], entry[1]);
    }
  }

  const quotes = new Map<string, SourceQuote>();
  for (const symbol of symbols) {
    const quote = tickers.get(okxInstrumentId(symbol)) ?? tickers.get(symbol.toUpperCase());
    if (quote !== undefined) {
      quotes.set(symbol, quote);
    }
  }
  return { ok: true, value: quotes };
}
