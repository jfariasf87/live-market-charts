import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { SecurityDataSource, SecurityRequest, SymbolInfo } from '@md/protocol/pine';
import { CORPUS_START_MS, syntheticBars, toBarBlock } from '@md/testkit/candles';
import { PineTS } from 'pinets';
import { describe, expect, it } from 'vitest';
import { FeedStore } from './feeds.ts';
import { buildSymbolInfo, createChartProvider } from './provider.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const CRYPTO_SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BYBIT:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: 'BTC',
  chart: 'standard',
};

const STOCK_SYMBOL: SymbolInfo = {
  ticker: 'AAPL',
  tickerId: 'ALPACA:AAPL',
  currency: 'USD',
  kind: 'stock',
  baseCurrency: null,
  chart: 'heikin_ashi',
};

function makeBars(count: number, startMs = CORPUS_START_MS, spacingMs = HOUR_MS): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    openTime: startMs + i * spacingMs,
    closeTime: startMs + (i + 1) * spacingMs - 1,
    open: 100 + i,
    high: 105 + i,
    low: 95 + i,
    close: 101 + i,
    volume: 1_000 + i,
  }));
}

describe('buildSymbolInfo (§4.j ISymbolInfo table)', () => {
  it('maps every crypto SymbolInfo field and secondary bare symbols accurately', () => {
    const chartInfo = buildSymbolInfo(CRYPTO_SYMBOL, 'BYBIT:BTCUSDT');
    expect(chartInfo.ticker).toBe('BTCUSDT');
    expect(chartInfo.root).toBe('BTCUSDT');
    expect(chartInfo.description).toBe('BTCUSDT');
    expect(chartInfo.tickerid).toBe('BYBIT:BTCUSDT');
    expect(chartInfo.main_tickerid).toBe('BYBIT:BTCUSDT');
    expect(chartInfo.prefix).toBe('BYBIT');
    expect(chartInfo.type).toBe('crypto');
    expect(chartInfo.currency).toBe('USD');
    expect(chartInfo.basecurrency).toBe('BTC');
    expect(chartInfo.timezone).toBe('Etc/UTC');
    expect(chartInfo.session).toBe('24x7');
    expect(chartInfo.mintick).toBe(0.01);
    expect(chartInfo.pricescale).toBe(100);
    expect(chartInfo.minmove).toBe(1);
    expect(chartInfo.pointvalue).toBe(1);
    expect(chartInfo.mincontract).toBe(0);
    // Every unspecified string field is '' and every unspecified numeric field is NaN.
    expect(chartInfo.current_contract).toBe('');
    expect(chartInfo.isin).toBe('');
    expect(chartInfo.country).toBe('');
    expect(chartInfo.industry).toBe('');
    expect(chartInfo.sector).toBe('');
    expect(chartInfo.volumetype).toBe('');
    expect(Number.isNaN(chartInfo.employees)).toBe(true);
    expect(Number.isNaN(chartInfo.shareholders)).toBe(true);
    expect(Number.isNaN(chartInfo.expiration_date)).toBe(true);
    expect(Number.isNaN(chartInfo.target_price_average)).toBe(true);

    // Bare secondary symbol S resolves against the chart's prefix while keeping main_tickerid.
    const secondaryInfo = buildSymbolInfo(CRYPTO_SYMBOL, 'ETHUSDT');
    expect(secondaryInfo.ticker).toBe('ETHUSDT');
    expect(secondaryInfo.root).toBe('ETHUSDT');
    expect(secondaryInfo.description).toBe('ETHUSDT');
    expect(secondaryInfo.tickerid).toBe('BYBIT:ETHUSDT');
    expect(secondaryInfo.main_tickerid).toBe('BYBIT:BTCUSDT');
    expect(secondaryInfo.prefix).toBe('BYBIT');
  });

  it('maps stock timezone/session and never appends chart-kind modifiers to tickerid', () => {
    const info = buildSymbolInfo(STOCK_SYMBOL, 'ALPACA:AAPL');
    expect(info.type).toBe('stock');
    expect(info.timezone).toBe('America/New_York');
    expect(info.session).toBe('0930-1600');
    expect(info.basecurrency).toBe('');
    expect(info.tickerid).toBe('ALPACA:AAPL');
    expect(info.main_tickerid).toBe('ALPACA:AAPL');
  });
});

