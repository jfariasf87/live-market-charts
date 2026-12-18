// Ported from DegenView src/ui/chart/card/price_scale.rs (`PriceScale::axis_ticks`, `tick_label`,
// `tag_label`, `tick_step`), src/ui/chart/card/view.rs (`ChartCard::view`, `value_range`),
// src/ui/chart/card/scripts.rs (`pane_labels`), src/ui/pine/geometry.rs (`pane_value_range`'s
// padding) and src/model/chart/look.rs (`drawn_extremes`) (GPL-3.0-only).
// The price scales of a frame: what the price chart and each script pane span, the map each is
// drawn on, and the ticks and labels along it. A relative mode (Percent, Indexed to 100) changes
// only what the axis says: the map is the Regular one, so no pixel moves (price-scale.md).
import { priceRange, priceTicks, type ResolvedMargins, tickBudget } from '@md/core/chart/canvas';
import {
  formatPrice,
  formatPriceTick,
  PRICE_FORMAT_AUTO,
  type PriceFormat,
} from '@md/core/chart/format';
import { chartTypeDataClass, priceSourceValue, valueSourceFor } from '@md/core/chart/kind';
import {
  display,
  formatRelative,
  fromDisplay,
  isRelative,
  referenceFrom,
} from '@md/core/chart/scale';
import { resolveVertical, type VerticalViewport } from '@md/core/chart/viewport';
import { BAR_STRIDE } from '@md/protocol/base';
import type { ChartStyle, ChartType, PriceScaleMode, PriceSource } from '@md/protocol/layout';
import {
  type AxisTick,
  BAR_OFFSET,
  drawsLogarithmic,
  type PriceMap,
  type PriceScaleFrame,
  priceMap,
} from '../api/index.ts';

// MARK: What data reaches

/** The lowest and highest value some data reaches. */
export interface Extent {
  readonly low: number;
  readonly high: number;
}

/**
 * The top a bar's wick is drawn to: its high, or its open or close where the high stops short
 * (`drawn_extremes`, whose `f64::max` lets a NaN give way to the other value). NaN only when all
 * four are.
 */
export function drawnHigh(open: number, high: number, low: number, close: number): number {
  let top = high;
  // `!(top >= value)` holds while `top` is still NaN, so the first number takes its place.
  if (!Number.isNaN(low) && !(top >= low)) top = low;
  if (!Number.isNaN(open) && !(top >= open)) top = open;
  if (!Number.isNaN(close) && !(top >= close)) top = close;
  return top;
}

/** The bottom a bar's wick is drawn to: its low, or its open or close where the low stops short. */
export function drawnLow(open: number, high: number, low: number, close: number): number {
  let bottom = high;
  if (!Number.isNaN(low) && !(bottom <= low)) bottom = low;
  if (!Number.isNaN(open) && !(bottom <= open)) bottom = open;
  if (!Number.isNaN(close) && !(bottom <= close)) bottom = close;
  return bottom;
}

/** Where a bar's wicks are drawn to (`drawn_extremes`). */
export function drawnExtremes(open: number, high: number, low: number, close: number): Extent {
  return { low: drawnLow(open, high, low, close), high: drawnHigh(open, high, low, close) };
}

/** Where a price source that is one field of a bar sits in a block; `null` for an average. */
function fieldOf(source: PriceSource): number | null {
  switch (source) {
    case 'open':
      return BAR_OFFSET.open;
    case 'high':
      return BAR_OFFSET.high;
    case 'low':
      return BAR_OFFSET.low;
    case 'close':
      return BAR_OFFSET.close;
    default:
      return null;
  }
}

/** One bar read out of a block for `priceSourceValue`, refilled for every bar: no allocation. */
const scratch = { openTime: 0, closeTime: 0, open: 0, high: 0, low: 0, close: 0, volume: 0 };

/**
 * The prices the main series spans over bars `start..end` (`value_range`): only what is drawn
 * counts, so a line follows its one value and not the bars' wicks, and a candle reaches the open
 * and close its wicks are drawn to. `null` when no bar in the range has a finite value.
 *
 * It runs over every bar in view each frame, 100k zoomed all the way out, so it reads the block
 * directly: `x - x === 0` is `Number.isFinite(x)` without the call.
 */
