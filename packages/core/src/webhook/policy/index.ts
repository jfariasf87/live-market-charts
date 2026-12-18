// Ported from DegenView src/model/webhook/{mod.rs,policy.rs} (GPL-3.0-only).
import type { AlertEventOrigin } from '@md/protocol/alert';
import type { ErrorCode } from '@md/protocol/errors';
import type { WebhookDeliveryError } from '@md/protocol/webhook';
import {
  headerErrors,
  headerMessage,
  headersAreValid,
  MAXIMUM_HEADERS,
  type WebhookHeaderInput,
} from './headers.ts';
import { replaceSecret, secretIsInAuthority } from './secret.ts';
import { urlMessage, validateUrl } from './url.ts';

export * from './headers.ts';
export * from './secret.ts';
export * from './url.ts';

export type WebhookPolicyErrorCode = Extract<ErrorCode, `webhook_${string}`>;

export interface WebhookEndpointInput {
  readonly url: string;
  readonly headers: readonly WebhookHeaderInput[];
}

export type WebhookPolicyResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: WebhookPolicyErrorCode;
      readonly detail: string;
    };

/**
 * Checks everything that does not need the secret value: the URL's shape and where the
 * secret sits in it, and the headers. The editor and the store use this before saving.
 */
export function validateTemplates(
  url: string,
  headers: readonly WebhookHeaderInput[],
): WebhookDeliveryError | undefined {
  const trimmed = url.trim();
  if (secretIsInAuthority(trimmed)) {
    return 'secret_in_host';
  }
  const urlResult = validateUrl(replaceSecret(trimmed, 'x'));
  if (!urlResult.ok) {
    return urlResult.error;
  }
  if (!headersAreValid(headers)) {
    return 'invalid_header';
  }
  return undefined;
}

/**
 * Evaluates DegenView's URL scheme, host, port, secret-placement and header policy
 * against an endpoint, reporting violations by `webhook_*` `ErrorCode`.
 */
export function checkEndpoint(endpoint: WebhookEndpointInput): WebhookPolicyResult {
  const trimmed = endpoint.url.trim();
  if (secretIsInAuthority(trimmed)) {
    return {
      ok: false,
      code: 'webhook_secret_in_host',
      detail: urlMessage('secret_in_host'),
    };
  }
  const urlResult = validateUrl(replaceSecret(trimmed, 'x'));
  if (!urlResult.ok) {
    const code = deliveryErrorToPolicyCode(urlResult.error);
    return {
      ok: false,
      code,
      detail: urlMessage(urlResult.error),
    };
  }
  if (endpoint.headers.length > MAXIMUM_HEADERS) {
    return {
      ok: false,
      code: 'webhook_invalid_header',
      detail: `At most ${MAXIMUM_HEADERS} headers are allowed.`,
    };
  }
  const errors = headerErrors(endpoint.headers);
  const firstError = errors[0];
  if (firstError !== undefined) {
    return {
      ok: false,
      code: 'webhook_invalid_header',
      detail: headerMessage(firstError.error),
    };
  }
  return { ok: true };
}

function deliveryErrorToPolicyCode(
  error: 'invalid_url' | 'unsupported_scheme' | 'unsupported_port',
): WebhookPolicyErrorCode {
  switch (error) {
    case 'invalid_url':
      return 'webhook_invalid_url';
    case 'unsupported_scheme':
      return 'webhook_unsupported_scheme';
    case 'unsupported_port':
      return 'webhook_unsupported_port';
  }
}

// MARK: Which price-alert triggers may be sent

/**
 * A trigger older than this is never sent. If an owner died with a webhook unsent, the next
 * owner must not post a stale "BUY" a minute later.
 */
export const MAXIMUM_EVENT_AGE_MS = 60_000;

export interface SendablePriceEvent {
  readonly origin: AlertEventOrigin;
  readonly at: number;
}

/**
 * Whether a price-alert trigger's webhooks may go out now. Checked before any delivery row is
 * claimed: delivery switched off, a catch-up event (the app was closed when it happened) and an
 * event past its minute all send nothing and record nothing.
 */
export function priceEventIsSendable(
  event: SendablePriceEvent,
  deliveryEnabled: boolean,
  nowMs: number,
): boolean {
  return deliveryEnabled && event.origin === 'live' && nowMs - event.at <= MAXIMUM_EVENT_AGE_MS;
}
