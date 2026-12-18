// Ported from DegenView src/model/chart/price_format.rs (GPL-3.0-only).
// How a chart prints a price: adaptive precision, with a choice of how the very small ones read.
//
// - Automatic precision: two decimals from 1, then four significant digits below 1
//   (`67,432.19`, `3,456.78`, `12.34`, `0.5864`, `0.05864`, `0.003142`). A price tag, the crosshair
//   and the order pills show the digits a market's price moves in; the exchange's own tick size is
//   not known yet, so a price that needs more is pinned in the chart's settings.
//   DegenView drops the decimals from 1,000; this app keeps the cents, because a price shown
//   without them is a price that never traded (docs/values.md, V1.1).
// - An axis label takes the places its tick spacing needs (`formatPriceTick`), and a value on a
//   script's own scale the places of its size (`formatStudyValue`): both drop the decimals from
//   1,000, where they are grid levels and study values, not prices.
// - Under 0.001 the zeros are counted, CoinMarketCap style: `0.000002784` reads `0.0₅2784`. Four
//   digits follow the zeros, as four significant digits are kept below 1; DegenView keeps three
//   there, which hides the last digit such a price moves in.
// - A fixed number of decimal places replaces the automatic precision. A tiny price still counts
//   its zeros then; `decimals` (`SmallPrices`) writes them out instead.
//
// Pure, no locale: thousands are grouped with commas and the point is a point.

import { CHART_STYLE_DEFAULTS, type ChartStyle, type SmallPrices } from '@md/protocol/layout';
import { fixed, groupThousands } from '../../format/index.ts';

/** The settings sheet's name of each small-price style. */
export const SMALL_PRICES_LABEL = {
  zero_count: 'Count the zeros',
  decimals: 'Write out the zeros',
} as const satisfies Record<SmallPrices, string>;

/** A tiny price as each style writes it, for the settings preview. */
export const SMALL_PRICES_EXAMPLE = {
  zero_count: '0.0₅2784',
  decimals: '0.000002784',
} as const satisfies Record<SmallPrices, string>;

/** A price below this counts its zeros (when it is allowed to). */
export const SMALL_BELOW = 0.001;
/** The most decimal places a chart can be pinned to. */
export const MAX_DECIMALS = 12;
/**
 * Written out in full, a price never runs past this many decimals; beyond it the zeros are counted
 * whatever the style says (`0.000000000000000012` is unreadable).
 */
const MAX_WRITTEN_DECIMALS = 16;
/** Digits shown after the zeros of a small price. */
const SMALL_DIGITS = 4;
/** Past this an axis label or a study's value has no decimals. A price keeps its cents. */
const GROUPED_FROM = 1_000;
/** Significant digits automatic precision keeps below 1. */
const SMALL_SIGNIFICANT = 4;

/**
 * A chart's price display (`PriceFormat`): pinned decimal places or automatic, and how a tiny
 * price reads. The stored form is `ChartStyle`'s `axisDecimals` and `axisSmallPrices`;
 * `priceFormatOf` reads it.
 */
export interface PriceFormat {
  /** Absent chooses the places from the magnitude; a whole number fixes them (at most 12). */
  readonly decimals?: number | undefined;
  readonly small: SmallPrices;
}

/** Automatic precision, counting the zeros of a tiny price: a chart nobody customised. */
export const PRICE_FORMAT_AUTO: PriceFormat = { small: 'zero_count' };

/** The price display a chart's stored style asks for, its absent fields at their defaults. */
export function priceFormatOf(style: ChartStyle): PriceFormat {
  return {
    decimals: style.axisDecimals,
    small: style.axisSmallPrices ?? CHART_STYLE_DEFAULTS.axisSmallPrices,
  };
}

/**
 * `value` as the chart prints it. Not finite reads `—`; zero reads `0` (`0.00` once the places are
 * fixed); a negative keeps its sign unless it rounds to nothing.
 */
export function formatPrice(format: PriceFormat, value: number): string {
  return formatAt(format, value, undefined);
}

/**
 * An axis tick: like `formatPrice`, but automatic precision never shows fewer places than `step`
 * (the distance to the next tick) needs, so neighbouring labels differ.
 */
export function formatPriceTick(format: PriceFormat, value: number, step: number): string {
  return formatAt(format, value, step);
}

/**
 * A value on a script's own scale (a pane's tag): not a market's price, so its decimals follow its
 * size alone, none from 1,000 (`1,234,568`, `56.78`, `0.5864`). Not finite reads `—`.
 */
export function formatStudyValue(value: number): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const magnitude = Math.abs(value);
  if (magnitude === 0) {
    return '0';
  }
  if (magnitude < SMALL_BELOW) {
    return signed(value, countedZeros(magnitude));
  }
  return signed(value, groupThousands(fixed(magnitude, sizePlaces(magnitude))));
}

/**
 * The places automatic precision gives a price (at least 0.001): two from 1, however large, then
 * enough to keep four significant digits (`0.5864`, `0.05864`, `0.003142`). Under 0.001 the zeros
 * are counted instead.
 */
export function autoPlaces(magnitude: number): number {
  if (magnitude >= 1) {
    return 2;
  }
  // 0.5 has no zeros after the point, 0.05 has one: the digits start that much later.
  return -scientific(magnitude, SMALL_SIGNIFICANT).exponent - 1 + SMALL_SIGNIFICANT;
}

