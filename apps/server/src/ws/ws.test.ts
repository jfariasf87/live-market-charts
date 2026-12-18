// Integration and unit tests for `/api/ws` (`WsHub`, `BarCoalescer`, `QuoteCoalescer`, cookie
// session auth, Origin check, protocol version mismatch, session revocation, multiplexing,
// 4 Hz coalescing with fake timers, and 1 MB slow-client backpressure).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AlertEvent } from '@md/protocol/alert';
import { SESSION_COOKIE } from '@md/protocol/auth';
import type { Candle } from '@md/protocol/base';
import {
  MAX_SUBSCRIPTIONS,
  ServerMessage,
  WS_CLOSE,
  WS_PATH,
  WS_PROTOCOL_VERSION,
} from '@md/protocol/ws';
import {
  createFixtureProvider,
  DEFAULT_FIXTURE_START_MS,
  type FixtureProvider,
} from '@md/providers/fixture';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { ServerConfig } from '../config.ts';
import type { BarEvent, SeriesResetEvent } from '../contracts/market.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../contracts/testing/market-bus.ts';
import { dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { createSystemClock } from '../main.ts';
import { createStreamManager, type StreamManager } from '../market/stream/index.ts';
import {
  BarCoalescer,
  type ClientSocket,
  COALESCE_INTERVAL_MS,
  createWsHub,
  MAX_BUFFERED_BYTES,
  QuoteCoalescer,
  type WsHub,
} from './index.ts';

const MINUTE_MS = 60_000;

interface MockClientSocket extends ClientSocket {
  readonly sent: string[];
  mockBufferedAmount: number;
  closedCode: number | undefined;
  terminated: boolean;
  receive(payload: unknown): void;
  receiveRaw(raw: string): void;
  disconnect(): void;
}

function createMockClientSocket(initialBuffered = 0): MockClientSocket {
  let state: number = WebSocket.OPEN;
  const messageListeners: Array<(raw: string) => void> = [];
  const closeListeners: Array<() => void> = [];
  const errorListeners: Array<(error: unknown) => void> = [];

  const mock: MockClientSocket = {
    sent: [],
    mockBufferedAmount: initialBuffered,
    closedCode: undefined,
    terminated: false,
    get readyState(): number {
      return state;
    },
    get bufferedAmount(): number {
      return mock.mockBufferedAmount;
    },
    send(data: string): void {
      if (state !== WebSocket.OPEN) throw new Error('socket not open');
      mock.sent.push(data);
    },
    close(code?: number): void {
      if (state === WebSocket.CLOSED) return;
      state = WebSocket.CLOSED;
      mock.closedCode = code;
      for (const fn of [...closeListeners]) fn();
    },
    terminate(): void {
      if (state === WebSocket.CLOSED) return;
      state = WebSocket.CLOSED;
      mock.terminated = true;
      for (const fn of [...closeListeners]) fn();
    },
    onMessage(listener: (raw: string) => void): void {
      messageListeners.push(listener);
    },
    onClose(listener: () => void): void {
      closeListeners.push(listener);
    },
    onError(listener: (error: unknown) => void): void {
      errorListeners.push(listener);
    },
    receive(payload: unknown): void {
      mock.receiveRaw(JSON.stringify(payload));
    },
    receiveRaw(raw: string): void {
      for (const fn of [...messageListeners]) fn(raw);
    },
    disconnect(): void {
      if (state === WebSocket.CLOSED) return;
      state = WebSocket.CLOSED;
      for (const fn of [...closeListeners]) fn();
    },
  };
  return mock;
}

function parseSent(mock: MockClientSocket): ServerMessage[] {
  return mock.sent.map((raw) => ServerMessage.parse(JSON.parse(raw)));
}

function makeBar(openTime: number, close: number, durationMs = MINUTE_MS): Candle {
  return {
    openTime,
    closeTime: openTime + durationMs - 1,
    open: 100,
    high: Math.max(100, close),
    low: Math.min(100, close),
    close,
    volume: 10,
  };
}

interface WsHarness {
  readonly rootDir: string;
  readonly clock: ManualClock;
  readonly fixture: FixtureProvider;
  readonly streams: StreamManager;
  readonly hub: WsHub;
  readonly app: Awaited<ReturnType<typeof buildApp>>;
  readonly baseUrl: string;
  readonly wsOrigin: string;
  readonly cookieHeader: string;
  readonly sessionId: string;
  cleanup(): Promise<void>;
}

const activeHarnesses: WsHarness[] = [];

async function createWsHarness(options?: {
  readonly trustProxy?: boolean;
  readonly maxBufferedBytes?: number;
}): Promise<WsHarness> {
  const rootDir = mkdtempSync(join(tmpdir(), 'md-d11-ws-'));
  const dataDir = join(rootDir, 'data');
  const webRoot = join(rootDir, 'web');
  const clock = new ManualClock(DEFAULT_FIXTURE_START_MS);
  const logger = new RecordingLogger();
  const opened = openDataStore(dataFiles(dataDir).data, logger);
  if (!opened.ok) {
    throw new Error(`openDataStore failed: ${opened.error.kind}`);
  }

  const fixture = createFixtureProvider({ source: 'binance', natives: ['1m'], clock });
  const streams = createStreamManager({
    providers: [fixture],
    clock,
    logger,
    randomInt: () => 25,
  });
  const hub = createWsHub({
    marketBus: streams,
    streams,
    clock,
    logger,
    maxBufferedBytes: options?.maxBufferedBytes,
  });

  const config: ServerConfig = {
    dataDir,
    host: '127.0.0.1',
    port: 0,
    trustProxy: options?.trustProxy ?? false,
    webRoot,
    logLevel: 'info',
  };

  const app = await buildApp({
    config,
    clock,
    logger,
    auth: opened.store.auth,
    marketBus: streams,
    streams,
    ws: hub,
    onSessionRevoked: (id) => hub.closeSession(id),
  });

  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const parsedAddr = new URL(address);
  const wsOrigin = `http://${parsedAddr.host}`;

  // Complete first-run setup to mint a real authenticated session cookie.
  const setupRes = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: { host: parsedAddr.host, origin: wsOrigin },
    payload: { password: 'valid-password-123', confirmation: 'valid-password-123' },
  });
  expect(setupRes.statusCode).toBe(200);
  const sessionBody = setupRes.json() as { readonly id: string };
  const sessionCookie = setupRes.cookies.find((c) => c.name === SESSION_COOKIE);
  if (sessionCookie === undefined) {
    throw new Error('setup did not set session cookie');
  }

  const harness: WsHarness = {
    rootDir,
    clock,
    fixture,
    streams,
    hub,
    app,
    baseUrl: `ws://${parsedAddr.host}`,
    wsOrigin,
    cookieHeader: `${SESSION_COOKIE}=${sessionCookie.value}`,
    sessionId: sessionBody.id,
    async cleanup(): Promise<void> {
      hub.closeAll();
      streams.close();
      await app.close();
      opened.store.close();
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
  activeHarnesses.push(harness);
  return harness;
}

function openClientSocket(
  url: string,
  headers: Record<string, string>,
): Promise<
  | { readonly ok: true; readonly ws: WebSocket }
  | { readonly ok: false; readonly statusCode: number }
> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => resolve({ ok: true, ws }));
    ws.once('unexpected-response', (req, res) => {
      res.resume();
      req.destroy();
      resolve({ ok: false, statusCode: res.statusCode ?? 0 });
    });
    ws.once('error', (error) => {
      // `unexpected-response` resolves above; only reject genuine transport errors.
      if (!error.message.includes('Unexpected server response')) {
        reject(error);
      }
    });
  });
}

