// Ported from DegenView src/model/overlay/align.rs (GPL-3.0-only).
// Putting a comparison market's candles on the chart's bars. Pure.
//
// The chart's bars are the time axis. An overlay candle belongs to the bar whose span holds the
// candle's *midpoint*, never to the bar at the same index and not to the bar with the same open
// time: providers stamp the same day differently (Alpaca's daily bar opens at New York midnight,
// a crypto day at 00:00 UTC), and matching open times would put one a day off. A bar's span runs
// from its open to the earlier of the next bar's open and one nominal bar length later, so a
// market with weekend gaps does not take a neighbouring market's weekend.
//
// A market drawn as a line (a prediction market) has points, not candles: each opens and closes at
// the same instant, the price at that moment (Kalshi stamps a period's price at its end). A point
// goes on the bar that holds its instant, and one exactly on a bar's open on the bar that ends
// there: adding half a bar to it would put it on the next bar (the second charts review's R8). That
// is a rule of line sources, said by the caller (`AlignKind`), not read off the data.
//
// A bar no candle lands on is `null`: nothing is carried forward and nothing is invented.
//
// Only the bars in view are aligned (`range`), so the cost follows the screen, not the history the
// chart holds.
import type { Candle } from '@md/protocol/base';
import type { PriceSource } from '@md/protocol/layout';
import { priceSourceValue } from '../kind/index.ts';

/** The values of one overlay on a run of the chart's bars, `null` where it has no candle. */
export type Aligned = (number | null)[];

/** Half-open bar index range `[start, end)` into the chart's bars. */
export interface BarRange {
  readonly start: number;
  readonly end: number;
}

/**
 * What the overlay's candles are: `candles`, each on the bar that holds its midpoint, or a line
 * source's (`isLineChartSource`), whose points (a close time equal to the open time) go on the bar
 * that holds their instant.
 */
export type AlignKind = 'candles' | 'line';

/**
 * The bar of `bars` (ascending) whose span holds `at`, if any: from its open on, or with
 * `closing` (a point's instant) after its open and up to its end, so a point on a bar's open is
 * the bar's before.
 */
function barOf(
  bars: readonly Candle[],
  barMs: number,
  at: number,
  closing: boolean,
): number | null {
  // partition_point(|bar| bar.open_time <= at), or `< at` for a point.
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const bar = bars[mid];
    if (bar !== undefined && (closing ? bar.openTime < at : bar.openTime <= at)) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo === 0) {
    return null;
  }
  const index = lo - 1;
  const bar = bars[index];
  if (bar === undefined) {
    return null;
  }
  const open = bar.openTime;
  const next = bars[index + 1];
  const nominalEnd = open + barMs;
  const end = next !== undefined ? Math.min(next.openTime, nominalEnd) : nominalEnd;
  return (closing ? at <= end : at < end) ? index : null;
}

/**
 * The value a candle contributes: any finite price, zero too (a prediction market that resolved
 * against is worth nothing, and says so), else nothing. DegenView kept positive values alone; here
 * that rule stays where it is needed, in the baseline a ratio divides by (`baseline`) and on a
 * logarithmic axis, which draws a view that reaches zero linear (`canDrawLogarithmic`).
 */
function candleValue(source: PriceSource, candle: Candle): number | null {
  const value = priceSourceValue(source, candle);
  return Number.isFinite(value) ? value : null;
}

/**
 * The overlay's value on each of `bars[range.start..range.end]` (`align`). `barMs` is the chart's
 * nominal bar length and `candleMs` the overlay's (the same timeframe, so equal). `candles` ascend
 * by open time. A bar two candles land on takes the later one. A bar of `range` that does not
 * exist is ignored. `kind` says whether the candles are a line source's points.
 */
export function align(
  bars: readonly Candle[],
  range: BarRange,
  barMs: number,
  candles: readonly Candle[],
  candleMs: number,
  source: PriceSource,
  kind: AlignKind = 'candles',
): Aligned {
  const start = Math.min(Math.max(range.start, 0), bars.length);
  const end = Math.min(Math.max(range.end, start), bars.length);
  const length = end - start;
  const out = new Array<number | null>(length).fill(null);
  if (length === 0 || candles.length === 0) {
    return out;
  }
  const firstBar = bars[start];
  const lastBar = bars[end - 1];
  if (firstBar === undefined || lastBar === undefined) {
    return out;
  }
  const first = firstBar.openTime;
  const after = lastBar.openTime + barMs;
  const halfCandle = Math.trunc(candleMs / 2);

  // partition_point(|c| c.open_time + candle_ms / 2 < first): a point there is before `first` too.
  let from = 0;
  let hi = candles.length;
  while (from < hi) {
    const mid = (from + hi) >>> 1;
    const candle = candles[mid];
    if (candle !== undefined && candle.openTime + halfCandle < first) {
      from = mid + 1;
    } else {
      hi = mid;
    }
  }

  for (let index = from; index < candles.length; index += 1) {
    const candle = candles[index];
    if (candle === undefined) {
      continue;
    }
    const point = kind === 'line' && candle.closeTime === candle.openTime;
    const at = point ? candle.openTime : candle.openTime + halfCandle;
    if (point ? at > after : at >= after) {
      break;
    }
    const barIndex = barOf(bars, barMs, at, point);
    if (barIndex === null || barIndex < start || barIndex >= end) {
      continue;
    }
    const value = candleValue(source, candle);
    if (value !== null) {
      out[barIndex - start] = value;
    }
  }
  return out;
}
