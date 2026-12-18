// Ported from DegenView src/model/chart/price_format.rs (GPL-3.0-only).
import { CHART_STYLE_DEFAULTS, SMALL_PRICES } from '@md/protocol/layout';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  autoPlaces,
  formatPrice,
  formatPriceTick,
  formatStudyValue,
  PRICE_FORMAT_AUTO,
  type PriceFormat,
  placesForStep,
  priceFormatOf,
  SMALL_PRICES_EXAMPLE,
  SMALL_PRICES_LABEL,
} from './index.ts';

const AUTO = PRICE_FORMAT_AUTO;

function pinned(places: number): PriceFormat {
  return { decimals: places, small: 'zero_count' };
}

function written(decimals: number | undefined): PriceFormat {
  return { decimals, small: 'decimals' };
}

describe('price_format', () => {
  // Differs from DegenView on purpose (docs/values.md, V1.1): from 1,000 up DegenView prints no
  // decimals (`67,432`, `1,000`, `1,234,568`); a price here keeps its cents.
  it('automatic_precision_keeps_four_significant_digits_under_one', () => {
    expect(formatPrice(AUTO, 67_432.19)).toBe('67,432.19');
    expect(formatPrice(AUTO, 1_000.0)).toBe('1,000.00');
    expect(formatPrice(AUTO, 999.994)).toBe('999.99');
    expect(formatPrice(AUTO, 45.231)).toBe('45.23');
    expect(formatPrice(AUTO, 1.0)).toBe('1.00');
    expect(formatPrice(AUTO, 0.999)).toBe('0.9990');
    expect(formatPrice(AUTO, 0.5)).toBe('0.5000');
    expect(formatPrice(AUTO, 0.123_456)).toBe('0.1235');
    expect(formatPrice(AUTO, 0.1)).toBe('0.1000');
    expect(formatPrice(AUTO, 0.056_78)).toBe('0.05678');
    expect(formatPrice(AUTO, 0.058_641)).toBe('0.05864');
    expect(formatPrice(AUTO, 0.01)).toBe('0.01000');
    expect(formatPrice(AUTO, 0.009_1)).toBe('0.009100');
    expect(formatPrice(AUTO, 0.003_14)).toBe('0.003140');
    expect(formatPrice(AUTO, 0.001_234_6)).toBe('0.001235');
    expect(formatPrice(AUTO, 1_234_567.8)).toBe('1,234,567.80');
  });

  it('every_automatic_label_below_a_thousand_has_the_places_of_its_size', () => {
    // The places only ever grow as the price shrinks, so a fall never loses a digit.
    let last = 0;
    for (let exponent = 3; exponent >= -30; exponent -= 1) {
      const places = autoPlaces(10 ** (exponent / 10));
      expect(places, `${exponent}: ${places} < ${last}`).toBeGreaterThanOrEqual(last);
      last = places;
    }
  });

  // Differs from DegenView on purpose (docs/values.md, V7.1): it writes three digits after the
  // zeros (`0.0₅278`, `0.0₄123`); four are kept here, as four significant digits are below 1.
  it('a_tiny_price_counts_its_zeros', () => {
    expect(formatPrice(AUTO, 0.000_002_78)).toBe('0.0₅2780');
    expect(formatPrice(AUTO, 0.000_9)).toBe('0.0₃9000');
    expect(formatPrice(AUTO, 0.000_012_34)).toBe('0.0₄1234');
    expect(formatPrice(AUTO, 0.000_000_000_5)).toBe('0.0₉5000');
    expect(formatPrice(AUTO, 1.5e-120)).toBe('0.0₁₁₉1500');
  });

  it('counted_zeros_roll_over_instead_of_printing_a_fifth_digit', () => {
    // 0.000999999 rounds to 0.001000: two zeros and 1000, as the Swift loop's overflow branch.
    expect(formatPrice(AUTO, 0.000_999_999)).toBe('0.0₂1000');
    expect(formatPrice(AUTO, 0.000_099_999_9)).toBe('0.0₃1000');
    expect(formatPrice(AUTO, 0.000_1)).toBe('0.0₃1000');
    // What three digits rounded away is now shown.
    expect(formatPrice(AUTO, 0.000_999_9)).toBe('0.0₃9999');
  });

  it('pinned_places_replace_the_automatic_precision', () => {
    expect(formatPrice(pinned(0), 67_432.19)).toBe('67,432');
    expect(formatPrice(pinned(3), 67_432.19)).toBe('67,432.190');
    expect(formatPrice(pinned(2), 1_234_567.891)).toBe('1,234,567.89');
    expect(formatPrice(pinned(6), 0.5)).toBe('0.500000');
    expect(formatPrice(pinned(2), 0.0)).toBe('0.00');
    expect(formatPrice(pinned(40), 1.5)).toBe('1.500000000000');
  });

  it('a_pinned_chart_still_counts_the_zeros_of_a_tiny_price_as_swift_does', () => {
    expect(formatPrice(pinned(2), 0.000_002_78)).toBe('0.0₅2780');
    expect(formatPrice(pinned(8), 0.000_002_78)).toBe('0.0₅2780');
  });

  it('writing_the_zeros_out_follows_the_places_or_the_magnitude', () => {
    expect(formatPrice(written(8), 0.000_002_78)).toBe('0.00000278');
    expect(formatPrice(written(4), 0.000_002_78)).toBe('0.0000');
    expect(formatPrice(written(undefined), 0.000_002_78)).toBe('0.000002780');
    expect(formatPrice(written(undefined), 0.000_000_012_345)).toBe('0.00000001235');
    // A price that would need more than sixteen decimals counts instead.
    expect(formatPrice(written(undefined), 1.2e-20)).toBe('0.0₁₉1200');
    // The prices above 0.001 are not small.
    expect(formatPrice(written(undefined), 0.5)).toBe(formatPrice(AUTO, 0.5));
    expect(formatPrice(written(undefined), 67_432.19)).toBe('67,432.19');
  });

  it('zero_negative_and_not_a_number', () => {
    expect(formatPrice(AUTO, 0.0)).toBe('0');
    expect(formatPrice(AUTO, -0.0)).toBe('0');
    expect(formatPrice(AUTO, -12.3456)).toBe('-12.35');
    expect(formatPrice(AUTO, -0.000_002_78)).toBe('-0.0₅2780');
    expect(formatPrice(pinned(2), -0.001), 'no minus on a zero').toBe('0.00');
    expect(formatPrice(written(2), -0.000_000_1), 'no minus on a zero').toBe('0.00');
    expect(formatPrice(AUTO, Number.NaN)).toBe('—');
    expect(formatPrice(AUTO, Number.POSITIVE_INFINITY)).toBe('—');
  });

  it('ticks_show_the_places_their_step_needs', () => {
    expect(formatPriceTick(AUTO, 67_432.5, 0.5)).toBe('67,432.5');
    expect(formatPriceTick(AUTO, 67_433.0, 0.5)).toBe('67,433.0');
    expect(formatPriceTick(AUTO, 67_432.25, 0.25)).toBe('67,432.25');
    expect(formatPriceTick(AUTO, 67_430.0, 10.0)).toBe('67,430');
    expect(formatPriceTick(AUTO, 12.34, 0.01)).toBe('12.34');
    // Never fewer places than the price's own precision, and never more than pinned.
    expect(formatPriceTick(AUTO, 1.5, 0.5)).toBe('1.50');
    expect(formatPriceTick(pinned(1), 67_432.26, 0.25)).toBe('67,432.3');
    // A tiny price does not take decimals from its step.
    expect(formatPriceTick(AUTO, 0.000_002_78, 0.000_000_1)).toBe('0.0₅2780');
  });

  it('an_axis_below_one_keeps_its_places_across_a_decade', () => {
    // 0.11 and 0.09 sit on one axis: the column must not go from two places to three.
    const labels = [0.11, 0.1, 0.09, 0.08].map((value) => formatPriceTick(AUTO, value, 0.01));
    expect(labels).toEqual(['0.1100', '0.1000', '0.0900', '0.0800']);
    // A finer step is not cut to the coarser column.
    expect(formatPriceTick(AUTO, 0.058_5, 0.000_5)).toBe('0.05850');
    expect(formatPriceTick(AUTO, 0.058_55, 0.000_05)).toBe('0.05855');
  });

  it('the_step_places', () => {
    expect(placesForStep(5.0)).toBe(0);
    expect(placesForStep(0.5)).toBe(1);
    expect(placesForStep(0.25)).toBe(2);
    expect(placesForStep(0.02)).toBe(2);
    expect(placesForStep(2.5)).toBe(1);
    expect(placesForStep(0.0)).toBe(0);
    expect(placesForStep(Number.NaN)).toBe(0);
  });

  it('the_settings_examples_are_what_the_formatter_writes', () => {
    for (const style of SMALL_PRICES) {
      const format: PriceFormat = { decimals: undefined, small: style };
      expect(formatPrice(format, 0.000_002_784)).toBe(SMALL_PRICES_EXAMPLE[style]);
    }
  });

  it('the_style_reads_as_snake_case_and_defaults_to_counting', () => {
    // The protocol's `SmallPrices` is the stored name itself.
    expect(JSON.stringify(SMALL_PRICES[1])).toBe('"decimals"');
    expect(CHART_STYLE_DEFAULTS.axisSmallPrices).toBe('zero_count');
    expect(PRICE_FORMAT_AUTO.small).toBe('zero_count');
  });
});

