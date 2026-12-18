// Webhook endpoints (a document table, the sealed secret beside each) and their delivery attempts
// (DegenView's `webhook_delivery` columns, whose unique key lets one trigger reach one endpoint
// once).
import type { EntityId } from '@md/protocol/base';
import { WebhookDelivery, WebhookEndpoint } from '@md/protocol/webhook';
import { z } from 'zod';
import {
  type DeliveryClaim,
  type DeliveryResult,
  type StoredWebhookEndpoint,
  WEBHOOK_DELIVERY_HISTORY_LIMIT,
  type WebhookRepository,
} from '../contracts/repositories/webhooks.ts';
import type { Page, PageRequest, StoreResult } from '../contracts/store.ts';
import { ok, refused } from '../contracts/store.ts';
import { SqliteDocumentStore } from './documents.ts';
import { type Context, checked, newId, pageOf, readable, write } from './rows.ts';
import type { SqlRow } from './sqlite.ts';

/** An endpoint as stored: the protocol's endpoint, with the sealed secret where `isSet` goes. */
const StoredEndpoint = z
  .looseObject({ secret: z.string().min(1).optional() })
  .transform(({ secret, ...endpoint }) => ({
    ...endpoint,
    secret: { isSet: secret !== undefined },
  }))
  .pipe(WebhookEndpoint);

const COLUMNS =
  'seq, id, endpoint_id, source, event_id, at, state, status_code, duration_ms, error';

/** A delivery row as the protocol has it; nothing when this version cannot read it. */
function deliveryOf(row: SqlRow): WebhookDelivery | undefined {
  const delivery = {
    id: String(row.id),
    endpointId: String(row.endpoint_id),
    source: row.source,
    ...(row.event_id === null ? {} : { eventId: String(row.event_id) }),
    at: Number(row.at),
    state: row.state,
    ...(row.status_code === null ? {} : { statusCode: Number(row.status_code) }),
    ...(row.duration_ms === null ? {} : { durationMs: Number(row.duration_ms) }),
    ...(row.error === null ? {} : { error: row.error }),
  };
  return readable<WebhookDelivery>(WebhookDelivery, delivery);
}

export class SqliteWebhookRepository
  extends SqliteDocumentStore<StoredWebhookEndpoint>
  implements WebhookRepository
{
  constructor(context: Context) {
    super(context, 'webhook_endpoint', StoredEndpoint);
  }

  claimDelivery(claim: DeliveryClaim): StoreResult<WebhookDelivery | undefined> {
    return write(this.context, 'webhook.claim', () => {
      const delivery: WebhookDelivery = {
        id: newId(),
        endpointId: claim.endpointId,
        source: claim.source,
        ...(claim.source === 'test' ? {} : { eventId: claim.eventId }),
        at: claim.at,
        state: 'pending',
      };
      const invalid = checked(this.context, 'webhook_delivery', WebhookDelivery, delivery);
      if (invalid !== undefined) return invalid;
      const { changes } = this.context.database.run(
        `INSERT INTO webhook_delivery (id, endpoint_id, source, event_id, at, state)
         VALUES (?, ?, ?, ?, ?, 'pending')
         ON CONFLICT (source, event_id, endpoint_id) DO NOTHING`,
        delivery.id,
        delivery.endpointId,
        delivery.source,
        delivery.eventId ?? null,
        delivery.at,
      );
      if (changes === 0) return ok(undefined);
      this.context.database.run(
        `DELETE FROM webhook_delivery WHERE seq IN (
           SELECT seq FROM webhook_delivery ORDER BY at DESC, seq DESC LIMIT -1 OFFSET ?
         )`,
        WEBHOOK_DELIVERY_HISTORY_LIMIT,
      );
      return ok(delivery);
    });
  }

  finishDelivery(id: EntityId, result: DeliveryResult): StoreResult<WebhookDelivery, 'not_found'> {
    return write(this.context, 'webhook.finish', () => {
      const row = this.context.database.get(
        `SELECT ${COLUMNS} FROM webhook_delivery WHERE id = ?`,
        id,
      );
      if (row === undefined) return refused({ code: 'not_found' });
      const finished = {
        id,
        endpointId: String(row.endpoint_id),
        source: row.source,
        ...(row.event_id === null ? {} : { eventId: String(row.event_id) }),
        at: Number(row.at),
        ...result,
      };
      const invalid = checked(this.context, 'webhook_delivery', WebhookDelivery, finished);
      if (invalid !== undefined) return invalid;
      const failure = result.state === 'failed' ? result : undefined;
      this.context.database.run(
        `UPDATE webhook_delivery SET state = ?, status_code = ?, duration_ms = ?, error = ?
         WHERE id = ?`,
        result.state,
        result.statusCode ?? null,
        result.durationMs ?? null,
        failure?.error ?? null,
        id,
      );
      return ok(JSON.parse(JSON.stringify(finished)) as WebhookDelivery);
    });
  }

  deliveries(endpointId: EntityId, request: PageRequest): Page<WebhookDelivery> {
    return (
      pageOf(
        this.context.database,
        {
          sql: `SELECT ${COLUMNS} FROM webhook_delivery WHERE endpoint_id = ?`,
          params: [endpointId],
        },
        request,
        deliveryOf,
        'skip',
      ) ?? { items: [] }
    );
  }
}
