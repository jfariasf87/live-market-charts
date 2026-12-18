// Integration and unit tests for CandleService, SQLite cache, older-history paging,
// deduplication, lane forwarding, corruption recovery, and GET /api/market/candles.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { foldCandles } from '@md/core/market/bucket';
import { HISTORY_RETRY_AFTER_MS, MAX_HISTORY_CANDLES } from '@md/core/market/history';
import { SESSION_COOKIE } from '@md/protocol/auth';
import type { Candle, Timeframe } from '@md/protocol/base';
import { Problem } from '@md/protocol/errors';
import { CandlesPage } from '@md/protocol/market';
import {
  createFixtureProvider,
  DEFAULT_FIXTURE_START_MS,
  type FixtureProvider,
} from '@md/providers/fixture';
import {
  type CandlesRangeRequest,
  type CandlesRequest,
  dataError,
  type FetchOptions,
  type Lane,
  type MarketProvider,
  missingKeyError,
  networkError,
  otherError,
  type ProviderError,
  type ProviderResult,
  regionBlockedError,
  statusError,
  unknownMarketError,
  unsupportedTimeframe,
} from '@md/providers/provider';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../../config.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { type Database, dataFiles, openCandleCache, openDataStore } from '../../db/index.ts';
import { buildApp } from '../../http/app.ts';
import { PROBLEM_CONTENT_TYPE } from '../../http/problem.ts';
import {
  CANDLE_MIGRATIONS,
  type CandleServiceLimits,
  createCandleService,
  DEFAULT_EXCHANGE_FRESH_MS,
  MAX_PATCH_AGE_MS,
  TAIL_LIMIT,
} from './index.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

interface SpyCall {
  readonly kind: 'candles' | 'range';
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly limit: number;
  readonly lane: Lane;
  readonly startMs?: number;
  readonly endMs?: number;
}

class SpyProvider implements MarketProvider {
  readonly calls: SpyCall[] = [];
  readonly #inner: MarketProvider;
  #onFetchCandles?: (
    req: CandlesRequest,
    opts: FetchOptions,
  ) => Promise<ProviderResult<Candle[]>> | undefined;
  #onFetchRange?: (
    req: CandlesRangeRequest,
    opts: FetchOptions,
  ) => Promise<ProviderResult<Candle[]>> | undefined;

  constructor(inner: MarketProvider) {
    this.#inner = inner;
  }

  get source() {
    return this.#inner.source;
  }
  get natives() {
    return this.#inner.natives;
  }
  get limits() {
    return this.#inner.limits;
  }
  get markets() {
    return this.#inner.markets;
  }
  get quotes() {
    return this.#inner.quotes;
  }
  get candleStream() {
    return this.#inner.candleStream;
  }
  get quoteStream() {
    return this.#inner.quoteStream;
  }

  interceptCandles(
    fn:
      | ((req: CandlesRequest, opts: FetchOptions) => Promise<ProviderResult<Candle[]>> | undefined)
      | undefined,
  ): void {
    this.#onFetchCandles = fn;
  }

  interceptRange(
    fn:
      | ((
          req: CandlesRangeRequest,
          opts: FetchOptions,
        ) => Promise<ProviderResult<Candle[]>> | undefined)
      | undefined,
  ): void {
    this.#onFetchRange = fn;
  }

  async fetchCandles(
    request: CandlesRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    this.calls.push({
      kind: 'candles',
      symbol: request.symbol,
      timeframe: request.timeframe,
      limit: request.limit,
      lane: options.lane,
    });
    if (this.#onFetchCandles !== undefined) {
      const override = this.#onFetchCandles(request, options);
      if (override !== undefined) return override;
    }
    return this.#inner.fetchCandles(request, options);
  }

  async fetchCandlesRange(
    request: CandlesRangeRequest,
    options: FetchOptions,
  ): Promise<ProviderResult<Candle[]>> {
    this.calls.push({
      kind: 'range',
      symbol: request.symbol,
      timeframe: request.timeframe,
      limit: request.max,
      lane: options.lane,
      startMs: request.startMs,
      endMs: request.endMs,
    });
    if (this.#onFetchRange !== undefined) {
      const override = this.#onFetchRange(request, options);
      if (override !== undefined) return override;
    }
    if (this.#inner.fetchCandlesRange === undefined) {
      return { ok: false, error: otherError(this.source, 'no range support') };
    }
    return this.#inner.fetchCandlesRange(request, options);
  }
}

