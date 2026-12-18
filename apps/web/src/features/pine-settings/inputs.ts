// Ported from DegenView src/pine_studio/inputs.rs (`prune_values`, `apply_edit`, `groups`,
// `option_titles`, `menu_width`, `rgba_from_color`, `IntBounds`, `FloatBounds`, `limits_hint`,
// `parse_int`, `parse_float`, `places_of`, `round_to`, `format_time`, `parse_time`, `SOURCES`,
// `TIMEFRAMES`, `session_is_valid`) and src/pine/time/trading_session.rs (`TradingSession::parse`)
// (GPL-3.0-only).
// What the Inputs tab knows about a script's `input.*()` declarations, apart from how it draws
// them: their groups, the values to pick from, what a number field accepts and how its arrows move,
// the time and colour forms, and that a value equal to the default is no override at all.
import { fixed } from '@md/core/format';
import type { StoredInput, Timeframe } from '@md/protocol/base';
import type { InputDefinition, InputValues } from '@md/protocol/pine';
import { en, type Messages } from '../../i18n/en.ts';

/** What a card changed. */
export type InputEdit =
  | { readonly kind: 'set'; readonly id: string; readonly value: StoredInput }
  | { readonly kind: 'reset' };

function sameValue(a: StoredInput | undefined, b: StoredInput): boolean {
  return a !== undefined && a.kind === b.kind && a.value === b.value;
}

/** Keeps only the overrides whose input still exists with the same kind of value. */
export function pruneValues(values: InputValues, inputs: readonly InputDefinition[]): InputValues {
  return Object.fromEntries(
    Object.entries(values).filter(([id, value]) =>
      inputs.some((input) => input.id === id && input.defaultValue.kind === value.kind),
    ),
  );
}

/** Applies a card's change: a value equal to the default is no override at all. */
export function applyEdit(
  values: InputValues,
  inputs: readonly InputDefinition[],
  edit: InputEdit,
): InputValues {
  if (edit.kind === 'reset') return {};
  const fallback = inputs.find((input) => input.id === edit.id)?.defaultValue;
  const { [edit.id]: _dropped, ...rest } = values;
  return sameValue(fallback, edit.value) ? rest : { ...rest, [edit.id]: edit.value };
}

/** Inputs sectioned by their `group`, in the order each group first appears. */
export function groups(
  inputs: readonly InputDefinition[],
): { readonly title: string | null; readonly inputs: InputDefinition[] }[] {
  const found: { title: string | null; inputs: InputDefinition[] }[] = [];
  for (const input of inputs) {
    const group = found.find((each) => each.title === input.group);
    if (group === undefined) found.push({ title: input.group, inputs: [input] });
    else group.inputs.push(input);
  }
  return found;
}

/** A stored value as the text it shows as. */
export function valueText(value: StoredInput): string {
  return String(value.value);
}

/**
 * An options input's choices: the stored value and the title the menu shows for it. Ours: an int or
 * a float with options picks from a menu too (DegenView types them in).
 */
export function optionTitles(
  input: InputDefinition,
): { readonly value: StoredInput; readonly title: string }[] {
  return (input.options ?? []).map((option, index) => ({
    value: option,
    title: input.optionTitles?.[index] ?? valueText(option),
  }));
}

/** Whether an options menu's longest title would crowd the card: it is then cut to fit. */
export function menuIsCapped(titles: readonly string[]): boolean {
  return Math.max(0, ...titles.map((title) => [...title].length)) > 20;
}

/** `RRGGBBAA` packed, as `#rrggbb` for a colour well; the alpha is kept apart. */
export function wellColor(rgba: number): string {
  return `#${((rgba >>> 8) & 0xffffff).toString(16).padStart(6, '0')}`;
}

