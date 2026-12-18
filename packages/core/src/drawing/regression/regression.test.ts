// Ported from DegenView src/model/drawings/regression.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import {
  barSpan,
  fitBarsRegression,
  fitRegression,
  type RegressionBar,
  regressionBandAt,
  regressionValueAt,
} from './index.ts';

function closeBar(openTime: number, close: number): RegressionBar {
  return {
    openTime,
    open: close - 1,
    high: close + 2,
    low: close - 3,
    close,
  };
}

describe('drawing/regression (DegenView model/drawings/regression.rs)', () => {
  it('a_straight_run_fits_exactly_with_no_spread', () => {
    const fitted = fitRegression([1, 2, 3, 4, 5]);
    expect(fitted).toBeDefined();
    if (!fitted) return;
    expect(Math.abs(fitted.slope - 1)).toBeLessThan(1e-12);
    expect(Math.abs(fitted.intercept - 1)).toBeLessThan(1e-12);
    expect(fitted.sigma).toBeLessThan(1e-12);
    expect(Math.abs(fitted.r - 1)).toBeLessThan(1e-12);
    expect(fitted.count).toBe(5);
    expect(Math.abs(regressionValueAt(fitted, 6) - 7)).toBeLessThan(1e-12);
  });

  it('a_worked_example_matches_the_hand_calculation', () => {
    // y = 2, 4, 5, 4, 5: means 2 and 4; Sxy = 6, Sxx = 10, Syy = 6.
    const fitted = fitRegression([2, 4, 5, 4, 5]);
    expect(fitted).toBeDefined();
    if (!fitted) return;
    expect(Math.abs(fitted.slope - 0.6)).toBeLessThan(1e-12);
    expect(Math.abs(fitted.intercept - 2.8)).toBeLessThan(1e-12);
    // Residuals -0.8, 0.6, 1.0, -0.6, -0.2: squares sum to 2.4; sigma = sqrt(2.4 / 5).
    expect(Math.abs(fitted.sigma - Math.sqrt(0.48))).toBeLessThan(1e-12);
    // R = Sxy / sqrt(Sxx * Syy) = 6 / sqrt(60).
    expect(Math.abs(fitted.r - 6 / Math.sqrt(60))).toBeLessThan(1e-12);
    expect(Math.abs(regressionBandAt(fitted, 0, 2) - (2.8 + 2 * Math.sqrt(0.48)))).toBeLessThan(
      1e-12,
    );
    expect(Math.abs(regressionBandAt(fitted, 0, -2) - (2.8 - 2 * Math.sqrt(0.48)))).toBeLessThan(
      1e-12,
    );
  });

  it('a_falling_run_has_a_negative_slope_and_r', () => {
    const fitted = fitRegression([9, 7, 5, 3]);
    expect(fitted).toBeDefined();
    if (!fitted) return;
    expect(Math.abs(fitted.slope + 2)).toBeLessThan(1e-12);
    expect(Math.abs(fitted.r + 1)).toBeLessThan(1e-12);
  });

  it('a_flat_run_has_zero_slope_zero_sigma_and_no_correlation', () => {
    const fitted = fitRegression([5, 5, 5]);
    expect(fitted).toBeDefined();
    if (!fitted) return;
    expect([fitted.slope, fitted.sigma, fitted.r]).toEqual([0, 0, 0]);
    expect(fitted.intercept).toBe(5);
  });

  it('too_few_or_unusable_values_fit_nothing', () => {
    expect(fitRegression([])).toBeUndefined();
    expect(fitRegression([3])).toBeUndefined();
    expect(fitRegression([1, Number.NaN])).toBeUndefined();
    expect(fitRegression([1, Number.POSITIVE_INFINITY])).toBeUndefined();
    expect(fitRegression([1, 2])).toBeDefined();
  });

  it('a_large_price_level_does_not_cost_the_small_differences', () => {
    const base = 1e12;
    const fitted = fitRegression([base, base + 1, base + 2, base + 3]);
    expect(fitted).toBeDefined();
    if (!fitted) return;
    expect(Math.abs(fitted.slope - 1)).toBeLessThan(1e-3);
    expect(fitted.sigma).toBeLessThan(1e-3);
  });

  it('the_span_is_the_bars_the_times_fall_on_in_either_order', () => {
    const bars = Array.from({ length: 10 }, (_, i) => closeBar(i * 60_000, 100));
    expect(barSpan(bars, 65_000, 305_000)).toEqual([1, 5]);
    expect(barSpan(bars, 305_000, 65_000)).toEqual([1, 5]);
    // On a bar's open time exactly: that bar.
    expect(barSpan(bars, 120_000, 240_000)).toEqual([2, 4]);
    // Outside the data: clamped to the ends.
    expect(barSpan(bars, -1_000_000, 99_000_000)).toEqual([0, 9]);
    expect(barSpan([], 0, 1)).toBeUndefined();
  });

  it('a_run_is_fitted_to_its_source_and_includes_both_ends', () => {
    const bars = [10, 12, 14, 16].map((close, i) => closeBar(i * 60_000, close));
    const close = fitBarsRegression(bars, 0, 180_000, 'close', false);
    expect(close).toBeDefined();
    if (!close) return;
    expect(close.count).toBe(4);
    expect(Math.abs(close.slope - 2)).toBeLessThan(1e-12);
    expect(Math.abs(close.intercept - 10)).toBeLessThan(1e-12);
    // The high is two above the close: the same slope, shifted up.
    const high = fitBarsRegression(bars, 0, 180_000, 'high', false);
    expect(high).toBeDefined();
    if (!high) return;
    expect(Math.abs(high.intercept - 12)).toBeLessThan(1e-12);
    // Both times on one bar: nothing to fit.
    expect(fitBarsRegression(bars, 60_000, 90_000, 'close', false)).toBeUndefined();
  });

  it('a_logarithmic_fit_is_a_constant_growth_rate', () => {
    const prices = [100, 110, 121, 133.1];
    const bars = prices.map((close, i) => closeBar(i * 60_000, close));
    const fitted = fitBarsRegression(bars, 0, 180_000, 'close', true);
    expect(fitted).toBeDefined();
    if (!fitted) return;
    expect(fitted.log).toBe(true);
    expect(Math.abs(fitted.slope - Math.log(1.1))).toBeLessThan(1e-9);
    expect(Math.abs(regressionValueAt(fitted, 3) - 133.1)).toBeLessThan(1e-6);
    expect(fitted.sigma).toBeLessThan(1e-9);
    // A price that is not positive cannot be fitted in logs.
    const broken = bars.map((bar, i) => (i === 1 ? { ...bar, close: 0 } : bar));
    expect(fitBarsRegression(broken, 0, 180_000, 'close', true)).toBeUndefined();
  });
});