export function seriesExtent(
  bars: Float64Array,
  start: number,
  end: number,
  chartType: ChartType,
  style: ChartStyle,
): Extent | null {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  const from = start * BAR_STRIDE;
  const to = end * BAR_STRIDE;
  const { open: OPEN, high: HIGH, low: LOW, close: CLOSE } = BAR_OFFSET;
  if (chartTypeDataClass(chartType) === 'standard_line') {
    const source = valueSourceFor(chartType, style);
    const field = chartType === 'hlc_area' ? null : fieldOf(source);
    if (chartType === 'hlc_area') {
      for (let at = from; at < to; at += BAR_STRIDE) {
        const bottom = bars[at + LOW] ?? Number.NaN;
        const top = bars[at + HIGH] ?? Number.NaN;
        if (bottom - bottom === 0 && bottom < low) low = bottom;
        if (top - top === 0 && top > high) high = top;
      }
    } else if (field !== null) {
      for (let at = from; at < to; at += BAR_STRIDE) {
        const value = bars[at + field] ?? Number.NaN;
        if (value - value === 0) {
          if (value < low) low = value;
          if (value > high) high = value;
        }
      }
    } else {
      for (let at = from; at < to; at += BAR_STRIDE) {
        scratch.open = bars[at + OPEN] ?? Number.NaN;
        scratch.high = bars[at + HIGH] ?? Number.NaN;
        scratch.low = bars[at + LOW] ?? Number.NaN;
        scratch.close = bars[at + CLOSE] ?? Number.NaN;
        const value = priceSourceValue(source, scratch);
        if (value - value === 0) {
          if (value < low) low = value;
          if (value > high) high = value;
        }
      }
    }
  } else {
    for (let at = from; at < to; at += BAR_STRIDE) {
      const open = bars[at + OPEN] ?? Number.NaN;
      const barHigh = bars[at + HIGH] ?? Number.NaN;
      const barLow = bars[at + LOW] ?? Number.NaN;
      const close = bars[at + CLOSE] ?? Number.NaN;
      const sum = open + barHigh + barLow + close;
      if (sum - sum === 0) {
        // All four finite, the usual bar: its wicks reach the lowest and the highest of them.
        if (barLow < low) low = barLow;
        if (barHigh < low) low = barHigh;
        if (open < low) low = open;
        if (close < low) low = close;
        if (barHigh > high) high = barHigh;
        if (barLow > high) high = barLow;
        if (open > high) high = open;
        if (close > high) high = close;
        continue;
      }
      const top = drawnHigh(open, barHigh, barLow, close);
      const bottom = drawnLow(open, barHigh, barLow, close);
      if (top - top === 0 && bottom - bottom === 0) {
        if (bottom < low) low = bottom;
        if (top > high) high = top;
      }
    }
  }
  return low <= high ? { low, high } : null;
}

// MARK: The price chart's scale

/** A scale's map and what its axis reads in: DegenView's `PriceScale`, before its ticks. */
export interface ScaleBasis extends PriceMap {
  readonly mode: PriceScaleMode;
  /** What Percent and Indexed to 100 measure from: the close of the first bar shown. */
  readonly reference: number | null;
}

/** What the price chart's scale is made from. */
export interface MainScaleInput {
  /** The bars the chart draws, and the window of them in view. */
  readonly bars: Float64Array;
  readonly start: number;
  readonly end: number;
  readonly chartType: ChartType;
  readonly style: ChartStyle;
  /**
   * What else has to fit on the scale (`ChartCard::view`): the compared markets drawn on it,
   * rebased as they are drawn, and what the overlay scripts draw.
   */
  readonly extents: readonly Extent[];
  readonly mode: PriceScaleMode;
  readonly margins: ResolvedMargins;
  readonly vertical: VerticalViewport;
  /** The scale's top and height: the plot below the header's inset. */
  readonly top: number;
  readonly height: number;
  /** `seriesExtent` over the window, when the caller kept it from an earlier frame. */
  readonly series?: Extent | null;
}

/**
 * The price chart's scale for the bars in view (`ChartCard::view`), or `null` with none in view.
 * The bars' drawn range and every extent are scaled with the canvas margins, then the viewport's
 * manual range or zoom applies. A view with a price at or below zero is drawn linear, its mode kept.
 */
