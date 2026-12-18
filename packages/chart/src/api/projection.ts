// Ported from DegenView src/ui/chart/card/price_scale.rs (`PriceScale::y`, `PriceScale::price`),
// src/ui/chart/card/view.rs (the scale `ChartCard::view` builds), src/ui/drawing/layer/mod.rs
// (`Projection`), src/ui/drawing/render.rs (`TimeIndex`) and src/model/chart/price_scale.rs
// (`can_draw_logarithmic`) (GPL-3.0-only).
// The map between data and pixels: the reference implementation every painter, gesture and drawing
// reads, and the engine builds frames with. One map only: nothing else turns a price into a height
// or a bar into an x (agent-guides/charts.md, Rendering and prices).
import { BAR_STRIDE } from '@md/protocol/base';
import type { PineInstanceId, PriceScaleMode } from '@md/protocol/layout';
import { BAR_OFFSET, barCount } from './bars.ts';
import type { Rect } from './geometry.ts';

/**
 * The map of one pane between a price and a height (DegenView's `PriceScale` without what the
 * axis says): linear, or logarithmic where `logarithmic` is set. Percent and Indexed to 100 are
 * linear in the price, so they use this map unchanged and move no pixel (price-scale.md, What each
 * mode means).
 */
export interface PriceMap {
  /** The prices at the bottom and the top of the map. */
  readonly minimum: number;
  readonly maximum: number;
  /** Where the map's top is and how tall it is, in CSS pixels; `height` is positive. */
  readonly top: number;
  readonly height: number;
  /**
   * Whether this frame is drawn on a logarithmic map: the mode asks for it and the view holds no
   * price a logarithm cannot take (`drawsLogarithmic`).
   */
  readonly logarithmic: boolean;
}

/**
 * Whether a logarithmic scale can draw a view whose lowest price is `low` (`can_draw_logarithmic`):
 * a logarithm takes no price at or below zero.
 */
export function canDrawLogarithmic(low: number): boolean {
  return Number.isFinite(low) && low > 0;
}

/**
 * Whether a frame in `mode` is drawn logarithmic, `low` being the lowest price in view before any
 * margin. A view with a price at or below zero is drawn linear, consistently (range, ticks and map
 * agree), while the mode stays chosen so the log scale returns with the data (price-scale.md,
 * Logarithmic).
 */
export function drawsLogarithmic(mode: PriceScaleMode, low: number): boolean {
  return mode === 'logarithmic' && canDrawLogarithmic(low);
}

/** What a pane's map is made from: its mode, its price range and where it is drawn. */
export interface PriceMapInput {
  readonly mode: PriceScaleMode;
  /** The prices at the bottom and the top, `minimum < maximum`, margins included. */
  readonly minimum: number;
  readonly maximum: number;
  /** The scale's top and height in CSS pixels: the plot below the header's inset. */
  readonly top: number;
  readonly height: number;
  /** The lowest price in view before any margin, which decides whether a log map can draw it. */
  readonly low: number;
}

/**
 * The map of a frame in `mode` (`ChartCard::view`'s scale): logarithmic only where
 * `drawsLogarithmic` allows, linear otherwise, Percent and Indexed to 100 included. The height is
 * at least one pixel, as DegenView keeps it.
 */
export function priceMap(input: PriceMapInput): PriceMap {
  return {
    minimum: input.minimum,
    maximum: input.maximum,
    top: input.top,
    height: Math.max(input.height, 1),
    logarithmic: drawsLogarithmic(input.mode, input.low),
  };
}

/** `f64::MIN_POSITIVE`, the smallest normal double. */
const MIN_POSITIVE = 2 ** -1022;

function project(map: PriceMap, price: number): number {
  // Only a price below the range reaches here without a logarithm, and it is off the plot.
  return map.logarithmic ? Math.log(Math.max(price, MIN_POSITIVE)) : price;
}

/** The height of `price` on `map` (`PriceScale::y`). */
export function priceToY(map: PriceMap, price: number): number {
  const minimum = project(map, map.minimum);
  const maximum = project(map, map.maximum);
  const fraction = (project(map, price) - minimum) / Math.max(maximum - minimum, Number.EPSILON);
  return map.top + map.height * (1 - fraction);
}

/** The price at height `y` on `map` (`PriceScale::price`): `priceToY`'s inverse. */
export function yToPrice(map: PriceMap, y: number): number {
  const minimum = project(map, map.minimum);
  const maximum = project(map, map.maximum);
  const fraction = 1 - (y - map.top) / map.height;
  const projected = minimum + fraction * (maximum - minimum);
  return map.logarithmic ? Math.exp(projected) : projected;
}

/**
 * The bars a frame shows and the slots they sit in (DegenView's `canvas::Window` with its slot
 * width). Indices are into the bars the chart draws: the constructed bars of a price-based type,
 * the candles otherwise.
 */
