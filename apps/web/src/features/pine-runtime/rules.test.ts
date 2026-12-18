// Ported from DegenView src/host/pine/chart/tests.rs and src/ui/chart/card/body.rs (tests)
// (GPL-3.0-only).
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import { CHART_THEME_DARK, CHART_THEME_LIGHT } from '@md/protocol/pine';
import { toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { chartPalette } from '../../app/theme.ts';
import { PineBars } from './bars.ts';
import {
  CLOSE_RUN_DELAY_MS,
  chartThemeOf,
  closeRunAt,
  isSlow,
  lastCandleIsClosed,
  PINE_BUSY_AFTER_MS,
  readsVisibleRange,
  runRevision,
  sameBars,
  sameRevision,
  sourceBarSeconds,
  symbolInfo,
} from './rules.ts';
import { hourly } from './testing.ts';

/** A script that reads where the chart is scrolled. */
const VISIBLE = 'indicator("V")\nplot(chart.left_visible_bar_time)';

/** DegenView's `candle(open, close)` of the run-revision tests: one minute, closed at 59,999. */
function candle(open: number, close: number): Candle {
  return {
    openTime: 0,
    closeTime: 59_999,
    open,
    high: Math.max(open, close),
    low: Math.min(open, close),
    close,
    volume: 1,
  };
}

/** body.rs's `candle(open_time, close_time)`. */
function spanned(openTime: number, closeTime: number): Candle {
  return { openTime, closeTime, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 };
}

describe('the run rules (host/pine/chart)', () => {
  it('a_run_is_busy_only_once_it_is_slow', () => {
    const start = 1_000;
    expect(isSlow(null, start + PINE_BUSY_AFTER_MS * 10)).toBe(false);
    expect(isSlow(start, start)).toBe(false);
    expect(isSlow(start, start + PINE_BUSY_AFTER_MS - 1)).toBe(false);
    expect(isSlow(start, start + PINE_BUSY_AFTER_MS)).toBe(true);
  });

  it('pine_revision_changes_for_intrabar_values_viewports_and_close_transition', () => {
    // DegenView's revision knows the bars by their fingerprint; this one by the feed's version,
    // which an intrabar value moves (the Astra review's tenth finding).
    const first = candle(10, 11);
    const updated = { ...first, close: 12 };
    const bars = new PineBars();
    bars.reshape({ constructed: null, cap: null }, toBarBlock([first]), 0);
    const base = runRevision(bars, VISIBLE, [0, 0], 0);
    expect(sameRevision(base, runRevision(bars, VISIBLE, null, 0))).toBe(false);
    expect(sameRevision(base, runRevision(bars, VISIBLE, [0, 0], 60_000))).toBe(false);
    expect(sameRevision(base, runRevision(bars, VISIBLE, [0, 0], 0))).toBe(true);
    bars.update({ kind: 'bars', from: 0 }, toBarBlock([updated]), 0);
    expect(sameRevision(base, runRevision(bars, VISIBLE, [0, 0], 0))).toBe(false);
  });

  it('the_same_bars_are_what_equal_fingerprints_say', () => {
    const bars = hourly(50);
    const held = toBarBlock(bars);
    expect(sameBars(held, toBarBlock(bars.map((bar) => ({ ...bar }))))).toBe(true);
    const inner = bars.map((bar) => ({ ...bar }));
    inner[10] = { ...(inner[10] as Candle), volume: 11 };
    expect(sameBars(held, toBarBlock(inner))).toBe(false);
    expect(sameBars(held, toBarBlock(bars.slice(1)))).toBe(false);
    // Bits, not numbers: a negative zero is another bar.
    const zero = bars.map((bar, index) => (index === 0 ? { ...bar, volume: 0 } : bar));
    const negative = bars.map((bar, index) => (index === 0 ? { ...bar, volume: -0 } : bar));
    expect(sameBars(toBarBlock(zero), toBarBlock(negative))).toBe(false);
    const nan = bars.map((bar, index) => (index === 0 ? { ...bar, close: Number.NaN } : bar));
    expect(sameBars(toBarBlock(nan), toBarBlock(nan.map((bar) => ({ ...bar }))))).toBe(true);
  });
});

describe('what a run depends on (ours)', () => {
  it('only a script that reads the visible range depends on it', () => {
    expect(readsVisibleRange('x = chart.left_visible_bar_time')).toBe(true);
    expect(readsVisibleRange('plot(close)')).toBe(false);
    const bars = new PineBars();
    bars.reshape({ constructed: null, cap: null }, toBarBlock(hourly(3)), 0);
    const plain = 'indicator("P")\nplot(close)';
    expect(runRevision(bars, plain, [1, 2], 0).visibleRange).toBeNull();
    expect(runRevision(bars, VISIBLE, [1, 2], 0).visibleRange).toEqual([1, 2]);
  });

  it('a forming bar is due its own run at its close plus 250 ms, a closed one is not', () => {
    const bars = toBarBlock(hourly(3));
    const close = 3 * 3_600_000 - 1;
    expect(lastCandleIsClosed(bars, close - 1)).toBe(false);
    expect(lastCandleIsClosed(bars, close)).toBe(true);
    expect(closeRunAt(bars, close - 1)).toBe(close + CLOSE_RUN_DELAY_MS);
    expect(closeRunAt(bars, close)).toBeNull();
    const forming = toBarBlock([{ ...spanned(0, 0), closeTime: UNCONFIRMED_CLOSE_TIME }]);
    expect(closeRunAt(forming, 0)).toBeNull();
    expect(closeRunAt(new Float64Array(0), 0)).toBeNull();
    expect(lastCandleIsClosed(new Float64Array(0), 0)).toBe(false);
  });

  it('a light chart reads the light theme', () => {
    expect(chartThemeOf('light')).toEqual(CHART_THEME_LIGHT);
    expect(chartThemeOf('dark')).toEqual(CHART_THEME_DARK);
  });

  it('a VHS chart reads the tape’s surface and ink, the colours it is drawn in', () => {
    expect(chartThemeOf('vhs')).toEqual({ foreground: 0xf1ecd4ff, background: 0x16130bff });
    const css = (packed: number) =>
      `rgb(${packed >>> 24}, ${(packed >>> 16) & 0xff}, ${(packed >>> 8) & 0xff})`;
    expect(css(chartThemeOf('vhs').background)).toBe(chartPalette('vhs').surface);
    expect(css(chartThemeOf('vhs').foreground)).toBe(chartPalette('vhs').text);
  });
});

describe('what a script reads about the chart (card/body)', () => {
  it('only_alpaca_is_a_stock', () => {
    expect(symbolInfo({ source: 'alpaca', symbol: 'AAPL' }, 'candles').kind).toBe('stock');
    for (const source of ['binance', 'coinbase', 'kalshi'] as const) {
      expect(symbolInfo({ source, symbol: 'X' }, 'candles').kind).toBe('crypto');
    }
  });

  it('the_ticker_id_is_the_sources_slug_and_the_symbol', () => {
    const info = symbolInfo({ source: 'binance', symbol: 'BTCUSDT' }, 'candles');
    expect(info.ticker).toBe('BTCUSDT');
    expect(info.tickerId).toBe('BINANCE:BTCUSDT');
    expect(info.currency).toBe('USD');
    expect(info.baseCurrency).toBeNull();
  });

  it('the_symbol_info_carries_the_chart_type', () => {
    const renko = symbolInfo({ source: 'binance', symbol: 'X' }, 'renko');
    expect(renko.chart).toBe('renko');
    const standard = symbolInfo({ source: 'binance', symbol: 'X' }, 'candles');
    expect(standard.chart).toBe('standard');
    expect(renko.chart).not.toBe(standard.chart);
  });

  it('a_chart_of_the_candles_themselves_has_no_source_bar_length', () => {
    expect(sourceBarSeconds(toBarBlock([spanned(0, 3_599_999)]), false)).toBeNull();
  });

  it('constructed_bars_read_the_length_of_the_last_candle', () => {
    // An hour: open to close inclusive of the last millisecond.
    expect(sourceBarSeconds(toBarBlock([spanned(0, 3_599_999)]), true)).toBe(3600);
    // The last candle decides, and the length is rounded to whole seconds.
    const candles = [spanned(0, 59_999), spanned(60_000, 60_000 + 899_999)];
    expect(sourceBarSeconds(toBarBlock(candles), true)).toBe(900);
    expect(sourceBarSeconds(toBarBlock([spanned(0, 1_499)]), true)).toBe(2);
  });

  it('no_candles_or_an_empty_span_give_no_source_bar_length', () => {
    expect(sourceBarSeconds(new Float64Array(0), true)).toBeNull();
    expect(sourceBarSeconds(toBarBlock([spanned(1_000, 500)]), true)).toBeNull();
  });
});
