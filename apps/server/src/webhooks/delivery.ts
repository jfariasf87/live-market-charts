// Ported from DegenView src/service/webhook/delivery.rs (GPL-3.0-only).
// Webhook delivery service and AlertChannel: claims one delivery row per (source, event, endpoint),
// resolves templates and secrets through `@md/core`, sends with a 10 s timeout and no redirects,
// retries up to 3 times on network errors and 5xx (a documented change from DegenView, which
// retries none), and redacts secrets from every log line.
import { formatMessageTimestamp, tradingViewInterval } from '@md/core/alert/message';
import { apiSymbol } from '@md/core/market/instrument';
import { isBlankHeader, priceEventIsSendable, referencesSecret } from '@md/core/webhook/policy';
import { formatDeliveryLogLine, redact, redactUrl } from '@md/core/webhook/redact';
import { buildRequest, type WebhookMessageValues } from '@md/core/webhook/request';
import type { AlertDelivery, AlertEvent } from '@md/protocol/alert';
import { type EntityId, type EpochMs, SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import type { WebhookDelivery, WebhookOutcome } from '@md/protocol/webhook';
import type { AlertChannel } from '../contracts/alerts.ts';
import type { Clock } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { AlertEventRepository } from '../contracts/repositories/alert-events.ts';
import type {
  DeliveryResult,
  StoredWebhookEndpoint,
  WebhookRepository,
} from '../contracts/repositories/webhooks.ts';
import { isVaultError, type SecretVault } from '../secrets/index.ts';
import {
  createHttpWebhookTransport,
  WEBHOOK_TIMEOUT_MS,
  type WebhookTransport,
  type WebhookTransportResponse,
} from './transport.ts';

/**
 * Up to 3 retries on transient transport errors (network failures and 5xx).
 * Documented change from DegenView, which performs no retries.
 */
export const WEBHOOK_MAX_RETRIES = 3;

/** Exponential backoff delays between retry attempts, in milliseconds. */
export const WEBHOOK_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000];

export type WebhookDeliveryMode = 'production' | 'test';

export interface WebhookServiceOptions {
  readonly webhooks: WebhookRepository;
  readonly alertEvents: AlertEventRepository;
  readonly vault?: Pick<SecretVault, 'seal' | 'open'>;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly transport?: WebhookTransport;
  /** Request timeout in milliseconds; defaults to `WEBHOOK_TIMEOUT_MS` (10 s). */
  readonly timeoutMs?: number;
  /** Maximum retries on network failure or 5xx; defaults to `WEBHOOK_MAX_RETRIES` (3). */
  readonly maxRetries?: number;
  /** Backoff schedule in ms per retry attempt; defaults to `WEBHOOK_RETRY_DELAYS_MS`. */
  readonly retryDelaysMs?: readonly number[];
}

export interface WebhookService {
  readonly webhooks: WebhookRepository;
  readonly vault?: Pick<SecretVault, 'seal' | 'open'>;
  readonly clock: Clock;
  readonly channel: AlertChannel;
  /**
   * Claims and sends a test delivery to `endpointId` immediately (0 retries; allowed even while
   * the endpoint is disabled). Returns `undefined` when the endpoint does not exist.
   */
  sendTest(endpointId: EntityId): Promise<WebhookDelivery | undefined>;
}

/** Whether an HTTP status counts as delivered (`200..299`). */
export function isSuccessStatus(statusCode: number): boolean {
  return statusCode >= 200 && statusCode < 300;
}

/** Whether a transport outcome should be retried: network failures and HTTP 5xx only. */
export function isRetryableOutcome(outcome: WebhookTransportResponse): boolean {
  if (outcome.kind === 'network_failure') return true;
  return outcome.kind === 'response' && outcome.statusCode >= 500 && outcome.statusCode <= 599;
}

/** Builds template placeholder values for an alert event. */
export function eventToWebhookValues(event: AlertEvent, nowMs: EpochMs): WebhookMessageValues {
  const ticker = apiSymbol(event.market);
  const exchange = SOURCE_DISPLAY_NAMES[event.market.source];
  const timenow = formatMessageTimestamp(nowMs);

  if (event.kind === 'price') {
    const candle = event.candle;
    return {
      message: event.message,
      ticker,
      exchange,
      timenow,
      ...(candle !== undefined
        ? {
            open: candle.open,
            high: candle.high,
            low: candle.low,
            close: candle.close,
            volume: candle.volume,
            time: formatMessageTimestamp(candle.openTime),
            interval: tradingViewInterval(candle.timeframe),
          }
        : {}),
    };
  }

  return {
    message: event.message,
    ticker,
    exchange,
    interval: tradingViewInterval(event.timeframe),
    time: formatMessageTimestamp(event.barTime),
    timenow,
  };
}

