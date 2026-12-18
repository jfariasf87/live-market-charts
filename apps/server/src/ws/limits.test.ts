// S4 and S7 on the personal server: proxy trust limited to its hops (a forged forwarded host from
// an untrusted hop is ignored), and the socket's bounds: frame size, sockets per address and in
// all, the inbound message rate, live charts and quoted markets per socket, and the close of a
// socket when its session expires (or not, while the session slides on).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_COOKIE } from '@md/protocol/auth';
import { WS_CLOSE, WS_PATH, WS_PROTOCOL_VERSION } from '@md/protocol/ws';
import { createFixtureProvider, DEFAULT_FIXTURE_START_MS } from '@md/providers/fixture';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { SESSION_REFRESH_THRESHOLD_MS, SESSION_TTL_MS } from '../auth/session.ts';
import { setupCodeIn } from '../auth/testing.ts';
import { loadConfig, type ServerConfig } from '../config.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../contracts/testing/market-bus.ts';
import { dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { forwardedValue, type ProxyTrust, trustedHops } from '../http/security.ts';
import { createStreamManager } from '../market/stream/index.ts';
import {
  CLOSE_POLICY_VIOLATION,
  CLOSE_TRY_AGAIN_LATER,
  type ClientSocket,
  createWsHub,
  DEFAULT_WS_LIMITS,
  type WsLimits,
} from './hub.ts';
import { DEFAULT_WS_MAX_PAYLOAD } from './routes.ts';

const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;

/** A browser socket in memory: what it was sent, how it was closed, and messages it sends. */
function memorySocket() {
  const frames: string[] = [];
  let onMessage: (raw: string) => void = () => {};
  let closedWith: number | undefined;
  const socket: ClientSocket = {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    send: (data) => frames.push(data),
    close: (code) => {
      closedWith = code;
    },
    terminate: () => {},
    onMessage: (listener) => {
      onMessage = listener;
    },
    onClose: () => {},
    onError: () => {},
  };
  return Object.assign(socket, {
    sent: () => frames.map((frame) => JSON.parse(frame) as { type: string }),
    closedWith: () => closedWith,
    receive: (message: object) => onMessage(JSON.stringify(message)),
  });
}
const DAY = 86_400_000;

interface Harness {
  readonly app: FastifyInstance;
  readonly clock: ManualClock;
  readonly host: string;
  readonly cookie: string;
  open(headers?: Record<string, string>): Promise<{
    readonly ws: WebSocket;
    readonly closed: Promise<number>;
    readonly received: unknown[];
  }>;
  stop(): Promise<void>;
}

const running: Harness[] = [];
afterEach(async () => {
  for (const harness of running.splice(0)) await harness.stop();
});

async function personal(
  options: { trustProxy?: ProxyTrust; limits?: Partial<WsLimits> } = {},
): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'md-s7-'));
  const clock = new ManualClock(DEFAULT_FIXTURE_START_MS);
  const logger = new RecordingLogger();
  const opened = openDataStore(dataFiles(join(root, 'data')).data, logger);
  if (!opened.ok) throw new Error(opened.error.kind);
  const fixture = createFixtureProvider({ source: 'binance', natives: ['1m'], clock });
  const streams = createStreamManager({ providers: [fixture], clock, logger, randomInt: () => 25 });
  const hub = createWsHub({ marketBus: streams, streams, clock, logger, limits: options.limits });
  const config: ServerConfig = {
    dataDir: join(root, 'data'),
    host: '127.0.0.1',
    port: 0,
    trustProxy: options.trustProxy ?? false,
    webRoot: join(root, 'web'),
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
  const host = new URL(address).host;
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: { host, origin: `http://${host}` },
    payload: {
      password: 'valid-password-123',
      confirmation: 'valid-password-123',
      // Asked for behind a trusted proxy.
      code: setupCodeIn(logger),
    },
  });
  const session = setup.cookies.find((cookie) => cookie.name === SESSION_COOKIE);
  if (session === undefined) throw new Error('no session');
  const cookie = `${SESSION_COOKIE}=${session.value}`;
  const harness: Harness = {
    app,
    clock,
    host,
    cookie,
    open: (headers = {}) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://${host}${WS_PATH}?v=${WS_PROTOCOL_VERSION}`, {
          headers: { origin: `http://${host}`, cookie, ...headers },
        });
        const received: unknown[] = [];
        const closed = new Promise<number>((done) => ws.once('close', (code) => done(code)));
        ws.on('message', (raw) => received.push(JSON.parse(String(raw))));
        ws.once('unexpected-response', (_request, response) =>
          reject(new Error(`upgrade answered ${response.statusCode}`)),
        );
        ws.once('error', reject);
        ws.once('open', () => resolve({ ws, closed, received }));
      }),
    async stop() {
      hub.closeAll();
      streams.close();
      await app.close();
      opened.store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
  running.push(harness);
  return harness;
}

