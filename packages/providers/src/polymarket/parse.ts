// Ported from DegenView src/service/market/polymarket.rs and src/service/mod.rs (GPL-3.0-only).
// Pure Polymarket Gamma & CLOB REST URL builders, window planning, probability/event parsers,
// line downsampling and quote extraction.
import { lineStepMinutes, lineWindow } from '@md/core/market/line';
import type { Candle, EpochMs, Timeframe } from '@md/protocol/base';
import type { PredictionEventStats } from '@md/protocol/market';
import {
  dataError,
  type MarketListing,
  otherError,
  type ProviderResult,
} from '../provider/index.ts';

export const POLYMARKET_GAMMA_BASE_URL = 'https://gamma-api.polymarket.com';
export const POLYMARKET_CLOB_BASE_URL = 'https://clob.polymarket.com';

const MINUTE_MS = 60_000;

/**
 * The history windows the CLOB `/prices-history` endpoint takes, shortest first: its token, the
 * minutes it covers and the finest `fidelity` (minutes between points) it allows.
 */
export const POLYMARKET_WINDOWS: readonly (readonly [
  token: string,
  minutes: number,
  floorFidelity: number,
])[] = Object.freeze([
  ['1h', 60, 1],
  ['6h', 360, 1],
  ['1d', 1_440, 1],
  ['1w', 10_080, 5],
  ['1m', 43_200, 10],
  ['max', Number.MAX_SAFE_INTEGER, 720],
]);

export interface PolymarketWindow {
  readonly token: string;
  readonly fidelity: number;
  readonly spanMs: number;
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

/**
 * Gamma serializes `outcomes`/`outcomePrices`/`clobTokenIds` as JSON strings that themselves
 * contain arrays; they need a second decode pass (`polymarket.rs::decode_string_array`).
 */
export function decodeStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

/** A price in 0…1, either as a number or a string (`polymarket.rs::probability`). */
export function parsePolymarketProbability(raw: unknown): number | undefined {
  let num: number | undefined;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    num = Number(raw);
  }
  if (num === undefined || !Number.isFinite(num) || num < 0 || num > 1) return undefined;
  return num;
}

/** Rounds a non-negative dollar figure (number or string) to whole dollars (`service/mod.rs::whole_dollars`). */
export function wholeDollars(raw: unknown): number | undefined {
  let num: number | undefined;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    num = Number(raw);
  }
  if (num === undefined || !Number.isFinite(num) || num < 0) return undefined;
  return Math.round(num);
}

/** Parses an ISO 8601 timestamp string into epoch ms. */
export function parseIsoTimestampMs(text: string): EpochMs | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * The window of a line at `timeframe` (`polymarket.rs::pm_window`): a point every timeframe
 * (`lineWindow` keeps that to a week), in the shortest window that holds the line's span and
 * allows that fidelity.
 */
export function polymarketWindow(timeframe: Timeframe): PolymarketWindow {
  const line = lineWindow(timeframe);
  const step = lineStepMinutes(line);
  const allowed = POLYMARKET_WINDOWS.filter(([, , floor]) => floor <= step);
  const chosen =
    allowed.find(([, minutes]) => minutes >= line.spanMs / MINUTE_MS) ??
    allowed.at(-1) ??
    POLYMARKET_WINDOWS[0];
  if (chosen === undefined) {
    return { token: '1h', fidelity: step, spanMs: line.spanMs };
  }
  const [token, minutes] = chosen;
  const maxSpan =
    minutes === Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : minutes * MINUTE_MS;
  return {
    token,
    fidelity: step,
    spanMs: Math.min(line.spanMs, maxSpan),
  };
}

/** Evenly downsamples a line series to at most `limit` points, keeping first and last (`service/mod.rs::downsample`). */
export function downsampleCandles(candles: readonly Candle[], limit: number): Candle[] {
  if (limit <= 0) return [];
  if (candles.length <= limit) return [...candles];
  if (limit === 1) {
    const last = candles.at(-1);
    return last !== undefined ? [last] : [];
  }
  const out: Candle[] = [];
  const lastIndex = candles.length - 1;
  for (let i = 0; i < limit; i += 1) {
    const idx = Math.round((i * lastIndex) / (limit - 1));
    const item = candles[idx];
    if (item !== undefined) out.push(item);
  }
  return out;
}

