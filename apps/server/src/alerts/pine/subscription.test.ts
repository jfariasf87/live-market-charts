// Ported from DegenView src/model/alert/pine.rs and src/host/pine/subscription.rs (GPL-3.0-only).
// What a Pine alert runs over: which alerts share a feed, what starts an instance over, and the
// market facts and bar length its script reads.
import { buildWith, syntheticCandles } from '@md/core/chart/synthetic';
import type { PineAlert } from '@md/protocol/alert';
import type { Candle } from '@md/protocol/base';
import { SymbolInfo } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import {
  barSecondsOf,
  barsOf,
  clip,
  diagnosticMessage,
  feedSpecOf,
  firstDifference,
  isActive,
  runKeyOf,
  symbolInfoFor,
} from './subscription.ts';

const HOUR = 3_600_000;

function alert(overrides: Partial<PineAlert> = {}): PineAlert {
  return {
    id: 'a1',
    revision: 0,
    scriptName: 'RSI',
    source: '//@version=6\nindicator("S")\nalert("x")',
    inputs: {},
    market: { source: 'binance', symbol: 'BTCUSDT' },
    timeframe: '1h',
    delivery: { push: false, webhookIds: [] },
    state: 'active',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function candles(count: number): Candle[] {
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + 3 * i;
    return {
      openTime: i * HOUR,
      closeTime: (i + 1) * HOUR,
      open: close - 1,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1,
    };
  });
}

describe('which alerts run, and over which feed', () => {
  it('a_subscription_watches_one_market_and_timeframe', () => {
    const watching = alert();
    expect(isActive(watching)).toBe(true);
    const key = feedSpecOf(watching).key;
    expect(feedSpecOf(alert({ id: 'other' })).key).toBe(key);
    expect(feedSpecOf(alert({ timeframe: '4h' })).key).not.toBe(key);
    expect(feedSpecOf(alert({ market: { source: 'coinbase', symbol: 'BTC-USD' } })).key).not.toBe(
      key,
    );
    expect(isActive(alert({ state: 'paused' }))).toBe(false);
  });

  it('shares a feed between spellings of one market and between constructions that differ only in colour', () => {
    const plain = feedSpecOf(alert());
    expect(feedSpecOf(alert({ market: { source: 'binance', symbol: 'btc/usdt' } })).key).toBe(
      plain.key,
    );
    const renko = (amount: number, up?: number) =>
      feedSpecOf(
        alert({
          construction: {
            chartType: 'renko',
            settings: {
              size: { method: 'traditional', amount },
              ...(up === undefined ? {} : { candle: { upBody: up } }),
            },
          },
        }),
      );
    expect(renko(1).key).not.toBe(plain.key);
    expect(renko(1, 0x112233ff).key).toBe(renko(1).key);
    expect(renko(2).key).not.toBe(renko(1).key);
    expect(feedSpecOf(alert({ construction: { chartType: 'heikin_ashi' } })).construction).toEqual({
      kind: 'heikin_ashi',
    });
  });

  it('starts an instance over for a new source, input or feed, never for a note, delivery or frequency', () => {
    const base = alert({
      inputs: { len: { kind: 'int', value: 9 }, src: { kind: 'source', value: 'close' } },
    });
    const key = runKeyOf(base);
    expect(
      runKeyOf({
        ...base,
        inputs: { src: { kind: 'source', value: 'close' }, len: { kind: 'int', value: 9 } },
      }),
    ).toBe(key);
    expect(
      runKeyOf({
        ...base,
        note: 'n',
        frequency: 'once',
        delivery: { push: true, webhookIds: ['w'] },
      } as PineAlert),
    ).toBe(key);
    expect(runKeyOf({ ...base, inputs: { len: { kind: 'int', value: 10 } } })).not.toBe(key);
    expect(runKeyOf({ ...base, source: `${base.source}\nplot(close)` })).not.toBe(key);
    expect(runKeyOf({ ...base, timeframe: '4h' })).not.toBe(key);
    expect(runKeyOf({ ...base, construction: { chartType: 'line_break' } })).not.toBe(key);
  });
});

