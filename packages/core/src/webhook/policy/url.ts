// Ported from DegenView src/model/webhook/policy.rs (GPL-3.0-only).
import type { WebhookDeliveryError } from '@md/protocol/webhook';

/**
 * A URL split into the parts the policy and the redactor care about. Not a general URL
 * parser: it understands `scheme://[userinfo@]host[:port][/path][?query][#fragment]`.
 */
export interface ParsedUrl {
  readonly scheme: string;
  readonly userinfo: string | undefined;
  readonly host: string;
  readonly port: number | undefined;
  readonly path: string;
  readonly query: string | undefined;
  readonly fragment: string | undefined;
}

export const ALLOWED_SCHEMES = ['http', 'https'] as const;

export type AllowedScheme = (typeof ALLOWED_SCHEMES)[number];

export type UrlValidationError = 'invalid_url' | 'unsupported_scheme' | 'unsupported_port';

export type UrlValidationResult =
  | { readonly ok: true; readonly url: ParsedUrl }
  | { readonly ok: false; readonly error: UrlValidationError };

const FORBIDDEN_URL_ASCII = '<>"\\^`{|}';
const MAX_U32 = 0xffff_ffff;

function isControlChar(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

/** Characters that make a string no URL at all (RFC 3986 forbids them unescaped). */
function hasForbiddenUrlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (
      code === undefined ||
      isControlChar(code) ||
      /\s/u.test(ch) ||
      FORBIDDEN_URL_ASCII.includes(ch)
    ) {
      return true;
    }
  }
  return false;
}

function splitOnce(text: string, delimiter: string): readonly [string, string] | undefined {
  const index = text.indexOf(delimiter);
  if (index === -1) return undefined;
  return [text.slice(0, index), text.slice(index + delimiter.length)];
}

function rsplitOnce(text: string, delimiter: string): readonly [string, string] | undefined {
  const index = text.lastIndexOf(delimiter);
  if (index === -1) return undefined;
  return [text.slice(0, index), text.slice(index + delimiter.length)];
}

function isValidScheme(scheme: string): boolean {
  if (scheme.length === 0) return false;
  return /^[A-Za-z][A-Za-z0-9+.-]*$/.test(scheme);
}

/**
 * `host`, `host:port`, `[v6]`, `[v6]:port`. A port that is not all digits is no URL;
 * its range is the policy's business (`unsupported_port`).
 */
function splitHostPort(text: string): readonly [string, number | undefined] | undefined {
  let host: string;
  let portText: string | undefined;

  if (text.startsWith('[')) {
    const inside = splitOnce(text.slice(1), ']');
    if (inside === undefined) return undefined;
    host = inside[0];
    const after = inside[1];
    if (after === '') {
      portText = undefined;
    } else if (after.startsWith(':')) {
      portText = after.slice(1);
    } else {
      return undefined;
    }
  } else {
    const split = rsplitOnce(text, ':');
    if (split !== undefined) {
      host = split[0];
      portText = split[1];
    } else {
      host = text;
      portText = undefined;
    }
  }

  let port: number | undefined;
  if (portText === undefined || portText === '') {
    port = undefined;
  } else if (/^[0-9]+$/.test(portText)) {
    const parsed = Number(portText);
    port = !Number.isSafeInteger(parsed) || parsed > MAX_U32 ? MAX_U32 : parsed;
  } else {
    return undefined;
  }

  return [host, port];
}

/** Splits `text`, or `undefined` when it is not a URL with a scheme and an authority. */
export function parseUrl(text: string): ParsedUrl | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0 || hasForbiddenUrlChar(trimmed)) {
    return undefined;
  }
  const schemeSplit = splitOnce(trimmed, '://');
  if (schemeSplit === undefined) return undefined;
  const [scheme, afterScheme] = schemeSplit;
  if (!isValidScheme(scheme)) return undefined;

  const fragSplit = splitOnce(afterScheme, '#');
  const beforeFrag = fragSplit !== undefined ? fragSplit[0] : afterScheme;
  const fragment = fragSplit !== undefined ? fragSplit[1] : undefined;

  const querySplit = splitOnce(beforeFrag, '?');
  const beforeQuery = querySplit !== undefined ? querySplit[0] : beforeFrag;
  const query = querySplit !== undefined ? querySplit[1] : undefined;

  const slashIndex = beforeQuery.indexOf('/');
  const authority = slashIndex === -1 ? beforeQuery : beforeQuery.slice(0, slashIndex);
  const path = slashIndex === -1 ? '' : beforeQuery.slice(slashIndex);

  const atSplit = rsplitOnce(authority, '@');
  const userinfo = atSplit !== undefined ? atSplit[0] : undefined;
  const hostPort = atSplit !== undefined ? atSplit[1] : authority;

  const hostPortSplit = splitHostPort(hostPort);
  if (hostPortSplit === undefined) return undefined;
  const [host, port] = hostPortSplit;

  return {
    scheme: scheme.toLowerCase(),
    userinfo,
    host,
    port,
    path,
    query,
    fragment,
  };
}

/**
 * The one place that decides which webhook URLs are acceptable.
 *
 * Policy: `http` and `https` only, a host is required, any port in 1..=65535. Loopback,
 * link-local and private-network hosts pass here, for local trading bridges and dev servers:
 * whether the server may reach one is its operator's setting, checked on the address a name
 * stands for as the request is sent (`private_address`).
 */
export function validateUrl(text: string): UrlValidationResult {
  const parsed = parseUrl(text);
  if (parsed === undefined) {
    return { ok: false, error: 'invalid_url' };
  }
  const allowed: readonly string[] = ALLOWED_SCHEMES;
  if (!allowed.includes(parsed.scheme)) {
    return { ok: false, error: 'unsupported_scheme' };
  }
  if (parsed.host.length === 0) {
    return { ok: false, error: 'invalid_url' };
  }
  if (parsed.port !== undefined && (parsed.port < 1 || parsed.port > 65_535)) {
    return { ok: false, error: 'unsupported_port' };
  }
  return { ok: true, url: parsed };
}

/** A message for the editor. Never includes the URL. */
export function urlMessage(error: WebhookDeliveryError): string {
  switch (error) {
    case 'unsupported_scheme':
      return 'Use an http:// or https:// address.';
    case 'unsupported_port':
      return 'The port must be between 1 and 65535.';
    case 'secret_in_host':
      return "The secret can't go in the host. Use it in the path or after a ?.";
    default:
      return 'Enter a full address, such as https://example.com/hook.';
  }
}
