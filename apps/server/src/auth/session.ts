// Session token generation, hashing, cookie serialization and sliding-expiry authentication.
import { createHash, randomBytes } from 'node:crypto';
import { SESSION_COOKIE, type Session } from '@md/protocol/auth';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Clock } from '../contracts/clock.ts';
import type { AuthRepository, StoredSession } from '../contracts/repositories/auth.ts';
import { isSecureRequest } from '../http/security.ts';

export const SESSION_TOKEN_BYTES = 32;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_REFRESH_THRESHOLD_MS = SESSION_TTL_MS / 2;
const SESSION_MAX_AGE_SECONDS = Math.floor(SESSION_TTL_MS / 1000);

export interface SessionTokenPair {
  readonly token: string;
  readonly tokenHash: string;
}

/** Hashes a raw session token with SHA-256 (hex). Only hashes are ever stored. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Generates a 32-byte random session token and its SHA-256 hash. */
export function generateSessionToken(): SessionTokenPair {
  const token = randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
  return { token, tokenHash: hashSessionToken(token) };
}

/** Converts a stored session into the protocol wire shape (never exposing `tokenHash`). */
export function toProtocolSession(stored: StoredSession, current: boolean): Session {
  return {
    id: stored.id,
    current,
    createdAt: stored.createdAt,
    lastSeenAt: stored.lastSeenAt,
    expiresAt: stored.expiresAt,
    ...(stored.userAgent === undefined ? {} : { userAgent: stored.userAgent }),
    ...(stored.address === undefined ? {} : { address: stored.address }),
  };
}

/** Sets the `md_session` cookie with HttpOnly, SameSite=Strict, Path=/, and Secure on HTTPS. */
export function setSessionCookie(
  reply: FastifyReply,
  token: string,
  secure: boolean,
  maxAgeSeconds: number = SESSION_MAX_AGE_SECONDS,
): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    secure,
    maxAge: maxAgeSeconds,
  });
}

/** Clears the `md_session` cookie using matching attributes. */
export function clearSessionCookie(reply: FastifyReply, secure: boolean): void {
  reply.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    secure,
  });
}

export interface AuthenticateDeps {
  readonly auth: AuthRepository;
  readonly clock: Clock;
  readonly trustProxy: boolean;
}

/**
 * Resolves the active session for `request` from `md_session`.
 * - Expired sessions are deleted and treated as unauthenticated.
 * - Active sessions past half their 30-day lifetime are slid forward by 30 days and re-cookied.
 */
export function authenticateRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: AuthenticateDeps,
): StoredSession | undefined {
  const rawToken = request.cookies?.[SESSION_COOKIE];
  if (typeof rawToken !== 'string' || rawToken.length === 0) {
    return undefined;
  }

  const tokenHash = hashSessionToken(rawToken);
  const stored = deps.auth.sessionByTokenHash(tokenHash);
  if (stored === undefined) {
    return undefined;
  }

  const now = deps.clock.now();
  if (stored.expiresAt <= now) {
    deps.auth.removeSession(stored.id);
    return undefined;
  }

  const remainingMs = stored.expiresAt - now;
  if (remainingMs <= SESSION_REFRESH_THRESHOLD_MS) {
    const newExpiresAt = now + SESSION_TTL_MS;
    const touched = deps.auth.touchSession(stored.id, now, newExpiresAt);
    if (touched.ok) {
      const secure = isSecureRequest(request, deps.trustProxy);
      setSessionCookie(reply, rawToken, secure, SESSION_MAX_AGE_SECONDS);
      return touched.value;
    }
    if (touched.error.code === 'not_found') {
      return undefined;
    }
  }

  return stored;
}