describe('price_format, beyond the Rust suite', () => {
  it('reads a chart style, its absent fields at their defaults', () => {
    expect(priceFormatOf({})).toEqual({ decimals: undefined, small: 'zero_count' });
    expect(priceFormatOf({ axisDecimals: 4, axisSmallPrices: 'decimals' })).toEqual({
      decimals: 4,
      small: 'decimals',
    });
  });

  it('names each small-price style for the settings sheet', () => {
    expect(SMALL_PRICES.map((style) => SMALL_PRICES_LABEL[style])).toEqual([
      'Count the zeros',
      'Write out the zeros',
    ]);
  });

  const finitePrice = fc.double({
    min: -1e15,
    max: 1e15,
    noNaN: true,
    noDefaultInfinity: true,
  });
  const anyFormat = fc.record({
    decimals: fc.option(fc.integer({ min: 0, max: 12 }), { nil: undefined }),
    small: fc.constantFrom(...SMALL_PRICES),
  });

  it('keeps the cents of a price from 1 up, however large', () => {
    // What the live app showed for Binance BTCUSDT against TradingView's 59,188.01 and 59,193.91.
    expect(formatPrice(AUTO, 59_188.01)).toBe('59,188.01');
    expect(formatPrice(AUTO, 59_193.91)).toBe('59,193.91');
    expect(formatPrice(AUTO, 59_200)).toBe('59,200.00');
    expect(formatPrice(AUTO, 1_659.67)).toBe('1,659.67');
    // Two prices a cent apart never read the same, on either side of 1,000.
    expect(formatPrice(AUTO, 999.99)).toBe('999.99');
    expect(formatPrice(AUTO, 1_000.01)).toBe('1,000.01');
    expect(formatPrice(AUTO, 999.995)).toBe('1,000.00');
  });

  it('keeps four significant digits of a price just under 1 and of a tiny one', () => {
    // With the places taken from three digits, 0.9996 read `1.000` and 0.00001437 `0.0₄144`.
    expect(formatPrice(AUTO, 0.999_6)).toBe('0.9996');
    expect(formatPrice(AUTO, 0.099_96)).toBe('0.09996');
    expect(formatPrice(AUTO, 0.999_96)).toBe('1.000');
    expect(formatPrice(AUTO, 0.000_014_37)).toBe('0.0₄1437');
    expect(formatPrice(AUTO, 0.000_014_41)).toBe('0.0₄1441');
    expect(formatPrice(AUTO, 0.000_999_96)).toBe('0.0₂1000');
  });

  it('gives a price two places from 1 up and none fewer below', () => {
    fc.assert(
      fc.property(fc.double({ min: 1, max: 1e15, noNaN: true }), (value) => {
        expect(autoPlaces(value)).toBe(2);
        expect(formatPrice(AUTO, value)).toMatch(/^[\d,]+\.\d{2}$/);
      }),
      { numRuns: 500 },
    );
  });

  it('keeps an axis level and a study value free of decimals from 1,000', () => {
    expect(formatPriceTick(AUTO, 60_000, 1_000)).toBe('60,000');
    expect(formatPriceTick(AUTO, 59_500, 500)).toBe('59,500');
    expect(formatStudyValue(1_234_567.8)).toBe('1,234,568');
    expect(formatStudyValue(1_000)).toBe('1,000');
    expect(formatStudyValue(56.789)).toBe('56.79');
    expect(formatStudyValue(-0.5864)).toBe('-0.5864');
    expect(formatStudyValue(0.000_002_78)).toBe('0.0₅2780');
    expect(formatStudyValue(0)).toBe('0');
    expect(formatStudyValue(-0.0)).toBe('0');
    expect(formatStudyValue(Number.NaN)).toBe('—');
    expect(formatStudyValue(Number.NEGATIVE_INFINITY)).toBe('—');
  });

  it('writes a negative price as its magnitude with a minus, unless it rounds to nothing', () => {
    fc.assert(
      fc.property(anyFormat, finitePrice, (format, value) => {
        const positive = formatPrice(format, Math.abs(value));
        const negative = formatPrice(format, -Math.abs(value));
        expect(negative).toBe(/[1-9]/.test(positive) ? `-${positive}` : positive);
      }),
      { numRuns: 2000 },
    );
  });
});
