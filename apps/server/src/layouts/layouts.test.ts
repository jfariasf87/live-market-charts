import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_COOKIE } from '@md/protocol/auth';
import { MarketDrawings } from '@md/protocol/drawing';
import { Problem } from '@md/protocol/errors';
import {
  DEFAULT_LAYOUT_LINKING,
  DEFAULT_TIME_SYNC,
  Layout,
  LayoutSummary,
} from '@md/protocol/layout';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ServerConfig } from '../config.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { PROBLEM_CONTENT_TYPE } from '../http/problem.ts';
import { defaultLayoutCopyName } from './index.ts';

const ORIGIN_HEADERS = {
  host: '127.0.0.1:8080',
  origin: 'http://127.0.0.1:8080',
} as const;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) await fn();
  }
});

function sampleLayoutPayload(name: string, extra?: Record<string, unknown>) {
  return {
    name,
    grid: { columns: [['chart-1']] },
    charts: [
      {
        id: 'chart-1',
        market: { source: 'binance', symbol: 'BTCUSDT' },
        timeframe: '1h',
        chartType: 'candles',
        scaleMode: 'regular',
        pineInstances: [],
        overlays: [],
      },
    ],
    linking: { ...DEFAULT_LAYOUT_LINKING },
    timeSync: { ...DEFAULT_TIME_SYNC },
    autosave: true,
    ...extra,
  };
}

const sampleLine = {
  id: 'draw-1',
  tool: 'trend_line',
  anchors: [
    { time: 1_700_000_000_000, price: 40_000 },
    { time: 1_700_003_600_000, price: 41_000 },
  ],
} as const;

async function createLayoutsHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'md-s04-layouts-'));
  const clock = new ManualClock(1_700_000_000_000);
  const logger = new RecordingLogger();
  const opened = openDataStore(dataFiles(dir).data, logger);
  if (!opened.ok) throw new Error(`openDataStore failed: ${opened.error.kind}`);

  const config: ServerConfig = {
    dataDir: dir,
    host: '127.0.0.1',
    port: 8080,
    trustProxy: false,
    webRoot: join(dir, 'web'),
    logLevel: 'info',
  };

  const app = await buildApp({
    config,
    clock,
    logger,
    auth: opened.store.auth,
    layouts: opened.store.layouts,
    drawings: opened.store.drawings,
  });

  cleanups.push(async () => {
    await app.close();
    opened.store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: ORIGIN_HEADERS,
    payload: { password: 'layouts-test-password', confirmation: 'layouts-test-password' },
  });
  expect(setup.statusCode).toBe(200);
  const setCookies = setup.headers['set-cookie'];
  const cookieLine = (Array.isArray(setCookies) ? setCookies : [String(setCookies)]).find((c) =>
    c.startsWith(`${SESSION_COOKIE}=`),
  );
  const cookie = (cookieLine ?? '').split(';')[0] ?? '';

  return { app, store: opened.store, clock, cookie };
}

