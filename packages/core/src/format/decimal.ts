// Exact decimal rounding (docs/values.md, §5). The shortest text of a double is the decimal a
// person or an exchange wrote; rounding works on those digits, in whole numbers, so 1.005 to two
// places is a tie and follows the tie rule, and 0.1 + 0.2 comes back to 0.3 on a grid of tenths.
// Nothing here multiplies by a power of ten and hopes: no tolerance, no nudge.

/**
 * A number as Rust's `{}` writes an f64: the shortest digits that read back the same, never in
 * exponent form, so a crypto tick reads 0.00000001 where JavaScript writes 1e-8.
 */
export function plainNumber(value: number): string {
  const text = String(value);
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (match === null) {
    return text;
  }
  const [, sign = '', lead = '', fraction = '', exponentText = '0'] = match;
  const exponent = Number(exponentText);
  const digits = lead + fraction;
  return exponent < 0
    ? `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`
    : `${sign}${digits}${'0'.repeat(exponent - fraction.length)}`;
}

/**
 * Which way a value between two steps goes. Each is symmetric about zero: `toward_zero` cuts
 * (never more than there is), `away_from_zero` covers (never less than is owed), and the two
 * `nearest` modes differ only on an exact tie.
 */
export type RoundingMode = 'nearest_even' | 'nearest_away' | 'toward_zero' | 'away_from_zero';

/** A magnitude as a whole number of 10^-places. */
interface Scaled {
  readonly units: bigint;
  readonly places: number;
}

/** The exact decimal that the shortest text of a finite magnitude states. */
function scaledOf(magnitude: number): Scaled {
  const text = plainNumber(magnitude);
  const dot = text.indexOf('.');
  if (dot === -1) {
    return { units: BigInt(text), places: 0 };
  }
  return { units: BigInt(text.slice(0, dot) + text.slice(dot + 1)), places: text.length - dot - 1 };
}

function rescaled(value: Scaled, places: number): bigint {
  return value.units * 10n ** BigInt(places - value.places);
}

/** `units` of 10^-places as text with exactly `places` decimals. */
function textOf(units: bigint, places: number): string {
  if (places === 0) {
    return units.toString();
  }
  const digits = units.toString().padStart(places + 1, '0');
  return `${digits.slice(0, -places)}.${digits.slice(-places)}`;
}

/** How many whole `step`s `value` rounds to, both at one scale. */
function stepsOf(value: bigint, step: bigint, mode: RoundingMode): bigint {
  const whole = value / step;
  const rest = value % step;
  if (rest === 0n) {
    return whole;
  }
  switch (mode) {
    case 'toward_zero':
      return whole;
    case 'away_from_zero':
      return whole + 1n;
    case 'nearest_away':
      return rest * 2n >= step ? whole + 1n : whole;
    case 'nearest_even': {
      const twice = rest * 2n;
      if (twice !== step) {
        return twice > step ? whole + 1n : whole;
      }
      return whole % 2n === 0n ? whole : whole + 1n;
    }
  }
}

/** The decimals a positive increment is written with: 2 for `0.01`, 8 for `0.00000001`, 0 for `5`. */
export function decimalPlacesOf(increment: number): number {
  if (!Number.isFinite(increment) || increment <= 0) {
    return 0;
  }
  return scaledOf(increment).places;
}

/**
 * `value` as a whole number of `increment`s, by `mode`, worked in exact decimals:
 * 0.30000000000000004 on a step of 0.1 is 0.3, and 0.3 / 0.1 loses no step. An increment that is
 * not positive, or a value that is not finite, leaves `value` alone.
 */
export function roundToIncrement(value: number, increment: number, mode: RoundingMode): number {
  if (!Number.isFinite(value) || !Number.isFinite(increment) || increment <= 0) {
    return value;
  }
  const amount = scaledOf(Math.abs(value));
  const step = scaledOf(increment);
  const places = Math.max(amount.places, step.places);
  const size = rescaled(step, places);
  const result = Number(textOf(stepsOf(rescaled(amount, places), size, mode) * size, places));
  // No steps is zero, whichever side it was reached from.
  return value < 0 && result !== 0 ? -result : result;
}

/**
 * `value` with exactly `places` decimals, rounding its decimal value by `mode`: `1.015` to two
 * places is `1.02` by `nearest_even`, where rounding the binary value of the double gives `1.01`.
 * The sign is kept, also on a value that rounds to zero (`-0.00`): callers that show text drop
 * it. A value that is not finite reads as `fixed` writes it (`NaN`, `inf`, `-inf`).
 */
export function roundedText(value: number, places: number, mode: RoundingMode): string {
  if (!Number.isInteger(places) || places < 0 || places > 100) {
    throw new RangeError(`roundedText() writes 0 to 100 places, not ${places}`);
  }
  if (Number.isNaN(value)) {
    return 'NaN';
  }
  const sign = value < 0 || Object.is(value, -0) ? '-' : '';
  if (!Number.isFinite(value)) {
    return `${sign}inf`;
  }
  const amount = scaledOf(Math.abs(value));
  if (amount.places <= places) {
    return `${sign}${textOf(rescaled(amount, places), places)}`;
  }
  const step = 10n ** BigInt(amount.places - places);
  return `${sign}${textOf(stepsOf(amount.units, step, mode), places)}`;
}
