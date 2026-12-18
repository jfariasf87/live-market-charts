// Typed bridge between `@md/protocol/route` `RouteDef` declarations and Fastify routes, and the
// dependencies the shell gives every route: the configuration it reads, the clock, the logger and,
// on the personal server, who is signed in.
import { constants } from 'node:zlib';
import type { EntityId, EpochMs } from '@md/protocol/base';
import { API_ROUTES } from '@md/protocol/rest';
import type { RouteDef } from '@md/protocol/route';
import type { FastifyInstance, FastifyReply, FastifyRequest, FastifySchema } from 'fastify';
import type { ZodType, z } from 'zod';
import type { ServerConfig } from '../config.ts';
import type { Clock } from '../contracts/clock.ts';
import type { Logger } from '../contracts/logger.ts';
import type { AuthRepository, StoredSession } from '../contracts/repositories/auth.ts';
import type { SecretVault } from '../secrets/index.ts';
import { httpProblem, requestPathname } from './problem.ts';
import type { ProxyTrust } from './security.ts';

// Only market responses that carry no secrets opt in to compression.
const COMPRESSED_ROUTES = new Set<RouteDef>([
  API_ROUTES.market.candles,
  API_ROUTES.market.search,
  API_ROUTES.market.quotes,
]);

/** The compression of a route whose answer is large and holds no secret (PD-1). */
const MARKET_COMPRESSION = {
  threshold: 1_024,
  encodings: ['br', 'gzip'] as ('br' | 'gzip')[],
  brotliOptions: { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } },
  zlibOptions: { level: 6 },
} as const;

/**
 * Who a request belongs to (the personal server's sign-in, `createSessionAuthenticator`). An app
 * built without one has no accounts: every route is public (the online site).
 */
export interface Authenticator {
  /** The request's session, slid forward (and its cookie with it); undefined without one. */
  session(request: FastifyRequest, reply: FastifyReply): StoredSession | undefined;
  /** When `session` ends now, after any sliding; undefined once it has ended or was removed. */
  expiresAt(session: StoredSession): EpochMs | undefined;
}

/** What the shell itself reads of the configuration. */
export interface ShellConfig {
  /** The proxy hops whose forwarding headers are believed (S4). */
  readonly trustProxy: ProxyTrust;
}

/** What every route gets from the shell (`buildShell`). */
export interface ShellDeps {
  readonly config: ShellConfig;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Absent: no route needs a session. */
  readonly authenticate?: Authenticator;
}

/** Dependencies injected into `buildApp` and available to every route module. */
export interface AppDeps extends ShellDeps {
  readonly config: ServerConfig;
  readonly auth: AuthRepository;
  readonly vault?: SecretVault;
  /** Called whenever a session is signed out or revoked (e.g., to close its WebSockets). */
  readonly onSessionRevoked?: (sessionId: EntityId) => void;
  /** Additional route modules registered after `ROUTE_MODULES` (primarily for tests). */
  readonly extraModules?: readonly RouteModule[];
}

export type InferOrUndefined<T> = T extends ZodType ? z.output<T> : undefined;

export type RouteOutput<R extends RouteDef> = R['response'] extends ZodType
  ? z.input<R['response']>
  : undefined;

export interface HandlerContext<R extends RouteDef> {
  readonly params: InferOrUndefined<R['params']>;
  readonly query: InferOrUndefined<R['query']>;
  readonly body: InferOrUndefined<R['body']>;
  readonly session: R['auth'] extends false ? StoredSession | undefined : StoredSession;
  readonly request: FastifyRequest;
  readonly reply: FastifyReply;
}

export type RouteHandler<R extends RouteDef> = R['response'] extends ZodType
  ? (ctx: HandlerContext<R>) => z.input<R['response']> | Promise<z.input<R['response']>>
  : (ctx: HandlerContext<R>) => void | Promise<void>;

/** A protocol route bound to its typed handler, ready to register on Fastify. */
export interface BoundRoute {
  readonly route: RouteDef;
  register(app: FastifyInstance, deps: ShellDeps): void;
}

/** A domain module that turns server dependencies into its bound HTTP routes. */
export type RouteModule = (deps: AppDeps) => readonly BoundRoute[];

/** A route module that needs nothing but the shell's dependencies (the online site uses these). */
export type ShellModule = (deps: ShellDeps) => readonly BoundRoute[];

/** How a route is served beyond its definition. */
export interface HandlerOptions {
  /** Compress its answers as the market routes' are (large, public, no secret). */
  readonly compressed?: boolean;
}

/**
 * Binds a protocol `RouteDef` to a typed handler so `params`, `query`, `body`, `session` and
 * response payloads are type-checked at compile time and validated with zod at runtime.
 */
export function defineHandler<const R extends RouteDef>(
  route: R,
  handler: RouteHandler<R>,
  options: HandlerOptions = {},
): BoundRoute {
  return {
    route,
    register(app: FastifyInstance, deps: ShellDeps): void {
      const schema: FastifySchema = {};
      if (route.params !== undefined) schema.params = route.params;
      if (route.query !== undefined) schema.querystring = route.query;
      if (route.body !== undefined) schema.body = route.body;
      if (route.response !== null) {
        schema.response = { 200: route.response };
      }

      const authenticator = route.auth === false ? undefined : deps.authenticate;

      app.route({
        method: route.method,
        url: `/api${route.path}`,
        schema,
        ...((options.compressed ?? COMPRESSED_ROUTES.has(route))
          ? { compress: MARKET_COMPRESSION }
          : {}),
        handler: async (request, reply) => {
          const session = authenticator?.session(request, reply);

          if (authenticator !== undefined && session === undefined) {
            throw httpProblem('unauthenticated', {
              instance: requestPathname(request.url),
            });
          }

          const ctx: HandlerContext<R> = {
            params: request.params as InferOrUndefined<R['params']>,
            query: request.query as InferOrUndefined<R['query']>,
            body: request.body as InferOrUndefined<R['body']>,
            session: session as HandlerContext<R>['session'],
            request,
            reply,
          };

          const result = await handler(ctx);
          if (reply.sent) return;
          if (route.response === null) {
            reply.code(204).send();
            return;
          }
          return result;
        },
      });
    },
  };
}
