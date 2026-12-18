// Ported from DegenView src/model/chart/synthetic/mod.rs (GPL-3.0-only).
// Shared types and helpers for price-based chart constructions: Heikin Ashi, Renko, Line Break,
// Kagi, Point & Figure and Range.
import { type Candle, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import type { ChartType, ConstructionSource } from '@md/protocol/layout';

export { UNCONFIRMED_CLOSE_TIME };

/** Default clock when a caller omits `nowMs`: every normal closed bar is confirmed, while a bar
 * explicitly marked with `UNCONFIRMED_CLOSE_TIME` stays forming. */
export const DEFAULT_NOW_MS = UNCONFIRMED_CLOSE_TIME - 1;

/** What a synthetic bar is drawn as, beyond its open, high, low and close (`BarShape`). */
export type BarShape =
  | { readonly kind: 'ohlc' }
  | { readonly kind: 'kagi'; readonly thick: boolean; readonly switchLevel: number | null }
  | { readonly kind: 'column'; readonly rising: boolean; readonly boxes: number };

/** Shared singleton for OHLC bars to avoid per-bar shape allocation. */
export const OHLC_SHAPE: BarShape = Object.freeze({ kind: 'ohlc' });

/** One constructed bar (`SyntheticBar`). */
export interface SyntheticBar {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
  /** Index of the first source candle that contributed. */
  readonly firstSource: number;
  /** Index of the last source candle that contributed (or the one that completed the bar). */
  readonly lastSource: number;
  /** Open time of the first contributing candle. */
  readonly openTime: number;
  /** Close time of the last contributing candle. */
  readonly closeTime: number;
  readonly confirmed: boolean;
  readonly shape: BarShape;
}

/**
 * Where a build goes on from instead of the first candle: the bars already built, every one of
 * them made of candles before `from` (all those candles' bars), which the build appends to. A
 * live tick changes the forming candle only, so the bars of the candles before it stand (the
 * second charts review's R14).
 */
export interface BuildResume {
  readonly bars: SyntheticBar[];
  readonly from: number;
}

/** Whether `bar` is rising (`SyntheticBar::is_up`). */
export function isSyntheticBarUp(bar: SyntheticBar): boolean {
  return bar.shape.kind === 'column' ? bar.shape.rising : bar.close >= bar.open;
}

/** A constructed series (`SyntheticSeries`). */
export interface SyntheticSeries {
  readonly chartType: ChartType;
  readonly bars: readonly SyntheticBar[];
  /** The brick, reversal, box or range size the construction resolved, where it has one. */
  readonly size: number | null;
  /** How many source candles were read. */
  readonly sourceLen: number;
}

/**
 * The bars as candles, for scripts, indicators and the price scale (`SyntheticSeries::klines`):
 * strictly increasing open times, so bars made from the same source candle stay distinct and
 * ordered. A later bar of the same candle is nudged one millisecond per place; that stays inside
 * the candle's own interval and is only an ordering key. Unconfirmed bars carry
 * `UNCONFIRMED_CLOSE_TIME`.
 */
export function syntheticCandles(series: SyntheticSeries): Candle[] {
  let previous: number | null = null;
  const candles: Candle[] = [];
  for (const bar of series.bars) {
    const openTime: number =
      previous !== null && bar.openTime <= previous ? previous + 1 : bar.openTime;
    previous = openTime;
    candles.push({
      openTime,
      closeTime: bar.confirmed ? Math.max(bar.closeTime, openTime) : UNCONFIRMED_CLOSE_TIME,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
    });
  }
  return candles;
}

/** The index of the candle still forming: the last one, when it has not closed yet (`forming_index`). */
export function formingIndex(source: readonly Candle[], nowMs: number): number | null {
  const last = source.length - 1;
  if (last < 0) {
    return null;
  }
  const candle = source[last];
  return candle !== undefined && candle.closeTime > nowMs ? last : null;
}

/**
 * Writes the prices a candle is taken to have traded through into `out` and returns how many
 * entries were written (`price_path`). Candles do not record trade order, so a rising candle is
 * read as open, low, high, close and a falling one as open, high, low, close. With `close`, only
 * the close counts.
 */
export function fillPricePath(
  bar: Candle,
  source: ConstructionSource,
  out: [number, number, number, number],
): number {
  if (source === 'close') {
    out[0] = bar.close;
    return 1;
  }
  if (bar.close >= bar.open) {
    out[0] = bar.open;
    out[1] = bar.low;
    out[2] = bar.high;
    out[3] = bar.close;
    return 4;
  }
  out[0] = bar.open;
  out[1] = bar.high;
  out[2] = bar.low;
  out[3] = bar.close;
  return 4;
}

/**
 * Relative slack so a price that lands on a threshold in decimal but a hair under it in binary
 * still counts as reaching it (`tolerance`).
 */
export function tolerance(size: number): number {
  return size * 1e-9;
}