describe('S4: proxy trust', () => {
  it('counts trusted hops and reads only the entry the farthest of them wrote', () => {
    expect([false, true, 0, 1, 2, 99, Number.NaN].map((trust) => trustedHops(trust))).toEqual([
      0, 1, 0, 1, 2, 16, 0,
    ]);
    expect(forwardedValue('evil.example, real.example', true)).toBe('real.example');
    expect(forwardedValue('evil.example, cdn.example, real.example', 2)).toBe('cdn.example');
    expect(forwardedValue('only.example', 2)).toBe('only.example');
    expect(forwardedValue(['evil.example', 'real.example'], 1)).toBe('real.example');
    expect(forwardedValue('real.example', false)).toBeUndefined();
    expect(forwardedValue(' , ', true)).toBeUndefined();
    expect(forwardedValue(undefined, true)).toBeUndefined();
  });

  it('ignores a forwarded host a client put left of the trusted hop', async () => {
    const h = await personal({ trustProxy: true });
    const logout = (headers: Record<string, string>) =>
      h.app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { host: h.host, cookie: h.cookie, ...headers },
      });
    const forged = await logout({
      origin: 'https://attacker.invalid',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'attacker.invalid, market.tailnet.ts.net',
    });
    expect(forged.statusCode).toBe(403);
    const honest = await logout({
      origin: 'https://market.tailnet.ts.net',
      'x-forwarded-proto': 'http, https',
      'x-forwarded-host': 'attacker.invalid, market.tailnet.ts.net',
    });
    expect(honest.statusCode).toBe(204);
  });

  it('takes a hop count from MD_TRUST_PROXY, and true and false as before', () => {
    const read = (value: string) => {
      const loaded = loadConfig({ MD_TRUST_PROXY: value }, tmpdir());
      return loaded.ok ? loaded.config.trustProxy : 'refused';
    };
    expect(['true', 'yes', '1', 'false', '0', '', '2', '16', '17', 'some'].map(read)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      2,
      16,
      'refused',
      'refused',
    ]);
  });
});

