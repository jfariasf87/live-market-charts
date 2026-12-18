// Ported from DegenView src/service/market/coinbase.rs, src/service/watchlist_quotes/provider.rs
// and src/service/watchlist_quotes/quote_stream/coinbase.rs (GPL-3.0-only).
// Pure parsers and status classification for Coinbase Exchange REST and WebSocket payloads.
import { parseIso8601 } from '@md/core/format';
import { apiSymbol } from '@md/core/market/instrument';
import type { Candle, EpochMs } from '@md/protocol/base';
import type { VolumeUnit } from '@md/protocol/market';
import {
  dataError,
  type MarketListing,
  type ProviderError,
  type ProviderResult,
  type SourceQuote,
  type StreamQuote,
  unknownMarketError,
} from '../provider/index.ts';
import { finiteNumber } from '../shared/numbers.ts';

/**
 * Coinbase product ids are `BASE-QUOTE`. Accepts `BASE/QUOTE` and a bare `BASE` (quoted in USD),
 * reusing `@md/core/market/instrument`'s `apiSymbol` (`coinbase::product_id`).
 */
export function coinbaseProductId(symbol: string): string {
  return apiSymbol({ source: 'coinbase', symbol });
}

/**
 * 24h volume as a dollar turnover where the product is dollar-quoted (`USD`, `USDC`, `USDT`),
 * otherwise in base units (`provider::coinbase_volume`). Coinbase reports base volume only, so
 * turnover is that volume priced at the last trade.
 */
export function coinbaseVolume(
  productId: string,
  baseVolume: number,
  price: number,
): readonly [volume24h: number, volumeUnit: VolumeUnit] {
  const quote = (productId.split('-').at(-1) ?? '').toUpperCase();
  if (quote === 'USD' || quote === 'USDC' || quote === 'USDT') {
    return [baseVolume * price, 'quote'];
  }
  return [baseVolume, 'base'];
}

/**
 * Coinbase product-scoped HTTP status override (`provider::classify_status`): a 404 names an
 * unknown product (`unknown_market`). Every other error status falls through to `mapHttpStatus`
 * (429/418 -> `rate_limited`, 451 -> `region_blocked`, rest -> `network`).
 */
export function mapCoinbaseProductStatus(
  status: number,
  _headers: Headers,
  productId?: string,
): ProviderError | undefined {
  if (status === 404) {
    const detail =
      productId !== undefined
        ? `Coinbase does not list ${productId} (HTTP 404)`
        : 'Coinbase does not list this market (HTTP 404)';
    return unknownMarketError('coinbase', detail);
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function errorDetail(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : String(error);
}

/**
 * Parses Coinbase's `/products/{id}/candles` JSON array (`coinbase::parse_page`): rows arrive
 * newest first as `[time_s, low, high, open, close, volume]` and are returned oldest first.
 */
export function parseCoinbasePage(
  body: string,
  granularitySeconds: number,
): ProviderResult<Candle[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('coinbase', errorDetail(error)) };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: dataError('coinbase', 'expected a candle array') };
  }
  const durationMs = granularitySeconds * 1_000;
  const candles: Candle[] = [];
  for (const row of parsed) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const seconds = jsonNumber(row[0]);
    const low = jsonNumber(row[1]);
    const high = jsonNumber(row[2]);
    const open = jsonNumber(row[3]);
    const close = jsonNumber(row[4]);
    if (
      seconds === undefined ||
      low === undefined ||
      high === undefined ||
      open === undefined ||
      close === undefined
    ) {
      continue;
    }
    const openTime = Math.trunc(seconds * 1_000);
    if (openTime < 0) continue;
    const rawVolume = jsonNumber(row[5]);
    const volume = rawVolume !== undefined && rawVolume >= 0 ? rawVolume : 0;
    candles.push({
      openTime,
      closeTime: openTime + durationMs - 1,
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

/**
 * Parses Coinbase's `/products` catalog (`coinbase::parse_products`), keeping only products whose
 * `status` is `"online"`, `trading_disabled` is not `true`, and `id`/`base_currency`/`quote_currency`
 * are non-empty strings.
 */
export function parseCoinbaseProducts(body: string): ProviderResult<MarketListing[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    return { ok: false, error: dataError('coinbase', errorDetail(error)) };
  }
  if (!Array.isArray(parsed)) {
    return { ok: true, value: [] };
  }
  const listings: MarketListing[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) continue;
    if (item.status !== 'online') continue;
    if (item.trading_disabled === true) continue;
    const id = typeof item.id === 'string' && item.id !== '' ? item.id : undefined;
    const base =
      typeof item.base_currency === 'string' && item.base_currency !== ''
        ? item.base_currency
        : undefined;
    const quote =
      typeof item.quote_currency === 'string' && item.quote_currency !== ''
        ? item.quote_currency
        : undefined;
    if (id === undefined || base === undefined || quote === undefined) continue;
    listings.push({
      market: { source: 'coinbase', symbol: id },
      symbol: id,
      base,
      quote,
      kind: 'spot',
    });
  }
  return { ok: true, value: listings };
}

