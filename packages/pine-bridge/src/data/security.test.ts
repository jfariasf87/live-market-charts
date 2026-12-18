import { type Candle, SOURCE_IDS, SOURCE_SLUGS, type SourceId } from '@md/protocol/base';
import {
  CHART_THEME_DARK,
  type ChartSpan,
  type InstanceSpec,
  type SecurityRequest,
  type SymbolInfo,
} from '@md/protocol/pine';
import { fromBarBlock, syntheticBars, toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { PineOutputStore } from '../output-store/index.ts';
import { createPineTsEngine } from '../pinets/engine.ts';
import {
  type CandleFetcher,
  candlesToBarBlock,
  createSecurityDataSource,
  DEFAULT_SECURITY_LIMIT,
  INTRABAR_BASES,
  type LatestCandlesRequest,
  LIVE_SECURITY_IDLE_MS,
  type LiveBarHandlers,
  type LiveBars,
  MAX_INTRABAR_CANDLES,
  MAX_SECURITY_LIMIT,
  MIN_SECURITY_LIMIT,
  type RangeCandlesRequest,
  resolveSecuritySymbol,
  SECURITY_CACHE_TTL_MS,
  securitySeriesLimit,
} from './index.ts';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

function makeRequest(overrides: Partial<SecurityRequest> = {}): SecurityRequest {
  return {
    symbol: 'BINANCE:ETHUSDT',
    intervalSeconds: 3_600,
    timeframe: '1h',
    recentBars: 0,
    span: null,
    ...overrides,
  };
}

function makeCandles(count: number, startMs: number, spacingMs: number, basePrice = 100): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    openTime: startMs + i * spacingMs,
    closeTime: startMs + (i + 1) * spacingMs - 1,
    open: basePrice + i,
    high: basePrice + i + 2,
    low: basePrice + i - 1,
    close: basePrice + i + 0.5,
    volume: 10 + i,
  }));
}

describe('resolveSecuritySymbol (DegenView host/pine/mod.rs)', () => {
  it('security_symbols_resolve_to_a_source', () => {
    expect(resolveSecuritySymbol('ETHUSDT')).toEqual({
      source: 'binance',
      symbol: 'ETHUSDT',
    });
    expect(resolveSecuritySymbol('BINANCE:ETHUSDT')).toEqual({
      source: 'binance',
      symbol: 'ETHUSDT',
    });
    expect(resolveSecuritySymbol('COINBASE:BTC-USD')).toEqual({
      source: 'coinbase',
      symbol: 'BTC-USD',
    });
    expect(resolveSecuritySymbol('NOPE:ETHUSDT')).toBeNull();
  });

  it('resolves every SourceId slug ASCII case-insensitively and preserves colons in the symbol', () => {
    for (const source of SOURCE_IDS) {
      const slug = SOURCE_SLUGS[source];
      expect(resolveSecuritySymbol(`${slug}:SYM`)).toEqual({ source, symbol: 'SYM' });
      expect(resolveSecuritySymbol(`${slug.toLowerCase()}:SYM`)).toEqual({ source, symbol: 'SYM' });
    }
    expect(resolveSecuritySymbol('DEXSCREENER:eth:0xabc')).toEqual({
      source: 'dex_screener',
      symbol: 'eth:0xabc',
    });
    expect(resolveSecuritySymbol('')).toBeNull();
    expect(resolveSecuritySymbol('BINANCE:')).toBeNull();
    expect(resolveSecuritySymbol(':ETHUSDT')).toBeNull();
  });
});

describe('securitySeriesLimit', () => {
  it('defaults to 500 without a span and clamps covering + 300 to 500..=1000 with a span', () => {
    expect(securitySeriesLimit(3_600, null)).toBe(DEFAULT_SECURITY_LIMIT);

    const spanOf = (bars: number, spacingMs = HOUR_MS): ChartSpan => ({
      startMs: 1_700_000_000_000,
      endMs: 1_700_000_000_000 + bars * spacingMs,
      spacingMs,
    });

    expect(securitySeriesLimit(3_600, spanOf(0))).toBe(MIN_SECURITY_LIMIT);
    expect(securitySeriesLimit(3_600, spanOf(100))).toBe(500);
    expect(securitySeriesLimit(3_600, spanOf(200))).toBe(500);
    expect(securitySeriesLimit(3_600, spanOf(201))).toBe(501);
    expect(securitySeriesLimit(3_600, spanOf(400))).toBe(700);
    expect(securitySeriesLimit(3_600, spanOf(700))).toBe(1_000);
    expect(securitySeriesLimit(3_600, spanOf(701))).toBe(MAX_SECURITY_LIMIT);
    expect(securitySeriesLimit(3_600, spanOf(5_000))).toBe(MAX_SECURITY_LIMIT);
  });
});

