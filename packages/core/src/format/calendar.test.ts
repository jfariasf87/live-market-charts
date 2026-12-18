// Ported from DegenView src/format.rs (GPL-3.0-only).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { civilFromDays, daysFromCivil, divEuclid, remEuclid } from './calendar.ts';

const DAY_MS = 86_400_000;

describe('calendar', () => {
  it('names the days around the epoch and a leap day', () => {
    expect(civilFromDays(0)).toEqual([1970, 1, 1]);
    expect(civilFromDays(-1)).toEqual([1969, 12, 31]);
    expect(civilFromDays(19_782)).toEqual([2024, 2, 29]);
    expect(daysFromCivil(2024, 3, 1)).toBe(19_783);
    expect(daysFromCivil(0, 1, 1)).toBe(-719_528);
  });

  it('divides and takes remainders toward negative infinity, never -0', () => {
    expect(divEuclid(-1, 1_000)).toBe(-1);
    expect(remEuclid(-1, 1_000)).toBe(999);
    expect(Object.is(remEuclid(-2_000, 1_000), 0)).toBe(true);
  });

  it('agrees with the proleptic Gregorian calendar, both ways, over every representable date', () => {
    // `Date` covers ±1e8 days from the epoch, in the same proleptic calendar with a year 0.
    fc.assert(
      fc.property(fc.integer({ min: -100_000_000, max: 100_000_000 }), (days) => {
        const date = new Date(days * DAY_MS);
        const civil = civilFromDays(days);
        expect(civil).toEqual([date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()]);
        expect(daysFromCivil(...civil)).toBe(days);
      }),
      { numRuns: 2000 },
    );
  });
});
