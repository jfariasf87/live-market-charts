// Ported from DegenView src/model/chart/canvas/mod.rs (GPL-3.0-only).
// Rust's float operations where JavaScript's differ, for the chart maths of `canvas` and
// `viewport`: rounding halves away from zero, a clamp that keeps the sign of zero and lets NaN
// through, and `powi`'s repeated multiplication.

/** `f64::round`: halves away from zero (`Math.round` takes them up). Keeps the sign of zero. */
export function roundHalfAway(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/**
 * `f64::clamp` (and `Ord::clamp` on whole numbers): a value below `minimum` is `minimum`, one above
 * `maximum` is `maximum`, anything else (NaN and either zero included) is itself.
 */
export function clamp(value: number, minimum: number, maximum: number): number {
  if (value < minimum) {
    return minimum;
  }
  if (value > maximum) {
    return maximum;
  }
  return value;
}

/**
 * `f64::powi`: `base` multiplied by itself by binary exponentiation, the reciprocal for a negative
 * `exponent` (compiler-builtins' `__powidf2`), so a power of ten lands on the same double as in
 * DegenView.
 */
export function powi(base: number, exponent: number): number {
  let factor = base;
  let remaining = Math.abs(exponent);
  let product = 1;
  for (;;) {
    if (remaining % 2 === 1) {
      product *= factor;
    }
    remaining = Math.floor(remaining / 2);
    if (remaining === 0) {
      break;
    }
    factor *= factor;
  }
  return exponent < 0 ? 1 / product : product;
}
