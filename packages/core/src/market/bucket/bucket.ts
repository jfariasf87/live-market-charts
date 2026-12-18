// Ported from DegenView src/model/market/bucket/mod.rs (GPL-3.0-only).
// Where candles open and close, for any timeframe, and folding finer candles into coarser ones.
// Every provider, the chart and Pine cut buckets here, so one market looks the same whichever
// source serves it.
//
// Buckets are anchored in UTC:
//
// - Minutes and hours restart at midnight: a `22m` day has 65 full buckets and a shorter last one
//   that ends at 00:00.
// - Days count from 1970-01-01: the day number floored to a multiple of the count.
// - Weeks start on Monday: the week number (from Monday 1969-12-29) floored to a multiple of the
//   count.
// - Months count from 1970-01: the month number floored to a multiple of the count, so `3M` is the
//   calendar quarter and `12M` the calendar year.
//
// A bucket closes 1 ms before the next opens.
import type { Candle, Timeframe } from '@md/protocol/base';
import { civilFromDays, daysFromCivil, divEuclid, remEuclid } from '../../format/index.ts';
import {
  compareTimeframes,
  nominalMs,
  type TimeframeParts,
  timeframeLabel,
  timeframeParts,
} from '../timeframe/index.ts';

export const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
/** Day 0 (1970-01-01) was a Thursday: Monday 1969-12-29 is three days before it. */
const DAYS_BEFORE_FIRST_MONDAY = 3;
/** The most candles a gap fill may insert in one go; a longer silence is left as it is. */
const MAX_FILLED = 20_000;

/** The length of a minute or hour bucket. */
function intradayMs({ count, unit }: TimeframeParts): number {
  return count * (unit === 'minute' ? MINUTE_MS : HOUR_MS);
}

/** Months since 1970-01 of the month holding `days` (since the epoch). */
function monthIndex(days: number): number {
  const [year, month] = civilFromDays(days);
  return (year - 1970) * 12 + month - 1;
}

/** Midnight UTC on the first of the month `index` months after 1970-01. */
function monthStartMs(index: number): number {
  return daysFromCivil(1970 + divEuclid(index, 12), remEuclid(index, 12) + 1, 1) * DAY_MS;
}

function startOf(parts: TimeframeParts, timeMs: number): number {
  const { count } = parts;
  const days = divEuclid(timeMs, DAY_MS);
  switch (parts.unit) {
    case 'minute':
    case 'hour': {
      const midnight = days * DAY_MS;
      const length = intradayMs(parts);
      return midnight + divEuclid(timeMs - midnight, length) * length;
    }
    case 'day':
      return divEuclid(days, count) * count * DAY_MS;
    case 'week': {
      const weeks = divEuclid(days + DAYS_BEFORE_FIRST_MONDAY, 7);
      return (divEuclid(weeks, count) * count * 7 - DAYS_BEFORE_FIRST_MONDAY) * DAY_MS;
    }
    case 'month':
      return monthStartMs(divEuclid(monthIndex(days), count) * count);
  }
}

function nextStartOf(parts: TimeframeParts, timeMs: number): number {
  const { count } = parts;
  const start = startOf(parts, timeMs);
  switch (parts.unit) {
    // The last bucket of a day is cut short at midnight.
    case 'minute':
    case 'hour': {
      const midnight = divEuclid(start, DAY_MS) * DAY_MS;
      return Math.min(start + intradayMs(parts), midnight + DAY_MS);
    }
    case 'day':
      return start + count * DAY_MS;
    case 'week':
      return start + count * 7 * DAY_MS;
    case 'month':
      return monthStartMs(monthIndex(divEuclid(start, DAY_MS)) + count);
  }
}

/** Open time of the bucket of `timeframe` that contains `timeMs`. */
export function bucketStartMs(timeframe: Timeframe, timeMs: number): number {
  return startOf(timeframeParts(timeframe), timeMs);
}

/** Open time of the bucket after the one that contains `timeMs`. */
export function nextBucketStartMs(timeframe: Timeframe, timeMs: number): number {
  return nextStartOf(timeframeParts(timeframe), timeMs);
}

/**
 * Fold ascending candles into buckets of `timeframe`, the way Binance cuts them. Each bucket opens
 * at its start and closes a millisecond before the next; the forming last bucket is kept.
 *
 * `truncated` says the series starts where a request stopped rather than where the market began:
 * its first bucket is then a fragment and is dropped, so no bar shows a range the data did not
 * cover (unless it is the only bucket).
 */
