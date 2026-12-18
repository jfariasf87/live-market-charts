// The HTTP shell, as `@md/server/http` exposes it: the app factory without the personal server's
// routes (`buildShell`), typed route helpers, security headers, origin checks and proxy trust,
// Problem JSON, static files and the logger. The personal server's own app (`buildApp`, with its
// accounts and every route module) is `./app.ts`, not part of this surface.
export { limitKey } from './address.ts';
export { HEALTH_ROUTES, HealthResponse, healthRoutes } from './health.ts';
export { type CreateLoggerOptions, createLogger, LOG_REDACT_PATHS } from './logger.ts';
export {
  createOriginMismatchProblem,
  createProblem,
  HttpProblemError,
  httpProblem,
  mapFastifyError,
  type OriginMismatchProblem,
  PROBLEM_CONTENT_TYPE,
  type ProblemOptions,
  type ProblemPayload,
  problemFromRefusal,
  requestPathname,
  sendProblem,
} from './problem.ts';
export {
  type AppDeps,
  type Authenticator,
  type BoundRoute,
  defineHandler,
  type HandlerContext,
  type HandlerOptions,
  type InferOrUndefined,
  type RouteHandler,
  type RouteModule,
  type RouteOutput,
  type ShellConfig,
  type ShellDeps,
  type ShellModule,
} from './route.ts';
export {
  applySecurityHeaders,
  CSP_HEADER,
  checkOrigin,
  expectedOrigin,
  forwardedValue,
  isSecureHeaders,
  isSecureRequest,
  isSocketEncrypted,
  isWebSocketUpgrade,
  MAX_TRUSTED_HOPS,
  type ProxyTrust,
  parseProxyTrust,
  requiresOriginCheck,
  SECURITY_HEADERS,
  trustedHops,
} from './security.ts';
export { buildShell, type ShellOptions } from './shell.ts';
export {
  IMMUTABLE_CACHE_CONTROL,
  isSafeStaticPath,
  NO_CACHE_CONTROL,
  registerStaticFiles,
} from './static.ts';
