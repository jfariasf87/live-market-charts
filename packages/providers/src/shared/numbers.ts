// How every adapter reads a number an exchange sent. Exchanges write prices and sizes as decimal
// text (`"59190.01000000"`), which becomes its nearest double and prints back unchanged; nothing
// here rounds. What is not a finite decimal is `undefined`, never 0 (docs/values.md, V4.5).
import { parseDecimalText } from '@md/core/format';

/**
 * A candle field: a decimal text exactly as Rust's `str::parse::<f64>` reads the finite ones. A
 * JSON number, an empty text, blanks around the digits, a hex number and `Infinity` are refused.
 */
export function strictNumber(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.trim() !== value) {
    return undefined;
  }
  return parseDecimalText(value);
}

/**
 * A quote field, which some exchanges send as a JSON number and some as text: a finite number, or
 * a decimal text with blanks around it dropped.
 */
export function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  return typeof value === 'string' ? parseDecimalText(value) : undefined;
}
