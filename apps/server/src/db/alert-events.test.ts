import { AlertEvent, AlertUnseen, type PineAlert, PriceAlert } from '@md/protocol/alert';
import type { EpochMs } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import type { Repositories } from './store.ts';
import type { Opened } from './test/backends.ts';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { HOUR, pineAlert, pineEvent, priceAlert, priceEvent, T0, value } from './test/fixtures.ts';

/** A price alert and a Pine alert, and how each fires. */
function setUp({ alerts, alertEvents }: Repositories) {
  const price = value(alerts.price.insert(priceAlert));
  const pine = value(alerts.pine.insert(pineAlert));
  const firePrice = (alert: PriceAlert, at: EpochMs) =>
    alertEvents.record({
      kind: 'price',
      alert: { ...alert, armed: false, state: 'triggered', lastTriggeredAt: at },
      basedOn: alert.revision,
      event: priceEvent(alert.id, at),
    });
  const firePine = (alert: PineAlert, at: EpochMs, dedupeKey?: string) =>
    alertEvents.record({
      kind: 'pine',
      alert: { ...alert, lastTriggeredAt: at },
      basedOn: alert.revision,
      event: pineEvent(alert.id, at),
      ...(dedupeKey === undefined ? {} : { dedupeKey }),
    });
  return { alerts, events: alertEvents, price, pine, firePrice, firePine };
}

const KEY = 'pine-alert-1:7:bar-42:once_per_bar_close';