describe('S7: socket bounds', () => {
  it('takes a frame of 256 KiB on the personal socket and closes one a byte larger', async () => {
    expect(DEFAULT_WS_MAX_PAYLOAD).toBe(262_144);
    /** A ping frame of exactly `bytes` (its nonce too long to be valid, so it is answered). */
    const frame = (bytes: number) => `{"type":"ping","nonce":"${'x'.repeat(bytes - 26)}"}`;
    expect(frame(262_144)).toHaveLength(262_144);
    const h = await personal();
    const taken = await h.open();
    taken.ws.send(frame(262_144));
    await vi.waitFor(() =>
      expect(taken.received).toContainEqual(
        expect.objectContaining({ type: 'subscription_error', code: 'invalid_request' }),
      ),
    );
    const refused = await h.open();
    refused.ws.send(frame(262_145));
    // The server closes with 1009; a client still sending that much may see the connection cut.
    expect([1006, 1009]).toContain(await refused.closed);
    expect(refused.received).toEqual([]);
  });

  it('takes the largest valid message under the default payload limit', async () => {
    const h = await personal();
    const { ws, received } = await h.open();
    const markets = Array.from({ length: 500 }, (_, index) => ({
      source: 'binance',
      symbol: `${index}`.padEnd(200, 'X'),
    }));
    const message = JSON.stringify({ type: 'subscribe_quotes', id: 'w'.repeat(64), markets });
    expect(message.length).toBeGreaterThan(100_000);
    ws.send(message);
    ws.send(JSON.stringify({ type: 'ping', nonce: 'after' }));
    await vi.waitFor(() =>
      expect(received.some((m) => (m as { type: string }).type === 'pong')).toBe(true),
    );
  });

  it('refuses a socket over the per-address and total limits', async () => {
    const h = await personal({ limits: { maxSocketsPerAddress: 2, maxSockets: 3 } });
    await h.open();
    await h.open();
    await expect(h.open()).rejects.toThrow('upgrade answered 429');
    const other = await personal({
      trustProxy: true,
      limits: { maxSocketsPerAddress: 2, maxSockets: 2 },
    });
    await other.open({ 'x-forwarded-for': '10.0.0.1' });
    await other.open({ 'x-forwarded-for': '10.0.0.2' });
    await expect(other.open({ 'x-forwarded-for': '10.0.0.3' })).rejects.toThrow(
      'upgrade answered 429',
    );
  });

  it('counts sockets by the address the trusted hop saw, not one a client wrote before it', async () => {
    const h = await personal({ trustProxy: true, limits: { maxSocketsPerAddress: 2 } });
    await h.open({ 'x-forwarded-for': '10.9.9.1, 10.0.0.1' });
    await h.open({ 'x-forwarded-for': '10.9.9.2, 10.0.0.1' });
    await expect(h.open({ 'x-forwarded-for': '10.9.9.3, 10.0.0.1' })).rejects.toThrow(
      'upgrade answered 429',
    );
  });

  it('closes a socket the hub is handed over its limits, and keeps its counts', () => {
    const clock = new ManualClock(0);
    const hub = createWsHub({
      marketBus: new MemoryMarketBus(),
      clock,
      logger: new RecordingLogger(),
      limits: { maxSocketsPerAddress: 1, maxSockets: 2 },
    });
    const opened = (address: string) => {
      const socket = memorySocket();
      return { socket, accepted: hub.connect(socket, { key: address, address }) };
    };
    expect(opened('a').accepted).toBe(true);
    const second = opened('a');
    expect(second.accepted).toBe(false);
    expect(second.socket.closedWith()).toBe(CLOSE_TRY_AGAIN_LATER);
    expect(opened('b').accepted).toBe(true);
    expect(opened('c').accepted).toBe(false);
    expect(hub.clientCount).toBe(2);
    expect(hub.admits('a')).toBe(false);
  });

  it('hands an extension its own messages and lets it keep a socket to some of the rest', () => {
    const clock = new ManualClock(0);
    const handled: unknown[] = [];
    const hub = createWsHub({
      marketBus: new MemoryMarketBus(),
      clock,
      logger: new RecordingLogger(),
      extension: {
        handle: (client, message) => {
          if ((message as { type?: string }).type !== 'hello') return false;
          handled.push(message);
          client.sendRaw('{"type":"pong","nonce":"hello","serverTime":0}');
          return true;
        },
        allows: (_client, type) => type === 'ping',
        closed: () => {},
      },
    });
    const socket = memorySocket();
    hub.connect(socket, { key: 'k', address: 'a' });
    socket.receive({ type: 'hello' });
    socket.receive({ type: 'subscribe_bars', id: 'b1', market: BTC, timeframe: '1m' });
    socket.receive({ type: 'ping', nonce: 'n1' });
    expect(handled).toEqual([{ type: 'hello' }]);
    expect(socket.sent().map((message) => message.type)).toEqual([
      'pong',
      'subscription_error',
      'pong',
    ]);
    expect(socket.sent()[1]).toMatchObject({ id: 'b1', code: 'invalid_request' });
    expect(hub.subscriptionCount).toBe(0);
  });

  it('keeps the personal defaults roomy: every tab of one person and a whole layout at once', () => {
    expect(DEFAULT_WS_LIMITS).toEqual({
      maxSockets: 1_024,
      maxSocketsPerAddress: 64,
      messageBurst: 512,
      messagesPerSecond: 64,
      maxBarSubscriptions: 256,
      maxQuoteMarkets: 128_000,
    });
  });

  it('closes a socket that sends faster than its rate, and refills it over time', async () => {
    const clock = new ManualClock(0);
    const hub = createWsHub({
      marketBus: new MemoryMarketBus(),
      clock,
      logger: new RecordingLogger(),
      limits: { messageBurst: 3, messagesPerSecond: 2 },
    });
    const sent: string[] = [];
    let onMessage: (raw: string) => void = () => {};
    let closedWith: number | undefined;
    const socket: ClientSocket = {
      readyState: WebSocket.OPEN,
      bufferedAmount: 0,
      send: (data) => sent.push(data),
      close: (code) => {
        closedWith = code;
      },
      terminate: () => {},
      onMessage: (listener) => {
        onMessage = listener;
      },
      onClose: () => {},
      onError: () => {},
    };
    hub.connect(socket, { key: 's', address: 'a' });
    const ping = () => onMessage(JSON.stringify({ type: 'ping', nonce: 'n' }));
    ping();
    ping();
    ping();
    await clock.advance(500);
    ping();
    expect(closedWith).toBeUndefined();
    ping();
    expect(closedWith).toBe(CLOSE_POLICY_VIOLATION);
    expect(sent).toHaveLength(4);
    expect(hub.clientCount).toBe(0);
  });

  it('holds at most its live charts and quoted markets on one socket', () => {
    const clock = new ManualClock(0);
    const bus = new MemoryMarketBus();
    const hub = createWsHub({
      marketBus: bus,
      clock,
      logger: new RecordingLogger(),
      limits: { maxBarSubscriptions: 1, maxQuoteMarkets: 2 },
    });
    const sent: string[] = [];
    let onMessage: (raw: string) => void = () => {};
    hub.connect(
      {
        readyState: WebSocket.OPEN,
        bufferedAmount: 0,
        send: (data) => sent.push(data),
        close: () => {},
        terminate: () => {},
        onMessage: (listener) => {
          onMessage = listener;
        },
        onClose: () => {},
        onError: () => {},
      },
      { key: 's', address: 'a' },
    );
    const send = (message: object) => onMessage(JSON.stringify(message));
    send({ type: 'subscribe_bars', id: 'b1', market: BTC, timeframe: '1m' });
    send({ type: 'subscribe_bars', id: 'b2', market: BTC, timeframe: '5m' });
    send({ type: 'subscribe_bars', id: 'b1', market: BTC, timeframe: '15m' });
    send({ type: 'subscribe_quotes', id: 'q1', markets: [BTC] });
    send({
      type: 'subscribe_quotes',
      id: 'q2',
      markets: [BTC, { source: 'binance', symbol: 'ETHUSDT' }],
    });
    send({
      type: 'subscribe_quotes',
      id: 'q1',
      markets: [{ source: 'binance', symbol: 'ETHUSDT' }, BTC],
    });
    const errors = sent
      .map((raw) => JSON.parse(raw) as { type: string; id?: string; code?: string })
      .filter((message) => message.type === 'subscription_error')
      .map((message) => `${message.id}:${message.code}`);
    expect(errors).toEqual(['b2:too_many_subscriptions', 'q2:too_many_subscriptions']);
    expect(bus.barDemand()).toEqual([{ market: BTC, timeframe: '15m' }]);
    expect(hub.subscriptionCount).toBe(2);
  });

  it('closes a socket when its session expires', async () => {
    const h = await personal();
    const { closed } = await h.open();
    let code: number | undefined;
    void closed.then((value) => {
      code = value;
    });
    await h.clock.advance(SESSION_TTL_MS - 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(code).toBeUndefined();
    await h.clock.advance(1);
    expect(await closed).toBe(WS_CLOSE.unauthenticated);
  });

  it('keeps a socket open past its first expiry while its session slides on', async () => {
    const h = await personal();
    const { closed } = await h.open();
    let code: number | undefined;
    void closed.then((value) => {
      code = value;
    });
    // Past half its life, a request slides the session thirty days on.
    await h.clock.advance(SESSION_TTL_MS - SESSION_REFRESH_THRESHOLD_MS + DAY);
    const slid = await h.app.inject({
      method: 'GET',
      url: '/api/auth/sessions',
      headers: { host: h.host, cookie: h.cookie },
    });
    expect(slid.statusCode).toBe(200);
    await h.clock.advance(SESSION_REFRESH_THRESHOLD_MS);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(code).toBeUndefined();
    await h.clock.advance(SESSION_TTL_MS);
    expect(await closed).toBe(WS_CLOSE.unauthenticated);
  });
});
