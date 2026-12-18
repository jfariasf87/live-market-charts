// Protocol auth routes: first-run setup (with the log's code from another device), login and
// password change (both rate-limited), session inspection/revocation and logout.
import { API_ROUTES } from '@md/protocol/rest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { limitKey } from '../http/address.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../http/problem.ts';
import { type AppDeps, defineHandler, type RouteModule } from '../http/route.ts';
import { isSecureRequest } from '../http/security.ts';
import { hashPassword, verifyPassword } from './password.ts';
import { LoginRateLimiter } from './rate-limit.ts';
import {
  clearSessionCookie,
  generateSessionToken,
  SESSION_TTL_MS,
  setSessionCookie,
  toProtocolSession,
} from './session.ts';
import { isOnTheServer, SetupCode } from './setup-code.ts';

function clientAddressOf(request: FastifyRequest): string | undefined {
  const ip = request.ip?.trim();
  if (ip === undefined || ip.length === 0) return undefined;
  return ip.slice(0, 64);
}

function userAgentOf(request: FastifyRequest): string | undefined {
  const raw = request.headers['user-agent'];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? undefined : trimmed.slice(0, 512);
}

function openSession(deps: AppDeps, request: FastifyRequest, reply: FastifyReply) {
  const now = deps.clock.now();
  const { token, tokenHash } = generateSessionToken();
  const address = clientAddressOf(request);
  const userAgent = userAgentOf(request);

  const inserted = deps.auth.insertSession({
    tokenHash,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_TTL_MS,
    ...(address === undefined ? {} : { address }),
    ...(userAgent === undefined ? {} : { userAgent }),
  });
  if (!inserted.ok) {
    throw problemFromRefusal(inserted.error, requestPathname(request.url));
  }

  const secure = isSecureRequest(request, deps.config.trustProxy);
  setSessionCookie(reply, token, secure);
  return toProtocolSession(inserted.value, true);
}

/** Whether someone is signed in from the network `key` (`limitKey`). */
function isSignedInFrom(deps: AppDeps, key: string): boolean {
  const now = deps.clock.now();
  return deps.auth
    .sessions()
    .some(
      ({ address, expiresAt }) =>
        address !== undefined && expiresAt > now && limitKey(address) === key,
    );
}