function nextWsMessage(ws: WebSocket): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const onMessage = (raw: Buffer | string) => {
      cleanup();
      try {
        resolve(ServerMessage.parse(JSON.parse(raw.toString())));
      } catch (error) {
        reject(error);
      }
    };
    const onClose = () => {
      cleanup();
      reject(new Error('socket closed before message'));
    };
    const cleanup = () => {
      ws.off('message', onMessage);
      ws.off('close', onClose);
    };
    ws.on('message', onMessage);
    ws.on('close', onClose);
  });
}

afterEach(async () => {
  vi.useRealTimers();
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop();
    if (h !== undefined) await h.cleanup();
  }
});

// MARK: 4 Hz coalescing with fake timers

describe('4 Hz latest-wins coalescing (fake timers)', () => {
  it('caps bar updates at 4 Hz with Vitest fake timers and delivers the latest value', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const clock = createSystemClock();

    const received: Array<{ readonly at: number; readonly event: BarEvent | SeriesResetEvent }> =
      [];
    const coalescer = new BarCoalescer(clock, (event) => {
      received.push({ at: clock.now(), event });
    });

    const market = { source: 'binance', symbol: 'BTCUSDT' } as const;
    const t0 = DEFAULT_FIXTURE_START_MS;

    // Push 100 bar updates over 1,000 ms (one every 10 ms).
    for (let i = 0; i < 100; i += 1) {
      coalescer.push({
        type: 'bar',
        market,
        timeframe: '1m',
        candle: makeBar(t0, 100 + i),
        final: false,
      });
      await vi.advanceTimersByTimeAsync(10);
    }

    // Over 1,000 ms (t=0..990), at most 4 updates should have been sent (at t=0, 250, 500, 750)
    // plus the final trailing flush at t=1000.
    const inFirstSecond = received.filter((r) => r.at < 1_700_000_000_000 + 1_000);
    expect(inFirstSecond.length).toBeLessThanOrEqual(4);
    expect(inFirstSecond.length).toBe(4);

    // Every pair of consecutive sends is spaced by at least COALESCE_INTERVAL_MS (250 ms).
    for (let i = 1; i < received.length; i += 1) {
      const curr = received[i];
      const prev = received[i - 1];
      expect(curr).toBeDefined();
      expect(prev).toBeDefined();
      if (curr !== undefined && prev !== undefined) {
        expect(curr.at - prev.at).toBeGreaterThanOrEqual(COALESCE_INTERVAL_MS);
      }
    }

    // Advance past the final trailing window and verify latest value (close = 199) won.
    await vi.advanceTimersByTimeAsync(COALESCE_INTERVAL_MS);
    const last = received.at(-1);
    expect(last?.event.type).toBe('bar');
    if (last?.event.type === 'bar') {
      expect(last.event.candle.close).toBe(199);
    }
    coalescer.cancel();
  });

  it('preserves rollover final bar and forwards series_reset immediately', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const clock = createSystemClock();
    const out: Array<BarEvent | SeriesResetEvent> = [];
    const coalescer = new BarCoalescer(clock, (event) => out.push(event));

    const market = { source: 'binance', symbol: 'BTCUSDT' } as const;
    const t0 = DEFAULT_FIXTURE_START_MS;

    // Leading edge bar at t=10_000.
    coalescer.push({
      type: 'bar',
      market,
      timeframe: '1m',
      candle: makeBar(t0, 101),
      final: false,
    });
    expect(out).toHaveLength(1);

    // Inside cooldown: t0 closes (final: true) and t0+1m opens (final: false) with multiple ticks.
    await vi.advanceTimersByTimeAsync(50);
    coalescer.push({ type: 'bar', market, timeframe: '1m', candle: makeBar(t0, 105), final: true });
    coalescer.push({
      type: 'bar',
      market,
      timeframe: '1m',
      candle: makeBar(t0 + MINUTE_MS, 106),
      final: false,
    });
    coalescer.push({
      type: 'bar',
      market,
      timeframe: '1m',
      candle: makeBar(t0 + MINUTE_MS, 112),
      final: false,
    });
    expect(out).toHaveLength(1);

    // At +250 ms: closed bar flushes first.
    await vi.advanceTimersByTimeAsync(200);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({
      type: 'bar',
      final: true,
      candle: { openTime: t0, close: 105 },
    });

    // At +500 ms: latest forming bar flushes next.
    await vi.advanceTimersByTimeAsync(250);
    expect(out).toHaveLength(3);
    expect(out[2]).toMatchObject({
      type: 'bar',
      final: false,
      candle: { openTime: t0 + MINUTE_MS, close: 112 },
    });

    // Pending bar is discarded when a series_reset arrives.
    coalescer.push({
      type: 'bar',
      market,
      timeframe: '1m',
      candle: makeBar(t0 + MINUTE_MS, 115),
      final: false,
    });
    coalescer.push({
      type: 'reset',
      market,
      timeframe: '1m',
      reason: 'upstream_gap',
      since: t0,
    });
    expect(out.at(-1)).toEqual({
      type: 'reset',
      market,
      timeframe: '1m',
      reason: 'upstream_gap',
      since: t0,
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(out).toHaveLength(4);
    coalescer.cancel();
  });

  it('caps quote updates at 4 Hz with latest-wins per market', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const clock = createSystemClock();
    const batches: Array<{
      readonly at: number;
      readonly quotes: ReadonlyArray<{ market: { symbol: string }; last?: number }>;
    }> = [];
    const coalescer = new QuoteCoalescer(clock, (quotes) => {
      batches.push({ at: clock.now(), quotes });
    });

    const btc = { source: 'binance', symbol: 'BTCUSDT' } as const;
    const eth = { source: 'binance', symbol: 'ETHUSDT' } as const;

    // Leading edge flush.
    coalescer.push({ market: btc, freshness: 'live', last: 50_000, time: 10_000 });
    expect(batches).toHaveLength(1);

    // Burst inside cooldown: 20 updates for BTC + 10 for ETH -> merged into one batch of 2 quotes.
    for (let i = 1; i <= 20; i += 1) {
      coalescer.push({ market: btc, freshness: 'live', last: 50_000 + i, time: 10_000 + i });
    }
    for (let i = 1; i <= 10; i += 1) {
      coalescer.push({ market: eth, freshness: 'live', last: 3_000 + i, time: 10_000 + i });
    }
    expect(batches).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(COALESCE_INTERVAL_MS);
    expect(batches).toHaveLength(2);
    const secondBatch = batches[1];
    expect(secondBatch?.quotes).toHaveLength(2);
    const bySymbol = Object.fromEntries(
      (secondBatch?.quotes ?? []).map((q) => [q.market.symbol, q.last]),
    );
    expect(bySymbol).toEqual({ BTCUSDT: 50_020, ETHUSDT: 3_010 });
    coalescer.cancel();
  });
});

