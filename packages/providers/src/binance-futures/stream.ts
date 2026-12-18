// Binance USDⓈ-M Futures combined WebSocket streams (`@kline_<interval>` and `@miniTicker`).
import { timeframeInterval } from '@md/core/market/timeframe';
import {
  BINANCE_MIN_FRAME_INTERVAL_MS,
  binanceSubscriptionFrames,
  parseBinanceKlineFrame,
  readBinanceEnvelope,
} from '../binance/stream.ts';
import type {
  CandleSubscription,
  QuoteSubscription,
  StreamControl,
  StreamFrame,
  StreamKline,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';
import { strictNumber } from '../shared/numbers.ts';
import { binanceFuturesSymbolId, binanceFuturesVolume } from './parse.ts';

/** Binance USDⓈ-M Futures WebSocket stream host. */
export const BINANCE_FUTURES_STREAM_HOST = 'fstream.binance.com';
/** Default Binance USDⓈ-M Futures combined-stream WebSocket origin. */
export const BINANCE_FUTURES_STREAM_BASE_URL = `wss://${BINANCE_FUTURES_STREAM_HOST}`;
/** The existing futures per-connection cap. */
export const BINANCE_FUTURES_MAX_TOPICS_PER_CONNECTION = 200;
/** Longest silence before the stream manager reconnects (60 s). */
export const BINANCE_FUTURES_STREAM_MAX_SILENCE_MS = 60_000;

function trimTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

/**
 * Builds the combined stream URL (`wss://fstream.binance.com/market/stream`).
 * Market data is served under `/market`: the old `/stream` path still opens, then sends nothing
 * (checked live on 2026-11-24).
 */
function binanceFuturesStreamUrl(baseUrl: string): string {
  return `${trimTrailingSlash(baseUrl)}/market/stream`;
}

export function binanceFuturesCandleStreamUrl(
  _subs: readonly CandleSubscription[],
  baseUrl: string = BINANCE_FUTURES_STREAM_BASE_URL,
): string {
  return binanceFuturesStreamUrl(baseUrl);
}

export function binanceFuturesQuoteStreamUrl(
  _subs: readonly QuoteSubscription[],
  baseUrl: string = BINANCE_FUTURES_STREAM_BASE_URL,
): string {
  return binanceFuturesStreamUrl(baseUrl);
}

export const parseBinanceFuturesKlineFrame = parseBinanceKlineFrame;

/** Parses one Binance Futures combined-stream `24hrMiniTicker` frame. */
export function parseBinanceFuturesQuoteFrame(
  frame: StreamFrame,
  onControl?: (control: StreamControl) => void,
): StreamQuote[] {
  const value = readBinanceEnvelope(frame, onControl);
  if (value === undefined) return [];
  if (!value.stream.endsWith('@miniTicker')) return [];

  const data = value.data;
  if (!isRecord(data) || typeof data.s !== 'string' || data.s === '') return [];
  const symbol = data.s.toUpperCase();
  const price = strictNumber(data.c);
  if (price === undefined || price <= 0) return [];

  const open = strictNumber(data.o);
  const referencePrice = open !== undefined && open > 0 ? open : undefined;
  const baseVolume = strictNumber(data.v);
  const quoteVolume = strictNumber(data.q);
  const volumeEntry =
    baseVolume !== undefined ? binanceFuturesVolume(symbol, baseVolume, quoteVolume) : undefined;
  const eventTime = parseSafeInt(data.E);

  return [
    {
      symbol,
      quote: {
        price,
        ...(referencePrice !== undefined ? { referencePrice } : {}),
        ...(volumeEntry !== undefined
          ? { volume24h: volumeEntry[0], volumeUnit: volumeEntry[1] }
          : {}),
        ...(eventTime !== undefined && eventTime > 0 ? { time: eventTime } : {}),
      },
    },
  ];
}

export interface BinanceFuturesStreamOptions {
  readonly baseUrl?: string;
}

/** Creates Binance USDⓈ-M Futures combined kline `StreamSpec`. */
export function createBinanceFuturesCandleStreamSpec(
  options: BinanceFuturesStreamOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const baseUrl = options.baseUrl ?? BINANCE_FUTURES_STREAM_BASE_URL;
  return {
    url: (subs) => binanceFuturesCandleStreamUrl(subs, baseUrl),
    maxTopicsPerConnection: BINANCE_FUTURES_MAX_TOPICS_PER_CONNECTION,
    minFrameIntervalMs: BINANCE_MIN_FRAME_INTERVAL_MS,
    ...binanceSubscriptionFrames<CandleSubscription>(
      (sub) =>
        `${binanceFuturesSymbolId(sub.symbol).toLowerCase()}@kline_${timeframeInterval(sub.base)}`,
    ),
    topicOf: (message) => message,
    keepalive: { kind: 'protocol-ping' },
    maxSilenceMs: BINANCE_FUTURES_STREAM_MAX_SILENCE_MS,
    parse: parseBinanceFuturesKlineFrame,
  };
}

/** Creates Binance USDⓈ-M Futures combined miniTicker `StreamSpec`. */
export function createBinanceFuturesQuoteStreamSpec(
  options: BinanceFuturesStreamOptions = {},
): StreamSpec<QuoteSubscription, StreamQuote> {
  const baseUrl = options.baseUrl ?? BINANCE_FUTURES_STREAM_BASE_URL;
  return {
    url: (subs) => binanceFuturesQuoteStreamUrl(subs, baseUrl),
    maxTopicsPerConnection: BINANCE_FUTURES_MAX_TOPICS_PER_CONNECTION,
    minFrameIntervalMs: BINANCE_MIN_FRAME_INTERVAL_MS,
    ...binanceSubscriptionFrames<QuoteSubscription>(
      (sub) => `${binanceFuturesSymbolId(sub.symbol).toLowerCase()}@miniTicker`,
    ),
    topicOf: (message) => message,
    keepalive: { kind: 'protocol-ping' },
    maxSilenceMs: BINANCE_FUTURES_STREAM_MAX_SILENCE_MS,
    parse: parseBinanceFuturesQuoteFrame,
  };
}

export const BINANCE_FUTURES_CANDLE_STREAM_SPEC: StreamSpec<CandleSubscription, StreamKline> =
  createBinanceFuturesCandleStreamSpec();

export const BINANCE_FUTURES_QUOTE_STREAM_SPEC: StreamSpec<QuoteSubscription, StreamQuote> =
  createBinanceFuturesQuoteStreamSpec();
