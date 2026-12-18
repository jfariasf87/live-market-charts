// The personal server's application: the shell (`shell.ts`) with every route module, the
// session-cookie authenticator and the web app's static files.
import type { FastifyInstance } from 'fastify';
import { ROUTE_MODULES } from './modules.ts';
import type { AppDeps } from './route.ts';
import { createSessionAuthenticator } from './session.ts';
import { buildShell } from './shell.ts';

/**
 * Builds and configures the Fastify application without starting the network listener.
 * Tests call `app.inject(...)` directly against the returned instance.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const authenticate =
    deps.authenticate ??
    createSessionAuthenticator({
      auth: deps.auth,
      clock: deps.clock,
      trustProxy: deps.config.trustProxy,
    });
  return buildShell({
    deps: { ...deps, authenticate },
    modules: [...ROUTE_MODULES, ...(deps.extraModules ?? [])],
    webRoot: deps.config.webRoot,
    ...(deps.vault === undefined ? {} : { redactor: deps.vault.redactor() }),
  });
}
