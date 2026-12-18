// Ported from DegenView src/service/market/live/bybit.rs and
// src/service/watchlist_quotes/quote_stream/bybit.rs (GPL-3.0-only).
// Bybit's public spot WebSocket streams (`kline.<interval>.<SYMBOL>` and `tickers.<SYMBOL>`).
// Each topic is its own subscribe request: a single request takes at most 10 topics and one
// unknown symbol refuses the whole request. The socket is kept alive with `{"op":"ping"}`.
import type {
  CandleSubscription,
  Keepalive,
  QuoteSubscription,
  StreamFrame,
  StreamKline,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';
import { strictNumber } from '../shared/numbers.ts';
import {
  bybitInterval,
  bybitIntervalToTimeframe,
  bybitSymbolId,
  parseBybitTicker,
} from './parse.ts';

/** Bybit Spot WebSocket stream host (`live/bybit.rs::HOST`). */
export const BYBIT_STREAM_HOST = 'stream.bybit.com';
/** Default public WebSocket stream origin. */
export const BYBIT_STREAM_BASE_URL = `wss://${BYBIT_STREAM_HOST}`;
/**
 * Ceiling of topics on one Bybit public spot connection. Each topic is sent in its own subscribe
 * message so a single unknown symbol never rejects its neighbours and each message stays under
 * Bybit's 10-topic per-request limit.
 */
export const BYBIT_MAX_TOPICS_PER_CONNECTION = 500;
/**
 * Longest silence before the stream manager reconnects (`live/bybit.rs` and
 * `quote_stream/bybit.rs`: 600 s). Thin markets stay quiet for minutes; the pong proves liveness.
 */
export const BYBIT_STREAM_MAX_SILENCE_MS = 600_000;

/**
 * Bybit's heartbeat on every public socket (`bybit.rs::KEEPALIVE`): `{"op":"ping"}`, answered by a
 * reply whose prefix is `{"success":true,"ret_msg":"pong"`.
 */
export const BYBIT_KEEPALIVE: Keepalive = Object.freeze({
  kind: 'text',
  frame: '{"op":"ping"}',
  pongPrefix: '{"success":true,"ret_msg":"pong"',
});

function trimTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

/** Public spot WebSocket endpoint (`wss://stream.bybit.com/v5/public/spot`). */
export function bybitSpotStreamUrl(baseUrl: string = BYBIT_STREAM_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/v5/public/spot`;
}

/**
 * Builds one Bybit kline topic (`kline.<interval>.<SYMBOL>`), or `undefined` when Bybit has no
 * native interval for `sub.base`.
 */
export function bybitCandleTopic(sub: CandleSubscription): string | undefined {
  const interval = bybitInterval(sub.base);
  if (interval === undefined) return undefined;
  return `kline.${interval}.${bybitSymbolId(sub.symbol)}`;
}

/** Builds one Bybit spot ticker topic (`tickers.<SYMBOL>`). */
export function bybitQuoteTopic(sub: QuoteSubscription): string {
  return `tickers.${bybitSymbolId(sub.symbol)}`;
}

/**
 * Parses one Bybit kline WebSocket message (`live/bybit.rs::parse_kline`):
 * `{"topic":"kline.1.BTCUSDT","type":"snapshot"|"delta","data":[{"start":…,"end":…,"open":"…",
 * "high":"…","low":"…","close":"…","volume":"…",…}]}`.
 * Subscription acknowledgements, pongs, errors, other topics and binary frames return `[]`.
 */
export function parseBybitKlineFrame(frame: StreamFrame): StreamKline[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (!isRecord(value) || typeof value.topic !== 'string') return [];
  if (!value.topic.startsWith('kline.')) return [];

  const rest = value.topic.slice('kline.'.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot === rest.length - 1) return [];

  const base = bybitIntervalToTimeframe(rest.slice(0, dot));
  if (base === undefined) return [];
  const symbol = rest.slice(dot + 1).toUpperCase();

  if (!Array.isArray(value.data) || value.data.length === 0) return [];
  const row = value.data[0];
  if (!isRecord(row)) return [];

  const openTime = parseSafeInt(row.start);
  const closeTime = parseSafeInt(row.end);
  const open = strictNumber(row.open);
  const high = strictNumber(row.high);
  const low = strictNumber(row.low);
  const close = strictNumber(row.close);
  const volume = strictNumber(row.volume);
  if (
    openTime === undefined ||
    closeTime === undefined ||
    open === undefined ||
    high === undefined ||
    low === undefined ||
    close === undefined ||
    volume === undefined
  ) {
    return [];
  }

  return [
    {
      symbol,
      base,
      candle: { openTime, closeTime, open, high, low, close, volume },
    },
  ];
}

/**
 * Parses one Bybit spot ticker WebSocket message (`quote_stream/bybit.rs::parse_tick`):
 * `{"topic":"tickers.BTCUSDT","ts":1794913918523,"type":"snapshot","data":{"symbol":"BTCUSDT",
 * "lastPrice":"64303.3","prevPrice24h":"64675.6","volume24h":"…","turnover24h":"…",…}}`.
 * Acknowledgements, pongs, errors, other topics, zero prices and binary frames return `[]`.
 */
export function parseBybitQuoteFrame(frame: StreamFrame): StreamQuote[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (!isRecord(value) || typeof value.topic !== 'string') return [];
  if (!value.topic.startsWith('tickers.')) return [];

  const parsed = parseBybitTicker(value.data);
  if (parsed === undefined) return [];

  const ts = parseSafeInt(value.ts);
  const quote = ts !== undefined && ts >= 0 ? { ...parsed.quote, time: ts } : parsed.quote;
  return [{ symbol: parsed.symbol, quote }];
}

export interface BybitStreamOptions {
  readonly baseUrl?: string;
}

function candleFrames(subs: readonly CandleSubscription[], op: 'subscribe' | 'unsubscribe') {
  const frames: string[] = [];
  for (const sub of subs) {
    const topic = bybitCandleTopic(sub);
    if (topic !== undefined) frames.push(JSON.stringify({ op, args: [topic] }));
  }
  return frames;
}

/** Creates Bybit's kline `StreamSpec` (`live/bybit.rs`). */
export function createBybitCandleStreamSpec(
  options: BybitStreamOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const endpoint = bybitSpotStreamUrl(options.baseUrl ?? BYBIT_STREAM_BASE_URL);
  return {
    url: () => endpoint,
    maxTopicsPerConnection: BYBIT_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames: (subs) => candleFrames(subs, 'subscribe'),
    unsubscribeFrames: (subs) => candleFrames(subs, 'unsubscribe'),
    topicOf: (message) => message,
    keepalive: BYBIT_KEEPALIVE,
    maxSilenceMs: BYBIT_STREAM_MAX_SILENCE_MS,
    parse: parseBybitKlineFrame,
  };
}

/** Creates Bybit's spot ticker `StreamSpec` (`quote_stream/bybit.rs`). */
export function createBybitQuoteStreamSpec(
  options: BybitStreamOptions = {},
): StreamSpec<QuoteSubscription, StreamQuote> {
  const endpoint = bybitSpotStreamUrl(options.baseUrl ?? BYBIT_STREAM_BASE_URL);
  return {
    url: () => endpoint,
    maxTopicsPerConnection: BYBIT_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames(subs) {
      return subs.map((sub) => JSON.stringify({ op: 'subscribe', args: [bybitQuoteTopic(sub)] }));
    },
    unsubscribeFrames(subs) {
      return subs.map((sub) => JSON.stringify({ op: 'unsubscribe', args: [bybitQuoteTopic(sub)] }));
    },
    topicOf: (message) => message,
    keepalive: BYBIT_KEEPALIVE,
    maxSilenceMs: BYBIT_STREAM_MAX_SILENCE_MS,
    parse: parseBybitQuoteFrame,
  };
}

/** Default Bybit kline `StreamSpec`. */
export const BYBIT_CANDLE_STREAM_SPEC: StreamSpec<CandleSubscription, StreamKline> =
  createBybitCandleStreamSpec();

/** Default Bybit spot ticker `StreamSpec`. */
export const BYBIT_QUOTE_STREAM_SPEC: StreamSpec<QuoteSubscription, StreamQuote> =
  createBybitQuoteStreamSpec();