/** Replaces the last point's price with the live executable ask (`service/mod.rs::replace_last_price`). */
export function replaceLastPrice(candles: readonly Candle[], price: number): Candle[] {
  if (candles.length === 0) return [];
  const copy = [...candles];
  const last = copy.at(-1);
  if (last !== undefined) {
    copy[copy.length - 1] = {
      ...last,
      open: price,
      high: price,
      low: price,
      close: price,
    };
  }
  return copy;
}

/** Whether `tokenId` is a valid alphanumeric CLOB token id (`polymarket.rs::artwork_for_token`). */
export function isValidPolymarketTokenId(tokenId: string): boolean {
  return tokenId.length > 0 && /^[A-Za-z0-9]+$/.test(tokenId);
}

/** The first non-empty artwork URL among a Gamma object's `icon` and `image`. */
function artworkUrl(value: Record<string, unknown>): string | undefined {
  for (const key of ['icon', 'image'] as const) {
    const raw = value[key];
    if (typeof raw === 'string' && raw.length > 0) {
      if (raw.startsWith('http://') || raw.startsWith('https://')) {
        return raw;
      }
    }
  }
  return undefined;
}

/** Extracts `PredictionEventStats` from a Gamma event object (`polymarket.rs::event_stats`). */
export function polymarketEventStats(event: Record<string, unknown>): PredictionEventStats {
  const text = (key: string): string | undefined => {
    const raw = event[key];
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    return trimmed === '' ? undefined : trimmed;
  };
  const volume = wholeDollars(event.volume);
  const volume24h = wholeDollars(event.volume24hr);
  const liquidity = wholeDollars(event.liquidity);
  const openInterest = wholeDollars(event.openInterest);
  const endDate = text('endDate');
  const endsAt = endDate !== undefined ? parseIsoTimestampMs(endDate) : undefined;
  const about = text('description');

  return {
    ...(volume !== undefined ? { volume } : {}),
    ...(volume24h !== undefined ? { volume24h } : {}),
    ...(liquidity !== undefined ? { liquidity } : {}),
    ...(openInterest !== undefined ? { openInterest } : {}),
    ...(endsAt !== undefined ? { endsAt } : {}),
    ...(about !== undefined ? { about } : {}),
  };
}

/** The open markets of one Gamma event, one result per tradable YES token (`polymarket.rs::event_results`). */
export function polymarketEventResults(event: unknown): MarketListing[] {
  if (!isRecord(event)) return [];
  const rawTitle = typeof event.title === 'string' ? event.title.trim() : '';
  const eventArt = artworkUrl(event);
  const stats = polymarketEventStats(event);
  const markets = Array.isArray(event.markets) ? event.markets : [];

  const results: MarketListing[] = [];
  for (const market of markets) {
    if (!isRecord(market)) continue;
    if (market.closed === true) continue;
    const tokenId = decodeStringArray(market.clobTokenIds)[0];
    if (tokenId === undefined || tokenId === '') continue;

    const groupTitle =
      typeof market.groupItemTitle === 'string' && market.groupItemTitle.trim() !== ''
        ? market.groupItemTitle.trim()
        : undefined;
    const question =
      typeof market.question === 'string' && market.question.trim() !== ''
        ? market.question.trim()
        : undefined;
    const label = groupTitle ?? question ?? '';
    if (label === '') continue;

    const price =
      parsePolymarketProbability(market.bestAsk) ??
      parsePolymarketProbability(decodeStringArray(market.outcomePrices)[0]);
    const imageUrl = artworkUrl(market) ?? eventArt;

    results.push({
      market: { source: 'polymarket', symbol: tokenId },
      symbol: label,
      kind: 'prediction',
      assetClass: 'prediction',
      currency: 'USD',
      trades24_7: true,
      ...(price !== undefined ? { price } : {}),
      event: {
        title: rawTitle !== '' ? rawTitle : label,
        ...(imageUrl !== undefined ? { imageUrl } : {}),
        stats,
      },
    });
  }
  return results;
}

