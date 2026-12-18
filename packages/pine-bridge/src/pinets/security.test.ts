import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import {
  type SecurityDataSource,
  type SecurityRequest,
  SecurityRequest as SecurityRequestSchema,
} from '@md/protocol/pine';
import { fromBarBlock, toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { FeedStore } from './feeds.ts';
import { createChartProvider } from './provider.ts';
import {
  changedAtTail,
  chartSpanOf,
  createSecondaryProvider,
  exchangePrefixOf,
  filterKlines,
  newSecondaryWatch,
  ownMarketBars,
  qualifySecondarySymbol,
  recheckSecondaries,
  watchedSource,
} from './security.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const START_MS = 1_700_000_000_000;

function makeCandles(count: number, startMs = START_MS, spacingMs = DAY_MS): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    openTime: startMs + i * spacingMs,
    closeTime: startMs + (i + 1) * spacingMs - 1,
    open: 200 + i,
    high: 210 + i,
    low: 190 + i,
    close: 205 + i,
    volume: 100 + i,
  }));
}

describe('exchangePrefixOf and qualifySecondarySymbol', () => {
  it('qualifies bare symbols against the chart exchange and preserves known prefixes', () => {
    expect(exchangePrefixOf('BYBIT:BTCUSDT')).toBe('BYBIT');
    expect(exchangePrefixOf('BTCUSDT')).toBe('');

    expect(qualifySecondarySymbol('ETHUSDT', 'BYBIT')).toBe('BYBIT:ETHUSDT');
    expect(qualifySecondarySymbol('BTC-USD', 'COINBASE')).toBe('COINBASE:BTC-USD');
    // Pool symbols with a non-provider colon prefix still get qualified by the chart exchange.
    expect(qualifySecondarySymbol('eth:0xabc', 'DEXSCREENER')).toBe('DEXSCREENER:eth:0xabc');
    // Already-qualified symbols with a known provider slug are not double-prefixed.
    expect(qualifySecondarySymbol('COINBASE:ETH-USD', 'BYBIT')).toBe('COINBASE:ETH-USD');
  });
});

describe('chartSpanOf', () => {
  it('computes startMs, endMs (open + bar length when forming), and spacingMs', () => {
    expect(chartSpanOf([], null)).toBeNull();

    const closed = makeCandles(3, START_MS, HOUR_MS);
    expect(chartSpanOf(closed, null)).toEqual({
      startMs: START_MS,
      endMs: START_MS + 3 * HOUR_MS - 1,
      spacingMs: HOUR_MS,
    });

    // Forming last bar with UNCONFIRMED_CLOSE_TIME uses openTime + spacingMs for endMs.
    const forming = [
      closed[0] as Candle,
      {
        openTime: START_MS + HOUR_MS,
        closeTime: UNCONFIRMED_CLOSE_TIME,
        open: 1,
        high: 2,
        low: 1,
        close: 2,
        volume: 1,
      },
    ];
    expect(chartSpanOf(forming, null)).toEqual({
      startMs: START_MS,
      endMs: START_MS + 2 * HOUR_MS,
      spacingMs: HOUR_MS,
    });

    // Explicit barSeconds overrides inferred spacing.
    expect(chartSpanOf(forming, 7_200)).toEqual({
      startMs: START_MS,
      endMs: START_MS + HOUR_MS + 7_200_000,
      spacingMs: 7_200_000,
    });
  });
});

describe('filterKlines', () => {
  it('filters inclusively by sDate/eDate and keeps the newest limit bars', () => {
    const klines = makeCandles(6, START_MS, HOUR_MS).map((c) => ({
      ...c,
      quoteAssetVolume: 0,
      numberOfTrades: 0,
      takerBuyBaseAssetVolume: 0,
      takerBuyQuoteAssetVolume: 0,
      ignore: 0,
    }));

    const ranged = filterKlines(klines, undefined, START_MS + HOUR_MS, START_MS + 4 * HOUR_MS);
    expect(ranged.map((k) => k.openTime)).toEqual([
      START_MS + HOUR_MS,
      START_MS + 2 * HOUR_MS,
      START_MS + 3 * HOUR_MS,
      START_MS + 4 * HOUR_MS,
    ]);

    const limited = filterKlines(klines, 2, START_MS + HOUR_MS, START_MS + 4 * HOUR_MS);
    expect(limited.map((k) => k.openTime)).toEqual([
      START_MS + 3 * HOUR_MS,
      START_MS + 4 * HOUR_MS,
    ]);

    // Non-positive limit imposes no cap.
    expect(filterKlines(klines, 0)).toHaveLength(6);
  });
});

