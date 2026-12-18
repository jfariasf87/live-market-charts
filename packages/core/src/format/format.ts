// Ported from DegenView src/format.rs (GPL-3.0-only).
// The app's plain text forms: a price by its magnitude, a card's headline, thousands grouping, UTC
// timestamps (written and read back), ISO-8601 instants and plural nouns. No locale: thousands are
// grouped with commas and the point is a point.

import { civilFromDays, daysFromCivil, divEuclid, remEuclid } from './calendar.ts';
import { fixed } from './fixed.ts';

/** A price with as many decimals as its magnitude needs: 2 from 1,000 (grouped), 4, 6, then 8. */
export function price(value: number): string {
  const magnitude = Math.abs(value);
  let decimals: number;
  if (magnitude >= 1_000) {
    decimals = 2;
  } else if (magnitude >= 1) {
    decimals = 4;
  } else if (magnitude >= 0.01) {
    decimals = 6;
  } else {
    decimals = 8;
  }
  const text = fixed(value, decimals);
  return magnitude >= 1_000 ? groupThousands(text) : text;
}

/**
 * The chart card's price line: `$68,432.15` (two to eight decimals, as many as the price needs),
 * or `66.5%` for a prediction market's 0…1 probability.
 */
export function headline(value: number, probability: boolean): string {
  if (probability) {
    // Rust's `clamp`, which keeps `-0` and `NaN` where `Math.max` would make `-0` a `0`.
    let percent = value * 100;
    if (percent < 0) {
      percent = 0;
    } else if (percent > 100) {
      percent = 100;
    }
    return `${fixed(percent, 1)}%`;
  }
  const text = fixed(Math.abs(value), 8);
  const dot = text.indexOf('.');
  const integer = dot === -1 ? text : text.slice(0, dot);
  const fraction = (dot === -1 ? '' : text.slice(dot + 1)).replace(/0+$/, '').padEnd(2, '0');
  const sign = value < 0 ? '-' : '';
  return `${sign}$${groupThousands(integer)}.${fraction}`;
}

/** Commas between the thousands of a number written as text: `-1234567.5` → `-1,234,567.5`. */
export function groupThousands(text: string): string {
  const dot = text.indexOf('.');
  const integer = dot === -1 ? text : text.slice(0, dot);
  const fraction = dot === -1 ? '' : text.slice(dot + 1);
  const sign = integer.startsWith('-') ? '-' : '';
  const digits = sign === '' ? integer : integer.slice(1);
  let output = '';
  for (let index = 0; index < digits.length; index += 1) {
    if (index > 0 && (digits.length - index) % 3 === 0) {
      output += ',';
    }
    output += digits.charAt(index);
  }
  return fraction === '' ? `${sign}${output}` : `${sign}${output}.${fraction}`;
}

/** A UTC moment as `YYYY-MM-DD HH:MM`, from epoch milliseconds (a whole number). */
export function timestamp(epochMs: number): string {
  const seconds = divEuclid(epochMs, 1_000);
  const days = divEuclid(seconds, 86_400);
  const remainder = remEuclid(seconds, 86_400);
  const [year, month, day] = civilFromDays(days);
  const clock = `${pad(Math.floor(remainder / 3_600), 2)}:${pad(Math.floor((remainder % 3_600) / 60), 2)}`;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)} ${clock}`;
}

/**
 * Reads a UTC date and time the way `timestamp` writes it: `YYYY-MM-DD`, `YYYY-MM-DD HH:MM` or
 * `YYYY-MM-DD HH:MM:SS` (a `T` may stand for the space and a trailing `Z` is ignored). Returns
 * epoch milliseconds, or `undefined` for anything that is not a real calendar moment.
 */
export function parseTimestamp(input: string): number | undefined {
  const text = trimWhitespace(trimWhitespace(input).replace(/[Zz]+$/, ''));
  const split = text.search(/[ T]/);
  const date = split === -1 ? text : text.slice(0, split);
  const time = split === -1 ? '' : trimWhitespace(text.slice(split + 1));
  const parts = date.split('-');
  if (parts.length !== 3) {
    return undefined;
  }
  const [year, month, day] = parts.map(parseInteger);
  if (year === undefined || month === undefined || day === undefined) {
    return undefined;
  }
  if (year < 1 || year > 9999 || month < 1 || month > 12) {
    return undefined;
  }
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  let daysInMonth = 31;
  if (month === 2) {
    daysInMonth = leap ? 29 : 28;
  } else if (month === 4 || month === 6 || month === 9 || month === 11) {
    daysInMonth = 30;
  }
  if (day < 1 || day > daysInMonth) {
    return undefined;
  }
  let [hours, minutes, seconds] = [0, 0, 0];
  if (time !== '') {
    const clock = time.split(':');
    if (clock.length > 3) {
      return undefined;
    }
    const [h, m = '0', s = '0'] = clock;
    const [parsedHours, parsedMinutes, parsedSeconds] = [h ?? '', m, s].map(parseInteger);
    if (parsedHours === undefined || parsedMinutes === undefined || parsedSeconds === undefined) {
      return undefined;
    }
    [hours, minutes, seconds] = [parsedHours, parsedMinutes, parsedSeconds];
  }
  if (hours < 0 || hours >= 24 || minutes < 0 || minutes >= 60 || seconds < 0 || seconds >= 60) {
    return undefined;
  }
  const days = daysFromCivil(year, month, day);
  return ((days * 24 + hours) * 60 + minutes) * 60_000 + seconds * 1_000;
}

/** An ISO-8601 UTC instant, `2024-01-15T15:00:00.000Z`: the form Coinbase's candle query expects. */
export function iso8601(epochMs: number): string {
  const seconds = divEuclid(epochMs, 1_000);
  const days = divEuclid(seconds, 86_400);
  const remainder = remEuclid(seconds, 86_400);
  const [year, month, day] = civilFromDays(days);
  const clock = [
    Math.floor(remainder / 3_600),
    Math.floor((remainder % 3_600) / 60),
    remainder % 60,
  ]
    .map((part) => pad(part, 2))
    .join(':');
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}T${clock}.000Z`;
}

