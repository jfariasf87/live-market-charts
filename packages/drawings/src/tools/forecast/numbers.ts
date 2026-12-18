// Ported from DegenView src/ui/drawing/layer/forecast_shapes.rs (`money`, `quantity_text`,
// `distance_text`, `offset_text`, `signed_money`) and `PriceFormat::tick_size` in
// src/model/chart/price_format.rs (GPL-3.0-only).
// What the numbers of a position and a measurement say. Everything is worked from stored prices
// and bars, never pixels, and nothing is NaN or infinite: a figure that cannot be said reads `—`.
import { fixed, groupThousands, roundedText, unsignedZero } from '@md/core/format';
import type { ToolContext } from '../../api/index.ts';

/** What a figure that cannot be said reads. */
export const NO_FIGURE = '—';

/**
 * `value` with its sign and the thousands grouped: `-1,250.00`, `3.5`. Money is shown to the cent
 * below a thousand and to the unit above, as an amount rather than a price (`money`).
 */
export function money(value: number): string {
  if (!Number.isFinite(value)) return NO_FIGURE;
  // A tie goes to the even digit, judged on the decimal value; a zero has no sign.
  const places = Math.abs(value) >= 1_000 ? 0 : 2;
  return groupThousands(unsignedZero(roundedText(value, places, 'nearest_even')));
}

/** A profit or a loss with its sign: `+12.30`, `-4.00` (`signed_money`). */
export function signedMoney(value: number): string {
  return value > 0 ? `+${money(value)}` : money(value);
}

/** A quantity to `places` decimals, trailing zeros dropped (`quantity_text`). */
export function quantityText(value: number, places: number): string {
  const text = fixed(value, Math.min(places, 8));
  const trimmed = text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
  return groupThousands(trimmed);
}

/** A price distance as the chart writes it, with a minus when it is negative (`distance_text`). */
export function distanceText(distance: number, ctx: ToolContext): string {
  return distance < 0 ? `-${ctx.format.price(Math.abs(distance))}` : ctx.format.price(distance);
}

/** Steps as a whole number, rounded half away from zero, the thousands grouped. */
export function stepsText(steps: number): string {
  return groupThousands(fixed(Math.sign(steps) * Math.round(Math.abs(steps)), 0));
}

/** `{price} ({percent}) {ticks}`, each part only when it can be said (`offset_text`). */
export function offsetText(
  distance: number,
  percent: number | null,
  ticks: number | null,
  ctx: ToolContext,
): string {
  const parts = [distanceText(distance, ctx)];
  if (percent !== null) parts.push(`(${fixed(percent, 2)}%)`);
  if (ticks !== null) parts.push(stepsText(ticks));
  return parts.join(' ');
}

/** A subscript digit's value: `₅` is 5 (a price counts its leading zeros that way). */
function subscriptValue(digits: string): number {
  return Number([...digits].map((digit) => digit.charCodeAt(0) - 0x2080).join(''));
}

const COUNTED_ZEROS = /^0\.0([₀-₉]+)(\d+)$/u;

/**
 * The decimal places the chart prints `price` to, read from how it prints it: the digits after the
 * point, or the zeros a tiny price counts (`0.0₅2784` is nine places). `@md/chart`'s frame format
 * hands tools the words, not its `PriceFormat`.
 */
function printedPlaces(price: number, ctx: ToolContext): number {
  const text = ctx.format.price(Math.abs(price));
  const counted = COUNTED_ZEROS.exec(text);
  if (counted !== null) return subscriptValue(counted[1] ?? '0') + (counted[2]?.length ?? 0);
  const point = text.indexOf('.');
  if (point !== -1) return text.length - point - 1;
  // Zero (and what is not a number) prints bare, yet its step is a cent.
  return price === 0 || !Number.isFinite(price) ? 2 : 0;
}

/**
 * One step of the last place the chart prints `price` to: `1` for 67,432, `0.01` for 12.34
 * (`PriceFormat::tick_size`). It is not an exchange's tick: no market's real tick size is known,
 * so a count of ticks is a count of these.
 */
export function tickSize(price: number, ctx: ToolContext): number {
  return 1 / 10 ** printedPlaces(price, ctx);
}
