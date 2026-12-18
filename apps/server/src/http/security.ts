// Security headers, HTTPS detection, and same-origin verification for mutations and WebSockets.
import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * The pages' policy, so that a value that ever reached the page as markup would do little: scripts
 * and workers from the app's own files only (the Pine worker, its own policy, alone may eval), no
 * plugin, no `<base>` to move where relative URLs point, forms that post nowhere but here, and no
 * framing. `object-src`, `base-uri` and `form-action` do not fall back to `default-src`, so each
 * is named (S6). Images may be `data:` and `blob:` URLs: the share image is drawn as one.
 */
export const CSP_HEADER =
  "default-src 'self'; script-src 'self'; worker-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export const SECURITY_HEADERS = {
  'content-security-policy': CSP_HEADER,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
} as const;

const ORIGIN_SYNTAX = /^https?:\/\/[^/?#@\s]+$/i;
const HOST_SYNTAX = /^[^/?#@\s]+$/;

/** Applies the mandatory security headers to every HTTP response, with `policy` as its CSP. */
export function applySecurityHeaders(reply: FastifyReply, policy: string = CSP_HEADER): void {
  reply.header('content-security-policy', policy);
  reply.header('x-content-type-options', SECURITY_HEADERS['x-content-type-options']);
  reply.header('referrer-policy', SECURITY_HEADERS['referrer-policy']);
  reply.header('cross-origin-opener-policy', SECURITY_HEADERS['cross-origin-opener-policy']);
}

/**
 * Which proxies in front of the server are believed (S4): `false` none, `true` the one nearest
 * the server, a number that many hops counted from the server. Only those hops' forwarding headers
 * are read; whatever a client wrote further left is ignored.
 */
export type ProxyTrust = boolean | number;

/** The most proxy hops a server trusts. */
export const MAX_TRUSTED_HOPS = 16;

/** The hops `trust` believes: 0 for none, 1 for `true`. */
export function trustedHops(trust: ProxyTrust): number {
  if (trust === true) return 1;
  if (trust === false || !Number.isFinite(trust)) return 0;
  return Math.min(MAX_TRUSTED_HOPS, Math.max(0, Math.floor(trust)));
}

/**
 * Reads a proxy-trust setting (`MD_TRUST_PROXY` on both servers): `true`, `yes` or `1` for the
 * one proxy in front, `false`, `no`, `0` or nothing for none, or the number of hops to trust,
 * at most `MAX_TRUSTED_HOPS`.
 */
export function parseProxyTrust(
  raw: string,
):
  | { readonly ok: true; readonly trust: ProxyTrust }
  | { readonly ok: false; readonly message: string } {
  const text = raw.trim().toLowerCase();
  if (/^\d{1,3}$/.test(text)) {
    const hops = Number(text);
    if (hops > MAX_TRUSTED_HOPS) {
      return { ok: false, message: `Trust at most ${MAX_TRUSTED_HOPS} proxy hops.` };
    }
    return { ok: true, trust: hops === 0 ? false : hops === 1 ? true : hops };
  }
  if (text === '' || text === 'false' || text === 'no') return { ok: true, trust: false };
  if (text === 'true' || text === 'yes') return { ok: true, trust: true };
  return { ok: false, message: 'Must be true, false, or the number of proxy hops to trust.' };
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (value === undefined) return undefined;
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined) return undefined;
  const comma = raw.indexOf(',');
  const first = (comma === -1 ? raw : raw.slice(0, comma)).trim();
  return first.length > 0 ? first : undefined;
}

/**
 * The entry of a forwarding header (`X-Forwarded-Host`, `X-Forwarded-Proto`) that the farthest
 * trusted proxy wrote. Each proxy appends what it saw, so the last `hops` entries are the trusted
 * ones and the leftmost of them is the one facing the client; entries further left came from the
 * client and are never read. Undefined when no hop is trusted or the header is empty.
 */
export function forwardedValue(
  value: string | string[] | undefined,
  trust: ProxyTrust,
): string | undefined {
  const hops = trustedHops(trust);
  if (hops === 0 || value === undefined) return undefined;
  const entries = (Array.isArray(value) ? value.join(',') : value)
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return entries[Math.max(0, entries.length - hops)];
}

/** Whether the raw TCP socket is a TLS socket. */
export function isSocketEncrypted(request: FastifyRequest): boolean {
  const socket = request.raw.socket as { readonly encrypted?: boolean } | null | undefined;
  return socket?.encrypted === true;
}

/**
 * Whether the request arrived over HTTPS.
 * Respects `X-Forwarded-Proto: https` ONLY from a trusted hop (`forwardedValue`).
 */
export function isSecureHeaders(
  headers: IncomingHttpHeaders,
  socketEncrypted: boolean,
  trustProxy: ProxyTrust,
): boolean {
  if (socketEncrypted) return true;
  const forwardedProto = forwardedValue(headers['x-forwarded-proto'], trustProxy);
  return forwardedProto?.toLowerCase() === 'https';
}

/** Whether `request` arrived over HTTPS (directly or via a trusted proxy). */
export function isSecureRequest(request: FastifyRequest, trustProxy: ProxyTrust): boolean {
  return isSecureHeaders(request.headers, isSocketEncrypted(request), trustProxy);
}

/** Whether the request headers ask for a WebSocket upgrade. */
export function isWebSocketUpgrade(headers: IncomingHttpHeaders): boolean {
  const upgrade = firstHeaderValue(headers.upgrade);
  return upgrade?.toLowerCase() === 'websocket';
}

/**
 * Whether this request must pass the same-origin check:
 * every non-GET/HEAD request, plus every WebSocket upgrade.
 */
export function requiresOriginCheck(method: string, headers: IncomingHttpHeaders): boolean {
  if (isWebSocketUpgrade(headers)) return true;
  const upper = method.toUpperCase();
  return upper !== 'GET' && upper !== 'HEAD';
}

/**
 * Computes the server's own normalized origin (`scheme://host[:port]`) for a request.
 * Uses `X-Forwarded-Proto` and `X-Forwarded-Host` ONLY as a trusted hop wrote them.
 */
export function expectedOrigin(
  headers: IncomingHttpHeaders,
  socketEncrypted: boolean,
  trustProxy: ProxyTrust,
): string | undefined {
  const scheme = isSecureHeaders(headers, socketEncrypted, trustProxy) ? 'https' : 'http';
  const rawHost =
    forwardedValue(headers['x-forwarded-host'], trustProxy) ?? firstHeaderValue(headers.host);

  if (rawHost === undefined || !HOST_SYNTAX.test(rawHost)) {
    return undefined;
  }

  try {
    const parsed = new URL(`${scheme}://${rawHost}`);
    if (parsed.username !== '' || parsed.password !== '' || parsed.pathname !== '/') {
      return undefined;
    }
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/**
 * Verifies that `Origin` is present, syntactically valid, and equals the server's own origin
 * (scheme, host, and port). Fails closed on missing or malformed headers.
 */
export function checkOrigin(
  headers: IncomingHttpHeaders,
  socketEncrypted: boolean,
  trustProxy: ProxyTrust,
): boolean {
  const rawOrigin = headers.origin;
  if (typeof rawOrigin !== 'string' || !ORIGIN_SYNTAX.test(rawOrigin)) {
    return false;
  }

  const serverOrigin = expectedOrigin(headers, socketEncrypted, trustProxy);
  if (serverOrigin === undefined) {
    return false;
  }

  try {
    const parsedOrigin = new URL(rawOrigin);
    if (
      (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') ||
      parsedOrigin.username !== '' ||
      parsedOrigin.password !== '' ||
      parsedOrigin.pathname !== '/' ||
      parsedOrigin.search !== '' ||
      parsedOrigin.hash !== ''
    ) {
      return false;
    }
    return parsedOrigin.origin === serverOrigin;
  } catch {
    return false;
  }
}
