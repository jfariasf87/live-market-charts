// The REST client: every call goes through a route definition of `@md/protocol` (`API_ROUTES`), so
// the path, the parameters, the query, the body and the response are the server's own. A response
// is parsed by the route's schema before anyone reads it, and every failure is an `ApiFailure`
// whose `kind` says what went wrong: a problem the server answered with (its `code` is the closed
// list of `@md/protocol/errors`), the network, an answer that is not what the route promises, or
// the caller giving up.
import { type ErrorCode, Problem } from '@md/protocol/errors';
import type {
  RouteBody,
  RouteDef,
  RouteParams,
  RouteQuery,
  RouteResponse,
} from '@md/protocol/route';

/** Where the routes live, under the app's own origin. */
export const API_PREFIX = '/api';

/** How a call failed. */
export const FAILURE_KINDS = ['problem', 'network', 'malformed', 'aborted'] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

/**
 * A call that did not succeed. Decide on `kind`, and for a `problem` on `code`, never on the
 * message: `message` is written for the person using the app.
 */
export class ApiFailure extends Error {
  readonly kind: FailureKind;
  /** The server's problem details, for a `problem`. */
  readonly problem: Problem | null;
  /**
   * The problem's own `kind` beside its `code`, when the server gives one (the online site's
   * refusals, the browser store's): a finer reason the app may have words for.
   */
  readonly refusal: string | null;

  constructor(
    kind: FailureKind,
    message: string,
    problem: Problem | null = null,
    cause?: unknown,
    refusal: string | null = null,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ApiFailure';
    this.kind = kind;
    this.problem = problem;
    this.refusal = refusal;
  }

  /** The problem's code, or `null` when the server did not answer with one. */
  get code(): ErrorCode | null {
    return this.problem?.code ?? null;
  }

  /** Whether the failure is the server's `code`. */
  is(code: ErrorCode): boolean {
    return this.problem?.code === code;
  }
}

/** Whether `error` is a failure of a call, and, given a code, a problem with that code. */
export function isApiFailure(error: unknown, code?: ErrorCode): error is ApiFailure {
  return error instanceof ApiFailure && (code === undefined || error.is(code));
}

/** What a call of `R` is given: each part the route has, and nothing it has not. */
export type CallInput<R extends RouteDef> = (R extends { params: unknown }
  ? { readonly params: RouteParams<R> }
  : { readonly params?: never }) &
  (R extends { query: unknown } ? { readonly query: RouteQuery<R> } : { readonly query?: never }) &
  (R extends { body: unknown } ? { readonly body: RouteBody<R> } : { readonly body?: never });

/** What a call can be told besides its input. */
export interface CallOptions {
  readonly signal?: AbortSignal;
  /**
   * An `unauthenticated` answer is expected and only says there is no session (the sign-in pages
   * asking whether one is open): `onUnauthenticated` is not told. Default `false`.
   */
  readonly probe?: boolean;
  /**
   * The request outlives the page: a save sent as the page is left (`pagehide`), which the browser
   * would otherwise cancel. Browsers refuse a keepalive body over `KEEPALIVE_MAX_BYTES`, so a
   * larger one goes as an ordinary request, which an unloading page may cancel. Default `false`.
   */
  readonly keepalive?: boolean;
}

/** The largest body a browser sends with `keepalive` (the Fetch standard's 64 KiB). */
export const KEEPALIVE_MAX_BYTES = 64 * 1024;

/** How the client reaches the network, and who hears that the session is gone. */
export interface ClientOptions {
  /** Default: the page's own `fetch`. */
  readonly fetch?: typeof fetch;
  /**
   * A route that needs a session answered `unauthenticated`: the session ended (signed out
   * elsewhere, revoked, expired). The app sends the person to sign in.
   */
  readonly onUnauthenticated?: () => void;
}

