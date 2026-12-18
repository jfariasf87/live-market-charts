// Ported from DegenView src/model/alert/engine.rs (GPL-3.0-only).
// HTTP route tests for price alerts (`listPrice`, `createPrice`, `getPrice`, `updatePrice`,
// `setPriceState`, `removePrice`) and end-to-end runner/sink/WsHub integration through `inject()`.
import {
  AlertEventPage,
  AlertUnseen,
  MAX_ALERTS,
  PriceAlert,
  type PriceAlertCreate,
  PriceAlertList,
} from '@md/protocol/alert';
import { SESSION_COOKIE } from '@md/protocol/auth';
import type { EpochMs, MarketRef } from '@md/protocol/base';
import { Problem } from '@md/protocol/errors';
import type { Quote } from '@md/protocol/market';
import { describe, expect, it } from 'vitest';
import { generateSessionToken, SESSION_TTL_MS } from '../../auth/session.ts';
import type { ServerConfig } from '../../config.ts';
import type { Lease, QuotesService } from '../../contracts/market.ts';
import type { SealedSecret } from '../../contracts/store.ts';
import { MemoryAlertEventRepository } from '../../contracts/testing/alert-events.ts';
import { MemoryAuthRepository } from '../../contracts/testing/auth.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { MemoryAlertRepository } from '../../contracts/testing/documents.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { MemoryMarketBus } from '../../contracts/testing/market-bus.ts';
import { MemorySettingsRepository } from '../../contracts/testing/settings.ts';
import { MemoryWebhookRepository } from '../../contracts/testing/webhooks.ts';
import { buildApp } from '../../http/app.ts';
import type { AppDeps } from '../../http/route.ts';
import { type ClientSocket, createWsHub } from '../../ws/hub.ts';
import { createAlertSink, createBannerChannel } from '../events/index.ts';
import { createPriceAlertRunner } from './runner.ts';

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

function makePayload(overrides?: Partial<PriceAlertCreate>): PriceAlertCreate {
  return {
    market: BTC,
    symbol: 'BTC',
    name: 'Bitcoin',
    condition: { kind: 'crossing_up', level: 100.0 },
    currency: 'usd',
    frequency: 'once',
    delivery: { push: true, webhookIds: [] },
    ...overrides,
  };
}

class FakeQuotes implements QuotesService {
  readonly #leases = new Map<number, readonly MarketRef[]>();
  readonly #current = new Map<string, Quote>();
  #seq = 0;

  lease(markets: readonly MarketRef[]): Lease {
    this.#seq += 1;
    const id = this.#seq;
    this.#leases.set(id, [...markets]);
    return {
      release: () => {
        this.#leases.delete(id);
      },
    };
  }

  setQuote(quote: Quote): void {
    this.#current.set(`${quote.market.source}:${quote.market.symbol}`, quote);
  }

  current(markets: readonly MarketRef[]): Quote[] {
    return markets.map(
      (market) =>
        this.#current.get(`${market.source}:${market.symbol}`) ?? {
          market,
          freshness: 'unavailable' as const,
        },
    );
  }

  async request(markets: readonly MarketRef[]): Promise<Quote[]> {
    return this.current(markets);
  }

  get activeLeases(): number {
    return this.#leases.size;
  }
}