export interface BarWindow {
  /** The first bar shown and one past the last; edge bars may be cut by the plot's edge. */
  readonly start: number;
  readonly end: number;
  /**
   * Slots between the plot's left edge and the first shown bar's own slot: positive for empty
   * slots before a series shorter than the window, negative when the edge cuts the first bar.
   */
  readonly lead: number;
  /** Every slot of the plot: the visible bars plus the reserved right margin. */
  readonly slots: number;
  /**
   * The free slots kept past the newest bar at rest: the Canvas right margin, or more where an
   * overlay script reaches further (chart-canvas.md, The right margin).
   */
  readonly reserved: number;
  /** CSS pixels per slot: the plot's width over `slots`. */
  readonly slotWidth: number;
}

/**
 * Time to bar index and back over the bars a chart draws (DegenView's `TimeIndex`). Bar `i` sits at
 * index `i`; a time between two bars interpolates between their open times, and a time beyond
 * either end extrapolates at the average interval, so a drawing anchored past the data stays where
 * it is (drawing-tools.md, Replay, synthetic charts, panes).
 */
export interface TimeIndex {
  /** How many bars it maps. */
  readonly length: number;
  /** The fractional bar index of `timeMs` (`index_of`); `0` when there are no bars. */
  indexOf(timeMs: number): number;
  /** The time at a fractional bar index, whole milliseconds (`time_at`); `0` with no bars. */
  timeAt(index: number): number;
}

/** The interval assumed with fewer than two bars to measure one (`TimeIndex::new`). */
const DEFAULT_INTERVAL_MS = 60_000;

/** `f64::round`: halves away from zero (JavaScript's `Math.round` takes them up). */
function roundHalfAway(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

/** A `TimeIndex` over a bar block (`BAR_STRIDE` values a bar, oldest first). */
export function timeIndex(bars: Float64Array): TimeIndex {
  const count = barCount(bars);
  const openTime = (index: number): number => bars[index * BAR_STRIDE + BAR_OFFSET.openTime] ?? 0;
  const first = openTime(0);
  const last = openTime(count - 1);
  const interval = count > 1 && last > first ? (last - first) / (count - 1) : DEFAULT_INTERVAL_MS;
  /** How many bars open at or before `timeMs` (`partition_point`). */
  const taken = (timeMs: number): number => {
    let [low, high] = [0, count];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (openTime(middle) <= timeMs) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return {
    length: count,
    indexOf(timeMs) {
      if (count === 0) return 0;
      const before = taken(timeMs);
      if (before === 0) return (timeMs - first) / interval;
      if (before === count) return count - 1 + (timeMs - last) / interval;
      const lower = openTime(before - 1);
      const width = Math.max(openTime(before) - lower, 1);
      return before - 1 + (timeMs - lower) / width;
    },
    timeAt(index) {
      if (count === 0) return 0;
      if (!Number.isFinite(index)) return index;
      const top = count - 1;
      if (index <= 0) return first + roundHalfAway(index * interval);
      if (index >= top) return last + roundHalfAway((index - top) * interval);
      const lower = Math.floor(index);
      const from = openTime(lower);
      return from + roundHalfAway((index - lower) * (openTime(lower + 1) - from));
    },
  };
}

/**
 * Data to pixels and back for one frame. `x` and `indexAt` work in fractional bar indices (bar `i`
 * centred in its slot); `indexOfTime` and `timeAt` link indices to times; `y` and `priceAt` map a
 * price of the price chart, or of a script pane when `pane` names its Pine instance. A pane that
 * is not in the frame, or has no map (collapsed, or the price chart while a pane is maximized),
 * gives `NaN`: nothing is drawn there.
 */
export interface Projection {
  x(index: number): number;
  indexAt(x: number): number;
  indexOfTime(timeMs: number): number;
  timeAt(index: number): number;
  y(price: number, pane?: PineInstanceId): number;
  priceAt(y: number, pane?: PineInstanceId): number;
}

/** What a projection is built from. */
export interface ProjectionInput {
  /** The price chart's plot. */
  readonly plot: Rect;
  readonly window: BarWindow;
  readonly times: TimeIndex;
  /** The price chart's map; `null` while a script pane is maximized. */
  readonly main: PriceMap | null;
  /** The script panes' maps; a collapsed pane's is `null`. */
  readonly panes: readonly {
    readonly instanceId: PineInstanceId;
    readonly scale: PriceMap | null;
  }[];
}

/** The projection of one frame (the engine's, and every test's). */
export function createProjection(input: ProjectionInput): Projection {
  const { plot, window, times, main, panes } = input;
  const mapOf = (pane: PineInstanceId | undefined): PriceMap | null =>
    pane === undefined
      ? main
      : (panes.find((candidate) => candidate.instanceId === pane)?.scale ?? null);
  return {
    x: (index) => plot.x + window.slotWidth * (index - window.start + 0.5 + window.lead),
    indexAt: (x) => (x - plot.x) / window.slotWidth - 0.5 - window.lead + window.start,
    indexOfTime: (timeMs) => times.indexOf(timeMs),
    timeAt: (index) => times.timeAt(index),
    y(price, pane) {
      const map = mapOf(pane);
      return map === null ? Number.NaN : priceToY(map, price);
    },
    priceAt(y, pane) {
      const map = mapOf(pane);
      return map === null ? Number.NaN : yToPrice(map, y);
    },
  };
}