describe('createSecondaryProvider', () => {
  it('builds a schema-valid SecurityRequest, decodes bars, and applies sDate/eDate/limit', async () => {
    const seen: SecurityRequest[] = [];
    const candles = makeCandles(5, START_MS, DAY_MS);
    const span = { startMs: START_MS, endMs: START_MS + 5 * DAY_MS, spacingMs: HOUR_MS };

    const source: SecurityDataSource = {
      async candles(req) {
        seen.push(req);
        return toBarBlock(candles);
      },
    };

    const provider = createSecondaryProvider({
      source,
      exchange: 'BYBIT',
      chartSpan: () => span,
    });

    const result = await provider('ETHUSDT', 'D', 2, START_MS + DAY_MS, START_MS + 3 * DAY_MS);

    expect(seen).toHaveLength(1);
    const req = seen[0];
    expect(req).toEqual({
      symbol: 'BYBIT:ETHUSDT',
      intervalSeconds: 86_400,
      timeframe: '1D',
      recentBars: 2,
      span,
    });
    expect(SecurityRequestSchema.safeParse(req).success).toBe(true);

    expect(result.map((k) => k.openTime)).toEqual([START_MS + 2 * DAY_MS, START_MS + 3 * DAY_MS]);
    expect(result[0]?.close).toBe(candles[2]?.close);
  });

  it('sets recentBars to 0 when limit is absent or non-positive', async () => {
    const seen: SecurityRequest[] = [];
    const source: SecurityDataSource = {
      async candles(req) {
        seen.push(req);
        return null;
      },
    };
    const provider = createSecondaryProvider({
      source,
      exchange: 'BINANCE',
      chartSpan: () => null,
    });

    expect(await provider('ETHUSDT', '60')).toEqual([]);
    expect(await provider('ETHUSDT', '60', 0)).toEqual([]);
    expect(await provider('ETHUSDT', '60', -5)).toEqual([]);
    expect(seen.map((r) => r.recentBars)).toEqual([0, 0, 0]);
  });

  it('returns [] without calling the source for unsupported or malformed timeframes and empty symbols', async () => {
    let calls = 0;
    const source: SecurityDataSource = {
      async candles() {
        calls += 1;
        return toBarBlock(makeCandles(2));
      },
    };
    const provider = createSecondaryProvider({
      source,
      exchange: 'BINANCE',
      chartSpan: () => null,
    });

    expect(await provider('ETHUSDT', '30S')).toEqual([]);
    expect(await provider('ETHUSDT', '90S')).toEqual([]);
    expect(await provider('ETHUSDT', '13M')).toEqual([]);
    expect(await provider('ETHUSDT', 'bogus')).toEqual([]);
    expect(await provider('   ', '1D')).toEqual([]);
    expect(calls).toBe(0);
  });

  it('returns [] and calls onError when the data source throws or returns a malformed bar block', async () => {
    const errors: Array<{ error: unknown; request: SecurityRequest }> = [];
    const boom = new Error('upstream timeout');
    const throwingSource: SecurityDataSource = {
      async candles() {
        throw boom;
      },
    };

    const provider = createSecondaryProvider({
      source: throwingSource,
      exchange: 'KRAKEN',
      chartSpan: () => null,
      onError: (error, request) => errors.push({ error, request }),
    });

    expect(await provider('ETHUSD', '240')).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.error).toBe(boom);
    expect(errors[0]?.request.symbol).toBe('KRAKEN:ETHUSD');
    expect(errors[0]?.request.timeframe).toBe('4h');

    // Malformed bar block from host also reports via onError and returns [].
    const badBlockErrors: unknown[] = [];
    const badSource: SecurityDataSource = {
      async candles() {
        return new Float64Array([1, 2, 3]);
      },
    };
    const badProvider = createSecondaryProvider({
      source: badSource,
      exchange: 'BINANCE',
      chartSpan: () => null,
      onError: (error) => badBlockErrors.push(error),
    });

    expect(await badProvider('ETHUSDT', '1D')).toEqual([]);
    expect(badBlockErrors).toHaveLength(1);
    expect((badBlockErrors[0] as { kind: string }).kind).toBe('bad_bars');
  });
});

