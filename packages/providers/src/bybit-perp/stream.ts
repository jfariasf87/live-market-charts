// Bybit V5 public linear perpetual WebSocket streams (`kline.<interval>.<SYMBOL>` and
// `tickers.<SYMBOL>`) on `wss://stream.bybit.com/v5/public/linear`.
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
  bybitPerpInterval,
  bybitPerpIntervalToTimeframe,
  bybitPerpSymbolId,
  parseBybitPerpTicker,
} from './parse.ts';

export const BYBIT_PERP_STREAM_HOST = 'stream.bybit.com';
export const BYBIT_PERP_STREAM_BASE_URL = `wss://${BYBIT_PERP_STREAM_HOST}`;
export const BYBIT_PERP_MAX_TOPICS_PER_CONNECTION = 500;
export const BYBIT_PERP_STREAM_MAX_SILENCE_MS = 600_000;

export const BYBIT_PERP_KEEPALIVE: Keepalive = Object.freeze({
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

/** Public linear WebSocket endpoint (`wss://stream.bybit.com/v5/public/linear`). */
export function bybitPerpLinearStreamUrl(baseUrl: string = BYBIT_PERP_STREAM_BASE_URL): string {
  return `${trimTrailingSlash(baseUrl)}/v5/public/linear`;
}

export function bybitPerpCandleTopic(sub: CandleSubscription): string | undefined {
  const interval = bybitPerpInterval(sub.base);
  if (interval === undefined) return undefined;
  return `kline.${interval}.${bybitPerpSymbolId(sub.symbol)}`;
}

export function bybitPerpQuoteTopic(sub: QuoteSubscription): string {
  return `tickers.${bybitPerpSymbolId(sub.symbol)}`;
}

export function parseBybitPerpKlineFrame(frame: StreamFrame): StreamKline[] {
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

  const base = bybitPerpIntervalToTimeframe(rest.slice(0, dot));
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

export function parseBybitPerpQuoteFrame(frame: StreamFrame): StreamQuote[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (!isRecord(value) || typeof value.topic !== 'string') return [];
  if (!value.topic.startsWith('tickers.')) return [];

  const parsed = parseBybitPerpTicker(value.data);
  if (parsed === undefined) return [];

  const ts = parseSafeInt(value.ts);
  const quote = ts !== undefined && ts >= 0 ? { ...parsed.quote, time: ts } : parsed.quote;
  return [{ symbol: parsed.symbol, quote }];
}

export interface BybitPerpStreamOptions {
  readonly baseUrl?: string;
}

function candleFrames(subs: readonly CandleSubscription[], op: 'subscribe' | 'unsubscribe') {
  const frames: string[] = [];
  for (const sub of subs) {
    const topic = bybitPerpCandleTopic(sub);
    if (topic !== undefined) frames.push(JSON.stringify({ op, args: [topic] }));
  }
  return frames;
}

export function createBybitPerpCandleStreamSpec(
  options: BybitPerpStreamOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const endpoint = bybitPerpLinearStreamUrl(options.baseUrl ?? BYBIT_PERP_STREAM_BASE_URL);
  return {
    url: () => endpoint,
    maxTopicsPerConnection: BYBIT_PERP_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames: (subs) => candleFrames(subs, 'subscribe'),
    unsubscribeFrames: (subs) => candleFrames(subs, 'unsubscribe'),
    topicOf: (message) => message,
    keepalive: BYBIT_PERP_KEEPALIVE,
    maxSilenceMs: BYBIT_PERP_STREAM_MAX_SILENCE_MS,
    parse: parseBybitPerpKlineFrame,
  };
}

export function createBybitPerpQuoteStreamSpec(
  options: BybitPerpStreamOptions = {},
): StreamSpec<QuoteSubscription, StreamQuote> {
  const endpoint = bybitPerpLinearStreamUrl(options.baseUrl ?? BYBIT_PERP_STREAM_BASE_URL);
  return {
    url: () => endpoint,
    maxTopicsPerConnection: BYBIT_PERP_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames(subs) {
      return subs.map((sub) =>
        JSON.stringify({ op: 'subscribe', args: [bybitPerpQuoteTopic(sub)] }),
      );
    },
    unsubscribeFrames(subs) {
      return subs.map((sub) =>
        JSON.stringify({ op: 'unsubscribe', args: [bybitPerpQuoteTopic(sub)] }),
      );
    },
    topicOf: (message) => message,
    keepalive: BYBIT_PERP_KEEPALIVE,
    maxSilenceMs: BYBIT_PERP_STREAM_MAX_SILENCE_MS,
    parse: parseBybitPerpQuoteFrame,
  };
}

export const BYBIT_PERP_CANDLE_STREAM_SPEC: StreamSpec<CandleSubscription, StreamKline> =
  createBybitPerpCandleStreamSpec();

export const BYBIT_PERP_QUOTE_STREAM_SPEC: StreamSpec<QuoteSubscription, StreamQuote> =
  createBybitPerpQuoteStreamSpec();
