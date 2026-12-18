// Ported from DegenView src/model/market/natives/tests.rs (GPL-3.0-only).
import type { SourceId, Timeframe } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { foldBase } from '../bucket/index.ts';
import { compareTimeframes, nominalMs, parseTimeframe } from '../timeframe/index.ts';
import { sourceNatives, sourcePlan, sourceServes, supportsOlderHistory } from './index.ts';

function tf(text: string): Timeframe {
  const result = parseTimeframe(text);
  if (!result.ok) throw new Error(`${text} is not a timeframe`);
  return result.value;
}

/** Lengths a user may pick, short to long, odd ones among them. */
const TABLE = [
  '1m',
  '2m',
  '3m',
  '5m',
  '7m',
  '13m',
  '22m',
  '30m',
  '45m',
  '1h',
  '3h',
  '10h',
  '24h',
  '1D',
  '2D',
  '3D',
  '5D',
  '1W',
  '2W',
  '1M',
  '2M',
  '3M',
  '6M',
  '1Y',
] as const;

const CANDLE_SOURCES: readonly SourceId[] = [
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

/** The base `source` folds `text` from, as a label. */
function baseOf(source: SourceId, text: string): string | undefined {
  return sourcePlan(source, tf(text))?.base;
}

describe('natives', () => {
  it('every_native_is_its_own_base_and_lists_are_shortest_first', () => {
    for (const source of CANDLE_SOURCES) {
      const natives = sourceNatives(source);
      for (let index = 1; index < natives.length; index += 1) {
        const [shorter, longer] = [natives[index - 1] ?? '', natives[index] ?? ''];
        expect(compareTimeframes(shorter, longer), source).toBeLessThan(0);
      }
      for (const native of natives) {
        expect(foldBase(native, natives), `${source} ${native}`).toBe(native);
      }
    }
  });

  it('okx_folds_what_it_cuts_off_the_utc_grid_and_the_year', () => {
    // Its own 2D and 3D are counted from days that are not ours, so days are folded.
    expect(baseOf('okx', '2D')).toBe('1D');
    expect(baseOf('okx', '3D')).toBe('1D');
    // It has no 8-hour bar, and no year.
    expect(baseOf('okx', '8h')).toBe('4h');
    expect(baseOf('okx', '1Y')).toBe('3M');
    expect(baseOf('okx', '22m')).toBe('1m');
    for (const text of TABLE) {
      expect(sourceServes('okx', tf(text)), text).toBe(true);
    }
  });

  it('bybit_has_every_bar_on_our_grid_and_folds_quarters_and_years_from_months', () => {
    for (const text of ['3M', '1Y', '2M', '6M']) {
      expect(baseOf('bybit', text), text).toBe('1M');
    }
    expect(baseOf('bybit', '12h')).toBe('12h');
    expect(baseOf('bybit', '8h')).toBe('4h');
    expect(baseOf('bybit', '3D')).toBe('1D');
    expect(baseOf('bybit', '2W')).toBe('1W');
    for (const text of TABLE) {
      expect(sourceServes('bybit', tf(text)), text).toBe(true);
    }
  });

  it('kraken_folds_its_thursday_weeks_and_everything_above_a_day_from_days', () => {
    for (const text of ['1W', '2W', '1M', '3M', '1Y', '3D']) {
      expect(baseOf('kraken', text), text).toBe('1D');
    }
    expect(baseOf('kraken', '3m')).toBe('1m');
    expect(baseOf('kraken', '2h')).toBe('1h');
    expect(baseOf('kraken', '6h')).toBe('1h');
    expect(baseOf('kraken', '8h')).toBe('4h');
    expect(baseOf('kraken', '12h')).toBe('4h');
    for (const text of TABLE) {
      expect(sourceServes('kraken', tf(text)), text).toBe(true);
    }
  });

  it('mexc_has_its_ten_bars_and_folds_the_rest', () => {
    // It has no 3-minute, 2-hour, 6-hour or 12-hour bar.
    expect(baseOf('mexc', '3m')).toBe('1m');
    expect(baseOf('mexc', '2h')).toBe('1h');
    expect(baseOf('mexc', '6h')).toBe('1h');
    expect(baseOf('mexc', '12h')).toBe('4h');
    expect(baseOf('mexc', '8h')).toBe('8h');
    for (const text of ['3M', '1Y', '6M']) {
      expect(baseOf('mexc', text), text).toBe('1M');
    }
    for (const text of TABLE) {
      expect(sourceServes('mexc', tf(text)), text).toBe(true);
    }
  });

  it('gate_has_every_documented_bar_on_our_grid_and_folds_the_rest', () => {
    // It answers 3m, 2h, 6h and 12h as well, but does not document them.
    expect(baseOf('gate', '3m')).toBe('1m');
    expect(baseOf('gate', '2h')).toBe('1h');
    expect(baseOf('gate', '6h')).toBe('1h');
    expect(baseOf('gate', '12h')).toBe('4h');
    for (const text of ['3M', '1Y', '6M']) {
      expect(baseOf('gate', text), text).toBe('1M');
    }
    expect(baseOf('gate', '8h')).toBe('8h');
    for (const text of TABLE) {
      expect(sourceServes('gate', tf(text)), text).toBe(true);
    }
  });

  it('kraken_pages_back_once_to_the_rest_of_the_candles_it_holds', () => {
    // Its OHLC answers the newest 720 whatever is asked; the chart's first 500 leave 220 behind.
    for (const text of TABLE) {
      expect(supportsOlderHistory('kraken', tf(text)), text).toBe(true);
    }
  });

  it('a_source_without_candles_has_no_natives', () => {
    for (const source of ['coin_gecko', 'polymarket', 'kalshi', 'coin_market_cap'] as const) {
      expect(sourceNatives(source), source).toEqual([]);
      expect(sourcePlan(source, '1h'), source).toBeNull();
    }
  });

  it('binance_has_the_documented_intervals_without_its_own_three_days', () => {
    expect(sourceNatives('binance')).toEqual([
      '1m',
      '3m',
      '5m',
      '15m',
      '30m',
      '1h',
      '2h',
      '4h',
      '6h',
      '8h',
      '12h',
      '1D',
      '1W',
      '1M',
    ]);
    // Its 3d bars start on a day that is not a multiple of three since 1970, so 3D is a fold of 1D.
    expect(sourcePlan('binance', tf('3D'))?.base).toBe('1D');
  });

  it('coinbase_has_its_six_granularities', () => {
    const seconds = sourceNatives('coinbase').map((timeframe) => nominalMs(timeframe) / 1_000);
    expect(seconds).toEqual([60, 300, 900, 3_600, 21_600, 86_400]);
  });

  it('alpaca_serves_only_what_divides_the_hour_and_the_day_week_and_month', () => {
    expect(sourceNatives('alpaca')).toEqual(['1m', '5m', '15m', '30m', '1h', '1D', '1W', '1M']);
    // Alpaca has 3Hour and 4Min bars; those are not on our grid, so they are folded.
    expect(sourcePlan('alpaca', tf('3h'))?.base).toBe('1h');
    expect(sourcePlan('alpaca', tf('4m'))?.base).toBe('1m');
  });

  it('geckoterminal_has_its_seven_aggregates', () => {
    expect(sourceNatives('dex_screener')).toEqual(['1m', '5m', '15m', '1h', '4h', '12h', '1D']);
  });

  it('a_candle_source_serves_every_length_it_can_fold_from_its_candles', () => {
    for (const source of CANDLE_SOURCES) {
      for (const text of TABLE) {
        const timeframe = tf(text);
        expect(sourceServes(source, timeframe), `${source} ${text}`).toBe(
          sourcePlan(source, timeframe) !== null,
        );
        // Each of these has a minute and a day candle to fold from.
        expect(sourceServes(source, timeframe), `${source} ${text}`).toBe(true);
      }
    }
  });

  it('coingecko_serves_what_its_samples_can_build', () => {
    const cases: [string, boolean][] = [
      ['1m', false],
      ['2m', false],
      ['7m', false],
      ['22m', false],
      ['5m', true],
      ['10m', true],
      ['30m', true],
      ['1h', true],
      ['3h', true],
      ['1D', true],
      ['1W', true],
      ['1M', true],
      ['1Y', true],
    ];
    for (const [text, served] of cases) {
      expect(sourceServes('coin_gecko', tf(text)), text).toBe(served);
    }
  });

  it('lines_follow_any_timeframe', () => {
    for (const source of ['polymarket', 'kalshi', 'coin_market_cap'] as const) {
      for (const text of TABLE) {
        expect(sourceServes(source, tf(text)), `${source} ${text}`).toBe(true);
      }
    }
  });

  it('exchanges_page_back_at_any_length', () => {
    const exchanges = ['binance', 'coinbase', 'okx', 'bybit', 'gate', 'mexc', 'alpaca'] as const;
    for (const source of exchanges) {
      for (const text of TABLE) {
        expect(supportsOlderHistory(source, tf(text)), `${source} ${text}`).toBe(true);
      }
    }
    for (const source of ['coin_gecko', 'polymarket', 'kalshi'] as const) {
      expect(supportsOlderHistory(source, '1h'), source).toBe(false);
    }
  });

  it('geckoterminal_pages_back_while_a_page_of_its_base_candles_is_short_of_180_days', () => {
    // A page is a thousand base candles: 41 days of hours, 166 of four hours, 500 of twelve.
    const cases: [string, boolean][] = [
      ['1m', true],
      ['5m', true],
      ['15m', true],
      ['22m', true],
      ['1h', true],
      ['3h', true],
      ['4h', true],
      ['8h', true],
      ['12h', false],
      ['24h', false],
      ['1D', false],
      ['1W', false],
      ['1M', false],
    ];
    for (const [text, pages] of cases) {
      expect(supportsOlderHistory('dex_screener', tf(text)), text).toBe(pages);
    }
  });

  it('binance_futures, bybit_perp, and hyperliquid expose their native perp intervals', () => {
    expect(sourceNatives('binance_futures')).toEqual(sourceNatives('binance'));
    expect(sourceNatives('bybit_perp')).toEqual(sourceNatives('bybit'));
    expect(sourceNatives('hyperliquid')).toEqual([
      '1m',
      '3m',
      '5m',
      '15m',
      '30m',
      '1h',
      '2h',
      '4h',
      '8h',
      '12h',
      '1D',
      '1W',
      '1M',
    ]);
    expect(sourcePlan('hyperliquid', tf('6h'))?.base).toBe('2h');
    for (const source of ['binance_futures', 'bybit_perp', 'hyperliquid'] as const) {
      for (const text of TABLE) {
        expect(sourceServes(source, tf(text)), `${source} ${text}`).toBe(true);
        expect(supportsOlderHistory(source, tf(text)), `${source} ${text}`).toBe(true);
      }
    }
  });

  it('frankfurter serves daily and coarser reference rates only', () => {
    expect(sourceNatives('frankfurter')).toEqual(['1D']);
    expect(sourceServes('frankfurter', tf('1m'))).toBe(false);
    expect(sourceServes('frankfurter', tf('4h'))).toBe(false);
    expect(sourceServes('frankfurter', tf('1D'))).toBe(true);
    expect(sourceServes('frankfurter', tf('1W'))).toBe(true);
    expect(sourceServes('frankfurter', tf('1M'))).toBe(true);
    expect(sourceServes('frankfurter', tf('1Y'))).toBe(true);
    expect(supportsOlderHistory('frankfurter', tf('1D'))).toBe(true);
    expect(supportsOlderHistory('frankfurter', tf('1h'))).toBe(false);
  });
});
