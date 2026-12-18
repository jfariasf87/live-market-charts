// Ported from DegenView src/service/market/live/binance.rs (GPL-3.0-only).
// Binance's combined kline WebSocket stream, with subscriptions sent on the open connection.
import { parseTimeframe, timeframeInterval } from '@md/core/market/timeframe';
import type {
  CandleSubscription,
  StreamControl,
  StreamFrame,
  StreamKline,
  StreamSpec,
} from '../provider/index.ts';
import { strictNumber } from '../shared/numbers.ts';

/** Binance Spot WebSocket stream host (`live/binance.rs::HOST`). */
export const BINANCE_STREAM_HOST = 'stream.binance.com';
/** Default combined-stream WebSocket origin. */
export const BINANCE_STREAM_BASE_URL = `wss://${BINANCE_STREAM_HOST}`;
/** Binance documents a ceiling of 1,024 streams per combined WebSocket connection. */
export const BINANCE_MAX_TOPICS_PER_CONNECTION = 1_024;
/** Four commands per second leave room for an automatic protocol pong. */
export const BINANCE_MIN_FRAME_INTERVAL_MS = 250;
/** Longest silence before the stream manager reconnects (`live/binance.rs`: 60 s). */
export const BINANCE_STREAM_MAX_SILENCE_MS = 60_000;

function trimTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

/** Builds the combined kline stream URL. */
export function binanceStreamUrl(
  _subs: readonly CandleSubscription[],
  baseUrl: string = BINANCE_STREAM_BASE_URL,
): string {
  return `${trimTrailingSlash(baseUrl)}/stream`;
}

/**
 * Binance closes a connection sent a command it finds too long (`1008 Payload too long`): checked
 * live on 2026-11-25, spot took a SUBSCRIBE of 5,141 bytes and refused 8,141, USDⓈ-M took 4,091
 * and refused 8,141. A reconnect resubscribes every topic of the connection (up to 1,024), so one
 * command names at most this many streams…
 */
export const BINANCE_MAX_STREAMS_PER_FRAME = 100;
/** …and at most this many bytes of stream names, quotes and commas included. */
export const BINANCE_MAX_FRAME_PARAM_BYTES = 3_000;

/**
 * SUBSCRIBE and UNSUBSCRIBE commands for `subs`, in order, split so none is too long for Binance,
 * each with an id of its own.
 */
export function binanceSubscriptionFrames<Sub>(topicOf: (sub: Sub) => string) {
  let nextId = 1;
  const frames = (method: 'SUBSCRIBE' | 'UNSUBSCRIBE', subs: readonly Sub[]): StreamFrame[] => {
    const out: StreamFrame[] = [];
    let params: string[] = [];
    let bytes = 0;
    const flush = () => {
      out.push(JSON.stringify({ method, params, id: nextId++ }));
      params = [];
      bytes = 0;
    };
    for (const sub of subs) {
      const topic = topicOf(sub);
      const size = topic.length + 3;
      if (
        params.length === BINANCE_MAX_STREAMS_PER_FRAME ||
        (params.length > 0 && bytes + size > BINANCE_MAX_FRAME_PARAM_BYTES)
      ) {
        flush();
      }
      params.push(topic);
      bytes += size;
    }
    if (params.length > 0) flush();
    return out;
  };

  return {
    subscribeFrames: (subs: readonly Sub[]) => frames('SUBSCRIBE', subs),
    unsubscribeFrames: (subs: readonly Sub[]) => frames('UNSUBSCRIBE', subs),
  };
}

/** Reads a combined-stream envelope and dispatches subscription replies separately. */
export function readBinanceEnvelope(
  frame: StreamFrame,
  onControl?: (control: StreamControl) => void,
): { stream: string; data: unknown } | undefined {
  if (typeof frame !== 'string') return undefined;

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;

  const id = parseSafeInt(value.id);
  if (id !== undefined && value.result === null) {
    onControl?.({ kind: 'ack' });
    return undefined;
  }
  if (id !== undefined && isRecord(value.error) && typeof value.error.msg === 'string') {
    const code = parseSafeInt(value.error.code);
    if (code !== undefined) {
      onControl?.({ kind: 'error', id, code, message: value.error.msg });
      return undefined;
    }
  }
  return typeof value.stream === 'string' ? { stream: value.stream, data: value.data } : undefined;
}

/**
 * Parses one Binance combined-stream kline frame:
 * `{"stream":"btcusdt@kline_1h","data":{"k":{"t","T","o","h","l","c","v",…}}}`.
 * Returns `[]` for binary frames, control messages or malformed payloads.
 */
export function parseBinanceKlineFrame(
  frame: StreamFrame,
  onControl?: (control: StreamControl) => void,
): StreamKline[] {
  const value = readBinanceEnvelope(frame, onControl);
  if (value === undefined) return [];

  const atIndex = value.stream.indexOf('@');
  if (atIndex <= 0) return [];
  const symbol = value.stream.slice(0, atIndex).toUpperCase();
  const channel = value.stream.slice(atIndex + 1);
  if (!channel.startsWith('kline_')) return [];

  const parsedBase = parseTimeframe(channel.slice('kline_'.length));
  if (!parsedBase.ok) return [];

  const data = value.data;
  if (!isRecord(data) || !isRecord(data.k)) return [];
  const k = data.k;

  const openTime = parseSafeInt(k.t);
  if (openTime === undefined) return [];
  // `T` is the bar's last millisecond, as in REST rows; missing `T` falls back to `openTime`.
  const closeTime = parseSafeInt(k.T) ?? openTime;

  const open = strictNumber(k.o);
  const high = strictNumber(k.h);
  const low = strictNumber(k.l);
  const close = strictNumber(k.c);
  const volume = strictNumber(k.v);
  if (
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
      base: parsedBase.value,
      candle: { openTime, closeTime, open, high, low, close, volume },
    },
  ];
}

export interface BinanceStreamOptions {
  readonly baseUrl?: string;
}

/** Creates Binance's combined kline `StreamSpec` (`live/binance.rs`). */
export function createBinanceCandleStreamSpec(
  options: BinanceStreamOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const baseUrl = options.baseUrl ?? BINANCE_STREAM_BASE_URL;
  return {
    url: (subs) => binanceStreamUrl(subs, baseUrl),
    maxTopicsPerConnection: BINANCE_MAX_TOPICS_PER_CONNECTION,
    minFrameIntervalMs: BINANCE_MIN_FRAME_INTERVAL_MS,
    ...binanceSubscriptionFrames<CandleSubscription>(
      (sub) => `${sub.symbol.toLowerCase()}@kline_${timeframeInterval(sub.base)}`,
    ),
    topicOf: (message) => message,
    keepalive: { kind: 'protocol-ping' },
    maxSilenceMs: BINANCE_STREAM_MAX_SILENCE_MS,
    parse: parseBinanceKlineFrame,
  };
}

/** Default Binance combined kline `StreamSpec`. */
export const BINANCE_CANDLE_STREAM_SPEC: StreamSpec<CandleSubscription, StreamKline> =
  createBinanceCandleStreamSpec();