describe('createSecurityDataSource', () => {
  it('returns null without fetching when timeframe is null, malformed, or slug is unknown', async () => {
    let calls = 0;
    const fetcher: CandleFetcher = {
      async fetchLatest() {
        calls += 1;
        return [];
      },
      async fetchRange() {
        calls += 1;
        return [];
      },
    };
    const source = createSecurityDataSource(fetcher, { nowMs: () => 1_000 });

    expect(await source.candles(makeRequest({ timeframe: null, intervalSeconds: 30 }))).toBeNull();
    expect(
      await source.candles(makeRequest({ timeframe: 'not-a-tf' as never, intervalSeconds: 60 })),
    ).toBeNull();
    expect(await source.candles(makeRequest({ symbol: 'UNKNOWN:ETHUSDT' }))).toBeNull();
    expect(calls).toBe(0);
  });

  it('fetches latest candles with default 500 limit and bare symbol defaulting to binance', async () => {
    const seen: LatestCandlesRequest[] = [];
    const expected = makeCandles(3, 1_700_000_000_000, HOUR_MS);
    const fetcher: CandleFetcher = {
      async fetchLatest(req) {
        seen.push(req);
        return expected;
      },
    };
    const source = createSecurityDataSource(fetcher, { nowMs: () => 1_000 });

    const block = await source.candles(
      makeRequest({ symbol: 'ETHUSDT', intervalSeconds: 3_600, timeframe: '60m', span: null }),
    );
    expect(seen).toEqual([{ source: 'binance', symbol: 'ETHUSDT', timeframe: '1h', limit: 500 }]);
    expect(block).not.toBeNull();
    expect(fromBarBlock(block ?? new Float64Array())).toEqual(expected);
  });

  it('uses fetchLatest with clamped limit for same or coarser timeframe over a span', async () => {
    const latestCalls: LatestCandlesRequest[] = [];
    let rangeCalls = 0;
    const expected = makeCandles(2, 1_700_000_000_000, DAY_MS);
    const fetcher: CandleFetcher = {
      async fetchLatest(req) {
        latestCalls.push(req);
        return expected;
      },
      async fetchRange() {
        rangeCalls += 1;
        return expected;
      },
    };
    const source = createSecurityDataSource(fetcher, { nowMs: () => 5_000 });

    const span: ChartSpan = {
      startMs: 1_700_000_000_000,
      endMs: 1_700_000_000_000 + 450 * DAY_MS,
      spacingMs: HOUR_MS,
    };
    const block = await source.candles(
      makeRequest({
        symbol: 'COINBASE:BTC-USD',
        intervalSeconds: 86_400,
        timeframe: '1D',
        span,
      }),
    );

    expect(rangeCalls).toBe(0);
    expect(latestCalls).toEqual([
      { source: 'coinbase', symbol: 'BTC-USD', timeframe: '1D', limit: 750 },
    ]);
    expect(fromBarBlock(block ?? new Float64Array())).toEqual(expected);
  });

  it('fetches intrabars from INTRABAR_BASES and folds non-base targets with truncated=false', async () => {
    expect(INTRABAR_BASES).toEqual(['1D', '1h', '30m', '15m', '5m', '1m']);

    const rangeCalls: RangeCandlesRequest[] = [];
    const baseStart = Date.UTC(2024, 0, 1, 0, 0, 0);
    // 24 one-minute candles fold into two 12-minute candles (no truncation of first bucket).
    const oneMinCandles = makeCandles(24, baseStart, MINUTE_MS, 200);
    const fetcher: CandleFetcher = {
      async fetchLatest() {
        throw new Error('fetchLatest should not be called when intrabars succeed');
      },
      async fetchRange(req) {
        rangeCalls.push(req);
        return oneMinCandles;
      },
    };
    const source = createSecurityDataSource(fetcher, { nowMs: () => 10_000 });

    const span: ChartSpan = {
      startMs: baseStart,
      endMs: baseStart + 2 * HOUR_MS,
      spacingMs: HOUR_MS,
    };
    const block = await source.candles(
      makeRequest({
        symbol: 'BINANCE:ETHUSDT',
        intervalSeconds: 12 * 60,
        timeframe: '12m',
        span,
      }),
    );

    expect(rangeCalls).toEqual([
      {
        source: 'binance',
        symbol: 'ETHUSDT',
        timeframe: '1m',
        startMs: baseStart,
        endMs: span.endMs,
        limit: MAX_INTRABAR_CANDLES,
      },
    ]);
    const folded = fromBarBlock(block ?? new Float64Array());
    expect(folded).toHaveLength(2);
    expect(folded[0]?.openTime).toBe(baseStart);
    expect(folded[0]?.closeTime).toBe(baseStart + 12 * MINUTE_MS - 1);
    expect(folded[0]?.open).toBe(oneMinCandles[0]?.open);
    expect(folded[0]?.close).toBe(oneMinCandles[11]?.close);
    expect(folded[1]?.openTime).toBe(baseStart + 12 * MINUTE_MS);
  });

  it('caps intrabar range at 60,000 base candles and narrows startMs for recentBars', async () => {
    const rangeCalls: RangeCandlesRequest[] = [];
    const endMs = Date.UTC(2024, 6, 1, 0, 0, 0);
    // Span covers 100,000 one-minute candles, exceeding MAX_INTRABAR_CANDLES.
    const longSpan: ChartSpan = {
      startMs: endMs - 100_000 * MINUTE_MS,
      endMs,
      spacingMs: HOUR_MS,
    };
    const fetcher: CandleFetcher = {
      async fetchLatest() {
        return null;
      },
      async fetchRange(req) {
        rangeCalls.push(req);
        return makeCandles(2, req.startMs, MINUTE_MS);
      },
    };
    const source = createSecurityDataSource(fetcher, { nowMs: () => 1_000 });

    // Without recentBars: capped to endMs - 60_000 * 1m.
    await source.candles(
      makeRequest({ intervalSeconds: 60, timeframe: '1m', recentBars: 0, span: longSpan }),
    );
    expect(rangeCalls[0]?.startMs).toBe(endMs - MAX_INTRABAR_CANDLES * MINUTE_MS);
    expect(rangeCalls[0]?.limit).toBe(MAX_INTRABAR_CANDLES);

    // With recentBars = 10 on 1h chart: narrowed further to endMs - 10 * 1h.
    await source.candles(
      makeRequest({ intervalSeconds: 60, timeframe: '1m', recentBars: 10, span: longSpan }),
    );
    expect(rangeCalls[1]?.startMs).toBe(endMs - 10 * HOUR_MS);
  });

  /** A fetcher over `available` whose ranges answer the newest `limit`, `to` included or not. */
  function pagedFetcher(available: readonly Candle[], pageLimit: number, inclusive = false) {
    const calls: RangeCandlesRequest[] = [];
    const fetcher: CandleFetcher = {
      rangePageLimit: pageLimit,
      async fetchLatest() {
        return null;
      },
      async fetchRange(req) {
        calls.push(req);
        const inRange = available.filter(
          (c) =>
            c.openTime >= req.startMs &&
            (inclusive ? c.openTime <= req.endMs : c.openTime < req.endMs),
        );
        return inRange.slice(Math.max(0, inRange.length - Math.min(req.limit, pageLimit)));
      },
    };
    return { fetcher, calls };
  }

  const PAGED_SPAN: ChartSpan = { startMs: 0, endMs: 2_500 * MINUTE_MS, spacingMs: HOUR_MS };

  it('R5: pages an intrabar range within the fetcher’s page limit, oldest first, no repeats', async () => {
    const { fetcher, calls } = pagedFetcher(makeCandles(2_500, 0, MINUTE_MS), 1_000, true);
    const source = createSecurityDataSource(fetcher, { nowMs: () => 1_000 });
    const block = await source.candles(
      makeRequest({ intervalSeconds: 60, timeframe: '1m', span: PAGED_SPAN }),
    );
    const opens = fromBarBlock(block ?? new Float64Array()).map((c) => c.openTime / MINUTE_MS);
    expect(opens).toEqual(Array.from({ length: 2_500 }, (_, i) => i));
    expect(calls.map((call) => [call.endMs / MINUTE_MS, call.limit])).toEqual([
      [2_500, 1_000],
      [1_500, 1_000],
      // The route answers its `to` too: the repeated candle is left out.
      [501, 1_000],
    ]);
  });

  it('R5: stops paging at MAX_INTRABAR_CANDLES', async () => {
    const endMs = 70_000 * MINUTE_MS;
    const { fetcher, calls } = pagedFetcher(makeCandles(70_000, 0, MINUTE_MS), 25_000);
    const source = createSecurityDataSource(fetcher, { nowMs: () => 1_000 });
    const block = await source.candles(
      makeRequest({
        intervalSeconds: 60,
        timeframe: '1m',
        span: { startMs: 0, endMs, spacingMs: HOUR_MS },
      }),
    );
    expect(fromBarBlock(block ?? new Float64Array())).toHaveLength(MAX_INTRABAR_CANDLES);
    expect(calls.map((call) => call.limit)).toEqual([25_000, 25_000, 10_000]);
  });

  it('R5: a range cut short by a failed page is said, used and asked for again', async () => {
    const available = makeCandles(2_500, 0, MINUTE_MS);
    const { fetcher, calls } = pagedFetcher(available, 1_000);
    let fail = true;
    const failing: CandleFetcher = {
      ...fetcher,
      async fetchRange(req) {
        if (fail && calls.length >= 1) {
          calls.push(req);
          throw new Error('the route is down');
        }
        return fetcher.fetchRange?.(req) ?? null;
      },
    };
    const errors: unknown[] = [];
    const source = createSecurityDataSource(failing, {
      nowMs: () => 1_000,
      onError: (error) => errors.push(error),
    });
    const request = makeRequest({ intervalSeconds: 60, timeframe: '1m', span: PAGED_SPAN });
    const short = fromBarBlock((await source.candles(request)) ?? new Float64Array());
    expect(short.map((c) => c.openTime / MINUTE_MS)).toEqual(
      Array.from({ length: 1_000 }, (_, i) => 1_500 + i),
    );
    expect(errors.map((error) => (error as { kind?: string }).kind ?? 'thrown')).toEqual([
      'thrown',
      'incomplete_coverage',
    ]);
    expect(errors[1]).toMatchObject({ requestedFromMs: 0, coveredFromMs: 1_500 * MINUTE_MS });
    // Not kept: the next run asks again, and gets it all.
    fail = false;
    const whole = fromBarBlock((await source.candles(request)) ?? new Float64Array());
    expect(whole).toHaveLength(2_500);
  });

  it('falls back from intrabars to fetchLatest when fetchRange is omitted, empty, null, or throws', async () => {
    const span: ChartSpan = {
      startMs: 1_700_000_000_000,
      endMs: 1_700_000_000_000 + 20 * HOUR_MS,
      spacingMs: HOUR_MS,
    };
    const fallbackCandles = makeCandles(4, span.startMs, 5 * MINUTE_MS);
    const errors: unknown[] = [];

    for (const mode of ['omitted', 'null', 'empty', 'throws'] as const) {
      const latestCalls: LatestCandlesRequest[] = [];
      const fetcher: CandleFetcher = {
        async fetchLatest(req) {
          latestCalls.push(req);
          return fallbackCandles;
        },
        ...(mode === 'omitted'
          ? {}
          : {
              async fetchRange() {
                if (mode === 'null') return null;
                if (mode === 'empty') return [];
                throw new Error('range boom');
              },
            }),
      };
      const source = createSecurityDataSource(fetcher, {
        nowMs: () => 1_000,
        onError: (err) => errors.push(err),
      });
      const block = await source.candles(
        makeRequest({ intervalSeconds: 300, timeframe: '5m', span }),
      );
      expect(latestCalls, mode).toEqual([
        { source: 'binance', symbol: 'ETHUSDT', timeframe: '5m', limit: 540 },
      ]);
      expect(fromBarBlock(block ?? new Float64Array()), mode).toEqual(fallbackCandles);
    }

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
  });

  it('caches series for 30 s, isolates returned buffers, deduplicates in-flight calls, and does not cache errors', async () => {
    let clock = 100_000;
    let fetches = 0;
    const candlesA = makeCandles(2, 1_700_000_000_000, HOUR_MS, 100);
    const candlesB = makeCandles(2, 1_700_000_000_000, HOUR_MS, 200);
    let nextResult: readonly Candle[] | null | 'throw' = candlesA;

    const fetcher: CandleFetcher = {
      async fetchLatest() {
        fetches += 1;
        if (nextResult === 'throw') throw new Error('temporary failure');
        return nextResult;
      },
    };
    const reported: unknown[] = [];
    const source = createSecurityDataSource(fetcher, {
      nowMs: () => clock,
      onError: (err) => reported.push(err),
    });
    const req = makeRequest();

    // Concurrent calls share one fetch and return independent Float64Array copies.
    const [first, second] = await Promise.all([source.candles(req), source.candles(req)]);
    expect(fetches).toBe(1);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first).not.toBe(second);
    if (first !== null) first[2] = 999_999;

    // Still cached at 29,999 ms; mutating `first` did not corrupt the cache.
    clock += SECURITY_CACHE_TTL_MS - 1;
    const hit = await source.candles(req);
    expect(fetches).toBe(1);
    expect(fromBarBlock(hit ?? new Float64Array())).toEqual(candlesA);

    // Expired at exactly 30,000 ms -> re-fetches.
    clock += 1;
    nextResult = candlesB;
    const refreshed = await source.candles(req);
    expect(fetches).toBe(2);
    expect(fromBarBlock(refreshed ?? new Float64Array())).toEqual(candlesB);

    // Different span has a separate cache key.
    const withSpan = makeRequest({
      span: { startMs: 1_700_000_000_000, endMs: 1_700_010_000_000, spacingMs: HOUR_MS },
    });
    await source.candles(withSpan);
    expect(fetches).toBe(3);

    // clearCache forces a fresh fetch; errors are never cached.
    source.clearCache();
    nextResult = 'throw';
    expect(await source.candles(req)).toBeNull();
    expect(fetches).toBe(4);
    expect(reported).toHaveLength(1);

    nextResult = null;
    expect(await source.candles(req)).toBeNull();
    expect(fetches).toBe(5);

    nextResult = [];
    expect(await source.candles(req)).toBeNull();
    expect(fetches).toBe(6);
    // An empty (non-error) answer IS cached for 30 s, matching Rust `remember`.
    expect(await source.candles(req)).toBeNull();
    expect(fetches).toBe(6);
  });

  it('evicts expired and oldest entries when maxCacheEntries is reached', async () => {
    let clock = 1_000;
    let fetches = 0;
    const fetcher: CandleFetcher = {
      async fetchLatest(req) {
        fetches += 1;
        return makeCandles(1, 1_700_000_000_000, HOUR_MS, req.symbol.charCodeAt(0));
      },
    };
    const source = createSecurityDataSource(fetcher, {
      nowMs: () => clock,
      maxCacheEntries: 2,
    });

    await source.candles(makeRequest({ symbol: 'BINANCE:AAAUSDT' }));
    clock += 1;
    await source.candles(makeRequest({ symbol: 'BINANCE:BBBUSDT' }));
    clock += 1;
    await source.candles(makeRequest({ symbol: 'BINANCE:CCCUSDT' }));
    expect(fetches).toBe(3);

    // BBB and CCC remain cached; AAA was evicted.
    await source.candles(makeRequest({ symbol: 'BINANCE:BBBUSDT' }));
    await source.candles(makeRequest({ symbol: 'BINANCE:CCCUSDT' }));
    expect(fetches).toBe(3);

    await source.candles(makeRequest({ symbol: 'BINANCE:AAAUSDT' }));
    expect(fetches).toBe(4);
  });

  it('encodes candlesToBarBlock in BAR_FIELDS order', () => {
    const candles = makeCandles(3, 1_700_000_000_000, HOUR_MS);
    expect(fromBarBlock(candlesToBarBlock(candles))).toEqual(candles);
  });
});