export function mainScaleBasis(input: MainScaleInput): ScaleBasis | null {
  const { bars, start, end, mode } = input;
  if (end <= start) return null;
  const series =
    input.series === undefined
      ? seriesExtent(bars, start, end, input.chartType, input.style)
      : input.series;
  let { low, high } = series ?? { low: 0, high: 1 };
  for (const extent of input.extents) {
    if (Number.isFinite(extent.low)) low = Math.min(low, extent.low);
    if (Number.isFinite(extent.high)) high = Math.max(high, extent.high);
  }
  const logarithmic = drawsLogarithmic(mode, low);
  const automatic = priceRange(low, high, input.margins, logarithmic);
  const { minimum, maximum } = resolveVertical(input.vertical, automatic, logarithmic);
  const firstClose = bars[start * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
  return {
    ...priceMap({ mode, minimum, maximum, top: input.top, height: input.height, low }),
    mode,
    reference: referenceFrom(firstClose) ?? null,
  };
}

/** The labelled prices of an axis, and the distance between two of them as the axis reads it. */
export interface AxisTicks {
  readonly prices: readonly number[];
  readonly step: number;
}

/**
 * The smallest distance between two neighbouring ticks (`tick_step`), `0` with fewer than two:
 * how fine a label must be to tell its neighbours apart.
 */
export function tickStep(ticks: readonly number[]): number {
  let step = Number.POSITIVE_INFINITY;
  for (let index = 1; index < ticks.length; index += 1) {
    const gap = Math.abs((ticks[index] ?? 0) - (ticks[index - 1] ?? 0));
    if (gap > 0) step = Math.min(step, gap);
  }
  return Number.isFinite(step) ? step : 0;
}

/** The relative mode an axis reads in, while it has a reference to measure from. */
function reading(basis: ScaleBasis): { mode: PriceScaleMode; reference: number } | null {
  return basis.reference !== null && isRelative(basis.mode)
    ? { mode: basis.mode, reference: basis.reference }
    : null;
}

/**
 * The prices the axis labels, which the grid is drawn at too (`PriceScale::axis_ticks`). A relative
 * mode picks its ticks in the change it shows, so they are round there (`-10%`, `0%`, `+10%`) and
 * `0%` sits on the reference, and maps them back to prices.
 */
export function axisTicks(basis: ScaleBasis, budget: number): AxisTicks {
  const relative = reading(basis);
  if (relative === null) {
    const prices = priceTicks(basis.minimum, basis.maximum, basis.logarithmic, budget);
    return { prices, step: tickStep(prices) };
  }
  const { mode, reference } = relative;
  const low = display(mode, reference, basis.minimum);
  const high = display(mode, reference, basis.maximum);
  if (low === undefined || high === undefined) return { prices: [], step: 0 };
  const values = priceTicks(low, high, false, budget);
  const prices: number[] = [];
  for (const value of values) {
    const price = fromDisplay(mode, reference, value);
    if (price !== undefined) prices.push(price);
  }
  return { prices, step: tickStep(values) };
}

/** An axis label for `price`, `step` being the distance between ticks (`PriceScale::tick_label`). */
export function tickLabel(
  basis: ScaleBasis,
  format: PriceFormat,
  price: number,
  step: number,
): string {
  const relative = reading(basis);
  if (relative === null) return formatPriceTick(format, price, step);
  const value = display(relative.mode, relative.reference, price);
  return value === undefined ? '—' : formatRelative(relative.mode, value, step);
}

/** A tag on the axis, the last price or the crosshair's, as the axis reads (`tag_label`). */
export function tagLabel(basis: ScaleBasis, format: PriceFormat, price: number): string {
  const relative = reading(basis);
  if (relative === null) return formatPrice(format, price);
  const value = display(relative.mode, relative.reference, price);
  return value === undefined ? '—' : formatRelative(relative.mode, value, undefined);
}

/** `basis` with its grid ticks: as many as `budget` lets fit at the axis' label spacing. */
export function priceScaleFrame(
  basis: ScaleBasis,
  format: PriceFormat,
  budget: number,
): PriceScaleFrame {
  const { prices, step } = axisTicks(basis, budget);
  const ticks: AxisTick[] = prices.map((price) => ({
    value: price,
    label: tickLabel(basis, format, price, step),
  }));
  return { ...basis, ticks };
}

// MARK: Script panes

/** The share of a pane's span left above and below its data (`pane_value_range`'s padding). */
export const PANE_PADDING = 0.1;

/**
 * The values a script pane spans, from what its outputs reach (`pane_value_range`): padded by
 * `PANE_PADDING` of the span, a flat series by one percent of its value (at least 0.01), and `0..1`
 * with nothing finite to show.
 */
export function paneRange(extents: readonly Extent[]): { minimum: number; maximum: number } {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const extent of extents) {
    if (Number.isFinite(extent.low)) low = Math.min(low, extent.low);
    if (Number.isFinite(extent.high)) high = Math.max(high, extent.high);
  }
  if (!(low <= high)) return { minimum: 0, maximum: 1 };
  if (low === high) {
    const inset = Math.max(Math.abs(low) * 0.01, 0.01);
    return { minimum: low - inset, maximum: high + inset };
  }
  const inset = (high - low) * PANE_PADDING;
  return { minimum: low - inset, maximum: high + inset };
}

/**
 * A script pane's scale (`pane_labels`): linear over `range`, its labels closer than the price
 * chart's (`spacing`) and at least two, in automatic places; a tick that is zero up to rounding
 * reads `0`, not eight decimals of nothing.
 */
export function paneScaleFrame(
  range: { readonly minimum: number; readonly maximum: number },
  top: number,
  height: number,
  spacing: number,
): PriceScaleFrame {
  const { minimum, maximum } = range;
  const map = priceMap({ mode: 'regular', minimum, maximum, top, height, low: minimum });
  const budget = Math.max(tickBudget(height, spacing), 2);
  const values = priceTicks(minimum, maximum, false, budget);
  const step = tickStep(values);
  const nothing = Math.abs(maximum - minimum) * 1e-9;
  const ticks: AxisTick[] = values.map((value) => ({
    value,
    label: Math.abs(value) < nothing ? '0' : formatPriceTick(PRICE_FORMAT_AUTO, value, step),
  }));
  return { ...map, mode: 'regular', reference: null, ticks };
}
