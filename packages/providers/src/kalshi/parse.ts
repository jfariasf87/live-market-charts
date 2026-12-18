// Ported from DegenView src/service/market/kalshi.rs (GPL-3.0-only).
// Pure Kalshi REST URL builders, candlestick window planning, series ranking, event stats,
// probability parsers and candlestick/quote extractors.
import { lineStepMinutes, lineWindow, MAX_LINE_POINTS } from '@md/core/market/line';
import type { Candle, Timeframe } from '@md/protocol/base';
import type { PredictionEventStats } from '@md/protocol/market';
import {
  downsampleCandles,
  parseIsoTimestampMs,
  replaceLastPrice,
  wholeDollars,
} from '../polymarket/parse.ts';
import {
  dataError,
  type MarketListing,
  otherError,
  type ProviderResult,
} from '../provider/index.ts';

export const KALSHI_REST_BASE_URL = 'https://external-api.kalshi.com/trade-api/v2';

/** The candlestick periods Kalshi serves, in minutes (`kalshi.rs::PERIODS`). */
export const KALSHI_PERIODS: readonly number[] = Object.freeze([1, 60, 1_440]);

export interface KalshiSeries {
  readonly ticker: string;
  readonly title: string;
  readonly category: string;
  readonly tags: readonly string[];
}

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

/** Kalshi prices are fixed-point strings ("0.5600") in 0…1 (`kalshi.rs::probability`). */
export function parseKalshiProbability(raw: unknown): number | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : undefined;
}

/**
 * `(periodMinutes, spanSeconds)` for the candlestick endpoint at `timeframe`
 * (`kalshi.rs::kalshi_window`).
 */
export function kalshiWindow(
  timeframe: Timeframe,
): readonly [periodMinutes: number, spanSec: number] {
  const window = lineWindow(timeframe);
  const step = lineStepMinutes(window);
  let period = KALSHI_PERIODS[0] ?? 1;
  for (let i = KALSHI_PERIODS.length - 1; i >= 0; i -= 1) {
    const candidate = KALSHI_PERIODS[i];
    if (candidate !== undefined && candidate <= step) {
      period = candidate;
      break;
    }
  }
  const spanMs = Math.min(window.spanMs, period * 60_000 * MAX_LINE_POINTS);
  return [period, Math.trunc(spanMs / 1_000)];
}

/** Parses `/series` JSON into `KalshiSeries[]`. */
export function parseKalshiSeriesList(body: string): ProviderResult<KalshiSeries[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('kalshi', errorMessage(error)) };
  }
  if (!isRecord(value)) {
    return { ok: false, error: dataError('kalshi', 'expected a series object') };
  }
  const rawSeries = Array.isArray(value.series) ? value.series : [];
  const out: KalshiSeries[] = [];
  for (const item of rawSeries) {
    if (!isRecord(item) || typeof item.ticker !== 'string' || item.ticker === '') continue;
    const title = typeof item.title === 'string' ? item.title : '';
    if (title === '') continue;
    const category = typeof item.category === 'string' ? item.category : '';
    const tags = Array.isArray(item.tags)
      ? item.tags.filter((tag): tag is string => typeof tag === 'string')
      : [];
    out.push({ ticker: item.ticker, title, category, tags });
  }
  return { ok: true, value: out };
}

/** Ranks Kalshi series by prefix match, title length, and ticker (`kalshi.rs::rank_series`). */
export function rankKalshiSeries(
  series: readonly KalshiSeries[],
  query: string,
  limit: number,
): KalshiSeries[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return [];
  const phrase = words.join(' ');

  const scored: Array<{ readonly score: number; readonly item: KalshiSeries }> = [];
  for (const item of series) {
    const title = item.title.toLowerCase();
    const ticker = item.ticker.toLowerCase();
    const haystackParts = [title, ticker, item.category.toLowerCase()];
    for (const tag of item.tags) {
      haystackParts.push(tag.toLowerCase());
    }
    const haystack = haystackParts.join(' ');
    if (!words.every((word) => haystack.includes(word))) continue;

    let score = 4;
    if (title.startsWith(phrase)) {
      score = 0;
    } else if (title.includes(` ${phrase}`)) {
      score = 1;
    } else if (ticker.startsWith(phrase) || ticker.startsWith(`kx${phrase}`)) {
      score = 2;
    } else if (title.includes(phrase)) {
      score = 3;
    }
    scored.push({ score, item });
  }

  scored.sort(
    (a, b) =>
      a.score - b.score ||
      a.item.title.length - b.item.title.length ||
      a.item.ticker.localeCompare(b.item.ticker),
  );
  return scored.slice(0, limit).map((entry) => entry.item);
}