/**
 * The places of a number that is not a price (an axis level, a study's value): a price's, but none
 * once it is large enough that decimals are noise.
 */
function sizePlaces(magnitude: number): number {
  return magnitude >= GROUPED_FROM ? 0 : autoPlaces(magnitude);
}

/** Decimal places that tell apart two ticks `step` apart: `0.5` needs one, `0.25` two, `5` none. */
export function placesForStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) {
    return 0;
  }
  let places = Math.max(Math.ceil(-Math.log10(step)), 0);
  while (places < MAX_DECIMALS) {
    const scaled = step * powi(10, places);
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6 * Math.max(scaled, 1)) {
      break;
    }
    places += 1;
  }
  return Math.min(places, MAX_DECIMALS);
}

function formatAt(format: PriceFormat, value: number, step: number | undefined): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const magnitude = Math.abs(value);
  return signed(value, magnitudeText(format, magnitude, step));
}

/** `text` with a minus for a negative `value`, unless it rounded to nothing. */
function signed(value: number, text: string): string {
  return value < 0 && /[1-9]/.test(text) ? `-${text}` : text;
}

function magnitudeText(format: PriceFormat, magnitude: number, step: number | undefined): string {
  const pinned = format.decimals === undefined ? undefined : pinnedPlaces(format.decimals);
  if (magnitude === 0) {
    return pinned === undefined ? '0' : fixed(0, pinned);
  }
  if (magnitude < SMALL_BELOW) {
    return smallText(format.small, magnitude, pinned);
  }
  let places = pinned;
  if (places === undefined) {
    places =
      step === undefined
        ? autoPlaces(magnitude)
        : Math.max(placesForStep(step), tickPlaces(magnitude, step));
  }
  return groupThousands(fixed(magnitude, places));
}

function smallText(small: SmallPrices, magnitude: number, pinned: number | undefined): string {
  if (small === 'zero_count') {
    return countedZeros(magnitude);
  }
  if (pinned !== undefined) {
    return fixed(magnitude, pinned);
  }
  // 2.784e-6 has five zeros; four digits after them.
  const places = smallPlaces(magnitude);
  return places <= MAX_WRITTEN_DECIMALS ? fixed(magnitude, places) : countedZeros(magnitude);
}

function pinnedPlaces(decimals: number): number {
  return Math.min(decimals, MAX_DECIMALS);
}

/** The places that write a magnitude under 0.001 to four digits past its zeros. */
function smallPlaces(magnitude: number): number {
  return -scientific(magnitude, SMALL_DIGITS).exponent - 1 + SMALL_DIGITS;
}

/**
 * The least places an axis label has: what a price of this size is printed with, but for a price
 * under 1 taken from the tick spacing, not the label's own size. The labels of one axis cross 0.1
 * or 0.01 and would otherwise change places in the middle of the column (`0.11`, `0.10`, `0.090`).
 */
function tickPlaces(value: number, step: number): number {
  const magnitude = Math.abs(value);
  if (magnitude >= 1 || !Number.isFinite(step) || step <= 0) {
    return sizePlaces(magnitude);
  }
  return Math.min(sizePlaces(magnitude), sizePlaces(step * 10));
}

/**
 * The mantissa digits (`"2784"`) and the decimal exponent (`-6`) of `magnitude` rounded to
 * `significant` digits: Rust's `{:.3e}` for four. Rounding in the formatter, not a float loop, so
 * `0.00099999` is `1000`/`-3` and never `10000`. `toExponential` breaks an exact tie upward where
 * Rust takes the even digit, but no tie can reach these callers: only the exponent is read from
 * 0.001 up, and a carry into it would need `n.5 · 10^k` with every digit of `n` a nine to be a
 * binary fraction, which it never is; below 0.001 no tie at these digits is a binary fraction at
 * all.
 */
function scientific(
  magnitude: number,
  significant: number,
): { readonly digits: string; readonly exponent: number } {
  const text = magnitude.toExponential(significant - 1);
  const e = text.indexOf('e');
  return { digits: text.slice(0, e).replace('.', ''), exponent: Number(text.slice(e + 1)) };
}

/** `0.0₅2784`: `0.0`, the count of zeros after the point, four digits; for a magnitude under 0.001. */
function countedZeros(magnitude: number): string {
  const { digits, exponent } = scientific(magnitude, SMALL_DIGITS);
  const zeros = Math.max(-exponent - 1, 0);
  return `0.0${subscript(zeros)}${digits}`;
}

function subscript(count: number): string {
  return [...String(count)].map((digit) => String.fromCharCode(0x2080 + Number(digit))).join('');
}

/** Rust's `f64::powi` (LLVM's `__powidf2`): repeated squaring, then the reciprocal if negative. */
function powi(base: number, exponent: number): number {
  let result = 1;
  let factor = base;
  let remaining = Math.abs(exponent);
  for (;;) {
    if (remaining % 2 === 1) {
      result *= factor;
    }
    remaining = Math.floor(remaining / 2);
    if (remaining === 0) {
      break;
    }
    factor *= factor;
  }
  return exponent < 0 ? 1 / result : result;
}
