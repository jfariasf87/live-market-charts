import type { EntityId, EpochMs } from '@md/protocol/base';
import type { WebhookDelivery, WebhookDeliveryError, WebhookEndpoint } from '@md/protocol/webhook';
import type { DocumentStore, Page, PageRequest, SealedSecret, StoreResult } from '../store.ts';

/**
 * An endpoint as stored: its secret sealed beside it, so deleting the endpoint deletes the secret
 * and `secret.isSet` is whether one is there.
 */
export type StoredWebhookEndpoint = Omit<WebhookEndpoint, 'secret'> & {
  readonly secret?: SealedSecret;
};

/**
 * The right to send one trigger to one endpoint. An alert's delivery names its event; a test
 * names none and is never a repeat.
 */
export type DeliveryClaim = {
  readonly endpointId: EntityId;
  /** When the request goes out. */
  readonly at: EpochMs;
} & (
  | { readonly source: 'price' | 'pine'; readonly eventId: EntityId }
  | { readonly source: 'test'; readonly eventId?: never }
);

/** How a claimed attempt ended: answered 200–299, or why not. */
export type DeliveryResult =
  | { readonly state: 'delivered'; readonly statusCode: number; readonly durationMs: number }
  | {
      readonly state: 'failed';
      readonly error: WebhookDeliveryError;
      /** Present exactly when `error` is `http_failure`. */
      readonly statusCode?: number;
      readonly durationMs?: number;
    };

/** Delivery rows kept; claiming a new one prunes the oldest past it (DegenView's limit). */
export const WEBHOOK_DELIVERY_HISTORY_LIMIT = 5_000;

/**
 * Webhook endpoints and every delivery attempt (DegenView's `webhook_endpoint` document table and
 * `webhook_delivery`, whose `(source, event, endpoint)` key lets one trigger reach one endpoint
 * once). An attempt holds no URL, payload or response body: the resolved URL and headers carry
 * the secret.
 */
export interface WebhookRepository extends DocumentStore<StoredWebhookEndpoint> {
  /**
   * Claims a delivery before the request goes out: a `pending` row. Answers nothing when the
   * trigger already reached, or is reaching, the endpoint: whoever gets nothing must not send. An
   * owner that dies mid-request leaves the row `pending`, and it is never sent again, since the
   * request may have arrived. Retries of one attempt go under its one claim.
   */
  claimDelivery(claim: DeliveryClaim): StoreResult<WebhookDelivery | undefined>;
  /** Records how a claimed attempt ended. */
  finishDelivery(id: EntityId, result: DeliveryResult): StoreResult<WebhookDelivery, 'not_found'>;
  /** The endpoint's attempts, newest first. */
  deliveries(endpointId: EntityId, request: PageRequest): Page<WebhookDelivery>;
}