describe('createSecurityDataSource + the engine', () => {
  const SYMBOL: SymbolInfo = {
    ticker: 'BTCUSDT',
    tickerId: 'BINANCE:BTCUSDT',
    currency: 'USD',
    kind: 'crypto',
    baseCurrency: null,
    chart: 'standard',
  };

  function spec(feed: string, source: string): InstanceSpec {
    return {
      feed,
      source,
      inputs: {},
      theme: CHART_THEME_DARK,
      alertMode: false,
      logs: false,
      styleOverrides: {},
      visibleRange: null,
    };
  }

  it('serves another symbol, a higher timeframe and intrabars to the engine', async () => {
    const chartBars = syntheticBars(48, { spacingMs: HOUR_MS });
    const firstOpen = chartBars[0]?.openTime ?? 0;
    const lastClose = chartBars.at(-1)?.closeTime ?? 0;

    const latestRequests: LatestCandlesRequest[] = [];
    const rangeRequests: RangeCandlesRequest[] = [];
    const fetcher: CandleFetcher = {
      async fetchLatest(req) {
        latestRequests.push(req);
        const spacingMs = req.timeframe === '1D' ? DAY_MS : HOUR_MS;
        return syntheticBars(80, { startMs: firstOpen - 20 * spacingMs, spacingMs });
      },
      async fetchRange(req) {
        rangeRequests.push(req);
        const spacingMs = req.timeframe === '5m' ? 5 * MINUTE_MS : MINUTE_MS;
        const count = Math.max(1, Math.floor((req.endMs - req.startMs) / spacingMs));
        return syntheticBars(count, { startMs: req.startMs, spacingMs });
      },
    };

    const security = createSecurityDataSource(fetcher, { nowMs: () => lastClose });
    const engine = createPineTsEngine({ security });
    await engine.createFeed('btc-1h', SYMBOL, toBarBlock(chartBars));

    const script = [
      '//@version=6',
      'indicator("Security Data Integration")',
      'ethDaily = request.security("ETHUSDT", "D", close)',
      'cbHourly = request.security("COINBASE:BTC-USD", "60", close)',
      'renkoTicker = ticker.renko("BINANCE:BTCUSDT", "ATR", 14)',
      'renkoClose = request.security(renkoTicker, "60", close)',
      'ltfArr = request.security_lower_tf("BINANCE:BTCUSDT", "5", close)',
      'ltfLast = array.size(ltfArr) > 0 ? array.get(ltfArr, array.size(ltfArr) - 1) : na',
      'plot(ethDaily, "ETH")',
      'plot(cbHourly, "CB")',
      'plot(renkoClose, "Renko")',
      'plot(ltfLast, "LTF")',
    ].join('\n');

    const created = await engine.createInstance('sec-int', spec('btc-1h', script));
    expect(created.kind).toBe('created');

    const run = await engine.run('sec-int', { nowMs: lastClose });
    expect(run.kind).toBe('output');
    if (run.kind !== 'output') return;
    expect(run.error).toBeNull();

    // PineTS drops the exchange a script names, so the chart's answers (docs/pine-ts.md §5): a
    // bare "ETHUSDT" on "D" and "COINBASE:BTC-USD" on "60" both reach Binance. The Renko ticker
    // of the chart's own symbol, at the chart's timeframe, is answered from the chart's bars; the
    // intrabars arrive as a range of 5-minute candles.
    const latestKeys = latestRequests.map((r): [SourceId, string, string] => [
      r.source,
      r.symbol,
      r.timeframe,
    ]);
    expect(latestKeys).toEqual([
      ['binance', 'ETHUSDT', '1D'],
      ['binance', 'BTC-USD', '1h'],
    ]);
    expect(rangeRequests.map((r) => [r.source, r.symbol, r.timeframe])).toEqual([
      ['binance', 'BTCUSDT', '5m'],
    ]);

    const store = new PineOutputStore();
    expect(store.apply(run.delta).kind).toBe('applied');
    expect(store.output?.plots).toHaveLength(4);
    for (const plot of store.output?.plots ?? []) {
      const finite = Array.from(plot.values).filter((v) => Number.isFinite(v));
      expect(finite.length, plot.title ?? undefined).toBeGreaterThan(0);
    }
  });
});

