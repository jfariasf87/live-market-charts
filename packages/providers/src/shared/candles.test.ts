// Ported from DegenView src/service/market/candles.rs (GPL-3.0-only).
import { sourceServes } from '@md/core/market/natives';
import { parseTimeframe } from '@md/core/market/timeframe';
import type { SourceId } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { unsupportedTimeframe } from '../provider/index.ts';
import { planForNatives, planForSource } from './candles.ts';

const TABLE = [
  '1m',
  '2m',
  '3m',
  '5m',
  '7m',
  '22m',
  '30m',
  '1h',
  '3h',
  '24h',
  '1D',
  '3D',
  '1W',
  '1M',
  '1Y',
] as const;

describe('candles plan wrapper', () => {
  it('a_candle_sources_planner_agrees_with_what_it_serves', () => {
    const sources: readonly SourceId[] = [
      'binance',
      'coinbase',
      'okx',
      'kraken',
      'bybit',
      'gate',
      'mexc',
      'alpaca',
      'dex_screener',
    ];
    for (const source of sources) {
      for (const text of TABLE) {
        const parsed = parseTimeframe(text);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) continue;
        const result = planForSource(source, parsed.value);
        if (result.ok) {
          expect(sourceServes(source, parsed.value)).toBe(true);
        } else {
          expect(sourceServes(source, parsed.value)).toBe(false);
          expect(result.error).toEqual(unsupportedTimeframe(source, parsed.value));
        }
      }
    }
  });

  it('maps null sourcePlan and planFold to unsupported_timeframe ProviderError', () => {
    expect(planForSource('coin_gecko', '1m')).toEqual({
      ok: false,
      error: unsupportedTimeframe('coin_gecko', '1m'),
    });
    expect(planForSource('polymarket', '1h')).toEqual({
      ok: false,
      error: unsupportedTimeframe('polymarket', '1h'),
    });
    expect(planForNatives('binance', ['5m', '1h'], '1m')).toEqual({
      ok: false,
      error: unsupportedTimeframe('binance', '1m'),
    });
    expect(planForNatives('binance', ['5m', '1h'], '15m')).toEqual({
      ok: true,
      value: { target: '15m', base: '5m' },
    });
  });
});
