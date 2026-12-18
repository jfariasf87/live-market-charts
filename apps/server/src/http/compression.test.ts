import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { SESSION_COOKIE } from '@md/protocol/auth';
import { defineRoutes } from '@md/protocol/route';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';
import { hashSessionToken, SESSION_TTL_MS } from '../auth/session.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { type DataStore, dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from './app.ts';
import { defineHandler } from './route.ts';

const NOW = 1_700_000_000_000;
const TOKEN = 'compression-test-session';
const HEADERS = { cookie: `${SESSION_COOKIE}=${TOKEN}`, host: 'dashboard.test' };
const CANDLES_URL = '/api/market/candles?source=binance&symbol=BTCUSDT&timeframe=1m';
const MARKETS = Array.from({ length: 32 }, (_, i) => ({
  source: 'binance' as const,
  symbol: `COIN${i}USDT`,
}));
const PRIVATE_PAYLOAD = { content: 'saved layout content '.repeat(100) };
const PRIVATE_ROUTE = defineRoutes({
  saved: { method: 'GET', path: '/test-private', response: z.object({ content: z.string() }) },
}).saved;

let app: FastifyInstance;
let store: DataStore;
let root: string;

beforeAll(async () => {
  const logger = new RecordingLogger();
  root = mkdtempSync(join(tmpdir(), 'md-compression-'));
  const dataDir = join(root, 'data');
  const opened = openDataStore(dataFiles(dataDir).data, logger);
  if (!opened.ok) throw new Error(`Failed to open test store: ${opened.error.kind}`);
  store = opened.store;
  const session = store.auth.insertSession({
    tokenHash: hashSessionToken(TOKEN),
    createdAt: NOW,
    lastSeenAt: NOW,
    expiresAt: NOW + SESSION_TTL_MS,
  });
  if (!session.ok) throw new Error(`Failed to insert session: ${session.error.code}`);

  app = await buildApp({
    config: {
      dataDir,
      host: '127.0.0.1',
      port: 0,
      trustProxy: false,
      webRoot: root,
      logLevel: 'info',
    },
    clock: new ManualClock(NOW),
    logger,
    auth: store.auth,
    candles: {
      candles: async ({ limit }) => ({
        ok: true,
        value: {
          candles: Array.from({ length: limit ?? 500 }, (_, i) => {
            const openTime = NOW + i * 60_000;
            return {
              openTime,
              closeTime: openTime + 59_999,
              open: 1,
              high: 2,
              low: 1,
              close: 2,
              volume: 3,
            };
          }),
          historyExhausted: false,
          oldestCompleteOpenTime: NOW,
        },
      }),
    },
    search: {
      search: async () => ({
        results: MARKETS.map((market) => ({ market, symbol: market.symbol, kind: 'spot' })),
        failures: [],
      }),
    },
    quotes: {
      lease: () => ({ release: () => {} }),
      current: () => [],
      request: async (markets) => markets.map((market) => ({ market, freshness: 'unavailable' })),
    },
    extraModules: [() => [defineHandler(PRIVATE_ROUTE, () => PRIVATE_PAYLOAD)]],
  });
});

afterAll(async () => {
  await app?.close();
  store?.close();
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

it('compresses a 500-candle response with Brotli or gzip and leaves a small response plain', async () => {
  const plain = await app.inject({ url: CANDLES_URL, headers: HEADERS });
  expect(plain.statusCode).toBe(200);
  expect(plain.json().candles).toHaveLength(500);
  expect(plain.rawPayload.length).toBeGreaterThan(1_024);
  expect(plain.headers['content-encoding']).toBeUndefined();

  for (const [accept, encoding, decompress] of [
    ['gzip, br', 'br', brotliDecompressSync],
    ['gzip', 'gzip', gunzipSync],
  ] as const) {
    const compressed = await app.inject({
      url: CANDLES_URL,
      headers: { ...HEADERS, 'accept-encoding': accept },
    });
    expect(compressed.statusCode).toBe(200);
    expect(compressed.headers['content-encoding']).toBe(encoding);
    expect(compressed.headers.vary).toBe('accept-encoding');
    expect(decompress(compressed.rawPayload)).toEqual(plain.rawPayload);
  }

  const small = await app.inject({
    url: `${CANDLES_URL}&limit=1`,
    headers: { ...HEADERS, 'accept-encoding': 'br' },
  });
  expect(small.statusCode).toBe(200);
  expect(small.json().candles).toHaveLength(1);
  expect(small.rawPayload.length).toBeLessThan(1_024);
  expect(small.headers['content-encoding']).toBeUndefined();
});

it('compresses search and quotes but leaves a large private route response plain', async () => {
  const headers = { ...HEADERS, 'accept-encoding': 'br' };
  const search = await app.inject({ url: '/api/market/search', headers });
  const quotes = await app.inject({
    method: 'POST',
    url: '/api/market/quotes',
    headers: { ...headers, origin: 'http://dashboard.test' },
    payload: { markets: MARKETS },
  });
  for (const [response, key] of [
    [search, 'results'],
    [quotes, 'quotes'],
  ] as const) {
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-encoding']).toBe('br');
    expect(JSON.parse(brotliDecompressSync(response.rawPayload).toString())[key]).toHaveLength(
      MARKETS.length,
    );
  }

  const privateReply = await app.inject({ url: '/api/test-private', headers });
  expect(privateReply.statusCode).toBe(200);
  expect(privateReply.rawPayload.length).toBeGreaterThan(1_024);
  expect(privateReply.headers['content-encoding']).toBeUndefined();
  expect(privateReply.json()).toEqual(PRIVATE_PAYLOAD);
});