const cleanups: Array<() => Promise<void> | void> = [];

function createTempCache(options?: {
  readonly nowMs?: number;
  readonly startMs?: number;
  readonly natives?: readonly Timeframe[];
  readonly providerLimits?: FixtureProvider['limits'];
  readonly serviceLimits?: Partial<CandleServiceLimits>;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'md-d10-'));
  const startMs = options?.startMs ?? DEFAULT_FIXTURE_START_MS;
  const nowMs = options?.nowMs ?? startMs + 200 * HOUR_MS;
  const clock = new ManualClock(nowMs);
  const logger = new RecordingLogger();
  const files = dataFiles(dir);
  const opened = openCandleCache(files.candles, CANDLE_MIGRATIONS, logger);
  if (!opened.ok) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`openCandleCache failed: ${JSON.stringify(opened.error)}`);
  }

  const fixture = createFixtureProvider({
    source: 'binance',
    clock,
    startMs,
    ...(options?.natives === undefined ? {} : { natives: options.natives }),
    ...(options?.providerLimits === undefined ? {} : { limits: options.providerLimits }),
  });
  const spy = new SpyProvider(fixture);
  const service = createCandleService({
    providers: [spy],
    cache: opened.database,
    clock,
    logger,
    limits: options?.serviceLimits,
  });

  let closed = false;
  const closeDb = () => {
    if (!closed) {
      closed = true;
      opened.database.close();
    }
  };
  cleanups.push(() => {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    dir,
    files,
    clock,
    logger,
    database: opened.database,
    fixture,
    spy,
    service,
    closeDb,
  };
}

/** Overwrites a SQLite page in the middle of the file to simulate disk corruption. */
function damageFile(path: string): void {
  const bytes = readFileSync(path);
  const page = Math.floor(statSync(path).size / 4096 / 2);
  bytes.fill(0xff, page * 4096, (page + 1) * 4096);
  writeFileSync(path, bytes);
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) await fn();
  }
});