/** The path of `route` with its `:name` segments filled from `params`, under `API_PREFIX`. */
export function routeUrl(route: Pick<RouteDef, 'path'>, params?: object, query?: object): string {
  const values = (params ?? {}) as Readonly<Record<string, unknown>>;
  const path = route.path.replace(/:([A-Za-z0-9_]+)/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined || value === null || value === '') {
      throw new TypeError(`${route.path} needs the path parameter ${name}.`);
    }
    return encodeURIComponent(String(value));
  });
  const search = encodeQuery(query);
  return `${API_PREFIX}${path}${search === '' ? '' : `?${search}`}`;
}

/**
 * A query as text: each field once (a list once per value), numbers and switches as the server
 * reads them, absent fields left out.
 */
export function encodeQuery(query?: object): string {
  if (query === undefined) return '';
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const each of Array.isArray(value) ? value : [value]) {
      if (each === undefined || each === null) continue;
      if (typeof each === 'object') throw new TypeError(`The query field ${name} is not a value.`);
      search.append(name, String(each));
    }
  }
  return search.toString();
}

const JSON_TYPES = ['application/json', 'application/problem+json'];

function isJson(response: Response): boolean {
  const type = response.headers.get('content-type') ?? '';
  return JSON_TYPES.some((json) => type.toLowerCase().startsWith(json));
}

/** The words a failure of the network is shown with. */
const NETWORK_MESSAGE = 'The server can’t be reached. Check the connection and try again.';
const MALFORMED_MESSAGE =
  'The server answered in a way this app doesn’t understand. Reload the page.';

/** Turns an error answer into the failure it is. */
async function failureOf(response: Response): Promise<ApiFailure> {
  if (isJson(response)) {
    const body: unknown = await response.json().catch(() => null);
    const problem = Problem.safeParse(body);
    if (problem.success) {
      const kind = (body as { readonly kind?: unknown }).kind;
      return new ApiFailure(
        'problem',
        problem.data.detail ?? problem.data.title,
        problem.data,
        undefined,
        typeof kind === 'string' ? kind : null,
      );
    }
  }
  return new ApiFailure('malformed', MALFORMED_MESSAGE);
}

/** A REST client over `fetch`. */
export class ApiClient {
  readonly #fetch: typeof fetch;
  readonly #onUnauthenticated: (() => void) | undefined;

  constructor(options: ClientOptions = {}) {
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#onUnauthenticated = options.onUnauthenticated;
  }

  /**
   * Calls `route` and gives its parsed response (`null` for a route answering 204). Rejects with
   * an `ApiFailure`; a route that needs a session and finds none also tells `onUnauthenticated`.
   */
  async call<R extends RouteDef>(
    route: R,
    input: CallInput<R>,
    options: CallOptions = {},
  ): Promise<RouteResponse<R>> {
    const url = routeUrl(route, input.params, input.query);
    const headers: Record<string, string> = { accept: 'application/json' };
    const init: RequestInit = { method: route.method, headers, credentials: 'same-origin' };
    if (input.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(input.body);
    }
    if (options.keepalive === true) {
      const size = typeof init.body === 'string' ? new TextEncoder().encode(init.body).length : 0;
      if (size <= KEEPALIVE_MAX_BYTES) init.keepalive = true;
    }
    if (options.signal !== undefined) init.signal = options.signal;
    let response: Response;
    try {
      response = await this.#fetch(url, init);
    } catch (error) {
      if (options.signal?.aborted === true)
        throw new ApiFailure('aborted', 'The request was cancelled.');
      throw new ApiFailure('network', NETWORK_MESSAGE, null, error);
    }
    if (!response.ok) {
      const failure = await failureOf(response);
      const lost = failure.is('unauthenticated') && route.auth !== false && options.probe !== true;
      if (lost) this.#onUnauthenticated?.();
      throw failure;
    }
    if (route.response === null) return null as RouteResponse<R>;
    const body: unknown = isJson(response)
      ? await response.json().catch(() => undefined)
      : undefined;
    const parsed = route.response.safeParse(body);
    if (!parsed.success) throw new ApiFailure('malformed', MALFORMED_MESSAGE);
    return parsed.data as RouteResponse<R>;
  }
}
