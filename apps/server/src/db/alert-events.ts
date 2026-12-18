// What alerts did: events (DegenView's `alert_event`, here paged), the claims that admit one
// firing per key (`pine_alert_event`), and when the user last looked (`alerts.lastSeenAt`).
import { AlertEvent, type AlertUnseen, type PushOutcome } from '@md/protocol/alert';
import { type EntityId, EpochMs } from '@md/protocol/base';
import type { WebhookOutcome } from '@md/protocol/webhook';
import type {
  AlertEventFilter,
  AlertEventRepository,
  AlertSeen,
  FiringRecord,
  Recorded,
} from '../contracts/repositories/alert-events.ts';
import type { Page, PageRequest, StoreResult } from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import type { SqliteAlertRepository } from './documents.ts';
import { readKeyed, SETTING_KEYS, writeKeyed } from './keyed.ts';
import {
  type Context,
  checked,
  copyOf,
  newId,
  pageOf,
  payloadOf,
  readable,
  recordOf,
  unavailable,
  write,
} from './rows.ts';
import type { SqlRow, SqlValue } from './sqlite.ts';

/** An event row as the protocol has it; nothing when this version cannot read it. */
function eventOf(row: SqlRow): AlertEvent | undefined {
  return recordOf<AlertEvent>(AlertEvent, row.payload, { id: String(row.id) });
}

/**
 * History is append-only: an event this version cannot read is left out of every read (it still
 * counts as unseen: it fired) and is never a reason to refuse recording, marking or clearing.
 * Changing one (its delivery outcomes) is refused (`unreadable`), so it is never overwritten.
 */
export class SqliteAlertEventRepository implements AlertEventRepository {
  readonly #context: Context;
  readonly #alerts: SqliteAlertRepository;

  constructor(context: Context, alerts: SqliteAlertRepository) {
    this.#context = context;
    this.#alerts = alerts;
  }

  record(firing: FiringRecord): StoreResult<Recorded, 'not_found' | 'revision_conflict'> {
    return write(this.#context, 'alert.record', () => {
      const { database } = this.#context;
      if (
        firing.dedupeKey !== undefined &&
        database.get('SELECT 1 FROM alert_claim WHERE dedupe_key = ?', firing.dedupeKey) !==
          undefined
      ) {
        return ok({ recorded: false });
      }
      const written =
        firing.kind === 'price'
          ? this.#alerts.price.update(firing.alert, firing.basedOn)
          : this.#alerts.pine.update(firing.alert, firing.basedOn);
      if (!written.ok) return written;
      const event = { ...firing.event, id: newId() } as AlertEvent;
      const invalid = checked(this.#context, 'alert_event', AlertEvent, event);
      if (invalid !== undefined) return invalid;
      const payload = payloadOf(event);
      database.run(
        'INSERT INTO alert_event (id, kind, alert_id, at, payload) VALUES (?, ?, ?, ?, ?)',
        event.id,
        event.kind,
        event.alertId,
        event.at,
        payload,
      );
      if (firing.dedupeKey !== undefined) {
        database.run(
          'INSERT INTO alert_claim (dedupe_key, alert_id, at) VALUES (?, ?, ?)',
          firing.dedupeKey,
          event.alertId,
          event.at,
        );
      }
      return ok({
        recorded: true,
        event: copyOf<AlertEvent>(payload, { id: event.id }),
        revision: written.value.revision,
      });
    });
  }

  get(id: EntityId): AlertEvent | undefined {
    const row = this.#context.database.get('SELECT id, payload FROM alert_event WHERE id = ?', id);
    return row === undefined ? undefined : eventOf(row);
  }

  page(filter: AlertEventFilter, request: PageRequest): Page<AlertEvent> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (filter.kind !== undefined) {
      where.push('kind = ?');
      params.push(filter.kind);
    }
    if (filter.alertId !== undefined) {
      where.push('alert_id = ?');
      params.push(filter.alertId);
    }
    const sql = `SELECT seq, id, at, payload FROM alert_event WHERE ${where.join(' AND ') || '1'}`;
    return (
      pageOf(this.#context.database, { sql, params }, request, eventOf, 'skip') ?? { items: [] }
    );
  }

  setPushOutcome(id: EntityId, outcome: PushOutcome): StoreResult<AlertEvent, 'not_found'> {
    return this.#change(id, 'alert.push', (event) => ({ ...event, push: outcome }));
  }

  setWebhookOutcome(id: EntityId, outcome: WebhookOutcome): StoreResult<AlertEvent, 'not_found'> {
    return this.#change(id, 'alert.webhook', (event) => {
      const same = (held: WebhookOutcome) => held.endpointId === outcome.endpointId;
      const webhooks = event.webhooks.some(same)
        ? event.webhooks.map((held) => (same(held) ? outcome : held))
        : [...event.webhooks, outcome];
      return { ...event, webhooks };
    });
  }

  seen(): AlertSeen {
    const lastSeenAt = this.#lastSeenAt();
    const row =
      lastSeenAt === undefined
        ? this.#context.database.get('SELECT COUNT(*) AS count FROM alert_event')
        : this.#context.database.get(
            'SELECT COUNT(*) AS count FROM alert_event WHERE at > ?',
            lastSeenAt,
          );
    const unseenCount = Number(row?.count ?? 0);
    return lastSeenAt === undefined ? { unseenCount } : { unseenCount, lastSeenAt };
  }

  markSeen(through: EpochMs): StoreResult<AlertUnseen> {
    return write(this.#context, 'alert.seen', () => {
      const lastSeenAt = Math.max(this.#lastSeenAt() ?? through, through);
      writeKeyed(this.#context.database, SETTING_KEYS.alertsLastSeenAt, lastSeenAt, 0);
      return ok({ unseenCount: this.seen().unseenCount, lastSeenAt });
    });
  }

  clear(): StoreResult<void> {
    return write(this.#context, 'alert.clear', () => {
      this.#context.database.run('DELETE FROM alert_event');
      return ok(undefined);
    });
  }

  #lastSeenAt(): EpochMs | undefined {
    const held = readKeyed(this.#context.database, SETTING_KEYS.alertsLastSeenAt);
    return readable<EpochMs>(EpochMs, held?.value);
  }

  #change(
    id: EntityId,
    what: string,
    change: (event: AlertEvent) => AlertEvent,
  ): StoreResult<AlertEvent, 'not_found'> {
    return write(this.#context, what, () => {
      const row = this.#context.database.get(
        'SELECT id, payload FROM alert_event WHERE id = ?',
        id,
      );
      if (row === undefined) return refused({ code: 'not_found' });
      const held = eventOf(row);
      if (held === undefined) return unavailable('unreadable');
      const event = change(held);
      const invalid = checked(this.#context, 'alert_event', AlertEvent, event);
      if (invalid !== undefined) return invalid;
      const payload = payloadOf(event);
      this.#context.database.run('UPDATE alert_event SET payload = ? WHERE id = ?', payload, id);
      return ok(copyOf<AlertEvent>(payload, { id }));
    });
  }
}
