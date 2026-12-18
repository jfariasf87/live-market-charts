// Hyperliquid public WebSocket streams (`candle` and `activeAssetCtx`) on
// `wss://api.hyperliquid.xyz/ws` with JSON ping/pong keepalive.
import { parseTimeframe } from '@md/core/market/timeframe';
import type {
  CandleSubscription,
  Keepalive,
  QuoteSubscription,
  StreamFrame,
  StreamKline,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';
import { finiteNumber } from '../shared/numbers.ts';
import { hyperliquidCoin, hyperliquidInterval } from './parse.ts';

export const HYPERLIQUID_STREAM_URL = 'wss://api.hyperliquid.xyz/ws';
export const HYPERLIQUID_MAX_TOPICS_PER_CONNECTION = 500;
export const HYPERLIQUID_STREAM_MAX_SILENCE_MS = 120_000;

export const HYPERLIQUID_KEEPALIVE: Keepalive = Object.freeze({
  kind: 'text',
  frame: '{"method":"ping"}',
  pongPrefix: '{"channel":"pong"',
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

/** Parses one Hyperliquid `candle` channel message (`{"channel":"candle","data":{...}}`). */
export function parseHyperliquidKlineFrame(frame: StreamFrame): StreamKline[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (!isRecord(value) || value.channel !== 'candle') return [];

  const rows = Array.isArray(value.data) ? value.data : isRecord(value.data) ? [value.data] : [];
  const out: StreamKline[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.s !== 'string' || typeof row.i !== 'string') continue;
    const parsedBase = parseTimeframe(row.i);
    if (!parsedBase.ok) continue;

    const openTime = parseSafeInt(row.t);
    const closeTime = parseSafeInt(row.T);
    const open = finiteNumber(row.o);
    const high = finiteNumber(row.h);
    const low = finiteNumber(row.l);
    const close = finiteNumber(row.c);
    const volume = finiteNumber(row.v);
    if (
      openTime === undefined ||
      open === undefined ||
      high === undefined ||
      low === undefined ||
      close === undefined ||
      volume === undefined
    ) {
      continue;
    }

    out.push({
      symbol: hyperliquidCoin(row.s),
      base: parsedBase.value,
      candle: {
        openTime,
        closeTime: closeTime ?? openTime,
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

/** Parses one Hyperliquid `activeAssetCtx` channel message (`{"channel":"activeAssetCtx","data":{"coin":...,"ctx":...}}`). */
export function parseHyperliquidQuoteFrame(frame: StreamFrame): StreamQuote[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (!isRecord(value) || value.channel !== 'activeAssetCtx') return [];
  if (!isRecord(value.data) || typeof value.data.coin !== 'string' || !isRecord(value.data.ctx)) {
    return [];
  }

  const ctx = value.data.ctx;
  const price = finiteNumber(ctx.markPx) ?? finiteNumber(ctx.midPx);
  if (price === undefined || price <= 0) return [];

  const prev = finiteNumber(ctx.prevDayPx);
  const referencePrice = prev !== undefined && prev > 0 ? prev : undefined;
  const dayNtlVlm = finiteNumber(ctx.dayNtlVlm);

  return [
    {
      symbol: hyperliquidCoin(value.data.coin),
      quote: {
        price,
        ...(referencePrice !== undefined ? { referencePrice } : {}),
        ...(dayNtlVlm !== undefined && dayNtlVlm >= 0
          ? { volume24h: dayNtlVlm, volumeUnit: 'quote' as const }
          : {}),
      },
    },
  ];
}

export interface HyperliquidStreamOptions {
  readonly streamUrl?: string;
}

export function createHyperliquidCandleStreamSpec(
  options: HyperliquidStreamOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const endpoint = options.streamUrl ?? HYPERLIQUID_STREAM_URL;
  return {
    url: () => endpoint,
    maxTopicsPerConnection: HYPERLIQUID_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames(subs) {
      return subs.map((sub) =>
        JSON.stringify({
          method: 'subscribe',
          subscription: {
            type: 'candle',
            coin: hyperliquidCoin(sub.symbol),
            interval: hyperliquidInterval(sub.base),
          },
        }),
      );
    },
    unsubscribeFrames(subs) {
      return subs.map((sub) =>
        JSON.stringify({
          method: 'unsubscribe',
          subscription: {
            type: 'candle',
            coin: hyperliquidCoin(sub.symbol),
            interval: hyperliquidInterval(sub.base),
          },
        }),
      );
    },
    keepalive: HYPERLIQUID_KEEPALIVE,
    maxSilenceMs: HYPERLIQUID_STREAM_MAX_SILENCE_MS,
    parse: parseHyperliquidKlineFrame,
  };
}

export function createHyperliquidQuoteStreamSpec(
  options: HyperliquidStreamOptions = {},
): StreamSpec<QuoteSubscription, StreamQuote> {
  const endpoint = options.streamUrl ?? HYPERLIQUID_STREAM_URL;
  return {
    url: () => endpoint,
    maxTopicsPerConnection: HYPERLIQUID_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames(subs) {
      return subs.map((sub) =>
        JSON.stringify({
          method: 'subscribe',
          subscription: {
            type: 'activeAssetCtx',
            coin: hyperliquidCoin(sub.symbol),
          },
        }),
      );
    },
    unsubscribeFrames(subs) {
      return subs.map((sub) =>
        JSON.stringify({
          method: 'unsubscribe',
          subscription: {
            type: 'activeAssetCtx',
            coin: hyperliquidCoin(sub.symbol),
          },
        }),
      );
    },
    keepalive: HYPERLIQUID_KEEPALIVE,
    maxSilenceMs: HYPERLIQUID_STREAM_MAX_SILENCE_MS,
    parse: parseHyperliquidQuoteFrame,
  };
}

export const HYPERLIQUID_CANDLE_STREAM_SPEC: StreamSpec<CandleSubscription, StreamKline> =
  createHyperliquidCandleStreamSpec();

export const HYPERLIQUID_QUOTE_STREAM_SPEC: StreamSpec<QuoteSubscription, StreamQuote> =
  createHyperliquidQuoteStreamSpec();
