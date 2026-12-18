// What a candle query would cost because no cache holds its series (`firstFetchCost`): the pages
// of a whole fetch for a series nobody fetched, nothing once memory or SQLite holds its base, and
// nothing for a query that reaches no provider.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFixtureProvider, DEFAULT_FIXTURE_START_MS } from '@md/providers/fixture';
import { afterEach, describe, expect, it } from 'vitest';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { CACHE_MIGRATIONS, candleCacheFile, openCandleCache } from '../../db/cache.ts';
import { dataFiles } from '../../db/index.ts';
import { createCandleService } from './service.ts';

const MINUTE = 60_000;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setUp(enabled = true) {
  const root = mkdtempSync(join(tmpdir(), 'md-first-fetch-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const clock = new ManualClock(DEFAULT_FIXTURE_START_MS + 2_000 * MINUTE);
  const logger = new RecordingLogger();
  // Pages of 500, at most 20 a fetch; 5m folds from nothing but itself, 3m from 1m.
  const fixture = createFixtureProvider({ source: 'binance', clock });
  const file = candleCacheFile(root);
  const open = () => {
    const opened = openCandleCache(file, CACHE_MIGRATIONS, logger);
    if (!opened.ok) throw new Error(opened.error.kind);
    const database = opened.database;
    cleanups.push(() => database.close());
    return database;
  };
  const cache = open();
  const service = (database = cache) =>
    createCandleService({
      providers: [fixture],
      cache: database,
      clock,
      logger,
      isEnabled: () => enabled,
    });
  return { root, file, open, cache, service };
}

describe('first-fetch cost', () => {
  it('keeps the cache in the data folder’s own place', () => {
    expect(candleCacheFile('/srv/data')).toBe(dataFiles('/srv/data').candles);
  });

  it('is the pages of a whole fetch for a series nobody has fetched', () => {
    const { service } = setUp();
    const candles = service();
    const query = { source: 'binance', symbol: 'BTCUSDT', timeframe: '1m' } as const;
    expect(candles.firstFetchCost(query)).toBe(1);
    expect(candles.firstFetchCost({ ...query, limit: 501 })).toBe(2);
    expect(candles.firstFetchCost({ ...query, limit: 5_000 })).toBe(10);
    // 3m folds from 1m: 400 bars of it are 1,200 base candles, three pages.
    expect(candles.firstFetchCost({ ...query, timeframe: '3m', limit: 400 })).toBe(3);
    // No more than the pages one fetch makes: 5,000 bars of 3m are 30 pages, cut at 20.
    expect(candles.firstFetchCost({ ...query, timeframe: '3m', limit: 5_000 })).toBe(20);
  });

  it('is nothing once memory or the cache on disk holds the base series', async () => {
    const { service, cache, open } = setUp();
    const candles = service();
    const query = { source: 'binance', symbol: 'BTCUSDT', timeframe: '1m' } as const;
    const fetched = await candles.candles(query, { lane: 'interactive' });
    expect(fetched.ok).toBe(true);
    expect(candles.firstFetchCost(query)).toBe(0);
    // Another timeframe folded from the same base is held too; an older page is not a first fetch.
    expect(candles.firstFetchCost({ ...query, timeframe: '3m' })).toBe(0);
    expect(candles.firstFetchCost({ ...query, before: 1, limit: 5_000 })).toBe(0);
    expect(candles.firstFetchCost({ ...query, symbol: ' BTCUSDT ' })).toBe(0);
    expect(candles.firstFetchCost({ ...query, symbol: 'ETHUSDT' })).toBe(1);

    // A server started again finds it on disk, with nothing in memory.
    cache.close();
    const reopened = service(open());
    expect(reopened.firstFetchCost(query)).toBe(0);
  });

  it('is nothing for a query that reaches no provider', () => {
    const { service } = setUp();
    const candles = service();
    expect(candles.firstFetchCost({ source: 'bybit', symbol: 'BTCUSDT', timeframe: '1m' })).toBe(0);
    const off = setUp(false).service();
    expect(off.firstFetchCost({ source: 'binance', symbol: 'BTCUSDT', timeframe: '1m' })).toBe(0);
  });
});
