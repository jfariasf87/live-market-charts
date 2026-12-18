import type { AlertEvent, AlertUnseen, PushOutcome } from '@md/protocol/alert';
import type { EntityId, EpochMs } from '@md/protocol/base';
import type { WebhookOutcome } from '@md/protocol/webhook';
import type {
  AlertEventFilter,
  AlertEventRepository,
  AlertSeen,
  FiringRecord,
  Recorded,
} from '../repositories/alert-events.ts';
import type { AlertRepository } from '../repositories/alerts.ts';
import type { Page, PageRequest, StorageFault, StoreResult } from '../store.ts';
import { ok, refused } from '../store.ts';
import { copy, IdSequence, pageOf, type Sequenced, unavailable } from './shared.ts';

/**
 * Alert events in memory, recording each firing into the alert store it is given; `fault` refuses
 * every write.
 */
export class MemoryAlertEventRepository implements AlertEventRepository {
  fault: StorageFault | undefined;
  readonly #alerts: AlertRepository;
  readonly #events = new Map<EntityId, Sequenced<AlertEvent>>();
  readonly #claimed = new Set<string>();
  readonly #ids = new IdSequence('alert-event');
  #seq = 0;
  #lastSeenAt: EpochMs | undefined;

  constructor(alerts: AlertRepository) {
    this.#alerts = alerts;
  }

  record(firing: FiringRecord): StoreResult<Recorded, 'not_found' | 'revision_conflict'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    if (firing.dedupeKey !== undefined && this.#claimed.has(firing.dedupeKey)) {
      return ok({ recorded: false });
    }
    const written =
      firing.kind === 'price'
        ? this.#alerts.price.update(firing.alert, firing.basedOn)
        : this.#alerts.pine.update(firing.alert, firing.basedOn);
    if (!written.ok) return refused(written.error);
    const event = { ...copy(firing.event), id: this.#ids.next() } as AlertEvent;
    this.#seq += 1;
    this.#events.set(event.id, { at: event.at, seq: this.#seq, item: event });
    if (firing.dedupeKey !== undefined) this.#claimed.add(firing.dedupeKey);
    return ok({ recorded: true, event: copy(event), revision: written.value.revision });
  }

  get(id: EntityId): AlertEvent | undefined {
    const row = this.#events.get(id);
    return row === undefined ? undefined : copy(row.item);
  }

  page(filter: AlertEventFilter, request: PageRequest): Page<AlertEvent> {
    const rows = [...this.#events.values()].filter(
      ({ item }) =>
        (filter.kind === undefined || item.kind === filter.kind) &&
        (filter.alertId === undefined || item.alertId === filter.alertId),
    );
    return pageOf(rows, request);
  }

  setPushOutcome(id: EntityId, outcome: PushOutcome): StoreResult<AlertEvent, 'not_found'> {
    return this.#change(id, (event) => ({ ...event, push: copy(outcome) }));
  }

  setWebhookOutcome(id: EntityId, outcome: WebhookOutcome): StoreResult<AlertEvent, 'not_found'> {
    return this.#change(id, (event) => {
      const same = (held: WebhookOutcome) => held.endpointId === outcome.endpointId;
      const webhooks = event.webhooks.some(same)
        ? event.webhooks.map((held) => (same(held) ? copy(outcome) : held))
        : [...event.webhooks, copy(outcome)];
      return { ...event, webhooks };
    });
  }

  seen(): AlertSeen {
    const lastSeenAt = this.#lastSeenAt;
    const unseenCount = [...this.#events.values()].filter(
      ({ at }) => lastSeenAt === undefined || at > lastSeenAt,
    ).length;
    return lastSeenAt === undefined ? { unseenCount } : { unseenCount, lastSeenAt };
  }

  markSeen(through: EpochMs): StoreResult<AlertUnseen> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const lastSeenAt = Math.max(this.#lastSeenAt ?? through, through);
    this.#lastSeenAt = lastSeenAt;
    return ok({ unseenCount: this.seen().unseenCount, lastSeenAt });
  }

  clear(): StoreResult<void> {
    if (this.fault !== undefined) return unavailable(this.fault);
    this.#events.clear();
    return ok(undefined);
  }

  #change(
    id: EntityId,
    change: (event: AlertEvent) => AlertEvent,
  ): StoreResult<AlertEvent, 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const row = this.#events.get(id);
    if (row === undefined) return refused({ code: 'not_found' });
    const event = change(row.item);
    this.#events.set(id, { ...row, item: event });
    return ok(copy(event));
  }
}
