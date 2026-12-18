// Web Push service (S-07): generates and persists VAPID keys once (private key sealed in the
// secrets vault), delivers alert notifications as an `AlertChannel`, prunes expired subscriptions
// on HTTP 404 and 410, and supports interactive test notifications per device.
import {
  beginDeliveryAttempt,
  deliveredOutcome,
  failedDelivery,
  initialPushOutcome,
  pushNotificationsEnabled,
  suppressedDelivery,
} from '@md/core/alert/notification';
import type { AlertDelivery, AlertEvent } from '@md/protocol/alert';
import type { EntityId } from '@md/protocol/base';
import type { PushTestResult } from '@md/protocol/push';
import { generateVAPIDKeys } from 'web-push';
import { resolveAlertNotificationSettings } from '../alerts/events/sink.ts';
import type { AlertChannel } from '../contracts/alerts.ts';
import type { Clock } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { AlertEventRepository } from '../contracts/repositories/alert-events.ts';
import type { PushRepository } from '../contracts/repositories/push.ts';
import type { SettingsRepository } from '../contracts/repositories/settings.ts';
import { isVaultError, type SecretVault } from '../secrets/index.ts';
import {
  createWebPushTransport,
  DEFAULT_VAPID_SUBJECT,
  PUSH_TIMEOUT_MS,
  type PushTransport,
} from './transport.ts';

export interface PlainVapidKeys {
  readonly publicKey: string;
  readonly privateKey: string;
}

export type VapidKeyError =
  | { readonly kind: 'vault_unavailable'; readonly message: string }
  | { readonly kind: 'vault_open_failed'; readonly message: string }
  | { readonly kind: 'storage_unavailable'; readonly message: string };

export type VapidKeyResult =
  | { readonly ok: true; readonly keys: PlainVapidKeys }
  | { readonly ok: false; readonly error: VapidKeyError };

export interface PushNotificationPayload {
  readonly title: string;
  readonly body: string;
  readonly tag: string;
  readonly data: {
    readonly url: string;
    readonly eventId?: EntityId;
    readonly alertId?: EntityId;
    readonly kind?: AlertEvent['kind'];
  };
}

export interface PushServiceOptions {
  readonly push: PushRepository;
  readonly alertEvents: AlertEventRepository;
  readonly settings?: Pick<SettingsRepository, 'read'>;
  readonly vault?: Pick<SecretVault, 'seal' | 'open'>;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly transport?: PushTransport;
  readonly vapidSubject?: string;
  readonly timeoutMs?: number;
  readonly generateKeys?: () => PlainVapidKeys;
}

export interface PushService {
  readonly push: PushRepository;
  readonly clock: Clock;
  readonly channel: AlertChannel;
  /** Returns the server's VAPID public key, generating and sealing a key pair on first use. */
  vapidPublicKey():
    | { readonly ok: true; readonly publicKey: string }
    | { readonly ok: false; readonly error: VapidKeyError };
  /** Sends a test notification to one registered device, or `undefined` when it does not exist. */
  sendTest(deviceId: EntityId): Promise<PushTestResult | undefined>;
}

/** Builds the in-app chart URL a push notification tap opens. */
export function chartUrlForEvent(event: AlertEvent): string {
  const params = new URLSearchParams({
    source: event.market.source,
    symbol: event.market.symbol,
  });
  if (event.kind === 'pine') {
    params.set('timeframe', event.timeframe);
  }
  return `/chart?${params.toString()}`;
}

/** Serializes the push payload read by the PWA service worker. */
export function buildPushPayload(event: AlertEvent): string {
  const payload: PushNotificationPayload = {
    title: event.title,
    body: event.message.length > 0 ? event.message : 'Alert',
    tag: event.id,
    data: {
      url: chartUrlForEvent(event),
      eventId: event.id,
      alertId: event.alertId,
      kind: event.kind,
    },
  };
  return JSON.stringify(payload);
}