/** Builds CLOB `/prices-history?market=…&interval=…&fidelity=…`. */
export function polymarketHistoryUrl(
  tokenId: string,
  window: PolymarketWindow,
  clobBaseUrl: string = POLYMARKET_CLOB_BASE_URL,
): string {
  return `${trimTrailingSlash(clobBaseUrl)}/prices-history?market=${encodeURIComponent(tokenId)}&interval=${encodeURIComponent(window.token)}&fidelity=${window.fidelity}`;
}

/** Builds CLOB `/price?token_id=…&side=SELL`. */
export function polymarketAskUrl(
  tokenId: string,
  clobBaseUrl: string = POLYMARKET_CLOB_BASE_URL,
): string {
  return `${trimTrailingSlash(clobBaseUrl)}/price?token_id=${encodeURIComponent(tokenId)}&side=SELL`;
}

/** Builds Gamma `/public-search?q=…&limit_per_type=…&events_status=active`. */
export function polymarketSearchUrl(
  query: string,
  limitPerType = 10,
  gammaBaseUrl: string = POLYMARKET_GAMMA_BASE_URL,
): string {
  return `${trimTrailingSlash(gammaBaseUrl)}/public-search?q=${encodeURIComponent(query)}&limit_per_type=${limitPerType}&events_status=active`;
}

/** Builds Gamma `/events?active=true&closed=false&order=volume24hr&ascending=false&limit=…`. */
export function polymarketTrendingUrl(
  limit: number,
  gammaBaseUrl: string = POLYMARKET_GAMMA_BASE_URL,
): string {
  return `${trimTrailingSlash(gammaBaseUrl)}/events?active=true&closed=false&order=volume24hr&ascending=false&limit=${limit}`;
}

/** Parses CLOB `/prices-history` into line-chart candles bounded by `[nowMs - spanMs, ∞)`. */
export function parsePolymarketHistory(
  body: string,
  spanMs: number,
  nowMs: EpochMs,
): ProviderResult<Candle[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('polymarket', errorMessage(error)) };
  }
  if (!isRecord(value)) {
    return { ok: false, error: dataError('polymarket', 'expected a JSON object') };
  }
  const rawHistory = Array.isArray(value.history) ? value.history : [];
  const since = nowMs - spanMs;

  const points: Array<{ readonly t: number; readonly p: number }> = [];
  for (const point of rawHistory) {
    if (!isRecord(point)) continue;
    const tSec = typeof point.t === 'number' && Number.isFinite(point.t) ? point.t : undefined;
    const p = parsePolymarketProbability(point.p);
    if (tSec === undefined || p === undefined) continue;
    const tMs = Math.trunc(tSec * 1_000);
    if (tMs >= since) {
      points.push({ t: tMs, p });
    }
  }
  points.sort((a, b) => a.t - b.t);

  if (points.length === 0) {
    return {
      ok: false,
      error: otherError('polymarket', 'No price history for this market in this range'),
    };
  }

  return {
    ok: true,
    value: points.map(({ t, p }) => ({
      openTime: t,
      closeTime: t,
      open: p,
      high: p,
      low: p,
      close: p,
      volume: 0,
    })),
  };
}

/** Parses CLOB `/price` JSON into a probability in `0..1`, or `undefined`. */
export function parsePolymarketAsk(body: string): number | undefined {
  try {
    const value: unknown = JSON.parse(body);
    if (!isRecord(value)) return undefined;
    return parsePolymarketProbability(value.price);
  } catch {
    return undefined;
  }
}

/** Parses Gamma `/public-search` response into flattened `MarketListing[]`. */
export function parsePolymarketSearch(body: string): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('polymarket', errorMessage(error)) };
  }
  if (!isRecord(value)) {
    return { ok: false, error: dataError('polymarket', 'expected a search object') };
  }
  const events = Array.isArray(value.events) ? value.events : [];
  const results: MarketListing[] = [];
  for (const event of events) {
    results.push(...polymarketEventResults(event));
  }
  return { ok: true, value: results };
}

/** Parses Gamma `/events` trending array response into flattened `MarketListing[]`. */
export function parsePolymarketTrending(body: string): ProviderResult<MarketListing[]> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('polymarket', errorMessage(error)) };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: dataError('polymarket', 'expected an events array') };
  }
  const results: MarketListing[] = [];
  for (const event of value) {
    results.push(...polymarketEventResults(event));
  }
  return { ok: true, value: results };
}