describe('price alert HTTP routes', () => {
  it('requires a session (401) on every price alert route', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const srv = await signedInApp(clock, { alerts, alertEvents });
    try {
      const requests = [
        { method: 'GET' as const, url: '/api/alerts/price' },
        {
          method: 'POST' as const,
          url: '/api/alerts/price',
          headers: srv.origin,
          payload: makePayload(),
        },
        { method: 'GET' as const, url: '/api/alerts/price/pa-1' },
        {
          method: 'PUT' as const,
          url: '/api/alerts/price/pa-1',
          headers: srv.origin,
          payload: { revision: 0, ...makePayload() },
        },
        {
          method: 'POST' as const,
          url: '/api/alerts/price/pa-1/state',
          headers: srv.origin,
          payload: { revision: 0, state: 'paused' },
        },
        {
          method: 'DELETE' as const,
          url: '/api/alerts/price/pa-1?revision=0',
          headers: srv.origin,
        },
      ];
      for (const req of requests) {
        const res = await srv.app.inject(req);
        expect(res.statusCode, `${req.method} ${req.url}`).toBe(401);
        expect(Problem.parse(res.json()).code).toBe('unauthenticated');
      }
    } finally {
      await srv.close();
    }
  });

  it('supports full CRUD, enforces 409 on stale revision, 404 on missing id, and 422 on unknown webhook', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const webhooks = new MemoryWebhookRepository();
    const knownHook = webhooks.insert({
      name: 'Hook',
      url: 'https://example.com/hook',
      method: 'POST',
      headers: [],
      isJson: false,
      enabled: true,
      secret: 'sealed:abc' as SealedSecret,
      createdAt: T0,
      updatedAt: T0,
    });
    if (!knownHook.ok) throw new Error('webhook insert failed');

    const srv = await signedInApp(clock, { alerts, alertEvents, webhooks });
    try {
      // Empty list initially.
      const empty = await srv.app.inject({
        method: 'GET',
        url: '/api/alerts/price',
        headers: srv.headers,
      });
      expect(empty.statusCode).toBe(200);
      expect(PriceAlertList.parse(empty.json())).toEqual({ alerts: [] });

      // Unknown webhook endpoint -> 422 unknown_webhook_endpoint.
      const badHook = await srv.app.inject({
        method: 'POST',
        url: '/api/alerts/price',
        headers: srv.headers,
        payload: makePayload({ delivery: { push: false, webhookIds: ['missing-hook'] } }),
      });
      expect(badHook.statusCode).toBe(422);
      expect(Problem.parse(badHook.json()).code).toBe('unknown_webhook_endpoint');

      // Create with valid webhook endpoint.
      const createdRes = await srv.app.inject({
        method: 'POST',
        url: '/api/alerts/price',
        headers: srv.headers,
        payload: makePayload({
          note: 'watch breakout',
          delivery: { push: true, webhookIds: [knownHook.value.id] },
        }),
      });
      expect(createdRes.statusCode).toBe(200);
      const created = PriceAlert.parse(createdRes.json());
      expect(created.revision).toBe(0);
      expect(created.state).toBe('active');
      expect(created.note).toBe('watch breakout');

      // Get by id, and 404 for unknown id.
      const got = await srv.app.inject({
        method: 'GET',
        url: `/api/alerts/price/${created.id}`,
        headers: srv.headers,
      });
      expect(got.statusCode).toBe(200);
      expect(PriceAlert.parse(got.json())).toEqual(created);

      const missing = await srv.app.inject({
        method: 'GET',
        url: '/api/alerts/price/does-not-exist',
        headers: srv.headers,
      });
      expect(missing.statusCode).toBe(404);
      expect(Problem.parse(missing.json()).code).toBe('not_found');

      // Update with valid revision bumps revision to 1 and strips omitted optional fields.
      await clock.advance(1_000);
      const updatedRes = await srv.app.inject({
        method: 'PUT',
        url: `/api/alerts/price/${created.id}`,
        headers: srv.headers,
        payload: {
          revision: 0,
          ...makePayload({
            condition: { kind: 'crossing_up', level: 105 },
            delivery: { push: false, webhookIds: [] },
          }),
        },
      });
      expect(updatedRes.statusCode).toBe(200);
      const updated = PriceAlert.parse(updatedRes.json());
      expect(updated.revision).toBe(1);
      expect(updated.condition).toEqual({ kind: 'crossing_up', level: 105 });
      expect(updated.note).toBeUndefined();

      // Stale revision on update -> 409 revision_conflict carrying current revision.
      const staleUpdate = await srv.app.inject({
        method: 'PUT',
        url: `/api/alerts/price/${created.id}`,
        headers: srv.headers,
        payload: {
          revision: 0,
          ...makePayload({ condition: { kind: 'crossing_up', level: 110 } }),
        },
      });
      expect(staleUpdate.statusCode).toBe(409);
      expect(Problem.parse(staleUpdate.json())).toMatchObject({
        code: 'revision_conflict',
        revision: 1,
      });

      // Stale revision on setPriceState -> 409 revision_conflict.
      const staleState = await srv.app.inject({
        method: 'POST',
        url: `/api/alerts/price/${created.id}/state`,
        headers: srv.headers,
        payload: { revision: 0, state: 'paused' },
      });
      expect(staleState.statusCode).toBe(409);
      expect(Problem.parse(staleState.json())).toMatchObject({
        code: 'revision_conflict',
        revision: 1,
      });

      // Valid pause -> revision 2.
      const pausedRes = await srv.app.inject({
        method: 'POST',
        url: `/api/alerts/price/${created.id}/state`,
        headers: srv.headers,
        payload: { revision: 1, state: 'paused' },
      });
      expect(pausedRes.statusCode).toBe(200);
      expect(PriceAlert.parse(pausedRes.json())).toMatchObject({
        state: 'paused',
        revision: 2,
      });

      // Stale revision on DELETE -> 409 revision_conflict.
      const staleDelete = await srv.app.inject({
        method: 'DELETE',
        url: `/api/alerts/price/${created.id}?revision=1`,
        headers: srv.headers,
      });
      expect(staleDelete.statusCode).toBe(409);
      expect(Problem.parse(staleDelete.json())).toMatchObject({
        code: 'revision_conflict',
        revision: 2,
      });

      // Valid DELETE -> 204 and list empty.
      const deleted = await srv.app.inject({
        method: 'DELETE',
        url: `/api/alerts/price/${created.id}?revision=2`,
        headers: srv.headers,
      });
      expect(deleted.statusCode).toBe(204);

      const listAfter = await srv.app.inject({
        method: 'GET',
        url: '/api/alerts/price',
        headers: srv.headers,
      });
      expect(PriceAlertList.parse(listAfter.json())).toEqual({ alerts: [] });
    } finally {
      await srv.close();
    }
  });

  // Ported DegenView `engine.rs` command & precondition tests mapped to REST routes.
  it('two_creates_planned_from_the_same_snapshot_make_one_alert', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const srv = await signedInApp(clock, { alerts });
    try {
      const payload = makePayload({ condition: { kind: 'crossing_up', level: 5.0 } });
      const first = await srv.app.inject({
        method: 'POST',
        url: '/api/alerts/price',
        headers: srv.headers,
        payload,
      });
      const second = await srv.app.inject({
        method: 'POST',
        url: '/api/alerts/price',
        headers: srv.headers,
        payload,
      });
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(409);
      expect(Problem.parse(second.json()).code).toBe('alert_duplicate');
      expect(alerts.price.list()).toHaveLength(1);
    } finally {
      await srv.close();
    }
  });

  it('a_burst_of_creates_cannot_pass_the_cap', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    // Seed MAX_ALERTS - 2 alerts directly, then burst 4 creates through HTTP.
    for (let i = 1; i <= MAX_ALERTS - 2; i++) {
      alerts.price.insert({
        ...makePayload({ condition: { kind: 'crossing_up', level: i } }),
        state: 'active',
        armed: true,
        createdAt: T0,
        updatedAt: T0,
      });
    }
    const srv = await signedInApp(clock, { alerts });
    try {
      const statuses: number[] = [];
      const codes: (string | undefined)[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await srv.app.inject({
          method: 'POST',
          url: '/api/alerts/price',
          headers: srv.headers,
          payload: makePayload({ condition: { kind: 'crossing_up', level: 10_000 + i } }),
        });
        statuses.push(res.statusCode);
        codes.push(res.statusCode === 200 ? undefined : Problem.parse(res.json()).code);
      }
      expect(statuses).toEqual([200, 200, 409, 409]);
      expect(codes).toEqual([undefined, undefined, 'alert_limit_reached', 'alert_limit_reached']);
      expect(alerts.price.list()).toHaveLength(MAX_ALERTS);
    } finally {
      await srv.close();
    }
  });

  it('a_second_edit_planned_from_the_same_alert_is_rejected_not_merged_over_the_first', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const srv = await signedInApp(clock, { alerts });
    try {
      const base = makePayload({ condition: { kind: 'crossing_up', level: 5.0 } });
      const created = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: '/api/alerts/price',
            headers: srv.headers,
            payload: base,
          })
        ).json(),
      );

      // Edit one changes the note; edit two (planned from the same revision 0) changes frequency.
      const one = await srv.app.inject({
        method: 'PUT',
        url: `/api/alerts/price/${created.id}`,
        headers: srv.headers,
        payload: { revision: 0, ...base, note: 'first' },
      });
      const two = await srv.app.inject({
        method: 'PUT',
        url: `/api/alerts/price/${created.id}`,
        headers: srv.headers,
        payload: { revision: 0, ...base, frequency: 'every_time' },
      });
      expect(one.statusCode).toBe(200);
      expect(two.statusCode).toBe(409);
      expect(Problem.parse(two.json())).toMatchObject({ code: 'revision_conflict', revision: 1 });

      const stored = alerts.price.get(created.id);
      expect(stored?.note).toBe('first');
      expect(stored?.frequency).toBe('once');
    } finally {
      await srv.close();
    }
  });

  it('an_edit_planned_before_a_delete_cannot_bring_the_alert_back', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const srv = await signedInApp(clock, { alerts });
    try {
      const base = makePayload({ condition: { kind: 'crossing_up', level: 5.0 } });
      const created = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: '/api/alerts/price',
            headers: srv.headers,
            payload: base,
          })
        ).json(),
      );

      const del = await srv.app.inject({
        method: 'DELETE',
        url: `/api/alerts/price/${created.id}?revision=0`,
        headers: srv.headers,
      });
      expect(del.statusCode).toBe(204);

      const lateEdit = await srv.app.inject({
        method: 'PUT',
        url: `/api/alerts/price/${created.id}`,
        headers: srv.headers,
        payload: { revision: 0, ...base, note: 'late' },
      });
      expect(lateEdit.statusCode).toBe(404);
      expect(Problem.parse(lateEdit.json()).code).toBe('not_found');
      expect(alerts.price.list()).toEqual([]);
    } finally {
      await srv.close();
    }
  });

  it('a_delete_after_an_edit_still_deletes_and_runtime_movement_does_not_reject_an_edit', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const quotes = new FakeQuotes();
    const bus = new MemoryMarketBus();
    const logger = new RecordingLogger();
    const sink = createAlertSink({ alertEvents, logger });
    const runner = createPriceAlertRunner({
      alerts,
      sink,
      quotes,
      marketBus: bus,
      clock,
      logger,
    });
    runner.start();

    const srv = await signedInApp(clock, { alerts, alertEvents, priceAlertRunner: runner });
    try {
      const base = makePayload({ condition: { kind: 'crossing_up', level: 5.0 } });
      const created = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: '/api/alerts/price',
            headers: srv.headers,
            payload: base,
          })
        ).json(),
      );

      // Runtime observes quotes moving armed/previousValue without firing -> revision stays 0.
      bus.publish({
        type: 'quote',
        quote: { market: BTC, freshness: 'live', last: 6.0, time: T0 + 10 },
      });
      bus.publish({
        type: 'quote',
        quote: { market: BTC, freshness: 'live', last: 4.0, time: T0 + 20 },
      });

      const edited = await srv.app.inject({
        method: 'PUT',
        url: `/api/alerts/price/${created.id}`,
        headers: srv.headers,
        payload: { revision: 0, ...base, note: 'ok' },
      });
      expect(edited.statusCode).toBe(200);
      expect(PriceAlert.parse(edited.json())).toMatchObject({ note: 'ok', revision: 1 });

      const del = await srv.app.inject({
        method: 'DELETE',
        url: `/api/alerts/price/${created.id}?revision=1`,
        headers: srv.headers,
      });
      expect(del.statusCode).toBe(204);
      expect(alerts.price.list()).toEqual([]);
      expect(quotes.activeLeases).toBe(0);
    } finally {
      runner.stop();
      await srv.close();
    }
  });

  it('an_edit_that_would_duplicate_another_alert_is_rejected', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const srv = await signedInApp(clock, { alerts });
    try {
      await srv.app.inject({
        method: 'POST',
        url: '/api/alerts/price',
        headers: srv.headers,
        payload: makePayload({ condition: { kind: 'crossing_up', level: 5.0 } }),
      });
      const b = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: '/api/alerts/price',
            headers: srv.headers,
            payload: makePayload({ condition: { kind: 'crossing_up', level: 6.0 } }),
          })
        ).json(),
      );

      const dup = await srv.app.inject({
        method: 'PUT',
        url: `/api/alerts/price/${b.id}`,
        headers: srv.headers,
        payload: {
          revision: b.revision,
          ...makePayload({ condition: { kind: 'crossing_up', level: 5.0 } }),
        },
      });
      expect(dup.statusCode).toBe(409);
      expect(Problem.parse(dup.json()).code).toBe('alert_duplicate');
    } finally {
      await srv.close();
    }
  });

  it('every_write_bumps_the_revision', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const srv = await signedInApp(clock, { alerts });
    try {
      const base = makePayload();
      const created = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: '/api/alerts/price',
            headers: srv.headers,
            payload: base,
          })
        ).json(),
      );
      expect(created.revision).toBe(0);

      const updated = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'PUT',
            url: `/api/alerts/price/${created.id}`,
            headers: srv.headers,
            payload: { revision: 0, ...base, note: 'v1' },
          })
        ).json(),
      );
      expect(updated.revision).toBe(1);

      const paused = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: `/api/alerts/price/${created.id}/state`,
            headers: srv.headers,
            payload: { revision: 1, state: 'paused' },
          })
        ).json(),
      );
      expect(paused.revision).toBe(2);
    } finally {
      await srv.close();
    }
  });

  it('identical_alerts_are_detected_but_not_against_themselves', async () => {
    const clock = new ManualClock(T0);
    const alerts = new MemoryAlertRepository();
    const srv = await signedInApp(clock, { alerts });
    try {
      const base = makePayload({ condition: { kind: 'crossing_up', level: 100.0 } });
      const first = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: '/api/alerts/price',
            headers: srv.headers,
            payload: base,
          })
        ).json(),
      );

      // Editing the alert itself with the same condition succeeds.
      const selfEdit = await srv.app.inject({
        method: 'PUT',
        url: `/api/alerts/price/${first.id}`,
        headers: srv.headers,
        payload: { revision: first.revision, ...base, note: 'same level' },
      });
      expect(selfEdit.statusCode).toBe(200);

      // Creating an identical twin (even with aliased Binance spelling BTC/USDT) fails 409.
      const twin = await srv.app.inject({
        method: 'POST',
        url: '/api/alerts/price',
        headers: srv.headers,
        payload: makePayload({
          market: { source: 'binance', symbol: 'BTC/USDT' },
          condition: { kind: 'crossing_up', level: 100.0 },
        }),
      });
      expect(twin.statusCode).toBe(409);
      expect(Problem.parse(twin.json()).code).toBe('alert_duplicate');

      // Different target level succeeds.
      const different = await srv.app.inject({
        method: 'POST',
        url: '/api/alerts/price',
        headers: srv.headers,
        payload: makePayload({ condition: { kind: 'crossing_up', level: 101.0 } }),
      });
      expect(different.statusCode).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it('wires HTTP routes, runner, AlertSink, and WsHub banner end-to-end across pause, resume, and fire', async () => {
    const clock = new ManualClock(T0);
    const logger = new RecordingLogger();
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const settings = new MemorySettingsRepository();
    const quotes = new FakeQuotes();
    const bus = new MemoryMarketBus();
    const hub = createWsHub({ marketBus: bus, clock, logger });
    const sentFrames: string[] = [];
    const clientSocket: ClientSocket = {
      readyState: 1,
      bufferedAmount: 0,
      send(data) {
        sentFrames.push(data);
      },
      close() {},
      terminate() {},
      onMessage() {},
      onClose() {},
      onError() {},
    };
    hub.attach(clientSocket, 'sess-1');

    const sink = createAlertSink({
      alertEvents,
      settings,
      channels: [createBannerChannel({ hub, settings, logger })],
      logger,
    });
    const runner = createPriceAlertRunner({
      alerts,
      sink,
      quotes,
      marketBus: bus,
      clock,
      logger,
    });
    runner.start();

    const srv = await signedInApp(clock, {
      alerts,
      alertEvents,
      settings,
      priceAlertRunner: runner,
    });
    try {
      // Create alert via HTTP -> runner immediately acquires lease.
      const created = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: '/api/alerts/price',
            headers: srv.headers,
            payload: makePayload({ condition: { kind: 'crossing_up', level: 100 } }),
          })
        ).json(),
      );
      expect(quotes.activeLeases).toBe(1);

      // Pause via HTTP -> releases lease.
      const paused = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: `/api/alerts/price/${created.id}/state`,
            headers: srv.headers,
            payload: { revision: 0, state: 'paused' },
          })
        ).json(),
      );
      expect(quotes.activeLeases).toBe(0);

      // Resume via HTTP while current quote is 120 -> re-armed afresh as disarmed (already above).
      quotes.setQuote({ market: BTC, freshness: 'live', last: 120, time: T0 });
      const resumed = PriceAlert.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: `/api/alerts/price/${created.id}/state`,
            headers: srv.headers,
            payload: { revision: paused.revision, state: 'active' },
          })
        ).json(),
      );
      expect(resumed.armed).toBe(false);
      expect(quotes.activeLeases).toBe(1);

      // Quote at 125 does not fire; dip to 90 re-arms; cross to 105 fires once and releases lease.
      bus.publish({
        type: 'quote',
        quote: { market: BTC, freshness: 'live', last: 125, time: T0 + 1_000 },
      });
      bus.publish({
        type: 'quote',
        quote: { market: BTC, freshness: 'live', last: 90, time: T0 + 2_000 },
      });
      await clock.advance(3_000);
      bus.publish({
        type: 'quote',
        quote: { market: BTC, freshness: 'live', last: 105, time: T0 + 3_000 },
      });

      await sink.flush();
      expect(quotes.activeLeases).toBe(0);
      expect(sentFrames).toHaveLength(1);

      // Event route shows the recorded event and unseenCount=1.
      const eventsPage = AlertEventPage.parse(
        (
          await srv.app.inject({
            method: 'GET',
            url: '/api/alerts/events',
            headers: srv.headers,
          })
        ).json(),
      );
      expect(eventsPage.items).toHaveLength(1);
      expect(eventsPage.unseenCount).toBe(1);
      expect(JSON.parse(sentFrames[0] ?? '')).toEqual({
        type: 'alert',
        event: eventsPage.items[0],
      });

      // Mark seen through the event's timestamp.
      const seen = AlertUnseen.parse(
        (
          await srv.app.inject({
            method: 'POST',
            url: '/api/alerts/events/seen',
            headers: srv.headers,
            payload: { through: T0 + 3_000 },
          })
        ).json(),
      );
      expect(seen).toEqual({ unseenCount: 0, lastSeenAt: T0 + 3_000 });
    } finally {
      runner.stop();
      await srv.close();
    }
  });

  /** The routes over a running runner, its sink and a bus, with BTC quoted live at `price`. */
  async function runnerApp(clock: ManualClock, price: number) {
    const logger = new RecordingLogger();
    const alerts = new MemoryAlertRepository();
    const alertEvents = new MemoryAlertEventRepository(alerts);
    const quotes = new FakeQuotes();
    quotes.setQuote({ market: BTC, freshness: 'live', last: price, time: clock.now() });
    const bus = new MemoryMarketBus();
    const sink = createAlertSink({ alertEvents, logger });
    const runner = createPriceAlertRunner({
      alerts,
      sink,
      quotes,
      marketBus: bus,
      clock,
      logger,
    });
    runner.start();
    const srv = await signedInApp(clock, { alerts, alertEvents, priceAlertRunner: runner });
    const call = async (method: 'POST' | 'PUT' | 'GET', url: string, payload?: object) =>
      (
        await srv.app.inject({
          method,
          url,
          headers: srv.headers,
          ...(payload === undefined ? {} : { payload }),
        })
      ).json();
    const quote = (last: number) =>
      bus.publish({
        type: 'quote',
        quote: { market: BTC, freshness: 'live', last, time: clock.now() },
      });
    const events = async () => AlertEventPage.parse(await call('GET', '/api/alerts/events')).items;
    return {
      quotes,
      runner,
      call,
      quote,
      events,
      close: async () => {
        runner.stop();
        await srv.close();
      },
    };
  }

  it('an edit reaches the runner: the new level fires, the old one is forgotten', async () => {
    const clock = new ManualClock(T0);
    const app = await runnerApp(clock, 90);
    try {
      const created = PriceAlert.parse(await app.call('POST', '/api/alerts/price', makePayload()));
      // Moved down to 95: 97 crosses the new level and not the old one, so only a runner that
      // was told of the edit fires (one still on 100 would neither fire nor find the conflict).
      const edited = PriceAlert.parse(
        await app.call('PUT', `/api/alerts/price/${created.id}`, {
          ...makePayload({ condition: { kind: 'crossing_up', level: 95 } }),
          revision: created.revision,
        }),
      );
      expect(edited.condition).toEqual({ kind: 'crossing_up', level: 95 });
      await clock.advance(1_000);
      app.quote(97);
      const [fired, ...more] = await app.events();
      expect(more).toEqual([]);
      expect(fired).toMatchObject({
        kind: 'price',
        alertId: created.id,
        condition: { kind: 'crossing_up', level: 95 },
        observedPrice: 97,
      });
    } finally {
      await app.close();
    }
  });

  it('resuming judges the price afresh: the next quote crosses from the price at resume', async () => {
    const clock = new ManualClock(T0);
    const app = await runnerApp(clock, 90);
    try {
      const created = PriceAlert.parse(await app.call('POST', '/api/alerts/price', makePayload()));
      const paused = PriceAlert.parse(
        await app.call('POST', `/api/alerts/price/${created.id}/state`, {
          revision: created.revision,
          state: 'paused',
        }),
      );
      // Resumed while the price is known to be 95, under the level: armed from there.
      await clock.advance(1_000);
      app.quotes.setQuote({ market: BTC, freshness: 'live', last: 95, time: clock.now() });
      const resumed = PriceAlert.parse(
        await app.call('POST', `/api/alerts/price/${created.id}/state`, {
          revision: paused.revision,
          state: 'active',
        }),
      );
      expect(resumed.armed).toBe(true);
      // The first quote after resuming crosses from 95, so it fires; it does not only find the side.
      await clock.advance(1_000);
      app.quote(105);
      const [fired, ...more] = await app.events();
      expect(more).toEqual([]);
      expect(fired).toMatchObject({ kind: 'price', alertId: created.id, observedPrice: 105 });
    } finally {
      await app.close();
    }
  });
});
