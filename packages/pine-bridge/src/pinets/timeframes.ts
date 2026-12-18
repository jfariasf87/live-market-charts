// Timeframe conversions between @md/protocol's `Timeframe`, PineTS's timeframe strings, and a
// feed's bar length (`docs/pine-ts.md` §4.d "Timeframes").
import { makeTimeframe, type TimeUnit, timeframeParts } from '@md/core/market/timeframe';
import { type Timeframe, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';

/** Minimal bar timing shape accepted by `feedBarSeconds` and `feedTimeframe`. */
export interface BarTiming {
  readonly openTime: number;
  readonly closeTime: number;
}

const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 3_600;
const DAY_SECONDS = 86_400;
const WEEK_SECONDS = 604_800;
/** Pine's nominal month (30 days), matching DegenView's `pine::time::bucket::timeframe_of`. */
const MONTH_SECONDS = 30 * DAY_SECONDS;
const MIN_MONTH_SECONDS = 28 * DAY_SECONDS;
const MAX_MONTH_SECONDS = 31 * DAY_SECONDS;
const MAX_DIRECT_MINUTES = 1_440;
/** Fallback feed timeframe when a feed has no barSeconds, no closed bar, and fewer than two bars. */
const DEFAULT_FEED_TIMEFRAME = '1D';

const PINE_TIMEFRAME_RE = /^(\d*)([a-zA-Z]?)$/;

const TIMEFRAME_UNITS: readonly (readonly [number, TimeUnit])[] = [
  [MONTH_SECONDS, 'month'],
  [WEEK_SECONDS, 'week'],
  [DAY_SECONDS, 'day'],
  [MINUTE_SECONDS, 'minute'],
];

/** Result of parsing a PineTS timeframe string into seconds and a fetchable protocol timeframe. */
export interface ParsedPineTsTimeframe {
  readonly seconds: number;
  readonly timeframe: Timeframe | null;
}

/**
 * Converts a protocol `Timeframe` into the string PineTS expects:
 * `Nm` → `N`, `Nh` → `N × 60`, `ND` → `ND`, `NW` → `NW`, `NM` → `NM`, `1Y` → `12M`.
 */
export function toPineTsTimeframe(timeframe: Timeframe): string {
  const { count, unit } = timeframeParts(timeframe);
  switch (unit) {
    case 'minute':
      return String(count);
    case 'hour':
      return String(count * 60);
    case 'day':
      return `${count}D`;
    case 'week':
      return `${count}W`;
    case 'month':
      return `${count}M`;
  }
}

/**
 * Maps a bar length in seconds to a protocol `Timeframe` using DegenView's `timeframe_of` rules:
 * `null` under 60 s or for fractional seconds; otherwise the first of 30 days (months), 7 days
 * (weeks), 1 day (days), or 1 minute (minutes) that divides it evenly, via `makeTimeframe`.
 */
export function timeframeOf(seconds: number): Timeframe | null {
  if (!Number.isFinite(seconds)) return null;
  const whole = Math.round(seconds);
  if (whole < MINUTE_SECONDS || Math.abs(seconds - whole) > 1e-6) {
    return null;
  }
  for (const [length, unit] of TIMEFRAME_UNITS) {
    if (whole % length === 0) {
      const result = makeTimeframe(whole / length, unit);
      return result.ok ? result.value : null;
    }
  }
  return null;
}

/**
 * Parses a PineTS timeframe string into its bar length in seconds (with Pine's 30-day month) and
 * corresponding protocol `Timeframe` (`null` when no protocol timeframe represents that length).
 * Returns `null` when `value` is not a valid positive timeframe string.
 */
export function fromPineTsTimeframe(value: string): ParsedPineTsTimeframe | null {
  const trimmed = value.trim();
  const match = PINE_TIMEFRAME_RE.exec(trimmed);
  if (match === null) return null;

  const digits = match[1] ?? '';
  const unit = match[2] ?? '';
  if (digits === '' && unit === '') return null;

  const count = digits === '' ? 1 : Number(digits);
  if (!Number.isSafeInteger(count) || count <= 0) return null;

  let seconds: number;
  switch (unit) {
    case '':
      seconds = count * MINUTE_SECONDS;
      break;
    case 'S':
    case 's':
      seconds = count;
      break;
    case 'm':
      if (digits === '') return null;
      seconds = count * MINUTE_SECONDS;
      break;
    case 'h':
    case 'H':
      seconds = count * HOUR_SECONDS;
      break;
    case 'D':
    case 'd':
      seconds = count * DAY_SECONDS;
      break;
    case 'W':
    case 'w':
      seconds = count * WEEK_SECONDS;
      break;
    case 'M':
      seconds = count * MONTH_SECONDS;
      break;
    default:
      return null;
  }

  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return { seconds, timeframe: timeframeOf(seconds) };
}

/**
 * Infers a feed's bar length in seconds: explicit `barSeconds` when positive, else
 * `round((closeTime - openTime + 1) / 1000)` of the last bar whose close time is not
 * `UNCONFIRMED_CLOSE_TIME`, else the gap between the last two bars' open times.
 */
export function feedBarSeconds(
  bars: readonly BarTiming[],
  barSeconds?: number | null,
): number | null {
  if (
    barSeconds !== null &&
    barSeconds !== undefined &&
    Number.isFinite(barSeconds) &&
    barSeconds > 0
  ) {
    return barSeconds;
  }

  for (let i = bars.length - 1; i >= 0; i -= 1) {
    const bar = bars[i];
    if (bar === undefined) continue;
    if (
      bar.closeTime !== UNCONFIRMED_CLOSE_TIME &&
      Number.isFinite(bar.openTime) &&
      Number.isFinite(bar.closeTime)
    ) {
      const seconds = Math.round((bar.closeTime - bar.openTime + 1) / 1_000);
      if (seconds > 0) return seconds;
    }
  }

  if (bars.length >= 2) {
    const prev = bars[bars.length - 2];
    const last = bars[bars.length - 1];
    if (prev !== undefined && last !== undefined) {
      const gap = Math.round((last.openTime - prev.openTime) / 1_000);
      if (gap > 0) return gap;
    }
  }

  return null;
}

/**
 * Formats a positive bar length in seconds as PineTS's feed timeframe string:
 * `M` for 28..31 days, `NW` for multiples of 604,800, `ND` for multiples of 86,400,
 * `N` minutes for multiples of 60 up to 1,440, else `NS`.
 */
export function secondsToFeedTimeframe(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds));
  if (whole >= MIN_MONTH_SECONDS && whole <= MAX_MONTH_SECONDS) {
    return 'M';
  }
  if (whole % WEEK_SECONDS === 0) {
    return `${whole / WEEK_SECONDS}W`;
  }
  if (whole % DAY_SECONDS === 0) {
    return `${whole / DAY_SECONDS}D`;
  }
  if (whole % MINUTE_SECONDS === 0) {
    const minutes = whole / MINUTE_SECONDS;
    if (minutes <= MAX_DIRECT_MINUTES) {
      return String(minutes);
    }
  }
  return `${whole}S`;
}

/**
 * The feed's own timeframe string handed to `new PineTS(provider, tickerId, timeframe)`.
 */
export function feedTimeframe(bars: readonly BarTiming[], barSeconds?: number | null): string {
  const seconds = feedBarSeconds(bars, barSeconds);
  if (seconds === null) return DEFAULT_FEED_TIMEFRAME;
  return secondsToFeedTimeframe(seconds);
}
