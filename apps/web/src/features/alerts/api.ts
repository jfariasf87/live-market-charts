// Shared queries, formatting helpers and user-facing labels for the Alerts feature (W-08).

import { formatAlertPrice } from '@md/core/alert';
import { zonedTimestamp } from '@md/core/format';
import type { AlertEvent, PineAlert, PriceAlert } from '@md/protocol/alert';
import type { Timeframe } from '@md/protocol/base';
import type { CompileResult } from '@md/protocol/pine';
import { API_ROUTES } from '@md/protocol/rest';
import type { WebhookDeliveryError } from '@md/protocol/webhook';
import { queryOptions } from '@tanstack/react-query';
import type { ApiClient } from '../../api/client.ts';
import { en, type Messages } from '../../i18n/index.ts';
import type { PushEnvironment } from '../../pwa/push.ts';

export const PRICE_ALERTS_KEY = ['alerts', 'price'] as const;
export const PINE_ALERTS_KEY = ['alerts', 'pine'] as const;
export const ALERT_EVENTS_KEY = ['alerts', 'events'] as const;
export const WEBHOOKS_KEY = ['webhooks'] as const;
export const PUSH_DEVICES_KEY = ['push', 'devices'] as const;
export const ALERT_SCRIPTS_KEY = ['alerts', 'scripts'] as const;

export const PINE_ALERT_TIMEFRAMES: readonly Timeframe[] = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '1D',
  '1W',
];

/** Injectable seams for tests (Pine compiler and browser push globals). */
export interface AlertsSeams {
  readonly compileScript?: (source: string) => Promise<CompileResult>;
  readonly pushEnv?: PushEnvironment;
}

export function priceAlertsQuery(api: ApiClient) {
  return queryOptions({
    queryKey: PRICE_ALERTS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.alert.listPrice, {}, { signal }),
  });
}

export function pineAlertsQuery(api: ApiClient) {
  return queryOptions({
    queryKey: PINE_ALERTS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.alert.listPine, {}, { signal }),
  });
}

export function alertEventsQuery(api: ApiClient, kind?: 'price' | 'pine') {
  return queryOptions({
    queryKey: [...ALERT_EVENTS_KEY, kind ?? 'all'] as const,
    queryFn: ({ signal }) =>
      api.call(
        API_ROUTES.alert.events,
        { query: { limit: 50, ...(kind === undefined ? {} : { kind }) } },
        { signal },
      ),
  });
}

export function webhooksQuery(api: ApiClient) {
  return queryOptions({
    queryKey: WEBHOOKS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.webhook.list, {}, { signal }),
  });
}

export function pushDevicesQuery(api: ApiClient) {
  return queryOptions({
    queryKey: PUSH_DEVICES_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.push.devices, {}, { signal }),
  });
}

export function libraryScriptsQuery(api: ApiClient) {
  return queryOptions({
    queryKey: ALERT_SCRIPTS_KEY,
    queryFn: ({ signal }) => api.call(API_ROUTES.pine.list, {}, { signal }),
  });
}

/** Human-readable condition summary for a stored price alert. */
export function formatPriceAlertCondition(alert: PriceAlert, messages: Messages = en): string {
  const { condition, currency } = alert;
  const level = formatAlertPrice(currency, condition.level);
  switch (condition.kind) {
    case 'crossing_up':
      return messages.alerts.conditions.crossingUp(level);
    case 'crossing_down':
      return messages.alerts.conditions.crossingDown(level);
    case 'crossing':
      return messages.alerts.conditions.crossing(level);
    case 'rises_by':
      return messages.alerts.conditions.risesBy(condition.percent, level);
    case 'falls_by':
      return messages.alerts.conditions.fallsBy(condition.percent, level);
  }
}

/** Human-readable frequency label for a Pine alert. */
export function formatPineFrequency(
  frequency: PineAlert['frequency'],
  messages: Messages = en,
): string {
  switch (frequency) {
    case undefined:
      return messages.alerts.frequency.scriptDefault;
    case 'once':
      return messages.alerts.frequency.once;
    case 'once_per_bar':
      return messages.alerts.frequency.oncePerBar;
    case 'once_per_bar_close':
      return messages.alerts.frequency.oncePerBarClose;
  }
}

/** Chart link opened from an alert row or alert event. */
export function chartLinkForEvent(event: AlertEvent): string {
  const params = new URLSearchParams({
    source: event.market.source,
    symbol: event.market.symbol,
  });
  if (event.kind === 'pine') {
    params.set('timeframe', event.timeframe);
  }
  return `/chart?${params.toString()}`;
}

/** A moment as the lists write it, in the time zone the settings name. */
export function formatTimestamp(ms: number, zone: string): string {
  return zonedTimestamp(ms, zone);
}

/** Plain user-facing label for a webhook delivery error kind. */
export function webhookErrorLabel(
  error: WebhookDeliveryError,
  statusCode?: number,
  messages: Messages = en,
): string {
  if (error === 'http_failure' && statusCode !== undefined) {
    return messages.alerts.webhooks.errors.http_failure_status(statusCode);
  }
  return messages.alerts.webhooks.errors[error];
}

/** Flat status pill class using state colours only (never blue). */
export function alertStateClass(state: PriceAlert['state'] | PineAlert['state']): string {
  switch (state) {
    case 'active':
      return 'text-up';
    case 'paused':
      return 'text-text-secondary';
    case 'triggered':
      return 'text-caution';
    case 'failed':
      return 'text-down';
  }
}