// MARK: WsHub unit tests (1 MB slow client drop, MAX_SUBSCRIPTIONS, protocol errors, alerts)

describe('WsHub backpressure, limits, and multiplexing', () => {
  it('drops a slow client when buffered bytes exceed 1 MB and releases all leases', () => {
    const clock = new ManualClock(DEFAULT_FIXTURE_START_MS);
    const bus = new MemoryMarketBus();
    const hub = createWsHub({
      marketBus: bus,
      clock,
      logger: new RecordingLogger(),
    });

    const client = createMockClientSocket(0);
    hub.attach(client, 'sess-slow');

    client.receive({
      type: 'subscribe_bars',
      id: 'sub-1',
      market: { source: 'binance', symbol: 'BTCUSDT' },
      timeframe: '1m',
    });
    expect(hub.clientCount).toBe(1);
    expect(bus.barDemand()).toHaveLength(1);

    // Simulate the client falling behind past MAX_BUFFERED_BYTES (1 MiB).
    client.mockBufferedAmount = MAX_BUFFERED_BYTES + 1;
    bus.publish({
      type: 'bar',
      market: { source: 'binance', symbol: 'BTCUSDT' },
      timeframe: '1m',
      candle: makeBar(DEFAULT_FIXTURE_START_MS, 102),
      final: false,
    });

    expect(client.terminated).toBe(true);
    expect(hub.clientCount).toBe(0);
    expect(hub.subscriptionCount).toBe(0);
    expect(bus.barDemand()).toHaveLength(0);
  });

  it('sends a quote subscription the quotes already held as it opens', async () => {
    // The bus sends a quote when it changes; a daily rate (Frankfurter) changes once a day, so a
    // subscriber joining after it arrived must be sent the held quote, or it waits until tomorrow.
    const clock = new ManualClock(DEFAULT_FIXTURE_START_MS);
    const usdCop = { source: 'frankfurter', symbol: 'USD/COP' } as const;
    const pending = { source: 'frankfurter', symbol: 'USD/MXN' } as const;
    const refused = { source: 'kraken', symbol: 'NOPE' } as const;
    const hub = createWsHub({
      marketBus: new MemoryMarketBus(),
      quotes: {
        current: (markets) =>
          markets.map((market) => {
            if (market.symbol === 'USD/COP') {
              return { market, freshness: 'stale', last: 3_525.22, time: clock.now() } as const;
            }
            if (market.symbol === 'NOPE') {
              return {
                market,
                freshness: 'unsupported',
                note: 'Kraken does not list NOPE.',
              } as const;
            }
            return { market, freshness: 'unavailable' } as const;
          }),
      },
      clock,
      logger: new RecordingLogger(),
    });
    const client = createMockClientSocket(0);
    hub.attach(client, 'sess-held');
    client.receive({ type: 'subscribe_quotes', id: 'q-1', markets: [usdCop, pending, refused] });
    await clock.advance(COALESCE_INTERVAL_MS);

    const sent = client.sent
      .map((raw) => ServerMessage.parse(JSON.parse(raw)))
      .flatMap((message) =>
        message.type === 'quotes' && message.id === 'q-1' ? message.quotes : [],
      );
    expect(sent.map((quote) => [quote.market.symbol, quote.freshness, quote.last])).toEqual([
      ['USD/COP', 'stale', 3_525.22],
      ['NOPE', 'unsupported', undefined],
    ]);
  });

  it('drops a client whose next send pushes bufferedAmount above 1 MB', () => {
    const clock = new ManualClock(DEFAULT_FIXTURE_START_MS);
    const bus = new MemoryMarketBus();
    const hub = createWsHub({
      marketBus: bus,
      clock,
      logger: new RecordingLogger(),
    });

    const client = createMockClientSocket(MAX_BUFFERED_BYTES - 10);
    hub.attach(client, 'sess-edge');
    client.receive({ type: 'ping', nonce: 'check-edge' });

    expect(client.terminated).toBe(true);
    expect(client.sent).toHaveLength(0);
    expect(hub.clientCount).toBe(0);
  });

  it('enforces MAX_SUBSCRIPTIONS, allows replacing by id, reports protocol errors, and broadcasts alerts', () => {
    const clock = new ManualClock(DEFAULT_FIXTURE_START_MS);
    const fixture = createFixtureProvider({ source: 'binance', natives: ['1m'], clock });
    const streams = createStreamManager({
      providers: [fixture],
      clock,
      logger: new RecordingLogger(),
    });
    const hub = createWsHub({
      marketBus: streams,
      streams,
      clock,
      logger: new RecordingLogger(),
    });

    const client = createMockClientSocket();
    hub.attach(client, 'sess-1');

    // Invalid JSON -> invalid_request without id.
    client.receiveRaw('{not json');
    // Invalid schema with valid id -> invalid_request carrying id.
    client.receive({
      type: 'subscribe_bars',
      id: 'bad_req',
      market: { source: 'nope', symbol: 'X' },
    });
    // Unknown provider -> unknown_market.
    client.receive({
      type: 'subscribe_bars',
      id: 'bad_provider',
      market: { source: 'kraken', symbol: 'BTC/USD' },
      timeframe: '1m',
    });

    const errors = parseSent(client);
    expect(errors[0]).toMatchObject({ type: 'subscription_error', code: 'invalid_request' });
    expect('id' in (errors[0] ?? {})).toBe(false);
    expect(errors[1]).toMatchObject({
      type: 'subscription_error',
      id: 'bad_req',
      code: 'invalid_request',
    });
    expect(errors[2]).toMatchObject({
      type: 'subscription_error',
      id: 'bad_provider',
      code: 'unknown_market',
    });

    // Fill up to MAX_SUBSCRIPTIONS (256).
    for (let i = 0; i < MAX_SUBSCRIPTIONS; i += 1) {
      client.receive({
        type: 'subscribe_bars',
        id: `s_${i}`,
        market: { source: 'binance', symbol: 'BTCUSDT' },
        timeframe: '1m',
      });
    }
    expect(hub.subscriptionCount).toBe(MAX_SUBSCRIPTIONS);

    // Adding a 257th distinct id fails with too_many_subscriptions.
    client.receive({
      type: 'subscribe_bars',
      id: 's_overflow',
      market: { source: 'binance', symbol: 'BTCUSDT' },
      timeframe: '1m',
    });
    expect(parseSent(client).at(-1)).toMatchObject({
      type: 'subscription_error',
      id: 's_overflow',
      code: 'too_many_subscriptions',
    });

    // Replacing an existing id succeeds even at MAX_SUBSCRIPTIONS.
    client.receive({
      type: 'subscribe_bars',
      id: 's_0',
      market: { source: 'binance', symbol: 'BTCUSDT' },
      timeframe: '5m',
    });
    expect(hub.subscriptionCount).toBe(MAX_SUBSCRIPTIONS);

    // Broadcast alert reaches the client.
    const alertEvent: AlertEvent = {
      kind: 'price',
      id: 'ev_1',
      at: DEFAULT_FIXTURE_START_MS,
      origin: 'live',
      title: 'BTC alert',
      message: 'BTC crossed 100k',
      webhooks: [],
      alertId: 'al_1',
      market: { source: 'binance', symbol: 'BTCUSDT' },
      symbol: 'BTC',
      condition: { kind: 'crossing_up', level: 100_000 },
      observedPrice: 100_050,
      currency: 'usd',
    };
    hub.broadcastAlert(alertEvent);
    expect(parseSent(client).at(-1)).toEqual({ type: 'alert', event: alertEvent });

    client.disconnect();
    expect(hub.subscriptionCount).toBe(0);
    streams.close();
  });
});

