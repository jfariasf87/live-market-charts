import { describe, expect, it } from 'vitest';
import { finiteNumber, strictNumber } from './numbers.ts';

describe('reading a number an exchange sent', () => {
  it('reads a candle field as the decimal text it is, to the last digit', () => {
    expect(strictNumber('59190.01000000')).toBe(59_190.01);
    expect(strictNumber('0.00001437')).toBe(0.000_014_37);
    expect(strictNumber('58994.00000000')).toBe(58_994);
    expect(strictNumber('-12.5')).toBe(-12.5);
    expect(strictNumber('1e-7')).toBe(1e-7);
    expect(strictNumber('.5')).toBe(0.5);
    expect(strictNumber('5.')).toBe(5);
    expect(String(strictNumber('59190.01000000'))).toBe('59190.01');
  });

  it('refuses a candle field that is not a bare decimal text', () => {
    for (const bad of [
      '',
      ' ',
      ' 1',
      '1 ',
      '1\n',
      '0x10',
      '0b11',
      'Infinity',
      '-Infinity',
      'NaN',
    ]) {
      expect(strictNumber(bad), JSON.stringify(bad)).toBeUndefined();
    }
    for (const bad of ['1,5', '1.2.3', '1e', 'e5', '--1', '1_000', 'abc', '12abc']) {
      expect(strictNumber(bad), bad).toBeUndefined();
    }
    for (const bad of [59_190.01, null, undefined, true, [], {}, 1n]) {
      expect(strictNumber(bad), String(bad)).toBeUndefined();
    }
  });

  it('reads a quote field sent as a number or as text, blanks dropped', () => {
    expect(finiteNumber(59_190.01)).toBe(59_190.01);
    expect(finiteNumber('59190.01')).toBe(59_190.01);
    expect(finiteNumber(' 59190.01\n')).toBe(59_190.01);
    expect(finiteNumber(0)).toBe(0);
    expect(finiteNumber('0')).toBe(0);
    expect(finiteNumber('-0.5')).toBe(-0.5);
  });

  it('refuses a quote field with no finite decimal in it, and never reads one as zero', () => {
    for (const bad of ['', '   ', '0x10', 'Infinity', 'NaN', '1,5', 'abc', '12abc']) {
      expect(finiteNumber(bad), JSON.stringify(bad)).toBeUndefined();
    }
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(finiteNumber(bad), String(bad)).toBeUndefined();
    }
    for (const bad of [null, undefined, true, false, [], {}, 1n]) {
      expect(finiteNumber(bad), String(bad)).toBeUndefined();
    }
  });
});