/** Creates the Web Push service and its `AlertChannel`. */
export function createPushService(options: PushServiceOptions): PushService {
  const log = options.logger.child({ module: 'push' });
  const transport = options.transport ?? createWebPushTransport({ clock: options.clock });
  const vapidSubject = options.vapidSubject ?? DEFAULT_VAPID_SUBJECT;
  const timeoutMs = options.timeoutMs ?? PUSH_TIMEOUT_MS;
  const generateKeys = options.generateKeys ?? generateVAPIDKeys;
  let cachedKeys: PlainVapidKeys | undefined;

  const ensureVapidKeys = (): VapidKeyResult => {
    if (cachedKeys !== undefined) {
      return { ok: true, keys: cachedKeys };
    }
    if (options.vault === undefined) {
      return {
        ok: false,
        error: {
          kind: 'vault_unavailable',
          message: 'Secret storage is not configured for Web Push keys.',
        },
      };
    }

    const stored = options.push.vapidKeys();
    if (stored !== undefined) {
      const opened = options.vault.open(stored.privateKey);
      if (isVaultError(opened)) {
        log.error({ kind: opened.kind }, 'Could not decrypt stored VAPID private key');
        return {
          ok: false,
          error: {
            kind: 'vault_open_failed',
            message: 'The saved Web Push key could not be decrypted.',
          },
        };
      }
      cachedKeys = { publicKey: stored.publicKey, privateKey: opened };
      return { ok: true, keys: cachedKeys };
    }

    const generated = generateKeys();
    const sealed = options.vault.seal(generated.privateKey);
    const saved = options.push.saveVapidKeys({
      publicKey: generated.publicKey,
      privateKey: sealed,
    });
    if (!saved.ok) {
      log.error({ code: saved.error.code }, 'Could not save generated VAPID keys');
      return {
        ok: false,
        error: {
          kind: 'storage_unavailable',
          message: 'Could not save the Web Push keys.',
        },
      };
    }
    cachedKeys = { publicKey: generated.publicKey, privateKey: generated.privateKey };
    log.info('Generated and stored Web Push VAPID keys');
    return { ok: true, keys: cachedKeys };
  };

  const pruneDevice = (endpoint: string, deviceId: EntityId, statusCode: 404 | 410): void => {
    const pruned = options.push.removeByEndpoint(endpoint);
    if (!pruned.ok) {
      log.warn(
        { deviceId, statusCode, code: pruned.error.code },
        'Could not remove expired push subscription',
      );
      return;
    }
    log.info({ deviceId, statusCode }, 'Removed expired push subscription');
  };

  const channel: AlertChannel = {
    async deliver(event: AlertEvent, delivery: AlertDelivery): Promise<void> {
      if (!delivery.push) return;

      const notificationSettings = resolveAlertNotificationSettings(
        options.settings?.read().settings,
      );
      const baseOutcome = event.push ?? initialPushOutcome();
      if (!pushNotificationsEnabled(notificationSettings)) {
        options.alertEvents.setPushOutcome(event.id, suppressedDelivery(baseOutcome));
        return;
      }

      const devices = options.push.devices();
      if (devices.length === 0) {
        options.alertEvents.setPushOutcome(event.id, suppressedDelivery(baseOutcome));
        return;
      }

      const attempted = beginDeliveryAttempt(baseOutcome, options.clock.now());
      const keysResult = ensureVapidKeys();
      if (!keysResult.ok) {
        options.alertEvents.setPushOutcome(
          event.id,
          failedDelivery(attempted, keysResult.error.message, options.clock.now()),
        );
        return;
      }

      const payload = buildPushPayload(event);
      const vapid = {
        subject: vapidSubject,
        publicKey: keysResult.keys.publicKey,
        privateKey: keysResult.keys.privateKey,
      };

      let deliveredCount = 0;
      let expiredCount = 0;
      let lastError: string | undefined;

      await Promise.all(
        devices.map(async (device) => {
          const result = await transport.send({
            subscription: device.subscription,
            payload,
            vapid,
            timeoutMs,
          });
          const now = options.clock.now();
          if (result.ok) {
            deliveredCount += 1;
            options.push.recordDelivered(device.id, now);
            return;
          }
          if (result.kind === 'expired') {
            expiredCount += 1;
            pruneDevice(device.subscription.endpoint, device.id, result.statusCode);
            return;
          }
          lastError = result.message;
          options.push.recordFailure(device.id, { at: now, message: result.message });
          log.warn(
            {
              eventId: event.id,
              deviceId: device.id,
              kind: result.kind,
              ...(result.kind === 'http_failure' ? { statusCode: result.statusCode } : {}),
            },
            'Web Push delivery to device failed',
          );
        }),
      );

      if (deliveredCount > 0) {
        options.alertEvents.setPushOutcome(event.id, deliveredOutcome(attempted, deliveredCount));
      } else if (lastError !== undefined) {
        options.alertEvents.setPushOutcome(
          event.id,
          failedDelivery(attempted, lastError, options.clock.now()),
        );
      } else if (expiredCount > 0) {
        options.alertEvents.setPushOutcome(
          event.id,
          suppressedDelivery({ ...attempted, error: 'Push subscription expired.' }),
        );
      }
    },
  };

  return {
    push: options.push,
    clock: options.clock,
    channel,

    vapidPublicKey() {
      const result = ensureVapidKeys();
      if (!result.ok) return result;
      return { ok: true, publicKey: result.keys.publicKey };
    },

    async sendTest(deviceId: EntityId): Promise<PushTestResult | undefined> {
      const device = options.push.get(deviceId);
      if (device === undefined) return undefined;

      const keysResult = ensureVapidKeys();
      if (!keysResult.ok) {
        return { outcome: 'failed', message: keysResult.error.message };
      }

      const payload: PushNotificationPayload = {
        title: 'Live Market Charts',
        body: 'Test notification',
        tag: `test-${deviceId}`,
        data: { url: '/alerts' },
      };

      const result = await transport.send({
        subscription: device.subscription,
        payload: JSON.stringify(payload),
        vapid: {
          subject: vapidSubject,
          publicKey: keysResult.keys.publicKey,
          privateKey: keysResult.keys.privateKey,
        },
        timeoutMs,
      });

      const now = options.clock.now();
      if (result.ok) {
        options.push.recordDelivered(device.id, now);
        return { outcome: 'delivered' };
      }
      if (result.kind === 'expired') {
        pruneDevice(device.subscription.endpoint, device.id, result.statusCode);
        return { outcome: 'expired' };
      }
      options.push.recordFailure(device.id, { at: now, message: result.message });
      return {
        outcome: 'failed',
        ...(result.kind === 'http_failure' ? { statusCode: result.statusCode } : {}),
        message: result.message,
      };
    },
  };
}