describe('CandleService', () => {
  it('cold read fetches and caches; warm read hits LRU and SQLite without calling the provider', async () => {
    const h = createTempCache();

    // 1. Cold read: calls provider once and returns valid CandlesPage.
    const cold = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 50 },
      { lane: 'interactive' },
    );
    expect(cold.ok).toBe(true);
    if (!cold.ok) return;
    const coldPage = CandlesPage.parse(cold.value);
    expect(coldPage.candles).toHaveLength(50);
    expect(coldPage.oldestCompleteOpenTime).toBe(coldPage.candles[0]?.openTime);
    expect(h.spy.calls).toHaveLength(1);
    expect(h.spy.calls[0]).toMatchObject({
      kind: 'candles',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      limit: 50,
      lane: 'interactive',
    });

    // 2. Warm read (Tier 1: LRU): zero provider calls, identical candles.
    const warmLru = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 50 },
      { lane: 'alerts' },
    );
    expect(warmLru.ok).toBe(true);
    if (!warmLru.ok) return;
    expect(warmLru.value).toEqual(coldPage);
    expect(h.spy.calls).toHaveLength(1);

    // 3. Drop in-memory LRU -> warm read hits Tier 2 (SQLite) with zero provider calls.
    h.service.clearMemory();
    const warmSqlite = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 30 },
      { lane: 'background' },
    );
    expect(warmSqlite.ok).toBe(true);
    if (!warmSqlite.ok) return;
    expect(warmSqlite.value.candles).toEqual(coldPage.candles.slice(-30));
    expect(h.spy.calls).toHaveLength(1);

    // Verify SQLite uses a WITHOUT ROWID table keyed (source, symbol, base_tf, open_time).
    const tableSql = h.database.get(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'candle'",
    );
    expect(String(tableSql?.sql)).toContain('WITHOUT ROWID');
    expect(String(tableSql?.sql)).toContain('PRIMARY KEY (source, symbol, base_tf, open_time)');
  });

  it('folds non-native timeframes to exactly foldCandles over base candles and rejects unsupported timeframes', async () => {
    const startMs = DEFAULT_FIXTURE_START_MS;
    const h = createTempCache({
      startMs,
      nowMs: startMs + 120 * MINUTE_MS,
      natives: ['1m', '5m', '1h', '1D'],
    });

    // Fetch base 1m directly from fixture for golden comparison.
    const baseDirect = await h.fixture.fetchCandles(
      { symbol: 'ETHUSDT', timeframe: '1m', limit: 120 },
      { lane: 'interactive' },
    );
    expect(baseDirect.ok).toBe(true);
    if (!baseDirect.ok) return;

    // Request non-native 3m through CandleService -> asks provider for 1m base and folds.
    const folded3m = await h.service.candles(
      { source: 'binance', symbol: 'ETHUSDT', timeframe: '3m', limit: 20 },
      { lane: 'interactive' },
    );
    expect(folded3m.ok).toBe(true);
    if (!folded3m.ok) return;
    const page3m = CandlesPage.parse(folded3m.value);
    expect(h.spy.calls).toHaveLength(1);
    expect(h.spy.calls[0]?.timeframe).toBe('1m');
    expect(page3m.candles).toEqual(foldCandles(baseDirect.value, '3m', false).slice(-20));

    // Requesting 15m (base 5m) folds from 5m, not 1m.
    const folded15m = await h.service.candles(
      { source: 'binance', symbol: 'ETHUSDT', timeframe: '15m', limit: 5 },
      { lane: 'interactive' },
    );
    expect(folded15m.ok).toBe(true);
    if (!folded15m.ok) return;
    expect(h.spy.calls[1]?.timeframe).toBe('5m');
    const base5m = await h.fixture.fetchCandles(
      { symbol: 'ETHUSDT', timeframe: '5m', limit: 24 },
      { lane: 'interactive' },
    );
    if (!base5m.ok) return;
    expect(folded15m.value.candles).toEqual(foldCandles(base5m.value, '15m', false).slice(-5));

    // Unsupported timeframe (`planFold` / `sourcePlan` === null) -> unsupported_timeframe without calling provider.
    const coarseFixture = createFixtureProvider({
      source: 'coinbase',
      clock: h.clock,
      startMs,
      natives: ['5m', '1h', '1D'],
    });
    const coarseSpy = new SpyProvider(coarseFixture);
    const coarseService = createCandleService({
      providers: [coarseSpy],
      cache: h.database,
      clock: h.clock,
      logger: h.logger,
    });
    const unsupported = await coarseService.candles(
      { source: 'coinbase', symbol: 'BTC-USD', timeframe: '1m', limit: 10 },
      { lane: 'interactive' },
    );
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) {
      expect(unsupported.error.kind).toBe('unsupported_timeframe');
      expect(unsupported.error.source).toBe('coinbase');
    }
    expect(coarseSpy.calls).toHaveLength(0);
  });

  it('refreshes stale tails with TAIL_LIMIT, falls back on gap/error, and stops on rate_limited', async () => {
    const startMs = DEFAULT_FIXTURE_START_MS;
    const h = createTempCache({
      startMs,
      nowMs: startMs + 50 * MINUTE_MS,
    });

    // Initial cold fetch of 20 1m bars.
    const initial = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1m', limit: 20 },
      { lane: 'interactive' },
    );
    expect(initial.ok).toBe(true);
    expect(h.spy.calls.map((c) => c.limit)).toEqual([20]);

    // Advance past freshMs (5 s) by 1 minute (still < MAX_PATCH_AGE_MS): triggers TAIL_LIMIT fetch.
    await h.clock.advance(MINUTE_MS);
    const tailRefreshed = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1m', limit: 20 },
      { lane: 'interactive' },
    );
    expect(tailRefreshed.ok).toBe(true);
    if (!tailRefreshed.ok) return;
    expect(h.spy.calls.map((c) => c.limit)).toEqual([20, TAIL_LIMIT]);
    expect(tailRefreshed.value.candles).toHaveLength(20);
    expect(tailRefreshed.value.candles.at(-1)?.openTime).toBe(startMs + 50 * MINUTE_MS);

    // Advance past freshMs and inject rate_limited on tail -> returns error without whole fetch.
    await h.clock.advance(DEFAULT_EXCHANGE_FRESH_MS + 1_000);
    h.fixture.setFailure(statusError('binance', 429, 12_000));
    const rateLimited = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1m', limit: 20 },
      { lane: 'interactive' },
    );
    expect(rateLimited.ok).toBe(false);
    if (!rateLimited.ok) {
      expect(rateLimited.error.kind).toBe('rate_limited');
      if (rateLimited.error.kind === 'rate_limited') {
        expect(rateLimited.error.retryAfterMs).toBe(12_000);
      }
    }
    expect(h.spy.calls.map((c) => c.limit)).toEqual([20, TAIL_LIMIT, TAIL_LIMIT]);

    // Clear failure; advance past MAX_PATCH_AGE_MS (600 s) -> performs a whole fetch directly.
    h.fixture.setFailure(null);
    await h.clock.advance(MAX_PATCH_AGE_MS + MINUTE_MS);
    const whole = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1m', limit: 20 },
      { lane: 'interactive' },
    );
    expect(whole.ok).toBe(true);
    expect(h.spy.calls.map((c) => c.limit)).toEqual([20, TAIL_LIMIT, TAIL_LIMIT, 20]);
  });

  it('pages older history back to the start of history and stops, respecting 15s backoff and 100k cap', async () => {
    const startMs = DEFAULT_FIXTURE_START_MS;
    // 55 hourly candles total: [startMs .. startMs + 54h].
    const h = createTempCache({
      startMs,
      nowMs: startMs + 55 * HOUR_MS,
    });

    // 1. Initial newest 20 candles: [35h..54h].
    const page1 = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 20 },
      { lane: 'interactive' },
    );
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    expect(page1.value.candles).toHaveLength(20);
    expect(page1.value.historyExhausted).toBe(false);

    // 2. Page older: [15h..34h].
    const page2 = await h.service.candles(
      {
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        before: page1.value.oldestCompleteOpenTime,
        limit: 20,
      },
      { lane: 'interactive' },
    );
    expect(page2.ok).toBe(true);
    if (!page2.ok) return;
    expect(page2.value.candles).toHaveLength(20);
    expect(page2.value.candles.at(-1)?.openTime).toBe(
      (page1.value.oldestCompleteOpenTime ?? 0) - HOUR_MS,
    );

    // 3. Failure during paging triggers 15 s backoff (HISTORY_RETRY_AFTER_MS) without hammering provider.
    const callsBeforeFail = h.spy.calls.length;
    h.fixture.setFailure(networkError('binance', 'upstream timeout'));
    const failed = await h.service.candles(
      {
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        before: page2.value.oldestCompleteOpenTime,
        limit: 20,
      },
      { lane: 'interactive' },
    );
    expect(failed.ok).toBe(false);
    expect(h.spy.calls).toHaveLength(callsBeforeFail + 1);

    // Retrying 5 s later stays inside backoff -> zero new provider calls!
    await h.clock.advance(5_000);
    h.fixture.setFailure(null);
    const duringBackoff = await h.service.candles(
      {
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        before: page2.value.oldestCompleteOpenTime,
        limit: 20,
      },
      { lane: 'interactive' },
    );
    expect(duringBackoff.ok).toBe(false);
    expect(h.spy.calls).toHaveLength(callsBeforeFail + 1);

    // Advance past 15 s backoff -> paging succeeds and brings the remaining 15 candles [0h..14h].
    await h.clock.advance(HISTORY_RETRY_AFTER_MS - 5_000);
    const page3 = await h.service.candles(
      {
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        before: page2.value.oldestCompleteOpenTime,
        limit: 20,
      },
      { lane: 'interactive' },
    );
    expect(page3.ok).toBe(true);
    if (!page3.ok) return;
    expect(page3.value.candles).toHaveLength(15);
    expect(page3.value.oldestCompleteOpenTime).toBe(startMs);

    // 4. Next older page before startMs gets empty response -> marks historyExhausted = true.
    const page4 = await h.service.candles(
      {
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        before: page3.value.oldestCompleteOpenTime,
        limit: 20,
      },
      { lane: 'interactive' },
    );
    expect(page4.ok).toBe(true);
    if (!page4.ok) return;
    expect(page4.value.candles).toEqual([]);
    expect(page4.value.oldestCompleteOpenTime).toBeUndefined();
    expect(page4.value.historyExhausted).toBe(true);

    // 5. Asking again after exhaustion makes zero provider calls.
    const callsAtExhaustion = h.spy.calls.length;
    const afterExhausted = await h.service.candles(
      {
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        before: page3.value.oldestCompleteOpenTime,
        limit: 20,
      },
      { lane: 'interactive' },
    );
    expect(afterExhausted).toEqual({
      ok: true,
      value: { candles: [], historyExhausted: true },
    });
    expect(h.spy.calls).toHaveLength(callsAtExhaustion);

    // 6. Verify all 55 candles collected across pages are contiguous, unique, and match fixture.
    const allCollected = [...page3.value.candles, ...page2.value.candles, ...page1.value.candles];
    expect(allCollected).toHaveLength(55);
    expect(allCollected[0]?.openTime).toBe(startMs);
    expect(allCollected.at(-1)?.openTime).toBe(startMs + 54 * HOUR_MS);

    // 7. Verify maxHistoryCandles cap (default 100,000) stops paging at the cap.
    expect(MAX_HISTORY_CANDLES).toBe(100_000);
    const capped = createTempCache({
      startMs,
      nowMs: startMs + 100 * HOUR_MS,
      serviceLimits: { maxHistoryCandles: 30 },
    });
    const c1 = await capped.service.candles(
      { source: 'binance', symbol: 'SOLUSDT', timeframe: '1h', limit: 20 },
      { lane: 'interactive' },
    );
    expect(c1.ok).toBe(true);
    if (!c1.ok) return;
    const c2 = await capped.service.candles(
      {
        source: 'binance',
        symbol: 'SOLUSDT',
        timeframe: '1h',
        before: c1.value.oldestCompleteOpenTime,
        limit: 20,
      },
      { lane: 'interactive' },
    );
    expect(c2.ok).toBe(true);
    if (!c2.ok) return;
    // Capped at 30 total base candles -> only 10 older added, and historyExhausted is true.
    expect(c2.value.candles).toHaveLength(10);
    expect(c2.value.historyExhausted).toBe(true);
    const callsAtCap = capped.spy.calls.length;
    const c3 = await capped.service.candles(
      {
        source: 'binance',
        symbol: 'SOLUSDT',
        timeframe: '1h',
        before: c2.value.oldestCompleteOpenTime,
        limit: 20,
      },
      { lane: 'interactive' },
    );
    expect(c3).toEqual({ ok: true, value: { candles: [], historyExhausted: true } });
    expect(capped.spy.calls).toHaveLength(callsAtCap);
  });

  it('deduplicates concurrent identical requests into one provider call and isolates caller aborts', async () => {
    const h = createTempCache();
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let resolveGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      resolveGate = resolve;
    });

    h.spy.interceptCandles((req, opts) => {
      resolveStarted();
      return (async () => {
        await gate;
        return h.fixture.fetchCandles(req, opts);
      })();
    });

    const controller1 = new AbortController();
    const p1 = h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 25 },
      { lane: 'interactive', signal: controller1.signal },
    );
    const p2 = h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 25 },
      { lane: 'interactive' },
    );

    // Wait until the single shared provider call is in flight.
    await started;
    expect(h.spy.calls).toHaveLength(1);

    // Aborting caller 1 rejects caller 1 immediately without aborting caller 2.
    controller1.abort(new Error('tab closed'));
    await expect(p1).rejects.toThrow('tab closed');

    resolveGate();
    const res2 = await p2;
    expect(res2.ok).toBe(true);
    if (res2.ok) expect(res2.value.candles).toHaveLength(25);
    expect(h.spy.calls).toHaveLength(1);
  });

  it('pages folded non-native timeframes without splitting buckets and keeps at most one older page in flight per series', async () => {
    const startMs = DEFAULT_FIXTURE_START_MS;
    // 48 hourly candles -> 12 complete 4h buckets [0h..44h] folded from 1h base.
    const h = createTempCache({
      startMs,
      nowMs: startMs + 48 * HOUR_MS,
      natives: ['1h'],
    });

    const allBase = await h.fixture.fetchCandles(
      { symbol: 'ETHUSDT', timeframe: '1h', limit: 48 },
      { lane: 'interactive' },
    );
    expect(allBase.ok).toBe(true);
    if (!allBase.ok) return;
    const expected4h = foldCandles(allBase.value, '4h', false);
    expect(expected4h).toHaveLength(12);

    // Walk backwards 4 buckets at a time until historyExhausted.
    const pages: Candle[][] = [];
    let before: number | undefined;
    for (let step = 0; step < 6; step += 1) {
      const res = await h.service.candles(
        {
          source: 'binance',
          symbol: 'ETHUSDT',
          timeframe: '4h',
          limit: 4,
          ...(before === undefined ? {} : { before }),
        },
        { lane: 'interactive' },
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const page = CandlesPage.parse(res.value);
      if (page.candles.length > 0) {
        pages.unshift(page.candles);
        before = page.oldestCompleteOpenTime;
      }
      if (page.historyExhausted) break;
    }
    expect(pages.flat()).toEqual(expected4h);

    // Verify at most one older-history provider range call runs in flight per series at once.
    const serial = createTempCache({
      startMs,
      nowMs: startMs + 100 * HOUR_MS,
    });
    let activeRangeCalls = 0;
    let maxConcurrentRangeCalls = 0;
    serial.spy.interceptRange((req, opts) => {
      activeRangeCalls += 1;
      maxConcurrentRangeCalls = Math.max(maxConcurrentRangeCalls, activeRangeCalls);
      return (async () => {
        await serial.clock.sleep(10);
        try {
          return await serial.fixture.fetchCandlesRange(req, opts);
        } finally {
          activeRangeCalls -= 1;
        }
      })();
    });

    const first = await serial.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 20 },
      { lane: 'interactive' },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const oldest = first.value.oldestCompleteOpenTime ?? startMs;

    const reqA = serial.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', before: oldest, limit: 15 },
      { lane: 'interactive' },
    );
    const reqB = serial.service.candles(
      {
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        before: oldest - 15 * HOUR_MS,
        limit: 15,
      },
      { lane: 'background' },
    );
    await serial.clock.advance(50);
    const [resA, resB] = await Promise.all([reqA, reqB]);
    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
    expect(maxConcurrentRangeCalls).toBe(1);
  });

  it('forwards priority lanes to the provider and respects ProviderLimits.history reach', async () => {
    const startMs = DEFAULT_FIXTURE_START_MS;
    const nowMs = startMs + 300 * DAY_MS;
    const h = createTempCache({
      startMs,
      nowMs,
      providerLimits: {
        rate: { kind: 'spacing', gapMs: 0 },
        pageSize: 500,
        maxPages: 10,
        parallelRequests: 1,
        history: { kind: 'duration', ms: 180 * DAY_MS },
      },
    });

    const alertFetch = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1D', limit: 10 },
      { lane: 'alerts' },
    );
    expect(alertFetch.ok).toBe(true);
    expect(h.spy.calls[0]?.lane).toBe('alerts');

    // Asking before the 180-day duration reach marks historyExhausted without calling the provider.
    const beforeReach = nowMs - 200 * DAY_MS;
    const callsBefore = h.spy.calls.length;
    const pastReach = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1D', before: beforeReach, limit: 10 },
      { lane: 'background' },
    );
    expect(pastReach).toEqual({ ok: true, value: { candles: [], historyExhausted: true } });
    expect(h.spy.calls).toHaveLength(callsBefore);
  });

  it('answers range queries from cache when covered and does not corrupt cache on disjoint ranges', async () => {
    const startMs = DEFAULT_FIXTURE_START_MS;
    const h = createTempCache({
      startMs,
      nowMs: startMs + 200 * HOUR_MS,
    });

    // Warm newest 50 hours: [150h..199h].
    const warm = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 50 },
      { lane: 'interactive' },
    );
    expect(warm.ok).toBe(true);
    expect(h.spy.calls).toHaveLength(1);

    // Range completely inside cached [150h..199h] -> zero provider calls.
    const covered = await h.service.candles(
      {
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        from: startMs + 160 * HOUR_MS,
        to: startMs + 170 * HOUR_MS,
        limit: 50,
      },
      { lane: 'interactive' },
    );
    expect(covered.ok).toBe(true);
    if (!covered.ok) return;
    expect(covered.value.candles).toHaveLength(10);
    expect(covered.value.candles[0]?.openTime).toBe(startMs + 160 * HOUR_MS);
    expect(h.spy.calls).toHaveLength(1);

    // Disjoint historical range [10h..20h] fetches from provider without introducing a hole in SQLite.
    const disjoint = await h.service.candles(
      {
        source: 'binance',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        from: startMs + 10 * HOUR_MS,
        to: startMs + 20 * HOUR_MS,
        limit: 50,
      },
      { lane: 'background' },
    );
    expect(disjoint.ok).toBe(true);
    if (!disjoint.ok) return;
    expect(disjoint.value.candles).toHaveLength(10);
    expect(h.spy.calls).toHaveLength(2);
    expect(h.database.get('SELECT COUNT(*) AS count FROM candle')).toEqual({ count: 50 });
  });

  it('rebuilds a damaged cache/candles.sqlite file empty via openCandleCache and repopulates cleanly', async () => {
    const h = createTempCache();

    // Populate SQLite with enough pages so mid-file corruption hits real B-tree data.
    const first = await h.service.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1m', limit: 2_000 },
      { lane: 'interactive' },
    );
    expect(first.ok).toBe(true);
    h.closeDb();

    // Corrupt the file on disk.
    damageFile(h.files.candles);

    // Reopen through openCandleCache: S-01 rebuilds it empty and logs a warning.
    const reopenLogger = new RecordingLogger();
    const reopened = openCandleCache(h.files.candles, CANDLE_MIGRATIONS, reopenLogger);
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    const db: Database = reopened.database;
    cleanups.push(() => db.close());

    expect(db.get('SELECT COUNT(*) AS count FROM candle')).toEqual({ count: 0 });
    expect(
      reopenLogger.entries.some(
        (entry) =>
          entry.level === 'warn' &&
          entry.message === 'Candle cache unusable; starting it again empty',
      ),
    ).toBe(true);

    // A fresh CandleService over the rebuilt database repopulates cleanly from the provider.
    const rebuiltService = createCandleService({
      providers: [h.spy],
      cache: db,
      clock: h.clock,
      logger: reopenLogger,
    });
    const refetched = await rebuiltService.candles(
      { source: 'binance', symbol: 'BTCUSDT', timeframe: '1h', limit: 25 },
      { lane: 'interactive' },
    );
    expect(refetched.ok).toBe(true);
    if (!refetched.ok) return;
    expect(refetched.value.candles).toHaveLength(25);
    expect(db.get('SELECT COUNT(*) AS count FROM candle')).toEqual({ count: 25 });
  });
});

