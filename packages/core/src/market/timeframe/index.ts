// Ported from DegenView src/model/market/timeframe/mod.rs (GPL-3.0-only).
// A candle length: a count of minutes, hours, days, weeks or months, in @md/protocol's canonical
// text. `Timeframe` is a value, not a closed list: `22m`, `3h` and `2D` are as real as `1D`.
// `PRESET_TIMEFRAMES` are the chips the timeframe picker lists. Where a candle opens and closes is
// `@md/core/market/bucket`'s business.
import type { Timeframe } from '@md/protocol/base';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** The largest count DegenView's `u16` holds: a longer count is out of range for any unit. */
const COUNT_CEILING = 65_535;

/** What a timeframe's count counts, shortest first. Seconds are not offered. */
export const TIME_UNITS = ['minute', 'hour', 'day', 'week', 'month'] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

const MAX_COUNT: Readonly<Record<TimeUnit, number>> = {
  minute: 1_440,
  hour: 24,
  day: 365,
  week: 52,
  month: 12,
};

/** The unit's name for a list of them, as in "Minutes go from 1 to 1440". */
const PLURAL: Readonly<Record<TimeUnit, string>> = {
  minute: 'Minutes',
  hour: 'Hours',
  day: 'Days',
  week: 'Weeks',
  month: 'Months',
};

/** The unit's name for one candle, as in "22-minute candles". */
const SINGULAR: Readonly<Record<TimeUnit, string>> = {
  minute: 'minute',
  hour: 'hour',
  day: 'day',
  week: 'week',
  month: 'month',
};

/** The largest count a timeframe of `unit` takes. */
export function timeUnitMaxCount(unit: TimeUnit): number {
  return MAX_COUNT[unit];
}

/** The group a timeframe is listed under in a picker. */
export type TimeframeSection = 'minutes' | 'hours' | 'days_and_up';

/** Why a count and unit, or some text, is not a timeframe. `timeframeErrorMessage` words it. */
export type TimeframeParseError =
  | { readonly kind: 'malformed' }
  | { readonly kind: 'zero' }
  | { readonly kind: 'seconds_unsupported' }
  | { readonly kind: 'out_of_range'; readonly unit: TimeUnit; readonly max: number }
  | { readonly kind: 'years_unsupported' };

export type TimeframeResult =
  | { readonly ok: true; readonly value: Timeframe }
  | { readonly ok: false; readonly error: TimeframeParseError };

/**
 * A timeframe's count and unit in DegenView's canonical form: minutes that make whole hours (up to
 * 24) are hours, and the year is 12 months.
 */
export interface TimeframeParts {
  readonly count: number;
  readonly unit: TimeUnit;
}

type PartsResult =
  | { readonly ok: true; readonly parts: TimeframeParts }
  | { readonly ok: false; readonly error: TimeframeParseError };

/** The chips the timeframe picker offers, shortest first: four to each section's row. */
export const PRESET_TIMEFRAMES: readonly Timeframe[] = Object.freeze([
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '8h',
  '12h',
  '1D',
  '1W',
  '1M',
  '1Y',
]);

function newParts(count: number, unit: TimeUnit): PartsResult {
  if (!Number.isSafeInteger(count) || count < 0) {
    return { ok: false, error: { kind: 'malformed' } };
  }
  if (count === 0) {
    return { ok: false, error: { kind: 'zero' } };
  }
  const max = MAX_COUNT[unit];
  if (count > max) {
    return { ok: false, error: { kind: 'out_of_range', unit, max } };
  }
  if (unit === 'minute' && count % 60 === 0) {
    return { ok: true, parts: { count: count / 60, unit: 'hour' } };
  }
  return { ok: true, parts: { count, unit } };
}

function format(parts: TimeframeParts): Timeframe {
  switch (parts.unit) {
    case 'minute':
      return `${parts.count}m`;
    case 'hour':
      return `${parts.count}h`;
    case 'day':
      return `${parts.count}D`;
    case 'week':
      return `${parts.count}W`;
    case 'month':
      return parts.count === 12 ? '1Y' : `${parts.count}M`;
  }
}

function toResult(result: PartsResult): TimeframeResult {
  return result.ok ? { ok: true, value: format(result.parts) } : result;
}

/** Whether `character` is an ASCII digit. */
function isDigit(character: string): boolean {
  return character >= '0' && character <= '9';
}

function parseParts(input: string): PartsResult {
  const text = input.trim();
  let digitsEnd = 0;
  while (digitsEnd < text.length && isDigit(text.charAt(digitsEnd))) digitsEnd += 1;
  if (digitsEnd === 0) {
    return { ok: false, error: { kind: 'malformed' } };
  }
  const count = Math.min(Number(text.slice(0, digitsEnd)), COUNT_CEILING);
  const letters = [...text.slice(digitsEnd).trimStart()];
  if (letters.length > 1) {
    return { ok: false, error: { kind: 'malformed' } };
  }
  switch (letters[0]) {
    case 's':
    case 'S':
      return { ok: false, error: { kind: 'seconds_unsupported' } };
    case undefined:
    case 'm':
      return newParts(count, 'minute');
    case 'h':
    case 'H':
      return newParts(count, 'hour');
    case 'd':
    case 'D':
      return newParts(count, 'day');
    case 'w':
    case 'W':
      return newParts(count, 'week');
    case 'M':
      return newParts(count, 'month');
    case 'y':
    case 'Y':
      if (count === 0) return { ok: false, error: { kind: 'zero' } };
      if (count === 1) return { ok: true, parts: { count: 12, unit: 'month' } };
      return { ok: false, error: { kind: 'years_unsupported' } };
    default:
      return { ok: false, error: { kind: 'malformed' } };
  }
}

