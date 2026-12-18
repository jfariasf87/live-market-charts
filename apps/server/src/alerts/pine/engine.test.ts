// The server's Pine engine: `request.security` candles from the candle service on the alerts lane,
// and `import`ed libraries from the saved scripts, over the real PineTS adapter in the engine's
// child process: the candle service and the scripts stay in this process and answer the child
// over IPC.

import { candlesToBarBlock } from '@md/pine-bridge/data';
import type { Candle, MarketRef } from '@md/protocol/base';
import type { CandlesPage, CandlesQuery } from '@md/protocol/market';
import { CHART_THEME_DARK } from '@md/protocol/pine';
import type { FetchOptions, ProviderResult } from '@md/providers/provider';
import { describe, expect, it } from 'vitest';
import type { CandleService } from '../../contracts/market.ts';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { MemoryScriptRepository } from '../../contracts/testing/scripts.ts';
import { createServerPineEngine, securityCandles } from './engine.ts';

const HOUR = 3_600_000;
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };

function hourly(close: number): Candle[] {
  return Array.from({ length: 5 }, (_, i) => ({
    openTime: i * HOUR,
    closeTime: (i + 1) * HOUR,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 10,
  }));
}

/** Answers every market from `closes`, by symbol; a symbol it does not know is refused. */
class AskedCandles implements CandleService {
  readonly asked: { query: CandlesQuery; lane: string }[] = [];
  readonly #closes: Readonly<Record<string, number>>;

  constructor(closes: Readonly<Record<string, number>>) {
    this.#closes = closes;
  }

  async candles(query: CandlesQuery, options: FetchOptions): Promise<ProviderResult<CandlesPage>> {
    this.asked.push({ query, lane: options.lane });
    const close = this.#closes[query.symbol];
    if (close === undefined) {
      return {
        ok: false,
        error: { kind: 'unknown_market', source: query.source, message: 'Not listed.' },
      };
    }
    return { ok: true, value: { candles: hourly(close), historyExhausted: true } };
  }
}

describe('request.security candles', () => {
  it('asks the candle service on the alerts lane, at most a page, and reads a refusal as no data', async () => {
    const service = new AskedCandles({ ETHUSDT: 2_000 });
    const fetcher = securityCandles(service);
    const latest = await fetcher.fetchLatest({
      source: 'binance',
      symbol: 'ETHUSDT',
      timeframe: '1h',
      limit: 700,
    });
    expect(latest).toEqual(hourly(2_000));
    const range = await fetcher.fetchRange?.({
      source: 'okx',
      symbol: 'ETHUSDT',
      timeframe: '5m',
      startMs: 1_000,
      endMs: 9_000,
      limit: 60_000,
    });
    expect(range).toEqual(hourly(2_000));
    expect(
      await fetcher.fetchLatest({ source: 'binance', symbol: 'NOPE', timeframe: '1h', limit: 500 }),
    ).toBeNull();
    expect(service.asked).toEqual([
      {
        query: { source: 'binance', symbol: 'ETHUSDT', timeframe: '1h', limit: 700 },
        lane: 'alerts',
      },
      {
        query: {
          source: 'okx',
          symbol: 'ETHUSDT',
          timeframe: '5m',
          from: 1_000,
          to: 9_000,
          limit: 5_000,
        },
        lane: 'alerts',
      },
      {
        query: { source: 'binance', symbol: 'NOPE', timeframe: '1h', limit: 500 },
        lane: 'alerts',
      },
    ]);
  });
});

describe('the server Pine engine', () => {
  it('serves request.security from the candle service and imports from the saved libraries', async () => {
    const service = new AskedCandles({ ETHUSDT: 2_000 });
    const scripts = new MemoryScriptRepository();
    scripts.insert({
      name: 'Helpers',
      kind: 'library',
      source: '//@version=6\nlibrary("Helpers")\nexport double(float x) => x * 2',
      createdAt: 0,
      updatedAt: 0,
    });
    const engine = createServerPineEngine({
      candles: service,
      scripts,
      clock: new ManualClock(17_000_000),
      logger: new RecordingLogger(),
    });
    try {
      expect(engine.pid).toBeTypeOf('number');
      expect(engine.pid).not.toBe(process.pid);
      await engine.createFeed(
        'btc',
        {
          ticker: BTC.symbol,
          tickerId: 'BINANCE:BTCUSDT',
          currency: 'USD',
          kind: 'crypto',
          baseCurrency: null,
          chart: 'standard',
        },
        candlesToBarBlock(hourly(102)),
      );
      const created = await engine.createInstance('alert', {
        feed: 'btc',
        source:
          '//@version=6\nindicator("S")\nimport user/Helpers/1 as helpers\n' +
          'eth = request.security("BINANCE:ETHUSDT", "60", close)\n' +
          'alert("eth " + str.tostring(helpers.double(eth)), alert.freq_all)',
        inputs: {},
        theme: CHART_THEME_DARK,
        alertMode: true,
        logs: false,
        styleOverrides: {},
        visibleRange: null,
      });
      expect(created.kind).toBe('created');
      const run = await engine.run('alert', { nowMs: 17_000_000 });
      expect(run.kind).toBe('output');
      if (run.kind !== 'output') return;
      expect(run.error).toBeNull();
      expect(run.alerts.map((event) => event.message)).toEqual(['eth 4000']);
      expect(service.asked.map(({ query, lane }) => [query.symbol, query.timeframe, lane])).toEqual(
        [['ETHUSDT', '1h', 'alerts']],
      );
    } finally {
      await engine.close();
    }
  }, 60_000);
});
