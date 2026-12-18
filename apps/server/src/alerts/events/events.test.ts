// Tests for AlertSink, the in-app WsHub banner channel, and the alert event HTTP routes
// (`GET /api/alerts/events`, `POST /api/alerts/events/seen`, `DELETE /api/alerts/events`).
import {
  type AlertDelivery,
  type AlertEvent,
  AlertEventPage,
  AlertUnseen,
  type PineAlert,
  type PriceAlert,
} from '@md/protocol/alert';
import { SESSION_COOKIE } from '@md/protocol/auth';
import type { EpochMs, MarketRef } from '@md/protocol/base';
import { Problem } from '@md/protocol/errors';
import { describe, expect, it } from 'vitest';
import { generateSessionToken, SESSION_TTL_MS } from '../../auth/session.ts';
import type { ServerConfig } from '../../config.ts';
import type { AlertChannel, AlertFiring } from '../../contracts/alerts.ts';
import { MemoryAlertEventRepository } from '../../contracts/testing/alert-events.ts';
import { MemoryAuthRepository } from '../../contracts/testing/auth.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { MemoryAlertRepository } from '../../contracts/testing/documents.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../../contracts/testing/market-bus.ts';
import { MemorySettingsRepository } from '../../contracts/testing/settings.ts';
import { buildApp } from '../../http/app.ts';
import type { AppDeps } from '../../http/route.ts';
import { type ClientSocket, createWsHub } from '../../ws/hub.ts';
import { createAlertSink, createBannerChannel } from './index.ts';

async function signedInApp(
  clock: ManualClock,
  deps: Omit<AppDeps, 'config' | 'clock' | 'logger' | 'auth'>,
) {
  const auth = new MemoryAuthRepository();
  const { token, tokenHash } = generateSessionToken();
  const now = clock.now();
  auth.insertSession({
    tokenHash,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_TTL_MS,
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
    logger: new RecordingLogger(),
    auth,
    ...deps,
  });
  const origin = { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' };
  return {
    app,
    origin,
    headers: { ...origin, cookie: `${SESSION_COOKIE}=${token}` },
    close: () => app.close(),
  };
}

const T0: EpochMs = 1_700_000_000_000;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };

