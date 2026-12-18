// Ported from DegenView src/service/market/live/kraken.rs and
// src/service/watchlist_quotes/quote_stream/kraken.rs (GPL-3.0-only).
// Kraken WebSocket v2 `ohlc` (candle) and `ticker` (quote) stream specs and frame parsers.
// The server sends a `heartbeat` every second, keeping the socket alive alongside protocol pings.
import { parseIso8601 } from '@md/core/format';
import { nextBucketStartMs } from '@md/core/market/bucket';
import type {
  CandleSubscription,
  QuoteSubscription,
  SourceQuote,
  StreamFrame,
  StreamKline,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';
import { krakenInterval, krakenPair, krakenTimeframeFromInterval, krakenVolume } from './parse.ts';

/** Kraken WebSocket v2 host (`live/kraken.rs::HOST`, `quote_stream/kraken.rs::HOST`). */
export const KRAKEN_STREAM_HOST = 'ws.kraken.com';
/** Default Kraken WebSocket v2 endpoint (`wss://ws.kraken.com/v2`). */
export const KRAKEN_STREAM_URL = `wss://${KRAKEN_STREAM_HOST}/v2`;
/** Maximum topics multiplexed on one Kraken v2 connection. */
export const KRAKEN_MAX_TOPICS_PER_CONNECTION = 500;
/** Longest silence before the stream manager reconnects (30 s in both Kraken live modules). */
export const KRAKEN_STREAM_MAX_SILENCE_MS = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function groupCandlesByInterval(subs: readonly CandleSubscription[]): Map<number, string[]> {
  const grouped = new Map<number, string[]>();
  for (const sub of subs) {
    const minutes = krakenInterval(sub.base);
    if (minutes === undefined) continue;
    const symbol = krakenPair(sub.symbol);
    let list = grouped.get(minutes);
    if (list === undefined) {
      list = [];
      grouped.set(minutes, list);
    }
    if (!list.includes(symbol)) {
      list.push(symbol);
    }
  }
  return grouped;
}

function uniquePairs(subs: readonly QuoteSubscription[]): string[] {
  const symbols: string[] = [];
  for (const sub of subs) {
    const pair = krakenPair(sub.symbol);
    if (!symbols.includes(pair)) {
      symbols.push(pair);
    }
  }
  return symbols;
}

/**
 * Builds Kraken v2 `ohlc` subscribe frames, one per distinct native interval, with `snapshot: false`
 * (the newest 720 candles come from REST; the socket only updates the forming candle). Subscriptions
 * whose `base` is not a Kraken native interval produce no frame.
 */
export function krakenCandleSubscribeFrames(subs: readonly CandleSubscription[]): StreamFrame[] {
  const frames: StreamFrame[] = [];
  for (const [interval, symbol] of groupCandlesByInterval(subs)) {
    frames.push(
      JSON.stringify({
        method: 'subscribe',
        params: {
          channel: 'ohlc',
          symbol,
          interval,
          snapshot: false,
        },
      }),
    );
  }
  return frames;
}

/** Builds Kraken v2 `ohlc` unsubscribe frames, grouped by native interval. */
export function krakenCandleUnsubscribeFrames(subs: readonly CandleSubscription[]): StreamFrame[] {
  const frames: StreamFrame[] = [];
  for (const [interval, symbol] of groupCandlesByInterval(subs)) {
    frames.push(
      JSON.stringify({
        method: 'unsubscribe',
        params: {
          channel: 'ohlc',
          symbol,
          interval,
        },
      }),
    );
  }
  return frames;
}

/**
 * Parses one Kraken v2 `ohlc` update frame (`live/kraken.rs::parse_kline`).
 * Status, heartbeat, subscription replies, snapshots and malformed payloads return `[]`.
 */
export function parseKrakenKlineFrame(frame: StreamFrame): StreamKline[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (
    !isRecord(value) ||
    value.channel !== 'ohlc' ||
    value.type !== 'update' ||
    !Array.isArray(value.data)
  ) {
    return [];
  }

  const out: StreamKline[] = [];
  for (const row of value.data) {
    if (!isRecord(row)) continue;
    if (typeof row.symbol !== 'string' || row.symbol === '') continue;
    if (typeof row.interval !== 'number' || !Number.isSafeInteger(row.interval)) continue;
    const base = krakenTimeframeFromInterval(row.interval);
    if (base === undefined) continue;
    if (typeof row.interval_begin !== 'string') continue;
    const openTime = parseIso8601(row.interval_begin);
    if (openTime === undefined) continue;

    const open = finiteNumber(row.open);
    const high = finiteNumber(row.high);
    const low = finiteNumber(row.low);
    const close = finiteNumber(row.close);
    const volume = finiteNumber(row.volume);
    if (
      open === undefined ||
      high === undefined ||
      low === undefined ||
      close === undefined ||
      volume === undefined
    ) {
      continue;
    }

    out.push({
      symbol: row.symbol.toUpperCase(),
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
    });
  }
  return out;
}

/** Builds a single Kraken v2 `ticker` subscribe frame naming every market (`quote_stream/kraken.rs`). */
export function krakenQuoteSubscribeFrames(subs: readonly QuoteSubscription[]): StreamFrame[] {
  const symbol = uniquePairs(subs);
  if (symbol.length === 0) return [];
  return [
    JSON.stringify({
      method: 'subscribe',
      params: {
        channel: 'ticker',
        symbol,
      },
    }),
  ];
}

/** Builds a Kraken v2 `ticker` unsubscribe frame for `subs`. */
export function krakenQuoteUnsubscribeFrames(subs: readonly QuoteSubscription[]): StreamFrame[] {
  const symbol = uniquePairs(subs);
  if (symbol.length === 0) return [];
  return [
    JSON.stringify({
      method: 'unsubscribe',
      params: {
        channel: 'ticker',
        symbol,
      },
    }),
  ];
}

/**
 * Parses one Kraken v2 `ticker` frame (`quote_stream/kraken.rs::parse_tick`).
 * The price 24 hours ago is `last - change` (when positive). Heartbeats, status updates,
 * subscription replies, zero/missing prices and malformed payloads return `[]`.
 */
export function parseKrakenQuoteFrame(frame: StreamFrame): StreamQuote[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (!isRecord(value) || value.channel !== 'ticker' || !Array.isArray(value.data)) {
    return [];
  }

  const out: StreamQuote[] = [];
  for (const row of value.data) {
    if (!isRecord(row)) continue;
    const price = finiteNumber(row.last);
    if (price === undefined || price <= 0) continue;
    if (typeof row.symbol !== 'string' || row.symbol === '') continue;
    const symbol = row.symbol.toUpperCase();

    const change = finiteNumber(row.change);
    const referencePrice = change !== undefined && price - change > 0 ? price - change : undefined;
    const time = typeof row.timestamp === 'string' ? parseIso8601(row.timestamp) : undefined;
    const baseVolume = finiteNumber(row.volume);
    const vwap = finiteNumber(row.vwap);
    const volumeEntry =
      baseVolume !== undefined && vwap !== undefined
        ? krakenVolume(symbol, baseVolume, vwap)
        : undefined;

    const quote: SourceQuote = {
      price,
      ...(referencePrice !== undefined ? { referencePrice } : {}),
      ...(volumeEntry !== undefined
        ? { volume24h: volumeEntry[0], volumeUnit: volumeEntry[1] }
        : {}),
      ...(time !== undefined ? { time } : {}),
    };
    out.push({ symbol, quote });
  }
  return out;
}

export interface KrakenStreamOptions {
  /** Override WebSocket v2 endpoint (default `wss://ws.kraken.com/v2`). */
  readonly url?: string;
}

/** Creates Kraken's WebSocket v2 `ohlc` `StreamSpec` (`live/kraken.rs`). */
export function createKrakenCandleStreamSpec(
  options: KrakenStreamOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const endpoint = options.url ?? KRAKEN_STREAM_URL;
  return {
    url: () => endpoint,
    maxTopicsPerConnection: KRAKEN_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames: krakenCandleSubscribeFrames,
    unsubscribeFrames: krakenCandleUnsubscribeFrames,
    keepalive: { kind: 'protocol-ping' },
    maxSilenceMs: KRAKEN_STREAM_MAX_SILENCE_MS,
    parse: parseKrakenKlineFrame,
  };
}

/** Creates Kraken's WebSocket v2 `ticker` `StreamSpec` (`quote_stream/kraken.rs`). */
export function createKrakenQuoteStreamSpec(
  options: KrakenStreamOptions = {},
): StreamSpec<QuoteSubscription, StreamQuote> {
  const endpoint = options.url ?? KRAKEN_STREAM_URL;
  return {
    url: () => endpoint,
    maxTopicsPerConnection: KRAKEN_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames: krakenQuoteSubscribeFrames,
    unsubscribeFrames: krakenQuoteUnsubscribeFrames,
    keepalive: { kind: 'protocol-ping' },
    maxSilenceMs: KRAKEN_STREAM_MAX_SILENCE_MS,
    parse: parseKrakenQuoteFrame,
  };
}

/** Default Kraken WebSocket v2 `ohlc` `StreamSpec`. */
export const KRAKEN_CANDLE_STREAM_SPEC: StreamSpec<CandleSubscription, StreamKline> =
  createKrakenCandleStreamSpec();

/** Default Kraken WebSocket v2 `ticker` `StreamSpec`. */
export const KRAKEN_QUOTE_STREAM_SPEC: StreamSpec<QuoteSubscription, StreamQuote> =
  createKrakenQuoteStreamSpec();
