import type { EntityId } from '@md/protocol/base';
import type { WebhookDelivery } from '@md/protocol/webhook';
import {
  type DeliveryClaim,
  type DeliveryResult,
  type StoredWebhookEndpoint,
  WEBHOOK_DELIVERY_HISTORY_LIMIT,
  type WebhookRepository,
} from '../repositories/webhooks.ts';
import type { Page, PageRequest, StoreResult } from '../store.ts';
import { ok, refused } from '../store.ts';
import { MemoryDocumentStore } from './documents.ts';
import { copy, IdSequence, pageOf, type Sequenced, unavailable } from './shared.ts';

/** Webhook endpoints and their delivery attempts in memory; `fault` refuses every write. */
export class MemoryWebhookRepository
  extends MemoryDocumentStore<StoredWebhookEndpoint>
  implements WebhookRepository
{
  #deliveries: Sequenced<WebhookDelivery>[] = [];
  readonly #deliveryIds = new IdSequence('delivery');
  #seq = 0;

  constructor() {
    super('webhook');
  }

  claimDelivery(claim: DeliveryClaim): StoreResult<WebhookDelivery | undefined> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const claimed =
      claim.source !== 'test' &&
      this.#deliveries.some(
        ({ item }) =>
          item.source === claim.source &&
          item.eventId === claim.eventId &&
          item.endpointId === claim.endpointId,
      );
    if (claimed) return ok(undefined);
    const delivery: WebhookDelivery = {
      id: this.#deliveryIds.next(),
      endpointId: claim.endpointId,
      source: claim.source,
      ...(claim.source === 'test' ? {} : { eventId: claim.eventId }),
      at: claim.at,
      state: 'pending',
    };
    this.#seq += 1;
    this.#deliveries.push({ at: delivery.at, seq: this.#seq, item: delivery });
    if (this.#deliveries.length > WEBHOOK_DELIVERY_HISTORY_LIMIT) {
      this.#deliveries = this.#deliveries
        .toSorted((a, b) => b.at - a.at || b.seq - a.seq)
        .slice(0, WEBHOOK_DELIVERY_HISTORY_LIMIT);
    }
    return ok(copy(delivery));
  }

  finishDelivery(id: EntityId, result: DeliveryResult): StoreResult<WebhookDelivery, 'not_found'> {
    if (this.fault !== undefined) return unavailable(this.fault);
    const index = this.#deliveries.findIndex(({ item }) => item.id === id);
    const row = this.#deliveries[index];
    if (row === undefined) return refused({ code: 'not_found' });
    const { endpointId, source, eventId, at } = row.item;
    const finished: WebhookDelivery = {
      id,
      endpointId,
      source,
      ...(eventId === undefined ? {} : { eventId }),
      at,
      ...copy(result),
    };
    this.#deliveries[index] = { ...row, item: finished };
    return ok(copy(finished));
  }

  deliveries(endpointId: EntityId, request: PageRequest): Page<WebhookDelivery> {
    return pageOf(
      this.#deliveries.filter(({ item }) => item.endpointId === endpointId),
      request,
    );
  }
}