/**
 * A timeframe of `count` `unit`s, in its one canonical text: minutes that make whole hours (up to
 * 24) become hours, and 12 months is `1Y`. A count that is not a whole number is malformed.
 */
export function makeTimeframe(count: number, unit: TimeUnit): TimeframeResult {
  return toResult(newParts(count, unit));
}

/**
 * Reads `22m`, `3h`, `2D`, `1W`, `3M` and `1Y`: digits, then an optional unit (spaces around and
 * between are fine). With no unit the count is minutes, as on TradingView. `m` is minutes and `M`
 * months; the other units take either case. Also reads the interval tokens providers take (`1h`,
 * `1d`, `1w`, `1M`, `15m`). The value is the canonical text `Timeframe` names.
 */
export function parseTimeframe(text: string): TimeframeResult {
  return toResult(parseParts(text));
}

/** What is wrong, written for the person typing the timeframe. */
export function timeframeErrorMessage(error: TimeframeParseError): string {
  switch (error.kind) {
    case 'malformed':
      return 'Type a number and a unit: 22m, 3h, 2D, 1W, 3M';
    case 'zero':
      return "A timeframe can't be zero";
    case 'seconds_unsupported':
      return "Seconds aren't supported";
    case 'out_of_range':
      return `${PLURAL[error.unit]} go from 1 to ${error.max}`;
    case 'years_unsupported':
      return 'Only 1Y is a year; use up to 12M for anything shorter';
  }
}

/**
 * The count and unit of `timeframe`. It must be a timeframe: the protocol schema's canonical text,
 * or any spelling `parseTimeframe` reads (`60m` is one hour). Anything else is a caller's bug and
 * throws a `RangeError`.
 */
export function timeframeParts(timeframe: Timeframe): TimeframeParts {
  const result = parseParts(timeframe);
  if (!result.ok) {
    throw new RangeError(`${JSON.stringify(timeframe)} is not a timeframe`);
  }
  return result.parts;
}

/**
 * The text shown for the timeframe, which is its canonical text: `22m`, `3h`, `2D`, `1W`, `3M`,
 * `1Y`. A spelling the schema also accepts is made canonical (`60m` → `1h`, `1440m` → `24h`).
 */
export function timeframeLabel(timeframe: Timeframe): Timeframe {
  return format(timeframeParts(timeframe));
}

export function timeframeSection(timeframe: Timeframe): TimeframeSection {
  switch (timeframeParts(timeframe).unit) {
    case 'minute':
      return 'minutes';
    case 'hour':
      return 'hours';
    default:
      return 'days_and_up';
  }
}

/** Minutes and hours: the candles of one trading day. */
export function isIntraday(timeframe: Timeframe): boolean {
  const { unit } = timeframeParts(timeframe);
  return unit === 'minute' || unit === 'hour';
}

/** Whether the timeframe is a calendar year: `1Y` (`12M`). */
export function isYear(timeframe: Timeframe): boolean {
  const { count, unit } = timeframeParts(timeframe);
  return unit === 'month' && count === 12;
}

/** A sentence-case name for tooltips: "Daily candles", "22-minute candles". */
export function timeframeDescription(timeframe: Timeframe): string {
  const { count, unit } = timeframeParts(timeframe);
  if (count === 1 && (unit === 'minute' || unit === 'hour')) return `One-${SINGULAR[unit]} candles`;
  if (count === 1 && unit === 'day') return 'Daily candles';
  if (count === 1 && unit === 'week') return 'Weekly candles';
  if (count === 1 && unit === 'month') return 'Monthly candles';
  if (count === 3 && unit === 'month') return 'Quarterly candles';
  if (count === 12 && unit === 'month') return 'Yearly candles';
  return `${count}-${SINGULAR[unit]} candles`;
}

/**
 * The interval token every provider is asked for: `22m`, `3h`, `2d`, `1w`, `3M`, `1Y`. A source
 * with no such candle folds finer ones (`@md/core/market/bucket`'s `foldCandles`).
 */
export function timeframeInterval(timeframe: Timeframe): string {
  const parts = timeframeParts(timeframe);
  const { count } = parts;
  switch (parts.unit) {
    case 'minute':
      return `${count}m`;
    case 'hour':
      return `${count}h`;
    case 'day':
      return `${count}d`;
    case 'week':
      return `${count}w`;
    case 'month':
      return count === 12 ? '1Y' : `${count}M`;
  }
}

function partsNominalMs({ count, unit }: TimeframeParts): number {
  switch (unit) {
    case 'minute':
      return count * MINUTE_MS;
    case 'hour':
      return count * HOUR_MS;
    case 'day':
      return count * DAY_MS;
    case 'week':
      return count * 7 * DAY_MS;
    case 'month':
      if (count === 3) return 91 * DAY_MS;
      if (count === 12) return 365 * DAY_MS;
      return count * 30 * DAY_MS;
  }
}

/**
 * A candle's nominal length in milliseconds. Minutes to weeks are exact. Calendar months are
 * approximate (30 days each, except a quarter at 91 and a year at 365): it is only used where a
 * candle's span is capped by the next candle's open anyway, such as aligning one market's candles
 * to another's.
 */
export function nominalMs(timeframe: Timeframe): number {
  return partsNominalMs(timeframeParts(timeframe));
}

/**
 * Orders shorter candles first, and two lengths of one duration (`24h`, `1D`) by unit. Equal
 * timeframes (`60m`, `1h`) compare 0.
 */
export function compareTimeframes(a: Timeframe, b: Timeframe): number {
  const left = timeframeParts(a);
  const right = timeframeParts(b);
  return (
    partsNominalMs(left) - partsNominalMs(right) ||
    TIME_UNITS.indexOf(left.unit) - TIME_UNITS.indexOf(right.unit)
  );
}