describe('the second charts review', () => {
  /** A fetcher of ETH's hourly candles that counts its calls, and a live feed the test drives. */
  function rig() {
    const clock = { now: 50 * HOUR_MS };
    let fetches = 0;
    const fetcher: CandleFetcher = {
      async fetchLatest() {
        fetches += 1;
        return makeCandles(20, 30 * HOUR_MS, HOUR_MS);
      },
      async fetchRange() {
        fetches += 1;
        return makeCandles(60, 0, MINUTE_MS);
      },
    };
    const subscribed: { market: string; timeframe: string; handlers: LiveBarHandlers }[] = [];
    let stopped = 0;
    const live: LiveBars = (market, timeframe, handlers) => {
      subscribed.push({ market: `${market.source}:${market.symbol}`, timeframe, handlers });
      return () => {
        stopped += 1;
      };
    };
    const source = createSecurityDataSource(fetcher, { nowMs: () => clock.now, live });
    return { clock, source, subscribed, fetches: () => fetches, stopped: () => stopped };
  }

  it('R15: another market’s series follows its live bars while a script reads it, not 30 s stale', async () => {
    const page = rig();
    const first = await page.source.candles(makeRequest());
    expect(page.subscribed.map(({ market, timeframe }) => [market, timeframe])).toEqual([
      ['binance:ETHUSDT', '1h'],
    ]);
    const forming = { ...makeCandles(1, 49 * HOUR_MS, HOUR_MS)[0], close: 999 } as Candle;
    page.subscribed[0]?.handlers.bar(forming);
    page.clock.now += SECURITY_CACHE_TTL_MS * 3;
    const later = await page.source.candles(makeRequest());
    expect(page.fetches()).toBe(1);
    // The same bars, its newest moved: what a tick brings forward at the tail.
    expect(later?.slice(0, -7)).toEqual(first?.slice(0, -7));
    expect(fromBarBlock(later ?? new Float64Array()).at(-1)?.close).toBe(999);
    // The next hour opens after it.
    page.subscribed[0]?.handlers.bar({
      ...forming,
      openTime: 50 * HOUR_MS,
      closeTime: 51 * HOUR_MS - 1,
    });
    expect(
      fromBarBlock((await page.source.candles(makeRequest())) ?? new Float64Array()),
    ).toHaveLength(21);
  });

  it('R15: a series nobody reads stops following, and one whose bars were missed is fetched again', async () => {
    const page = rig();
    await page.source.candles(makeRequest());
    page.subscribed[0]?.handlers.reset();
    await page.source.candles(makeRequest());
    expect(page.fetches()).toBe(2);
    expect(page.subscribed).toHaveLength(2);
    page.clock.now += LIVE_SECURITY_IDLE_MS;
    await page.source.candles(makeRequest({ symbol: 'BINANCE:SOLUSDT' }));
    expect(page.stopped()).toBe(2);
    page.source.clearCache();
    expect(page.stopped()).toBe(3);
  });

  it('R15: a series read keeps following; an old bar, or an intrabar range, changes nothing', async () => {
    const page = rig();
    const first = await page.source.candles(makeRequest());
    // Read again within the idle time, it is kept past the time since it first followed.
    page.clock.now += LIVE_SECURITY_IDLE_MS - 1;
    await page.source.candles(makeRequest());
    page.clock.now += 2;
    await page.source.candles(makeRequest({ symbol: 'BINANCE:SOLUSDT' }));
    expect(page.stopped()).toBe(0);
    // A bar older than the newest is no news.
    page.subscribed[0]?.handlers.bar({
      ...makeCandles(1, 40 * HOUR_MS, HOUR_MS)[0],
      close: 1,
    } as Candle);
    expect(await page.source.candles(makeRequest())).toEqual(first);
    // An intrabar range is the bars inside the chart's: it does not follow.
    const following = page.subscribed.length;
    await page.source.candles(
      makeRequest({
        intervalSeconds: 60,
        timeframe: '1m',
        span: { startMs: 0, endMs: 60 * MINUTE_MS, spacingMs: HOUR_MS },
      }),
    );
    expect(page.subscribed).toHaveLength(following);
  });
});
