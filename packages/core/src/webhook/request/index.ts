// Ported from DegenView src/model/webhook/policy.rs (GPL-3.0-only).
import type { WebhookDeliveryError, WebhookHeader, WebhookMethod } from '@md/protocol/webhook';
import { formatMessageNumber, renderPlaceholders } from '../../alert/message/index.ts';
import {
  isBlankHeader,
  referencesSecret,
  replaceSecret,
  trimSpacesAndTabs,
  urlEncode,
  validateHeaderValue,
  validateTemplates,
  validateUrl,
  type WebhookHeaderInput,
} from '../policy/index.ts';

export const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
export const TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8';

export type WebhookContentType = typeof JSON_CONTENT_TYPE | typeof TEXT_CONTENT_TYPE;

/**
 * The HTTP body and Content-Type for a rendered alert message. The message is the body,
 * byte for byte: nothing is wrapped, reformatted or terminated with a newline. Only the
 * Content-Type depends on the content, as on TradingView: JSON when the whole message
 * parses as a JSON object or array, plain text otherwise.
 */
export interface WebhookPayload {
  readonly body: string;
  readonly contentType: WebhookContentType;
}

/**
 * Real parsing, not a prefix check. Bare scalars such as `123` or `true` are not treated
 * as JSON: nobody configures a webhook to receive a lone number, and a plain word like
 * `BUY` must stay text either way.
 */
export function isJsonPayload(message: string): boolean {
  try {
    const parsed: unknown = JSON.parse(message);
    return typeof parsed === 'object' && parsed !== null;
  } catch {
    return false;
  }
}

export function createWebhookPayload(message: string): WebhookPayload {
  return {
    body: message,
    contentType: isJsonPayload(message) ? JSON_CONTENT_TYPE : TEXT_CONTENT_TYPE,
  };
}

// MARK: Resolving URL and headers

/**
 * A resolved URL and header list with the secret already substituted in. It holds the
 * secret, so it must never be logged or stored.
 */
export interface ResolvedRequest {
  readonly url: string;
  readonly headers: WebhookHeader[];
}

export type ResolveResult =
  | { readonly ok: true; readonly resolved: ResolvedRequest }
  | { readonly ok: false; readonly error: WebhookDeliveryError };

/**
 * `secret` is required only when the URL or a header uses `{{secret}}`; an unused secret
 * is ignored. `undefined` means it could not be read.
 */
export function resolve(
  url: string,
  headers: readonly WebhookHeaderInput[],
  secret: string | undefined,
): ResolveResult {
  const problem = validateTemplates(url, headers);
  if (problem !== undefined) {
    return { ok: false, error: problem };
  }
  const trimmed = url.trim();
  const secretText = secret ?? '';
  if (referencesSecret(trimmed, headers) && secretText.length === 0) {
    return { ok: false, error: 'secret_unavailable' };
  }
  const resolvedUrl = replaceSecret(trimmed, urlEncode(secretText));
  const urlCheck = validateUrl(resolvedUrl);
  if (!urlCheck.ok) {
    return { ok: false, error: urlCheck.error };
  }

  const resolvedHeaders: WebhookHeader[] = [];
  for (const header of headers) {
    const value = replaceSecret(trimSpacesAndTabs(header.value), secretText);
    // The secret may add characters the template did not have.
    if (validateHeaderValue(value) !== undefined) {
      return { ok: false, error: 'invalid_header' };
    }
    resolvedHeaders.push({
      name: header.name.trim(),
      value,
    });
  }

  return {
    ok: true,
    resolved: {
      url: resolvedUrl,
      headers: resolvedHeaders,
    },
  };
}

// MARK: Building the full HTTP request

/** Values available when rendering a webhook body template. */
export interface WebhookMessageValues {
  /** The alert's rendered message (`{{message}}`, and the body when `bodyTemplate` is absent). */
  readonly message: string;
  readonly ticker?: string | undefined;
  readonly exchange?: string | undefined;
  readonly open?: string | number | undefined;
  readonly high?: string | number | undefined;
  readonly low?: string | number | undefined;
  readonly close?: string | number | undefined;
  readonly volume?: string | number | undefined;
  readonly time?: string | undefined;
  readonly timenow?: string | undefined;
  readonly interval?: string | undefined;
}

