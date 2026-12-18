// Ported from DegenView src/service/market/live/okx.rs and
// src/service/watchlist_quotes/quote_stream/okx.rs (GPL-3.0-only).
// OKX v5 WebSocket StreamSpecs: `candle<bar>` on `/ws/v5/business` and `tickers` on
// `/ws/v5/public`, both kept alive with the text `"ping"` / `"pong"` heartbeat.
import type {
  CandleSubscription,
  Keepalive,
  QuoteSubscription,
  StreamFrame,
  StreamKline,
  StreamQuote,
  StreamSpec,
} from '../provider/index.ts';
import {
  okxBar,
  okxInstrumentId,
  okxTimeframeFromBar,
  parseOkxCandleRow,
  parseOkxTicker,
} from './parse.ts';

/** OKX v5 business WebSocket URL (required for `candle<bar>`; `/ws/v5/public` refuses candles). */
export const OKX_WS_BUSINESS_URL = 'wss://ws.okx.com/ws/v5/business';

/** OKX v5 public WebSocket URL (used for `tickers`). */
export const OKX_WS_PUBLIC_URL = 'wss://ws.okx.com/ws/v5/public';

/** Maximum topics per OKX WebSocket connection. */
export const OKX_MAX_TOPICS_PER_CONNECTION = 100;

/** Max data silence before reconnecting a candle socket (`live/okx.rs`: 120 s). */
export const OKX_CANDLE_MAX_SILENCE_MS = 120_000;

/** Max data silence before reconnecting a ticker socket (`quote_stream/okx.rs`: 600 s). */
export const OKX_QUOTE_MAX_SILENCE_MS = 600_000;

/** OKX text heartbeat (`Keepalive::Text { ping: "ping", pong: "pong" }`). */
export const OKX_KEEPALIVE: Keepalive = Object.freeze({
  kind: 'text',
  frame: 'ping',
  pongPrefix: 'pong',
});

export interface OkxStreamSpecOptions {
  readonly url?: string;
  readonly maxTopicsPerConnection?: number;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonTextFrame(frame: StreamFrame): Record<string, unknown> | null {
  if (typeof frame !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame);
  } catch {
    return null;
  }
  return isObjectRecord(parsed) ? parsed : null;
}

function candleArgs(
  subs: readonly CandleSubscription[],
): readonly { readonly channel: string; readonly instId: string }[] {
  const args: { readonly channel: string; readonly instId: string }[] = [];
  for (const sub of subs) {
    const bar = okxBar(sub.base);
    if (bar === null) continue;
    args.push({ channel: `candle${bar}`, instId: okxInstrumentId(sub.symbol) });
  }
  return args;
}

function quoteArgs(
  subs: readonly QuoteSubscription[],
): readonly { readonly channel: 'tickers'; readonly instId: string }[] {
  return subs.map((sub) => ({ channel: 'tickers', instId: okxInstrumentId(sub.symbol) }));
}

/**
 * OKX candle `StreamSpec` (`live/okx.rs`): subscribes to `candle<bar>` channels on
 * `wss://ws.okx.com/ws/v5/business` in one message and keeps the socket alive with `"ping"`/`"pong"`.
 */
export function createOkxCandleStreamSpec(
  options: OkxStreamSpecOptions = {},
): StreamSpec<CandleSubscription, StreamKline> {
  const wsUrl = options.url ?? OKX_WS_BUSINESS_URL;
  const maxTopicsPerConnection = options.maxTopicsPerConnection ?? OKX_MAX_TOPICS_PER_CONNECTION;

  return {
    url() {
      return wsUrl;
    },
    maxTopicsPerConnection,
    subscribeFrames(subs) {
      const args = candleArgs(subs);
      return args.length === 0 ? [] : [JSON.stringify({ op: 'subscribe', args })];
    },
    unsubscribeFrames(subs) {
      const args = candleArgs(subs);
      return args.length === 0 ? [] : [JSON.stringify({ op: 'unsubscribe', args })];
    },
    keepalive: OKX_KEEPALIVE,
    maxSilenceMs: OKX_CANDLE_MAX_SILENCE_MS,
    parse(frame) {
      const message = parseJsonTextFrame(frame);
      if (message === null) return [];
      const arg = message.arg;
      if (!isObjectRecord(arg)) return [];
      if (typeof arg.channel !== 'string' || !arg.channel.startsWith('candle')) return [];
      if (typeof arg.instId !== 'string' || arg.instId === '') return [];
      const base = okxTimeframeFromBar(arg.channel.slice('candle'.length));
      if (base === null) return [];
      if (!Array.isArray(message.data) || message.data.length === 0) return [];

      const symbol = arg.instId.toUpperCase();
      const out: StreamKline[] = [];
      for (const row of message.data) {
        const parsed = parseOkxCandleRow(row, base);
        if (parsed.ok) {
          out.push({ symbol, base, candle: parsed.value });
        }
      }
      return out;
    },
  };
}

/**
 * OKX ticker `StreamSpec` (`quote_stream/okx.rs`): subscribes to `tickers` on
 * `wss://ws.okx.com/ws/v5/public` in one message and keeps the socket alive with `"ping"`/`"pong"`.
 */
export function createOkxQuoteStreamSpec(
  options: OkxStreamSpecOptions = {},
): StreamSpec<QuoteSubscription, StreamQuote> {
  const wsUrl = options.url ?? OKX_WS_PUBLIC_URL;
  const maxTopicsPerConnection = options.maxTopicsPerConnection ?? OKX_MAX_TOPICS_PER_CONNECTION;

  return {
    url() {
      return wsUrl;
    },
    maxTopicsPerConnection,
    subscribeFrames(subs) {
      const args = quoteArgs(subs);
      return args.length === 0 ? [] : [JSON.stringify({ op: 'subscribe', args })];
    },
    unsubscribeFrames(subs) {
      const args = quoteArgs(subs);
      return args.length === 0 ? [] : [JSON.stringify({ op: 'unsubscribe', args })];
    },
    keepalive: OKX_KEEPALIVE,
    maxSilenceMs: OKX_QUOTE_MAX_SILENCE_MS,
    parse(frame) {
      const message = parseJsonTextFrame(frame);
      if (message === null) return [];
      const arg = message.arg;
      if (arg !== undefined && (!isObjectRecord(arg) || arg.channel !== 'tickers')) return [];
      if (!Array.isArray(message.data) || message.data.length === 0) return [];

      const out: StreamQuote[] = [];
      for (const row of message.data) {
        const parsed = parseOkxTicker(row);
        if (parsed !== null) {
          out.push({ symbol: parsed[0], quote: parsed[1] });
        }
      }
      return out;
    },
  };
}
