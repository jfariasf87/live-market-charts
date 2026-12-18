import { parseTimeframe } from '@md/core/market/timeframe';
import type { Timeframe } from '@md/protocol/base';
import { createCoinGeckoProvider } from '@md/providers/coingecko';
import { createPolymarketProvider } from '@md/providers/polymarket';
import { describe, expect, it } from 'vitest';
import { foldPlanFor, isPointLine } from './providers.ts';

function timeframe(label: string): Timeframe {
  const parsed = parseTimeframe(label);
  if (!parsed.ok) throw new Error(label);
  return parsed.value;
}

const offline = async (): Promise<Response> => {
  throw new Error('no network in tests');
};

describe('the second charts review', () => {
  it('R9: a prediction market’s line is a line of points; a day’s rates and an exchange are not', () => {
    expect(isPointLine('polymarket')).toBe(true);
    expect(isPointLine('kalshi')).toBe(true);
    // Drawn as a line, but of daily candles of its own: refreshed as candles are.
    expect(isPointLine('frankfurter')).toBe(false);
    expect(isPointLine('binance')).toBe(false);
  });

  it('R9: one fold plan for the candle service and the stream: a sampled source serves what it samples', () => {
    const gecko = createCoinGeckoProvider({ fetch: offline });
    expect(foldPlanFor(gecko, timeframe('1h'))).toEqual({ target: '1h', base: '1h' });
    // Sampled every five minutes, an hour, a day: a minute is no multiple of any.
    expect(foldPlanFor(gecko, timeframe('1m'))).toBeNull();
    const line = createPolymarketProvider({ fetch: offline });
    expect(foldPlanFor(line, timeframe('15m'))).toEqual({ target: '15m', base: '15m' });
  });
});
