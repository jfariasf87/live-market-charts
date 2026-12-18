// Tests for Web Push (S-07): VAPID key generation and persistence across restart, encrypted
// delivery with VAPID headers to an in-process HTTP receiver, subscription pruning on 404 and
// 410, notification settings suppression, device registration/test/removal routes.
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AlertEvent } from '@md/protocol/alert';
import { SESSION_COOKIE } from '@md/protocol/auth';
import type { EpochMs } from '@md/protocol/base';
import {
  PushDevice,
  PushDeviceList,
  type PushSubscriptionJson,
  PushTestResult,
  VapidPublicKey,
} from '@md/protocol/push';
import { describe, expect, it } from 'vitest';
import { generateSessionToken, SESSION_TTL_MS } from '../auth/session.ts';
import type { ServerConfig } from '../config.ts';
import { MemoryAlertEventRepository } from '../contracts/testing/alert-events.ts';
import { MemoryAuthRepository } from '../contracts/testing/auth.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { MemoryAlertRepository } from '../contracts/testing/documents.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { MemoryPushRepository } from '../contracts/testing/push.ts';
import { MemorySettingsRepository } from '../contracts/testing/settings.ts';
import { openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { createOutboundSend } from '../outbound/index.ts';
import { SecretVault } from '../secrets/index.ts';
import {
  buildPushPayload,
  chartUrlForEvent,
  createPushRoutes,
  createPushService,
  createWebPushTransport,
  deviceNameFromUserAgent,
  type PushSendRequest,
  type PushTransport,
  type PushTransportResult,
} from './index.ts';

const T0: EpochMs = 1_700_000_000_000;
const TEST_KEY = new Uint8Array(32).fill(11);

/** Generates a real P-256 subscription key pair accepted by `web-push` RFC 8291 encryption. */
function makeSubscription(endpoint: string): PushSubscriptionJson {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint,
    keys: {
      p256dh: ecdh.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  };
}

function makePriceEvent(overrides?: Partial<Extract<AlertEvent, { kind: 'price' }>>): AlertEvent {
  return {
    kind: 'price',
    id: 'evt-push-1',
    at: T0,
    origin: 'live',
    title: 'BTC price alert',
    message: 'BTC alert: 70500',
    push: { state: 'pending', attempts: 0, devices: 0 },
    webhooks: [],
    alertId: 'pa-1',
    market: { source: 'binance', symbol: 'BTCUSDT' },
    symbol: 'BTC',
    condition: { kind: 'crossing_up', level: 70_000 },
    observedPrice: 70_500,
    currency: 'usd',
    ...overrides,
  };
}

async function startPushReceiver(
  handler: (
    req: {
      readonly method: string;
      readonly headers: Readonly<Record<string, string | string[] | undefined>>;
      readonly body: Buffer;
    },
    res: ServerResponse,
    raw: IncomingMessage,
  ) => void,
) {
  const received: {
    readonly method: string;
    readonly headers: Readonly<Record<string, string | string[] | undefined>>;
    readonly body: Buffer;
  }[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const entry = {
        method: req.method ?? 'POST',
        headers: req.headers,
        body: Buffer.concat(chunks),
      };
      received.push(entry);
      handler(entry, res, req);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}/push`,
    received,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function createFakePushTransport(handler: (request: PushSendRequest) => PushTransportResult): {
  readonly transport: PushTransport;
  readonly requests: PushSendRequest[];
} {
  const requests: PushSendRequest[] = [];
  return {
    requests,
    transport: {
      async send(request) {
        requests.push(request);
        return handler(request);
      },
    },
  };
}

describe('Web Push service', () => {
  it('generates VAPID keys once, seals the private key, and reuses them across a server restart', () => {
    const clock = new ManualClock(T0);
    const logger = new RecordingLogger();
    const dir = mkdtempSync(join(tmpdir(), 'md-push-vapid-'));
    const dbPath = join(dir, 'data.sqlite');
    try {
      const opened1 = openDataStore(dbPath, logger);
      if (!opened1.ok) throw new Error('openDataStore failed');
      let firstKey: string;
      try {
        const vault1 = new SecretVault(TEST_KEY);
        const service1 = createPushService({
          push: opened1.store.push,
          alertEvents: opened1.store.alertEvents,
          vault: vault1,
          clock,
          logger,
        });

        const first = service1.vapidPublicKey();
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        firstKey = first.publicKey;
        expect(VapidPublicKey.parse({ publicKey: firstKey }).publicKey).toBe(firstKey);

        const stored = opened1.store.push.vapidKeys();
        expect(stored?.publicKey).toBe(firstKey);
        expect(stored?.privateKey.startsWith('v1:')).toBe(true);
      } finally {
        opened1.store.close();
      }

      // Simulate restart: reopen the SQLite file with a brand-new service and vault instance.
      const opened2 = openDataStore(dbPath, logger);
      if (!opened2.ok) throw new Error('openDataStore reopen failed');
      try {
        const vault2 = new SecretVault(TEST_KEY);
        const service2 = createPushService({
          push: opened2.store.push,
          alertEvents: opened2.store.alertEvents,
          vault: vault2,
          clock,
          logger,
        });
        const second = service2.vapidPublicKey();
        expect(second).toEqual({ ok: true, publicKey: firstKey });
      } finally {
        opened2.store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends an encrypted Web Push with VAPID Authorization header to an in-process receiver', async () => {
    const receiver = await startPushReceiver((_req, res) => {
      res.writeHead(201);
      res.end();
    });
    try {
      const clock = new ManualClock(T0);
      const logger = new RecordingLogger();
      const alerts = new MemoryAlertRepository();
      const alertEvents = new MemoryAlertEventRepository(alerts);
      const push = new MemoryPushRepository();
      const vault = new SecretVault(TEST_KEY);

      const alert = alerts.price.insert({
        market: { source: 'binance', symbol: 'BTCUSDT' },
        symbol: 'BTC',
        condition: { kind: 'crossing_up', level: 70_000 },
        currency: 'usd',
        frequency: 'once',
        delivery: { push: true, webhookIds: [] },
        state: 'active',
        armed: true,
        createdAt: T0,
        updatedAt: T0,
      });
      if (!alert.ok) throw new Error('alert insert failed');
      const { revision: _r, ...unrev } = alert.value;
      const recorded = alertEvents.record({
        kind: 'price',
        alert: { ...unrev, state: 'triggered', armed: false, lastTriggeredAt: T0 },
        basedOn: 0,
        event: {
          kind: 'price',
          at: T0,
          origin: 'live',
          title: 'BTC price alert',
          message: 'BTC alert: 70500',
          push: { state: 'pending', attempts: 0, devices: 0 },
          webhooks: [],
          alertId: alert.value.id,
          market: alert.value.market,
          symbol: 'BTC',
          condition: alert.value.condition,
          observedPrice: 70_500,
          currency: 'usd',
        },
      });
      if (!recorded.ok || !recorded.value.recorded) throw new Error('event record failed');

      const device = push.register({
        name: 'Desktop Chrome',
        service: '127.0.0.1',
        createdAt: T0,
        subscription: makeSubscription(receiver.url),
      });
      if (!device.ok) throw new Error('register failed');

      const service = createPushService({
        push,
        alertEvents,
        vault,
        clock,
        logger,
        transport: createWebPushTransport({
          clock,
          send: createOutboundSend({ allowed: ['127.0.0.1'] }),
        }),
      });

      await service.channel.deliver(recorded.value.event, { push: true, webhookIds: [] });

      expect(receiver.received).toHaveLength(1);
      const req = receiver.received[0];
      expect(req?.method).toBe('POST');
      expect(String(req?.headers.authorization ?? '')).toMatch(/^vapid t=.+, k=.+$/);
      expect(req?.headers['content-encoding']).toBe('aes128gcm');
      expect(req?.body.byteLength).toBeGreaterThan(0);

      expect(push.get(device.value.id)?.lastDeliveredAt).toBe(T0);
      expect(alertEvents.get(recorded.value.event.id)?.push).toMatchObject({
        state: 'delivered',
        attempts: 1,
        devices: 1,
      });
    } finally {
      await receiver.close();
    }
  });

  it('prunes subscriptions on HTTP 404 and 410 and keeps devices with transient failures', async () => {
    const clock = new ManualClock(T0);
    const logger = new RecordingLogger();
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const push = new MemoryPushRepository();
    const vault = new SecretVault(TEST_KEY);

    const d404 = push.register({
      name: 'Gone 404',
      service: 'push.example.com',
      createdAt: T0,
      subscription: makeSubscription('https://push.example.com/sub-404'),
    });
    const d410 = push.register({
      name: 'Gone 410',
      service: 'push.example.com',
      createdAt: T0,
      subscription: makeSubscription('https://push.example.com/sub-410'),
    });
    const d500 = push.register({
      name: 'Temp 500',
      service: 'push.example.com',
      createdAt: T0,
      subscription: makeSubscription('https://push.example.com/sub-500'),
    });
    if (!d404.ok || !d410.ok || !d500.ok) throw new Error('register failed');

    const { transport } = createFakePushTransport((req) => {
      if (req.subscription.endpoint.endsWith('404')) {
        return { ok: false, kind: 'expired', statusCode: 404 };
      }
      if (req.subscription.endpoint.endsWith('410')) {
        return { ok: false, kind: 'expired', statusCode: 410 };
      }
      return { ok: false, kind: 'http_failure', statusCode: 500, message: 'Server error' };
    });

    const service = createPushService({ push, alertEvents, vault, clock, logger, transport });
    await service.channel.deliver(makePriceEvent(), { push: true, webhookIds: [] });

    expect(push.get(d404.value.id)).toBeUndefined();
    expect(push.get(d410.value.id)).toBeUndefined();
    expect(push.get(d500.value.id)).toMatchObject({
      id: d500.value.id,
      lastFailure: { at: T0, message: 'Server error' },
    });
    expect(push.devices()).toHaveLength(1);
  });

  it('prunes subscriptions on real HTTP 404 and 410 responses from an in-process receiver', async () => {
    let nextStatus = 404;
    const receiver = await startPushReceiver((_req, res) => {
      res.writeHead(nextStatus);
      res.end();
    });
    try {
      const clock = new ManualClock(T0);
      const logger = new RecordingLogger();
      const alerts = new MemoryAlertRepository();
      const alertEvents = new MemoryAlertEventRepository(alerts);
      const push = new MemoryPushRepository();
      const vault = new SecretVault(TEST_KEY);
      const service = createPushService({
        push,
        alertEvents,
        vault,
        clock,
        logger,
        transport: createWebPushTransport({
          clock,
          send: createOutboundSend({ allowed: ['127.0.0.1'] }),
        }),
      });

      const dev404 = push.register({
        name: 'A',
        service: '127.0.0.1',
        createdAt: T0,
        subscription: makeSubscription(`${receiver.url}/a`),
      });
      if (!dev404.ok) throw new Error('register failed');
      const res404 = await service.sendTest(dev404.value.id);
      expect(res404).toEqual({ outcome: 'expired' });
      expect(push.get(dev404.value.id)).toBeUndefined();

      nextStatus = 410;
      const dev410 = push.register({
        name: 'B',
        service: '127.0.0.1',
        createdAt: T0,
        subscription: makeSubscription(`${receiver.url}/b`),
      });
      if (!dev410.ok) throw new Error('register failed');
      const res410 = await service.sendTest(dev410.value.id);
      expect(res410).toEqual({ outcome: 'expired' });
      expect(push.get(dev410.value.id)).toBeUndefined();
    } finally {
      await receiver.close();
    }
  });

  it('suppresses push delivery when settings turn alertPush off', async () => {
    const clock = new ManualClock(T0);
    const logger = new RecordingLogger();
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const settings = new MemorySettingsRepository();
    settings.save({ alertPush: false }, 0);
    const push = new MemoryPushRepository();
    push.register({
      name: 'Phone',
      service: 'push.example.com',
      createdAt: T0,
      subscription: makeSubscription('https://push.example.com/sub-1'),
    });
    const { transport, requests } = createFakePushTransport(() => ({ ok: true, statusCode: 201 }));
    const service = createPushService({
      push,
      alertEvents,
      settings,
      vault: new SecretVault(TEST_KEY),
      clock,
      logger,
      transport,
    });

    await service.channel.deliver(makePriceEvent(), { push: true, webhookIds: [] });
    expect(requests).toHaveLength(0);
  });

  it('sends nothing for an alert that asks for no push', async () => {
    const alertEvents = new MemoryAlertEventRepository(new MemoryAlertRepository());
    const push = new MemoryPushRepository();
    push.register({
      name: 'Phone',
      service: 'push.example.com',
      createdAt: T0,
      subscription: makeSubscription('https://push.example.com/sub-1'),
    });
    const { transport, requests } = createFakePushTransport(() => ({ ok: true, statusCode: 201 }));
    const service = createPushService({
      push,
      alertEvents,
      vault: new SecretVault(TEST_KEY),
      clock: new ManualClock(T0),
      logger: new RecordingLogger(),
      transport,
    });

    await service.channel.deliver(makePriceEvent(), { push: false, webhookIds: [] });
    expect(requests).toHaveLength(0);
  });

  it('builds chart URLs and push payloads for price and Pine events', () => {
    const price = makePriceEvent();
    expect(chartUrlForEvent(price)).toBe('/chart?source=binance&symbol=BTCUSDT');
    expect(JSON.parse(buildPushPayload(price))).toEqual({
      title: 'BTC price alert',
      body: 'BTC alert: 70500',
      tag: 'evt-push-1',
      data: {
        url: '/chart?source=binance&symbol=BTCUSDT',
        eventId: 'evt-push-1',
        alertId: 'pa-1',
        kind: 'price',
      },
    });

    const pine: AlertEvent = {
      kind: 'pine',
      id: 'evt-p2',
      at: T0,
      origin: 'live',
      title: 'EMA Cross · ETHUSDT · 4h',
      message: '',
      webhooks: [],
      alertId: 'pine-2',
      market: { source: 'coinbase', symbol: 'ETH-USD' },
      timeframe: '4h',
      scriptName: 'EMA Cross',
      barTime: T0,
    };
    expect(chartUrlForEvent(pine)).toBe('/chart?source=coinbase&symbol=ETH-USD&timeframe=4h');
    expect(JSON.parse(buildPushPayload(pine)).body).toBe('Alert');
  });
});

describe('Web Push HTTP routes', () => {
  it('serves VAPID key, registers and lists devices without exposing subscription secrets, tests and deletes', async () => {
    const clock = new ManualClock(T0);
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
    const push = new MemoryPushRepository();
    const vault = new SecretVault(TEST_KEY);
    const logger = new RecordingLogger();
    const { transport, requests } = createFakePushTransport(() => ({ ok: true, statusCode: 201 }));
    const service = createPushService({ push, alertEvents, vault, clock, logger, transport });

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
      push,
      pushService: service,
      extraModules: [createPushRoutes(service)],
    });
    const headers = {
      host: '127.0.0.1:8080',
      origin: 'http://127.0.0.1:8080',
      cookie: `${SESSION_COOKIE}=${token}`,
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
    };
    try {
      const vapidRes = await app.inject({ method: 'GET', url: '/api/push/vapid-key', headers });
      expect(vapidRes.statusCode).toBe(200);
      const { publicKey } = VapidPublicKey.parse(vapidRes.json());

      const sub = makeSubscription('https://fcm.googleapis.com/fcm/send/device-token-123');
      const regRes = await app.inject({
        method: 'POST',
        url: '/api/push/devices',
        headers,
        payload: { subscription: sub },
      });
      expect(regRes.statusCode).toBe(200);
      const device = PushDevice.parse(regRes.json());
      expect(device.name).toBe('Chrome on Windows');
      expect(device.service).toBe('fcm.googleapis.com');
      expect(JSON.stringify(regRes.json())).not.toContain('device-token-123');

      const listRes = await app.inject({ method: 'GET', url: '/api/push/devices', headers });
      expect(PushDeviceList.parse(listRes.json()).devices).toHaveLength(1);

      const testRes = await app.inject({
        method: 'POST',
        url: `/api/push/devices/${device.id}/test`,
        headers,
      });
      expect(testRes.statusCode).toBe(200);
      expect(PushTestResult.parse(testRes.json())).toEqual({ outcome: 'delivered' });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.vapid.publicKey).toBe(publicKey);

      const removeRes = await app.inject({
        method: 'DELETE',
        url: `/api/push/devices/${device.id}`,
        headers,
      });
      expect(removeRes.statusCode).toBe(204);
      expect(push.devices()).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('derives readable names from common User-Agent headers', () => {
    expect(deviceNameFromUserAgent(undefined)).toBe('This browser');
    expect(deviceNameFromUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1')).toBe(
      'Safari on iPhone',
    );
    expect(deviceNameFromUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Firefox/128.0')).toBe(
      'Firefox on Linux',
    );
  });
});
