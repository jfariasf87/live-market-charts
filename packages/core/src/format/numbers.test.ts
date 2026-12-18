import { describe, expect, it } from 'vitest';
import { fixed } from './fixed.ts';
import { compact, parseDecimalText, printsNonZero, unsignedZero } from './numbers.ts';

describe('number texts', () => {
  it('knows a text that shows nothing but zero', () => {
    expect(printsNonZero('0.00')).toBe(false);
    expect(printsNonZero('-0.00')).toBe(false);
    expect(printsNonZero('0')).toBe(false);
    expect(printsNonZero('')).toBe(false);
    expect(printsNonZero('0.01')).toBe(true);
    expect(printsNonZero('1,000.00')).toBe(true);
    expect(printsNonZero('-$0.10')).toBe(true);
  });

  it('takes the minus off a zero and off nothing else', () => {
    expect(unsignedZero('-0.00')).toBe('0.00');
    expect(unsignedZero('-0')).toBe('0');
    expect(unsignedZero('0.00')).toBe('0.00');
    expect(unsignedZero('-0.01')).toBe('-0.01');
    expect(unsignedZero('-12.50')).toBe('-12.50');
    expect(unsignedZero('12.50')).toBe('12.50');
  });

  const twoPlaces = (scaled: number): string => fixed(scaled, 2);

  it('writes a number in the largest unit it reaches', () => {
    expect(compact(1_234, twoPlaces)).toBe('1.23K');
    expect(compact(5_600_000, twoPlaces)).toBe('5.60M');
    expect(compact(7_000_000_000, twoPlaces)).toBe('7.00B');
    expect(compact(2_000_000_000_000, twoPlaces)).toBe('2.00T');
    expect(compact(999, twoPlaces)).toBe('999.00');
    expect(compact(-1_500, twoPlaces)).toBe('-1.50K');
    expect(compact(1_000, twoPlaces)).toBe('1.00K');
  });

  it('chooses the unit after rounding, so none reaches a thousand', () => {
    expect(compact(999_994, twoPlaces)).toBe('999.99K');
    expect(compact(999_995, twoPlaces)).toBe('1.00M');
    expect(compact(999_999, twoPlaces)).toBe('1.00M');
    expect(compact(999_999_999, twoPlaces)).toBe('1.00B');
    expect(compact(999.995, twoPlaces)).toBe('1.00K');
    expect(compact(999.994, twoPlaces)).toBe('999.99');
    expect(compact(-999_999, twoPlaces)).toBe('-1.00M');
    // Nothing is larger than the largest unit.
    expect(compact(999_999_999_999_999, twoPlaces)).toBe('1000.00T');
  });

  it('keeps to the units it is given, and reads a grouped number', () => {
    const units = [
      [1_000_000, 'M'],
      [1_000, 'K'],
    ] as const;
    expect(compact(5_000_000_000, twoPlaces, units)).toBe('5000.00M');
    expect(compact(999_999, twoPlaces, units)).toBe('1.00M');
    expect(compact(1_234, twoPlaces, [])).toBe('1234.00');
    const grouped = (scaled: number): string => (scaled >= 999.995 ? '1,000.00' : fixed(scaled, 2));
    expect(compact(999_999, grouped)).toBe('1.00M');
  });

  it('reads a decimal a machine wrote, and nothing else', () => {
    expect(parseDecimalText('59190.01')).toBe(59_190.01);
    expect(parseDecimalText(' 59190.01\t')).toBe(59_190.01);
    expect(parseDecimalText('-0.5')).toBe(-0.5);
    expect(parseDecimalText('+7')).toBe(7);
    expect(parseDecimalText('.5')).toBe(0.5);
    expect(parseDecimalText('5.')).toBe(5);
    expect(parseDecimalText('1e5')).toBe(100_000);
    expect(parseDecimalText('2.5E-7')).toBe(2.5e-7);
    expect(parseDecimalText('0')).toBe(0);
    for (const bad of ['', ' ', '.', 'e5', '1e', '1.2.3', '1,5', '1 000', '--1', '+-1']) {
      expect(parseDecimalText(bad), JSON.stringify(bad)).toBeUndefined();
    }
    for (const bad of ['0x10', '0b11', '0o7', 'Infinity', '-Infinity', 'NaN', '12abc', '1_000']) {
      expect(parseDecimalText(bad), bad).toBeUndefined();
    }
    // Too large for a double is not a number either.
    expect(parseDecimalText('1e400')).toBeUndefined();
  });
});
