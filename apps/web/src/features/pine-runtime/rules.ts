// Ported from DegenView src/host/pine/chart/mod.rs (`reads_visible_range`, `last_candle_is_closed`,
// `RunRevision`, `same_bars`, `is_slow`) and src/ui/chart/card/body.rs (`symbol_info`,
// `source_bar_seconds`) (GPL-3.0-only).
// The rules a chart's Pine runs follow, as plain functions: what a run depends on besides the
// script, when it is slow enough to show, when a forming bar's close is worth a run of its own,
// and what a script reads about the market and the chart. DegenView knows a run's bars by a hash of
// every candle (`candles_fingerprint`); here by the version of the feed that holds them, which each
// real change of them moves, so a tick costs nothing like the whole history (the Astra review's
// tenth finding: 1.5 ms a tick over 100,000 bars on the UI thread).

import { BAR_OFFSET } from '@md/chart/api';
import { chartKindOf } from '@md/core/chart/kind';
import {
  BAR_STRIDE,
  type MarketRef,
  SOURCE_SLUGS,
  UNCONFIRMED_CLOSE_TIME,
} from '@md/protocol/base';
import type { ChartType } from '@md/protocol/layout';
import {
  CHART_THEME_DARK,
  CHART_THEME_LIGHT,
  type ChartTheme,
  type SymbolInfo,
} from '@md/protocol/pine';
import type { ResolvedTheme } from '../../app/theme.ts';

/**
 * Whether a script asks where the chart is scrolled (`chart.left_visible_bar_time` and its
 * right-hand twin), the only thing about the viewport a run can depend on.
 */
export function readsVisibleRange(source: string): boolean {
  return source.includes('visible_bar_time');
}

/**
 * The bars of `block` as unsigned 32-bit words: two a value, so values compare by their bits (a
 * negative zero is not a zero, a NaN is itself).
 */
function words(block: Float64Array): Uint32Array {
  return new Uint32Array(block.buffer, block.byteOffset, block.length * 2);
}

/**
 * Whether two series are the same bars, field for field and bit for bit. Newest first, where a
 * live series changes.
 */
export function sameBars(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  const left = words(a);
  const right = words(b);
  for (let index = left.length - 1; index >= 0; index -= 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** The close time of the newest bar of `block`; `null` without one. */
export function lastCloseTime(block: Float64Array): number | null {
  if (block.length < BAR_STRIDE) return null;
  return block[block.length - BAR_STRIDE + BAR_OFFSET.closeTime] ?? null;
}

/**
 * Whether the last candle has closed by `nowMs`: a forming candle runs a script as a realtime
 * tick, a closed one as a bar.
 */
export function lastCandleIsClosed(block: Float64Array, nowMs: number): boolean {
  const close = lastCloseTime(block);
  return close !== null && close <= nowMs;
}

/**
 * What a run over a series of bars depends on besides the script: the bars (by the version of the
 * feed that holds them), the visible range for a script that reads it, and whether the last bar
 * has closed.
 */
export interface RunRevision {
  readonly candles: number;
  readonly visibleRange: readonly [number, number] | null;
  readonly lastIsClosed: boolean;
}

/** The bars a run goes over, as their feed holds them (`PineBars`). */
export interface RunBars {
  /** Moves with every change of the bars, and only then: the same version is the same bars. */
  readonly version: number;
  readonly feed: Float64Array;
}

/**
 * The revision of a run of the script `source` over `bars` at `nowMs`, the chart showing
 * `visibleRange` (`RunRevision::of`). It reads no bar but the newest: a tick costs the same over a
 * long history as over a short one.
 */
export function runRevision(
  bars: RunBars,
  source: string,
  visibleRange: readonly [number, number] | null,
  nowMs: number,
): RunRevision {
  return {
    candles: bars.version,
    visibleRange: readsVisibleRange(source) ? visibleRange : null,
    lastIsClosed: lastCandleIsClosed(bars.feed, nowMs),
  };
}

/** Whether two revisions ask for the same run; `null` is a run never asked for. */
export function sameRevision(a: RunRevision | null, b: RunRevision | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.candles === b.candles &&
    a.lastIsClosed === b.lastIsClosed &&
    (a.visibleRange === null || b.visibleRange === null
      ? a.visibleRange === b.visibleRange
      : a.visibleRange[0] === b.visibleRange[0] && a.visibleRange[1] === b.visibleRange[1])
  );
}

/**
 * How long a run the person waits for (a script's first, new inputs, older history) has to take
 * before the chart says so, so a quick one shows nothing. A live tick's run never shows busy.
 */
export const PINE_BUSY_AFTER_MS = 400;

/** Whether a run requested at `since` is slow enough, at `now`, to show as busy. */
export function isSlow(since: number | null, now: number): boolean {
  return since !== null && now - since >= PINE_BUSY_AFTER_MS;
}

/**
 * How long after a bar's close its own run comes (section 1 of the design notes), so a script's
 * once-per-close logic fires in a quiet market, where no next tick would run it.
 */
export const CLOSE_RUN_DELAY_MS = 250;

/**
 * When the run that sees the newest bar close is due: its close time plus `CLOSE_RUN_DELAY_MS`,
 * while it is still forming at `nowMs`. `null` once it has closed, or for a bar whose close cannot
 * be known (a price-based chart's forming bar).
 */
export function closeRunAt(block: Float64Array, nowMs: number): number | null {
  const close = lastCloseTime(block);
  if (close === null || close >= UNCONFIRMED_CLOSE_TIME || close <= nowMs) return null;
  return close + CLOSE_RUN_DELAY_MS;
}

/**
 * What a script's `syminfo.*` and `chart.is_*` read for this market and chart type: the ticker,
 * `SLUG:ticker`, USD, `stock` for Alpaca and `crypto` for every other provider.
 */
export function symbolInfo(market: MarketRef, chartType: ChartType): SymbolInfo {
  return {
    ticker: market.symbol,
    tickerId: `${SOURCE_SLUGS[market.source]}:${market.symbol}`,
    currency: 'USD',
    kind: market.source === 'alpaca' ? 'stock' : 'crypto',
    baseCurrency: null,
    chart: chartKindOf(chartType),
  };
}

/**
 * Bars that follow price carry no length of their own: scripts read the candles'. `null` for a
 * chart drawn from the candles themselves, which scripts already see with their own length.
 */
export function sourceBarSeconds(candles: Float64Array, constructed: boolean): number | null {
  if (!constructed || candles.length < BAR_STRIDE) return null;
  const at = candles.length - BAR_STRIDE;
  const open = candles[at + BAR_OFFSET.openTime] ?? 0;
  const close = candles[at + BAR_OFFSET.closeTime] ?? 0;
  const seconds = (close - open + 1) / 1000;
  return seconds > 0 ? Math.round(seconds) : null;
}

/** The VHS theme's chart as scripts read it: the tape's surface, and its cream ink. */
export const CHART_THEME_VHS: ChartTheme = { foreground: 0xf1ecd4ff, background: 0x16130bff };

/** What `chart.bg_color` and `chart.fg_color` read: the colours the chart is drawn on. */
export function chartThemeOf(theme: ResolvedTheme): ChartTheme {
  switch (theme) {
    case 'light':
      return CHART_THEME_LIGHT;
    case 'dark':
      return CHART_THEME_DARK;
    case 'vhs':
      return CHART_THEME_VHS;
  }
}

/** How much history a phone's scripts run over (section 1, Memory): about 2,000 bars. */
export const PHONE_HISTORY_BARS = 2_000;
