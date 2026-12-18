// Ported from DegenView src/format.rs (GPL-3.0-only).
// `civil_from_days` and `days_from_civil`: the proleptic Gregorian calendar in whole days since
// 1970-01-01, which timestamps and bucket boundaries share.

/** `a` divided by a positive `b`, rounded toward negative infinity (Rust's `div_euclid`). */
export function divEuclid(a: number, b: number): number {
  return Math.floor(a / b);
}

/** The remainder of `divEuclid`, from 0 up to `b` (Rust's `rem_euclid`); never `-0`. */
export function remEuclid(a: number, b: number): number {
  return a - divEuclid(a, b) * b + 0;
}

/** The `[year, month, day]` (month and day from 1) of the day `daysSinceEpoch` after 1970-01-01. */
export function civilFromDays(daysSinceEpoch: number): [number, number, number] {
  const days = daysSinceEpoch + 719_468;
  const era = divEuclid(days, 146_097);
  const dayOfEra = remEuclid(days, 146_097);
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1_460) +
      Math.floor(dayOfEra / 36_524) -
      Math.floor(dayOfEra / 146_096)) /
      365,
  );
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthPrime = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthPrime + 2) / 5) + 1;
  const month = monthPrime < 10 ? monthPrime + 3 : monthPrime - 9;
  return [yearOfEra + era * 400 + (month <= 2 ? 1 : 0), month, day];
}

/** Days from 1970-01-01 to `year`-`month`-`day` (month and day from 1); negative before it. */
export function daysFromCivil(year: number, month: number, day: number): number {
  const shifted = month <= 2 ? year - 1 : year;
  const era = divEuclid(shifted, 400);
  const yearOfEra = shifted - era * 400;
  const monthPrime = (month + 9) % 12;
  const dayOfYear = Math.floor((153 * monthPrime + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
}
