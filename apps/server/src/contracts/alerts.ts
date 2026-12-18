// Where fired alerts go: the price runner (S-05) and the Pine runner (S-06) hand each firing to the
// sink, which records it and then delivers it through the channels (S-05's banner, S-07's Web Push
// and webhooks).
import type { AlertDelivery, AlertEvent } from '@md/protocol/alert';
import type { AlertEventOf, FiringRecord, Recorded } from './repositories/alert-events.ts';
import type { StoreResult } from './store.ts';

/** An event before it is recorded and before anything is delivered. */
type Undelivered<Event> = Omit<Event, 'id' | 'push' | 'webhooks'>;

/** A firing as a runner hands it over: the alert's new state and the event, not yet delivered. */
export type AlertFiring =
  | (Omit<Extract<FiringRecord, { kind: 'price' }>, 'event'> & {
      readonly event: Undelivered<AlertEventOf<'price'>>;
    })
  | (Omit<Extract<FiringRecord, { kind: 'pine' }>, 'event'> & {
      readonly event: Undelivered<AlertEventOf<'pine'>>;
    });

/**
 * Where a fired price or Pine alert goes. DegenView's alert engine adds an `AlertTriggerEvent` to
 * the history and saves the snapshot before it notifies, and a webhook delivery is claimed before
 * its request goes out; here every firing is persisted first, then delivered.
 *
 * `fire` records the firing (`AlertEventRepository.record`) with its delivery outcomes set out:
 * `push` pending when the alert asks for Web Push (suppressed while the `alertsEnabled` or
 * `alertPush` setting is off), one pending webhook outcome per endpoint the alert names, and none
 * for a `catch_up` event, which is recorded and shown but never posted. Once recorded, the event
 * goes to every channel; delivery runs after `fire` returns and records its own outcomes, so a
 * slow endpoint never holds a runner up. A firing that is not recorded (a repeat, or an alert
 * deleted or changed meanwhile) is delivered nowhere.
 */
export interface AlertSink {
  fire(firing: AlertFiring): StoreResult<Recorded, 'not_found' | 'revision_conflict'>;
}

/**
 * One way an event reaches the user: the in-app banner (the browser socket's `alert` message,
 * while the `alertBanners` setting is on), Web Push, or the alert's webhooks (DegenView's
 * notification center posting and `service::webhook::delivery`). A channel records how its
 * delivery went on the event (`setPushOutcome`, `setWebhookOutcome`); a failure is an outcome,
 * never a rejection.
 */
export interface AlertChannel {
  deliver(event: AlertEvent, delivery: AlertDelivery): Promise<void>;
}
