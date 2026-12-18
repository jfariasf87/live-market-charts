import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_COOKIE, Session, SessionList, SetupStatus } from '@md/protocol/auth';
import { Problem } from '@md/protocol/errors';
import { defineRoutes } from '@md/protocol/route';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ServerConfig } from '../config.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { PROBLEM_CONTENT_TYPE } from '../http/problem.ts';
import { defineHandler, type RouteModule } from '../http/route.ts';
import { openSecretVault } from '../secrets/index.ts';
import { LOGIN_MAX_FAILURES, LOGIN_MAX_FAILURES_OVERALL, LOGIN_WINDOW_MS } from './rate-limit.ts';
import { hashSessionToken, SESSION_REFRESH_THRESHOLD_MS, SESSION_TTL_MS } from './session.ts';
import { setupCodeIn } from './testing.ts';

const ORIGIN_HEADERS = {
  host: '127.0.0.1:8080',
  origin: 'http://127.0.0.1:8080',
} as const;

const PROTECTED_ROUTES = defineRoutes({
  ping: {
    method: 'GET',
    path: '/test-protected',
    response: z.object({ sessionId: z.string() }),
    auth: true,
  },
});

const protectedTestModule: RouteModule = () => [
  defineHandler(PROTECTED_ROUTES.ping, ({ session }) => ({ sessionId: session.id })),
];

interface Harness {
  readonly dir: string;
  readonly clock: ManualClock;
  readonly logger: RecordingLogger;
  readonly store: Extract<ReturnType<typeof openDataStore>, { ok: true }>['store'];
  readonly vault: Extract<ReturnType<typeof openSecretVault>, { ok: true }>['vault'];
  readonly app: Awaited<ReturnType<typeof buildApp>>;
  readonly revokedIds: string[];
  cleanup(): Promise<void>;
}

const harnesses: Harness[] = [];

