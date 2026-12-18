// Ported from DegenView src/service/webhook/delivery.rs (GPL-3.0-only).
// Tests for webhook delivery (claims, races, templates, redaction, JSON vs text, 10 s timeout,
// no redirects, retries on network error and 5xx, none on 4xx, test send) and HTTP routes,
// using an in-process HTTP receiver, injected clock and no external network.
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AlertDelivery, AlertEvent } from '@md/protocol/alert';
import { SESSION_COOKIE } from '@md/protocol/auth';
import type { EpochMs } from '@md/protocol/base';
import { Problem } from '@md/protocol/errors';
import {
  WebhookDelivery,
  WebhookDeliveryPage,
  WebhookEndpoint,
  WebhookEndpointList,
} from '@md/protocol/webhook';
import { describe, expect, it } from 'vitest';
import { createAlertSink } from '../alerts/events/index.ts';
import { generateSessionToken, SESSION_TTL_MS } from '../auth/session.ts';
import type { ServerConfig } from '../config.ts';
import { MemoryAlertEventRepository } from '../contracts/testing/alert-events.ts';
import { MemoryAuthRepository } from '../contracts/testing/auth.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { MemoryAlertRepository } from '../contracts/testing/documents.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryWebhookRepository } from '../contracts/testing/webhooks.ts';
import { openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { createOutboundSend } from '../outbound/index.ts';
import { SecretVault } from '../secrets/index.ts';
import { isRetryableOutcome } from './delivery.ts';
import {
  createHttpWebhookTransport,
  createWebhookRoutes,
  createWebhookService,
  WEBHOOK_TIMEOUT_MS,
  type WebhookTransport,
  type WebhookTransportRequest,
  type WebhookTransportResponse,
} from './index.ts';

const T0: EpochMs = 1_700_000_000_000;
const TEST_KEY = new Uint8Array(32).fill(7);
/** Reaches the receivers here, which are on this computer. */
const LOCAL = createOutboundSend({ allowed: ['127.0.0.1'] });

interface RecordedHttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

/** In-process loopback HTTP receiver; never leaves 127.0.0.1. */
async function startReceiver(
  handler: (
    req: RecordedHttpRequest,
    res: ServerResponse,
    raw: IncomingMessage,
  ) => void | Promise<void>,
): Promise<{
  readonly url: string;
  readonly requests: RecordedHttpRequest[];
  close(): Promise<void>;
}> {
  const requests: RecordedHttpRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const recorded: RecordedHttpRequest = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(recorded);
      void handler(recorded, res, req);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/hook`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function makePriceEvent(overrides?: Partial<Extract<AlertEvent, { kind: 'price' }>>): AlertEvent {
  return {
    kind: 'price',
    id: 'evt-1',
    at: T0,
    origin: 'live',
    title: 'BTC price alert',
    message: 'BTC alert: 70500',
    webhooks: [{ endpointId: 'webhook-1', state: 'pending' }],
    alertId: 'pa-1',
    market: { source: 'binance', symbol: 'BTCUSDT' },
    symbol: 'BTC',
    condition: { kind: 'crossing_up', level: 70_000 },
    observedPrice: 70_500,
    currency: 'usd',
    candle: {
      openTime: T0 - 60_000,
      open: 69_900,
      high: 70_600,
      low: 69_800,
      close: 70_500,
      volume: 42.5,
      timeframe: '1m',
    },
    ...overrides,
  };
}

function makePineEvent(overrides?: Partial<Extract<AlertEvent, { kind: 'pine' }>>): AlertEvent {
  return {
    kind: 'pine',
    id: 'evt-pine-1',
    at: T0,
    origin: 'live',
    title: 'RSI Cross · BTCUSDT · 1h',
    message: 'RSI crossed 70',
    webhooks: [{ endpointId: 'webhook-1', state: 'pending' }],
    alertId: 'pine-1',
    market: { source: 'binance', symbol: 'BTCUSDT' },
    timeframe: '1h',
    scriptName: 'RSI Cross',
    barTime: T0 - 3_600_000,
    ...overrides,
  };
}

function createScriptedTransport(answers: readonly WebhookTransportResponse[]): {
  readonly transport: WebhookTransport;
  readonly requests: WebhookTransportRequest[];
} {
  const requests: WebhookTransportRequest[] = [];
  const queue = [...answers];
  return {
    requests,
    transport: {
      async send(request) {
        requests.push(request);
        return queue.shift() ?? { kind: 'response', statusCode: 200 };
      },
    },
  };
}

async function signedInWebhookApp(
  clock: ManualClock,
  transport: WebhookTransport,
  vault = new SecretVault(TEST_KEY),
) {
  const auth = new MemoryAuthRepository();
  const { token, tokenHash } = generateSessionToken();
  auth.insertSession({
    tokenHash,
    createdAt: T0,
    lastSeenAt: T0,
    expiresAt: T0 + SESSION_TTL_MS,
  });
  const alerts = new MemoryAlertRepository();
  const alertEvents = new MemoryAlertEventRepository(alerts);
  const webhooks = new MemoryWebhookRepository();
  const logger = new RecordingLogger();
  const service = createWebhookService({
    webhooks,
    alertEvents,
    vault,
    clock,
    logger,
    transport,
  });
  const config: ServerConfig = {
    dataDir: '.',
    host: '127.0.0.1',
    port: 8080,
    trustProxy: false,
    webRoot: '.',
    logLevel: 'info',
  };
  const app = await buildApp({
    config,
    clock,
    logger,
    auth,
    vault,
    webhooks,
    webhookService: service,
    extraModules: [createWebhookRoutes(service)],
  });
  const origin = { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' };
  return {
    app,
    webhooks,
    alertEvents,
    service,
    logger,
    vault,
    origin,
    headers: { ...origin, cookie: `${SESSION_COOKIE}=${token}` },
    close: () => app.close(),
  };
}

describe('webhook delivery (in-process HTTP receiver)', () => {
  it('delivers exact JSON and plain text bodies according to isJson and payload sniffing', async () => {
    const receiver = await startReceiver((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    try {
      const clock = new ManualClock(T0);
      const logger = new RecordingLogger();
      const alerts = new MemoryAlertRepository();
      const alertEvents = new MemoryAlertEventRepository(alerts);
      const webhooks = new MemoryWebhookRepository();
      const vault = new SecretVault(TEST_KEY);

      const jsonHook = webhooks.insert({
        name: 'JSON Hook',
        url: receiver.url,
        method: 'POST',
        headers: [
          { name: 'X-Trace', value: 'abc' },
          { name: '', value: '' },
        ],
        bodyTemplate:
          '{"ticker":"{{ticker}}","exchange":"{{exchange}}","close":"{{close}}","msg":"{{message}}"}',
        isJson: true,
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
      });
      const textHook = webhooks.insert({
        name: 'Text Hook',
        url: receiver.url,
        method: 'PUT',
        headers: [],
        isJson: false,
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
      });
      if (!jsonHook.ok || !textHook.ok) throw new Error('insert failed');

      const service = createWebhookService({
        webhooks,
        alertEvents,
        vault,
        clock,
        logger,
        transport: createHttpWebhookTransport({ clock, send: LOCAL }),
      });

      const event = makePriceEvent({
        message: 'Price "quoted"\nline2',
        webhooks: [
          { endpointId: jsonHook.value.id, state: 'pending' },
          { endpointId: textHook.value.id, state: 'pending' },
        ],
      });
      await service.channel.deliver(event, {
        push: false,
        webhookIds: [jsonHook.value.id, textHook.value.id],
      });

      expect(receiver.requests).toHaveLength(2);
      const postReq = receiver.requests.find((r) => r.method === 'POST');
      const putReq = receiver.requests.find((r) => r.method === 'PUT');
      expect(postReq?.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(postReq?.headers['x-trace']).toBe('abc');
      expect(JSON.parse(postReq?.body ?? '')).toEqual({
        ticker: 'BTCUSDT',
        exchange: 'Binance',
        close: '70500',
        msg: 'Price "quoted"\nline2',
      });

      expect(putReq?.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(putReq?.body).toBe('Price "quoted"\nline2');
    } finally {
      await receiver.close();
    }
  });

  it('sniffs JSON content-type when isJson is false and the rendered body is a JSON object', async () => {
    const receiver = await startReceiver((_req, res) => {
      res.writeHead(200);
      res.end();
    });
    try {
      const clock = new ManualClock(T0);
      const alerts = new MemoryAlertRepository();
      const alertEvents = new MemoryAlertEventRepository(alerts);
      const webhooks = new MemoryWebhookRepository();
      const hook = webhooks.insert({
        name: 'Auto JSON',
        url: receiver.url,
        method: 'POST',
        headers: [],
        isJson: false,
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
      });
      if (!hook.ok) throw new Error('insert failed');

      const service = createWebhookService({
        webhooks,
        alertEvents,
        clock,
        logger: new RecordingLogger(),
        transport: createHttpWebhookTransport({ clock, send: LOCAL }),
      });

      await service.channel.deliver(
        makePriceEvent({
          message: '{"action":"buy"}',
          webhooks: [{ endpointId: hook.value.id, state: 'pending' }],
        }),
        { push: false, webhookIds: [hook.value.id] },
      );

      expect(receiver.requests[0]?.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(receiver.requests[0]?.body).toBe('{"action":"buy"}');
    } finally {
      await receiver.close();
    }
  });

  it('the_real_transport_does_not_follow_redirects', async () => {
    let targetHit = false;
    const target = await startReceiver((_req, res) => {
      targetHit = true;
      res.writeHead(200);
      res.end();
    });
    const redirector = await startReceiver((_req, res) => {
      res.writeHead(302, { Location: target.url });
      res.end();
    });
    try {
      const clock = new ManualClock(T0);
      const alerts = new MemoryAlertRepository();
      const alertEvents = new MemoryAlertEventRepository(alerts);
      const webhooks = new MemoryWebhookRepository();
      const hook = webhooks.insert({
        name: 'Redirector',
        url: redirector.url,
        method: 'POST',
        headers: [],
        isJson: false,
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
      });
      if (!hook.ok) throw new Error('insert failed');

      const service = createWebhookService({
        webhooks,
        alertEvents,
        clock,
        logger: new RecordingLogger(),
        transport: createHttpWebhookTransport({ clock, send: LOCAL }),
      });

      await service.channel.deliver(makePriceEvent(), {
        push: false,
        webhookIds: [hook.value.id],
      });

      expect(targetHit).toBe(false);
      expect(redirector.requests).toHaveLength(1);
      const deliveries = webhooks.deliveries(hook.value.id, { limit: 10 }).items;
      expect(deliveries[0]).toMatchObject({
        state: 'failed',
        error: 'http_failure',
        statusCode: 302,
      });
    } finally {
      await redirector.close();
      await target.close();
    }
  });

  it('the_real_transport_times_out_a_silent_server after 10 s using injected clock', async () => {
    const silent = await startReceiver((_req, _res) => {
      // Intentionally never responds.
    });
    try {
      const clock = new ManualClock(T0);
      const alerts = new MemoryAlertRepository();
      const alertEvents = new MemoryAlertEventRepository(alerts);
      const webhooks = new MemoryWebhookRepository();
      const hook = webhooks.insert({
        name: 'Silent',
        url: silent.url,
        method: 'POST',
        headers: [],
        isJson: false,
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
      });
      if (!hook.ok) throw new Error('insert failed');

      const service = createWebhookService({
        webhooks,
        alertEvents,
        clock,
        logger: new RecordingLogger(),
        transport: createHttpWebhookTransport({ clock, send: LOCAL }),
      });

      const promise = service.channel.deliver(makePriceEvent(), {
        push: false,
        webhookIds: [hook.value.id],
      });

      // Just before 10 s: still waiting, not yet failed.
      expect(WEBHOOK_TIMEOUT_MS).toBe(10_000);
      await clock.advance(9_999);
      expect(webhooks.deliveries(hook.value.id, { limit: 10 }).items[0]?.state).toBe('pending');

      // At 10 s: aborted and recorded as timeout (not retried).
      await clock.advance(1);
      await promise;

      const deliveries = webhooks.deliveries(hook.value.id, { limit: 10 }).items;
      expect(deliveries[0]).toMatchObject({
        state: 'failed',
        error: 'timeout',
        durationMs: 10_000,
      });
      expect(deliveries[0]?.statusCode).toBeUndefined();

      // Direct transport check so misclassifying timeout as network_failure fails immediately.
      const directTransport = createHttpWebhookTransport({ clock, send: LOCAL });
      const directPromise = directTransport.send({
        method: 'POST',
        url: silent.url,
        headers: [],
        body: 'ping',
        contentType: 'text/plain; charset=utf-8',
        timeoutMs: 10_000,
      });
      await clock.advance(10_000);
      expect(await directPromise).toEqual({ kind: 'timeout' });
    } finally {
      await silent.close();
    }
  });

  it('substitutes secrets into URL and headers and redacts them from every log line', async () => {
    const receiver = await startReceiver((_req, res) => {
      res.writeHead(200);
      res.end();
    });
    try {
      const clock = new ManualClock(T0);
      const logger = new RecordingLogger();
      const alerts = new MemoryAlertRepository();
      const alertEvents = new MemoryAlertEventRepository(alerts);
      const webhooks = new MemoryWebhookRepository();
      const vault = new SecretVault(TEST_KEY);
      const secret = 'top-secret a&b';

      const hook = webhooks.insert({
        name: 'Secret Hook',
        url: `${receiver.url}?token={{secret}}`,
        method: 'POST',
        headers: [{ name: 'Authorization', value: 'Bearer {{secret}}' }],
        bodyTemplate: 'Alert {{ticker}} on {{exchange}} ({{interval}}): {{message}}',
        isJson: false,
        enabled: true,
        secret: vault.seal(secret),
        createdAt: T0,
        updatedAt: T0,
      });
      if (!hook.ok) throw new Error('insert failed');

      const service = createWebhookService({
        webhooks,
        alertEvents,
        vault,
        clock,
        logger,
        transport: createHttpWebhookTransport({ clock, send: LOCAL }),
      });

      await service.channel.deliver(makePineEvent(), {
        push: false,
        webhookIds: [hook.value.id],
      });

      expect(receiver.requests).toHaveLength(1);
      expect(receiver.requests[0]?.url).toBe('/hook?token=top-secret%20a%26b');
      expect(receiver.requests[0]?.headers.authorization).toBe('Bearer top-secret a&b');
      expect(receiver.requests[0]?.body).toBe('Alert BTCUSDT on Binance (60): RSI crossed 70');

      const serializedLogs = JSON.stringify(logger.entries);
      expect(serializedLogs).not.toContain('top-secret');
      expect(serializedLogs).not.toContain('a%26b');
      expect(serializedLogs).not.toContain('token=');
      expect(serializedLogs).toContain('•••');
    } finally {
      await receiver.close();
    }
  });
});

describe('webhook claims, retries, and policy', () => {
  it('delivers once per event and endpoint even when the same event arrives twice or two servers race on SQLite', async () => {
    const clock = new ManualClock(T0);
    const logger = new RecordingLogger();
    const dir = mkdtempSync(join(tmpdir(), 'md-webhook-race-'));
    const dbPath = join(dir, 'data.sqlite');
    const opened1 = openDataStore(dbPath, logger);
    const opened2 = openDataStore(dbPath, logger);
    if (!opened1.ok || !opened2.ok) throw new Error('openDataStore failed');
    const { store: storeA } = opened1;
    const { store: storeB } = opened2;
    try {
      const hook = storeA.webhooks.insert({
        name: 'Race Hook',
        url: 'https://example.com/hook',
        method: 'POST',
        headers: [],
        isJson: false,
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
      });
      if (!hook.ok) throw new Error('insert failed');

      const transportA = createScriptedTransport([{ kind: 'response', statusCode: 200 }]);
      const transportB = createScriptedTransport([{ kind: 'response', statusCode: 200 }]);

      const serverA = createWebhookService({
        webhooks: storeA.webhooks,
        alertEvents: storeA.alertEvents,
        clock,
        logger,
        transport: transportA.transport,
      });
      const serverB = createWebhookService({
        webhooks: storeB.webhooks,
        alertEvents: storeB.alertEvents,
        clock,
        logger,
        transport: transportB.transport,
      });

      const event = makePriceEvent({
        id: 'evt-race-1',
        webhooks: [{ endpointId: hook.value.id, state: 'pending' }],
      });
      const delivery: AlertDelivery = { push: false, webhookIds: [hook.value.id] };

      // Two servers with separate SQLite handles race concurrently, then a duplicate arrives.
      await Promise.all([
        serverA.channel.deliver(event, delivery),
        serverB.channel.deliver(event, delivery),
      ]);
      await serverA.channel.deliver(event, delivery);

      expect(transportA.requests.length + transportB.requests.length).toBe(1);
      expect(storeA.webhooks.deliveries(hook.value.id, { limit: 10 }).items).toHaveLength(1);
    } finally {
      storeA.close();
      storeB.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retries up to 3 times on network error, 500, and 503, and never retries on 4xx', async () => {
    const clock = new ManualClock(T0);
    const logger = new RecordingLogger();
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const webhooks = new MemoryWebhookRepository();

    const makeHook = (name: string) => {
      const res = webhooks.insert({
        name,
        url: 'https://example.com/hook',
        method: 'POST',
        headers: [],
        isJson: false,
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
      });
      if (!res.ok) throw new Error('insert failed');
      return res.value;
    };

    // Case 1: network error -> 500 -> 503 -> 200 succeeds on the 4th attempt (3rd retry).
    const retryHook = makeHook('Retry Success');
    const transportSuccess = createScriptedTransport([
      { kind: 'network_failure' },
      { kind: 'response', statusCode: 500 },
      { kind: 'response', statusCode: 503 },
      { kind: 'response', statusCode: 200 },
    ]);
    const svcSuccess = createWebhookService({
      webhooks,
      alertEvents,
      clock,
      logger,
      transport: transportSuccess.transport,
    });
    const p1 = svcSuccess.channel.deliver(makePriceEvent({ id: 'evt-retry-ok' }), {
      push: false,
      webhookIds: [retryHook.id],
    });
    await clock.advance(10_000);
    await p1;
    expect(transportSuccess.requests).toHaveLength(4);
    expect(webhooks.deliveries(retryHook.id, { limit: 10 }).items[0]).toMatchObject({
      state: 'delivered',
      statusCode: 200,
    });

    // Case 2: 4 consecutive 503s exhaust all 3 retries (4 attempts total) and fail with http_failure 503.
    const exhaustHook = makeHook('Retry Exhausted');
    const transportExhaust = createScriptedTransport([
      { kind: 'response', statusCode: 503 },
      { kind: 'response', statusCode: 503 },
      { kind: 'response', statusCode: 503 },
      { kind: 'response', statusCode: 503 },
      { kind: 'response', statusCode: 200 },
    ]);
    const svcExhaust = createWebhookService({
      webhooks,
      alertEvents,
      clock,
      logger,
      transport: transportExhaust.transport,
    });
    const p2 = svcExhaust.channel.deliver(
      makePriceEvent({ id: 'evt-retry-fail', at: clock.now() }),
      {
        push: false,
        webhookIds: [exhaustHook.id],
      },
    );
    await clock.advance(10_000);
    await p2;
    expect(transportExhaust.requests).toHaveLength(4);
    expect(webhooks.deliveries(exhaustHook.id, { limit: 10 }).items[0]).toMatchObject({
      state: 'failed',
      error: 'http_failure',
      statusCode: 503,
    });

    // Case 3: 400 / 404 never retry (1 attempt only).
    const clientErrHook = makeHook('4xx No Retry');
    const transport4xx = createScriptedTransport([
      { kind: 'response', statusCode: 404 },
      { kind: 'response', statusCode: 200 },
    ]);
    const svc4xx = createWebhookService({
      webhooks,
      alertEvents,
      clock,
      logger,
      transport: transport4xx.transport,
    });
    await svc4xx.channel.deliver(makePriceEvent({ id: 'evt-404', at: clock.now() }), {
      push: false,
      webhookIds: [clientErrHook.id],
    });
    expect(transport4xx.requests).toHaveLength(1);
    expect(webhooks.deliveries(clientErrHook.id, { limit: 10 }).items[0]).toMatchObject({
      state: 'failed',
      error: 'http_failure',
      statusCode: 404,
    });
  });

  it('skips catch-up and stale price events and updates recorded event outcomes via AlertSink', async () => {
    const clock = new ManualClock(T0);
    const logger = new RecordingLogger();
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const webhooks = new MemoryWebhookRepository();
    const hook = webhooks.insert({
      name: 'Sink Hook',
      url: 'https://example.com/hook',
      method: 'POST',
      headers: [],
      isJson: false,
      enabled: true,
      createdAt: T0,
      updatedAt: T0,
    });
    if (!hook.ok) throw new Error('insert failed');

    const alert = alerts.price.insert({
      market: { source: 'binance', symbol: 'BTCUSDT' },
      symbol: 'BTC',
      condition: { kind: 'crossing_up', level: 100 },
      currency: 'usd',
      frequency: 'once',
      delivery: { push: false, webhookIds: [hook.value.id] },
      state: 'active',
      armed: true,
      createdAt: T0,
      updatedAt: T0,
    });
    if (!alert.ok) throw new Error('alert insert failed');

    const { transport, requests } = createScriptedTransport([
      { kind: 'response', statusCode: 201 },
    ]);
    const service = createWebhookService({
      webhooks,
      alertEvents,
      clock,
      logger,
      transport,
    });
    const sink = createAlertSink({ alertEvents, channels: [service.channel], logger });

    const { revision: _rev, ...alertUnrev } = alert.value;
    const fired = sink.fire({
      kind: 'price',
      alert: { ...alertUnrev, state: 'triggered', armed: false, lastTriggeredAt: T0 },
      basedOn: 0,
      event: {
        kind: 'price',
        at: T0,
        origin: 'live',
        title: 'BTC price alert',
        message: 'BTC alert: 105',
        alertId: alert.value.id,
        market: alert.value.market,
        symbol: 'BTC',
        condition: alert.value.condition,
        observedPrice: 105,
        currency: 'usd',
      },
    });
    expect(fired.ok && fired.value.recorded).toBe(true);
    await sink.flush();

    expect(requests).toHaveLength(1);
    const storedEvent =
      fired.ok && fired.value.recorded ? alertEvents.get(fired.value.event.id) : undefined;
    expect(storedEvent?.webhooks).toEqual([
      { endpointId: hook.value.id, state: 'delivered', statusCode: 201 },
    ]);

    // Catch-up (price and Pine) and stale (>60s) events send nothing.
    await service.channel.deliver(makePriceEvent({ id: 'evt-catchup', origin: 'catch_up' }), {
      push: false,
      webhookIds: [hook.value.id],
    });
    await service.channel.deliver(makePineEvent({ id: 'evt-pine-catchup', origin: 'catch_up' }), {
      push: false,
      webhookIds: [hook.value.id],
    });
    await service.channel.deliver(makePriceEvent({ id: 'evt-stale', at: T0 - 61_000 }), {
      push: false,
      webhookIds: [hook.value.id],
    });
    expect(requests).toHaveLength(1);
  });

  it('disabled_endpoints_are_skipped_in_production_but_testable', async () => {
    const clock = new ManualClock(T0);
    const logger = new RecordingLogger();
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const webhooks = new MemoryWebhookRepository();
    const hook = webhooks.insert({
      name: 'Paused Hook',
      url: 'https://example.com/hook',
      method: 'POST',
      headers: [],
      isJson: false,
      enabled: false,
      createdAt: T0,
      updatedAt: T0,
    });
    if (!hook.ok) throw new Error('insert failed');

    const { transport, requests } = createScriptedTransport([
      { kind: 'response', statusCode: 200 },
    ]);
    const service = createWebhookService({ webhooks, alertEvents, clock, logger, transport });

    await service.channel.deliver(makePriceEvent({ id: 'evt-disabled' }), {
      push: false,
      webhookIds: [hook.value.id],
    });
    expect(requests).toHaveLength(0);
    expect(webhooks.deliveries(hook.value.id, { limit: 10 }).items[0]).toMatchObject({
      state: 'failed',
      error: 'disabled_endpoint',
    });

    const testResult = await service.sendTest(hook.value.id);
    expect(requests).toHaveLength(1);
    expect(testResult).toMatchObject({
      source: 'test',
      state: 'delivered',
      statusCode: 200,
    });
  });

  it('waits 1 s, 2 s and 4 s before its retries, and a test send tries once', async () => {
    const clock = new ManualClock(T0);
    const alertEvents = new MemoryAlertEventRepository(new MemoryAlertRepository());
    const webhooks = new MemoryWebhookRepository();
    const hook = webhooks.insert({
      name: 'Busy Hook',
      url: 'https://example.com/hook',
      method: 'POST',
      headers: [],
      isJson: false,
      enabled: true,
      createdAt: T0,
      updatedAt: T0,
    });
    if (!hook.ok) throw new Error('insert failed');
    const busy: WebhookTransportResponse = { kind: 'response', statusCode: 503 };
    const { transport, requests } = createScriptedTransport([busy, busy, busy, busy, busy]);
    const service = createWebhookService({
      webhooks,
      alertEvents,
      clock,
      logger: new RecordingLogger(),
      transport,
    });

    const delivered = service.channel.deliver(makePriceEvent({ id: 'evt-backoff', at: T0 }), {
      push: false,
      webhookIds: [hook.value.id],
    });
    const attemptsAfter = async (ms: number): Promise<number> => {
      await clock.advance(ms);
      return requests.length;
    };
    expect(await attemptsAfter(0)).toBe(1);
    expect(await attemptsAfter(999)).toBe(1);
    expect(await attemptsAfter(1)).toBe(2);
    expect(await attemptsAfter(1_999)).toBe(2);
    expect(await attemptsAfter(1)).toBe(3);
    expect(await attemptsAfter(3_999)).toBe(3);
    expect(await attemptsAfter(1)).toBe(4);
    await delivered;

    const tested = await service.sendTest(hook.value.id);
    expect(requests).toHaveLength(5);
    expect(tested).toMatchObject({ source: 'test', state: 'failed', statusCode: 503 });
    expect(clock.pending).toBe(0);
  });

  it('sends the body with its own Content-Type even when a custom header names another', async () => {
    const seen: Headers[] = [];
    const transport = createHttpWebhookTransport({
      clock: new ManualClock(T0),
      send: async (_url, { headers }) => {
        seen.push(headers);
        return { status: 204 };
      },
    });
    const answer = await transport.send({
      method: 'POST',
      url: 'https://example.com/hook',
      headers: [
        { name: 'Content-Type', value: 'text/xml' },
        { name: 'X-Kind', value: 'alert' },
      ],
      body: '{"ok":true}',
      contentType: 'application/json; charset=utf-8',
      timeoutMs: WEBHOOK_TIMEOUT_MS,
    });
    expect(answer).toEqual({ kind: 'response', statusCode: 204 });
    expect(seen[0]?.get('content-type')).toBe('application/json; charset=utf-8');
    expect(seen[0]?.get('x-kind')).toBe('alert');
  });

  it('a private address is refused, and not tried again, unless the operator allows it', async () => {
    const receiver = await startReceiver((_req, res) => {
      res.end();
    });
    try {
      const deliver = async (transport?: WebhookTransport) => {
        const clock = new ManualClock(T0);
        const alerts = new MemoryAlertRepository();
        const webhooks = new MemoryWebhookRepository();
        const hook = webhooks.insert({
          name: 'Bridge',
          url: receiver.url,
          method: 'POST',
          headers: [],
          isJson: false,
          enabled: true,
          createdAt: T0,
          updatedAt: T0,
        });
        if (!hook.ok) throw new Error('insert failed');
        const service = createWebhookService({
          webhooks,
          alertEvents: new MemoryAlertEventRepository(alerts),
          vault: new SecretVault(TEST_KEY),
          clock,
          logger: new RecordingLogger(),
          ...(transport === undefined ? {} : { transport }),
        });
        return service.sendTest(hook.value.id);
      };
      expect(await deliver()).toMatchObject({ state: 'failed', error: 'private_address' });
      expect(isRetryableOutcome({ kind: 'private_address' })).toBe(false);
      expect(isRetryableOutcome({ kind: 'network_failure' })).toBe(true);
      expect(receiver.requests).toHaveLength(0);
      const allowed = createHttpWebhookTransport({ clock: new ManualClock(T0), send: LOCAL });
      expect(await deliver(allowed)).toMatchObject({ state: 'delivered', statusCode: 200 });
      expect(receiver.requests).toHaveLength(1);
    } finally {
      await receiver.close();
    }
  });

  it('the_secret_is_read_per_attempt_and_only_when_used', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const webhooks = new MemoryWebhookRepository();
    const vault = new SecretVault(TEST_KEY);
    let openCalls = 0;
    const spyingVault = {
      seal: (plain: string) => vault.seal(plain),
      open: (sealed: Parameters<SecretVault['open']>[0]) => {
        openCalls += 1;
        return vault.open(sealed);
      },
    };
    const plainHook = webhooks.insert({
      name: 'No Secret Ref',
      url: 'https://example.com/plain',
      method: 'POST',
      headers: [],
      isJson: false,
      enabled: true,
      secret: vault.seal('unused-secret'),
      createdAt: T0,
      updatedAt: T0,
    });
    const missingSecretHook = webhooks.insert({
      name: 'Missing Secret',
      url: 'https://example.com/hook?key={{secret}}',
      method: 'POST',
      headers: [],
      isJson: false,
      enabled: true,
      createdAt: T0,
      updatedAt: T0,
    });
    if (!plainHook.ok || !missingSecretHook.ok) throw new Error('insert failed');

    const { transport, requests } = createScriptedTransport([
      { kind: 'response', statusCode: 200 },
    ]);
    const service = createWebhookService({
      webhooks,
      alertEvents,
      vault: spyingVault,
      clock,
      logger: new RecordingLogger(),
      transport,
    });

    await service.channel.deliver(makePriceEvent({ id: 'evt-plain' }), {
      push: false,
      webhookIds: [plainHook.value.id],
    });
    expect(openCalls).toBe(0);
    expect(requests).toHaveLength(1);

    await service.channel.deliver(makePriceEvent({ id: 'evt-missing-secret' }), {
      push: false,
      webhookIds: [missingSecretHook.value.id],
    });
    expect(requests).toHaveLength(1);
    expect(webhooks.deliveries(missingSecretHook.value.id, { limit: 10 }).items[0]).toMatchObject({
      state: 'failed',
      error: 'secret_unavailable',
    });
  });

  it('handles missing endpoint cleanly without throwing', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const webhooks = new MemoryWebhookRepository();
    const { transport, requests } = createScriptedTransport([]);
    const service = createWebhookService({
      webhooks,
      alertEvents,
      clock,
      logger: new RecordingLogger(),
      transport,
    });

    await service.channel.deliver(makePriceEvent({ id: 'evt-missing-ep' }), {
      push: false,
      webhookIds: ['deleted-endpoint'],
    });
    expect(requests).toHaveLength(0);
    expect(webhooks.deliveries('deleted-endpoint', { limit: 10 }).items[0]).toMatchObject({
      state: 'failed',
      error: 'missing_endpoint',
    });
  });
});

describe('webhook HTTP routes', () => {
  it('enforces auth, validates policy, seals write-only secrets, runs test sends, and lists deliveries', async () => {
    const clock = new ManualClock(T0);
    const { transport, requests } = createScriptedTransport([
      { kind: 'response', statusCode: 202 },
    ]);
    const srv = await signedInWebhookApp(clock, transport);
    try {
      // Unauthenticated -> 401.
      const unauth = await srv.app.inject({ method: 'GET', url: '/api/webhooks' });
      expect(unauth.statusCode).toBe(401);

      // Invalid URL policy -> 422 webhook_unsupported_scheme.
      const badScheme = await srv.app.inject({
        method: 'POST',
        url: '/api/webhooks',
        headers: srv.headers,
        payload: {
          name: 'Bad',
          url: 'ftp://example.com/hook',
          method: 'POST',
          headers: [],
          isJson: false,
          enabled: true,
        },
      });
      expect(badScheme.statusCode).toBe(422);
      expect(Problem.parse(badScheme.json()).code).toBe('webhook_unsupported_scheme');

      // Secret in host -> 422 webhook_secret_in_host.
      const badSecretHost = await srv.app.inject({
        method: 'POST',
        url: '/api/webhooks',
        headers: srv.headers,
        payload: {
          name: 'Bad Host',
          url: 'https://{{secret}}.example.com/hook',
          method: 'POST',
          headers: [],
          isJson: false,
          enabled: true,
        },
      });
      expect(badSecretHost.statusCode).toBe(422);
      expect(Problem.parse(badSecretHost.json()).code).toBe('webhook_secret_in_host');

      // Create valid endpoint with secret.
      const createdRes = await srv.app.inject({
        method: 'POST',
        url: '/api/webhooks',
        headers: srv.headers,
        payload: {
          name: 'Trading Bot',
          url: 'https://example.com/hook',
          method: 'POST',
          headers: [{ name: 'Authorization', value: 'Bearer {{secret}}' }],
          bodyTemplate: '{"text":"{{message}}"}',
          isJson: true,
          enabled: true,
          secret: 'my-bot-secret',
        },
      });
      expect(createdRes.statusCode).toBe(200);
      const created = WebhookEndpoint.parse(createdRes.json());
      expect(created.secret).toEqual({ isSet: true });
      expect(JSON.stringify(createdRes.json())).not.toContain('my-bot-secret');

      // List returns it.
      const listRes = await srv.app.inject({
        method: 'GET',
        url: '/api/webhooks',
        headers: srv.headers,
      });
      expect(WebhookEndpointList.parse(listRes.json()).endpoints).toHaveLength(1);

      // Test send runs immediately and returns the WebhookDelivery.
      const testRes = await srv.app.inject({
        method: 'POST',
        url: `/api/webhooks/${created.id}/test`,
        headers: srv.headers,
      });
      expect(testRes.statusCode).toBe(200);
      const delivery = WebhookDelivery.parse(testRes.json());
      expect(delivery).toMatchObject({
        endpointId: created.id,
        source: 'test',
        state: 'delivered',
        statusCode: 202,
      });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.headers).toEqual([
        { name: 'Authorization', value: 'Bearer my-bot-secret' },
      ]);

      // Deliveries list shows the test send.
      const historyRes = await srv.app.inject({
        method: 'GET',
        url: `/api/webhooks/${created.id}/deliveries`,
        headers: srv.headers,
      });
      expect(historyRes.statusCode).toBe(200);
      expect(WebhookDeliveryPage.parse(historyRes.json()).items).toHaveLength(1);

      // Update clearing secret (secret: null) and checking stale revision.
      const staleRes = await srv.app.inject({
        method: 'PUT',
        url: `/api/webhooks/${created.id}`,
        headers: srv.headers,
        payload: {
          revision: 99,
          name: 'Trading Bot',
          url: 'https://example.com/hook',
          method: 'POST',
          headers: [],
          isJson: false,
          enabled: true,
        },
      });
      expect(staleRes.statusCode).toBe(409);

      const updatedRes = await srv.app.inject({
        method: 'PUT',
        url: `/api/webhooks/${created.id}`,
        headers: srv.headers,
        payload: {
          revision: created.revision,
          name: 'Trading Bot 2',
          url: 'https://example.com/hook',
          method: 'POST',
          headers: [],
          isJson: false,
          enabled: false,
          secret: null,
        },
      });
      expect(updatedRes.statusCode).toBe(200);
      const updated = WebhookEndpoint.parse(updatedRes.json());
      expect(updated.secret).toEqual({ isSet: false });
      expect(updated.revision).toBe(1);

      // Delete removes it.
      const delRes = await srv.app.inject({
        method: 'DELETE',
        url: `/api/webhooks/${created.id}?revision=${updated.revision}`,
        headers: srv.headers,
      });
      expect(delRes.statusCode).toBe(204);
    } finally {
      await srv.close();
    }
  });
});