export function foldCandles(
  candles: readonly Candle[],
  timeframe: Timeframe,
  truncated: boolean,
): Candle[] {
  const parts = timeframeParts(timeframe);
  const out: Candle[] = [];
  let last: Candle | undefined;
  for (const candle of candles) {
    const bucket = startOf(parts, candle.openTime);
    if (last !== undefined && last.openTime === bucket) {
      last.high = Math.max(last.high, candle.high);
      last.low = Math.min(last.low, candle.low);
      last.close = candle.close;
      last.volume += candle.volume;
    } else {
      last = { ...candle, openTime: bucket, closeTime: nextStartOf(parts, bucket) - 1 };
      out.push(last);
    }
  }
  const first = candles[0];
  const firstBucket = out[0];
  if (
    truncated &&
    first !== undefined &&
    firstBucket !== undefined &&
    first.openTime > firstBucket.openTime &&
    out.length > 1
  ) {
    out.shift();
  }
  return out;
}

/**
 * The coarsest of the `natives` whose buckets nest exactly inside `target`'s, so `target` can be
 * folded from it: `target` itself when it is native. `null` when no native does. The answer is
 * canonical text.
 *
 * Intraday natives must divide the day (their buckets restart at midnight like every intraday
 * bucket here; one that does not has an anchoring a provider chooses, not us) and, for an intraday
 * target, divide the target. Days nest in days of a multiple of their count, and in weeks and
 * months as single days; weeks in weeks, months in months.
 */
export function foldBase(target: Timeframe, natives: readonly Timeframe[]): Timeframe | null {
  const wanted = timeframeLabel(target);
  const labels = natives.map(timeframeLabel);
  if (labels.includes(wanted)) return wanted;
  let best: Timeframe | null = null;
  for (const native of labels) {
    if (nestsIn(native, wanted) && (best === null || compareTimeframes(native, best) > 0)) {
      best = native;
    }
  }
  return best;
}

/**
 * Whether every bucket of `base` lies inside one bucket of `target`, and every bucket of `target`
 * is whole buckets of `base`.
 */
function nestsIn(base: Timeframe, target: Timeframe): boolean {
  const from = timeframeParts(base);
  const to = timeframeParts(target);
  const fromIntraday = from.unit === 'minute' || from.unit === 'hour';
  const toIntraday = to.unit === 'minute' || to.unit === 'hour';
  if (fromIntraday) {
    const length = nominalMs(base);
    return DAY_MS % length === 0 && (!toIntraday || nominalMs(target) % length === 0);
  }
  if (from.unit === 'day' && to.unit === 'day') return to.count % from.count === 0;
  if (from.unit === 'day' && (to.unit === 'week' || to.unit === 'month')) return from.count === 1;
  if ((from.unit === 'week' || from.unit === 'month') && from.unit === to.unit) {
    return to.count % from.count === 0;
  }
  return false;
}

/**
 * Insert a flat, volume-less candle (at the previous close) for every interval a source skipped
 * between candles, and up to the interval holding `nowMs`, so bars are evenly spaced like an
 * exchange's. Intervals are `stepMs` wide and aligned to the epoch (hours, days). At most 20,000
 * candles are inserted: a longer silence is left as it is.
 */
export function fillGaps(candles: readonly Candle[], stepMs: number, nowMs: number): Candle[] {
  if (stepMs <= 0 || candles.length === 0) return [...candles];
  const out: Candle[] = [];
  const filled = { count: 0 };
  for (const candle of candles) {
    const previous = out.at(-1);
    if (previous !== undefined) fillBetween(out, previous, candle.openTime, stepMs, filled);
    out.push(candle);
  }
  const current = divEuclid(nowMs, stepMs) * stepMs;
  const last = out.at(-1);
  if (last !== undefined) fillBetween(out, last, current + stepMs, stepMs, filled);
  return out;
}

/** Flat candles after `previous`, one per `stepMs`, strictly before `until`. */
function fillBetween(
  out: Candle[],
  previous: Candle,
  until: number,
  stepMs: number,
  filled: { count: number },
): void {
  const missing = Math.trunc((until - previous.openTime) / stepMs) - 1;
  if (missing <= 0 || filled.count + missing > MAX_FILLED) return;
  filled.count += missing;
  const price = previous.close;
  for (let index = 1; index <= missing; index += 1) {
    const openTime = previous.openTime + index * stepMs;
    out.push({
      openTime,
      closeTime: openTime + stepMs - 1,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 0,
    });
  }
}
