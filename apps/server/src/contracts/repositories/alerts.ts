import type { PineAlert, PriceAlert } from '@md/protocol/alert';
import type { DocumentStore } from '../store.ts';

/**
 * Price alerts and Pine alerts, one document each (DegenView's alert snapshot for price alerts and
 * the `pine_alert_subscription` document table). The runners write what firing changes (`armed`,
 * `state`, `lastTriggeredAt`) at the revision they hold, so a user's edit and a firing never
 * overwrite each other; a firing is written together with its event (`AlertEventRepository`).
 */
export interface AlertRepository {
  readonly price: DocumentStore<PriceAlert>;
  readonly pine: DocumentStore<PineAlert>;
}
