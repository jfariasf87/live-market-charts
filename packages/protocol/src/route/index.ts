// How a REST route is declared. Each domain folder exports its own `routes` built with
// `defineRoutes`; the server registers them and the web client calls them through the same
// definitions, so request and response shapes cannot drift apart.
import type { ZodType, z } from 'zod';

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export type RouteDef = {
  method: HttpMethod;
  /** Path under `/api`, with `:name` segments for path parameters: `/watchlists/:id`. */
  path: `/${string}`;
  /** Path parameters, keyed by segment name. */
  params?: ZodType;
  /** Query string. */
  query?: ZodType;
  /** JSON request body. */
  body?: ZodType;
  /** JSON body of a successful response; `null` when it is 204 No Content. */
  response: ZodType | null;
  /** Whether the route needs a signed-in session. Default `true`; only setup, login and health opt out. */
  auth?: boolean;
};

/** Declares a domain's routes; the names are how code refers to them. */
export function defineRoutes<const T extends Record<string, RouteDef>>(routes: T): T {
  return routes;
}

/** `method path`, the identity two routes may never share. */
export function routeKey(route: Pick<RouteDef, 'method' | 'path'>): string {
  return `${route.method} ${route.path.replace(/:[^/]+/g, ':')}`;
}

/** What a route part's schema accepts, as a client writes it. */
type Accepts<S> = S extends ZodType ? z.input<S> : undefined;

/** The path parameters a call of `R` names; `undefined` for a route without any. */
export type RouteParams<R extends RouteDef> = R extends { params: infer S }
  ? Accepts<S>
  : undefined;
/** The query a call of `R` sends; `undefined` for a route without one. */
export type RouteQuery<R extends RouteDef> = R extends { query: infer S } ? Accepts<S> : undefined;
/** The JSON body a call of `R` sends; `undefined` for a route without one. */
export type RouteBody<R extends RouteDef> = R extends { body: infer S } ? Accepts<S> : undefined;
/** What a successful call of `R` gives once parsed: its response, or `null` for 204 No Content. */
export type RouteResponse<R extends RouteDef> = R['response'] extends ZodType
  ? z.output<R['response']>
  : null;