describe('GET /api/market/candles HTTP route', () => {
  async function createHttpCandleHarness() {
    const dir = mkdtempSync(join(tmpdir(), 'md-d10-http-'));
    const startMs = DEFAULT_FIXTURE_START_MS;
    const clock = new ManualClock(startMs + 100 * HOUR_MS);
    const logger = new RecordingLogger();
    const files = dataFiles(dir);

    const dataOpened = openDataStore(files.data, logger);
    if (!dataOpened.ok) throw new Error(`openDataStore failed: ${dataOpened.error.kind}`);
    const cacheOpened = openCandleCache(files.candles, CANDLE_MIGRATIONS, logger);
    if (!cacheOpened.ok) {
      dataOpened.store.close();
      throw new Error(`openCandleCache failed: ${cacheOpened.error.kind}`);
    }

    const fixture = createFixtureProvider({ source: 'binance', clock, startMs });
    const spy = new SpyProvider(fixture);
    const candles = createCandleService({
      providers: [spy],
      cache: cacheOpened.database,
      clock,
      logger,
    });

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
      auth: dataOpened.store.auth,
      candles,
    });

    cleanups.push(async () => {
      await app.close();
      cacheOpened.database.close();
      dataOpened.store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    // Sign up once to get a valid session cookie.
    const setupRes = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080' },
      payload: { password: 'candles-test-password', confirmation: 'candles-test-password' },
    });
    expect(setupRes.statusCode).toBe(200);
    const setCookies = setupRes.headers['set-cookie'];
    const cookieLine = (Array.isArray(setCookies) ? setCookies : [String(setCookies)]).find((c) =>
      c.startsWith(`${SESSION_COOKIE}=`),
    );
    const cookiePair = (cookieLine ?? '').split(';')[0] ?? '';

    return { app, clock, fixture, spy, candles, cookiePair };
  }

  it('requires a signed-in session (401 without one) and serves CandlesPage when signed in', async () => {
    const h = await createHttpCandleHarness();

    // Unauthenticated -> 401 unauthenticated.
    const unauth = await h.app.inject({
      method: 'GET',
      url: '/api/market/candles?source=binance&symbol=BTCUSDT&timeframe=1h&limit=15',
    });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
    expect(Problem.parse(unauth.json()).code).toBe('unauthenticated');

    // Signed in -> 200 CandlesPage.
    const authed = await h.app.inject({
      method: 'GET',
      url: '/api/market/candles?source=binance&symbol=BTCUSDT&timeframe=1h&limit=15',
      headers: { cookie: h.cookiePair },
    });
    expect(authed.statusCode).toBe(200);
    const page = CandlesPage.parse(authed.json());
    expect(page.candles).toHaveLength(15);
    expect(h.spy.calls).toHaveLength(1);
    expect(h.spy.calls[0]?.lane).toBe('interactive');

    // Invalid query -> 400 invalid_request.
    const invalid = await h.app.inject({
      method: 'GET',
      url: '/api/market/candles?source=binance&symbol=BTCUSDT&timeframe=1h&before=1000&from=1&to=2',
      headers: { cookie: h.cookiePair },
    });
    expect(invalid.statusCode).toBe(400);
    expect(Problem.parse(invalid.json()).code).toBe('invalid_request');
  });

  it('maps every ProviderError kind to its protocol Problem code, preserving retryAfterMs', async () => {
    const h = await createHttpCandleHarness();

    const cases: readonly {
      readonly error: ProviderError;
      readonly expectedCode: string;
      readonly expectedStatus: number;
      readonly expectedRetryAfterMs?: number;
    }[] = [
      {
        error: statusError('binance', 429, 7_500),
        expectedCode: 'provider_rate_limited',
        expectedStatus: 503,
        expectedRetryAfterMs: 7_500,
      },
      {
        error: unknownMarketError('binance', 'Unknown pair NOPEUSDT'),
        expectedCode: 'unknown_market',
        expectedStatus: 404,
      },
      {
        error: unsupportedTimeframe('binance', '1m'),
        expectedCode: 'unsupported_timeframe',
        expectedStatus: 422,
      },
      {
        error: missingKeyError('alpaca'),
        expectedCode: 'provider_missing_key',
        expectedStatus: 409,
      },
      {
        error: regionBlockedError('binance', 'Unavailable in your region'),
        expectedCode: 'provider_region_blocked',
        expectedStatus: 451,
      },
      {
        error: dataError('binance', 'Malformed kline array'),
        expectedCode: 'provider_data_error',
        expectedStatus: 502,
      },
      {
        error: networkError('binance', 'socket hang up'),
        expectedCode: 'provider_unavailable',
        expectedStatus: 502,
      },
      {
        error: otherError('binance', 'No candles for this range'),
        expectedCode: 'provider_unavailable',
        expectedStatus: 502,
      },
    ];

    for (const [index, entry] of cases.entries()) {
      h.fixture.setFailure(entry.error);
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/market/candles?source=binance&symbol=ERR${index}USDT&timeframe=1h&limit=10`,
        headers: { cookie: h.cookiePair },
      });
      expect(res.statusCode, entry.error.kind).toBe(entry.expectedStatus);
      expect(res.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
      const problem = Problem.parse(res.json());
      expect(problem.code).toBe(entry.expectedCode);
      expect(problem.detail).toBe(entry.error.message);
      if (entry.expectedRetryAfterMs !== undefined) {
        expect(problem.retryAfterMs).toBe(entry.expectedRetryAfterMs);
        expect(Number(res.headers['retry-after'])).toBe(
          Math.ceil(entry.expectedRetryAfterMs / 1000),
        );
      }
    }
  });
});
