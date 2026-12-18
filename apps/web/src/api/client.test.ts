// The REST client: the URL a route makes, the response its schema reads, and every way a call can
// fail as a value with a kind.
import { API_ROUTES } from '@md/protocol/rest';
import { describe, expect, it, vi } from 'vitest';
import { problemOf } from '../app/testing.tsx';
import {
  ApiClient,
  ApiFailure,
  encodeQuery,
  isApiFailure,
  KEEPALIVE_MAX_BYTES,
  routeUrl,
} from './client.ts';

function answer(status: number, body: unknown, type = 'application/json'): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': type },
  });
}

const SESSION = { id: 'session-1', current: true, createdAt: 1, lastSeenAt: 2, expiresAt: 3 };

describe('routeUrl', () => {
  it('fills the path parameters, encoded, under /api', () => {
    expect(routeUrl(API_ROUTES.auth.revokeSession, { id: 'a b/c' })).toBe(
      '/api/auth/sessions/a%20b%2Fc',
    );
    expect(routeUrl(API_ROUTES.auth.session)).toBe('/api/auth/session');
  });

  it('refuses a route whose parameter is missing', () => {
    expect(() => routeUrl(API_ROUTES.auth.revokeSession, {})).toThrow(
      'needs the path parameter id',
    );
  });

  it('writes a query as the server reads it, leaving out what is absent', () => {
    expect(
      encodeQuery({ source: 'binance', symbol: 'BTCUSDT', limit: 500, before: undefined }),
    ).toBe('source=binance&symbol=BTCUSDT&limit=500');
    expect(encodeQuery({ tag: ['a', 'b'], on: true })).toBe('tag=a&tag=b&on=true');
    expect(encodeQuery(undefined)).toBe('');
    expect(() => encodeQuery({ nested: { a: 1 } })).toThrow('not a value');
    expect(
      routeUrl(API_ROUTES.market.candles, undefined, {
        source: 'binance',
        symbol: 'X',
        timeframe: '1h',
      }),
    ).toBe('/api/market/candles?source=binance&symbol=X&timeframe=1h');
  });
});

describe('ApiClient', () => {
  it('sends the body as JSON and gives the response its schema reads', async () => {
    const fetch = vi.fn(async () => answer(200, SESSION));
    const api = new ApiClient({ fetch });
    const session = await api.call(API_ROUTES.auth.login, {
      body: { password: 'correct horse battery' },
    });
    expect(session.id).toBe('session-1');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/auth/login');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBe('{"password":"correct horse battery"}');
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
  });

  it('sends a request that outlives the page with keepalive, unless its body is too big', async () => {
    const fetch = vi.fn(async () => answer(200, SESSION));
    const api = new ApiClient({ fetch });
    const sent = () => fetch.mock.calls.at(-1) as unknown as [string, RequestInit];
    await api.call(API_ROUTES.auth.login, { body: { password: 'correct horse battery' } });
    expect(sent()[1].keepalive, 'not asked').toBeUndefined();
    await api.call(
      API_ROUTES.auth.login,
      { body: { password: 'correct horse battery' } },
      { keepalive: true },
    );
    expect(sent()[1].keepalive).toBe(true);
    // A body of exactly the limit still goes; one byte more goes as an ordinary request.
    const fits = 'a'.repeat(KEEPALIVE_MAX_BYTES - '{"password":""}'.length);
    await api.call(API_ROUTES.auth.login, { body: { password: fits } }, { keepalive: true });
    expect(sent()[1].keepalive).toBe(true);
    await api.call(API_ROUTES.auth.login, { body: { password: `${fits}é` } }, { keepalive: true });
    expect(sent()[1].keepalive, 'é is two bytes').toBeUndefined();
  });

  it('gives null for a route that answers 204', async () => {
    const api = new ApiClient({ fetch: async () => new Response(null, { status: 204 }) });
    await expect(api.call(API_ROUTES.auth.logout, {})).resolves.toBeNull();
  });

  it('turns a problem into a failure with its code and the words for the person', async () => {
    const api = new ApiClient({
      fetch: async () => answer(401, problemOf('invalid_credentials'), 'application/problem+json'),
    });
    const failure = await api
      .call(API_ROUTES.auth.login, { body: { password: 'x' } })
      .catch((error) => error);
    expect(failure).toBeInstanceOf(ApiFailure);
    expect(failure.kind).toBe('problem');
    expect(failure.code).toBe('invalid_credentials');
    expect(failure.message).toBe(problemOf('invalid_credentials').title);
    expect(isApiFailure(failure, 'invalid_credentials')).toBe(true);
    expect(isApiFailure(failure, 'rate_limited')).toBe(false);
  });

  it('tells who listens when a signed-in route finds the session gone, and not for sign-in', async () => {
    const onUnauthenticated = vi.fn();
    const api = new ApiClient({
      fetch: async () => answer(401, problemOf('unauthenticated'), 'application/problem+json'),
      onUnauthenticated,
    });
    await expect(api.call(API_ROUTES.auth.session, {})).rejects.toBeInstanceOf(ApiFailure);
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    // Sign-in is a route without a session: its 401 is a wrong password, not a lost session.
    const login = new ApiClient({
      fetch: async () => answer(401, problemOf('unauthenticated'), 'application/problem+json'),
      onUnauthenticated,
    });
    await expect(login.call(API_ROUTES.auth.setupStatus, {})).rejects.toBeInstanceOf(ApiFailure);
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
  });

  it('keeps quiet when a probe finds no session: that is its answer, not news', async () => {
    const onUnauthenticated = vi.fn();
    const api = new ApiClient({
      fetch: async () => answer(401, problemOf('unauthenticated'), 'application/problem+json'),
      onUnauthenticated,
    });
    const failure = await api
      .call(API_ROUTES.auth.session, {}, { probe: true })
      .catch((error) => error);
    expect(isApiFailure(failure, 'unauthenticated')).toBe(true);
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it('says the network failed when the server cannot be reached', async () => {
    const api = new ApiClient({
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const failure = await api.call(API_ROUTES.auth.session, {}).catch((error) => error);
    expect(failure.kind).toBe('network');
    expect(failure.cause).toBeInstanceOf(TypeError);
    expect(failure.code).toBeNull();
  });

  it('says the call was cancelled when its signal aborted it', async () => {
    const controller = new AbortController();
    const api = new ApiClient({
      fetch: async () => {
        controller.abort();
        throw new DOMException('aborted', 'AbortError');
      },
    });
    const failure = await api
      .call(API_ROUTES.auth.session, {}, { signal: controller.signal })
      .catch((error) => error);
    expect(failure.kind).toBe('aborted');
  });

  it('refuses an answer that is not what the route promises', async () => {
    const wrongShape = new ApiClient({ fetch: async () => answer(200, { id: 'x' }) });
    expect((await wrongShape.call(API_ROUTES.auth.session, {}).catch((error) => error)).kind).toBe(
      'malformed',
    );
    const html = new ApiClient({
      fetch: async () =>
        new Response('<html>', { status: 502, headers: { 'content-type': 'text/html' } }),
    });
    expect((await html.call(API_ROUTES.auth.session, {}).catch((error) => error)).kind).toBe(
      'malformed',
    );
    const notProblem = new ApiClient({ fetch: async () => answer(500, { error: 'boom' }) });
    expect((await notProblem.call(API_ROUTES.auth.session, {}).catch((error) => error)).kind).toBe(
      'malformed',
    );
  });
});
