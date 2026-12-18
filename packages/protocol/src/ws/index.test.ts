import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { UNCONFIRMED_CLOSE_TIME } from '../base/index.ts';
import { ErrorCode } from '../errors/index.ts';
import {
  ClientMessage,
  MAX_SUBSCRIPTIONS,
  ServerMessage,
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionId,
  WS_CLOSE,
  WS_PATH,
  WS_PROTOCOL_VERSION,
} from './index.ts';

function roundTrip<T extends z.ZodType>(schema: T, value: z.output<T>): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
}

/** Refused, with an issue at `path`: the refinement under test fired, not some other check. */
function refused(schema: z.ZodType, value: unknown, path: (string | number)[]): void {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
}

const T0 = 1_763_700_000_000;
const btc = { source: 'binance', symbol: 'BTCUSDT' } as const;
const forming = {
  openTime: T0,
  closeTime: T0 + 1_319_999,
  open: 97_000,
  high: 97_400,
  low: 96_900,
  close: 97_250.5,
  volume: 12.75,
};

const clientMessages = {
  subscribe_bars: { type: 'subscribe_bars', id: 'chart-1', market: btc, timeframe: '22m' },
  subscribe_quotes: {
    type: 'subscribe_quotes',
    id: 'watchlist_favorites',
    markets: [btc, { source: 'alpaca', symbol: 'AAPL' }],
  },
  unsubscribe: { type: 'unsubscribe', id: 'chart-1' },
  ping: { type: 'ping', nonce: 'n-41' },
} as const satisfies Record<ClientMessage['type'], ClientMessage>;

const serverMessages = {
  bar: { type: 'bar', id: 'chart-1', candle: forming, final: false },
  series_reset: { type: 'series_reset', id: 'chart-1', reason: 'upstream_gap', since: T0 },
  quotes: {
    type: 'quotes',
    id: 'watchlist_favorites',
    quotes: [{ market: btc, freshness: 'live', last: 97_250.5, time: T0 }],
  },
  subscription_error: {
    type: 'subscription_error',
    id: 'chart-2',
    code: 'unsupported_timeframe',
    message: 'Polymarket has no 1m history',
  },
  pong: { type: 'pong', nonce: 'n-41', serverTime: T0 },
  alert: {
    type: 'alert',
    event: {
      kind: 'price',
      id: 'ev_9',
      at: T0,
      origin: 'live',
      title: 'BTC price alert',
      message: 'BTCUSDT alert: 100000',
      webhooks: [],
      alertId: 'pa_3',
      market: btc,
      symbol: 'BTC',
      condition: { kind: 'crossing_up', level: 100_000 },
      observedPrice: 100_012.5,
      currency: 'usd',
    },
  },
} as const satisfies Record<ServerMessage['type'], ServerMessage>;

/** What a client does with each message; the switch fails to compile if a type is missing. */
function handle(message: ServerMessage): string {
  switch (message.type) {
    case 'bar':
      return message.final ? 'close' : 'update';
    case 'series_reset':
      return 'refetch';
    case 'quotes':
      return 'quotes';
    case 'subscription_error':
      return message.code;
    case 'pong':
      return 'pong';
    case 'alert':
      return 'banner';
  }
}

describe('ws', () => {
  it('versions the socket and closes it with application codes', () => {
    expect(WS_PROTOCOL_VERSION).toBe(1);
    expect(WS_PATH).toBe('/api/ws');
    for (const code of Object.values(WS_CLOSE)) {
      expect(code).toBeGreaterThanOrEqual(4000);
      expect(code).toBeLessThan(5000);
    }
    expect(MAX_SUBSCRIPTIONS).toBeGreaterThan(0);
  });

  it('round-trips every client message', () => {
    expect(Object.keys(clientMessages).sort()).toEqual(
      ClientMessage.options.map((option) => option.shape.type.value).sort(),
    );
    for (const message of Object.values(clientMessages)) roundTrip(ClientMessage, message);
  });

  it('round-trips every server message', () => {
    expect(Object.keys(serverMessages).sort()).toEqual(
      ServerMessage.options.map((option) => option.shape.type.value).sort(),
    );
    for (const message of Object.values(serverMessages)) roundTrip(ServerMessage, message);
    expect(Object.values(serverMessages).map(handle)).toEqual([
      'update',
      'refetch',
      'quotes',
      'unsupported_timeframe',
      'pong',
      'banner',
    ]);
  });

  it('refuses subscription ids outside letters, digits, - and _', () => {
    for (const bad of ['', 'chart 1', 'a'.repeat(65), 'chart/1']) {
      expect(SubscriptionId.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('refuses a message type it does not know, and an auth message', () => {
    expect(ClientMessage.safeParse({ type: 'auth', token: 'x' }).success).toBe(false);
  });

  it('refuses a quote subscription naming a market twice', () => {
    refused(ClientMessage, { ...clientMessages.subscribe_quotes, markets: [btc, btc] }, [
      'markets',
    ]);
  });

  it('refuses a final bar without its real close time', () => {
    const bar = { ...serverMessages.bar, final: true };
    roundTrip(ServerMessage, bar);
    refused(ServerMessage, { ...bar, candle: { ...forming, closeTime: UNCONFIRMED_CLOSE_TIME } }, [
      'candle',
      'closeTime',
    ]);
  });

  it('refuses a subscription error without an id unless the message was unreadable', () => {
    const { id: _, ...anonymous } = serverMessages.subscription_error;
    refused(ServerMessage, anonymous, ['id']);
    roundTrip(ServerMessage, {
      type: 'subscription_error',
      code: 'invalid_request',
      message: 'That message could not be read.',
    });
  });

  it('ends subscriptions only with error codes the REST routes share', () => {
    for (const code of SUBSCRIPTION_ERROR_CODES) expect(ErrorCode.parse(code)).toBe(code);
  });
});
