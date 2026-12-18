import {
  makeTimeframe,
  TIME_UNITS,
  type TimeUnit,
  timeframeParts,
  timeUnitMaxCount,
} from '@md/core/market/timeframe';
import { type Timeframe, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import { canonicalTimeframe, fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import {
  feedBarSeconds,
  feedTimeframe,
  fromPineTsTimeframe,
  secondsToFeedTimeframe,
  timeframeOf,
  toPineTsTimeframe,
} from './timeframes.ts';

const DAY_S = 86_400;
const WEEK_S = 604_800;
const MONTH_S = 30 * DAY_S;

function expectedPineSeconds(tf: Timeframe): number {
  const { count, unit } = timeframeParts(tf);
  switch (unit) {
    case 'minute':
      return count * 60;
    case 'hour':
      return count * 3_600;
    case 'day':
      return count * DAY_S;
    case 'week':
      return count * WEEK_S;
    case 'month':
      return count * MONTH_S;
  }
}

/** Whether `tf` is already expressed in the coarsest unit that divides its Pine duration. */
function isCoarsestUnit(tf: Timeframe): boolean {
  const { count, unit } = timeframeParts(tf);
  if (unit === 'hour' && count === 24) return false;
  if (unit === 'day' && (count % 7 === 0 || count % 30 === 0)) return false;
  if (unit === 'week' && count % 30 === 0) return false;
  return true;
}

describe('toPineTsTimeframe', () => {
  it('converts worked examples and every unit as §4.d specifies', () => {
    expect(toPineTsTimeframe('1m')).toBe('1');
    expect(toPineTsTimeframe('22m')).toBe('22');
    expect(toPineTsTimeframe('60m')).toBe('60');
    expect(toPineTsTimeframe('1h')).toBe('60');
    expect(toPineTsTimeframe('4h')).toBe('240');
    expect(toPineTsTimeframe('24h')).toBe('1440');
    expect(toPineTsTimeframe('1D')).toBe('1D');
    expect(toPineTsTimeframe('3D')).toBe('3D');
    expect(toPineTsTimeframe('1W')).toBe('1W');
    expect(toPineTsTimeframe('2W')).toBe('2W');
    expect(toPineTsTimeframe('1M')).toBe('1M');
    expect(toPineTsTimeframe('3M')).toBe('3M');
    expect(toPineTsTimeframe('1Y')).toBe('12M');
  });
});

describe('timeframeOf and fromPineTsTimeframe', () => {
  it('reproduces every worked example of §4.d and DegenView bucket::timeframe_of', () => {
    expect(timeframeOf(60)).toBe('1m');
    expect(timeframeOf(300)).toBe('5m');
    expect(timeframeOf(1_320)).toBe('22m');
    expect(timeframeOf(3_600)).toBe('1h');
    expect(timeframeOf(14_400)).toBe('4h');
    expect(timeframeOf(86_400)).toBe('1D');
    expect(timeframeOf(172_800)).toBe('2D');
    expect(timeframeOf(604_800)).toBe('1W');
    expect(timeframeOf(2_592_000)).toBe('1M');
    expect(timeframeOf(7_776_000)).toBe('3M');
    expect(timeframeOf(31_104_000)).toBe('1Y');

    expect(timeframeOf(0)).toBeNull();
    expect(timeframeOf(30)).toBeNull();
    expect(timeframeOf(59)).toBeNull();
    expect(timeframeOf(90)).toBeNull();
    expect(timeframeOf(90.5)).toBeNull();
    expect(timeframeOf(13 * MONTH_S)).toBeNull();
    expect(timeframeOf(1_500 * 60)).toBeNull();
    expect(timeframeOf(Number.NaN)).toBeNull();
    expect(timeframeOf(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('parses PineTS timeframe strings into seconds and protocol timeframes', () => {
    expect(fromPineTsTimeframe('60')).toEqual({ seconds: 3_600, timeframe: '1h' });
    expect(fromPineTsTimeframe('240')).toEqual({ seconds: 14_400, timeframe: '4h' });
    expect(fromPineTsTimeframe('15m')).toEqual({ seconds: 900, timeframe: '15m' });
    expect(fromPineTsTimeframe('1h')).toEqual({ seconds: 3_600, timeframe: '1h' });
    expect(fromPineTsTimeframe('4H')).toEqual({ seconds: 14_400, timeframe: '4h' });
    expect(fromPineTsTimeframe('h')).toEqual({ seconds: 3_600, timeframe: '1h' });
    expect(fromPineTsTimeframe('D')).toEqual({ seconds: 86_400, timeframe: '1D' });
    expect(fromPineTsTimeframe('1D')).toEqual({ seconds: 86_400, timeframe: '1D' });
    expect(fromPineTsTimeframe('2d')).toEqual({ seconds: 172_800, timeframe: '2D' });
    expect(fromPineTsTimeframe('W')).toEqual({ seconds: 604_800, timeframe: '1W' });
    expect(fromPineTsTimeframe('2w')).toEqual({ seconds: 1_209_600, timeframe: '2W' });
    expect(fromPineTsTimeframe('M')).toEqual({ seconds: 2_592_000, timeframe: '1M' });
    expect(fromPineTsTimeframe('1M')).toEqual({ seconds: 2_592_000, timeframe: '1M' });
    expect(fromPineTsTimeframe('12M')).toEqual({ seconds: 31_104_000, timeframe: '1Y' });
    expect(fromPineTsTimeframe(' 1D ')).toEqual({ seconds: 86_400, timeframe: '1D' });

    // Valid PineTS lengths with no protocol timeframe (under 60s, non-whole minutes, out of range).
    expect(fromPineTsTimeframe('S')).toEqual({ seconds: 1, timeframe: null });
    expect(fromPineTsTimeframe('30S')).toEqual({ seconds: 30, timeframe: null });
    expect(fromPineTsTimeframe('30s')).toEqual({ seconds: 30, timeframe: null });
    expect(fromPineTsTimeframe('90S')).toEqual({ seconds: 90, timeframe: null });
    expect(fromPineTsTimeframe('13M')).toEqual({ seconds: 13 * MONTH_S, timeframe: null });
    expect(fromPineTsTimeframe('1500')).toEqual({ seconds: 90_000, timeframe: null });
  });

  it('rejects empty, zero, bare m, and unknown-unit strings', () => {
    for (const bad of ['', '   ', '0', '0D', '0S', '0m', 'm', '1Y', '1y', '5X', '-60', '1.5h']) {
      expect(fromPineTsTimeframe(bad), bad).toBeNull();
    }
  });
});

describe('feedTimeframe and feedBarSeconds', () => {
  it('formats worked examples and unit boundaries per §4.d', () => {
    expect(secondsToFeedTimeframe(3_600)).toBe('60');
    expect(secondsToFeedTimeframe(86_400)).toBe('1D');
    expect(secondsToFeedTimeframe(2_678_400)).toBe('M');
    // 28 days (February) is both 4W and within 28..31 days; M matches first.
    expect(secondsToFeedTimeframe(28 * DAY_S)).toBe('M');
    expect(secondsToFeedTimeframe(30 * DAY_S)).toBe('M');
    expect(secondsToFeedTimeframe(31 * DAY_S)).toBe('M');
    // 32 days is past 31 days -> falls through to ND.
    expect(secondsToFeedTimeframe(32 * DAY_S)).toBe('32D');
    // Weeks match before days.
    expect(secondsToFeedTimeframe(WEEK_S)).toBe('1W');
    expect(secondsToFeedTimeframe(2 * WEEK_S)).toBe('2W');
    // Days match before minutes.
    expect(secondsToFeedTimeframe(2 * DAY_S)).toBe('2D');
    // Minutes up to 1440 (24h is caught by 1D above; 1439m -> '1439'; 1500m -> '90000S').
    expect(secondsToFeedTimeframe(60)).toBe('1');
    expect(secondsToFeedTimeframe(1_439 * 60)).toBe('1439');
    expect(secondsToFeedTimeframe(1_500 * 60)).toBe('90000S');
    // Sub-minute / non-whole minutes fall through to NS.
    expect(secondsToFeedTimeframe(30)).toBe('30S');
    expect(secondsToFeedTimeframe(90)).toBe('90S');
  });

  it('prefers explicit barSeconds, then last confirmed bar span, then gap between last two opens', () => {
    const t0 = 1_700_000_000_000;
    const hourBars = [
      { openTime: t0, closeTime: t0 + 3_599_999 },
      { openTime: t0 + 3_600_000, closeTime: UNCONFIRMED_CLOSE_TIME },
    ];

    // Explicit barSeconds overrides the bars' timestamps.
    expect(feedTimeframe(hourBars, 86_400)).toBe('1D');
    expect(feedTimeframe(hourBars, 2_678_400)).toBe('M');
    expect(feedBarSeconds(hourBars, 300)).toBe(300);

    // Without barSeconds, skips trailing unconfirmed bar and uses round((close - open + 1) / 1000).
    expect(feedBarSeconds(hourBars, null)).toBe(3_600);
    expect(feedTimeframe(hourBars, null)).toBe('60');

    // Session-close convention (closeTime === openTime + duration) rounds to the same seconds.
    const sessionCloseBars = [{ openTime: t0, closeTime: t0 + 86_400_000 }];
    expect(feedTimeframe(sessionCloseBars, null)).toBe('1D');

    // All unconfirmed bars -> falls back to the gap between the last two open times.
    const allUnconfirmed = [
      { openTime: t0, closeTime: UNCONFIRMED_CLOSE_TIME },
      { openTime: t0 + 900_000, closeTime: UNCONFIRMED_CLOSE_TIME },
      { openTime: t0 + 2 * 900_000, closeTime: UNCONFIRMED_CLOSE_TIME },
    ];
    expect(feedBarSeconds(allUnconfirmed, null)).toBe(900);
    expect(feedTimeframe(allUnconfirmed, null)).toBe('15');

    // Empty or single unconfirmed bar without barSeconds falls back to default '1D'.
    expect(feedBarSeconds([], null)).toBeNull();
    expect(feedTimeframe([], null)).toBe('1D');
    expect(feedTimeframe([{ openTime: t0, closeTime: UNCONFIRMED_CLOSE_TIME }], null)).toBe('1D');
  });
});

describe('timeframe round-trip properties', () => {
  const anyMakeTimeframe: fc.Arbitrary<Timeframe> = fc
    .constantFrom<TimeUnit>(...TIME_UNITS)
    .chain((unit) =>
      fc.integer({ min: 1, max: timeUnitMaxCount(unit) }).map((count) => {
        const made = makeTimeframe(count, unit);
        if (!made.ok) throw new Error(`expected valid timeframe for ${count} ${unit}`);
        return made.value;
      }),
    );

  it('fromPineTsTimeframe(toPineTsTimeframe(tf)) preserves duration and returns tf for every coarsest timeframe', () => {
    fc.assert(
      fc.property(fc.oneof(anyMakeTimeframe, canonicalTimeframe()), (tf) => {
        const pinets = toPineTsTimeframe(tf);
        const parsed = fromPineTsTimeframe(pinets);
        expect(parsed).not.toBeNull();
        if (parsed === null) return;

        const seconds = expectedPineSeconds(tf);
        expect(parsed.seconds).toBe(seconds);
        expect(parsed.timeframe).not.toBeNull();
        if (parsed.timeframe === null) return;

        if (isCoarsestUnit(tf)) {
          expect(parsed.timeframe).toBe(tf);
        } else {
          // Coarser-unit aliases (24h -> 1D, 7kD -> kW, 30kD -> kM/1Y, 30W -> 7M) map to their
          // exact equal-duration canonical timeframe and are idempotent on a second round-trip.
          expect(expectedPineSeconds(parsed.timeframe)).toBe(seconds);
          expect(fromPineTsTimeframe(toPineTsTimeframe(parsed.timeframe))).toEqual(parsed);
        }
      }),
      { numRuns: 500 },
    );
  });
});
