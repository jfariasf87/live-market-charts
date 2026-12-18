// Ported from DegenView src/model/market/bucket/tests.rs (GPL-3.0-only).
import type { Candle, Timeframe } from '@md/protocol/base';
import { candleSeries, canonicalTimeframe, fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { civilFromDays, daysFromCivil } from '../../format/index.ts';
import {
  makeTimeframe,
  PRESET_TIMEFRAMES,
  type TimeUnit,
  timeframeLabel,
} from '../timeframe/index.ts';
import { LEGACY_TIMEFRAMES } from '../timeframe/test/legacy.ts';
import {
  baseCount,
  bucketStartMs,
  type FoldPlan,
  fillGaps,
  foldBase,
  foldCandles,
  isNativePlan,
  newestBucket,
  nextBucketStartMs,
  perTarget,
  planFold,
  shapeAnswer,
  shapeWindowAnswer,
} from './index.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function tf(count: number, unit: TimeUnit): Timeframe {
  const result = makeTimeframe(count, unit);
  if (!result.ok) throw new Error(`${count} ${unit} is not a timeframe`);
  return result.value;
}

function day(year: number, month: number, date: number): number {
  return daysFromCivil(year, month, date) * DAY_MS;
}

function at(year: number, month: number, date: number, hour: number, minute: number): number {
  return day(year, month, date) + hour * HOUR_MS + minute * MINUTE_MS;
}

function candle(openTime: number, length: number, price: number): Candle {
  return {
    openTime,
    closeTime: openTime + length - 1,
    open: price,
    high: price + 5,
    low: price - 5,
    close: price + 1,
    volume: 2,
  };
}

function series(start: number, length: number, count: number): Candle[] {
  return Array.from({ length: count }, (_, index) =>
    candle(start + index * length, length, 100 + index),
  );
}

function daily(start: number, count: number): Candle[] {
  return series(start, DAY_MS, count);
}

function opens(candles: readonly Candle[]): number[] {
  return candles.map((bar) => bar.openTime);
}

/** The bar at `index`, which the test knows is there. */
function nth(candles: readonly Candle[], index: number): Candle {
  const bar = candles[index];
  if (bar === undefined) throw new Error(`no candle ${index} of ${candles.length}`);
  return bar;
}

/** The functions this module replaced, kept to prove the six timeframes cut the same buckets. */
const old = {
  bucketStartMs(epochMs: number, intervalSecs: number): number {
    if (intervalSecs < 604_800) {
      return Math.floor(epochMs / (intervalSecs * 1_000)) * intervalSecs * 1_000;
    }
    const days = Math.floor(epochMs / DAY_MS);
    if (intervalSecs < 2_419_200) {
      const mondayDays = Math.floor((days - 4) / 7) * 7 + 4;
      return mondayDays * DAY_MS;
    }
    const [year, month] = civilFromDays(days);
    let targetMonth: number;
    if (intervalSecs < 7_000_000) {
      targetMonth = month;
    } else if (intervalSecs < 30_000_000) {
      targetMonth = Math.trunc((month - 1) / 3) * 3 + 1;
    } else {
      targetMonth = 1;
    }
    return daysFromCivil(year, targetMonth, 1) * DAY_MS;
  },

  nextBucketStartMs(bucket: number, intervalSecs: number): number {
    let probe: number;
    if (intervalSecs < 604_800) return bucket + intervalSecs * 1_000;
    if (intervalSecs < 2_419_200) probe = 8;
    else if (intervalSecs < 7_000_000) probe = 32;
    else if (intervalSecs < 30_000_000) probe = 93;
    else probe = 367;
    return old.bucketStartMs(bucket + probe * DAY_MS, intervalSecs);
  },
};