/** Registers every route in `API_ROUTES.auth` over `deps.auth` with scrypt and rate limiting. */
export const authRoutes: RouteModule = (deps) => {
  const log = deps.logger.child({ module: 'auth' });
  const limiter = new LoginRateLimiter(deps.clock);
  // Per session: a stolen one cannot try passwords without end, nor use up another's tries.
  const changeLimiter = new LoginRateLimiter(deps.clock);
  const setupCode = new SetupCode(log);
  const routes = API_ROUTES.auth;
  const needsCode = (request: FastifyRequest): boolean =>
    !isOnTheServer(request, deps.config.trustProxy);

  if (deps.auth.passwordHash() === undefined) setupCode.announce();

  return [
    defineHandler(routes.setupStatus, ({ request }) => {
      if (deps.auth.passwordHash() !== undefined) return { needsSetup: false, needsCode: false };
      // The password can be reset while the server runs: the code is made then.
      setupCode.announce();
      return { needsSetup: true, needsCode: needsCode(request) };
    }),

    defineHandler(routes.setup, async ({ body, request, reply }) => {
      const instance = requestPathname(request.url);
      if (deps.auth.passwordHash() !== undefined) {
        throw httpProblem('setup_already_done', { instance });
      }
      if (needsCode(request) && !setupCode.accepts(body.code)) {
        log.warn({ address: clientAddressOf(request) }, 'Refused setup without the setup code');
        throw httpProblem('invalid_setup_code', { instance });
      }

      const hash = await hashPassword(body.password);

      // Re-check synchronously after async scrypt so concurrent setups cannot race.
      if (deps.auth.passwordHash() !== undefined) {
        throw httpProblem('setup_already_done', { instance });
      }

      const saved = deps.auth.savePasswordHash(hash);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }

      setupCode.end();
      const session = openSession(deps, request, reply);
      log.info({ sessionId: session.id }, 'Completed first-run password setup');
      return session;
    }),

    defineHandler(routes.login, async ({ body, request, reply }) => {
      const instance = requestPathname(request.url);
      const hash = deps.auth.passwordHash();
      if (hash === undefined) {
        throw httpProblem('setup_required', { instance });
      }

      const clientKey = limitKey(clientAddressOf(request) ?? 'unknown');
      const limit = limiter.attempt(clientKey, isSignedInFrom(deps, clientKey));
      if (!limit.allowed) {
        log.warn({ address: clientKey, retryAfterMs: limit.retryAfterMs }, 'Login rate limited');
        throw httpProblem('rate_limited', {
          instance,
          retryAfterMs: limit.retryAfterMs,
        });
      }

      const valid = await verifyPassword(body.password, hash);
      if (!valid) {
        log.warn({ address: clientKey }, 'Rejected login with invalid credentials');
        throw httpProblem('invalid_credentials', { instance });
      }

      limiter.succeeded(clientKey);
      deps.auth.removeExpiredSessions(deps.clock.now());
      const session = openSession(deps, request, reply);
      log.info({ sessionId: session.id }, 'Signed in');
      return session;
    }),

    defineHandler(routes.logout, ({ session, request, reply }) => {
      const instance = requestPathname(request.url);
      const removed = deps.auth.removeSession(session.id);
      if (!removed.ok && removed.error.code !== 'not_found') {
        throw problemFromRefusal(removed.error, instance);
      }
      deps.onSessionRevoked?.(session.id);
      clearSessionCookie(reply, isSecureRequest(request, deps.config.trustProxy));
      log.info({ sessionId: session.id }, 'Signed out');
    }),

    defineHandler(routes.session, ({ session }) => toProtocolSession(session, true)),

    defineHandler(routes.sessions, ({ session }) => {
      const now = deps.clock.now();
      deps.auth.removeExpiredSessions(now);
      const active = deps.auth
        .sessions()
        .filter((item) => item.expiresAt > now)
        .map((item) => toProtocolSession(item, item.id === session.id));
      return { sessions: active };
    }),

    defineHandler(routes.revokeSession, ({ params, session, request, reply }) => {
      const instance = requestPathname(request.url);
      const removed = deps.auth.removeSession(params.id);
      if (!removed.ok) {
        throw problemFromRefusal(removed.error, instance);
      }
      deps.onSessionRevoked?.(params.id);
      if (params.id === session.id) {
        clearSessionCookie(reply, isSecureRequest(request, deps.config.trustProxy));
      }
      log.info({ sessionId: params.id, self: params.id === session.id }, 'Revoked session');
    }),

    defineHandler(routes.changePassword, async ({ body, session, request }) => {
      const instance = requestPathname(request.url);
      const limit = changeLimiter.attempt(session.id);
      if (!limit.allowed) {
        log.warn({ sessionId: session.id }, 'Password change rate limited');
        throw httpProblem('rate_limited', { instance, retryAfterMs: limit.retryAfterMs });
      }
      const currentHash = deps.auth.passwordHash();
      if (currentHash === undefined || !(await verifyPassword(body.currentPassword, currentHash))) {
        throw httpProblem('invalid_credentials', { instance });
      }

      changeLimiter.succeeded(session.id);
      const newHash = await hashPassword(body.newPassword);
      const otherSessionIds = deps.auth
        .sessions()
        .filter((item) => item.id !== session.id)
        .map((item) => item.id);

      const saved = deps.auth.savePasswordHash(newHash, session.id);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }

      for (const id of otherSessionIds) {
        deps.onSessionRevoked?.(id);
      }

      log.info(
        { sessionId: session.id, revokedCount: otherSessionIds.length },
        'Changed password and signed out other sessions',
      );
    }),
  ];
};
