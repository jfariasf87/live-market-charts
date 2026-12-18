// AlertSink and in-app banner channel: persists every firing before delivering it asynchronously
// through registered channels, and broadcasts in-app banners over WsHub while enabled.
import {
  type AlertNotificationSettings,
  bannersEnabled,
  initialPushOutcome,
  pushNotificationsEnabled,
  suppressedDelivery,
} from '@md/core/alert/notification';
import type { AlertDelivery, AlertEvent, PushOutcome } from '@md/protocol/alert';
import { SETTINGS_DEFAULTS, type Settings } from '@md/protocol/settings';
import type { WebhookOutcome } from '@md/protocol/webhook';
import type { AlertChannel, AlertFiring, AlertSink } from '../../contracts/alerts.ts';
import type { Logger } from '../../contracts/logger.ts';
import type {
  AlertEventRepository,
  FiringRecord,
  Recorded,
} from '../../contracts/repositories/alert-events.ts';
import type { SettingsRepository } from '../../contracts/repositories/settings.ts';
import type { StoreResult } from '../../contracts/store.ts';
import type { WsHub } from '../../ws/hub.ts';

/** Resolves alert notification flags from stored settings, applying protocol defaults. */
export function resolveAlertNotificationSettings(settings?: Settings): AlertNotificationSettings {
  return {
    alertsEnabled: settings?.alertsEnabled ?? SETTINGS_DEFAULTS.alertsEnabled,
    alertSound: settings?.alertSound ?? SETTINGS_DEFAULTS.alertSound,
    alertBanners: settings?.alertBanners ?? SETTINGS_DEFAULTS.alertBanners,
    alertPush: settings?.alertPush ?? SETTINGS_DEFAULTS.alertPush,
  };
}

export interface AlertSinkOptions {
  readonly alertEvents: AlertEventRepository;
  readonly settings?: Pick<SettingsRepository, 'read'>;
  readonly channels?: readonly AlertChannel[];
  readonly logger: Logger;
}

/** `AlertSink` with channel registration and a flush hook for shutdown and tests. */
export interface AlertSinkHandle extends AlertSink {
  /** Registers an additional channel (for example S-07's Web Push and webhook channels). */
  addChannel(channel: AlertChannel): void;
  /** Resolves once all currently scheduled channel deliveries have settled. */
  flush(): Promise<void>;
}

function initialPushForFiring(
  delivery: AlertDelivery,
  notificationSettings: AlertNotificationSettings,
): PushOutcome | undefined {
  if (!delivery.push) return undefined;
  const pending = initialPushOutcome();
  return pushNotificationsEnabled(notificationSettings) ? pending : suppressedDelivery(pending);
}

function initialWebhooksForFiring(
  delivery: AlertDelivery,
  origin: AlertEvent['origin'],
): WebhookOutcome[] {
  // Catch-up events are recorded and shown, never posted to webhooks.
  if (origin === 'catch_up') return [];
  return delivery.webhookIds.map((endpointId) => ({
    endpointId,
    state: 'pending' as const,
  }));
}

function buildFiringRecord(
  firing: AlertFiring,
  notificationSettings: AlertNotificationSettings,
): FiringRecord {
  const push = initialPushForFiring(firing.alert.delivery, notificationSettings);
  const webhooks = initialWebhooksForFiring(firing.alert.delivery, firing.event.origin);
  if (firing.kind === 'price') {
    return {
      kind: 'price',
      alert: firing.alert,
      basedOn: firing.basedOn,
      event: {
        ...firing.event,
        ...(push === undefined ? {} : { push }),
        webhooks,
      },
      ...(firing.dedupeKey === undefined ? {} : { dedupeKey: firing.dedupeKey }),
    };
  }
  return {
    kind: 'pine',
    alert: firing.alert,
    basedOn: firing.basedOn,
    event: {
      ...firing.event,
      ...(push === undefined ? {} : { push }),
      webhooks,
    },
    ...(firing.dedupeKey === undefined ? {} : { dedupeKey: firing.dedupeKey }),
  };
}

/**
 * Creates the server's `AlertSink`. Every firing is recorded synchronously in `AlertEventRepository`
 * first; only when recorded is it dispatched asynchronously (after `fire()` returns) to each
 * channel, so a slow channel never holds a runner up and an unrecorded firing is delivered nowhere.
 */
export function createAlertSink(options: AlertSinkOptions): AlertSinkHandle {
  const log = options.logger.child({ module: 'alert-sink' });
  const channels: AlertChannel[] = [...(options.channels ?? [])];
  const inFlight = new Set<Promise<void>>();

  const dispatchChannel = (
    channel: AlertChannel,
    event: AlertEvent,
    delivery: AlertDelivery,
  ): void => {
    // Schedule via microtask so delivery starts strictly after `fire()` has returned.
    const task = Promise.resolve()
      .then(() => channel.deliver(event, delivery))
      .catch((error: unknown) => {
        log.error(
          {
            eventId: event.id,
            kind: event.kind,
            err: error instanceof Error ? error.message : String(error),
          },
          'Alert channel delivery threw unexpectedly',
        );
      })
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  };

  return {
    addChannel(channel: AlertChannel): void {
      channels.push(channel);
    },

    fire(firing: AlertFiring): StoreResult<Recorded, 'not_found' | 'revision_conflict'> {
      const notificationSettings = resolveAlertNotificationSettings(
        options.settings?.read().settings,
      );
      const record = buildFiringRecord(firing, notificationSettings);
      const result = options.alertEvents.record(record);
      if (!result.ok || !result.value.recorded) {
        return result;
      }

      const { event } = result.value;
      const delivery: AlertDelivery = {
        push: firing.alert.delivery.push,
        webhookIds: event.origin === 'catch_up' ? [] : [...firing.alert.delivery.webhookIds],
      };
      for (const channel of [...channels]) {
        dispatchChannel(channel, event, delivery);
      }
      return result;
    },

    async flush(): Promise<void> {
      while (inFlight.size > 0) {
        await Promise.all([...inFlight]);
      }
    },
  };
}

export interface BannerChannelOptions {
  readonly hub: Pick<WsHub, 'broadcastAlert'>;
  readonly settings?: Pick<SettingsRepository, 'read'>;
  readonly logger?: Logger;
}

/**
 * In-app banner channel: broadcasts every recorded alert event over `WsHub.broadcastAlert` while
 * both the master `alertsEnabled` switch and `alertBanners` are on.
 */
export function createBannerChannel(options: BannerChannelOptions): AlertChannel {
  const log = options.logger?.child({ module: 'alert-banner-channel' });
  return {
    async deliver(event: AlertEvent, _delivery: AlertDelivery): Promise<void> {
      const notificationSettings = resolveAlertNotificationSettings(
        options.settings?.read().settings,
      );
      if (!bannersEnabled(notificationSettings)) {
        return;
      }
      try {
        options.hub.broadcastAlert(event);
      } catch (error) {
        log?.warn(
          {
            eventId: event.id,
            err: error instanceof Error ? error.message : String(error),
          },
          'Failed to broadcast in-app alert banner',
        );
      }
    },
  };
}