describe('bucket', () => {
  it('the_six_legacy_timeframes_cut_the_buckets_they_always_did', () => {
    const legacy: [Timeframe, number][] = [
      ['1h', 3_600],
      ['1D', 86_400],
      ['1W', 604_800],
      ['1M', 2_592_000],
      ['3M', 7_776_000],
      ['1Y', 31_536_000],
    ];
    expect(legacy.map(([timeframe]) => timeframe)).toEqual(LEGACY_TIMEFRAMES);
    // From 1969 to 2040 in uneven steps, so every weekday, month end and leap day is visited.
    for (let time = -90_000_000_000; time < 2_230_000_000_000; time += 3_333_333_333) {
      for (const [timeframe, seconds] of legacy) {
        const start = old.bucketStartMs(time, seconds);
        expect(bucketStartMs(timeframe, time), `${timeframe} ${time}`).toBe(start);
        expect(nextBucketStartMs(timeframe, time), `${timeframe} ${time}`).toBe(
          old.nextBucketStartMs(start, seconds),
        );
      }
    }
  });

  it('twenty_two_minute_buckets_restart_at_midnight', () => {
    const timeframe = tf(22, 'minute');
    const midnight = day(2024, 3, 5);
    expect(bucketStartMs(timeframe, midnight)).toBe(midnight);
    expect(bucketStartMs(timeframe, midnight + 21 * MINUTE_MS + 59_999)).toBe(midnight);
    expect(bucketStartMs(timeframe, midnight + 22 * MINUTE_MS)).toBe(midnight + 22 * MINUTE_MS);
    // 65 whole buckets fill 1430 minutes; the last one is 10 minutes long and closes at midnight.
    const last = midnight + 1_430 * MINUTE_MS;
    expect(bucketStartMs(timeframe, midnight + DAY_MS - 1)).toBe(last);
    expect(nextBucketStartMs(timeframe, last)).toBe(midnight + DAY_MS);
    // The next day starts over, not 12 minutes into a bucket.
    expect(bucketStartMs(timeframe, midnight + DAY_MS)).toBe(midnight + DAY_MS);
  });

  it('hours_and_minutes_that_divide_the_day_keep_the_epoch_grid', () => {
    const time = at(2024, 3, 5, 13, 47);
    expect(bucketStartMs('4h', time)).toBe(at(2024, 3, 5, 12, 0));
    expect(nextBucketStartMs('4h', time)).toBe(at(2024, 3, 5, 16, 0));
    expect(bucketStartMs('15m', time)).toBe(at(2024, 3, 5, 13, 45));
    // Five hours do not divide the day: the fifth bucket is the last hour.
    const five = tf(5, 'hour');
    expect(bucketStartMs(five, at(2024, 3, 5, 23, 30))).toBe(at(2024, 3, 5, 20, 0));
    expect(nextBucketStartMs(five, at(2024, 3, 5, 23, 30))).toBe(at(2024, 3, 6, 0, 0));
    // 24 hours is a day-long bucket from midnight.
    const dayLong = tf(24, 'hour');
    expect(bucketStartMs(dayLong, at(2024, 3, 5, 23, 59))).toBe(day(2024, 3, 5));
    expect(nextBucketStartMs(dayLong, day(2024, 3, 5))).toBe(day(2024, 3, 6));
  });

  it('multi_day_buckets_count_days_from_the_epoch', () => {
    const two = tf(2, 'day');
    // Day 0 is 1970-01-01, so even day numbers open a bucket.
    expect(bucketStartMs(two, 0)).toBe(0);
    expect(bucketStartMs(two, DAY_MS + 5)).toBe(0);
    expect(bucketStartMs(two, 2 * DAY_MS)).toBe(2 * DAY_MS);
    expect(nextBucketStartMs(two, DAY_MS)).toBe(2 * DAY_MS);
    expect(nextBucketStartMs(two, 2 * DAY_MS)).toBe(4 * DAY_MS);
    // Before the epoch too.
    expect(bucketStartMs(two, -1)).toBe(-2 * DAY_MS);
    // 2024-01-10 is epoch day 19732, an even one.
    const tenth = day(2024, 1, 10);
    expect(bucketStartMs(two, tenth + DAY_MS)).toBe(tenth);
    expect(bucketStartMs(two, tenth + 2 * DAY_MS)).toBe(tenth + 2 * DAY_MS);
  });

  it('multi_week_buckets_start_on_monday', () => {
    const two = tf(2, 'week');
    // Monday 1969-12-29 opens week 0, so it opens a two-week bucket.
    const firstMonday = day(1969, 12, 29);
    expect(bucketStartMs(two, firstMonday)).toBe(firstMonday);
    expect(bucketStartMs(two, firstMonday + 13 * DAY_MS)).toBe(firstMonday);
    expect(nextBucketStartMs(two, firstMonday)).toBe(firstMonday + 14 * DAY_MS);
    for (const time of [day(2024, 1, 3), day(2024, 7, 28), day(2025, 12, 31)]) {
      const start = bucketStartMs(two, time);
      // A Monday, an even number of weeks after the first one.
      expect((start - firstMonday) % (14 * DAY_MS), `${time}`).toBe(0);
      expect(start <= time && time < start + 14 * DAY_MS).toBe(true);
    }
    // One week stays on the Mondays Binance uses.
    expect(bucketStartMs('1W', day(2024, 1, 4))).toBe(day(2024, 1, 1));
    expect(bucketStartMs('1W', day(2024, 1, 7) + DAY_MS - 1)).toBe(day(2024, 1, 1));
  });

  it('quarters_and_years_follow_the_calendar', () => {
    expect(bucketStartMs('3M', day(2024, 5, 20))).toBe(day(2024, 4, 1));
    expect(nextBucketStartMs('3M', day(2024, 11, 20))).toBe(day(2025, 1, 1));
    expect(bucketStartMs('1Y', day(2024, 11, 20))).toBe(day(2024, 1, 1));
    expect(nextBucketStartMs('1Y', day(2024, 11, 20))).toBe(day(2025, 1, 1));
    // Two months: January and February, then March and April.
    const two = tf(2, 'month');
    expect(bucketStartMs(two, day(2024, 2, 29))).toBe(day(2024, 1, 1));
    expect(nextBucketStartMs(two, day(2024, 2, 29))).toBe(day(2024, 3, 1));
    // Before the epoch.
    expect(bucketStartMs('3M', day(1969, 11, 5))).toBe(day(1969, 10, 1));
  });

  it('weeks_open_on_monday_and_close_before_the_next', () => {
    // 2024-01-01 was a Monday.
    const weeks = foldCandles(daily(day(2024, 1, 1), 15), '1W', false);
    expect(opens(weeks)).toEqual([day(2024, 1, 1), day(2024, 1, 8), day(2024, 1, 15)]);
    const first = nth(weeks, 0);
    expect(first.closeTime).toBe(day(2024, 1, 8) - 1);
    expect(first.open).toBe(100);
    expect(first.close).toBe(107);
    expect(first.high).toBe(111);
    expect(first.low).toBe(95);
    expect(first.volume).toBe(14);
  });

  it('months_close_on_their_real_last_day', () => {
    const months = foldCandles(daily(day(2024, 1, 1), 70), '1M', false);
    expect(nth(months, 0).closeTime).toBe(day(2024, 2, 1) - 1);
    expect(nth(months, 1).openTime).toBe(day(2024, 2, 1));
    // 2024 is a leap year.
    expect(nth(months, 1).closeTime).toBe(day(2024, 3, 1) - 1);
  });

  it('folded_quarters_and_years_follow_the_calendar', () => {
    const quarters = foldCandles(daily(day(2023, 11, 20), 200), '3M', false);
    expect(opens(quarters)).toEqual([day(2023, 10, 1), day(2024, 1, 1), day(2024, 4, 1)]);
    expect(nth(quarters, 0).closeTime).toBe(day(2024, 1, 1) - 1);

    const years = foldCandles(daily(day(2023, 11, 20), 200), '1Y', false);
    expect(opens(years)).toEqual([day(2023, 1, 1), day(2024, 1, 1)]);
    expect(nth(years, 0).closeTime).toBe(day(2024, 1, 1) - 1);
  });

  it('folding_days_or_months_cuts_the_same_buckets', () => {
    // Binance folds months, Coinbase and GeckoTerminal fold days: both must agree.
    const days = daily(day(2022, 1, 1), 900);
    const months = foldCandles(days, '1M', false);
    const spans = (bars: readonly Candle[]) => bars.map((bar) => [bar.openTime, bar.closeTime]);
    for (const target of ['3M', '1Y', tf(6, 'month')]) {
      const fromDays = foldCandles(days, target, false);
      const fromMonths = foldCandles(months, target, false);
      expect(spans(fromDays), target).toEqual(spans(fromMonths));
    }
  });

  it('minutes_fold_into_buckets_that_restart_each_midnight', () => {
    const timeframe = tf(22, 'minute');
    // The last 40 minutes of one day and the first 40 of the next.
    const start = day(2024, 3, 5) + DAY_MS - 40 * MINUTE_MS;
    const folded = foldCandles(series(start, MINUTE_MS, 80), timeframe, false);
    expect(opens(folded)).toEqual([
      day(2024, 3, 5) + 1_386 * MINUTE_MS,
      day(2024, 3, 5) + 1_408 * MINUTE_MS,
      day(2024, 3, 5) + 1_430 * MINUTE_MS,
      day(2024, 3, 6),
      day(2024, 3, 6) + 22 * MINUTE_MS,
    ]);
    expect(folded.map((bucket) => bucket.volume)).toEqual([16, 44, 20, 44, 36]);
    expect(nth(folded, 0).closeTime).toBe(day(2024, 3, 5) + 1_408 * MINUTE_MS - 1);
    // The last bucket of the day is 10 minutes, and closes at midnight.
    expect(nth(folded, 2).closeTime).toBe(day(2024, 3, 6) - 1);
    expect(nth(folded, 3).closeTime).toBe(day(2024, 3, 6) + 22 * MINUTE_MS - 1);
  });

  it('four_hours_fold_from_hours', () => {
    const folded = foldCandles(series(at(2024, 3, 5, 2, 0), HOUR_MS, 9), '4h', false);
    expect(opens(folded)).toEqual([
      at(2024, 3, 5, 0, 0),
      at(2024, 3, 5, 4, 0),
      at(2024, 3, 5, 8, 0),
    ]);
    expect(nth(folded, 0).volume).toBe(4);
    expect(nth(folded, 1).volume).toBe(8);
    expect(nth(folded, 2).closeTime).toBe(at(2024, 3, 5, 12, 0) - 1);
  });

  it('multi_day_and_multi_month_folds_use_their_own_grids', () => {
    const twoDays = foldCandles(daily(day(1970, 1, 2), 5), tf(2, 'day'), false);
    expect(opens(twoDays)).toEqual([0, 2 * DAY_MS, 4 * DAY_MS]);
    expect(nth(twoDays, 1).closeTime).toBe(4 * DAY_MS - 1);

    const twoWeeks = foldCandles(daily(day(2024, 1, 1), 28), tf(2, 'week'), false);
    expect(twoWeeks).toHaveLength(2);
    expect(nth(twoWeeks, 1).openTime - nth(twoWeeks, 0).openTime).toBe(14 * DAY_MS);
  });

  it('a_truncated_series_loses_its_fragment_of_a_first_bucket', () => {
    // Starts on a Wednesday: the first week is a fragment.
    const candles = daily(day(2024, 1, 3), 14);
    const kept = foldCandles(candles, '1W', false);
    const dropped = foldCandles(candles, '1W', true);
    expect(kept.length).toBe(dropped.length + 1);
    expect(nth(dropped, 0).openTime).toBe(day(2024, 1, 8));
    // A whole first bucket stays, and so does a lone fragment.
    expect(foldCandles(daily(day(2024, 1, 1), 7), '1W', true)).toHaveLength(1);
    expect(foldCandles(daily(day(2024, 1, 3), 3), '1W', true)).toHaveLength(1);
    // The same for minutes: starting mid-bucket drops the fragment.
    const minutes = series(at(2024, 3, 5, 0, 5), MINUTE_MS, 50);
    const folded = foldCandles(minutes, tf(22, 'minute'), true);
    expect(nth(folded, 0).openTime).toBe(at(2024, 3, 5, 0, 22));
  });

  it('nothing_folds_to_nothing', () => {
    expect(foldCandles([], '1D', true)).toEqual([]);
  });

  function base(target: Timeframe, natives: readonly Timeframe[]): string | null {
    const found = foldBase(target, natives);
    return found === null ? null : timeframeLabel(found);
  }

  it('a_native_target_is_its_own_base', () => {
    expect(foldBase('4h', PRESET_TIMEFRAMES)).toBe('4h');
    // Even a length no other native divides.
    const odd = tf(7, 'minute');
    expect(foldBase(odd, [odd, '1m'])).toBe(odd);
  });

  it('an_intraday_target_folds_from_its_coarsest_dividing_native', () => {
    const natives = ['1m', '5m', '15m', '30m', '1h', '4h'];
    expect(base(tf(10, 'minute'), natives)).toBe('5m');
    expect(base(tf(45, 'minute'), natives)).toBe('15m');
    expect(base(tf(2, 'hour'), natives)).toBe('1h');
    expect(base(tf(8, 'hour'), natives)).toBe('4h');
    expect(base(tf(90, 'minute'), natives)).toBe('30m');
    // 22 minutes is only whole minutes: 5 does not divide it.
    expect(base(tf(22, 'minute'), natives)).toBe('1m');
    // With a 2-minute native, that is the coarser one.
    const withTwo = ['1m', tf(2, 'minute'), '5m'];
    expect(base(tf(22, 'minute'), withTwo)).toBe('2m');
    // No native that divides it.
    expect(base(tf(22, 'minute'), ['5m'])).toBeNull();
    // Finer is never made from coarser.
    expect(base('5m', ['1h'])).toBeNull();
  });

  it('a_native_that_does_not_divide_the_day_is_no_base', () => {
    // 11 minutes divides 22 but not 1440: its buckets would not restart where ours do.
    const eleven = tf(11, 'minute');
    expect(foldBase(tf(22, 'minute'), [eleven])).toBeNull();
    expect(foldBase('1D', [eleven])).toBeNull();
    // Seven minutes does not divide the day either.
    const seven = tf(7, 'minute');
    expect(foldBase(tf(21, 'minute'), [seven])).toBeNull();
    // 5 hours does not divide the day.
    const fiveHours = tf(5, 'hour');
    expect(foldBase(tf(10, 'hour'), [fiveHours])).toBeNull();
  });

  it('days_and_up_fold_from_intraday_candles_or_days', () => {
    const natives = ['1m', '1h', '1D'];
    expect(base(tf(2, 'day'), natives)).toBe('1D');
    expect(base('1W', natives)).toBe('1D');
    expect(base(tf(2, 'week'), natives)).toBe('1D');
    expect(base('3M', natives)).toBe('1D');
    expect(base('1Y', natives)).toBe('1D');
    // With no daily candles the coarsest intraday one that divides the day is the base.
    expect(base('1D', ['1m', '4h'])).toBe('4h');
    expect(base('1M', ['15m'])).toBe('15m');
    // A day is also 24 hours of candles.
    expect(foldBase('1D', [tf(24, 'hour')])).toBe(tf(24, 'hour'));
  });

  it('calendar_bases_must_nest_exactly', () => {
    const twoDays = tf(2, 'day');
    const sevenDays = tf(7, 'day');
    // 2 days nest in 4 days, not in 3.
    expect(foldBase(tf(4, 'day'), [twoDays])).toBe(twoDays);
    expect(foldBase(tf(3, 'day'), [twoDays])).toBeNull();
    // Weeks start on Monday; 7-day buckets from the epoch start on Thursday.
    expect(foldBase('1W', [sevenDays])).toBeNull();
    expect(foldBase('1M', ['1W'])).toBeNull();
    expect(foldBase('1D', ['1W'])).toBeNull();
    // Weeks nest in multiples of weeks.
    expect(foldBase(tf(4, 'week'), ['1W', tf(2, 'week')])).toBe(tf(2, 'week'));
    // Months nest in months that divide their count: 3M from 1M, 12M from 3M, never 6M from 4M.
    expect(base('1Y', ['1M', '3M'])).toBe('3M');
    expect(base('3M', ['1M'])).toBe('1M');
    expect(foldBase(tf(6, 'month'), [tf(4, 'month')])).toBeNull();
    expect(foldBase('1M', ['3M'])).toBeNull();
  });

  it('a_folded_base_cuts_the_same_buckets_as_the_raw_candles', () => {
    // Whatever foldBase picks must give the same result as folding from one-minute candles.
    const minutes = series(at(2024, 3, 4, 0, 0), MINUTE_MS, 3 * 1_440);
    const natives = ['5m', '1h', '1D'];
    for (const target of [tf(10, 'minute'), tf(2, 'hour'), tf(8, 'hour'), tf(2, 'day'), '1W']) {
      const native = foldBase(target, natives);
      expect(native, target).not.toBeNull();
      if (native === null) continue;
      const fromNative = foldCandles(foldCandles(minutes, native, false), target, false);
      const direct = foldCandles(minutes, target, false);
      expect(fromNative, `${target} from ${native}`).toEqual(direct);
    }
  });

  it('skipped_intervals_are_filled_flat_at_the_previous_close', () => {
    const candles = daily(day(2024, 1, 1), 5);
    candles.splice(2, 1);
    const filled = fillGaps(candles, DAY_MS, day(2024, 1, 5) + 1);
    expect(filled).toHaveLength(5);
    expect(nth(filled, 2).openTime).toBe(day(2024, 1, 3));
    expect(nth(filled, 2).open).toBe(nth(filled, 1).close);
    expect(nth(filled, 2).high).toBe(nth(filled, 2).low);
    expect(nth(filled, 2).volume).toBe(0);
  });

  it('the_filled_series_reaches_the_current_interval', () => {
    const filled = fillGaps(daily(day(2024, 1, 1), 2), DAY_MS, day(2024, 1, 5) + 1_000);
    expect(filled).toHaveLength(5);
    expect(nth(filled, 4).openTime).toBe(day(2024, 1, 5));
  });

  it('an_endless_silence_is_not_filled', () => {
    const candles = [nth(daily(0, 1), 0), nth(daily(day(2024, 1, 1), 1), 0)];
    const before = candles.length;
    expect(fillGaps(candles, HOUR_MS, day(2024, 1, 1))).toHaveLength(before);
  });

  function plan(target: Timeframe, natives: readonly Timeframe[]): FoldPlan {
    const planned = planFold(target, natives);
    if (planned === null) throw new Error(`no plan for ${target}`);
    return planned;
  }

  const SOME_NATIVES = ['1m', '1h', '1D', '1M'];

  it('a_native_target_is_asked_for_as_it_is', () => {
    const native = plan('1h', SOME_NATIVES);
    expect(isNativePlan(native)).toBe(true);
    expect([native.target, native.base]).toEqual(['1h', '1h']);
    expect(perTarget(native)).toBe(1);
    expect(baseCount(native, 500)).toBe(500);
  });

  it('a_folded_target_asks_for_one_more_buckets_worth_than_it_shows', () => {
    const odd = plan(tf(22, 'minute'), SOME_NATIVES);
    expect(isNativePlan(odd)).toBe(false);
    expect([odd.base, perTarget(odd)]).toEqual(['1m', 22]);
    expect(baseCount(odd, 500)).toBe(501 * 22);
    const threeHours = plan(tf(3, 'hour'), SOME_NATIVES);
    expect(baseCount(threeHours, 100)).toBe(101 * 3);
  });

  it('a_calendar_bucket_is_counted_at_its_longest', () => {
    // A week is seven days, a month at most 31, a quarter 93 and a year 372 (so a leap year fits).
    expect(perTarget(plan('1W', SOME_NATIVES))).toBe(7);
    expect(perTarget(plan(tf(2, 'day'), SOME_NATIVES))).toBe(2);
    const days = ['1D'];
    expect(perTarget(plan('1M', days))).toBe(31);
    expect(perTarget(plan('3M', days))).toBe(93);
    expect(perTarget(plan('1Y', days))).toBe(372);
    // Months of months are exact.
    expect(plan('3M', SOME_NATIVES).base).toBe('1M');
    const months = ['1M'];
    expect(perTarget(plan('3M', months))).toBe(3);
    expect(perTarget(plan('1Y', months))).toBe(12);
  });

  it('nothing_nests_nothing_plans', () => {
    expect(planFold('1h', ['1D'])).toBeNull();
    expect(planFold('1h', [])).toBeNull();
  });

  it('a_native_answer_is_trimmed_to_the_newest_candles', () => {
    const hours = series(0, HOUR_MS, 10);
    const shown = shapeAnswer(plan('1h', SOME_NATIVES), hours, 10, 4);
    expect(opens(shown)).toEqual([6 * HOUR_MS, 7 * HOUR_MS, 8 * HOUR_MS, 9 * HOUR_MS]);
  });

  it('a_folded_answer_that_fills_the_request_loses_the_fragment_it_cut', () => {
    const threeHours = plan(tf(3, 'hour'), SOME_NATIVES);
    // Hours 1 to 8: the 00:00 bucket has only its last two hours, the 06:00 one its first three.
    const hourly = series(HOUR_MS, HOUR_MS, 8);
    const full = shapeAnswer(threeHours, hourly, 8, 10);
    expect(opens(full)).toEqual([3 * HOUR_MS, 6 * HOUR_MS]);
    // An answer shorter than the request began where the market did: its first bucket stays.
    const short = shapeAnswer(threeHours, hourly, 20, 10);
    expect(opens(short)).toEqual([0, 3 * HOUR_MS, 6 * HOUR_MS]);
  });

  it('a_short_answer_whose_window_began_inside_its_first_bucket_loses_that_bucket', () => {
    const threeHours = plan(tf(3, 'hour'), SOME_NATIVES);
    // The window began at 01:00 and held hours 1 to 8: the 00:00 bucket may have had an hour
    // before it, whatever the count says.
    const hourly = series(HOUR_MS, HOUR_MS, 8);
    const shown = shapeWindowAnswer(threeHours, hourly, 20, HOUR_MS, 10);
    expect(opens(shown)).toEqual([3 * HOUR_MS, 6 * HOUR_MS]);
  });

  it('a_short_answer_whose_window_began_on_a_bucket_boundary_keeps_its_first_bucket', () => {
    const threeHours = plan(tf(3, 'hour'), SOME_NATIVES);
    const hourly = series(0, HOUR_MS, 8);
    const shown = shapeWindowAnswer(threeHours, hourly, 20, 0, 10);
    expect(opens(shown)).toEqual([0, 3 * HOUR_MS, 6 * HOUR_MS]);
    // A window that began before the first candle's bucket opened held nothing of the one before.
    const later = series(3 * HOUR_MS, HOUR_MS, 5);
    const shownLater = shapeWindowAnswer(threeHours, later, 20, 2 * HOUR_MS, 10);
    expect(opens(shownLater)).toEqual([3 * HOUR_MS, 6 * HOUR_MS]);
  });

  it('a_window_answer_that_fills_the_request_still_loses_the_fragment_it_cut', () => {
    const threeHours = plan(tf(3, 'hour'), SOME_NATIVES);
    const hourly = series(HOUR_MS, HOUR_MS, 8);
    const shown = shapeWindowAnswer(threeHours, hourly, 8, 0, 10);
    expect(opens(shown)).toEqual([3 * HOUR_MS, 6 * HOUR_MS]);
  });

  it('a_window_answer_that_is_one_fragment_is_empty', () => {
    const threeHours = plan(tf(3, 'hour'), SOME_NATIVES);
    // The window began at 01:00 and held hours 1 and 2, which are all of the 00:00 bucket it saw.
    const hourly = series(HOUR_MS, HOUR_MS, 2);
    expect(shapeWindowAnswer(threeHours, hourly, 20, HOUR_MS, 10)).toEqual([]);
    // A whole bucket that follows the fragment is kept.
    const more = series(HOUR_MS, HOUR_MS, 3);
    const shown = shapeWindowAnswer(threeHours, more, 20, HOUR_MS, 10);
    expect(opens(shown)).toEqual([3 * HOUR_MS]);
  });

  it('a_window_that_began_at_new_york_midnight_keeps_the_quarter_its_first_month_opens', () => {
    // Alpaca stamps a month at New York midnight, five hours past UTC's: a window that began at
    // 01:00 UTC on January 1 has the whole of January, whatever the UTC bucket start says.
    const quarters = plan('3M', SOME_NATIVES);
    const lengths: [number, number][] = [
      [1, 31],
      [2, 29],
      [3, 31],
      [4, 30],
    ];
    const months = lengths.map(([month, days]) =>
      candle(at(2024, month, 1, 5, 0), days * DAY_MS, 100 + month),
    );
    const since = at(2024, 1, 1, 1, 0);
    const shown = shapeWindowAnswer(quarters, months, 20, since, 10);
    expect(opens(shown)).toEqual([day(2024, 1, 1), day(2024, 4, 1)]);
    // A window that began after the first month opened still cuts the quarter.
    const later = shapeWindowAnswer(quarters, months, 20, at(2024, 1, 1, 6, 0), 10);
    expect(opens(later)).toEqual([day(2024, 4, 1)]);
  });

  it('the_newest_bucket_is_the_base_candles_of_the_last_ones_bucket', () => {
    const threeHours = plan(tf(3, 'hour'), SOME_NATIVES);
    const hourly = series(0, HOUR_MS, 8);
    // Hours 6 and 7 make the forming 06:00 bucket.
    expect(opens(newestBucket(threeHours, hourly))).toEqual([6 * HOUR_MS, 7 * HOUR_MS]);
    expect(newestBucket(threeHours, [])).toEqual([]);
  });

  it('a_native_target_has_no_newest_bucket', () => {
    const native = plan('1h', SOME_NATIVES);
    expect(newestBucket(native, series(0, HOUR_MS, 4))).toEqual([]);
  });

  it('a_folded_answer_is_trimmed_after_folding', () => {
    const hourly = series(0, HOUR_MS, 24);
    const shown = shapeAnswer(plan(tf(3, 'hour'), SOME_NATIVES), hourly, 100, 3);
    expect(opens(shown)).toEqual([15 * HOUR_MS, 18 * HOUR_MS, 21 * HOUR_MS]);
    expect(nth(shown, 0).closeTime).toBe(18 * HOUR_MS - 1);
  });
});