// MARK: `/api/ws` Fastify integration tests

describe('GET /api/ws auth, Origin check, protocol version, and live streaming', () => {
  it('refuses a missing session, an expired session, and a missing or foreign Origin', async () => {
    const h = await createWsHarness();
    const url = `${h.baseUrl}${WS_PATH}?v=${WS_PROTOCOL_VERSION}`;

    // 1. Missing session cookie with valid Origin -> 401.
    const noCookie = await openClientSocket(url, { origin: h.wsOrigin });
    expect(noCookie.ok).toBe(false);
    if (!noCookie.ok) expect(noCookie.statusCode).toBe(401);

    // 2. Bogus session cookie with valid Origin -> 401.
    const badCookie = await openClientSocket(url, {
      origin: h.wsOrigin,
      cookie: `${SESSION_COOKIE}=not-a-real-session-token`,
    });
    expect(badCookie.ok).toBe(false);
    if (!badCookie.ok) expect(badCookie.statusCode).toBe(401);

    // 3. Missing Origin even with valid session cookie -> 403.
    const missingOrigin = await openClientSocket(url, { cookie: h.cookieHeader });
    expect(missingOrigin.ok).toBe(false);
    if (!missingOrigin.ok) expect(missingOrigin.statusCode).toBe(403);

    // 4. Foreign Origin even with valid session cookie -> 403.
    const foreignOrigin = await openClientSocket(url, {
      origin: 'http://evil.example',
      cookie: h.cookieHeader,
    });
    expect(foreignOrigin.ok).toBe(false);
    if (!foreignOrigin.ok) expect(foreignOrigin.statusCode).toBe(403);

    // 5. Valid session cookie + matching Origin -> upgrades cleanly!
    const valid = await openClientSocket(url, {
      origin: h.wsOrigin,
      cookie: h.cookieHeader,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      valid.ws.send(JSON.stringify({ type: 'ping', nonce: 'hello-1' }));
      const pong = await nextWsMessage(valid.ws);
      expect(pong).toEqual({
        type: 'pong',
        nonce: 'hello-1',
        serverTime: h.clock.now(),
      });
      const closed = new Promise<void>((resolve) => {
        valid.ws.once('close', () => resolve());
      });
      valid.ws.close();
      await closed;
    }

    // 6. Expired session cookie -> 401.
    await h.clock.advance(31 * 24 * 60 * 60 * 1_000);
    const expired = await openClientSocket(url, {
      origin: h.wsOrigin,
      cookie: h.cookieHeader,
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.statusCode).toBe(401);
  });

  it('closes with WS_CLOSE.versionMismatch (4426) on wrong protocol version', async () => {
    const h = await createWsHarness();
    const url = `${h.baseUrl}${WS_PATH}?v=${WS_PROTOCOL_VERSION + 1}`;
    const conn = await openClientSocket(url, {
      origin: h.wsOrigin,
      cookie: h.cookieHeader,
    });
    expect(conn.ok).toBe(true);
    if (!conn.ok) return;

    const closeCode = await new Promise<number>((resolve) => {
      conn.ws.once('close', (code) => resolve(code));
    });
    expect(closeCode).toBe(WS_CLOSE.versionMismatch);
  });

  it('closes with WS_CLOSE.unauthenticated (4401) when session is revoked and releases leases', async () => {
    const h = await createWsHarness();
    const url = `${h.baseUrl}${WS_PATH}?v=${WS_PROTOCOL_VERSION}`;
    const conn = await openClientSocket(url, {
      origin: h.wsOrigin,
      cookie: h.cookieHeader,
    });
    expect(conn.ok).toBe(true);
    if (!conn.ok) return;

    // Subscribe to bars so an upstream lease is held.
    conn.ws.send(
      JSON.stringify({
        type: 'subscribe_bars',
        id: 'chart-1',
        market: { source: 'binance', symbol: 'BTCUSDT' },
        timeframe: '1m',
      }),
    );
    conn.ws.send(JSON.stringify({ type: 'ping', nonce: 'sync' }));
    await nextWsMessage(conn.ws);
    expect(h.fixture.stream.subscribers).toBe(1);

    const closedPromise = new Promise<number>((resolve) => {
      conn.ws.once('close', (code) => resolve(code));
    });

    // Logout triggers `onSessionRevoked(sessionId)` -> `hub.closeSession(sessionId)`.
    const logoutRes = await h.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: {
        host: new URL(h.wsOrigin).host,
        origin: h.wsOrigin,
        cookie: h.cookieHeader,
      },
    });
    expect(logoutRes.statusCode).toBe(204);

    expect(await closedPromise).toBe(WS_CLOSE.unauthenticated);
    expect(h.fixture.stream.subscribers).toBe(0);
  });

  it('multiplexes live bars folded across 3 timeframes and live quotes over one browser socket', async () => {
    const h = await createWsHarness();
    const url = `${h.baseUrl}${WS_PATH}?v=${WS_PROTOCOL_VERSION}`;
    const conn = await openClientSocket(url, {
      origin: h.wsOrigin,
      cookie: h.cookieHeader,
    });
    expect(conn.ok).toBe(true);
    if (!conn.ok) return;

    const received: ServerMessage[] = [];
    conn.ws.on('message', (raw) => {
      received.push(ServerMessage.parse(JSON.parse(raw.toString())));
    });

    const market = { source: 'binance', symbol: 'BTCUSDT' } as const;
    conn.ws.send(JSON.stringify({ type: 'subscribe_bars', id: 'tf-1m', market, timeframe: '1m' }));
    conn.ws.send(JSON.stringify({ type: 'subscribe_bars', id: 'tf-5m', market, timeframe: '5m' }));
    conn.ws.send(
      JSON.stringify({ type: 'subscribe_bars', id: 'tf-15m', market, timeframe: '15m' }),
    );
    conn.ws.send(JSON.stringify({ type: 'subscribe_quotes', id: 'wl-1', markets: [market] }));
    conn.ws.send(JSON.stringify({ type: 'ping', nonce: 'ready' }));

    await vi.waitFor(() => {
      expect(received.some((m) => m.type === 'pong' && m.nonce === 'ready')).toBe(true);
    });

    // Push a 1m kline and a quote tick on the fixture stream.
    const t0 = DEFAULT_FIXTURE_START_MS;
    h.fixture.push({
      symbol: 'BTCUSDT',
      base: '1m',
      candle: makeBar(t0, 123.5),
    });
    h.fixture.pushQuote({
      symbol: 'BTCUSDT',
      quote: { price: 123.5, referencePrice: 120, time: t0 + 1_000 },
    });

    await vi.waitFor(() => {
      const barIds = new Set(received.filter((m) => m.type === 'bar').map((m) => m.id));
      const hasQuotes = received.some((m) => m.type === 'quotes' && m.id === 'wl-1');
      expect(barIds.size).toBe(3);
      expect(hasQuotes).toBe(true);
    });

    // Unsubscribe all and verify upstream topics close.
    for (const id of ['tf-1m', 'tf-5m', 'tf-15m', 'wl-1']) {
      conn.ws.send(JSON.stringify({ type: 'unsubscribe', id }));
    }
    conn.ws.send(JSON.stringify({ type: 'ping', nonce: 'done' }));
    await vi.waitFor(() => {
      expect(received.some((m) => m.type === 'pong' && m.nonce === 'done')).toBe(true);
    });
    expect(h.fixture.stream.subscribers).toBe(0);
    const closed = new Promise<void>((resolve) => {
      conn.ws.once('close', () => resolve());
    });
    conn.ws.close();
    await closed;
  });
});
