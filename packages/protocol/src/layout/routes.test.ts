import { describe, expect, it } from 'vitest';
import { routes as drawingRoutes } from '../drawing/index.ts';
import { type RouteDef, routeKey } from '../route/index.ts';
import { routes as layoutRoutes } from './index.ts';

// Every route this task defines: the layouts' and the drawings'.
const all: Record<string, RouteDef> = { ...layoutRoutes, ...drawingRoutes };

describe('layout and drawing routes', () => {
  it('never share a routeKey', () => {
    const keys = Object.values(all).map(routeKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(Object.keys(all)).toHaveLength(
      Object.keys(layoutRoutes).length + Object.keys(drawingRoutes).length,
    );
  });

  it('declare a response schema or 204 for each route, and need a session', () => {
    for (const [name, route] of Object.entries(all)) {
      expect(route.response === null || typeof route.response.safeParse === 'function', name).toBe(
        true,
      );
      expect(route.auth ?? true, name).toBe(true);
    }
    expect(layoutRoutes.deleteLayout.response).toBeNull();
  });

  it('list, read, create, update, rename, duplicate and delete layouts', () => {
    expect(Object.values(layoutRoutes).map(routeKey).sort()).toEqual(
      [
        'DELETE /layouts/:',
        'GET /layouts',
        'GET /layouts/:',
        'PATCH /layouts/:',
        'POST /layouts',
        'POST /layouts/:/duplicate',
        'PUT /layouts/:',
      ].sort(),
    );
  });

  it('read and replace a market’s drawings with the market outside the path', () => {
    expect(routeKey(drawingRoutes.getDrawings)).toBe('GET /drawings');
    expect(routeKey(drawingRoutes.replaceDrawings)).toBe('PUT /drawings');
    const query = { source: 'kraken', symbol: 'XBT/USD' };
    expect(drawingRoutes.getDrawings.query.parse(query)).toEqual(query);
  });
});