/** Placeholder values used for `POST /webhooks/:id/test`. */
export function testWebhookValues(nowMs: EpochMs): WebhookMessageValues {
  const timestamp = formatMessageTimestamp(nowMs);
  return {
    message: 'Live Market Charts webhook test',
    ticker: 'BTCUSDT',
    exchange: 'Binance',
    open: 100_000,
    high: 100_500,
    low: 99_500,
    close: 100_000,
    volume: 12.5,
    time: timestamp,
    timenow: timestamp,
    interval: '1',
  };
}

function toWebhookOutcome(endpointId: EntityId, result: DeliveryResult): WebhookOutcome {
  if (result.state === 'delivered') {
    return {
      endpointId,
      state: 'delivered',
      statusCode: result.statusCode,
    };
  }
  return {
    endpointId,
    state: 'failed',
    error: result.error,
    ...(result.statusCode === undefined ? {} : { statusCode: result.statusCode }),
  };
}

function elapsedMs(clock: Clock, startedAt: EpochMs): number {
  return Math.max(0, Math.round(clock.now() - startedAt));
}

interface ExecuteDeliveryOptions {
  readonly endpointId: EntityId;
  readonly endpoint: StoredWebhookEndpoint | undefined;
  readonly vault?: Pick<SecretVault, 'open'>;
  readonly transport: WebhookTransport;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly values: WebhookMessageValues;
  readonly mode: WebhookDeliveryMode;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryDelaysMs: readonly number[];
}

/** Executes one claimed webhook delivery (including retries when allowed) and logs a redacted summary. */
async function executeDelivery(options: ExecuteDeliveryOptions): Promise<DeliveryResult> {
  const { endpointId, endpoint, vault, transport, clock, logger, values, mode } = options;
  const startedAt = clock.now();

  const finish = (result: DeliveryResult, secret?: string): DeliveryResult => {
    const durationMs = result.durationMs ?? elapsedMs(clock, startedAt);
    const logLine = formatDeliveryLogLine({
      endpointId,
      durationSecs: durationMs / 1_000,
      ...(result.statusCode === undefined ? {} : { statusCode: result.statusCode }),
      ...(result.state === 'failed' ? { error: result.error } : {}),
    });
    const safeUrl = endpoint === undefined ? undefined : redact(redactUrl(endpoint.url), secret);
    const fields = {
      endpointId,
      mode,
      ...(safeUrl === undefined ? {} : { url: safeUrl }),
      ...(result.statusCode === undefined ? {} : { statusCode: result.statusCode }),
      ...(result.state === 'failed' ? { error: result.error } : {}),
      durationMs,
      summary: redact(logLine, secret),
    };
    if (result.state === 'delivered') {
      logger.info(fields, 'Webhook delivered');
    } else {
      logger.warn(fields, 'Webhook delivery failed');
    }
    return result;
  };

  if (endpoint === undefined) {
    return finish({ state: 'failed', error: 'missing_endpoint', durationMs: 0 });
  }
  if (mode === 'production' && !endpoint.enabled) {
    return finish({ state: 'failed', error: 'disabled_endpoint', durationMs: 0 });
  }

  // Open the secret only when the URL or a non-blank header actually references `{{secret}}`.
  const nonBlankHeaders = endpoint.headers.filter((header) => !isBlankHeader(header));
  let plainSecret: string | undefined;
  if (referencesSecret(endpoint.url, nonBlankHeaders)) {
    if (endpoint.secret !== undefined && vault !== undefined) {
      const opened = vault.open(endpoint.secret);
      if (isVaultError(opened)) {
        logger.warn(
          { endpointId, kind: opened.kind },
          'Could not open webhook secret for delivery',
        );
      } else {
        plainSecret = opened;
      }
    }
  }

  const built = buildRequest(endpoint, plainSecret, values);
  if (!built.ok) {
    return finish(
      { state: 'failed', error: built.error, durationMs: elapsedMs(clock, startedAt) },
      plainSecret,
    );
  }

  const retries = Math.max(0, options.maxRetries);
  let lastResponse: WebhookTransportResponse = { kind: 'network_failure' };

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    lastResponse = await transport.send({
      method: built.request.method,
      url: built.request.url,
      headers: built.request.headers,
      body: built.request.body,
      contentType: built.request.contentType,
      timeoutMs: options.timeoutMs,
    });

    if (lastResponse.kind === 'response' && isSuccessStatus(lastResponse.statusCode)) {
      return finish(
        {
          state: 'delivered',
          statusCode: lastResponse.statusCode,
          durationMs: elapsedMs(clock, startedAt),
        },
        plainSecret,
      );
    }

    if (attempt < retries && isRetryableOutcome(lastResponse)) {
      const fallbackDelay = options.retryDelaysMs.at(-1) ?? 1_000;
      const delayMs = options.retryDelaysMs[attempt] ?? fallbackDelay;
      await clock.sleep(delayMs);
      continue;
    }

    break;
  }

  const durationMs = elapsedMs(clock, startedAt);
  if (lastResponse.kind !== 'response') {
    return finish({ state: 'failed', error: lastResponse.kind, durationMs }, plainSecret);
  }
  return finish(
    {
      state: 'failed',
      error: 'http_failure',
      statusCode: lastResponse.statusCode,
      durationMs,
    },
    plainSecret,
  );
}

