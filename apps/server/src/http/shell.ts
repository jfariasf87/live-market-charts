// The Fastify shell both servers are built on: zod type provider, cookies, response compression,
// security headers, origin checks, Problem JSON error handling, the route modules it is given,
// and the web app's static files when it has a folder of them. It knows nothing of accounts:
// routes need a session only when it is given an authenticator (`ShellDeps.authenticate`).
import fastifyCompress from '@fastify/compress';
import fastifyCookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { Redactor } from '../secrets/index.ts';
import {
  createOriginMismatchProblem,
  createProblem,
  mapFastifyError,
  requestPathname,
  sendProblem,
} from './problem.ts';
import type { BoundRoute, ShellDeps } from './route.ts';
import {
  applySecurityHeaders,
  checkOrigin,
  isSocketEncrypted,
  requiresOriginCheck,
  trustedHops,
} from './security.ts';
import { isSafeStaticPath, registerStaticFiles } from './static.ts';

export interface ShellOptions<D extends ShellDeps> {
  readonly deps: D;
  /** Registered in order; each gets `deps`. */
  readonly modules: readonly ((deps: D) => readonly BoundRoute[])[];
  /** The web app's built files. Absent: no file is served and every other path is not found. */
  readonly webRoot?: string;
  /** Applied to the messages of unexpected errors before they are logged. */
  readonly redactor?: Redactor;
  /**
   * Runs on the app before the first route is registered: hooks and plugins that the routes must
   * see (the online site's request limits).
   */
  readonly prepare?: (app: FastifyInstance) => Promise<void>;
  /** The pages' Content-Security-Policy; default `CSP_HEADER`, the personal app's. */
  readonly contentSecurityPolicy?: string;
}

/**
 * Builds and configures the Fastify application without starting the network listener.
 * Tests call `app.inject(...)` directly against the returned instance.
 */
export async function buildShell<D extends ShellDeps>(
  options: ShellOptions<D>,
): Promise<FastifyInstance> {
  const { deps } = options;
  const httpLog = deps.logger.child({ module: 'http' });
  const hops = trustedHops(deps.config.trustProxy);

  const app = Fastify({
    logger: false,
    // Only the configured hops (S4): the client address is the one the farthest of them saw.
    trustProxy: hops === 0 ? false : (_address: string, hop: number) => hop < hops,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(fastifyCookie);
  await app.register(fastifyCompress, { global: false });

  // Enforce path safety and same-origin policy before route handlers or static files run.
  app.addHook('onRequest', async (request, reply) => {
    const rawUrl = request.raw.url ?? request.url;
    const pathname = requestPathname(request.url);
    const isApi = pathname === '/api' || pathname.startsWith('/api/');

    if (!isApi && !isSafeStaticPath(rawUrl)) {
      return sendProblem(
        reply,
        createProblem('invalid_request', {
          instance: pathname,
          detail: 'The requested path is not valid.',
        }),
      );
    }

    if (requiresOriginCheck(request.method, request.headers)) {
      const ok = checkOrigin(request.headers, isSocketEncrypted(request), deps.config.trustProxy);
      if (!ok) {
        httpLog.warn(
          { reqId: request.id, method: request.method, path: pathname },
          'Blocked request with missing or foreign Origin',
        );
        return sendProblem(reply, createOriginMismatchProblem(pathname));
      }
    }
  });

  // Apply security headers on every response, including errors, 404s, and static files.
  app.addHook('onSend', async (_request, reply, payload) => {
    applySecurityHeaders(reply, options.contentSecurityPolicy);
    return payload;
  });

  // Structured access log without headers, cookies, query strings or bodies.
  app.addHook('onResponse', async (request, reply) => {
    httpLog.info(
      {
        reqId: request.id,
        method: request.method,
        path: requestPathname(request.url),
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime * 100) / 100,
      },
      'HTTP request completed',
    );
  });

  app.setErrorHandler((error, request, reply) => {
    const payload = mapFastifyError(error, request, httpLog, options.redactor);
    return sendProblem(reply, payload);
  });

  await options.prepare?.(app);

  for (const mod of options.modules) {
    for (const bound of mod(deps)) {
      bound.register(app, deps);
    }
  }

  if (options.webRoot === undefined) {
    app.setNotFoundHandler((request, reply) =>
      sendProblem(reply, createProblem('not_found', { instance: requestPathname(request.url) })),
    );
  } else {
    await registerStaticFiles(app, options.webRoot);
  }

  return app;
}