describe('Layouts & Drawings REST routes (/api/layouts, /api/drawings)', () => {
  it('requires a signed-in session (401) on every layout and drawing route', async () => {
    const h = await createLayoutsHarness();

    const unauthRequests: ReadonlyArray<{
      readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      readonly url: string;
      readonly payload?: Record<string, unknown>;
    }> = [
      { method: 'GET', url: '/api/layouts' },
      { method: 'GET', url: '/api/layouts/layout-1' },
      { method: 'POST', url: '/api/layouts', payload: sampleLayoutPayload('Main') },
      {
        method: 'PUT',
        url: '/api/layouts/layout-1',
        payload: { revision: 0, ...sampleLayoutPayload('Main') },
      },
      { method: 'PATCH', url: '/api/layouts/layout-1', payload: { name: 'Renamed' } },
      { method: 'POST', url: '/api/layouts/layout-1/duplicate', payload: {} },
      { method: 'DELETE', url: '/api/layouts/layout-1' },
      { method: 'GET', url: '/api/drawings?source=binance&symbol=BTCUSDT' },
      {
        method: 'PUT',
        url: '/api/drawings',
        payload: {
          market: { source: 'binance', symbol: 'BTCUSDT' },
          revision: 0,
          drawings: [],
        },
      },
    ];

    for (const req of unauthRequests) {
      const res = await h.app.inject({
        method: req.method,
        url: req.url,
        headers: req.method === 'GET' ? {} : ORIGIN_HEADERS,
        ...(req.payload === undefined ? {} : { payload: req.payload }),
      });
      expect(res.statusCode, `${req.method} ${req.url}`).toBe(401);
      expect(res.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
      expect(Problem.parse(res.json()).code).toBe('unauthenticated');
    }
  });

  it('creates, lists newest-updated first, updates with revision check, renames, duplicates, and deletes layouts', async () => {
    const h = await createLayoutsHarness();

    // Create first layout with an unknown future field -> 201 and unknown field preserved.
    const createA = await h.app.inject({
      method: 'POST',
      url: '/api/layouts',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: sampleLayoutPayload('Main', { futureFlag: 'keep-me' }),
    });
    expect(createA.statusCode).toBe(201);
    const layoutA = Layout.parse(createA.json());
    expect(layoutA.revision).toBe(0);
    expect(layoutA.name).toBe('Main');
    expect(createA.json()).toMatchObject({ futureFlag: 'keep-me' });

    // Create second layout later.
    await h.clock.advance(10_000);
    const createB = await h.app.inject({
      method: 'POST',
      url: '/api/layouts',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: sampleLayoutPayload('Scalping'),
    });
    expect(createB.statusCode).toBe(201);
    const layoutB = Layout.parse(createB.json());

    // GET /api/layouts returns summaries sorted most recently updated first.
    const list1 = await h.app.inject({
      method: 'GET',
      url: '/api/layouts',
      headers: { cookie: h.cookie },
    });
    expect(list1.statusCode).toBe(200);
    const summaries1 = z.array(LayoutSummary).parse(list1.json());
    expect(summaries1.map((s) => s.id)).toEqual([layoutB.id, layoutA.id]);
    expect(summaries1[0]?.chartCount).toBe(1);

    // PUT /api/layouts/:id replaces content and preserves unknown fields; stale revision -> 409.
    await h.clock.advance(5_000);
    const { name: _name, ...contentUpdate } = sampleLayoutPayload('Ignored', {
      futureFlag: 'updated-future',
    });
    const updateA = await h.app.inject({
      method: 'PUT',
      url: `/api/layouts/${layoutA.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { ...contentUpdate, revision: 0, autosave: false },
    });
    expect(updateA.statusCode).toBe(200);
    const updatedA = Layout.parse(updateA.json());
    expect(updatedA.revision).toBe(1);
    expect(updatedA.autosave).toBe(false);
    expect(updatedA.name).toBe('Main');
    expect(updateA.json()).toMatchObject({ futureFlag: 'updated-future' });

    const stalePut = await h.app.inject({
      method: 'PUT',
      url: `/api/layouts/${layoutA.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { ...contentUpdate, revision: 0 },
    });
    expect(stalePut.statusCode).toBe(409);
    expect(Problem.parse(stalePut.json())).toMatchObject({
      code: 'revision_conflict',
      revision: 1,
    });

    // Now layoutA is most recently updated, so it sorts first.
    const list2 = z.array(LayoutSummary).parse(
      (
        await h.app.inject({
          method: 'GET',
          url: '/api/layouts',
          headers: { cookie: h.cookie },
        })
      ).json(),
    );
    expect(list2.map((s) => s.id)).toEqual([layoutA.id, layoutB.id]);

    // PATCH /api/layouts/:id renames without touching content and returns LayoutSummary.
    const renameRes = await h.app.inject({
      method: 'PATCH',
      url: `/api/layouts/${layoutA.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { name: 'Primary' },
    });
    expect(renameRes.statusCode).toBe(200);
    const renamedSummary = LayoutSummary.parse(renameRes.json());
    expect(renamedSummary.name).toBe('Primary');
    expect(renamedSummary.revision).toBe(2);

    const getRenamed = await h.app.inject({
      method: 'GET',
      url: `/api/layouts/${layoutA.id}`,
      headers: { cookie: h.cookie },
    });
    expect(getRenamed.statusCode).toBe(200);
    expect(getRenamed.json()).toMatchObject({
      name: 'Primary',
      autosave: false,
      futureFlag: 'updated-future',
    });

    // POST /api/layouts/:id/duplicate without a name -> 201 "<name> copy" at revision 0.
    const dupDefault = await h.app.inject({
      method: 'POST',
      url: `/api/layouts/${layoutA.id}/duplicate`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {},
    });
    expect(dupDefault.statusCode).toBe(201);
    const copyDefault = Layout.parse(dupDefault.json());
    expect(copyDefault.id).not.toBe(layoutA.id);
    expect(copyDefault.revision).toBe(0);
    expect(copyDefault.name).toBe('Primary copy');
    expect(dupDefault.json()).toMatchObject({ futureFlag: 'updated-future' });

    // POST /api/layouts/:id/duplicate with explicit name.
    const dupCustom = await h.app.inject({
      method: 'POST',
      url: `/api/layouts/${layoutA.id}/duplicate`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { name: 'Weekend' },
    });
    expect(dupCustom.statusCode).toBe(201);
    expect(Layout.parse(dupCustom.json()).name).toBe('Weekend');

    // Long name truncation for default duplicate name fits within 48 characters.
    const long48 = 'A'.repeat(48);
    expect(defaultLayoutCopyName(long48)).toBe(`${'A'.repeat(43)} copy`);
    expect(defaultLayoutCopyName(long48).length).toBe(48);

    // DELETE /api/layouts/:id -> 204, subsequent GET -> 404.
    const delRes = await h.app.inject({
      method: 'DELETE',
      url: `/api/layouts/${layoutB.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(delRes.statusCode).toBe(204);

    const afterDel = await h.app.inject({
      method: 'GET',
      url: `/api/layouts/${layoutB.id}`,
      headers: { cookie: h.cookie },
    });
    expect(afterDel.statusCode).toBe(404);
    expect(Problem.parse(afterDel.json()).code).toBe('not_found');
  });

  it('reads and replaces market drawings with revision checks, market aliasing, and unreadable row preservation', async () => {
    const h = await createLayoutsHarness();

    // Unseen market starts empty at revision 0, with canonicalized market ref.
    const empty = await h.app.inject({
      method: 'GET',
      url: '/api/drawings?source=binance&symbol=btc',
      headers: { cookie: h.cookie },
    });
    expect(empty.statusCode).toBe(200);
    expect(MarketDrawings.parse(empty.json())).toEqual({
      market: { source: 'binance', symbol: 'BTCUSDT' },
      revision: 0,
      drawings: [],
    });

    // PUT via `BTC/USDT` alias stores under canonical `BTCUSDT`, preserving UnreadableDrawing & extra fields.
    const futureRow = { id: 'future-1', tool: 'hologram', depth: 3 };
    const put1 = await h.app.inject({
      method: 'PUT',
      url: '/api/drawings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        market: { source: 'binance', symbol: 'BTC/USDT' },
        revision: 0,
        drawings: [sampleLine, futureRow],
        layerNote: 'kept',
      },
    });
    expect(put1.statusCode).toBe(200);
    const saved1 = MarketDrawings.parse(put1.json());
    expect(saved1.revision).toBe(1);
    expect(saved1.market).toEqual({ source: 'binance', symbol: 'BTCUSDT' });
    expect(saved1.drawings).toEqual([sampleLine, futureRow]);
    expect(put1.json()).toMatchObject({ layerNote: 'kept' });

    // GET via `btcusdt` alias returns the exact same set.
    const getAlias = await h.app.inject({
      method: 'GET',
      url: '/api/drawings?source=binance&symbol=btcusdt',
      headers: { cookie: h.cookie },
    });
    expect(getAlias.statusCode).toBe(200);
    expect(getAlias.json()).toEqual(put1.json());

    // Kraken slash symbol in query string (`XBT/USD` canonicalizes to `BTC/USD`).
    const krakenPut = await h.app.inject({
      method: 'PUT',
      url: '/api/drawings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        market: { source: 'kraken', symbol: 'XBT/USD' },
        revision: 0,
        drawings: [sampleLine],
      },
    });
    expect(krakenPut.statusCode).toBe(200);
    expect(MarketDrawings.parse(krakenPut.json()).market).toEqual({
      source: 'kraken',
      symbol: 'BTC/USD',
    });

    const krakenGet = await h.app.inject({
      method: 'GET',
      url: '/api/drawings?source=kraken&symbol=BTC%2FUSD',
      headers: { cookie: h.cookie },
    });
    expect(krakenGet.statusCode).toBe(200);
    expect(MarketDrawings.parse(krakenGet.json()).drawings).toEqual([sampleLine]);

    // Stale revision on PUT -> 409 revision_conflict carrying server revision.
    const stalePut = await h.app.inject({
      method: 'PUT',
      url: '/api/drawings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        market: { source: 'binance', symbol: 'BTCUSDT' },
        revision: 0,
        drawings: [],
      },
    });
    expect(stalePut.statusCode).toBe(409);
    expect(Problem.parse(stalePut.json())).toMatchObject({
      code: 'revision_conflict',
      revision: 1,
    });

    // Emptying a market's drawings raises the revision so older clients still conflict.
    const clearPut = await h.app.inject({
      method: 'PUT',
      url: '/api/drawings',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        market: { source: 'binance', symbol: 'BTCUSDT' },
        revision: 1,
        drawings: [],
      },
    });
    expect(clearPut.statusCode).toBe(200);
    expect(MarketDrawings.parse(clearPut.json())).toEqual({
      market: { source: 'binance', symbol: 'BTCUSDT' },
      revision: 2,
      drawings: [],
    });
  });
});