describe('the watch over what a run was answered (the chart accuracy review R2)', () => {
  const request = (symbol: string) => ({
    symbol,
    intervalSeconds: 3_600,
    timeframe: '1h' as const,
    recentBars: 0,
    span: null,
  });

  it('R2: a tick answered as its full run was is no change; anything else is', async () => {
    let answers: Record<string, Float64Array | null> = {
      'BINANCE:ETHUSDT': toBarBlock(makeCandles(2)),
      'BINANCE:SOLUSDT': null,
    };
    const watch = newSecondaryWatch();
    const source = watchedSource(
      { candles: async (asked) => answers[asked.symbol]?.slice() ?? null },
      watch,
    );
    await source.candles(request('BINANCE:ETHUSDT'));
    await source.candles(request('BINANCE:SOLUSDT'));
    expect(watch.changed).toBe(false);

    const tick = async (symbol: string): Promise<boolean> => {
      watch.comparing = true;
      watch.changed = false;
      await source.candles(request(symbol));
      watch.comparing = false;
      return watch.changed;
    };
    expect(await tick('BINANCE:ETHUSDT')).toBe(false);
    expect(await tick('BINANCE:SOLUSDT')).toBe(false);
    // A series the full run never asked for.
    expect(await tick('BINANCE:XRPUSDT')).toBe(true);
    answers = { ...answers, 'BINANCE:SOLUSDT': toBarBlock(makeCandles(1)) };
    expect(await tick('BINANCE:SOLUSDT')).toBe(true);
    answers = { ...answers, 'BINANCE:ETHUSDT': toBarBlock(makeCandles(3)) };
    expect(await tick('BINANCE:ETHUSDT')).toBe(true);
    // What a tick is answered is not recorded: the full run's answer still counts.
    answers = { ...answers, 'BINANCE:ETHUSDT': toBarBlock(makeCandles(2)) };
    expect(await tick('BINANCE:ETHUSDT')).toBe(false);
  });
});