/**
 * Sums Kalshi event figures over its open markets and computes the earliest close time
 * (`kalshi.rs::event_stats`).
 */
export function kalshiEventStats(
  event: Record<string, unknown>,
  markets: readonly Record<string, unknown>[],
): PredictionEventStats {
  const total = (key: string): number | undefined => {
    let sum: number | undefined;
    for (const market of markets) {
      const value = wholeDollars(market[key]);
      if (value === undefined) continue;
      sum = sum === undefined ? value : sum + value;
    }
    return sum;
  };

  let endsAt: number | undefined;
  for (const market of markets) {
    if (typeof market.close_time !== 'string') continue;
    const ms = parseIsoTimestampMs(market.close_time);
    if (ms !== undefined && (endsAt === undefined || ms < endsAt)) {
      endsAt = ms;
    }
  }

  const volume = total('volume_fp');
  const volume24h = total('volume_24h_fp');
  const openInterest = total('open_interest_fp');
  const category =
    typeof event.category === 'string' && event.category.trim() !== ''
      ? event.category.trim()
      : undefined;

  return {
    ...(volume !== undefined ? { volume } : {}),
    ...(volume24h !== undefined ? { volume24h } : {}),
    ...(openInterest !== undefined ? { openInterest } : {}),
    ...(endsAt !== undefined ? { endsAt } : {}),
    ...(category !== undefined ? { category } : {}),
  };
}

/** Converts one Kalshi event (with nested `markets`) into `MarketListing[]`. */
export function kalshiEventResults(
  event: unknown,
  fallbackSeriesTicker?: string,
  fallbackSeriesTitle?: string,
): MarketListing[] {
  if (!isRecord(event)) return [];
  const seriesTicker =
    typeof event.series_ticker === 'string' && event.series_ticker !== ''
      ? event.series_ticker
      : (fallbackSeriesTicker ?? '');
  if (seriesTicker === '') return [];
  const eventTitle =
    typeof event.title === 'string' && event.title.trim() !== ''
      ? event.title.trim()
      : (fallbackSeriesTitle ?? seriesTicker);

  const markets = Array.isArray(event.markets) ? event.markets : [];
  const tradable = markets.filter(
    (market): market is Record<string, unknown> => isRecord(market) && market.status === 'active',
  );
  if (tradable.length === 0) return [];

  const isSingle = tradable.length === 1;
  const stats = kalshiEventStats(event, tradable);
  const results: MarketListing[] = [];

  for (const market of tradable) {
    if (typeof market.ticker !== 'string' || market.ticker === '') continue;
    const short =
      typeof market.yes_sub_title === 'string' && market.yes_sub_title.trim() !== ''
        ? market.yes_sub_title.trim()
        : undefined;
    const title =
      typeof market.title === 'string' && market.title.trim() !== ''
        ? market.title.trim()
        : undefined;
    const label = (isSingle ? (title ?? short) : (short ?? title)) ?? '';
    if (label === '') continue;

    const ask = parseKalshiProbability(market.yes_ask_dollars);
    const price =
      (ask !== undefined && ask > 0 ? ask : undefined) ??
      parseKalshiProbability(market.last_price_dollars);

    results.push({
      market: { source: 'kalshi', symbol: `${seriesTicker}/${market.ticker}` },
      symbol: label,
      kind: 'prediction',
      assetClass: 'prediction',
      currency: 'USD',
      trades24_7: true,
      ...(price !== undefined ? { price } : {}),
      event: {
        title: eventTitle,
        stats,
      },
    });
  }
  return results;
}

