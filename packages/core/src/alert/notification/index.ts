// Ported from DegenView src/model/alert/notification.rs (GPL-3.0-only).
// Notification title/body text, user settings gates, and push delivery retry state machine.

import type {
  AlertCurrency,
  AlertEventOrigin,
  PriceAlertCondition,
  PushOutcome,
} from '@md/protocol/alert';
import type { EntityId, EpochMs } from '@md/protocol/base';
import { SETTINGS_DEFAULTS, type Settings } from '@md/protocol/settings';
import { formatAlertPrice } from '../index.ts';

/** A notification attempt is abandoned after this many failures. */
export const MAXIMUM_DELIVERY_ATTEMPTS = 5;
/** The longest the back-off between attempts grows to (15 minutes). */
const MAXIMUM_RETRY_DELAY_SECS = 900;

/** The alert-notification slice of `@md/protocol/settings`. */
export type AlertNotificationSettings = Pick<
  Required<Settings>,
  'alertsEnabled' | 'alertSound' | 'alertBanners' | 'alertPush'
>;

export const DEFAULT_ALERT_NOTIFICATION_SETTINGS: Readonly<AlertNotificationSettings> = {
  alertsEnabled: SETTINGS_DEFAULTS.alertsEnabled,
  alertSound: SETTINGS_DEFAULTS.alertSound,
  alertBanners: SETTINGS_DEFAULTS.alertBanners,
  alertPush: SETTINGS_DEFAULTS.alertPush,
};

/** What to hand the notification / Web Push delivery layer. */
export interface NotificationContent {
  readonly title: string;
  readonly body: string;
  /** Request identifier: the trigger's own id, so re-posting replaces rather than duplicates. */
  readonly identifier: string;
  readonly sound: boolean;
  /** Carried through so a click can find the alert. */
  readonly userInfo: readonly (readonly [string, string])[];
}

/** Whether push/OS notifications are shown at all: the master switch and the push switch. */
export function pushNotificationsEnabled(settings: AlertNotificationSettings): boolean {
  return settings.alertsEnabled && settings.alertPush;
}

/** Whether the in-app banner shows: the master switch and the banner switch. */
export function bannersEnabled(settings: AlertNotificationSettings): boolean {
  return settings.alertsEnabled && settings.alertBanners;
}

export interface PriceAlertNotificationEvent {
  readonly id: EntityId;
  readonly alertId: EntityId;
  readonly symbol: string;
  readonly origin: AlertEventOrigin;
  readonly currency: AlertCurrency;
  readonly condition: PriceAlertCondition;
}

/** "BTC price alert" / "Delayed BTC price alert" for one that was seen late. */
export function priceAlertTitle(
  event: Pick<PriceAlertNotificationEvent, 'symbol' | 'origin'>,
): string {
  return event.origin === 'catch_up'
    ? `Delayed ${event.symbol} price alert`
    : `${event.symbol} price alert`;
}

/** "Reached $70,000.00". */
export function priceAlertBody(
  event: Pick<PriceAlertNotificationEvent, 'currency' | 'condition'>,
): string {
  return `Reached ${formatAlertPrice(event.currency, event.condition.level)}`;
}

export function priceAlertNotification(
  event: PriceAlertNotificationEvent,
  settings: AlertNotificationSettings = DEFAULT_ALERT_NOTIFICATION_SETTINGS,
): NotificationContent {
  return {
    title: priceAlertTitle(event),
    body: priceAlertBody(event),
    identifier: event.id,
    sound: settings.alertSound,
    userInfo: [
      ['alertID', event.alertId],
      ['eventID', event.id],
    ],
  };
}

/**
 * A Pine script alert: the title names the script, symbol and timeframe; the body is the
 * message the script raised ("Alert" when it raised none).
 */