/**
 * An ISO-8601 UTC instant (`2024-01-15T15:00:00Z`, optional fractional seconds) in epoch
 * milliseconds. Fractions past the millisecond are cut, an offset after the seconds is ignored and
 * the date is not checked against the calendar, as DegenView reads exchange payloads.
 */
export function parseIso8601(input: string): number | undefined {
  const trimmed = trimWhitespace(input);
  const text = trimmed.endsWith('Z') ? trimmed.slice(0, -1) : trimmed;
  const t = text.indexOf('T');
  if (t === -1) {
    return undefined;
  }
  const [year, month, day] = text.slice(0, t).split('-').map(parseInteger);
  if (year === undefined || month === undefined || day === undefined) {
    return undefined;
  }
  const time = text.slice(t + 1).split(/[+-]/)[0] ?? '';
  const dot = time.indexOf('.');
  const clock = dot === -1 ? time : time.slice(0, dot);
  const fraction = dot === -1 ? '' : time.slice(dot + 1);
  const [hourText, minuteText, secondText] = clock.split(':');
  const hour = parseInteger(hourText ?? '');
  const minute = minuteText === undefined ? undefined : parseInteger(minuteText);
  const second = secondText === undefined ? 0 : parseInteger(secondText);
  const millis = parseInteger([...fraction, '0', '0', '0'].slice(0, 3).join(''));
  if (hour === undefined || minute === undefined || second === undefined || millis === undefined) {
    return undefined;
  }
  const days = daysFromCivil(year, month, day);
  return (days * 86_400 + hour * 3_600 + minute * 60 + second) * 1_000 + millis;
}

/** `count` and the noun that agrees with it: "1 alert", "3 alerts". */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Rust's `{:0width$}` of a whole number: zeros after the sign, the sign counting in the width. */
function pad(value: number, width: number): string {
  const digits = String(Math.abs(value));
  return value < 0 ? `-${digits.padStart(width - 1, '0')}` : digits.padStart(width, '0');
}

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

/** Rust's `str::parse::<i64>`: an optional sign and ASCII digits, nothing else, within range. */
function parseInteger(text: string): number | undefined {
  if (!/^[+-]?[0-9]+$/.test(text)) {
    return undefined;
  }
  const value = BigInt(text);
  return value < I64_MIN || value > I64_MAX ? undefined : Number(value);
}

/** Rust's `str::trim`: Unicode `White_Space`, which differs from JavaScript's `trim` at the edges. */
function trimWhitespace(text: string): string {
  return text.replace(RUST_WHITESPACE_START, '').replace(RUST_WHITESPACE_END, '');
}

const RUST_WHITESPACE =
  '\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const RUST_WHITESPACE_START = new RegExp(`^[${RUST_WHITESPACE}]+`, 'u');
const RUST_WHITESPACE_END = new RegExp(`[${RUST_WHITESPACE}]+$`, 'u');
