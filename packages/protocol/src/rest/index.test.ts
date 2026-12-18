import { describe, expect, it } from 'vitest';
import { ZodObject, ZodType, z } from 'zod';
import { type RouteDef, routeKey } from '../route/index.ts';
import {
  API_ROUTES,
  PageQuery,
  pageOf,
  queryInt,
  RevisionQuery,
  SecretState,
  SecretWrite,
  TextFile,
} from './index.ts';

const allRoutes: [string, RouteDef][] = Object.entries(API_ROUTES).flatMap(([domain, routes]) =>
  Object.entries(routes as Record<string, RouteDef>).map(([name, route]): [string, RouteDef] => [
    `${domain}.${name}`,
    route,
  ]),
);

describe('rest', () => {
  it('groups the routes of every domain', () => {
    expect(Object.keys(API_ROUTES).sort()).toEqual([
      'alert',
      'auth',
      'drawing',
      'layout',
      'market',
      'paper',
      'pine',
      'portfolio',
      'push',
      'settings',
      'watchlist',
      'webhook',
    ]);
    for (const [domain, routes] of Object.entries(API_ROUTES)) {
      expect(Object.keys(routes).length, domain).toBeGreaterThan(0);
    }
  });

  it('includes the layout, drawing and script-library routes', () => {
    const keys = allRoutes.map(([, route]) => routeKey(route));
    for (const key of ['PUT /layouts/:', 'PUT /drawings', 'POST /scripts/:/duplicate']) {
      expect(keys).toContain(key);
    }
  });

  it('never gives two routes the same routeKey', () => {
    const owners = new Map<string, string>();
    for (const [name, route] of allRoutes) {
      const key = routeKey(route);
      expect(owners.get(key), `${name} and ${owners.get(key)} are both ${key}`).toBeUndefined();
      owners.set(key, name);
    }
  });

  it('answers every route with a schema or with null for 204 No Content', () => {
    for (const [name, route] of allRoutes) {
      expect(route.response === null || route.response instanceof ZodType, name).toBe(true);
    }
  });

  it('declares exactly the path parameters each path names', () => {
    for (const [name, route] of allRoutes) {
      const segments = [...route.path.matchAll(/:([A-Za-z]+)/g)].map((match) => match[1]);
      const declared =
        route.params instanceof ZodObject ? Object.keys(route.params.shape).sort() : [];
      expect(declared, name).toEqual(segments.sort());
      expect(route.params === undefined || route.params instanceof ZodObject, name).toBe(true);
    }
  });

  it('lets only setup and sign-in run without a session', () => {
    const open = allRoutes.filter(([, route]) => route.auth === false).map(([name]) => name);
    expect(open.sort()).toEqual(['auth.login', 'auth.setup', 'auth.setupStatus']);
  });

  it('sends no body with GET or DELETE', () => {
    for (const [name, route] of allRoutes) {
      if (route.method === 'GET' || route.method === 'DELETE') {
        expect(route.body, name).toBeUndefined();
      }
    }
  });

  it('reads whole numbers from query text or as numbers', () => {
    const limit = queryInt(1, 500);
    expect(limit.parse('50')).toBe(50);
    expect(limit.parse(50)).toBe(50);
    for (const bad of ['1.5', 'abc', '', '0', '501', ' 5', 1.5]) {
      expect(limit.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(RevisionQuery.parse({ revision: '7' })).toEqual({ revision: 7 });
    expect(RevisionQuery.safeParse({ revision: '-1' }).success).toBe(false);
  });

  it('pages lists with an opaque cursor', () => {
    expect(PageQuery.parse({ cursor: 'c_2', limit: '20' })).toEqual({ cursor: 'c_2', limit: 20 });
    expect(PageQuery.parse({})).toEqual({});
    expect(PageQuery.safeParse({ limit: '501' }).success).toBe(false);
    const page = pageOf(z.string());
    const value = { items: ['a', 'b'], nextCursor: 'c_3' };
    expect(page.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
    expect(page.parse({ items: [] })).toEqual({ items: [] });
  });

  it('reports secrets by isSet and writes them as a value or null', () => {
    expect(SecretState.parse({ isSet: true })).toEqual({ isSet: true });
    expect(SecretWrite.parse(null)).toBeNull();
    expect(SecretWrite.parse('s3cr3t value')).toBe('s3cr3t value');
    for (const bad of ['', 'line\nbreak', 'tab\there', 'x'.repeat(2049)]) {
      expect(SecretWrite.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('round-trips an exported file', () => {
    const file = { fileName: 'Majors.txt', text: '###Majors\nBINANCE:BTCUSDT' };
    expect(TextFile.parse(JSON.parse(JSON.stringify(file)))).toEqual(file);
    expect(TextFile.safeParse({ fileName: '', text: '' }).success).toBe(false);
  });
});
