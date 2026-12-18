// What the app's number texts share, whatever they count (docs/values.md, §6 and §7): whether a
// text shows a value at all, the sign a zero never has, the compact form that never overflows its
// unit, and the one reader of a decimal written by a machine.

/** Whether `text` shows a value other than zero: any digit from 1 to 9. */
export function printsNonZero(text: string): boolean {
  return /[1-9]/.test(text);
}

/** `text` without the minus of a value that prints as zero: `-0.00` reads `0.00` (V7.7). */
export function unsignedZero(text: string): string {
  return text.startsWith('-') && !printsNonZero(text) ? text.slice(1) : text;
}

/** A unit of a compact number: what it divides by, and the letter it writes. */
export type CompactUnit = readonly [divisor: number, suffix: string];

/** Thousands, millions, billions and trillions, the largest first. */
export const COMPACT_UNITS: readonly CompactUnit[] = [
  [1_000_000_000_000, 'T'],
  [1_000_000_000, 'B'],
  [1_000_000, 'M'],
  [1_000, 'K'],
];

/**
 * `value` in the largest of `units` it reaches, the scaled number written by `write`: `1.23K`,
 * `5.6M`, and as `write` gives it below the smallest unit. The unit is chosen after the rounding
 * `write` does, so 999,999 reads `1M` and never `1000K` (V7.6). `units` are a thousand apart, the
 * largest first.
 */
export function compact(
  value: number,
  write: (scaled: number) => string,
  units: readonly CompactUnit[] = COMPACT_UNITS,
): string {
  const text = (index: number): string => {
    const unit = units[index];
    return unit === undefined ? write(value) : `${write(value / unit[0])}${unit[1]}`;
  };
  const reached = units.findIndex(([divisor]) => Math.abs(value) >= divisor);
  const index = reached === -1 ? units.length : reached;
  if (index > 0 && Math.abs(Number.parseFloat(text(index).replaceAll(',', ''))) >= 1_000) {
    return text(index - 1);
  }
  return text(index);
}

const DECIMAL_TEXT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * A decimal a machine wrote (a file's cell, a stored field), as Rust's `str::parse::<f64>` reads
 * the finite ones: an optional sign, digits with at most one point, an optional exponent. Blanks
 * around it are dropped; an empty text, a hex number, `Infinity`, `NaN` and anything else are
 * `undefined`, never 0 (V6.3). What a person types into a field is read by
 * `@md/core/paper/ticket`'s `parseDecimal`, which knows both separator conventions.
 */
export function parseDecimalText(text: string): number | undefined {
  const trimmed = text.trim();
  if (!DECIMAL_TEXT.test(trimmed)) {
    return undefined;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}