export function scriptAlertNotification(
  notificationId: EntityId,
  subscriptionId: EntityId,
  title: string,
  message: string,
  settings: AlertNotificationSettings = DEFAULT_ALERT_NOTIFICATION_SETTINGS,
): NotificationContent {
  return {
    title,
    body: message.length === 0 ? 'Alert' : message,
    identifier: notificationId,
    sound: settings.alertSound,
    userInfo: [['pineAlertSubscriptionID', subscriptionId]],
  };
}

// MARK: Delivery state machine (PushOutcome)

export function initialPushOutcome(): PushOutcome {
  return {
    state: 'pending',
    attempts: 0,
    devices: 0,
  };
}

/**
 * Seconds to wait before the next attempt after `attemptCount` failures: 30 s, 60 s,
 * 2 min… capped at 15 min.
 */
export function retryDelaySecs(attemptCount: number): number {
  const exponent = Math.min(Math.max(0, Math.trunc(attemptCount)), 30);
  return Math.min(2 ** exponent * 15, MAXIMUM_RETRY_DELAY_SECS);
}

/** A trigger still owed a notification: never tried, or failed and due for another go. */
export function needsDelivery(outcome: PushOutcome, nowMs: EpochMs): boolean {
  switch (outcome.state) {
    case 'pending':
      return true;
    case 'failed':
      return outcome.nextRetryAt === undefined || outcome.nextRetryAt <= nowMs;
    case 'delivered':
    case 'suppressed':
      return false;
  }
}

/** The triggers in `history` that are owed a push notification, oldest first. */
export function pendingDeliveries<T extends { readonly at: EpochMs; readonly push?: PushOutcome }>(
  history: readonly T[],
  nowMs: EpochMs,
): T[] {
  return history
    .filter((event) => event.push !== undefined && needsDelivery(event.push, nowMs))
    .sort((a, b) => a.at - b.at);
}

/** Notifications are switched off: the trigger is recorded as suppressed, not tried. */
export function suppressedDelivery(outcome: PushOutcome): PushOutcome {
  return {
    state: 'suppressed',
    attempts: outcome.attempts,
    devices: outcome.devices,
    ...(outcome.lastAttemptAt !== undefined ? { lastAttemptAt: outcome.lastAttemptAt } : {}),
    ...(outcome.error !== undefined ? { error: outcome.error } : {}),
  };
}

/** The outcome just before an attempt is made. */
export function beginDeliveryAttempt(outcome: PushOutcome, nowMs: EpochMs): PushOutcome {
  return {
    ...outcome,
    attempts: outcome.attempts + 1,
    lastAttemptAt: nowMs,
  };
}

/** The push service accepted the notification. */
export function deliveredOutcome(attempted: PushOutcome, devices?: number): PushOutcome {
  return {
    state: 'delivered',
    attempts: attempted.attempts,
    devices: devices ?? attempted.devices,
    ...(attempted.lastAttemptAt !== undefined ? { lastAttemptAt: attempted.lastAttemptAt } : {}),
  };
}

/**
 * The push service refused it: try again later, or give up (`suppressed`) after
 * `MAXIMUM_DELIVERY_ATTEMPTS`. Protocol `PushOutcome` forbids `nextRetryAt` when not `failed`,
 * so `suppressed` omits `nextRetryAt`.
 */
export function failedDelivery(attempted: PushOutcome, error: string, nowMs: EpochMs): PushOutcome {
  const giveUp = attempted.attempts >= MAXIMUM_DELIVERY_ATTEMPTS;
  if (giveUp) {
    return {
      state: 'suppressed',
      attempts: attempted.attempts,
      devices: attempted.devices,
      ...(attempted.lastAttemptAt !== undefined ? { lastAttemptAt: attempted.lastAttemptAt } : {}),
      error,
    };
  }
  return {
    state: 'failed',
    attempts: attempted.attempts,
    devices: attempted.devices,
    ...(attempted.lastAttemptAt !== undefined ? { lastAttemptAt: attempted.lastAttemptAt } : {}),
    error,
    nextRetryAt: nowMs + Math.trunc(retryDelaySecs(attempted.attempts) * 1_000),
  };
}
