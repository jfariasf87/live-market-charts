import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  decimalPlacesOf,
  plainNumber,
  type RoundingMode,
  roundedText,
  roundToIncrement,
} from './decimal.ts';
import { fixed } from './fixed.ts';

const MODES: readonly RoundingMode[] = [
  'nearest_even',
  'nearest_away',
  'toward_zero',
  'away_from_zero',
];

describe('exact decimal rounding', () => {
  it('writes a number without an exponent, the shortest digits that read back', () => {
    expect(plainNumber(1e-8)).toBe('0.00000001');
    expect(plainNumber(1.5e-7)).toBe('0.00000015');
    expect(plainNumber(1e21)).toBe('1000000000000000000000');
    expect(plainNumber(1.25e22)).toBe('12500000000000000000000');
    expect(plainNumber(-2.5e-9)).toBe('-0.0000000025');
    expect(plainNumber(97_250.57)).toBe('97250.57');
    expect(plainNumber(0.1 + 0.2)).toBe('0.30000000000000004');
  });

  it('reads the decimals an increment is written with, however small', () => {
    expect(decimalPlacesOf(1)).toBe(0);
    expect(decimalPlacesOf(10)).toBe(0);
    expect(decimalPlacesOf(0.5)).toBe(1);
    expect(decimalPlacesOf(0.25)).toBe(2);
    expect(decimalPlacesOf(0.01)).toBe(2);
    expect(decimalPlacesOf(0.000_000_01)).toBe(8);
    // Under a billionth, where a tolerance of 1e-9 read every increment as a whole number.
    expect(decimalPlacesOf(1e-10)).toBe(10);
    expect(decimalPlacesOf(1e-12)).toBe(12);
    expect(decimalPlacesOf(2.5e-13)).toBe(14);
    expect(decimalPlacesOf(0)).toBe(0);
    expect(decimalPlacesOf(-0.01)).toBe(0);
    expect(decimalPlacesOf(Number.NaN)).toBe(0);
    expect(decimalPlacesOf(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('rounds a tie by the decimal value, where the binary value has none', () => {
    // Each of these is stored a hair off the tie; `fixed` follows the hair.
    expect(fixed(1.005, 2)).toBe('1.00');
    expect(fixed(1.015, 2)).toBe('1.01');
    expect(fixed(2.675, 2)).toBe('2.67');
    expect(fixed(0.285, 2)).toBe('0.28');
    expect(roundedText(1.005, 2, 'nearest_even')).toBe('1.00');
    expect(roundedText(1.015, 2, 'nearest_even')).toBe('1.02');
    expect(roundedText(2.675, 2, 'nearest_even')).toBe('2.68');
    expect(roundedText(0.285, 2, 'nearest_even')).toBe('0.28');
    expect(roundedText(0.125, 2, 'nearest_even')).toBe('0.12');
    expect(roundedText(0.135, 2, 'nearest_even')).toBe('0.14');
    expect(roundedText(1234.5, 0, 'nearest_even')).toBe('1234');
    expect(roundedText(1235.5, 0, 'nearest_even')).toBe('1236');
    expect(roundedText(1.005, 2, 'nearest_away')).toBe('1.01');
    expect(roundedText(0.285, 2, 'nearest_away')).toBe('0.29');
    expect(roundedText(1234.5, 0, 'nearest_away')).toBe('1235');
  });

  it('cuts toward zero and covers away from it', () => {
    expect(roundedText(59_898.879, 2, 'toward_zero')).toBe('59898.87');
    expect(roundedText(-59_898.879, 2, 'toward_zero')).toBe('-59898.87');
    expect(roundedText(59_898.871, 2, 'away_from_zero')).toBe('59898.88');
    expect(roundedText(-59_898.871, 2, 'away_from_zero')).toBe('-59898.88');
    expect(roundedText(59_898.87, 2, 'away_from_zero')).toBe('59898.87');
    expect(roundedText(0.999, 0, 'toward_zero')).toBe('0');
    expect(roundedText(0.001, 0, 'away_from_zero')).toBe('1');
  });

  it('pads, keeps the sign, and writes what is not finite as fixed does', () => {
    expect(roundedText(5, 2, 'nearest_even')).toBe('5.00');
    expect(roundedText(0.5, 0, 'nearest_even')).toBe('0');
    expect(roundedText(1.5, 0, 'nearest_even')).toBe('2');
    expect(roundedText(-0.004, 2, 'nearest_even')).toBe('-0.00');
    expect(roundedText(-0, 2, 'nearest_even')).toBe('-0.00');
    expect(roundedText(1e21, 1, 'nearest_even')).toBe('1000000000000000000000.0');
    expect(roundedText(1e-9, 12, 'nearest_even')).toBe('0.000000001000');
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(roundedText(value, 2, 'nearest_even')).toBe(fixed(value, 2));
    }
    expect(() => roundedText(1, -1, 'nearest_even')).toThrow(RangeError);
    expect(() => roundedText(1, 1.5, 'nearest_even')).toThrow(RangeError);
    expect(() => roundedText(1, 101, 'nearest_even')).toThrow(RangeError);
  });

  it('agrees with fixed wherever the double is not a decimal tie', () => {
    // Compared up to the digits the shortest text has: past them `fixed` writes the binary
    // expansion (`…018784`) where this writes the decimal (`…018780`).
    fc.assert(
      fc.property(
        fc.double({ min: -1e12, max: 1e12, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 0, max: 8 }),
        (value, places) => {
          const shortest = plainNumber(Math.abs(value));
          const dot = shortest.indexOf('.');
          const decimals = dot === -1 ? '' : shortest.slice(dot + 1);
          const tie = decimals.length === places + 1 && decimals.endsWith('5');
          fc.pre(!tie && decimals.length >= places);
          expect(roundedText(value, places, 'nearest_even')).toBe(fixed(value, places));
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('puts a value on a grid of increments exactly', () => {
    expect(roundToIncrement(0.1 + 0.2, 0.1, 'nearest_even')).toBe(0.3);
    expect(roundToIncrement(0.1 + 0.2, 0.000_000_01, 'nearest_even')).toBe(0.3);
    expect(roundToIncrement(0.3 - 0.1 - 0.1 - 0.1, 0.000_000_01, 'nearest_even')).toBe(0);
    expect(roundToIncrement(1.1 + 2.2 - 3.3, 0.000_000_01, 'nearest_even')).toBe(0);
    // 0.3 / 0.1 is 2.9999999999999996 in doubles: no step is lost, and none is added.
    expect(roundToIncrement(0.3, 0.1, 'toward_zero')).toBe(0.3);
    expect(roundToIncrement(0.39, 0.1, 'toward_zero')).toBe(0.3);
    expect(roundToIncrement(0.31, 0.1, 'away_from_zero')).toBe(0.4);
    expect(roundToIncrement(4.35, 0.01, 'toward_zero')).toBe(4.35);
    expect(roundToIncrement(1.005, 0.01, 'nearest_away')).toBe(1.01);
    expect(roundToIncrement(0.285, 0.01, 'nearest_away')).toBe(0.29);
    expect(roundToIncrement(97_250.575, 0.01, 'nearest_away')).toBe(97_250.58);
    expect(roundToIncrement(0.37, 0.25, 'nearest_even')).toBe(0.25);
    expect(roundToIncrement(0.375, 0.25, 'nearest_even')).toBe(0.5);
    expect(roundToIncrement(0.625, 0.25, 'nearest_even')).toBe(0.5);
    expect(roundToIncrement(7, 5, 'nearest_even')).toBe(5);
    expect(roundToIncrement(-0.39, 0.1, 'toward_zero')).toBe(-0.3);
    expect(roundToIncrement(-0.04, 0.1, 'toward_zero')).toBe(0);
    expect(roundToIncrement(123_456_789.123_456_78, 0.000_000_01, 'nearest_even')).toBe(
      123_456_789.123_456_78,
    );
  });

  it('leaves a value alone when there is no grid or no value', () => {
    expect(roundToIncrement(1.234, 0, 'nearest_even')).toBe(1.234);
    expect(roundToIncrement(1.234, -0.01, 'nearest_even')).toBe(1.234);
    expect(roundToIncrement(1.234, Number.NaN, 'nearest_even')).toBe(1.234);
    expect(roundToIncrement(Number.NaN, 0.01, 'nearest_even')).toBeNaN();
    expect(roundToIncrement(Number.POSITIVE_INFINITY, 0.01, 'toward_zero')).toBe(
      Number.POSITIVE_INFINITY,
    );
  });

  it('lands on the grid whatever the mode, and never past the neighbours', () => {
    const increments = [1, 0.5, 0.25, 0.1, 0.01, 0.001, 0.000_000_01] as const;
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 100_000, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom(...increments),
        fc.constantFrom(...MODES),
        (value, increment, mode) => {
          const result = roundToIncrement(value, increment, mode);
          // A value on the grid stays where it is.
          expect(roundToIncrement(result, increment, mode)).toBe(result);
          expect(Math.abs(result - value)).toBeLessThanOrEqual(increment * (1 + 1e-9));
          if (mode === 'toward_zero') expect(result).toBeLessThanOrEqual(value);
          if (mode === 'away_from_zero') expect(result).toBeGreaterThanOrEqual(value);
        },
      ),
      { numRuns: 2000 },
    );
  });
});
