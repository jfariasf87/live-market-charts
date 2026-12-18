// Ported from DegenView src/format.rs (GPL-3.0-only).
// Fixed-place decimals as every DegenView formatter writes them, with Rust's `format!("{:.N}")`.

/** The most places `fixed` writes: the limit of `Number.prototype.toFixed`, which it rounds with. */
const MAX_FIXED_DIGITS = 100;

/**
 * `value` with `digits` decimals, exactly as Rust's `format!("{value:.digits$}")` writes it, which
 * `toFixed` does not:
 *
 * - a value exactly halfway rounds to the even neighbour (`2.5` → `2`, `0.125` → `0.12`), where
 *   `toFixed` rounds away from zero;
 * - negative zero, and a negative value that rounds to zero, keep the sign (`-0.00`);
 * - a magnitude from 1e21 up is written out in full instead of in exponent form;
 * - infinity reads `inf` (`-inf`) and not-a-number `NaN`.
 *
 * `digits` is a whole number from 0 to `MAX_FIXED_DIGITS`; anything else is a `RangeError`.
 */
export function fixed(value: number, digits: number): string {
  if (!Number.isInteger(digits) || digits < 0 || digits > MAX_FIXED_DIGITS) {
    throw new RangeError(`fixed() writes 0 to ${MAX_FIXED_DIGITS} places, not ${digits}`);
  }
  if (Number.isNaN(value)) {
    return 'NaN';
  }
  const sign = value < 0 || Object.is(value, -0) ? '-' : '';
  const magnitude = Math.abs(value);
  if (magnitude === Number.POSITIVE_INFINITY) {
    return `${sign}inf`;
  }
  if (magnitude >= 1e21) {
    // Every double this large is a whole number, so BigInt writes it exactly.
    return `${sign}${BigInt(magnitude)}${digits > 0 ? `.${'0'.repeat(digits)}` : ''}`;
  }
  // `toFixed` rounds the exact binary value, as Rust does; only an exact tie can differ.
  const text = magnitude.toFixed(digits);
  // Exactly halfway means `magnitude · 2^(digits+1)` is an odd integer (scaling by a power of two
  // is exact). `toFixed` then took the upper neighbour; when that one is odd, the even one is just
  // below it, one less in the last digit (an odd digit never borrows).
  const scaled = magnitude * 2 ** (digits + 1);
  const last = text.charCodeAt(text.length - 1) - 48;
  if (Number.isInteger(scaled) && scaled % 2 === 1 && last % 2 === 1) {
    return `${sign}${text.slice(0, -1)}${last - 1}`;
  }
  return `${sign}${text}`;
}
