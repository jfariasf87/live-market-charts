// Ported from DegenView src/model/paper/{engine.rs,ticket.rs,format.rs} (GPL-3.0-only).
// Tick-size and quantity-increment alignment helpers used by paper order validation.

import { decimalPlacesOf, roundToIncrement } from '../../format/index.ts';
import {
  type PaperInstrument,
  type PaperTradingError,
  paperErrors,
  plainNumber,
} from '../types/index.ts';

function roundHalfAwayFromZero(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/**
 * The decimal places an increment such as `0.01` or `0.00000001` is written with
 * (`format::decimal_places`), read from its digits: DegenView's search with a tolerance of 1e-9
 * found none for any increment under a billionth.
 */
export function decimalPlaces(increment: number): number {
  return decimalPlacesOf(increment);
}

/**
 * `value` as the whole number of `increment`s it stands for, the float error of the sums that made
 * it taken off: 0.1 + 0.2 on a step of 0.00000001 is 0.3, and 0.1 + 0.2 - 0.3 is nothing. What an
 * account holds is kept on its instrument's grid this way (docs/values.md, V1.5), so a position
 * closes exactly however it was built.
 */
export function onGrid(value: number, increment: number): number {
  return roundToIncrement(value, increment, 'nearest_even');
}

/**
 * Whether `value` is a whole number of `increment` steps (`ticket::is_aligned`).
 * Counts steps in integers scaled by the increment's decimal places so float quotient noise on
 * large prices with tiny ticks (such as 83,105.43 on 0.00000001) does not read as a fraction.
 */
export function isAligned(value: number, increment: number): boolean {
  if (increment <= 0) {
    return true;
  }
  if (!Number.isFinite(value) || !Number.isFinite(increment)) {
    return false;
  }
  const scale = 10 ** Math.min(decimalPlaces(increment), 15);
  const scaled = value * scale;
  const steps = roundHalfAwayFromZero(scaled);
  const tolerance = Math.max(1e-6, Math.abs(scaled) * 8 * Number.EPSILON);
  if (Math.abs(scaled - steps) > tolerance) {
    return false;
  }
  const incrementSteps = roundHalfAwayFromZero(increment * scale);
  return incrementSteps < 1 || steps % incrementSteps === 0;
}

/** Validates that a price or quantity aligns with `increment` (`engine::validate_step`). */
export function validateStep(
  value: number,
  increment: number,
  isPrice: boolean,
): PaperTradingError | undefined {
  if (increment <= 0) {
    return undefined;
  }
  if (!isAligned(value, increment)) {
    return isPrice
      ? paperErrors.invalidPrice(`Price must align to tick size ${plainNumber(increment)}.`)
      : paperErrors.invalidQuantity(`Quantity must align to increment ${plainNumber(increment)}.`);
  }
  return undefined;
}

/** Validates that a price is positive, finite, and aligned to the instrument's tick size. */
export function validatePrice(
  value: number,
  instrument: PaperInstrument,
): PaperTradingError | undefined {
  if (!Number.isFinite(value) || value <= 0) {
    return paperErrors.invalidPrice('Price must be greater than zero.');
  }
  return validateStep(value, instrument.tickSize, true);
}
