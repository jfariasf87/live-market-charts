// Ported from DegenView src/service/market/live/gateio.rs and
// src/service/watchlist_quotes/quote_stream/gateio.rs (GPL-3.0-only).
// Gate.io v4 WebSocket specs for `spot.candlesticks` and `spot.tickers`: one subscribe message per
// market (so one unknown market never refuses the batch) and protocol pings for keepalive.
import { nextBucketStartMs } from '@md/core/market/bucket';
import type {
  CandleSubscription,
  QuoteSubscription,
  StreamFrame,
  StreamKline,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';
import { strictNumber } from '../shared/numbers.ts';
import { gateInterval, gateIntervalToTimeframe, gatePairId, parseGateTicker } from './parse.ts';

/** Gate.io v4 WebSocket host (`live/gateio.rs::HOST`, `quote_stream/gateio.rs::HOST`). */
export const GATE_STREAM_HOST = 'api.gateio.ws';
/** Default Gate.io v4 WebSocket endpoint. */
export const GATE_STREAM_URL = `wss://${GATE_STREAM_HOST}/ws/v4/`;
/** Maximum topics placed on one Gate.io WebSocket connection before sharding. */
export const GATE_MAX_TOPICS_PER_CONNECTION = 200;
/**
 * Longest silence before the stream manager reconnects (`live/gateio.rs`, `quote_stream/gateio.rs`:
 * 600 s). Thin markets stay quiet for minutes; protocol pings confirm liveness.
 */
export const GATE_STREAM_MAX_SILENCE_MS = 600_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStrictIntString(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function parseSafeNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Builds the `spot.candlesticks` subscribe frame for one subscription, or `undefined` when Gate.io
 * does not document an interval for `sub.base`.
 */
export function gateCandleSubscribeFrame(sub: CandleSubscription): string | undefined {
  const interval = gateInterval(sub.base);
  if (interval === undefined) return undefined;
  return JSON.stringify({
    channel: 'spot.candlesticks',
    event: 'subscribe',
    payload: [interval, gatePairId(sub.symbol)],
  });
}

/** Builds the `spot.candlesticks` unsubscribe frame for one subscription. */
export function gateCandleUnsubscribeFrame(sub: CandleSubscription): string | undefined {
  const interval = gateInterval(sub.base);
  if (interval === undefined) return undefined;
  return JSON.stringify({
    channel: 'spot.candlesticks',
    event: 'unsubscribe',
    payload: [interval, gatePairId(sub.symbol)],
  });
}

/**
 * Parses one Gate.io `spot.candlesticks` update frame (`live/gateio.rs::parse_kline`):
 * `{"channel":"spot.candlesticks","event":"update","result":{"t":"…","v":"…","c":"…","h":"…",
 * "l":"…","o":"…","n":"1m_BTC_USDT","a":"…","w":false}}`.
 *
 * `t` is the open time in seconds, `a` is the base volume (running total), and `n` is
 * `<interval>_<market>`. Subscription answers, errors, other channels and malformed payloads
 * return `[]`.
 */
export function parseGateKlineFrame(frame: StreamFrame): StreamKline[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (
    !isRecord(value) ||
    value.channel !== 'spot.candlesticks' ||
    value.event !== 'update' ||
    !isRecord(value.result)
  ) {
    return [];
  }

  const row = value.result;
  if (typeof row.n !== 'string') return [];
  const underscore = row.n.indexOf('_');
  if (underscore <= 0 || underscore === row.n.length - 1) return [];

  const base = gateIntervalToTimeframe(row.n.slice(0, underscore));
  if (base === undefined) return [];
  const symbol = row.n.slice(underscore + 1).toUpperCase();

  const seconds = parseStrictIntString(row.t);
  if (seconds === undefined || !Number.isSafeInteger(seconds * 1_000)) return [];
  const openTime = seconds * 1_000;

  const open = strictNumber(row.o);
  const high = strictNumber(row.h);
  const low = strictNumber(row.l);
  const close = strictNumber(row.c);
  const volume = strictNumber(row.a);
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

/** Builds the `spot.tickers` subscribe frame for one market. */
export function gateQuoteSubscribeFrame(sub: QuoteSubscription): string {
  return JSON.stringify({
    channel: 'spot.tickers',
    event: 'subscribe',
    payload: [gatePairId(sub.symbol)],
  });
}

/** Builds the `spot.tickers` unsubscribe frame for one market. */
export function gateQuoteUnsubscribeFrame(sub: QuoteSubscription): string {
  return JSON.stringify({
    channel: 'spot.tickers',
    event: 'unsubscribe',
    payload: [gatePairId(sub.symbol)],
  });
}

/**
 * Parses one Gate.io `spot.tickers` update frame (`quote_stream/gateio.rs::parse_tick`):
 * `{"time_ms":…,"channel":"spot.tickers","event":"update","result":{"currency_pair":"BTC_USDT",
 * "last":"…","change_percentage":"…","base_volume":"…","quote_volume":"…"}}`.
 *
 * Subscription answers, errors, pongs, other channels and zero/unreadable prices return `[]`.
 */
export function parseGateQuoteFrame(frame: StreamFrame): StreamQuote[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (!isRecord(value) || value.channel !== 'spot.tickers' || value.event !== 'update') {
    return [];
  }

  const parsed = parseGateTicker(value.result);
  if (parsed === undefined) return [];

  const time = parseSafeNonNegativeInt(value.time_ms);
  return [
    {
      symbol: parsed.symbol,
      quote: time === undefined ? parsed.quote : { ...parsed.quote, time },
    },
  ];
}

export interface GateStreamOptions {
  /** Override WebSocket endpoint URL (default `wss://api.gateio.ws/ws/v4/`). */
  readonly url?: string;
}

/** Creates Gate.io's `spot.candlesticks` `StreamSpec` (`live/gateio.rs`). */
export function createGateCandleStreamSpec(
  options: GateStreamOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const endpoint = options.url ?? GATE_STREAM_URL;
  return {
    url: () => endpoint,
    maxTopicsPerConnection: GATE_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames: (subs) => {
      const frames: string[] = [];
      for (const sub of subs) {
        const frame = gateCandleSubscribeFrame(sub);
        if (frame !== undefined) frames.push(frame);
      }
      return frames;
    },
    unsubscribeFrames: (subs) => {
      const frames: string[] = [];
      for (const sub of subs) {
        const frame = gateCandleUnsubscribeFrame(sub);
        if (frame !== undefined) frames.push(frame);
      }
      return frames;
    },
    keepalive: { kind: 'protocol-ping' },
    maxSilenceMs: GATE_STREAM_MAX_SILENCE_MS,
    parse: parseGateKlineFrame,
  };
}

/** Creates Gate.io's `spot.tickers` `StreamSpec` (`quote_stream/gateio.rs`). */
export function createGateQuoteStreamSpec(
  options: GateStreamOptions = {},
): StreamSpec<QuoteSubscription, StreamQuote> {
  const endpoint = options.url ?? GATE_STREAM_URL;
  return {
    url: () => endpoint,
    maxTopicsPerConnection: GATE_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames: (subs) => subs.map(gateQuoteSubscribeFrame),
    unsubscribeFrames: (subs) => subs.map(gateQuoteUnsubscribeFrame),
    keepalive: { kind: 'protocol-ping' },
    maxSilenceMs: GATE_STREAM_MAX_SILENCE_MS,
    parse: parseGateQuoteFrame,
  };
}

/** Default Gate.io `spot.candlesticks` `StreamSpec`. */
export const GATE_CANDLE_STREAM_SPEC: StreamSpec<CandleSubscription, StreamKline> =
  createGateCandleStreamSpec();

/** Default Gate.io `spot.tickers` `StreamSpec`. */
export const GATE_QUOTE_STREAM_SPEC: StreamSpec<QuoteSubscription, StreamQuote> =
  createGateQuoteStreamSpec();