/** A colour well's `#rrggbb` with `alpha` (0–255), packed `RRGGBBAA`. */
export function packedColor(well: string, alpha: number): number {
  const rgb = Number.parseInt(well.replace(/^#/, ''), 16);
  return ((rgb << 8) | (alpha & 0xff)) >>> 0;
}

// MARK: Numbers

/** How far one arrow press moves a number: a step, ten steps with ⇧, a tenth of a step with ⌥. */
export type Stride = 'fine' | 'normal' | 'coarse';
export type StepDirection = 'up' | 'down';

/** The stride a key press's modifiers say. */
export function strideOf(event: { readonly shiftKey: boolean; readonly altKey: boolean }): Stride {
  if (event.shiftKey) return 'coarse';
  return event.altKey ? 'fine' : 'normal';
}

/** What a numeric input (integer or float) knows about its own values. */
export interface NumberKind {
  format(value: number): string;
  /** The number a buffer holds, or `null` when it is not one. */
  parse(text: string): number | null;
  contains(value: number): boolean;
  clamp(value: number): number;
  /** `value` moved one `stride` in `direction`, within the limits. */
  nudge(value: number, direction: StepDirection, stride: Stride): number;
  /** The tooltip for a field with declared limits. */
  hint(): string | null;
}

/** "2 to 200", "2 or more", "200 or less". */
function limitsHint(min: string | null, max: string | null, m: Messages): string | null {
  if (min !== null && max !== null) return m.pineSettings.inputs.limitsRange(min, max);
  if (min !== null) return m.pineSettings.inputs.limitsMin(min);
  if (max !== null) return m.pineSettings.inputs.limitsMax(max);
  return null;
}

/** The text form of a Rust float literal: digits, a point, an exponent, `inf` or `NaN`. */
const RUST_FLOAT = /^[+-]?(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|inf|infinity|nan)$/i;

function rustFloat(text: string): number | null {
  if (!RUST_FLOAT.test(text)) return null;
  const lower = text.toLowerCase().replace(/^\+/, '');
  if (lower.endsWith('inf') || lower.endsWith('infinity')) {
    return lower.startsWith('-') ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  }
  if (lower.endsWith('nan')) return Number.NaN;
  return Number(lower);
}

/**
 * A whole number typed into an integer field: optional sign, digits, and `20.0` style text for a
 * whole value. Anything else (empty, `1.5`, `abc`) is not a number.
 */
export function parseInteger(text: string): number | null {
  const trimmed = text.trim();
  if (/^[+-]?\d+$/.test(trimmed)) return Number(trimmed);
  const parsed = rustFloat(trimmed);
  if (parsed === null || !Number.isFinite(parsed) || !Number.isInteger(parsed)) return null;
  return Math.abs(parsed) < 9.0e15 ? parsed : null;
}

/** A decimal number typed into a float field; a comma works as the decimal point. */
export function parseDecimal(text: string): number | null {
  const parsed = rustFloat(text.trim().replace(/,/g, '.'));
  return parsed !== null && Number.isFinite(parsed) ? parsed : null;
}

/** `value`'s shortest text without an exponent, as Rust prints a float (`1e-12` → `0.000000000001`). */
export function plainDecimal(value: number): string {
  const text = String(value);
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (match === null) return text;
  const [, sign = '', head = '', tail = '', power = '0'] = match;
  const digits = head + tail;
  const point = 1 + Number(power);
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** Decimals beyond this are float noise, not something a person types. */
const MAX_PLACES = 10;

/** The most places `fixed()` writes. */
const MOST_FIXED_PLACES = 100;

/** Decimal places in `value`'s shortest text (`0.25` → 2, `3.0` → 0), capped at 10. */
export function placesOf(value: number): number {
  const fraction = plainDecimal(value).split('.')[1];
  return Math.min(fraction?.length ?? 0, MAX_PLACES);
}

/** `value` rounded to `places` decimals, halves away from zero as Rust's `round` does. */
export function roundTo(value: number, places: number): number {
  const scale = 10 ** places;
  return (Math.sign(value) * Math.round(Math.abs(value) * scale)) / scale;
}

/** What an integer input accepts: its declared limits (open when absent) and its arrows' step. */
export function intBounds(
  input: InputDefinition,
  m: Messages = en,
): NumberKind & { readonly step: number } {
  const min = input.minValue === null ? null : Math.trunc(input.minValue);
  const max = input.maxValue === null ? null : Math.trunc(input.maxValue);
  const step = input.step === null ? 1 : Math.max(Math.trunc(input.step), 1);
  const clamp = (value: number) =>
    Math.min(Math.max(value, min ?? Number.MIN_SAFE_INTEGER), max ?? Number.MAX_SAFE_INTEGER);
  return {
    step,
    format: (value) => String(value),
    parse: parseInteger,
    contains: (value) => (min === null || value >= min) && (max === null || value <= max),
    clamp,
    // A whole number has no finer step than one, so `fine` moves like `normal`.
    nudge(value, direction, stride) {
      const amount = stride === 'coarse' ? step * 10 : step;
      return clamp(direction === 'up' ? value + amount : value - amount);
    },
    hint: () => limitsHint(min === null ? null : String(min), max === null ? null : String(max), m),
  };
}

/**
 * What a float input accepts: its declared limits (open when absent) and the step of its arrows:
 * the declared `step`, else one unit of the default's last decimal place (1 for a whole default,
 * as Pine does).
 */
export function floatBounds(
  input: InputDefinition,
  m: Messages = en,
): NumberKind & { readonly step: number } {
  const declared = input.step;
  const step =
    declared !== null && Number.isFinite(declared) && declared > 0
      ? declared
      : input.defaultValue.kind === 'float'
        ? 10 ** -placesOf(input.defaultValue.value)
        : 1;
  const min = input.minValue;
  const max = input.maxValue;
  const clamp = (value: number) => {
    const floored = min === null ? value : Math.max(value, min);
    return max === null ? floored : Math.min(floored, max);
  };
  return {
    step,
    // Always with a decimal part (`2.0`, not `2`), with at least as many places as the step needs,
    // so stepping keeps one format (`2.00 → 2.05`). Digits the value really has are never cut.
    format(value) {
      const have = plainDecimal(value).split('.')[1]?.length ?? 0;
      return fixed(value, Math.min(Math.max(have, placesOf(step), 1), MOST_FIXED_PLACES));
    },
    parse: parseDecimal,
    contains: (value) => (min === null || value >= min) && (max === null || value <= max),
    clamp,
    // By the step relative to `value` (a typed 2.37 stays off the step's grid), rounded to the
    // finer of the two decimal resolutions so `0.1 + 0.2` reads `0.3`.
    nudge(value, direction, stride) {
      const factor = stride === 'fine' ? 0.1 : stride === 'coarse' ? 10 : 1;
      const stepPlaces = Math.min(placesOf(step) + (stride === 'fine' ? 1 : 0), MAX_PLACES);
      const amount = roundTo(step * factor, stepPlaces);
      const moved = direction === 'up' ? value + amount : value - amount;
      return clamp(roundTo(moved, Math.max(stepPlaces, placesOf(value))));
    },
    hint: () =>
      limitsHint(
        min === null ? null : plainDecimal(min),
        max === null ? null : plainDecimal(max),
        m,
      ),
  };
}

// MARK: Time

/** The minutes a time zone is ahead of UTC at `ms` (the browser's own by default). */
export type ZoneOffset = (ms: number) => number;

const localOffset: ZoneOffset = (ms) => -new Date(ms).getTimezoneOffset();

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/** `2024-03-09 14:30` in the browser's time zone, like the date picker it stands in for. */
export function formatTime(ms: number, offset: ZoneOffset = localOffset): string {
  const shifted = new Date(ms + offset(ms) * 60_000);
  return `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${two(shifted.getUTCMonth() + 1)}-${two(shifted.getUTCDate())} ${two(shifted.getUTCHours())}:${two(shifted.getUTCMinutes())}`;
}

/** The time `text` (`YYYY-MM-DD HH:MM`, the time optional) names, or `null`. */
export function parseTime(text: string, offset: ZoneOffset = localOffset): number | null {
  const [date = '', time = '00:00'] = text.trim().split(' ');
  const day = /^(-?\d+)-(\d+)-(\d+)$/.exec(date);
  const clock = /^(\d+):(\d+)$/.exec(time);
  if (day === null || clock === null) return null;
  const [y, m, d] = [Number(day[1]), Number(day[2]), Number(day[3])];
  const [h, min] = [Number(clock[1]), Number(clock[2])];
  if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || min > 59) return null;
  const wall = new Date(0);
  // Set apart from `Date.UTC`, which reads a year under 100 as 19xx.
  wall.setUTCFullYear(y, m - 1, d);
  wall.setUTCHours(h, min, 0, 0);
  const local = wall.getTime();
  return local - offset(local) * 60_000;
}

// MARK: Strings

/** The sources `input.source` offers: the bar's prices and their averages, and the volume. */
export const SOURCES = [
  'open',
  'high',
  'low',
  'close',
  'hl2',
  'hlc3',
  'ohlc4',
  'hlcc4',
  'volume',
] as const;

/** A source as the menu shows it: `Close`, `Hl2`. */
export function sourceTitle(name: string, m: Messages = en): string {
  const sources = m.pineSettings.inputs.sources;
  if (Object.hasOwn(sources, name)) {
    return sources[name as keyof typeof sources];
  }
  return name.charAt(0).toUpperCase() + name.slice(1);
}

const PINE_TIMEFRAME_CODES: readonly (readonly [string, Timeframe | null])[] = [
  ['', null],
  ['1', '1m'],
  ['3', '3m'],
  ['5', '5m'],
  ['15', '15m'],
  ['30', '30m'],
  ['45', '45m'],
  ['60', '1h'],
  ['120', '2h'],
  ['180', '3h'],
  ['240', '4h'],
  ['1D', '1D'],
  ['1W', '1W'],
  ['1M', '1M'],
  ['3M', '3M'],
];

/** The timeframes `input.timeframe` offers, translated with `m`. */
export function timeframeChoices(m: Messages = en): readonly (readonly [string, string])[] {
  return PINE_TIMEFRAME_CODES.map(([pine, tf]) => [
    pine,
    tf === null ? m.pineSettings.inputs.chartTimeframe : m.timeframe.describe(tf),
  ]);
}

/**
 * The timeframes `input.timeframe` offers when the script lists none, as Pine writes them and as
 * they read; the empty string is the chart's own.
 */
export const TIMEFRAMES: readonly (readonly [string, string])[] = timeframeChoices(en);

/** A session's `HHMM`, as minutes of the day; `2400` ends one. */
function minuteOfDay(text: string): number | null {
  if (!/^\d{4}$/.test(text)) return null;
  const value = Number(text);
  const hour = Math.floor(value / 100);
  const minute = value % 100;
  return minute < 60 && hour <= 24 && (hour < 24 || minute === 0) ? hour * 60 + minute : null;
}

/** One window of a session: `0930-1600`, with days after a colon (`0930-1600:23456`). */
function sessionWindow(text: string): boolean {
  const sides = text.split(':');
  if (sides.length > 2) return false;
  const [range = '', days] = sides;
  const dash = range.indexOf('-');
  if (dash < 0) return false;
  if (minuteOfDay(range.slice(0, dash)) === null || minuteOfDay(range.slice(dash + 1)) === null) {
    return false;
  }
  return days === undefined || /^[1-7]+$/.test(days);
}

/** Whether a session input holds a session Pine can read (an empty one is the chart's own). */
export function sessionIsValid(text: string): boolean {
  if (text.length === 0) return true;
  const compact = text.replace(/\s/g, '');
  if (compact.toLowerCase() === '24x7') return true;
  const windows = compact.split(',');
  return windows.length > 0 && windows.every(sessionWindow);
}
