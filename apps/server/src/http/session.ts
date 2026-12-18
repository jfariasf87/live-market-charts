// The personal server's authenticator: the `md_session` cookie, slid forward while it is used, and
// a socket's session read again when it would end, so an open socket closes once it really has.
import { authenticateRequest } from '../auth/session.ts';
import type { Clock } from '../contracts/clock.ts';
import type { AuthRepository } from '../contracts/repositories/auth.ts';
import type { Authenticator } from './route.ts';
import { type ProxyTrust, trustedHops } from './security.ts';

export interface SessionAuthenticatorDeps {
  readonly auth: AuthRepository;
  readonly clock: Clock;
  readonly trustProxy: ProxyTrust;
}

/** Authenticates by the session cookie against `auth`. */
export function createSessionAuthenticator(deps: SessionAuthenticatorDeps): Authenticator {
  const cookieDeps = {
    auth: deps.auth,
    clock: deps.clock,
    trustProxy: trustedHops(deps.trustProxy) > 0,
  };
  return {
    session: (request, reply) => authenticateRequest(request, reply, cookieDeps),
    expiresAt: (session) => {
      const current = deps.auth.sessionByTokenHash(session.tokenHash);
      if (current === undefined || current.expiresAt <= deps.clock.now()) return undefined;
      return current.expiresAt;
    },
  };
}