/** Creates the webhook delivery service and its `AlertChannel`. */
export function createWebhookService(options: WebhookServiceOptions): WebhookService {
  const log = options.logger.child({ module: 'webhooks' });
  const transport = options.transport ?? createHttpWebhookTransport({ clock: options.clock });
  const timeoutMs = options.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? WEBHOOK_MAX_RETRIES;
  const retryDelaysMs = options.retryDelaysMs ?? WEBHOOK_RETRY_DELAYS_MS;

  const deliverOneForEvent = async (event: AlertEvent, endpointId: EntityId): Promise<void> => {
    const claimed = options.webhooks.claimDelivery({
      endpointId,
      source: event.kind,
      eventId: event.id,
      at: options.clock.now(),
    });
    if (!claimed.ok) {
      log.error(
        { eventId: event.id, endpointId, code: claimed.error.code },
        'Could not claim webhook delivery',
      );
      return;
    }
    // Another delivery or server instance already claimed (source, eventId, endpointId).
    if (claimed.value === undefined) {
      return;
    }

    const endpoint = options.webhooks.get(endpointId);
    const values = eventToWebhookValues(event, options.clock.now());
    const result = await executeDelivery({
      endpointId,
      endpoint,
      ...(options.vault === undefined ? {} : { vault: options.vault }),
      transport,
      clock: options.clock,
      logger: log,
      values,
      mode: 'production',
      timeoutMs,
      maxRetries,
      retryDelaysMs,
    });

    const finished = options.webhooks.finishDelivery(claimed.value.id, result);
    if (!finished.ok) {
      log.error(
        { deliveryId: claimed.value.id, endpointId, code: finished.error.code },
        'Could not record webhook delivery result',
      );
    }

    const recorded = options.alertEvents.setWebhookOutcome(
      event.id,
      toWebhookOutcome(endpointId, result),
    );
    if (!recorded.ok && recorded.error.code !== 'not_found') {
      log.error(
        { eventId: event.id, endpointId, code: recorded.error.code },
        'Could not update event webhook outcome',
      );
    }
  };

  const channel: AlertChannel = {
    async deliver(event: AlertEvent, delivery: AlertDelivery): Promise<void> {
      if (delivery.webhookIds.length === 0) return;
      if (event.origin === 'catch_up') return;
      if (event.kind === 'price' && !priceEventIsSendable(event, true, options.clock.now())) {
        return;
      }

      await Promise.all(
        delivery.webhookIds.map((endpointId) => deliverOneForEvent(event, endpointId)),
      );
    },
  };

  return {
    webhooks: options.webhooks,
    ...(options.vault === undefined ? {} : { vault: options.vault }),
    clock: options.clock,
    channel,

    async sendTest(endpointId: EntityId): Promise<WebhookDelivery | undefined> {
      const endpoint = options.webhooks.get(endpointId);
      if (endpoint === undefined) return undefined;

      const now = options.clock.now();
      const claimed = options.webhooks.claimDelivery({
        endpointId,
        source: 'test',
        at: now,
      });
      if (!claimed.ok || claimed.value === undefined) {
        return undefined;
      }

      const result = await executeDelivery({
        endpointId,
        endpoint,
        ...(options.vault === undefined ? {} : { vault: options.vault }),
        transport,
        clock: options.clock,
        logger: log,
        values: testWebhookValues(now),
        mode: 'test',
        timeoutMs,
        maxRetries: 0,
        retryDelaysMs,
      });

      const finished = options.webhooks.finishDelivery(claimed.value.id, result);
      return finished.ok ? finished.value : claimed.value;
    },
  };
}