async function createHarness(options?: { readonly trustProxy?: boolean }): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'md-s02-auth-'));
  const clock = new ManualClock(1_700_000_000_000);
  const logger = new RecordingLogger();
  const files = dataFiles(dir);
  const opened = openDataStore(files.data, logger);
  if (!opened.ok) {
    throw new Error(`openDataStore failed: ${opened.error.kind}`);
  }
  const vaultOpened = openSecretVault({ dataDir: dir, env: {}, logger });
  if (!vaultOpened.ok) {
    opened.store.close();
    throw new Error(`openSecretVault failed: ${vaultOpened.error.message}`);
  }

  const config: ServerConfig = {
    dataDir: dir,
    host: '127.0.0.1',
    port: 8080,
    trustProxy: options?.trustProxy ?? false,
    webRoot: join(dir, 'web'),
    logLevel: 'info',
  };

  const revokedIds: string[] = [];
  const app = await buildApp({
    config,
    clock,
    logger,
    auth: opened.store.auth,
    vault: vaultOpened.vault,
    onSessionRevoked: (id) => revokedIds.push(id),
    extraModules: [protectedTestModule],
  });

  const harness: Harness = {
    dir,
    clock,
    logger,
    store: opened.store,
    vault: vaultOpened.vault,
    app,
    revokedIds,
    async cleanup(): Promise<void> {
      await app.close();
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  harnesses.push(harness);
  return harness;
}

function getSetCookieHeaders(
  headers: Record<string, string | string[] | number | undefined>,
): string[] {
  const value = headers['set-cookie'];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [String(value)];
}

function extractSessionCookie(headers: Record<string, string | string[] | number | undefined>): {
  readonly rawHeader: string;
  readonly token: string;
} {
  const setCookies = getSetCookieHeaders(headers);
  const line = setCookies.find((entry) => entry.startsWith(`${SESSION_COOKIE}=`));
  expect(line).toBeDefined();
  const rawHeader = line ?? '';
  const semi = rawHeader.indexOf(';');
  const pair = semi === -1 ? rawHeader : rawHeader.slice(0, semi);
  const token = pair.slice(`${SESSION_COOKIE}=`.length);
  return { rawHeader, token };
}

function assertNoneInLogs(logger: RecordingLogger, secrets: readonly string[]): void {
  const serialized = JSON.stringify(logger.entries);
  for (const secret of secrets) {
    expect(secret.length).toBeGreaterThan(0);
    expect(serialized).not.toContain(secret);
  }
}

afterEach(async () => {
  while (harnesses.length > 0) {
    const h = harnesses.pop();
    if (h !== undefined) await h.cleanup();
  }
});

describe('auth routes, sessions, cookies and rate limits', () => {
  it('supports setup, login, session inspection, logout and refuses a second setup', async () => {
    const h = await createHarness();
    const password = 'super-secret-passphrase-1';
    const vaultSecret = 'vault-api-key-value-999';
    h.vault.seal(vaultSecret);

    // Before setup: needsSetup is true and login is refused with setup_required (409).
    const statusBefore = await h.app.inject({ method: 'GET', url: '/api/auth/setup' });
    expect(statusBefore.statusCode).toBe(200);
    expect(SetupStatus.parse(statusBefore.json())).toEqual({
      needsSetup: true,
      needsCode: false,
    });

    const loginBeforeSetup = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: ORIGIN_HEADERS,
      payload: { password },
    });
    expect(loginBeforeSetup.statusCode).toBe(409);
    expect(loginBeforeSetup.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
    expect(Problem.parse(loginBeforeSetup.json()).code).toBe('setup_required');

    // First-run setup succeeds and issues a session cookie.
    const setupRes = await h.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: { ...ORIGIN_HEADERS, 'user-agent': 'TestBrowser/1.0' },
      payload: { password, confirmation: password },
    });
    expect(setupRes.statusCode).toBe(200);
    const setupSession = Session.parse(setupRes.json());
    expect(setupSession.current).toBe(true);
    expect(setupSession.createdAt).toBe(h.clock.now());
    expect(setupSession.expiresAt).toBe(h.clock.now() + SESSION_TTL_MS);
    expect(setupSession.userAgent).toBe('TestBrowser/1.0');
    const { token: setupToken } = extractSessionCookie(setupRes.headers);

    // Setup status is now false.
    const statusAfter = await h.app.inject({ method: 'GET', url: '/api/auth/setup' });
    expect(SetupStatus.parse(statusAfter.json())).toEqual({
      needsSetup: false,
      needsCode: false,
    });

    // A second setup attempt is refused with 409 setup_already_done.
    const secondSetup = await h.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: ORIGIN_HEADERS,
      payload: { password: 'another-password-value', confirmation: 'another-password-value' },
    });
    expect(secondSetup.statusCode).toBe(409);
    expect(Problem.parse(secondSetup.json()).code).toBe('setup_already_done');

    // Login opens a second session.
    const loginRes = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: ORIGIN_HEADERS,
      payload: { password },
    });
    expect(loginRes.statusCode).toBe(200);
    const loginSession = Session.parse(loginRes.json());
    expect(loginSession.id).not.toBe(setupSession.id);
    const { token: loginToken } = extractSessionCookie(loginRes.headers);

    // Current session endpoint returns the session.
    const sessionRes = await h.app.inject({
      method: 'GET',
      url: '/api/auth/session',
      headers: { cookie: `${SESSION_COOKIE}=${loginToken}` },
    });
    expect(sessionRes.statusCode).toBe(200);
    expect(Session.parse(sessionRes.json()).id).toBe(loginSession.id);

    // Sessions list includes both, with only the caller marked current.
    const listRes = await h.app.inject({
      method: 'GET',
      url: '/api/auth/sessions',
      headers: { cookie: `${SESSION_COOKIE}=${loginToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    const list = SessionList.parse(listRes.json());
    expect(list.sessions).toHaveLength(2);
    expect(list.sessions.find((s) => s.id === loginSession.id)?.current).toBe(true);
    expect(list.sessions.find((s) => s.id === setupSession.id)?.current).toBe(false);

    // Logout removes the session and clears the cookie.
    const logoutRes = await h.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { ...ORIGIN_HEADERS, cookie: `${SESSION_COOKIE}=${loginToken}` },
    });
    expect(logoutRes.statusCode).toBe(204);
    expect(logoutRes.body).toBe('');
    expect(h.revokedIds).toContain(loginSession.id);
    const cleared = getSetCookieHeaders(logoutRes.headers).find((c) =>
      c.startsWith(`${SESSION_COOKIE}=`),
    );
    expect(cleared).toBeDefined();
    expect(cleared).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);

    // The logged-out token is now rejected with 401.
    const afterLogout = await h.app.inject({
      method: 'GET',
      url: '/api/auth/session',
      headers: { cookie: `${SESSION_COOKIE}=${loginToken}` },
    });
    expect(afterLogout.statusCode).toBe(401);
    expect(Problem.parse(afterLogout.json()).code).toBe('unauthenticated');

    // No password, raw token, or vault secret ever reached the logger.
    assertNoneInLogs(h.logger, [password, setupToken, loginToken, vaultSecret]);
  });

  it('stores only SHA-256 hashes of session tokens in the repository and SQLite', async () => {
    const h = await createHarness();
    const password = 'hashed-token-check-pass';

    const setupRes = await h.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: ORIGIN_HEADERS,
      payload: { password, confirmation: password },
    });
    expect(setupRes.statusCode).toBe(200);
    const { token } = extractSessionCookie(setupRes.headers);

    const sessions = h.store.auth.sessions();
    expect(sessions).toHaveLength(1);
    const stored = sessions[0];
    expect(stored).toBeDefined();
    expect(stored?.tokenHash).toBe(hashSessionToken(token));
    expect(stored?.tokenHash).not.toBe(token);
    expect(JSON.stringify(sessions)).not.toContain(token);

    // Also inspect the raw SQLite table directly to confirm raw token is absent.
    const rawRows = h.store.database.all('SELECT * FROM session');
    expect(JSON.stringify(rawRows)).not.toContain(token);
    expect(JSON.stringify(rawRows)).toContain(hashSessionToken(token));

    // Also confirm password hash is not plaintext.
    const storedPasswordHash = h.store.auth.passwordHash();
    expect(storedPasswordHash).toBeDefined();
    expect(storedPasswordHash).toMatch(/^scrypt\$v1\$/);
    expect(storedPasswordHash).not.toContain(password);

    assertNoneInLogs(h.logger, [password, token]);
  });

  it('rate limits login after 5 failures per 15 minutes and resets on success', async () => {
    const h = await createHarness();
    const password = 'rate-limit-valid-password';
    const wrongPassword = 'wrong-password-attempt';

    await h.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: ORIGIN_HEADERS,
      payload: { password, confirmation: password },
    });

    // 5 failed attempts return 401 invalid_credentials.
    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: ORIGIN_HEADERS,
        payload: { password: wrongPassword },
      });
      expect(res.statusCode).toBe(401);
      expect(Problem.parse(res.json()).code).toBe('invalid_credentials');
      await h.clock.advance(1_000);
    }

    // 6th attempt is rate-limited (429) with retryAfterMs and Retry-After even with valid password.
    const blocked = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: ORIGIN_HEADERS,
      payload: { password },
    });
    expect(blocked.statusCode).toBe(429);
    const problem = Problem.parse(blocked.json());
    expect(problem.code).toBe('rate_limited');
    expect(problem.retryAfterMs).toBeGreaterThan(0);
    expect(problem.retryAfterMs).toBeLessThanOrEqual(LOGIN_WINDOW_MS);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    // Advance past the 15-minute window: login succeeds and resets the failure count.
    await h.clock.advance(LOGIN_WINDOW_MS);
    const okRes = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: ORIGIN_HEADERS,
      payload: { password },
    });
    expect(okRes.statusCode).toBe(200);
    const { token } = extractSessionCookie(okRes.headers);

    // Confirm counter was reset: 5 more failures are allowed before hitting 429 again.
    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      const fail = await h.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: ORIGIN_HEADERS,
        payload: { password: wrongPassword },
      });
      expect(fail.statusCode).toBe(401);
    }
    const blockedAgain = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: ORIGIN_HEADERS,
      payload: { password: wrongPassword },
    });
    expect(blockedAgain.statusCode).toBe(429);

    assertNoneInLogs(h.logger, [password, wrongPassword, token]);
  });

  it('sets cookie flags properly over plain HTTP and with a trusted proxy', async () => {
    const password = 'cookie-flags-test-pass';

    // 1. Plain HTTP with trustProxy=false: no Secure even when X-Forwarded-Proto: https is spoofed.
    const untrusted = await createHarness({ trustProxy: false });
    const plainRes = await untrusted.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: {
        ...ORIGIN_HEADERS,
        'x-forwarded-proto': 'https',
      },
      payload: { password, confirmation: password },
    });
    expect(plainRes.statusCode).toBe(200);
    const { rawHeader: plainCookie, token: plainToken } = extractSessionCookie(plainRes.headers);
    expect(plainCookie).toContain('HttpOnly');
    expect(plainCookie).toContain('SameSite=Strict');
    expect(plainCookie).toContain('Path=/');
    expect(plainCookie).not.toMatch(/;\s*Secure(?:;|$)/i);

    // 2. Trusted proxy with X-Forwarded-Proto: https -> Secure IS set.
    const trusted = await createHarness({ trustProxy: true });
    const httpsRes = await trusted.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: {
        host: 'dash.tailnet.ts.net',
        origin: 'https://dash.tailnet.ts.net',
        'x-forwarded-proto': 'https',
      },
      payload: { password, confirmation: password, code: setupCodeIn(trusted.logger) },
    });
    expect(httpsRes.statusCode).toBe(200);
    const { rawHeader: httpsCookie, token: httpsToken } = extractSessionCookie(httpsRes.headers);
    expect(httpsCookie).toContain('HttpOnly');
    expect(httpsCookie).toContain('SameSite=Strict');
    expect(httpsCookie).toContain('Path=/');
    expect(httpsCookie).toMatch(/;\s*Secure(?:;|$)/i);

    // 3. Trusted proxy over plain HTTP (no X-Forwarded-Proto: https) -> Secure NOT set.
    const trustedPlain = await trusted.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: {
        host: '127.0.0.1:8080',
        origin: 'http://127.0.0.1:8080',
        'x-forwarded-proto': 'http',
      },
      payload: { password },
    });
    expect(trustedPlain.statusCode).toBe(200);
    const { rawHeader: trustedPlainCookie, token: trustedPlainToken } = extractSessionCookie(
      trustedPlain.headers,
    );
    expect(trustedPlainCookie).toContain('HttpOnly');
    expect(trustedPlainCookie).toContain('SameSite=Strict');
    expect(trustedPlainCookie).toContain('Path=/');
    expect(trustedPlainCookie).not.toMatch(/;\s*Secure(?:;|$)/i);

    assertNoneInLogs(untrusted.logger, [password, plainToken]);
    assertNoneInLogs(trusted.logger, [password, httpsToken, trustedPlainToken]);
  });

  it('implements 30-day sliding expiry after half-life and rejects expired sessions', async () => {
    const h = await createHarness();
    const password = 'sliding-expiry-password';
    const t0 = h.clock.now();

    const setupRes = await h.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: ORIGIN_HEADERS,
      payload: { password, confirmation: password },
    });
    const { token } = extractSessionCookie(setupRes.headers);
    const initialExpires = t0 + SESSION_TTL_MS;

    // Before half-life (10 days): session stays valid, expiry does NOT slide, no Set-Cookie.
    await h.clock.advance(10 * 24 * 60 * 60 * 1000);
    const earlyRes = await h.app.inject({
      method: 'GET',
      url: '/api/auth/session',
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(earlyRes.statusCode).toBe(200);
    expect(Session.parse(earlyRes.json()).expiresAt).toBe(initialExpires);
    expect(getSetCookieHeaders(earlyRes.headers)).toHaveLength(0);

    // Past half-life (total 16 days): session slides to now + 30 days and re-issues Set-Cookie.
    await h.clock.advance(6 * 24 * 60 * 60 * 1000);
    const slideAt = h.clock.now();
    expect(initialExpires - slideAt).toBeLessThanOrEqual(SESSION_REFRESH_THRESHOLD_MS);

    const slidRes = await h.app.inject({
      method: 'GET',
      url: '/api/auth/session',
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(slidRes.statusCode).toBe(200);
    const slidSession = Session.parse(slidRes.json());
    expect(slidSession.lastSeenAt).toBe(slideAt);
    expect(slidSession.expiresAt).toBe(slideAt + SESSION_TTL_MS);
    const { token: refreshedToken } = extractSessionCookie(slidRes.headers);
    expect(refreshedToken).toBe(token);

    // Advance to exact expiry (30 days after slideAt): rejected with 401 and removed.
    await h.clock.advance(SESSION_TTL_MS);
    const expiredRes = await h.app.inject({
      method: 'GET',
      url: '/api/auth/session',
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(expiredRes.statusCode).toBe(401);
    expect(Problem.parse(expiredRes.json()).code).toBe('unauthenticated');
    expect(h.store.auth.sessions()).toHaveLength(0);

    assertNoneInLogs(h.logger, [password, token]);
  });

  it('revokes every other session on password change while keeping the current session', async () => {
    const h = await createHarness();
    const oldPassword = 'old-password-12345';
    const newPassword = 'new-password-67890';

    const s1Res = await h.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: ORIGIN_HEADERS,
      payload: { password: oldPassword, confirmation: oldPassword },
    });
    const s1 = Session.parse(s1Res.json());
    const { token: t1 } = extractSessionCookie(s1Res.headers);

    const s2Res = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: ORIGIN_HEADERS,
      payload: { password: oldPassword },
    });
    const s2 = Session.parse(s2Res.json());
    const { token: t2 } = extractSessionCookie(s2Res.headers);

    // Wrong current password is rejected with 401.
    const badChange = await h.app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { ...ORIGIN_HEADERS, cookie: `${SESSION_COOKIE}=${t1}` },
      payload: {
        currentPassword: 'not-the-current-password',
        newPassword,
        confirmation: newPassword,
      },
    });
    expect(badChange.statusCode).toBe(401);
    expect(Problem.parse(badChange.json()).code).toBe('invalid_credentials');

    // Valid password change from session 1 revokes session 2 and keeps session 1.
    const changeRes = await h.app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { ...ORIGIN_HEADERS, cookie: `${SESSION_COOKIE}=${t1}` },
      payload: {
        currentPassword: oldPassword,
        newPassword,
        confirmation: newPassword,
      },
    });
    expect(changeRes.statusCode).toBe(204);
    expect(h.revokedIds).toEqual([s2.id]);

    // Session 1 still works.
    const s1Check = await h.app.inject({
      method: 'GET',
      url: '/api/auth/session',
      headers: { cookie: `${SESSION_COOKIE}=${t1}` },
    });
    expect(s1Check.statusCode).toBe(200);
    expect(Session.parse(s1Check.json()).id).toBe(s1.id);

    // Session 2 is signed out.
    const s2Check = await h.app.inject({
      method: 'GET',
      url: '/api/auth/session',
      headers: { cookie: `${SESSION_COOKIE}=${t2}` },
    });
    expect(s2Check.statusCode).toBe(401);

    // Old password no longer logs in; new password logs in.
    const oldLogin = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: ORIGIN_HEADERS,
      payload: { password: oldPassword },
    });
    expect(oldLogin.statusCode).toBe(401);

    const newLogin = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: ORIGIN_HEADERS,
      payload: { password: newPassword },
    });
    expect(newLogin.statusCode).toBe(200);
    const { token: t3 } = extractSessionCookie(newLogin.headers);

    assertNoneInLogs(h.logger, [oldPassword, newPassword, t1, t2, t3]);
  });

  it('revokes individual sessions and enforces auth: true on protected routes', async () => {
    const h = await createHarness();
    const password = 'revoke-and-guard-pass';

    // Protected route without session -> 401 unauthenticated.
    const unauth = await h.app.inject({ method: 'GET', url: '/api/test-protected' });
    expect(unauth.statusCode).toBe(401);
    expect(Problem.parse(unauth.json()).code).toBe('unauthenticated');

    const s1Res = await h.app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: ORIGIN_HEADERS,
      payload: { password, confirmation: password },
    });
    const s1 = Session.parse(s1Res.json());
    const { token: t1 } = extractSessionCookie(s1Res.headers);

    const s2Res = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: ORIGIN_HEADERS,
      payload: { password },
    });
    const s2 = Session.parse(s2Res.json());
    const { token: t2 } = extractSessionCookie(s2Res.headers);

    // Protected route with valid session succeeds.
    const authed = await h.app.inject({
      method: 'GET',
      url: '/api/test-protected',
      headers: { cookie: `${SESSION_COOKIE}=${t1}` },
    });
    expect(authed.statusCode).toBe(200);
    expect(authed.json()).toEqual({ sessionId: s1.id });

    // Revoking an unknown session id returns 404 not_found.
    const missing = await h.app.inject({
      method: 'DELETE',
      url: '/api/auth/sessions/nonexistent-id',
      headers: { ...ORIGIN_HEADERS, cookie: `${SESSION_COOKIE}=${t1}` },
    });
    expect(missing.statusCode).toBe(404);
    expect(Problem.parse(missing.json()).code).toBe('not_found');

    // Revoking session 2 from session 1 invalidates session 2 without clearing session 1's cookie.
    const revokeOther = await h.app.inject({
      method: 'DELETE',
      url: `/api/auth/sessions/${s2.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: `${SESSION_COOKIE}=${t1}` },
    });
    expect(revokeOther.statusCode).toBe(204);
    expect(getSetCookieHeaders(revokeOther.headers)).toHaveLength(0);

    const s2After = await h.app.inject({
      method: 'GET',
      url: '/api/test-protected',
      headers: { cookie: `${SESSION_COOKIE}=${t2}` },
    });
    expect(s2After.statusCode).toBe(401);

    // Revoking own session clears the cookie.
    const revokeSelf = await h.app.inject({
      method: 'DELETE',
      url: `/api/auth/sessions/${s1.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: `${SESSION_COOKIE}=${t1}` },
    });
    expect(revokeSelf.statusCode).toBe(204);
    expect(getSetCookieHeaders(revokeSelf.headers).length).toBeGreaterThan(0);

    assertNoneInLogs(h.logger, [password, t1, t2]);
  });

  describe('who may set the first password', () => {
    const password = 'first-password-1';
    const setUp = (h: Harness, options: object = {}, code?: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/auth/setup',
        headers: ORIGIN_HEADERS,
        payload: { password, confirmation: password, ...(code === undefined ? {} : { code }) },
        ...options,
      });
    const status = async (h: Harness, options: object = {}) =>
      (
        await h.app.inject({
          method: 'GET',
          url: '/api/auth/setup',
          headers: ORIGIN_HEADERS,
          ...options,
        })
      ).json();

    /** A request from `host`'s page, with `extra` headers. */
    const from = (host: string, extra: Record<string, string> = {}) => ({
      headers: { host, origin: `http://${host}`, ...extra },
    });

    it.each([
      ['another device', { remoteAddress: '192.168.1.20' }],
      ['another device over IPv6', { remoteAddress: 'fe80::5' }],
      ['Docker’s network', { remoteAddress: '172.17.0.1' }],
      ['a page whose name points here', from('evil.example:8080')],
      ['a name that only starts like this computer', from('localhost.evil.example')],
      [
        'a proxy that adds X-Forwarded-For',
        from('127.0.0.1:8080', { 'x-forwarded-for': '1.2.3.4' }),
      ],
      ['a proxy that adds X-Real-IP', from('127.0.0.1:8080', { 'x-real-ip': '1.2.3.4' })],
      ['a proxy that adds Forwarded', from('127.0.0.1:8080', { forwarded: 'for=1.2.3.4' })],
    ])('asks %s for the code in the log', async (_name, options) => {
      const h = await createHarness();
      expect(await status(h, options)).toEqual({ needsSetup: true, needsCode: true });
      for (const code of [undefined, '', '0000-0000-0000']) {
        const refused = await setUp(h, options, code);
        expect(refused.statusCode).toBe(403);
        expect(Problem.parse(refused.json()).code).toBe('invalid_setup_code');
        expect(getSetCookieHeaders(refused.headers)).toHaveLength(0);
      }
      expect(h.store.auth.passwordHash()).toBeUndefined();

      const code = setupCodeIn(h.logger);
      expect((await setUp(h, options, code.toLowerCase())).statusCode).toBe(200);
      expect(await status(h, options)).toEqual({ needsSetup: false, needsCode: false });
    });

    it.each([
      ['127.0.0.1', '127.0.0.1:8080'],
      ['127.0.0.1', 'localhost:8080'],
      ['::1', '[::1]:8080'],
      ['::ffff:127.0.0.1', 'localhost'],
      ['127.0.0.1', 'dash.localhost:8080'],
    ])('asks a browser on this computer (%s, %s) for none', async (remoteAddress, host) => {
      const h = await createHarness();
      const options = { remoteAddress, ...from(host) };
      expect(await status(h, options)).toEqual({ needsSetup: true, needsCode: false });
      expect((await setUp(h, options)).statusCode).toBe(200);
    });

    it('asks every browser behind a trusted proxy, whose connections all look local', async () => {
      const h = await createHarness({ trustProxy: true });
      expect(await status(h)).toEqual({ needsSetup: true, needsCode: true });
      expect((await setUp(h)).statusCode).toBe(403);
    });

    it('writes the code to the log at the start, once, and none when a password is set', async () => {
      const h = await createHarness();
      const codes = () =>
        h.logger.entries.filter(({ message }) => message?.includes('setup code:'));
      expect(codes()).toHaveLength(1);
      await status(h);
      await setUp(h);
      await status(h);
      expect(codes()).toHaveLength(1);
    });

    it('makes a new code when the password is reset while the server runs', async () => {
      const h = await createHarness();
      const far = { remoteAddress: '192.168.1.20' };
      const first = setupCodeIn(h.logger);
      expect((await setUp(h, far, first)).statusCode).toBe(200);
      expect(h.store.auth.clearPassword().ok).toBe(true);
      expect(await status(h, far)).toEqual({ needsSetup: true, needsCode: true });
      expect((await setUp(h, far, first)).statusCode).toBe(403);
      expect((await setUp(h, far, setupCodeIn(h.logger))).statusCode).toBe(200);
    });
  });

  describe('guessing the password', () => {
    const password = 'the-real-password';
    const signIn = (h: Harness, typed: string, remoteAddress = '127.0.0.1') =>
      h.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: ORIGIN_HEADERS,
        remoteAddress,
        payload: { password: typed },
      });
    async function withPassword(): Promise<{ readonly h: Harness; readonly cookie: string }> {
      const h = await createHarness();
      const done = await h.app.inject({
        method: 'POST',
        url: '/api/auth/setup',
        headers: ORIGIN_HEADERS,
        payload: { password, confirmation: password },
      });
      return { h, cookie: `${SESSION_COOKIE}=${extractSessionCookie(done.headers).token}` };
    }

    it('lets five guesses sent together through, not twenty', async () => {
      const { h } = await withPassword();
      const answers = await Promise.all(
        Array.from({ length: 20 }, (_, i) => signIn(h, `guess-${i}`, '203.0.113.7')),
      );
      const codes = answers.map(({ statusCode }) => statusCode);
      expect(codes.filter((code) => code === 401)).toHaveLength(LOGIN_MAX_FAILURES);
      expect(codes.filter((code) => code === 429)).toHaveLength(20 - LOGIN_MAX_FAILURES);
    });

    it('counts an IPv6 network, not its addresses', async () => {
      const { h } = await withPassword();
      for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
        expect((await signIn(h, 'wrong', `2001:db8:1:2::${i + 1}`)).statusCode).toBe(401);
      }
      expect((await signIn(h, password, '2001:db8:1:2:ffff::9')).statusCode).toBe(429);
      expect((await signIn(h, password, '2001:db8:1:3::1')).statusCode).toBe(200);
    });

    /** A password change in the session cookie names. */
    const change = (h: Harness, cookie: string, currentPassword: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/auth/password',
        headers: { ...ORIGIN_HEADERS, cookie },
        payload: { currentPassword, newPassword: 'another-one-2', confirmation: 'another-one-2' },
      });

    it('locks strangers out together, and never the network the owner is signed in from', async () => {
      const { h, cookie } = await withPassword();
      const networks = LOGIN_MAX_FAILURES_OVERALL / LOGIN_MAX_FAILURES;
      await Promise.all(
        Array.from({ length: networks }, (_, network) =>
          Promise.all(
            Array.from({ length: LOGIN_MAX_FAILURES }, () =>
              signIn(h, 'wrong', `203.0.113.${network + 1}`),
            ),
          ),
        ),
      );
      expect((await signIn(h, password, '198.51.100.1')).statusCode).toBe(429);
      expect((await signIn(h, password)).statusCode).toBe(200);
      expect((await change(h, cookie, 'wrong-guess')).statusCode, 'nor the settings').toBe(401);
      // Once the owner's sessions have ended, theirs is a network like any other.
      const now = h.clock.now();
      for (const { id } of h.store.auth.sessions()) h.store.auth.touchSession(id, now, now);
      expect((await signIn(h, password)).statusCode).toBe(429);
      await h.clock.advance(LOGIN_WINDOW_MS);
      expect((await signIn(h, password, '198.51.100.1')).statusCode).toBe(200);
    }, 30_000);

    it('limits the password change per session, and leaves signing in alone', async () => {
      const { h, cookie } = await withPassword();
      const guesses = await Promise.all(
        Array.from({ length: 12 }, () => change(h, cookie, 'wrong-guess')),
      );
      expect(guesses.filter(({ statusCode }) => statusCode === 401)).toHaveLength(
        LOGIN_MAX_FAILURES,
      );
      const refused = await change(h, cookie, password);
      expect(refused.statusCode).toBe(429);
      expect(Problem.parse(refused.json()).retryAfterMs).toBe(LOGIN_WINDOW_MS);
      expect((await signIn(h, password)).statusCode).toBe(200);
      await h.clock.advance(LOGIN_WINDOW_MS);
      expect((await change(h, cookie, 'wrong-guess')).statusCode).toBe(401);
      expect((await change(h, cookie, password)).statusCode).toBe(204);
    });
  });
});