for (const backend of BACKENDS) {
  describe(`${backend.name} alert events`, () => {
    const open = (): Opened & ReturnType<typeof setUp> => {
      const opened = backend.open();
      return { ...opened, ...setUp(opened.repositories) };
    };

    it('records the alert’s new state and its event together', () => {
      const { alerts, events, price, firePrice } = open();
      const recorded = value(firePrice(price, T0 + HOUR));
      if (!recorded.recorded) throw new Error('not recorded');
      expect(recorded.revision).toBe(1);
      expect(AlertEvent.parse(recorded.event)).toEqual(recorded.event);
      expect(recorded.event).toEqual({ ...priceEvent(price.id, T0 + HOUR), id: recorded.event.id });
      expect(events.get(recorded.event.id)).toEqual(recorded.event);
      expect(PriceAlert.parse(alerts.price.get(price.id))).toMatchObject({
        revision: 1,
        state: 'triggered',
        armed: false,
        lastTriggeredAt: T0 + HOUR,
      });
    });

    it('records nothing for an alert changed or deleted meanwhile, as a value', () => {
      const { alerts, events, price, firePrice } = open();
      value(alerts.price.update({ ...price, state: 'paused' }, 0));
      expect(firePrice(price, T0 + HOUR)).toEqual({
        ok: false,
        error: { code: 'revision_conflict', revision: 1 },
      });
      value(alerts.price.remove(price.id, 1));
      expect(firePrice({ ...price, revision: 1 }, T0 + HOUR)).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
      expect(events.page({}, { limit: 10 }).items).toEqual([]);
    });

    it('records one firing per dedupe key, ever', () => {
      const { alerts, events, pine, firePine } = open();
      expect(value(firePine(pine, T0 + HOUR, KEY)).recorded).toBe(true);
      const held = alerts.pine.get(pine.id);
      if (held === undefined) throw new Error('alert gone');
      expect(value(firePine(held, T0 + HOUR, KEY))).toEqual({ recorded: false });
      expect(alerts.pine.get(pine.id)?.revision).toBe(1);
      value(events.clear());
      expect(value(firePine(held, T0 + HOUR, KEY))).toEqual({ recorded: false });
      expect(value(firePine(held, T0 + 2 * HOUR)).recorded).toBe(true);
    });

    it('claims no key for a firing it refused', () => {
      const { alerts, pine, firePine } = open();
      value(alerts.pine.update({ ...pine, state: 'paused' }, 0));
      expect(firePine(pine, T0 + HOUR, KEY).ok).toBe(false);
      expect(value(firePine({ ...pine, revision: 1 }, T0 + HOUR, KEY)).recorded).toBe(true);
    });

    it('pages newest first, by kind or by alert, without repeats as new events arrive', () => {
      const { events, price, pine, firePrice, firePine } = open();
      for (const hour of [1, 2, 3]) {
        value(firePrice({ ...price, revision: hour - 1 }, T0 + hour * HOUR));
      }
      value(firePine(pine, T0 + 4 * HOUR));
      const first = events.page({}, { limit: 2 });
      expect(first.items.map((event) => event.at)).toEqual([T0 + 4 * HOUR, T0 + 3 * HOUR]);
      expect(first.nextCursor).toBeDefined();
      // A newer event does not shift the pages after the cursor.
      value(firePine({ ...pine, revision: 1 }, T0 + 5 * HOUR));
      const second = events.page({}, { limit: 2, cursor: first.nextCursor });
      expect(second.items.map((event) => event.at)).toEqual([T0 + 2 * HOUR, T0 + HOUR]);
      expect(second.nextCursor).toBeUndefined();
      expect(events.page({ kind: 'pine' }, { limit: 10 }).items).toHaveLength(2);
      expect(events.page({ kind: 'price', alertId: price.id }, { limit: 10 }).items).toHaveLength(
        3,
      );
      expect(events.page({ kind: 'pine', alertId: price.id }, { limit: 10 }).items).toEqual([]);
      expect(events.page({}, { limit: 10, cursor: 'not-a-cursor' })).toEqual({ items: [] });
    });

    it('orders events of one moment by when they were recorded', () => {
      const { events, price, pine, firePrice, firePine } = open();
      value(firePine(pine, T0 + HOUR));
      value(firePrice(price, T0 + HOUR));
      const page = events.page({}, { limit: 1 });
      expect(page.items.map((event) => event.kind)).toEqual(['price']);
      expect(events.page({}, { limit: 5, cursor: page.nextCursor }).items).toHaveLength(1);
    });

    it('records each delivery’s outcome on its event', () => {
      const { events, price, firePrice } = open();
      const recorded = value(firePrice(price, T0 + HOUR));
      if (!recorded.recorded) throw new Error('not recorded');
      const { id } = recorded.event;
      value(events.setPushOutcome(id, { state: 'delivered', attempts: 1, devices: 2 }));
      value(
        events.setWebhookOutcome(id, {
          endpointId: 'webhook-1',
          state: 'delivered',
          statusCode: 204,
        }),
      );
      const updated = value(
        events.setWebhookOutcome(id, {
          endpointId: 'webhook-2',
          state: 'failed',
          error: 'timeout',
        }),
      );
      expect(AlertEvent.parse(updated)).toMatchObject({
        push: { state: 'delivered', attempts: 1, devices: 2 },
        webhooks: [
          { endpointId: 'webhook-1', state: 'delivered', statusCode: 204 },
          { endpointId: 'webhook-2', state: 'failed', error: 'timeout' },
        ],
      });
      expect(events.get(id)).toEqual(updated);
      expect(
        events.setPushOutcome('missing', { state: 'pending', attempts: 0, devices: 0 }),
      ).toEqual({ ok: false, error: { code: 'not_found' } });
    });

    it('counts what fired since the user last looked, and never un-sees', () => {
      const { events, price, firePrice } = open();
      value(firePrice(price, T0 + HOUR));
      value(firePrice({ ...price, revision: 1 }, T0 + 3 * HOUR));
      expect(events.seen()).toEqual({ unseenCount: 2 });
      const seen = value(events.markSeen(T0 + 2 * HOUR));
      expect(AlertUnseen.parse(seen)).toEqual({ unseenCount: 1, lastSeenAt: T0 + 2 * HOUR });
      expect(value(events.markSeen(T0))).toEqual({ unseenCount: 1, lastSeenAt: T0 + 2 * HOUR });
      value(events.clear());
      expect(events.seen()).toEqual({ unseenCount: 0, lastSeenAt: T0 + 2 * HOUR });
    });

    it('records no firing while its alert’s table holds a row it cannot read', () => {
      const { alerts, events, price, faults, firePrice } = open();
      faults.unreadable({ kind: 'priceAlerts' });
      expect(firePrice(price, T0 + HOUR)).toEqual({
        ok: false,
        error: { code: 'storage_unavailable', reason: 'unreadable' },
      });
      expect(alerts.price.get(price.id)?.revision).toBe(0);
      expect(events.page({}, { limit: 10 }).items).toEqual([]);
    });

    it('refuses every write while the disk fails', () => {
      const { alerts, events, price, faults, firePrice } = open();
      faults.failWrites();
      const refusal = { ok: false, error: { code: 'storage_unavailable', reason: 'failed' } };
      expect(firePrice(price, T0 + HOUR)).toEqual(refusal);
      expect(alerts.price.get(price.id)?.revision).toBe(0);
      expect(events.markSeen(T0)).toEqual(refusal);
      expect(events.clear()).toEqual(refusal);
      expect(events.seen()).toEqual({ unseenCount: 0 });
    });
  });
}