export interface WebhookRequestEndpoint {
  readonly url: string;
  readonly method: WebhookMethod;
  readonly headers: readonly WebhookHeaderInput[];
  readonly bodyTemplate?: string | undefined;
  readonly isJson: boolean;
}

/** A complete webhook request ready for transport. Holds the secret — never log or persist. */
export interface BuiltWebhookRequest {
  readonly method: WebhookMethod;
  readonly url: string;
  readonly headers: readonly WebhookHeader[];
  readonly body: string;
  readonly contentType: WebhookContentType;
}

export type BuildRequestResult =
  | { readonly ok: true; readonly request: BuiltWebhookRequest }
  | { readonly ok: false; readonly error: WebhookDeliveryError };

/**
 * Escapes `value` as JSON string content (without surrounding quotes) so substituting it
 * inside a JSON string template cannot break the surrounding JSON.
 */
export function escapeJsonStringContent(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

function formatNumericPlaceholder(value: string | number | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : formatMessageNumber(value);
}

function lookupPlaceholder(name: string, values: WebhookMessageValues): string | undefined {
  switch (name) {
    case 'message':
      return values.message;
    case 'ticker':
      return values.ticker;
    case 'exchange':
      return values.exchange;
    case 'interval':
      return values.interval;
    case 'open':
      return formatNumericPlaceholder(values.open);
    case 'high':
      return formatNumericPlaceholder(values.high);
    case 'low':
      return formatNumericPlaceholder(values.low);
    case 'close':
      return formatNumericPlaceholder(values.close);
    case 'volume':
      return formatNumericPlaceholder(values.volume);
    case 'time':
      return values.time;
    case 'timenow':
      return values.timenow;
    default:
      return undefined;
  }
}

/**
 * Expands `{{message}}` and `ALERT_MESSAGE_PLACEHOLDERS` with the alert messages' own renderer
 * (`renderPlaceholders`): one left-to-right pass, substituted values never rescanned, unknown or
 * missing placeholders left as written, and `{{secret}}` never substituted into a body. When
 * `escapeJson` is `true`, each substituted value is escaped as JSON string content.
 */
export function renderBodyTemplate(
  template: string,
  values: WebhookMessageValues,
  escapeJson: boolean,
): string {
  return renderPlaceholders(
    template,
    (name) => lookupPlaceholder(name, values),
    escapeJson ? escapeJsonStringContent : undefined,
  );
}

/**
 * Builds the HTTP request that will be sent for an endpoint and alert values:
 * - ignores blank custom headers;
 * - validates URL, headers and secret placement, substituting `{{secret}}` percent-encoded
 *   in the URL and raw in headers;
 * - renders `bodyTemplate` (or uses `values.message` directly when absent), JSON-escaping
 *   each substituted value when `endpoint.isJson` is `true`, or sniffing Content-Type
 *   otherwise.
 */
export function buildRequest(
  endpoint: WebhookRequestEndpoint,
  secret: string | undefined,
  values: WebhookMessageValues,
): BuildRequestResult {
  const customHeaders = endpoint.headers.filter((header) => !isBlankHeader(header));
  const resolved = resolve(endpoint.url, customHeaders, secret);
  if (!resolved.ok) {
    return resolved;
  }

  const body =
    endpoint.bodyTemplate !== undefined
      ? renderBodyTemplate(endpoint.bodyTemplate, values, endpoint.isJson)
      : values.message;

  const contentType: WebhookContentType = endpoint.isJson
    ? JSON_CONTENT_TYPE
    : isJsonPayload(body)
      ? JSON_CONTENT_TYPE
      : TEXT_CONTENT_TYPE;

  return {
    ok: true,
    request: {
      method: endpoint.method,
      url: resolved.resolved.url,
      headers: resolved.resolved.headers,
      body,
      contentType,
    },
  };
}