/**
 * Parses Coinbase's `/products/{id}/stats` (`provider::parse_coinbase_stats`):
 * `{"open","high","low","last","volume"}` as strings (or numbers). Stamps `time` from the
 * injected clock's `nowMs`.
 */
export function parseCoinbaseStats(
  body: string,
  productId: string,
  nowMs: EpochMs,
): SourceQuote | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const price = finiteNumber(parsed.last);
  if (price === undefined || price <= 0) return undefined;

  const open = finiteNumber(parsed.open);
  const referencePrice = open !== undefined && open > 0 ? open : undefined;
  const baseVolume = finiteNumber(parsed.volume);

  let volume24h: number | undefined;
  let volumeUnit: VolumeUnit | undefined;
  if (baseVolume !== undefined && baseVolume >= 0) {
    [volume24h, volumeUnit] = coinbaseVolume(productId, baseVolume, price);
  }

  return {
    price,
    ...(referencePrice !== undefined ? { referencePrice } : {}),
    ...(volume24h !== undefined ? { volume24h, volumeUnit } : {}),
    time: nowMs,
  };
}

/**
 * Parses one message from Coinbase's `ticker` WebSocket channel (`quote_stream::coinbase::parse_tick`):
 * `{"type":"ticker","product_id":"BTC-USD","price":"67000.1","open_24h":"66000","volume_24h":"123.4","time":"…Z"}`.
 * Non-ticker messages (heartbeats, subscriptions, errors) and invalid prices return `undefined`.
 */
export function parseCoinbaseTicker(text: string): StreamQuote | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.type !== 'ticker') return undefined;
  if (typeof parsed.product_id !== 'string' || parsed.product_id === '') return undefined;

  const price = finiteNumber(parsed.price);
  if (price === undefined || price <= 0) return undefined;

  const productId = parsed.product_id.toUpperCase();
  const open = finiteNumber(parsed.open_24h);
  const referencePrice = open !== undefined && open > 0 ? open : undefined;
  const time = typeof parsed.time === 'string' ? parseIso8601(parsed.time) : undefined;
  const baseVolume = finiteNumber(parsed.volume_24h);

  let volume24h: number | undefined;
  let volumeUnit: VolumeUnit | undefined;
  if (baseVolume !== undefined && baseVolume >= 0) {
    [volume24h, volumeUnit] = coinbaseVolume(productId, baseVolume, price);
  }

  return {
    symbol: productId,
    quote: {
      price,
      ...(referencePrice !== undefined ? { referencePrice } : {}),
      ...(volume24h !== undefined ? { volume24h, volumeUnit } : {}),
      ...(time !== undefined ? { time } : {}),
    },
  };
}