describe('SQLite alert events', () => {
  function planted() {
    const store = temporaryDataFile().open();
    const fixture = setUp(store);
    const recorded = value(fixture.firePrice(fixture.price, T0 + HOUR));
    if (!recorded.recorded) throw new Error('not recorded');
    store.database.run(
      `INSERT INTO alert_event (id, kind, alert_id, at, payload)
       VALUES ('newer', 'price', ?, ?, ?)`,
      fixture.price.id,
      T0 + 2 * HOUR,
      JSON.stringify({ ...priceEvent(fixture.price.id, T0 + 2 * HOUR), origin: 'replay' }),
    );
    return { store, ...fixture, recorded: recorded.event };
  }

  it('skip an event they cannot read, and keep recording, marking and paging', () => {
    const { store, events, price, firePrice, recorded } = planted();
    expect(events.get('newer')).toBeUndefined();
    expect(events.page({}, { limit: 1 })).toEqual({ items: [recorded] });
    const later = value(firePrice({ ...price, revision: 1 }, T0 + 3 * HOUR));
    expect(later.recorded).toBe(true);
    expect(events.page({}, { limit: 5 }).items.map((event) => event.at)).toEqual([
      T0 + 3 * HOUR,
      T0 + HOUR,
    ]);
    expect(value(events.markSeen(T0)).lastSeenAt).toBe(T0);
    expect(store.database.get("SELECT id FROM alert_event WHERE id = 'newer'")).toBeDefined();
  });

  it('never overwrite an event they cannot read', () => {
    const { events } = planted();
    expect(events.setPushOutcome('newer', { state: 'delivered', attempts: 1, devices: 1 })).toEqual(
      { ok: false, error: { code: 'storage_unavailable', reason: 'unreadable' } },
    );
  });

  it('keep events, claims and when the user last looked across a restart', () => {
    const file = temporaryDataFile();
    const first = file.open();
    const { pine, firePine } = setUp(first);
    const recorded = value(firePine(pine, T0 + HOUR, KEY));
    value(first.alertEvents.markSeen(T0));
    first.close();
    const reopened = file.open();
    if (!recorded.recorded) throw new Error('not recorded');
    expect(reopened.alertEvents.get(recorded.event.id)).toEqual(recorded.event);
    expect(reopened.alertEvents.seen()).toEqual({ unseenCount: 1, lastSeenAt: T0 });
    const held = reopened.alerts.pine.get(pine.id);
    if (held === undefined) throw new Error('alert gone');
    expect(
      value(
        reopened.alertEvents.record({
          kind: 'pine',
          alert: held,
          basedOn: held.revision,
          event: pineEvent(pine.id, T0 + HOUR),
          dedupeKey: KEY,
        }),
      ),
    ).toEqual({ recorded: false });
  });
});
