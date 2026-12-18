import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineRoutes, routeKey } from './index.ts';

describe('route', () => {
  it('keeps routes as declared', () => {
    const routes = defineRoutes({
      health: {
        method: 'GET',
        path: '/health',
        response: z.object({ ok: z.boolean() }),
        auth: false,
      },
      remove: { method: 'DELETE', path: '/watchlists/:id', response: null },
    });
    expect(routes.health.path).toBe('/health');
    expect(routes.remove.response).toBeNull();
  });

  it('treats paths that differ only in parameter names as the same route', () => {
    expect(routeKey({ method: 'GET', path: '/layouts/:id' })).toBe(
      routeKey({ method: 'GET', path: '/layouts/:layoutId' }),
    );
    expect(routeKey({ method: 'GET', path: '/layouts/:id' })).not.toBe(
      routeKey({ method: 'PUT', path: '/layouts/:id' }),
    );
  });
});
