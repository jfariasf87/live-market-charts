// Kalshi authenticated WebSocket v2 ticker stream (`wss://external-api-ws.kalshi.com/trade-api/ws/v2`).
// Enabled only when the user saves Kalshi API credentials in Settings; without credentials the
// provider omits `quoteStream` and `QuotesService` polls REST keyless.
import type { QuoteSubscription, StreamFrame, StreamQuote, StreamSpec } from '../provider/index.ts';
import type { ProviderClock } from '../shared/index.ts';
import { systemClock } from '../shared/index.ts';
import { buildKalshiAuthHeaders, type KalshiCredentials } from './auth.ts';

export const KALSHI_STREAM_URL = 'wss://external-api-ws.kalshi.com/trade-api/ws/v2';
export const KALSHI_WS_SIGN_PATH = '/trade-api/ws/v2';
export const KALSHI_MAX_TOPICS_PER_CONNECTION = 500;
export const KALSHI_STREAM_MAX_SILENCE_MS = 120_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Extracts the Kalshi market ticker from `SERIES/MARKET` (or bare `MARKET`). */
export function kalshiMarketTicker(symbol: string): string {
  const slash = symbol.indexOf('/');
  return (slash >= 0 ? symbol.slice(slash + 1) : symbol).trim();
}

function parseProbability(value: unknown): number | undefined {
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Kalshi v2 WS `yes_ask` / `price` may be integer cents (0..100) or dollars (0..1).
    if (value >= 0 && value <= 1) return value;
    if (value > 1 && value <= 100) return value / 100;
  }
  return undefined;
}

/**
 * Parses one Kalshi WS v2 `ticker` message:
 * `{"type":"ticker","msg":{"market_ticker":"...","yes_ask_dollars":"0.58","price_dollars":"0.57","ts":1700000000}}`.
 * Keys the emitted `StreamQuote.symbol` by `market_ticker` (which matches callers via `canonical`
 * or `SERIES/MARKET` mapping in `parseKalshiQuoteFrame`).
 */
export function parseKalshiQuoteFrame(frame: StreamFrame): StreamQuote[] {
  if (typeof frame !== 'string') return [];

  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return [];
  }
  if (!isRecord(value) || value.type !== 'ticker' || !isRecord(value.msg)) return [];
  const msg = value.msg;
  if (typeof msg.market_ticker !== 'string' || msg.market_ticker === '') return [];

  const ask = parseProbability(msg.yes_ask_dollars) ?? parseProbability(msg.yes_ask);
  const price =
    (ask !== undefined && ask > 0 ? ask : undefined) ??
    parseProbability(msg.price_dollars) ??
    parseProbability(msg.price);
  if (price === undefined || price <= 0) return [];

  const tsSec = typeof msg.ts === 'number' && Number.isSafeInteger(msg.ts) ? msg.ts : undefined;
  const time =
    tsSec !== undefined && tsSec > 0 ? (tsSec > 1e12 ? tsSec : tsSec * 1_000) : undefined;

  return [
    {
      symbol: msg.market_ticker,
      quote: {
        price,
        ...(time !== undefined ? { time } : {}),
      },
    },
  ];
}

export interface KalshiStreamOptions {
  readonly streamUrl?: string;
  readonly getCredentials: () => KalshiCredentials | undefined;
  readonly clock?: ProviderClock;
}

/** Creates Kalshi's signed WebSocket v2 ticker `StreamSpec`. */
export function createKalshiQuoteStreamSpec(
  options: KalshiStreamOptions,
): StreamSpec<QuoteSubscription, StreamQuote> {
  const endpoint = options.streamUrl ?? KALSHI_STREAM_URL;
  const clock = options.clock ?? systemClock;
  let nextId = 1;
  // Map bare market_ticker -> full `SERIES/MARKET` subscription symbols so quotes fan back cleanly.
  const tickerToFull = new Map<string, Set<string>>();

  return {
    url: () => endpoint,
    headers() {
      const creds = options.getCredentials();
      if (creds === undefined) return {};
      return buildKalshiAuthHeaders(creds, 'GET', KALSHI_WS_SIGN_PATH, clock.now());
    },
    maxTopicsPerConnection: KALSHI_MAX_TOPICS_PER_CONNECTION,
    subscribeFrames(subs) {
      const marketTickers: string[] = [];
      for (const sub of subs) {
        const ticker = kalshiMarketTicker(sub.symbol);
        if (ticker === '') continue;
        let fullSet = tickerToFull.get(ticker);
        if (fullSet === undefined) {
          fullSet = new Set();
          tickerToFull.set(ticker, fullSet);
          marketTickers.push(ticker);
        }
        fullSet.add(sub.symbol);
      }
      if (marketTickers.length === 0) return [];
      const id = nextId;
      nextId += 1;
      return [
        JSON.stringify({
          id,
          cmd: 'subscribe',
          params: {
            channels: ['ticker'],
            market_tickers: marketTickers,
          },
        }),
      ];
    },
    unsubscribeFrames(subs) {
      const marketTickers: string[] = [];
      for (const sub of subs) {
        const ticker = kalshiMarketTicker(sub.symbol);
        const fullSet = tickerToFull.get(ticker);
        if (fullSet !== undefined) {
          fullSet.delete(sub.symbol);
          if (fullSet.size === 0) {
            tickerToFull.delete(ticker);
            marketTickers.push(ticker);
          }
        }
      }
      if (marketTickers.length === 0) return [];
      const id = nextId;
      nextId += 1;
      return [
        JSON.stringify({
          id,
          cmd: 'unsubscribe',
          params: {
            channels: ['ticker'],
            market_tickers: marketTickers,
          },
        }),
      ];
    },
    keepalive: { kind: 'protocol-ping' },
    maxSilenceMs: KALSHI_STREAM_MAX_SILENCE_MS,
    parse(frame) {
      const raw = parseKalshiQuoteFrame(frame);
      if (raw.length === 0) return [];
      const expanded: StreamQuote[] = [];
      for (const item of raw) {
        const mapped = tickerToFull.get(item.symbol);
        if (mapped !== undefined && mapped.size > 0) {
          for (const full of mapped) {
            expanded.push({ symbol: full, quote: item.quote });
          }
        } else {
          expanded.push(item);
        }
      }
      return expanded;
    },
  };
}
