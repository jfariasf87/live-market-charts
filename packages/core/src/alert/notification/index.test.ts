// Ported from DegenView src/model/alert/notification.rs (GPL-3.0-only).
import {
  type AlertEventOrigin,
  type PushOutcome,
  PushOutcome as PushOutcomeSchema,
} from '@md/protocol/alert';
import { describe, expect, it } from 'vitest';
import {
  type AlertNotificationSettings,
  bannersEnabled,
  beginDeliveryAttempt,
  DEFAULT_ALERT_NOTIFICATION_SETTINGS,
  deliveredOutcome,
  failedDelivery,
  initialPushOutcome,
  MAXIMUM_DELIVERY_ATTEMPTS,
  needsDelivery,
  type PriceAlertNotificationEvent,
  pendingDeliveries,
  priceAlertNotification,
  pushNotificationsEnabled,
  retryDelaySecs,
  scriptAlertNotification,
  suppressedDelivery,
} from './index.ts';

function sampleEvent(origin: AlertEventOrigin): PriceAlertNotificationEvent {
  return {
    id: '42',
    alertId: '7',
    symbol: 'BTC',
    origin,
    currency: 'usd',
    condition: { kind: 'crossing_up', level: 70_000.0 },
  };
}

describe('alert notification (notification.rs)', () => {
  it('a_price_alert_says_what_fired_and_at_what_level', () => {
    const content = priceAlertNotification(
      sampleEvent('live'),
      DEFAULT_ALERT_NOTIFICATION_SETTINGS,
    );
    expect(content.title).toBe('BTC price alert');
    expect(content.body).toBe('Reached $70,000.00');
    expect(content.identifier).toBe('42');
    expect(content.sound).toBe(true);
    expect(content.userInfo).toEqual([
      ['alertID', '7'],
      ['eventID', '42'],
    ]);
  });

  it('a_late_alert_says_so', () => {
    const content = priceAlertNotification(
      sampleEvent('catch_up'),
      DEFAULT_ALERT_NOTIFICATION_SETTINGS,
    );
    expect(content.title).toBe('Delayed BTC price alert');
  });

  it('the_sound_setting_is_respected', () => {
    const quiet: AlertNotificationSettings = {
      ...DEFAULT_ALERT_NOTIFICATION_SETTINGS,
      alertSound: false,
    };
    expect(priceAlertNotification(sampleEvent('live'), quiet).sound).toBe(false);
    expect(scriptAlertNotification('1', '2', 't', 'm', quiet).sound).toBe(false);
  });

  it('a_script_alert_defaults_its_body_and_carries_the_subscription', () => {
    const content = scriptAlertNotification(
      '9',
      '3',
      'Trend · BTCUSDT 1h',
      '',
      DEFAULT_ALERT_NOTIFICATION_SETTINGS,
    );
    expect([content.title, content.body]).toEqual(['Trend · BTCUSDT 1h', 'Alert']);
    expect(content.identifier).toBe('9');
    expect(content.userInfo).toEqual([['pineAlertSubscriptionID', '3']]);
    expect(
      scriptAlertNotification('9', '3', 't', 'Crossed!', DEFAULT_ALERT_NOTIFICATION_SETTINGS).body,
    ).toBe('Crossed!');
  });

  it('the_master_switch_silences_everything_and_each_channel_has_its_own', () => {
    const on = DEFAULT_ALERT_NOTIFICATION_SETTINGS;
    expect(pushNotificationsEnabled(on) && bannersEnabled(on)).toBe(true);

    const masterOff: AlertNotificationSettings = { ...on, alertsEnabled: false };
    expect(!pushNotificationsEnabled(masterOff) && !bannersEnabled(masterOff)).toBe(true);

    const noPush: AlertNotificationSettings = { ...on, alertPush: false };
    expect(!pushNotificationsEnabled(noPush) && bannersEnabled(noPush)).toBe(true);

    const noBanner: AlertNotificationSettings = { ...on, alertBanners: false };
    expect(pushNotificationsEnabled(noBanner) && !bannersEnabled(noBanner)).toBe(true);
  });

  it('the_retry_delay_doubles_to_a_fifteen_minute_cap', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7, 8].map(retryDelaySecs);
    expect(delays).toEqual([30, 60, 120, 240, 480, 900, 900, 900]);
    expect(retryDelaySecs(0xffff_ffff)).toBe(900);
  });

  it('a_failed_delivery_is_retried_only_once_it_is_due', () => {
    let record = initialPushOutcome();
    expect(needsDelivery(record, 0)).toBe(true);

    record = failedDelivery(beginDeliveryAttempt(record, 1_000), 'boom', 1_000);
    expect(PushOutcomeSchema.parse(record)).toEqual(record);
    expect(record.state).toBe('failed');
    expect(record.error).toBe('boom');
    expect(record.nextRetryAt).toBe(31_000);
    expect(needsDelivery(record, 30_999)).toBe(false);
    expect(needsDelivery(record, 31_000)).toBe(true);

    // A failure with no retry time is due at once rather than stranded.
    const noRetryTime: PushOutcome = {
      state: 'failed',
      attempts: record.attempts,
      devices: record.devices,
      error: record.error,
    };
    expect(needsDelivery(noRetryTime, 0)).toBe(true);
  });

  it('delivered_and_suppressed_are_final', () => {
    const attempted = beginDeliveryAttempt(initialPushOutcome(), 5);
    expect(attempted.attempts).toBe(1);
    expect(attempted.lastAttemptAt).toBe(5);

    const done = deliveredOutcome(failedDelivery(attempted, 'earlier', 5));
    expect(PushOutcomeSchema.parse(done)).toEqual(done);
    expect(done.state).toBe('delivered');
    expect([done.error, done.nextRetryAt]).toEqual([undefined, undefined]);
    expect(needsDelivery(done, Number.MAX_SAFE_INTEGER)).toBe(false);

    const off = suppressedDelivery(initialPushOutcome());
    expect(PushOutcomeSchema.parse(off)).toEqual(off);
    expect(off.state).toBe('suppressed');
    expect(needsDelivery(off, Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  it('five_failures_give_up', () => {
    let record = initialPushOutcome();
    for (let attempt = 1; attempt <= MAXIMUM_DELIVERY_ATTEMPTS; attempt++) {
      record = failedDelivery(beginDeliveryAttempt(record, 0), 'no', 0);
      expect(PushOutcomeSchema.parse(record)).toEqual(record);
      const expected = attempt < MAXIMUM_DELIVERY_ATTEMPTS ? 'failed' : 'suppressed';
      expect(record.state, `attempt ${attempt}`).toBe(expected);
    }
    expect(needsDelivery(record, Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(record.attempts).toBe(5);
  });

  it('owed_deliveries_come_oldest_first_and_skip_the_settled', () => {
    const make = (
      id: string,
      at: number,
      state: PushOutcome['state'],
      nextRetryAt?: number,
    ): { readonly id: string; readonly at: number; readonly push: PushOutcome } => ({
      id,
      at,
      push: {
        state,
        attempts: 0,
        devices: 0,
        ...(state === 'failed' ? { error: 'err' } : {}),
        ...(nextRetryAt !== undefined ? { nextRetryAt } : {}),
      },
    });
    const history = [
      make('1', 300, 'pending'),
      make('2', 100, 'failed', 50),
      make('3', 200, 'failed', 9_999),
      make('4', 50, 'delivered'),
      make('5', 60, 'suppressed'),
    ];
    const ids = pendingDeliveries(history, 1_000).map((e) => e.id);
    expect(ids).toEqual(['2', '1']);
  });
});
