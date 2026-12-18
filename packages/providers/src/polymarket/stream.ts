// Polymarket CLOB public market WebSocket stream (`wss://ws-subscriptions-clob.polymarket.com/ws/market`).
// Keyless: subscribes by CLOB YES token IDs (`assets_ids`), emits `book`, `price_change` and
// `last_trade_price` probability updates in 0..1.
import type {
  Keepalive,
  QuoteSubscription,
  StreamFrame,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';

export const POLYMARKET_STREAM_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
export const POLYMARKET_MAX_TOPICS_PER_CONNECTION = 500;
export const POLYMARKET_STREAM_MAX_SILENCE_MS = 120_000;

export const POLYMARKET_KEEPALIVE: Keepalive = Object.freeze({
  kind: 'text',
  frame: 'PING',
  pongPrefix: 'PONG',
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseProbability(value: unknown): number | undefined {
  let num: number | undefined;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    num = Number(value);
  }
  if (num === undefined || !Number.isFinite(num) || num < 0 || num > 1) return undefined;
  return num;
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    if (Number.isSafeInteger(num) && num > 0) return num;
  }
  return undefined;
}

function bestAskFromBook(asks: unknown): number | undefined {
  if (!Array.isArray(asks)) return undefined;
  let best: number | undefined;
  for (const level of asks) {
    if (!isRecord(level)) continue;
    const price = parseProbability(level.price);
    if (price === undefined || price <= 0) continue;
    if (best === undefined || price < best) best = price;
  }
  return best;
}

function extractUpdates(msg: Record<string, unknown>, out: StreamQuote[]): void {
  const eventType = typeof msg.event_type === 'string' ? msg.event_type : '';
  const ts = parseTimestampMs(msg.timestamp);

  if (eventType === 'last_trade_price' && typeof msg.asset_id === 'string' && msg.asset_id !== '') {
    const price = parseProbability(msg.price);
    if (price !== undefined && price > 0) {
      out.push({
        symbol: msg.asset_id,
        quote: { price, ...(ts !== undefined ? { time: ts } : {}) },
      });
    }
    return;
  }

  if (eventType === 'book' && typeof msg.asset_id === 'string' && msg.asset_id !== '') {
    const price = bestAskFromBook(msg.asks);
    if (price !== undefined && price > 0) {
      out.push({
        symbol: msg.asset_id,
        quote: { price, ...(ts !== undefined ? { time: ts } : {}) },
      });
    }
    return;
  }

  if (eventType === 'price_change' && Array.isArray(msg.price_changes)) {
    for (const change of msg.price_changes) {
      if (!isRecord(change) || typeof change.asset_id !== 'string' || change.asset_id === '') {
        continue;
      }
      const price = parseProbability(change.best_ask) ?? parseProbability(change.price);
      if (price === undefined || price <= 0) continue;
      out.push({
        symbol: change.asset_id,
        quote: { price, ...(ts !== undefined ? { time: ts } : {}) },
      });
    }
  }
}

/** Parses one Polymarket CLOB market WebSocket frame (single object or array of events). */
export function parsePolymarketQuoteFrame(frame: StreamFrame): StreamQuote[] {
  if (typeof frame !== 'string' || frame === 'PONG' || frame === 'PING') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }

  const out: StreamQuote[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isRecord(item)) extractUpdates(item, out);
    }
  } else if (isRecord(value)) {
    extractUpdates(value, out);
  }
  return out;
}

export interface PolymarketStreamOptions {
  readonly streamUrl?: string;
}

export function createPolymarketQuoteStreamSpec(
  options: PolymarketStreamOptions = {},
): StreamSpec<QuoteSubscription, StreamQuote> {
  const endpoint = options.streamUrl ?? POLYMARKET_STREAM_URL;
  return {
    url: () => endpoint,
    maxTopicsPerConnection: POLYMARKET_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames(subs) {
      const assetsIds = [
        ...new Set(subs.map((sub) => sub.symbol.trim()).filter((id) => id !== '')),
      ];
      if (assetsIds.length === 0) return [];
      return [JSON.stringify({ assets_ids: assetsIds, type: 'market' })];
    },
    unsubscribeFrames(subs) {
      const assetsIds = [
        ...new Set(subs.map((sub) => sub.symbol.trim()).filter((id) => id !== '')),
      ];
      if (assetsIds.length === 0) return [];
      return [JSON.stringify({ assets_ids: assetsIds, operation: 'unsubscribe' })];
    },
    keepalive: POLYMARKET_KEEPALIVE,
    maxSilenceMs: POLYMARKET_STREAM_MAX_SILENCE_MS,
    parse: parsePolymarketQuoteFrame,
  };
}

export const POLYMARKET_QUOTE_STREAM_SPEC: StreamSpec<QuoteSubscription, StreamQuote> =
  createPolymarketQuoteStreamSpec();