describe('createChartProvider', () => {
  it('filters chart bars by sDate, eDate, limit and reflects live splices at call time', async () => {
    const store = new FeedStore();
    const bars = makeBars(6);
    store.create('btc', CRYPTO_SYMBOL, toBarBlock(bars));
    const entry = store.get('btc');
    if (!entry.ok) throw new Error('expected feed');

    const provider = createChartProvider({
      feed: entry.value,
      nowMs: (bars[5]?.closeTime ?? 0) + 1,
    });
    provider.configure({});
    expect(provider.timeframe).toBe('60');

    const slice = await provider.getMarketData(
      'BYBIT:BTCUSDT',
      '60',
      2,
      CORPUS_START_MS + HOUR_MS,
      CORPUS_START_MS + 4 * HOUR_MS,
    );
    expect(slice.map((k) => k.openTime)).toEqual([
      CORPUS_START_MS + 3 * HOUR_MS,
      CORPUS_START_MS + 4 * HOUR_MS,
    ]);

    // Splice the feed after provider creation -> immediately visible on next call.
    const updatedLast: Candle = { ...(bars[5] as Candle), close: 777 };
    store.splice('btc', 5, toBarBlock([updatedLast]));
    const latest = await provider.getMarketData('BYBIT:BTCUSDT', '60', 1);
    expect(latest[0]?.close).toBe(777);
  });

  it('hides an unclosed forming bar for strategies with calcOnEveryTick: false', async () => {
    const store = new FeedStore();
    const bars = makeBars(4);
    const bar3 = bars[3] as Candle;
    const unconfirmedLast: Candle = { ...bar3, closeTime: UNCONFIRMED_CLOSE_TIME };
    store.create('strat', CRYPTO_SYMBOL, toBarBlock([...bars.slice(0, 3), unconfirmedLast]));
    const entry = store.get('strat');
    if (!entry.ok) throw new Error('expected feed');

    let clock = bar3.openTime + 1_000;
    const provider = createChartProvider({
      feed: entry.value,
      nowMs: () => clock,
      calcOnEveryTick: false,
    });

    // Forming bar with UNCONFIRMED_CLOSE_TIME is hidden.
    expect((await provider.getMarketData('BYBIT:BTCUSDT', '60')).length).toBe(3);

    // Finite closeTime > nowMs is also hidden.
    store.splice('strat', 3, toBarBlock([bar3]));
    expect((await provider.getMarketData('BYBIT:BTCUSDT', '60')).length).toBe(3);

    // Once nowMs reaches bar3.closeTime, the closed bar becomes visible.
    clock = bar3.closeTime;
    expect((await provider.getMarketData('BYBIT:BTCUSDT', '60')).length).toBe(4);
  });

  it('returns [] for secondary requests when no secondary provider is given', async () => {
    const store = new FeedStore();
    store.create('btc', CRYPTO_SYMBOL, toBarBlock(makeBars(3)));
    const entry = store.get('btc');
    if (!entry.ok) throw new Error('expected feed');

    const provider = createChartProvider({ feed: entry.value, nowMs: Date.UTC(2030, 0, 1) });
    expect(await provider.getMarketData('ETHUSDT', '1D')).toEqual([]);
    expect(await provider.getMarketData('BYBIT:ETHUSDT', '1D')).toEqual([]);
    // The chart's own market at another timeframe is its feed's, folded (R15).
    expect(await provider.getMarketData('BYBIT:BTCUSDT', '1D')).not.toEqual([]);
  });
});

interface PlotPoint {
  value: unknown;
}

function plotValues(
  ctx: { plots?: Record<string, { data?: PlotPoint[] }> },
  key: string,
): unknown[] {
  return ctx.plots?.[key]?.data?.map((d) => d.value) ?? [];
}

