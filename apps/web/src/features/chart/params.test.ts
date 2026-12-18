// The chart's link: the market it names (or the default when it names none), the defaults for what
// it leaves out, and its one spelling.
import { describe, expect, it } from 'vitest';
import { type ChartDefaults, chartSearch, readChartLink } from './params.ts';

const DEFAULTS: ChartDefaults = { timeframe: '1h', chartType: 'candles' };

function read(query: string, defaults = DEFAULTS) {
  return readChartLink(new URLSearchParams(query), defaults);
}

describe('the chart link', () => {
  it('names a market, its timeframe, its type and its scale', () => {
    expect(read('source=okx&symbol=ETH-USDT&timeframe=60&type=renko&scale=percent')).toEqual({
      ok: true,
      request: {
        market: { source: 'okx', symbol: 'ETH-USDT' },
        timeframe: '1h',
        chartType: 'renko',
        scaleMode: 'percent',
      },
    });
  });

  it('opens Bitcoin on Binance in the person’s defaults when it names nothing', () => {
    expect(read('', { timeframe: '4h', chartType: 'area' })).toEqual({
      ok: true,
      request: {
        market: { source: 'binance', symbol: 'BTCUSDT' },
        timeframe: '4h',
        chartType: 'area',
        scaleMode: 'regular',
      },
    });
  });

  it('names a market whole, or names none', () => {
    expect(read('source=nowhere&symbol=BTCUSDT')).toEqual({ ok: false });
    expect(read('source=binance')).toEqual({ ok: false });
    expect(read('symbol=BTCUSDT')).toEqual({ ok: false });
    expect(read('source=binance&symbol=%20%20')).toEqual({ ok: false });
  });

  it('takes the default for what it cannot read, and candles for a type not drawn yet', () => {
    const link = read('source=binance&symbol=BTCUSDT&timeframe=30s&type=kagi&scale=sideways');
    expect(link).toMatchObject({
      request: { timeframe: '1h', chartType: 'candles', scaleMode: 'regular' },
    });
    expect(read('', { timeframe: '1D', chartType: 'point_and_figure' })).toMatchObject({
      request: { timeframe: '1D', chartType: 'candles' },
    });
  });

  it('is written one way, the scale only when it is not Regular, and reads back the same', () => {
    const request = {
      market: { source: 'kraken', symbol: 'XBT/USD' },
      timeframe: '22m',
      chartType: 'line',
      scaleMode: 'regular',
    } as const;
    expect(chartSearch(request)).toBe('source=kraken&symbol=XBT%2FUSD&timeframe=22m&type=line');
    const logarithmic = { ...request, scaleMode: 'logarithmic' } as const;
    expect(chartSearch(logarithmic)).toContain('&scale=logarithmic');
    expect(read(chartSearch(logarithmic))).toEqual({ ok: true, request: logarithmic });
  });
});
