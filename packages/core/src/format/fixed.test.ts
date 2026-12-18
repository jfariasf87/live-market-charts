// Ported from DegenView src/format.rs (GPL-3.0-only).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fixed } from './fixed.ts';

/**
 * Rust's `{:.digits$}` worked out from the double's exact binary value with BigInt, independently
 * of `toFixed`: `|value| = mantissa · 2^exponent`, scaled by `10^digits`, rounded half to even.
 */
function reference(value: number, digits: number): string {
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, value);
  const high = bits.getUint32(0);
  const low = bits.getUint32(4);
  const negative = high >>> 31 === 1;
  const biased = (high >>> 20) & 0x7ff;
  const fraction = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
  const mantissa = biased === 0 ? fraction : fraction | (1n << 52n);
  const exponent = (biased === 0 ? 1 : biased) - 1075;
  const scale = 10n ** BigInt(digits);
  let rounded: bigint;
  if (exponent >= 0) {
    rounded = (mantissa << BigInt(exponent)) * scale;
  } else {
    const numerator = mantissa * scale;
    const denominator = 1n << BigInt(-exponent);
    const quotient = numerator / denominator;
    const twice = 2n * (numerator % denominator);
    const roundUp = twice > denominator || (twice === denominator && quotient % 2n === 1n);
    rounded = roundUp ? quotient + 1n : quotient;
  }
  const text = rounded.toString().padStart(digits + 1, '0');
  const point = text.length - digits;
  const body = digits === 0 ? text : `${text.slice(0, point)}.${text.slice(point)}`;
  return `${negative ? '-' : ''}${body}`;
}

describe('fixed', () => {
  it("writes what Rust's {:.N} writes, exact ties to the even digit", () => {
    // Expected values printed by rustc 1.100 with `format!("{v:.n$}")`.
    const cases: readonly (readonly [number, number, string])[] = [
      [0.125, 2, '0.12'],
      [0.375, 2, '0.38'],
      [-0.125, 2, '-0.12'],
      [-0.0, 2, '-0.00'],
      [2.5, 0, '2'],
      [9.5, 0, '10'],
      [1000.125, 2, '1000.12'],
      [1.03125, 4, '1.0312'],
      [10234.5, 0, '10234'],
      [2 ** -13, 12, '0.000122070312'],
      [2.25, 1, '2.2'],
      // Not ties: the double sits just below the decimal written in the source.
      [1.005, 2, '1.00'],
      [0.1 + 0.2, 12, '0.300000000000'],
      [67_432.199, 2, '67432.20'],
    ];
    for (const [value, digits, text] of cases) {
      expect(fixed(value, digits), `${value} to ${digits}`).toBe(text);
    }
  });

  it('writes infinities, huge values, negative zero and not-a-number as Rust does', () => {
    expect(fixed(Number.POSITIVE_INFINITY, 2)).toBe('inf');
    expect(fixed(Number.NEGATIVE_INFINITY, 0)).toBe('-inf');
    expect(fixed(Number.NaN, 3)).toBe('NaN');
    expect(fixed(1e21, 2)).toBe('1000000000000000000000.00');
    expect(fixed(-1e30, 0)).toBe('-1000000000000000019884624838656');
    expect(fixed(-0.001, 2)).toBe('-0.00');
    expect(fixed(-0, 0)).toBe('-0');
    expect(fixed(3.5, 0)).toBe('4');
  });

  it('refuses a number of places it cannot write', () => {
    for (const digits of [-1, 1.5, 101, Number.NaN]) {
      expect(() => fixed(1, digits), String(digits)).toThrow(RangeError);
    }
  });

  it('matches the exact decimal of every double, ties to even', () => {
    const anyDouble = fc.double({ noNaN: true, noDefaultInfinity: true });
    // `odd / 2^(digits+1)` is exactly halfway between two values of `digits` places.
    const tie = fc
      .tuple(fc.integer({ min: 0, max: 20 }), fc.integer({ min: -(2 ** 40), max: 2 ** 40 }))
      .map(([digits, k]) => [(2 * k + 1) / 2 ** (digits + 1), digits] as const);
    const plain = fc.tuple(anyDouble, fc.integer({ min: 0, max: 30 }));
    fc.assert(
      fc.property(fc.oneof(tie, plain), ([value, digits]) => {
        expect(fixed(value, digits)).toBe(reference(value, digits));
      }),
      { numRuns: 2000 },
    );
  });
});