describe('createChartProvider end-to-end with real PineTS', () => {
  it('feeds bars to a Pine script and reflects spliced bars on the next run', async () => {
    const store = new FeedStore();
    const bars = syntheticBars(12, { spacingMs: HOUR_MS });
    store.create('e2e', CRYPTO_SYMBOL, toBarBlock(bars));
    const entry = store.get('e2e');
    if (!entry.ok) throw new Error('expected feed');

    const script = ['//@version=6', 'indicator("Close Echo")', 'plot(close, "C")'].join('\n');

    const lastCloseTime = bars[bars.length - 1]?.closeTime ?? 0;
    const provider = createChartProvider({ feed: entry.value, nowMs: lastCloseTime });
    const pine = new PineTS(provider, CRYPTO_SYMBOL.tickerId, provider.timeframe);
    const ctx1 = await pine.run(script);
    const plotted1 = plotValues(ctx1, 'C');
    expect(plotted1).toEqual(bars.map((b) => b.close));

    // Splice a modified last bar and a new appended bar, then re-run on the same feed.
    const last = bars[bars.length - 1] as Candle;
    const splicedTail: Candle[] = [
      { ...last, close: 1_234.5 },
      {
        openTime: last.openTime + HOUR_MS,
        closeTime: last.openTime + 2 * HOUR_MS - 1,
        open: 1_234.5,
        high: 1_250,
        low: 1_230,
        close: 1_245.25,
        volume: 500,
      },
    ];
    expect(store.splice('e2e', bars.length - 1, toBarBlock(splicedTail)).ok).toBe(true);

    const provider2 = createChartProvider({
      feed: entry.value,
      nowMs: splicedTail[1]?.closeTime ?? 0,
    });
    const pine2 = new PineTS(provider2, CRYPTO_SYMBOL.tickerId, provider2.timeframe);
    const ctx2 = await pine2.run(script);
    const plotted2 = plotValues(ctx2, 'C');
    expect(plotted2).toHaveLength(bars.length + 1);
    expect(plotted2[bars.length - 1]).toBe(1_234.5);
    expect(plotted2[bars.length]).toBe(1_245.25);

    // updateTail on the same provider reads spliced bars at call time.
    const tickBar: Candle = {
      ...(splicedTail[1] as Candle),
      close: 1_299.75,
      closeTime: UNCONFIRMED_CLOSE_TIME,
    };
    expect(store.splice('e2e', bars.length, toBarBlock([tickBar])).ok).toBe(true);
    const updated = await pine2.updateTail(ctx2);
    expect(updated).toBe(true);
    expect(ctx2.marketData[bars.length]?.close).toBe(1_299.75);
  });

  it('hides the forming bar from a real PineTS strategy run when calcOnEveryTick is false', async () => {
    const store = new FeedStore();
    const closed = makeBars(6);
    const forming: Candle = {
      openTime: (closed[5]?.openTime ?? 0) + HOUR_MS,
      closeTime: UNCONFIRMED_CLOSE_TIME,
      open: 200,
      high: 210,
      low: 195,
      close: 205,
      volume: 100,
    };
    store.create('strat-e2e', CRYPTO_SYMBOL, toBarBlock([...closed, forming]));
    const entry = store.get('strat-e2e');
    if (!entry.ok) throw new Error('expected feed');

    const script = [
      '//@version=6',
      'strategy("Closed Only", calc_on_every_tick = false)',
      'plot(close, "C")',
    ].join('\n');

    const provider = createChartProvider({
      feed: entry.value,
      nowMs: forming.openTime + 1_000,
      calcOnEveryTick: false,
    });
    const pine = new PineTS(provider, CRYPTO_SYMBOL.tickerId, provider.timeframe);
    const ctx = await pine.run(script);
    const plotted = plotValues(ctx, 'C');
    expect(plotted).toEqual(closed.map((b) => b.close));
  });

  it('serves request.security on another symbol and higher timeframe through SecurityDataSource', async () => {
    const store = new FeedStore();
    const startMs = Date.UTC(2024, 0, 1, 0, 0, 0);
    // 48 hourly chart bars spanning 2 full days.
    const chartBars = makeBars(48, startMs, HOUR_MS);
    store.create('sec-e2e', CRYPTO_SYMBOL, toBarBlock(chartBars));
    const entry = store.get('sec-e2e');
    if (!entry.ok) throw new Error('expected feed');

    // Daily ETHUSDT bars covering a week before startMs through the chart range.
    const ethDaily: Candle[] = Array.from({ length: 10 }, (_, i) => {
      const openTime = startMs - 7 * DAY_MS + i * DAY_MS;
      return {
        openTime,
        closeTime: openTime + DAY_MS - 1,
        open: 2_000 + i * 10,
        high: 2_050 + i * 10,
        low: 1_950 + i * 10,
        close: 2_000 + i * 100,
        volume: 500,
      };
    });

    const recordedRequests: SecurityRequest[] = [];
    const securitySource: SecurityDataSource = {
      async candles(req) {
        recordedRequests.push(req);
        return toBarBlock(ethDaily);
      },
    };

    const provider = createChartProvider({
      feed: entry.value,
      nowMs: (chartBars[47]?.closeTime ?? 0) + 1,
      secondary: securitySource,
    });

    const script = [
      '//@version=6',
      'indicator("HTF Security")',
      'ethDaily = request.security("ETHUSDT", "D", close)',
      'plot(ethDaily, "ETH")',
    ].join('\n');

    const pine = new PineTS(provider, CRYPTO_SYMBOL.tickerId, provider.timeframe);
    const ctx = await pine.run(script);

    expect(recordedRequests.length).toBeGreaterThanOrEqual(1);
    const firstReq = recordedRequests[0];
    expect(firstReq).toEqual({
      symbol: 'BYBIT:ETHUSDT',
      intervalSeconds: 86_400,
      timeframe: '1D',
      recentBars: 0,
      span: {
        startMs: chartBars[0]?.openTime,
        endMs: chartBars[47]?.closeTime,
        spacingMs: HOUR_MS,
      },
    });

    const values = plotValues(ctx, 'ETH').filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v),
    );
    expect(values.length).toBeGreaterThan(0);
    // Every finite value comes from the fake SecurityDataSource's ETH daily closes.
    const validCloses = new Set(ethDaily.map((c) => c.close));
    for (const v of values) {
      expect(validCloses.has(v)).toBe(true);
    }
  });
});
