// Ported from DegenView src/service/market/live/mexc.rs (GPL-3.0-only).
// MEXC's `spot@public.kline.v3.api.pb@<SYMBOL>@<interval>` topics on its spot socket, which speaks
// Protocol Buffers only (the JSON topics are refused). A connection takes at most 30 topics, one
// topic per subscribe request so that an unlisted market refuses only itself. Kept alive with
// `{"method":"PING"}`.
import { nextBucketStartMs } from '@md/core/market/bucket';
import type {
  CandleSubscription,
  Keepalive,
  StreamFrame,
  StreamKline,
  StreamSpec,
} from '../provider/index.ts';
import { asBytes, asText, asVarintNumber, protobufField } from '../shared/index.ts';
import { mexcSocketInterval, mexcSymbolId, mexcTimeframeFromSocketInterval } from './parse.ts';

/** MEXC Spot WebSocket host (`live/mexc.rs::HOST`). */
export const MEXC_STREAM_HOST = 'wbs-api.mexc.com';
/** Default MEXC Spot WebSocket URL. */
export const MEXC_STREAM_URL = `wss://${MEXC_STREAM_HOST}/ws`;
/** The most topics one MEXC connection accepts (`live/mexc.rs::TOPICS_PER_CONNECTION`). */
export const MEXC_MAX_TOPICS_PER_CONNECTION = 30;
/** Longest silence before reconnecting (`live/mexc.rs`: 600 s; thin markets can stay quiet). */
export const MEXC_STREAM_MAX_SILENCE_MS = 600_000;
/** Channel prefix of protobuf kline pushes (`live/mexc.rs::KLINE_CHANNEL`). */
export const MEXC_KLINE_CHANNEL = 'spot@public.kline.v3.api.pb@';

/** Text keepalive for MEXC's spot socket (`live/mexc.rs`). */
export const MEXC_STREAM_KEEPALIVE: Keepalive = Object.freeze({
  kind: 'text',
  frame: '{"method":"PING"}',
  pongPrefix: '{"id":0,"code":0,"msg":"PONG"',
});

/** Protobuf field numbers in MEXC's `PushDataV3ApiWrapper` and `PublicSpotKlineV3Api`. */
const WRAPPER_CHANNEL = 1;
const WRAPPER_SYMBOL = 3;
const WRAPPER_KLINE = 308;
const KLINE_INTERVAL = 1;
const KLINE_WINDOW_START = 2;
const KLINE_OPEN = 3;
const KLINE_CLOSE = 4;
const KLINE_HIGH = 5;
const KLINE_LOW = 6;
const KLINE_VOLUME = 7;

const MAX_SAFE_EPOCH_SECONDS = Math.floor(Number.MAX_SAFE_INTEGER / 1_000);

function parseStrictNumberString(value: string | undefined): number | undefined {
  if (value === undefined || value.length === 0 || value.trim() !== value) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Formats one MEXC protobuf kline topic (`spot@public.kline.v3.api.pb@BTCUSDT@Min1`), or
 * `undefined` when MEXC has no socket interval for `sub.base`.
 */
export function mexcKlineTopic(sub: CandleSubscription): string | undefined {
  const interval = mexcSocketInterval(sub.base);
  if (interval === undefined) return undefined;
  return `${MEXC_KLINE_CHANNEL}${mexcSymbolId(sub.symbol)}@${interval}`;
}

/**
 * Builds one `SUBSCRIPTION` JSON frame per supported topic (`live/mexc.rs::sessions`), so an
 * unlisted market refuses only itself.
 */
export function mexcSubscribeFrames(subs: readonly CandleSubscription[]): string[] {
  return mexcSubscriptionFrames(subs, 'SUBSCRIPTION');
}

function mexcSubscriptionFrames(
  subs: readonly CandleSubscription[],
  method: 'SUBSCRIPTION' | 'UNSUBSCRIPTION',
): string[] {
  const frames: string[] = [];
  for (const sub of subs) {
    const topic = mexcKlineTopic(sub);
    if (topic === undefined) continue;
    frames.push(JSON.stringify({ method, params: [topic] }));
  }
  return frames;
}

/**
 * Parses one MEXC binary protobuf kline push (`live/mexc.rs::parse_kline`).
 *
 * The wrapper carries the channel (field 1), the symbol (3) and the kline body (308), which holds
 * the interval (1), window start in seconds (2), string prices (open 3, close 4, high 5, low 6)
 * and base-asset volume (7). Text frames (pongs, subscription answers), other topics and broken
 * frames yield `[]`.
 */
export function parseMexcKlineFrame(frame: StreamFrame): StreamKline[] {
  if (typeof frame === 'string') return [];

  const channel = asText(protobufField(frame, WRAPPER_CHANNEL));
  if (channel === undefined || !channel.startsWith(MEXC_KLINE_CHANNEL)) return [];

  const symbol = asText(protobufField(frame, WRAPPER_SYMBOL))?.toUpperCase();
  if (symbol === undefined || symbol === '') return [];

  const body = asBytes(protobufField(frame, WRAPPER_KLINE));
  if (body === undefined) return [];

  const suffix = channel.slice(MEXC_KLINE_CHANNEL.length);
  const atIndex = suffix.lastIndexOf('@');
  const intervalName =
    atIndex >= 0 ? suffix.slice(atIndex + 1) : asText(protobufField(body, KLINE_INTERVAL));
  const base =
    intervalName !== undefined ? mexcTimeframeFromSocketInterval(intervalName) : undefined;
  if (base === undefined) return [];

  const openSeconds = asVarintNumber(protobufField(body, KLINE_WINDOW_START));
  if (openSeconds === undefined || openSeconds > MAX_SAFE_EPOCH_SECONDS) return [];
  const openTime = openSeconds * 1_000;

  const open = parseStrictNumberString(asText(protobufField(body, KLINE_OPEN)));
  const close = parseStrictNumberString(asText(protobufField(body, KLINE_CLOSE)));
  const high = parseStrictNumberString(asText(protobufField(body, KLINE_HIGH)));
  const low = parseStrictNumberString(asText(protobufField(body, KLINE_LOW)));
  const volume = parseStrictNumberString(asText(protobufField(body, KLINE_VOLUME)));
  if (
    open === undefined ||
    close === undefined ||
    high === undefined ||
    low === undefined ||
    volume === undefined
  ) {
    return [];
  }

  return [
    {
      symbol,
      base,
      candle: {
        openTime,
        closeTime: nextBucketStartMs(base, openTime) - 1,
        open,
        high,
        low,
        close,
        volume,
      },
    },
  ];
}

export interface MexcStreamOptions {
  readonly url?: string;
}

/** Creates MEXC's protobuf kline `StreamSpec` (`live/mexc.rs`). */
export function createMexcCandleStreamSpec(
  options: MexcStreamOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const endpoint = options.url ?? MEXC_STREAM_URL;
  return {
    url: () => endpoint,
    maxTopicsPerConnection: MEXC_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames: mexcSubscribeFrames,
    unsubscribeFrames: (subs) => mexcSubscriptionFrames(subs, 'UNSUBSCRIPTION'),
    topicOf: (message) => message,
    keepalive: MEXC_STREAM_KEEPALIVE,
    maxSilenceMs: MEXC_STREAM_MAX_SILENCE_MS,
    parse: parseMexcKlineFrame,
  };
}

/** Default MEXC protobuf kline `StreamSpec`. */
export const MEXC_CANDLE_STREAM_SPEC: StreamSpec<CandleSubscription, StreamKline> =
  createMexcCandleStreamSpec();
