// Ported from DegenView src/service/watchlist_quotes/quote_stream/coinbase.rs (GPL-3.0-only).
// Coinbase's `ticker` + `heartbeat` WebSocket stream specification. Coinbase has no candle channel;
// forming candles refresh over REST every 5 s.
import type { QuoteSubscription, StreamFrame, StreamQuote, StreamSpec } from '../provider/index.ts';
import { coinbaseProductId, parseCoinbaseTicker } from './parsers.ts';

/** Coinbase Exchange public WebSocket feed URL. */
export const COINBASE_WS_URL = 'wss://ws-feed.exchange.coinbase.com';

/** Reconnect threshold without data (`quote_stream::coinbase::session`: 15 s). */
export const COINBASE_WS_MAX_SILENCE_MS = 15_000;

/** Maximum product subscriptions carried on one Coinbase WebSocket connection. */
export const COINBASE_WS_MAX_TOPICS = 500;

function uniqueProductIds(subs: readonly QuoteSubscription[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const sub of subs) {
    const id = coinbaseProductId(sub.symbol);
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Builds the Coinbase `StreamSpec` for the `ticker` and `heartbeat` channels. Protocol WebSocket
 * pings (`protocol-ping`) keep the socket alive alongside Coinbase's server heartbeats.
 */
export function createCoinbaseQuoteStreamSpec(
  wsUrl: string = COINBASE_WS_URL,
): StreamSpec<QuoteSubscription, StreamQuote> {
  return {
    url: () => wsUrl,
    maxTopicsPerConnection: COINBASE_WS_MAX_TOPICS,
    subscribeFrames(subs: readonly QuoteSubscription[]): StreamFrame[] {
      const productIds = uniqueProductIds(subs);
      if (productIds.length === 0) return [];
      return [
        JSON.stringify({
          type: 'subscribe',
          product_ids: productIds,
          channels: ['ticker', 'heartbeat'],
        }),
      ];
    },
    unsubscribeFrames(subs: readonly QuoteSubscription[]): StreamFrame[] {
      const productIds = uniqueProductIds(subs);
      if (productIds.length === 0) return [];
      return [
        JSON.stringify({
          type: 'unsubscribe',
          product_ids: productIds,
          channels: ['ticker', 'heartbeat'],
        }),
      ];
    },
    keepalive: { kind: 'protocol-ping' },
    maxSilenceMs: COINBASE_WS_MAX_SILENCE_MS,
    parse(frame: StreamFrame): StreamQuote[] {
      if (typeof frame !== 'string') return [];
      const tick = parseCoinbaseTicker(frame);
      return tick !== undefined ? [tick] : [];
    },
  };
}