describe('the second charts review', () => {
  const request = (symbol: string) => ({
    symbol,
    intervalSeconds: 3_600,
    timeframe: '1h' as const,
    recentBars: 0,
    span: null,
  });
  const SYMBOL = {
    ticker: 'BTCUSDT',
    tickerId: 'BINANCE:BTCUSDT',
    currency: 'USD',
    kind: 'crypto' as const,
    baseCurrency: 'BTC',
    chart: 'standard' as const,
  };
  /** A feed of `count` hourly bars from midnight UTC, closes 100, 101, … */
  function feed(count: number, chart: 'standard' | 'heikin_ashi' = 'standard', from = 0) {
    const store = new FeedStore();
    const bars = Array.from({ length: count }, (_, i) => ({
      openTime: START_MS - (START_MS % DAY_MS) + (from + i) * HOUR_MS,
      closeTime: START_MS - (START_MS % DAY_MS) + (from + i + 1) * HOUR_MS - 1,
      open: 100 + i,
      high: 100 + i,
      low: 100 + i,
      close: 100 + i,
      volume: 1,
    }));
    store.create('chart', { ...SYMBOL, chart }, toBarBlock(bars));
    const entry = store.get('chart');
    if (!entry.ok) throw new Error('expected a feed');
    return entry.value;
  }

  it('R15: the chart’s own market at a coarser timeframe is its feed folded, and nothing else is', () => {
    const own = ownMarketBars(feed(10), 'BTCUSDT', '240');
    expect(own === null ? null : fromBarBlock(own).map((bar) => [bar.open, bar.close])).toEqual([
      [100, 103],
      [104, 107],
      [108, 109],
    ]);
    // A feed that starts inside a bucket leaves that bucket out.
    const late = ownMarketBars(feed(10, 'standard', 2), 'BINANCE:BTCUSDT', '240');
    expect(late === null ? null : fromBarBlock(late).map((bar) => bar.open)).toEqual([102, 106]);
    // Another market, a timeframe the hours do not nest in, a finer one, the chart's own, and a
    // chart drawn from bars it builds.
    expect(ownMarketBars(feed(10), 'BINANCE:ETHUSDT', '240')).toBeNull();
    expect(ownMarketBars(feed(10), 'BYBIT:BTCUSDT', '240')).toBeNull();
    expect(ownMarketBars(feed(10), 'BTCUSDT', '90')).toBeNull();
    expect(ownMarketBars(feed(10), 'BTCUSDT', '15')).toBeNull();
    expect(ownMarketBars(feed(10), 'BTCUSDT', '60')).toBeNull();
    expect(ownMarketBars(feed(10, 'heikin_ashi'), 'BTCUSDT', '240')).toBeNull();
  });

  it('R15: a tick’s secondary data is the same, changed at its tail, or changed', async () => {
    const block = (closes: number[]) =>
      toBarBlock(
        closes.map((close, i) => ({ ...makeCandles(1, i * HOUR_MS, HOUR_MS)[0], close }) as Candle),
      );
    expect(changedAtTail(block([1, 2, 3]), block([1, 2, 4]))).toBe(true);
    expect(changedAtTail(block([1, 2, 3]), block([1, 2, 3, 4]))).toBe(true);
    expect(changedAtTail(block([1, 2, 3]), block([1, 5, 3]))).toBe(false);
    expect(changedAtTail(block([1, 2, 3]), block([1, 2]))).toBe(false);
    expect(changedAtTail(null, block([1]))).toBe(false);

    let answer: Float64Array | null = block([1, 2, 3]);
    let fails = false;
    const source: SecurityDataSource = {
      async candles() {
        if (fails) throw new Error('down');
        return answer?.slice() ?? null;
      },
    };
    const watch = newSecondaryWatch();
    await watchedSource(source, watch).candles(request('BINANCE:ETHUSDT'));
    const chart = feed(10);
    const recheck = (whole = false) => recheckSecondaries(watch, source, chart, whole);
    expect(await recheck()).toBe('same');
    answer = block([1, 2, 4]);
    expect(await recheck()).toBe('tail');
    // What the recheck took in is what the next one compares with.
    expect(await recheck()).toBe('same');
    answer = block([1, 2, 4, 5]);
    expect(await recheck(true)).toBe('changed');
    answer = block([1, 9, 4, 5]);
    expect(await recheck()).toBe('changed');
    fails = true;
    expect(await recheck()).toBe('changed');
    expect(await recheckSecondaries(watch, undefined, chart, false)).toBe('changed');
  });

  it('R15: the source’s bars come before the folded ones, none over them', async () => {
    const midnight = START_MS - (START_MS % DAY_MS);
    // The source cuts its 4h bars two hours off the fold's: the one across midnight is left out.
    const source: SecurityDataSource = {
      async candles() {
        return toBarBlock(
          Array.from(
            { length: 6 },
            (_, i) =>
              ({
                ...makeCandles(1, midnight - (6 - i) * 4 * HOUR_MS + 2 * HOUR_MS, 4 * HOUR_MS)[0],
                close: 1,
              }) as Candle,
          ),
        );
      },
    };
    const provider = createChartProvider({ feed: feed(10), nowMs: START_MS, secondary: source });
    const bars = await provider.getMarketData('BTCUSDT', '240');
    expect(bars.map((bar) => (bar.openTime - midnight) / HOUR_MS)).toEqual([
      -22, -18, -14, -10, -6, 0, 4, 8,
    ]);
    expect(bars.map((bar) => bar.close)).toEqual([1, 1, 1, 1, 1, 103, 107, 109]);
  });

  it('R15: the chart’s own market folded is rechecked against the feed it comes from', async () => {
    const watch = newSecondaryWatch();
    const before = feed(10);
    const provider = createChartProvider({ feed: before, nowMs: START_MS, watch });
    await provider.getMarketData('BTCUSDT', '240');
    expect(await recheckSecondaries(watch, undefined, before, false)).toBe('same');
    expect(await recheckSecondaries(watch, undefined, feed(11), false)).toBe('tail');
    expect(await recheckSecondaries(watch, undefined, feed(11, 'standard', 4), false)).toBe(
      'changed',
    );
  });
});
