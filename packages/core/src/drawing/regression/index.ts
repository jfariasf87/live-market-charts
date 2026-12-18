// Ported from DegenView src/model/drawings/regression.rs and src/model/chart/kind.rs
// (`PriceSource::value`, GPL-3.0-only).
// Ordinary least-squares line, population standard deviation bands and Pearson's R over a run of
// bar positions `0..n`, with optional logarithmic fitting on `ln(price)`.
import type { Candle } from '@md/protocol/base';
import type { PriceSource } from '@md/protocol/layout';

/** The bar fields read when fitting a regression. */
export type RegressionBar = Pick<Candle, 'openTime' | 'open' | 'high' | 'low' | 'close'>;

/** The fitted line of a run of bars (`Regression`). */
export type Regression = {
  readonly slope: number;
  readonly intercept: number;
  /** The standard deviation of the prices around the line (in `ln` units when `log`). */
  readonly sigma: number;
  /**
   * Pearson's correlation coefficient of the price with the bar position, `0` for a run whose
   * prices do not vary.
   */
  readonly r: number;
  readonly count: number;
  /** Fitted on `ln(price)`; `regressionValueAt` and `regressionBandAt` turn results back into prices. */
  readonly log: boolean;
};

/** Evaluates `source` on one bar (`PriceSource::value`). */
export function priceSourceValue(
  source: PriceSource,
  bar: Pick<Candle, 'open' | 'high' | 'low' | 'close'>,
): number {
  switch (source) {
    case 'open':
      return bar.open;
    case 'high':
      return bar.high;
    case 'low':
      return bar.low;
    case 'close':
      return bar.close;
    case 'hl2':
      return (bar.high + bar.low) / 2;
    case 'hlc3':
      return (bar.high + bar.low + bar.close) / 3;
    case 'ohlc4':
      return (bar.open + bar.high + bar.low + bar.close) / 4;
  }
}

function unproject(regression: Regression, fitted: number): number {
  return regression.log ? Math.exp(fitted) : fitted;
}

/** The base line's price at bar position `x` (which may lie outside the run). */
export function regressionValueAt(regression: Regression, x: number): number {
  return unproject(regression, regression.intercept + regression.slope * x);
}

/** The price `deviations` sigmas from the base line at bar position `x`. */
export function regressionBandAt(regression: Regression, x: number, deviations: number): number {
  return unproject(
    regression,
    regression.intercept + regression.slope * x + deviations * regression.sigma,
  );
}

/**
 * Fits a line through `values` taken at positions `0..n`. Returns `undefined` for fewer than two
 * values or any non-finite value. Two passes about the means, so a large price level does not cost
 * the precision of the small differences that matter.
 */
export function fitRegression(values: readonly number[]): Regression | undefined {
  const count = values.length;
  if (count < 2) return undefined;
  let sumY = 0;
  for (let i = 0; i < count; i += 1) {
    const value = values[i];
    if (value === undefined || !Number.isFinite(value)) return undefined;
    sumY += value;
  }
  const n = count;
  const meanX = (n - 1) / 2;
  const meanY = sumY / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < count; i += 1) {
    const dx = i - meanX;
    const dy = (values[i] ?? 0) - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  let residuals = 0;
  for (let i = 0; i < count; i += 1) {
    const miss = (values[i] ?? 0) - (intercept + slope * i);
    residuals += miss * miss;
  }
  const sigma = Math.sqrt(residuals / n);
  let r = 0;
  if (syy > 0) {
    const raw = sxy / Math.sqrt(sxx * syy);
    r = Math.max(-1, Math.min(1, raw));
  }
  return { slope, intercept, sigma, r, count, log: false };
}

/**
 * Index of the first bar in `bars` whose `openTime > time` (Rust's `slice::partition_point`
 * for `|bar| bar.open_time <= time`).
 */
function partitionPoint(bars: readonly Pick<Candle, 'openTime'>[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const bar = bars[mid];
    if (bar !== undefined && bar.openTime <= time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * The bars `fromMs` and `toMs` fall on, as an inclusive `[lo, hi]` index range into `bars`
 * (sorted by `openTime`), whichever order the times come in. A time before the first bar is the
 * first; one after the last is the last. `undefined` for no bars.
 */
export function barSpan(
  bars: readonly Pick<Candle, 'openTime'>[],
  fromMs: number,
  toMs: number,
): readonly [number, number] | undefined {
  if (bars.length === 0) return undefined;
  const barAt = (time: number): number => Math.max(0, partitionPoint(bars, time) - 1);
  const lo = barAt(Math.min(fromMs, toMs));
  const hi = barAt(Math.max(fromMs, toMs));
  return [lo, hi];
}

/**
 * The regression of `source` over the bars `fromMs` and `toMs` fall on. Returns `undefined` when
 * they fall on one bar, or when `log` is enabled and any price is not positive.
 */
export function fitBarsRegression(
  bars: readonly RegressionBar[],
  fromMs: number,
  toMs: number,
  source: PriceSource,
  log: boolean,
): Regression | undefined {
  const span = barSpan(bars, fromMs, toMs);
  if (!span) return undefined;
  const [lo, hi] = span;
  const values: number[] = [];
  for (let i = lo; i <= hi; i += 1) {
    const bar = bars[i];
    if (!bar) return undefined;
    const value = priceSourceValue(source, bar);
    if (log) {
      if (value <= 0) return undefined;
      values.push(Math.log(value));
    } else {
      values.push(value);
    }
  }
  const fitted = fitRegression(values);
  if (!fitted) return undefined;
  return { ...fitted, log };
}