function makePriceAlertDraft(overrides?: Partial<PriceAlert>): Omit<PriceAlert, 'id' | 'revision'> {
  return {
    market: BTC,
    symbol: 'BTC',
    name: 'Bitcoin',
    condition: { kind: 'crossing_up', level: 100 },
    currency: 'usd',
    frequency: 'once',
    delivery: { push: true, webhookIds: ['wh-1', 'wh-2'] },
    state: 'active',
    armed: true,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function makePineAlertDraft(): Omit<PineAlert, 'id' | 'revision'> {
  return {
    scriptName: 'RSI Cross',
    source: '//@version=6\nindicator("RSI Cross")\nalert("cross")',
    inputs: {},
    market: BTC,
    timeframe: '1h',
    delivery: { push: true, webhookIds: ['wh-1'] },
    state: 'active',
    createdAt: T0,
    updatedAt: T0,
  };
}

function makePriceFiring(
  alert: PriceAlert,
  at: EpochMs,
  origin: AlertEvent['origin'] = 'live',
): AlertFiring {
  const { revision: _rev, ...unrevisioned } = alert;
  return {
    kind: 'price',
    alert: {
      ...unrevisioned,
      state: alert.frequency === 'once' ? 'triggered' : 'active',
      armed: false,
      lastTriggeredAt: at,
      updatedAt: at,
    },
    basedOn: alert.revision,
    event: {
      kind: 'price',
      at,
      origin,
      title: origin === 'catch_up' ? 'Delayed BTC price alert' : 'BTC price alert',
      message: 'BTCUSDT alert: 101',
      alertId: alert.id,
      market: alert.market,
      symbol: alert.symbol,
      condition: alert.condition,
      observedPrice: 101,
      currency: alert.currency,
    },
  };
}

function makeFakeClientSocket(): {
  readonly socket: ClientSocket;
  readonly sent: string[];
} {
  const sent: string[] = [];
  const socket: ClientSocket = {
    readyState: 1, // WebSocket.OPEN
    bufferedAmount: 0,
    send(data: string): void {
      sent.push(data);
    },
    close(): void {},
    terminate(): void {},
    onMessage(): void {},
    onClose(): void {},
    onError(): void {},
  };
  return { socket, sent };
}

describe('AlertSink', () => {
  it('records every firing before delivering it asynchronously to each channel', async () => {
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const settings = new MemorySettingsRepository();
    const logger = new RecordingLogger();

    const inserted = alerts.price.insert(makePriceAlertDraft());
    if (!inserted.ok) throw new Error('insert failed');

    const trace: string[] = [];
    const seenEvents: Array<{ readonly event: AlertEvent; readonly delivery: AlertDelivery }> = [];

    const channel: AlertChannel = {
      async deliver(event, delivery) {
        // Event must already be persisted in the repository before any channel runs.
        expect(alertEvents.get(event.id)).toEqual(event);
        trace.push(`deliver:${event.id}`);
        seenEvents.push({ event, delivery });
      },
    };

    const sink = createAlertSink({
      alertEvents,
      settings,
      channels: [channel],
      logger,
    });

    const result = sink.fire(makePriceFiring(inserted.value, T0 + 1_000));
    trace.push('fire-returned');

    expect(result.ok).toBe(true);
    if (!result.ok || !result.value.recorded) throw new Error('expected recorded');
    // Delivery has not run synchronously before `fire()` returns.
    expect(trace).toEqual(['fire-returned']);
    expect(result.value.event.push).toEqual({ state: 'pending', attempts: 0, devices: 0 });
    expect(result.value.event.webhooks).toEqual([
      { endpointId: 'wh-1', state: 'pending' },
      { endpointId: 'wh-2', state: 'pending' },
    ]);

    await sink.flush();

    expect(trace).toEqual(['fire-returned', `deliver:${result.value.event.id}`]);
    expect(seenEvents).toHaveLength(1);
    expect(seenEvents[0]?.delivery).toEqual({ push: true, webhookIds: ['wh-1', 'wh-2'] });
  });

  it('suppresses push when alertsEnabled or alertPush is off, and omits push when alert asks for none', async () => {
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const settings = new MemorySettingsRepository();
    const logger = new RecordingLogger();
    const sink = createAlertSink({ alertEvents, settings, logger });

    // 1. alertPush off -> push recorded as suppressed.
    settings.save({ alertPush: false }, 0);
    const a1 = alerts.price.insert(
      makePriceAlertDraft({ delivery: { push: true, webhookIds: [] } }),
    );
    if (!a1.ok) throw new Error('insert failed');
    const r1 = sink.fire(makePriceFiring(a1.value, T0 + 1_000));
    if (!r1.ok || !r1.value.recorded) throw new Error('expected recorded');
    expect(r1.value.event.push).toEqual({ state: 'suppressed', attempts: 0, devices: 0 });

    // 2. Master alertsEnabled off (even with alertPush on) -> push suppressed.
    settings.save({ alertsEnabled: false, alertPush: true }, 1);
    const a2 = alerts.price.insert(
      makePriceAlertDraft({ delivery: { push: true, webhookIds: [] } }),
    );
    if (!a2.ok) throw new Error('insert failed');
    const r2 = sink.fire(makePriceFiring(a2.value, T0 + 2_000));
    if (!r2.ok || !r2.value.recorded) throw new Error('expected recorded');
    expect(r2.value.event.push).toEqual({ state: 'suppressed', attempts: 0, devices: 0 });

    // 3. Alert asks for no push -> push absent on event even when settings are on.
    settings.save({ alertsEnabled: true, alertPush: true }, 2);
    const a3 = alerts.price.insert(
      makePriceAlertDraft({ delivery: { push: false, webhookIds: [] } }),
    );
    if (!a3.ok) throw new Error('insert failed');
    const r3 = sink.fire(makePriceFiring(a3.value, T0 + 3_000));
    if (!r3.ok || !r3.value.recorded) throw new Error('expected recorded');
    expect(r3.value.event.push).toBeUndefined();
  });

  it('records catch_up events with no webhooks and passes empty webhookIds to channels', async () => {
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const logger = new RecordingLogger();
    const deliveries: AlertDelivery[] = [];
    const sink = createAlertSink({
      alertEvents,
      channels: [
        {
          async deliver(_event, delivery) {
            deliveries.push(delivery);
          },
        },
      ],
      logger,
    });

    const a1 = alerts.price.insert(
      makePriceAlertDraft({ delivery: { push: true, webhookIds: ['wh-1'] } }),
    );
    if (!a1.ok) throw new Error('insert failed');

    const r = sink.fire(makePriceFiring(a1.value, T0 + 1_000, 'catch_up'));
    if (!r.ok || !r.value.recorded) throw new Error('expected recorded');
    expect(r.value.event.origin).toBe('catch_up');
    expect(r.value.event.webhooks).toEqual([]);
    expect(r.value.event.push).toEqual({ state: 'pending', attempts: 0, devices: 0 });

    await sink.flush();
    expect(deliveries).toEqual([{ push: true, webhookIds: [] }]);
  });

  it('delivers nowhere when recording fails (revision conflict, not_found, duplicate dedupeKey, storage fault)', async () => {
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const logger = new RecordingLogger();
    let deliveredCount = 0;
    const sink = createAlertSink({
      alertEvents,
      channels: [
        {
          async deliver() {
            deliveredCount += 1;
          },
        },
      ],
      logger,
    });

    // 1. Revision conflict -> refused, zero deliveries.
    const a1 = alerts.price.insert(makePriceAlertDraft());
    if (!a1.ok) throw new Error('insert failed');
    alerts.price.update({ ...a1.value, note: 'changed concurrently' }, 0);
    const conflict = sink.fire(makePriceFiring(a1.value, T0 + 1_000));
    expect(conflict).toEqual({ ok: false, error: { code: 'revision_conflict', revision: 1 } });

    // 2. Deleted alert -> not_found, zero deliveries.
    alerts.price.remove(a1.value.id, 1);
    const missing = sink.fire(makePriceFiring({ ...a1.value, revision: 1 }, T0 + 2_000));
    expect(missing).toEqual({ ok: false, error: { code: 'not_found' } });

    await sink.flush();
    expect(deliveredCount).toBe(0);

    // 3. Pine dedupeKey repeat -> recorded: false, delivered only on the first recording.
    const pine = alerts.pine.insert(makePineAlertDraft());
    if (!pine.ok) throw new Error('insert pine failed');
    const { revision: _r, ...pineUnrev } = pine.value;
    const pineFiring: AlertFiring = {
      kind: 'pine',
      alert: { ...pineUnrev, lastTriggeredAt: T0 + 3_000 },
      basedOn: 0,
      dedupeKey: 'pine:1:bar:100:once_per_bar',
      event: {
        kind: 'pine',
        at: T0 + 3_000,
        origin: 'live',
        title: 'RSI Cross · BTCUSDT · 1h',
        message: 'cross',
        alertId: pine.value.id,
        market: BTC,
        timeframe: '1h',
        scriptName: 'RSI Cross',
        barTime: T0,
      },
    };
    const firstPine = sink.fire(pineFiring);
    expect(firstPine.ok && firstPine.value.recorded).toBe(true);
    const secondPine = sink.fire({ ...pineFiring, basedOn: 1 });
    expect(secondPine).toEqual({ ok: true, value: { recorded: false } });
    await sink.flush();
    expect(deliveredCount).toBe(1);

    // 4. Storage fault -> refused, zero new deliveries.
    alertEvents.fault = 'failed';
    const a2 = alerts.price.insert(makePriceAlertDraft());
    if (!a2.ok) throw new Error('insert failed');
    const faulted = sink.fire(makePriceFiring(a2.value, T0 + 4_000));
    expect(faulted).toEqual({
      ok: false,
      error: { code: 'storage_unavailable', reason: 'failed' },
    });
    await sink.flush();
    expect(deliveredCount).toBe(1);
  });

  it('isolates a throwing channel so other channels still receive the event', async () => {
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const logger = new RecordingLogger();
    const received: string[] = [];

    const sink = createAlertSink({
      alertEvents,
      channels: [
        {
          async deliver() {
            throw new Error('channel exploded');
          },
        },
        {
          async deliver(event) {
            received.push(event.id);
          },
        },
      ],
      logger,
    });

    const a1 = alerts.price.insert(makePriceAlertDraft());
    if (!a1.ok) throw new Error('insert failed');
    const res = sink.fire(makePriceFiring(a1.value, T0 + 1_000));
    if (!res.ok || !res.value.recorded) throw new Error('expected recorded');

    await sink.flush();
    expect(received).toEqual([res.value.event.id]);
    expect(logger.entries.some((entry) => entry.level === 'error')).toBe(true);
  });
});

describe('in-app BannerChannel over WsHub', () => {
  it('broadcasts alert events via WsHub while alertBanners and alertsEnabled are on, and stays silent when off', async () => {
    const clock = new ManualClock(T0);
    const logger = new RecordingLogger();
    const bus = new MemoryMarketBus();
    const hub = createWsHub({ marketBus: bus, clock, logger });
    const client = makeFakeClientSocket();
    hub.attach(client.socket, 'sess-1');

    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const settings = new MemorySettingsRepository();
    const sink = createAlertSink({
      alertEvents,
      settings,
      channels: [createBannerChannel({ hub, settings, logger })],
      logger,
    });

    const a1 = alerts.price.insert(makePriceAlertDraft({ frequency: 'every_time' }));
    if (!a1.ok) throw new Error('insert failed');

    // Default settings: alertsEnabled=true, alertBanners=true -> broadcasts.
    const r1 = sink.fire(makePriceFiring(a1.value, T0 + 1_000));
    if (!r1.ok || !r1.value.recorded) throw new Error('expected recorded');
    await sink.flush();
    expect(client.sent).toHaveLength(1);
    expect(JSON.parse(client.sent[0] ?? '')).toEqual({ type: 'alert', event: r1.value.event });

    // Turn alertBanners off -> silenced immediately.
    settings.save({ alertBanners: false }, 0);
    const r2 = sink.fire(makePriceFiring({ ...a1.value, revision: r1.value.revision }, T0 + 2_000));
    if (!r2.ok || !r2.value.recorded) throw new Error('expected recorded');
    await sink.flush();
    expect(client.sent).toHaveLength(1);

    // Turn alertBanners back on, master alertsEnabled off -> still silenced.
    settings.save({ alertsEnabled: false, alertBanners: true }, 1);
    const r3 = sink.fire(makePriceFiring({ ...a1.value, revision: r2.value.revision }, T0 + 3_000));
    if (!r3.ok || !r3.value.recorded) throw new Error('expected recorded');
    await sink.flush();
    expect(client.sent).toHaveLength(1);

    // Both back on -> broadcasts again.
    settings.save({ alertsEnabled: true, alertBanners: true }, 2);
    const r4 = sink.fire(makePriceFiring({ ...a1.value, revision: r3.value.revision }, T0 + 4_000));
    if (!r4.ok || !r4.value.recorded) throw new Error('expected recorded');
    await sink.flush();
    expect(client.sent).toHaveLength(2);
    expect(JSON.parse(client.sent[1] ?? '')).toEqual({ type: 'alert', event: r4.value.event });
  });
});

describe('Alert event HTTP routes (events, markSeen, clearEvents)', () => {
  it('pages events, filters by kind/alertId, tracks seen monotonically, clears history, and enforces 401 without session', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const sink = createAlertSink({ alertEvents, logger: new RecordingLogger() });

    const p1 = alerts.price.insert(makePriceAlertDraft({ frequency: 'every_time' }));
    const p2 = alerts.pine.insert(makePineAlertDraft());
    if (!p1.ok || !p2.ok) throw new Error('seed failed');

    const f1 = sink.fire(makePriceFiring(p1.value, T0 + 1_000));
    if (!f1.ok || !f1.value.recorded) throw new Error('fire 1 failed');
    const f2 = sink.fire(makePriceFiring({ ...p1.value, revision: f1.value.revision }, T0 + 3_000));
    if (!f2.ok || !f2.value.recorded) throw new Error('fire 2 failed');

    const { revision: _pr, ...pineUnrev } = p2.value;
    const f3 = sink.fire({
      kind: 'pine',
      alert: { ...pineUnrev, lastTriggeredAt: T0 + 2_000 },
      basedOn: 0,
      event: {
        kind: 'pine',
        at: T0 + 2_000,
        origin: 'live',
        title: 'RSI Cross · BTCUSDT · 1h',
        message: 'cross',
        alertId: p2.value.id,
        market: BTC,
        timeframe: '1h',
        scriptName: 'RSI Cross',
        barTime: T0,
      },
    });
    if (!f3.ok || !f3.value.recorded) throw new Error('fire 3 failed');

    const srv = await signedInApp(clock, { alerts, alertEvents });
    try {
      // Unauthenticated -> 401 on every event route.
      for (const req of [
        { method: 'GET' as const, url: '/api/alerts/events' },
        {
          method: 'POST' as const,
          url: '/api/alerts/events/seen',
          headers: srv.origin,
          payload: { through: T0 },
        },
        { method: 'DELETE' as const, url: '/api/alerts/events', headers: srv.origin },
      ]) {
        const res = await srv.app.inject(req);
        expect(res.statusCode, `${req.method} ${req.url}`).toBe(401);
        expect(Problem.parse(res.json()).code).toBe('unauthenticated');
      }

      // Page newest first with limit=2.
      const page1Res = await srv.app.inject({
        method: 'GET',
        url: '/api/alerts/events?limit=2',
        headers: srv.headers,
      });
      expect(page1Res.statusCode).toBe(200);
      const page1 = AlertEventPage.parse(page1Res.json());
      expect(page1.items.map((e) => e.at)).toEqual([T0 + 3_000, T0 + 2_000]);
      expect(page1.unseenCount).toBe(3);
      expect(page1.lastSeenAt).toBeUndefined();
      expect(page1.nextCursor).toBeDefined();

      // Next page via cursor.
      const page2Res = await srv.app.inject({
        method: 'GET',
        url: `/api/alerts/events?limit=2&cursor=${encodeURIComponent(page1.nextCursor ?? '')}`,
        headers: srv.headers,
      });
      expect(page2Res.statusCode).toBe(200);
      const page2 = AlertEventPage.parse(page2Res.json());
      expect(page2.items.map((e) => e.at)).toEqual([T0 + 1_000]);
      expect(page2.nextCursor).toBeUndefined();

      // Filter by kind and alertId.
      const priceOnly = await srv.app.inject({
        method: 'GET',
        url: `/api/alerts/events?kind=price&alertId=${encodeURIComponent(p1.value.id)}`,
        headers: srv.headers,
      });
      expect(priceOnly.statusCode).toBe(200);
      expect(AlertEventPage.parse(priceOnly.json()).items).toHaveLength(2);

      // alertId without kind -> 400 invalid_request.
      const badQuery = await srv.app.inject({
        method: 'GET',
        url: `/api/alerts/events?alertId=${encodeURIComponent(p1.value.id)}`,
        headers: srv.headers,
      });
      expect(badQuery.statusCode).toBe(400);
      expect(Problem.parse(badQuery.json()).code).toBe('invalid_request');

      // Mark seen through T0 + 2_000 -> 1 unseen remains (at T0 + 3_000).
      const seen1 = await srv.app.inject({
        method: 'POST',
        url: '/api/alerts/events/seen',
        headers: srv.headers,
        payload: { through: T0 + 2_000 },
      });
      expect(seen1.statusCode).toBe(200);
      expect(AlertUnseen.parse(seen1.json())).toEqual({
        unseenCount: 1,
        lastSeenAt: T0 + 2_000,
      });

      // Older `through` does not move lastSeenAt backwards.
      const seenOlder = await srv.app.inject({
        method: 'POST',
        url: '/api/alerts/events/seen',
        headers: srv.headers,
        payload: { through: T0 },
      });
      expect(seenOlder.statusCode).toBe(200);
      expect(AlertUnseen.parse(seenOlder.json())).toEqual({
        unseenCount: 1,
        lastSeenAt: T0 + 2_000,
      });

      // Clear events -> 204, history empty, lastSeenAt kept.
      const cleared = await srv.app.inject({
        method: 'DELETE',
        url: '/api/alerts/events',
        headers: srv.headers,
      });
      expect(cleared.statusCode).toBe(204);

      const afterClear = await srv.app.inject({
        method: 'GET',
        url: '/api/alerts/events',
        headers: srv.headers,
      });
      expect(afterClear.statusCode).toBe(200);
      expect(AlertEventPage.parse(afterClear.json())).toEqual({
        items: [],
        unseenCount: 0,
        lastSeenAt: T0 + 2_000,
      });
    } finally {
      await srv.close();
    }
  });
});