describe('bucket properties', () => {
  /** 1950 to 2100: before the epoch too. */
  const anyTime = fc.integer({ min: -631_152_000_000, max: 4_102_444_800_000 });

  it('every time lies in its bucket, which ends where the next begins', () => {
    fc.assert(
      fc.property(canonicalTimeframe(), anyTime, (timeframe, time) => {
        const start = bucketStartMs(timeframe, time);
        const next = nextBucketStartMs(timeframe, time);
        expect(start).toBeLessThanOrEqual(time);
        expect(next).toBeGreaterThan(time);
        expect(bucketStartMs(timeframe, next - 1)).toBe(start);
        expect(bucketStartMs(timeframe, next)).toBe(next);
        expect(bucketStartMs(timeframe, start)).toBe(start);
      }),
    );
  });

  /** Every length a candle source lists, from DegenView's natives tables. */
  const NATIVE_POOL = ['1m', '2m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h'];
  const CALENDAR_POOL = ['1D', '2D', '1W', '2W', '1M', '2M', '3M', '6M'];

  it('folding through any base foldBase picks cuts the same candles as folding directly', () => {
    // One-minute candles fold into every intraday native; daily ones into every calendar native.
    const cases: [number, readonly Timeframe[]][] = [
      [MINUTE_MS, [...NATIVE_POOL, ...CALENDAR_POOL]],
      [DAY_MS, CALENDAR_POOL],
    ];
    for (const [spacingMs, pool] of cases) {
      fc.assert(
        fc.property(
          canonicalTimeframe(),
          fc.subarray([...pool], { minLength: 1 }),
          candleSeries({ spacingMs, maxLength: 2_000 }),
          (target, natives, candles) => {
            const native = foldBase(target, natives);
            fc.pre(native !== null);
            if (native === null) return;
            // Whole volumes, so sums in any order are exact.
            const raw = candles.map((bar) => ({ ...bar, volume: Math.round(bar.volume) }));
            const fromNative = foldCandles(foldCandles(raw, native, false), target, false);
            expect(fromNative, `${target} from ${native}`).toEqual(foldCandles(raw, target, false));
          },
        ),
        { numRuns: 60 },
      );
    }
  });
});
