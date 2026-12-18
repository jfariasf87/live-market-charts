import { describe, expect, it } from 'vitest';
import { CloseToError, closeTo, DEFAULT_TOLERANCE, isClose, ulpDistance } from './index.ts';

/** The next double up from `value`. */
function nextUp(value: number, steps = 1): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  view.setBigInt64(0, view.getBigInt64(0) + BigInt(steps));
  return view.getFloat64(0);
}

describe('ulpDistance', () => {
  it('counts the doubles between two values', () => {
    expect(ulpDistance(1, 1)).toBe(0);
    expect(ulpDistance(1, nextUp(1))).toBe(1);
    expect(ulpDistance(nextUp(1, 7), 1)).toBe(7);
    expect(ulpDistance(0.1 + 0.2, 0.3)).toBe(1);
  });

  it('puts both zeros in one place and counts across zero', () => {
    expect(ulpDistance(0, -0)).toBe(0);
    expect(ulpDistance(Number.MIN_VALUE, -Number.MIN_VALUE)).toBe(2);
    expect(ulpDistance(-1, -nextUp(1))).toBe(1);
  });

  it('keeps two NaNs together and a NaN away from every number', () => {
    expect(ulpDistance(Number.NaN, Number.NaN)).toBe(0);
    expect(ulpDistance(Number.NaN, 1)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('isClose', () => {
  it('takes either bound of the default tolerance', () => {
    expect(DEFAULT_TOLERANCE).toEqual({ ulps: 4, rel: 1e-12 });
    expect(isClose(1, nextUp(1, 4))).toBe(true);
    expect(isClose(1, 1 + 1e-13)).toBe(true);
    expect(isClose(1, 1 + 1e-11)).toBe(false);
    expect(isClose(0, 1e-300)).toBe(false);
  });

  it('allows nothing a tolerance leaves out', () => {
    expect(isClose(1, nextUp(1), {})).toBe(false);
    expect(isClose(1, nextUp(1), { ulps: 1 })).toBe(true);
    expect(isClose(0, 1e-300, { abs: 1e-200 })).toBe(true);
  });

  it('matches infinities only with themselves and NaN with NaN', () => {
    expect(isClose(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(true);
    expect(isClose(Number.POSITIVE_INFINITY, Number.MAX_VALUE)).toBe(false);
    expect(isClose(Number.NaN, Number.NaN)).toBe(true);
    expect(isClose(Number.NaN, 0)).toBe(false);
  });
});

describe('closeTo', () => {
  it('passes close values and lists of them', () => {
    expect(() => closeTo(0.1 + 0.2, 0.3)).not.toThrow();
    expect(() => closeTo(new Float64Array([1, Number.NaN]), [nextUp(1), Number.NaN])).not.toThrow();
  });

  it('throws an assertion error naming the value and the gap', () => {
    let thrown: unknown;
    try {
      closeTo(1.5, 1);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CloseToError);
    const error = thrown as CloseToError;
    expect(error.name).toBe('AssertionError');
    expect(error.message).toContain('expected 1.5 to be close to 1: ');
    expect(error.actual).toBe('1.5');
    expect(error.expected).toBe('1');
  });

  it('names the first index of a list that is off, and a length that differs', () => {
    expect(() => closeTo([1, 2, 3], [1, 2, 4])).toThrow(/at index 2/);
    expect(() => closeTo([1, 2], [1, 2, 3])).toThrow('expected 3 values, got 2');
  });
});
