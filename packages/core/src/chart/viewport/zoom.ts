// Ported from DegenView src/model/chart/viewport/zoom.rs (GPL-3.0-only).
// Zooming to a rectangle the user drew on the plot (the Zoom In tool), and the bars of a picture
// of a part of the plot (Select portion).
//
// The rectangle is read in the plot's own coordinates and turned into the two things a
// `ChartViewport` holds: a bar count and offset, and a price range. Nothing here knows about the
// DOM or about candles; the chart feeds it the slot geometry it already draws with, so the result
// is exactly what the pan and wheel gestures would produce for the same view.
import type { PriceRange } from '@md/protocol/layout';
import { clamp, roundHalfAway } from '../canvas/numbers.ts';
import {
  clampHorizontal,
  DEFAULT_HORIZONTAL,
  type HorizontalViewport,
  isValidRange,
  MIN_RELATIVE_SPAN,
  setVisible,
} from './viewport.ts';

/**
 * The narrowest rectangle, in points, that counts as a selection. Below it the press was a click
 * with a little hand jitter, and a zoom to it would be extreme.
 */
export const MIN_SELECTION = 8;

/** How many zoomed-from views a chart remembers for Zoom out. */
export const MAX_BACK = 8;

/** A point on the plot, in points, `y` growing downward. */
export type Point = readonly [x: number, y: number];

/** A rectangle by its edges, in points, `y` growing downward: the plot, or a selection on it. */
export interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** A rectangle on the plot, normalised (`left <= right`, `top <= bottom`) and kept inside it. */
export type Selection = Edges;

/**
 * The rectangle between two corners dragged in any direction, cut to `plot` (`Selection::between`).
 * A corner that is not a number counts as the plot's left or top edge, so the result is always
 * finite.
 */
export function between(a: Point, b: Point, plot: Edges): Selection {
  const fit = (value: number, low: number, high: number): number =>
    Number.isFinite(value) ? clamp(value, low, high) : low;
  const [ax, bx] = [fit(a[0], plot.left, plot.right), fit(b[0], plot.left, plot.right)];
  const [ay, by] = [fit(a[1], plot.top, plot.bottom), fit(b[1], plot.top, plot.bottom)];
  return {
    left: Math.min(ax, bx),
    right: Math.max(ax, bx),
    top: Math.min(ay, by),
    bottom: Math.max(ay, by),
  };
}

export function width(selection: Selection): number {
  return selection.right - selection.left;
}

export function height(selection: Selection): number {
  return selection.bottom - selection.top;
}

/** Wide enough to zoom the time axis to. A narrower one is a click and zooms nothing. */
export function spansTime(selection: Selection): boolean {
  return width(selection) >= MIN_SELECTION;
}

/** Tall enough to zoom the price axis to. A flat sliver still zooms the time axis. */
export function spansPrice(selection: Selection): boolean {
  return height(selection) >= MIN_SELECTION;
}

/** How slots (one per bar, bar `i` filling `[i, i + 1)`) lie across the plot (`Slots`). */
export interface Slots {
  /** The slot coordinate at the plot's left edge: the first drawn bar's index minus its `lead`. */
  readonly first: number;
  /** The plot's left edge, in points. */
  readonly left: number;
  /** Points per slot. */
  readonly width: number;
}

/** The (fractional) slot coordinate under a point's `x` (`Slots::at`). */
export function slotAt(slots: Slots, x: number): number {
  return slots.first + (x - slots.left) / slots.width;
}

/** The point's `x` of a slot coordinate: the inverse of `slotAt` (`Slots::x`). */
export function slotX(slots: Slots, slot: number): number {
  return slots.left + (slot - slots.first) * slots.width;
}

/**
 * The slot coordinates `selection`'s left and right edges lie on, `null` when the rectangle is too
 * narrow to be a choice or the geometry is unusable.
 */
function slotsAcross(selection: Selection, slots: Slots): readonly [number, number] | null {
  if (!spansTime(selection) || !(Number.isFinite(slots.width) && slots.width > 0)) {
    return null;
  }
  const from = slotAt(slots, selection.left);
  const to = slotAt(slots, selection.right);
  return Number.isFinite(from) && Number.isFinite(to) && to > from ? [from, to] : null;
}

/** The bars `from..to` hold, once the `reserved` free slots past the newest are taken off. */
function barsBetween([from, to]: readonly [number, number], reserved: number): number {
  return Math.max(roundHalfAway(to - from - reserved), 0);
}

/**
 * The offset that puts the middle of `from..to` in the middle of the `visible + reserved` slots
 * the plot shows.
 */
function centredOffset(
  [from, to]: readonly [number, number],
  visible: number,
  total: number,
  reserved: number,
): number {
  const shown = visible + reserved;
  const rightEdge = (from + to) / 2 + shown / 2;
  return total + reserved - rightEdge;
}

/**
 * The bar count and offset that make `selection` fill the plot, over `total` bars with `reserved`
 * free slots past the newest (`zoom::horizontal`). `null` when the rectangle is too narrow or the
 * geometry is unusable.
 *
 * The bar count is whole, so the edges land within half a bar of the rectangle's; a rectangle
 * narrower than `MIN_VISIBLE_BARS` bars grows about its centre. The result is clamped like any pan.
 */
export function horizontal(
  selection: Selection,
  slots: Slots,
  total: number,
  reserved: number,
): HorizontalViewport | null {
  const across = slotsAcross(selection, slots);
  if (across === null) {
    return null;
  }
  const { visible } = setVisible(DEFAULT_HORIZONTAL, barsBetween(across, reserved), total);
  return clampHorizontal(
    { visible, rightOffset: centredOffset(across, visible, total, reserved) },
    total,
  );
}

/**
 * The bar count and offset of a picture of `selection` (`zoom::portion`): as many bars as the
 * rectangle spans, however few, and the offset where the rectangle puts it, empty space past the
 * newest bar included. A chart may not show fewer than `MIN_VISIBLE_BARS` bars, a picture of a part
 * of it may. At least one bar stays in view. `null` as for `horizontal`, and for no bars.
 */
export function portion(
  selection: Selection,
  slots: Slots,
  total: number,
  reserved: number,
): HorizontalViewport | null {
  const across = slotsAcross(selection, slots);
  if (across === null || total === 0) {
    return null;
  }
  const visible = Math.max(barsBetween(across, reserved), 1);
  const offset = centredOffset(across, visible, total, reserved);
  return { visible, rightOffset: clamp(offset, 1 - visible, total - 1) };
}

/**
 * The price range between two prices read off the plot's price scale, for a manual range
 * (`zoom::price_range`).
 *
 * The prices come from the scale's own inverse, so a logarithmic scale yields a ratio-correct
 * range. `null` when the range cannot be drawn: not finite, empty, non-positive on a log scale, or
 * thinner than the scale can resolve.
 */
export function priceRange(a: number, b: number, logarithmic: boolean): PriceRange | null {
  const range = { minimum: Math.min(a, b), maximum: Math.max(a, b) };
  if (!isValidRange(range, logarithmic)) {
    return null;
  }
  const centre = Math.max(Math.abs(range.minimum), Math.abs(range.maximum));
  const thin = range.maximum - range.minimum < centre * MIN_RELATIVE_SPAN;
  return thin ? null : range;
}