/** Splits a Kalshi symbol `SERIES/MARKET` into `[series, market]`. */
export function splitKalshiSymbol(
  symbol: string,
): readonly [series: string, market: string] | undefined {
  const slash = symbol.indexOf('/');
  if (slash <= 0 || slash === symbol.length - 1) return undefined;
  return [symbol.slice(0, slash), symbol.slice(slash + 1)];
}

export function kalshiSeriesUrl(baseUrl: string = KALSHI_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/series`;
}

export function kalshiEventsUrl(
  seriesTicker?: string,
  limit = 20,
  baseUrl: string = KALSHI_REST_BASE_URL,
): string {
  const params = new URLSearchParams({
    status: 'open',
    with_nested_markets: 'true',
    limit: String(limit),
  });
  if (seriesTicker !== undefined && seriesTicker !== '') {
    params.set('series_ticker', seriesTicker);
  }
  return `${trimTrailingSlash(baseUrl)}/events?${params.toString()}`;
}

export function kalshiCandlesticksUrl(
  series: string,
  market: string,
  startTsSec: number,
  endTsSec: number,
  periodInterval: number,
  baseUrl: string = KALSHI_REST_BASE_URL,
): string {
  return `${trimTrailingSlash(baseUrl)}/series/${encodeURIComponent(series)}/markets/${encodeURIComponent(market)}/candlesticks?start_ts=${startTsSec}&end_ts=${endTsSec}&period_interval=${periodInterval}`;
}

export function kalshiMarketUrl(market: string, baseUrl: string = KALSHI_REST_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/markets/${encodeURIComponent(market)}`;
}

/** Parses `/series/{s}/markets/{m}/candlesticks` into line-chart candles (`kalshi.rs::fetch_klines`). */
export function parseKalshiCandlesticks(body: string): ProviderResult<Candle[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('kalshi', errorMessage(error)) };
  }
  if (!isRecord(value)) {
    return { ok: false, error: dataError('kalshi', 'expected a candlesticks object') };
  }
  const rawList = Array.isArray(value.candlesticks) ? value.candlesticks : [];

  const rows: Array<{ readonly t: number; readonly row: Record<string, unknown> }> = [];
  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const endSec =
      typeof item.end_period_ts === 'number' && Number.isFinite(item.end_period_ts)
        ? item.end_period_ts
        : undefined;
    if (endSec === undefined) continue;
    rows.push({ t: Math.trunc(endSec * 1_000), row: item });
  }
  rows.sort((a, b) => a.t - b.t);

  let lastKnown: number | undefined;
  const candles: Candle[] = [];
  for (const { t, row } of rows) {
    const priceObj = isRecord(row.price) ? row.price : undefined;
    const price =
      parseKalshiProbability(priceObj?.close_dollars) ??
      parseKalshiProbability(priceObj?.previous_dollars) ??
      lastKnown;
    if (price === undefined) continue;
    lastKnown = price;
    candles.push({
      openTime: t,
      closeTime: t,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 0,
    });
  }

  if (candles.length === 0) {
    return {
      ok: false,
      error: otherError('kalshi', 'No price history for this market in this range'),
    };
  }
  return { ok: true, value: candles };
}

/** Parses `/markets/{m}` response for the live executable YES ask (`kalshi.rs::fetch_current_ask`). */
export function parseKalshiMarketAsk(body: string): number | undefined {
  try {
    const value: unknown = JSON.parse(body);
    if (!isRecord(value) || !isRecord(value.market)) return undefined;
    const market = value.market;
    const ask = parseKalshiProbability(market.yes_ask_dollars);
    if (ask !== undefined && ask > 0) return ask;
    return parseKalshiProbability(market.last_price_dollars);
  } catch {
    return undefined;
  }
}

export { downsampleCandles, replaceLastPrice };
