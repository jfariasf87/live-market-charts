import { WebhookDelivery } from '@md/protocol/webhook';
import { describe, expect, it } from 'vitest';
import { WEBHOOK_DELIVERY_HISTORY_LIMIT } from '../contracts/repositories/webhooks.ts';
import { BACKENDS, temporaryDataFile } from './test/backends.ts';
import { endpoint, HOUR, T0, value } from './test/fixtures.ts';

for (const backend of BACKENDS) {
  describe(`${backend.name} webhook deliveries`, () => {
    it('claims one trigger for one endpoint once, and a test every time', () => {
      const { webhooks } = backend.open().repositories;
      const claim = {
        endpointId: 'webhook-1',
        source: 'price',
        eventId: 'event-1',
        at: T0,
      } as const;
      const pending = value(webhooks.claimDelivery(claim));
      expect(pending).toEqual({ ...claim, id: pending?.id, state: 'pending' });
      expect(WebhookDelivery.parse(pending)).toEqual(pending);
      expect(webhooks.claimDelivery(claim)).toEqual({ ok: true, value: undefined });
      expect(value(webhooks.claimDelivery({ ...claim, endpointId: 'webhook-2' }))).toBeDefined();
      expect(value(webhooks.claimDelivery({ ...claim, source: 'pine' }))).toBeDefined();
      const test = { endpointId: 'webhook-1', source: 'test', at: T0 } as const;
      const first = value(webhooks.claimDelivery(test));
      const second = value(webhooks.claimDelivery(test));
      expect(first?.id).not.toBe(second?.id);
      expect(WebhookDelivery.parse(first)).not.toHaveProperty('eventId');
    });

    it('records how an attempt ended, and lists attempts newest first', () => {
      const { webhooks } = backend.open().repositories;
      const older = value(
        webhooks.claimDelivery({
          endpointId: 'webhook-1',
          source: 'price',
          eventId: 'e-1',
          at: T0,
        }),
      );
      const newer = value(
        webhooks.claimDelivery({ endpointId: 'webhook-1', source: 'test', at: T0 + HOUR }),
      );
      if (older === undefined || newer === undefined) throw new Error('not claimed');
      const delivered = value(
        webhooks.finishDelivery(older.id, { state: 'delivered', statusCode: 200, durationMs: 120 }),
      );
      expect(WebhookDelivery.parse(delivered)).toEqual({
        ...older,
        state: 'delivered',
        statusCode: 200,
        durationMs: 120,
      });
      const failed = value(
        webhooks.finishDelivery(newer.id, {
          state: 'failed',
          error: 'http_failure',
          statusCode: 500,
        }),
      );
      expect(WebhookDelivery.parse(failed)).toMatchObject({ state: 'failed', statusCode: 500 });
      expect(webhooks.finishDelivery('missing', { state: 'failed', error: 'timeout' })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      });
      const page = webhooks.deliveries('webhook-1', { limit: 1 });
      expect(page.items).toEqual([failed]);
      const rest = webhooks.deliveries('webhook-1', { limit: 1, cursor: page.nextCursor });
      expect(rest).toEqual({ items: [delivered] });
      expect(webhooks.deliveries('webhook-2', { limit: 10 })).toEqual({ items: [] });
    });

    // Over 5,000 writes: a few seconds alone, more while other checks share the machine (it
    // has taken 8.7 s), so it gets more than the default 5 s.
    it(`keeps the newest ${WEBHOOK_DELIVERY_HISTORY_LIMIT} attempts`, { timeout: 30_000 }, () => {
      const { webhooks } = backend.open().repositories;
      for (let index = 0; index <= WEBHOOK_DELIVERY_HISTORY_LIMIT; index += 1) {
        value(
          webhooks.claimDelivery({
            endpointId: 'webhook-1',
            source: 'price',
            eventId: `event-${index}`,
            at: T0 + index,
          }),
        );
      }
      const all = webhooks.deliveries('webhook-1', { limit: 500 });
      expect(all.items[0]?.eventId).toBe(`event-${WEBHOOK_DELIVERY_HISTORY_LIMIT}`);
      let count = 0;
      let page = all;
      for (;;) {
        count += page.items.length;
        if (page.nextCursor === undefined) break;
        page = webhooks.deliveries('webhook-1', { limit: 500, cursor: page.nextCursor });
      }
      expect(count).toBe(WEBHOOK_DELIVERY_HISTORY_LIMIT);
      expect(page.items.at(-1)?.eventId).toBe('event-1');
    });

    it('claims nothing while the disk fails, so nothing is sent', () => {
      const { repositories, faults } = backend.open();
      faults.failWrites();
      expect(
        repositories.webhooks.claimDelivery({ endpointId: 'webhook-1', source: 'test', at: T0 }),
      ).toEqual({ ok: false, error: { code: 'storage_unavailable', reason: 'failed' } });
    });
  });
}

describe('SQLite webhooks', () => {
  it('keep the sealed secret beside its endpoint, and a claim across a restart', () => {
    const file = temporaryDataFile();
    const first = file.open();
    const saved = value(first.webhooks.insert(endpoint));
    const claim = { endpointId: saved.id, source: 'price', eventId: 'event-1', at: T0 } as const;
    value(first.webhooks.claimDelivery(claim));
    first.close();
    const reopened = file.open();
    expect(reopened.webhooks.get(saved.id)?.secret).toBe('sealed:discord');
    expect(reopened.webhooks.claimDelivery(claim)).toEqual({ ok: true, value: undefined });
  });

  it('skip a delivery row they cannot read', () => {
    const store = temporaryDataFile().open();
    const kept = value(
      store.webhooks.claimDelivery({ endpointId: 'webhook-1', source: 'test', at: T0 }),
    );
    store.database.run(
      `INSERT INTO webhook_delivery (id, endpoint_id, source, at, state)
       VALUES ('newer', 'webhook-1', 'schedule', ?, 'pending')`,
      T0 + HOUR,
    );
    expect(store.webhooks.deliveries('webhook-1', { limit: 1 })).toEqual({ items: [kept] });
  });
});
