// Ported from DegenView src/model/webhook/{mod.rs,policy.rs} (GPL-3.0-only).
import type { WebhookDeliveryError, WebhookHeader, WebhookMethod } from '@md/protocol/webhook';
import { fixed } from '../../format/index.ts';
import { looksSensitive, parseUrl, urlEncode } from '../policy/index.ts';
import {
  type BuiltWebhookRequest,
  escapeJsonStringContent,
  type WebhookContentType,
} from '../request/index.ts';

export const REDACTED_MARKER = '•••';

const MARKER_CHARS = ['•', '*', '_', '#', '~'] as const;

/**
 * Webhook URLs can be credentials. A log line goes through here first: `https://example.com/•••`.
 * The scheme and host stay so endpoints can be told apart; path, query, fragment and userinfo
 * never appear. Unparseable input yields a bare marker.
 */
export function redactUrl(url: string): string {
  const parsed = parseUrl(url);
  if (parsed === undefined || parsed.host.length === 0) {
    return REDACTED_MARKER;
  }
  const host = parsed.host.includes(':') ? `[${parsed.host}]` : parsed.host;
  const port = parsed.port !== undefined ? `:${parsed.port}` : '';
  const hasMore = !(parsed.path === '' || parsed.path === '/') || parsed.query !== undefined;
  return `${parsed.scheme}://${host}${port}/${hasMore ? REDACTED_MARKER : ''}`;
}

/**
 * Picks a redaction marker that cannot collide with or reconstruct any of `needles`
 * across replacement boundaries. Normal secrets always get `•••`. The fallback always finds
 * one: a needle's edge can only be a marker character where it is the secret's own first or
 * last character (the encoded forms otherwise start with `%` or `\` and end in a hex digit,
 * letter, `"` or `\`), so at most two of the five are ruled out.
 */
function pickSafeMarker(needles: readonly string[]): string {
  const canUse = (ch: string, repeat: number): boolean => {
    const candidate = ch.repeat(repeat);
    for (const needle of needles) {
      if (needle.length === 0) continue;
      if (needle[0] === ch || needle[needle.length - 1] === ch || needle.includes(candidate)) {
        return false;
      }
    }
    return true;
  };

  for (const ch of MARKER_CHARS) {
    if (canUse(ch, 3)) {
      return ch.repeat(3);
    }
  }
  // Fallback: strictly longer than any needle and avoiding boundary chars.
  const maxLen = needles.reduce((max, n) => Math.max(max, n.length), 0);
  for (const ch of MARKER_CHARS) {
    if (canUse(ch, maxLen + 1)) {
      return ch.repeat(maxLen + 1);
    }
  }
  return REDACTED_MARKER;
}

/**
 * Every form the secret takes in a built request: as typed in headers, percent-encoded in the
 * URL, and JSON-escaped in a JSON body whose message repeats it (`a"b` is sent as `a\"b`).
 * Longest first, so a form that contains another is hidden whole.
 */
function secretForms(secret: string | undefined): string[] {
  if (secret === undefined || secret.length === 0) {
    return [];
  }
  const forms = new Set([secret, urlEncode(secret), escapeJsonStringContent(secret)]);
  return [...forms].sort((a, b) => b.length - a.length);
}

/**
 * Redacts every occurrence of `secret`, raw, URL-encoded or JSON-escaped, from `text`, for
 * logs and UI messages. When `secret` is absent or empty, `text` is returned unchanged.
 */
export function redact(text: string, secret: string | undefined): string {
  const needles = secretForms(secret);
  if (needles.length === 0) {
    return text;
  }
  const marker = pickSafeMarker(needles);

  let result = text;
  for (const needle of needles) {
    if (result.includes(needle)) {
      result = result.split(needle).join(marker);
    }
  }
  return result;
}

/** A redacted view of a built webhook request, safe for logs and UI display. */
export interface RedactedWebhookRequest {
  readonly method: WebhookMethod;
  readonly url: string;
  readonly headers: readonly WebhookHeader[];
  readonly body: string;
  readonly contentType: WebhookContentType;
}

/**
 * Produces a redacted view of `request`: the URL drops userinfo, path, query and fragment
 * (and scrubs any remaining occurrence of `secret`), credential-looking headers are masked,
 * and every header value and body is scrubbed of every form of `secret`.
 */
export function redactRequest(
  request: BuiltWebhookRequest,
  secret: string | undefined,
): RedactedWebhookRequest {
  const needles = secretForms(secret);
  const sensitiveMask = needles.length > 0 ? pickSafeMarker(needles) : REDACTED_MARKER;

  const url = redact(redactUrl(request.url), secret);
  const headers: WebhookHeader[] = request.headers.map((header) => ({
    name: header.name,
    value:
      looksSensitive(header.name) && header.value.length > 0
        ? sensitiveMask
        : redact(header.value, secret),
  }));
  const body = redact(request.body, secret);

  return {
    method: request.method,
    url,
    headers,
    body,
    contentType: request.contentType,
  };
}

// MARK: Delivery log lines

export interface WebhookDeliveryLogInput {
  readonly endpointId: string | number;
  readonly durationSecs: number;
  readonly statusCode?: number | undefined;
  readonly error?: WebhookDeliveryError | undefined;
}

export function deliverySucceeded(result: Pick<WebhookDeliveryLogInput, 'error'>): boolean {
  return result.error === undefined;
}

/**
 * The log line for a finished attempt: ids, status and timing only. The resolved URL
 * and header values contain the secret and never appear.
 */
export function formatDeliveryLogLine(result: WebhookDeliveryLogInput): string {
  const parts = [`endpointID=${result.endpointId}`];
  if (result.statusCode !== undefined) {
    parts.push(`status=${result.statusCode}`);
  }
  if (result.error !== undefined) {
    parts.push(`error=${result.error}`);
  }
  parts.push(`duration=${fixed(result.durationSecs, 2)}`);
  return parts.join(' ');
}