describe('what the script reads', () => {
  it('reads the market as the chart did, with the construction as its chart kind', () => {
    const symbol = symbolInfoFor(feedSpecOf(alert()));
    expect(symbol).toEqual({
      ticker: 'BTCUSDT',
      tickerId: 'BINANCE:BTCUSDT',
      currency: 'USD',
      kind: 'crypto',
      baseCurrency: null,
      chart: 'standard',
    });
    expect(SymbolInfo.safeParse(symbol).success).toBe(true);
    const renko = symbolInfoFor(feedSpecOf(alert({ construction: { chartType: 'renko' } })));
    expect(renko.chart).toBe('renko');
    const stock = symbolInfoFor(
      feedSpecOf(alert({ market: { source: 'alpaca', symbol: 'AAPL' } })),
    );
    expect([stock.kind, stock.tickerId]).toEqual(['stock', 'ALPACA:AAPL']);
  });

  it('gives constructed bars the candles length, which their own times cannot tell (ChartRun::feed)', () => {
    const plain = feedSpecOf(alert());
    expect(barSecondsOf(plain, candles(5))).toBeNull();
    const renko = feedSpecOf(alert({ construction: { chartType: 'renko' } }));
    expect(barSecondsOf(renko, candles(5))).toBe(3_600);
    const exchange = [{ ...candles(1)[0], closeTime: HOUR - 1 } as Candle];
    expect(barSecondsOf(renko, exchange)).toBe(3_600);
    expect(
      barSecondsOf(feedSpecOf(alert({ construction: { chartType: 'kagi' }, timeframe: '4h' })), []),
    ).toBe(14_400);
  });

  it('runs over the candles, or the bars the construction builds from them', () => {
    const source = candles(5);
    const plain = feedSpecOf(alert());
    expect(barsOf(plain, source, 17_000_000)).toEqual(source);
    const spec = feedSpecOf(
      alert({
        construction: {
          chartType: 'renko',
          settings: { size: { method: 'traditional', amount: 1 }, source: 'close', wicks: false },
        },
      }),
    );
    const bricks = barsOf(spec, source, 17_000_000);
    expect(spec.construction).not.toBeNull();
    if (spec.construction === null) return;
    expect(bricks).toEqual(syntheticCandles(buildWith(spec.construction, source, 17_000_000)));
    expect(bricks.length).toBeGreaterThan(source.length);
  });
});

describe('splicing the engine feed', () => {
  it('finds the first bar that changed', () => {
    const held = candles(5);
    expect(firstDifference(held, held)).toBe(5);
    const ticked = held.map((bar, i) => (i === 4 ? { ...bar, close: bar.close + 1 } : bar));
    expect(firstDifference(held, ticked)).toBe(4);
    expect(firstDifference(held, [...held, ...candles(6).slice(5)])).toBe(5);
    expect(firstDifference(held, held.slice(0, 3))).toBe(3);
    expect(firstDifference(held, held.slice(1))).toBe(0);
  });
});

describe('what a failed alert says', () => {
  it('names the line and the code of a diagnostic', () => {
    const at = { line: 4, column: 1, offset: 40 };
    expect(
      diagnosticMessage({
        code: 'PINE4009',
        severity: 'error',
        category: 'runtime',
        message: "alert() frequency must be an alert.freq_* constant, not 'x'.",
        range: { start: at, end: at },
      }),
    ).toBe("Line 4: alert() frequency must be an alert.freq_* constant, not 'x'. (PINE4009)");
    const nowhere = { line: 0, column: 0, offset: 0 };
    expect(
      diagnosticMessage({
        code: 'PINE3001',
        severity: 'error',
        category: 'semantic',
        message: 'Nothing to run.',
        range: { start: nowhere, end: nowhere },
      }),
    ).toBe('Nothing to run. (PINE3001)');
  });

  it('clips long text without splitting a surrogate pair', () => {
    expect(clip('abc', 5)).toBe('abc');
    expect(clip('ab😀c', 3)).toBe('ab');
    expect(clip('ab😀c', 4)).toBe('ab😀');
  });
});
