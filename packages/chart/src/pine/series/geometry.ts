// Ported from DegenView src/ui/pine/geometry.rs and src/pine/outputs/mod.rs (GPL-3.0-only).
// Pure geometry for drawing a Pine script's visual output: colours, dash patterns, marker and arrow
// shapes, how per-bar series line up with the candles, and the price range / future bars a script's
// outputs need.
import { BAR_STRIDE, type PackedColor } from '@md/protocol/base';
import {
  type BoxOutput,
  DISPLAY,
  type LabelOutput,
  type LineExtend,
  type LineOutput,
  type LineStyle,
  type MarkerLocation,
  type MarkerShape,
  type Size,
} from '@md/protocol/pine';
import {
  BAR_OFFSET,
  barCount,
  type CssColor,
  type DecodedPineOutput,
  type Point,
  type Rect,
} from '../../api/index.ts';
import { drawnExtremes, type Extent } from '../../scale/index.ts';
import { packedCss } from '../../theme/index.ts';

export const AREA_OPACITY = 0.3;
export const CROSS_HALF_SIZE = 3;
export const MARKER_OFFSET = 8;
/** The room between a marker's near edge and the candle (or pane edge) it hangs off. */
export const MARKER_GAP = 3;
/** Half the width of the diamonds a `plot.style_stepline_diamond` plot marks its changes with, at least. */
export const DIAMOND_RADIUS = 3.5;

/**
 * A marker triangle's height over its half-width: TradingView's are as tall as they are wide
 * (measured 16 by 15 and 32 by 31 pixels), taller than an equilateral triangle's 1.73.
 */
export const TRIANGLE_HEIGHT = 1.9;

/** Half the width of a `plotarrow()` arrow's head, the longest the head grows, and the shaft's width. */
const ARROW_HALF_WIDTH = 4.5;
const ARROW_HEAD_LENGTH = 7;
const ARROW_SHAFT_WIDTH = 2.5;

/**
 * Farthest future slots the chart reserves, as a share of the candles shown, so a far-off drawing
 * never squeezes the candles into a sliver.
 */
export const MAXIMUM_FUTURE_SHARE = 1.0;

// MARK: Colour and size

/** Unpacked RGBA channels (0–255 each) of a `0xRRGGBBAA` Pine colour. */
export interface RgbaColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** A Pine colour, `0xRRGGBBAA`, unpacked into 8-bit `r, g, b, a` channels (`geometry::rgba`). */
export function rgba(value: PackedColor): RgbaColor {
  const u = value >>> 0;
  return {
    r: (u >>> 24) & 0xff,
    g: (u >>> 16) & 0xff,
    b: (u >>> 8) & 0xff,
    a: u & 0xff,
  };
}

/** Packs 8-bit `r, g, b, a` channels back into a `0xRRGGBBAA` `PackedColor`. */
export function packRgba(r: number, g: number, b: number, a: number): PackedColor {
  return ((((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)) >>>
    0) as PackedColor;
}

/** Whether a Pine colour can be seen at all (`geometry::is_visible`). */
export function isVisible(value: number): boolean {
  return Number.isFinite(value) && ((value >>> 0) & 0xff) !== 0;
}

/** `value` with its opacity scaled by `factor` (`geometry::faded`). */
export function faded(value: PackedColor, factor: number): RgbaColor {
  const color = rgba(value);
  return {
    r: color.r,
    g: color.g,
    b: color.b,
    a: Math.min(Math.max(Math.round(color.a * factor), 0), 255),
  };
}

/** `value` with its opacity scaled by `factor`, formatted as a CSS colour. */
export function fadedCss(value: PackedColor, factor: number): CssColor {
  const c = faded(value, factor);
  return packedCss(packRgba(c.r, c.g, c.b, c.a));
}

/** Radius of a `shape.circle` marker (`geometry::marker_radius`). */
export function markerRadius(size: Size): number {
  if (typeof size === 'object') {
    // Only `size.*` names size a marker; a number reads as the default.
    return 7;
  }
  switch (size) {
    case 'tiny':
      return 3;
    case 'small':
    case 'auto':
      return 5;
    case 'normal':
      return 7;
    case 'large':
      return 10;
    case 'huge':
      return 14;
  }
}

/** Half-width of a `plotshape` triangle (`geometry::triangle_radius`). */
export function triangleRadius(size: Size): number {
  if (typeof size === 'object') return 12;
  switch (size) {
    case 'tiny':
      return 4.5;
    case 'small':
    case 'auto':
      return 8.5;
    case 'normal':
      return 12;
    case 'large':
      return 17;
    case 'huge':
      return 24;
  }
}

/**
 * Half-width of a `plotshape` marker of `shape` at `size`: triangles have their own ladder, every
 * other shape reads `markerRadius` (`geometry::shape_radius`).
 */
export function shapeRadius(shape: MarkerShape, size: Size): number {
  return shape === 'triangle_up' || shape === 'triangle_down'
    ? triangleRadius(size)
    : markerRadius(size);
}

/** Point size of label and table text (`geometry::font_size`). */
export function fontSize(size: Size): number {
  if (typeof size === 'object') {
    // TradingView's `size.normal` is 14 points and is 12 here.
    return (size.points * 12) / 14;
  }
  switch (size) {
    case 'tiny':
      return 8;
    case 'small':
      return 10;
    case 'large':
      return 15;
    case 'huge':
      return 20;
    case 'normal':
    case 'auto':
      return 12;
  }
}

/** How far `drawMarkerShape` reaches above and below its centre (`marker_half_height`). */
export function markerHalfHeight(style: MarkerShape, radius: number): number {
  switch (style) {
    case 'triangle_up':
    case 'triangle_down':
      return (TRIANGLE_HEIGHT / 2) * radius;
    case 'square':
      return 0.8 * radius;
    case 'diamond':
      return 1.1 * radius;
    case 'arrow_up':
    case 'arrow_down':
      return radius + 3;
    case 'label_up':
    case 'label_down':
      return 1.05 * radius;
    case 'circle':
    case 'cross':
    case 'xcross':
    case 'flag':
      return radius;
  }
}

// MARK: Output enum and completeness helpers (`pine/outputs/mod.rs`)

/** Whether a marker shape points downward (`MarkerShape::points_down`). */
export function pointsDown(shape: MarkerShape): boolean {
  return shape === 'triangle_down' || shape === 'arrow_down' || shape === 'label_down';
}

/** Whether a marker location sits below the bar (`MarkerLocation::is_below`). */
export function isLocationBelow(location: MarkerLocation): boolean {
  return location === 'below_bar' || location === 'bottom';
}

/** Whether `extend` extends to the left (`LineExtend::extends_left`). */
export function extendsLeft(extend: LineExtend): boolean {
  return extend === 'left' || extend === 'both';
}

/** Whether `extend` extends to the right (`LineExtend::extends_right`). */
export function extendsRight(extend: LineExtend): boolean {
  return extend === 'right' || extend === 'both';
}

/** Whether a bar index coordinate is known (`index_is_known`). */
export function indexIsKnown(index: number | null | undefined): index is number {
  return typeof index === 'number' && Number.isFinite(index);
}

/** Whether a price coordinate is known (`price_is_known`). */
export function priceIsKnown(price: number | null | undefined): price is number {
  return typeof price === 'number' && Number.isFinite(price);
}

/** Whether a line drawing has both endpoints set (`LineOutput::is_complete`). */
export function isLineComplete(
  line: Pick<LineOutput, 'x1' | 'y1' | 'x2' | 'y2'>,
): line is { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number } {
  return (
    indexIsKnown(line.x1) && indexIsKnown(line.x2) && priceIsKnown(line.y1) && priceIsKnown(line.y2)
  );
}

/** Whether a label drawing has its anchor set (`LabelOutput::is_complete`). */
export function isLabelComplete(label: Pick<LabelOutput, 'x' | 'y' | 'yloc'>): boolean {
  return indexIsKnown(label.x) && (label.yloc !== 'price' || priceIsKnown(label.y));
}

/** Whether a box drawing has all four edges set (`BoxOutput::is_complete`). */
export function isBoxComplete(box: Pick<BoxOutput, 'left' | 'top' | 'right' | 'bottom'>): box is {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
} {
  return (
    indexIsKnown(box.left) &&
    indexIsKnown(box.right) &&
    priceIsKnown(box.top) &&
    priceIsKnown(box.bottom)
  );
}

/**
 * The longest absolute value over an arrow series (`ArrowOutput::largest`), which `maxHeight`
 * belongs to.
 */
export function arrowLargest(arrow: { readonly values: ArrayLike<number | null> }): number {
  let largest = 0;
  for (let index = 0; index < arrow.values.length; index += 1) {
    const value = arrow.values[index];
    if (typeof value === 'number' && Number.isFinite(value)) {
      const abs = Math.abs(value);
      if (abs > largest) largest = abs;
    }
  }
  return largest;
}

/**
 * The arrow's length in pixels for `value` (`ArrowOutput::height`): `minHeight` for the smallest,
 * `maxHeight` at `largest`, in proportion between.
 */
export function arrowHeight(
  arrow: { readonly minHeight: number; readonly maxHeight: number },
  value: number,
  largest: number,
): number {
  if (largest <= 0) return arrow.minHeight;
  return arrow.minHeight + (arrow.maxHeight - arrow.minHeight) * (Math.abs(value) / largest);
}

// MARK: Arrows, triangles, diamonds and strokes

/** The pieces of one `plotarrow()` arrow: a triangular head and, for a long enough arrow, a shaft. */
export interface ArrowShape {
  readonly head: readonly [Point, Point, Point];
  readonly shaft: Rect | null;
}

/**
 * An arrow of length `height` whose tip is at `tip`, pointing up (its tail below the tip on
 * screen) or down (`geometry::arrow_shape`). A short arrow is all head.
 */
export function arrowShape(tip: Point, up: boolean, height: number): ArrowShape {
  // Downwards on screen is +y: an up arrow's tail is below its tip.
  const direction = up ? 1 : -1;
  const head = Math.min(ARROW_HEAD_LENGTH, height);
  const base = tip.y + direction * head;
  let shaft: Rect | null = null;
  if (height > head) {
    const tail = tip.y + direction * height;
    const top = up ? base : tail;
    const bottom = up ? tail : base;
    shaft = {
      x: tip.x - ARROW_SHAFT_WIDTH / 2,
      y: top,
      width: ARROW_SHAFT_WIDTH,
      height: bottom - top,
    };
  }
  return {
    head: [tip, { x: tip.x - ARROW_HALF_WIDTH, y: base }, { x: tip.x + ARROW_HALF_WIDTH, y: base }],
    shaft,
  };
}

/** The corners of a diamond centred on `centre` (`geometry::diamond_points`). */
export function diamondPoints(
  centre: Point,
  radius: number,
): readonly [Point, Point, Point, Point] {
  return [
    { x: centre.x, y: centre.y - radius },
    { x: centre.x + radius, y: centre.y },
    { x: centre.x, y: centre.y + radius },
    { x: centre.x - radius, y: centre.y },
  ];
}

/**
 * The corners of an isosceles triangle centred on `centre`, its base `2 * radius` wide and its
 * height `TRIANGLE_HEIGHT * radius`; the apex points down when `down` (`geometry::triangle_points`).
 */
export function trianglePoints(
  centre: Point,
  radius: number,
  down: boolean,
): [Point, Point, Point] {
  const halfHeight = (radius * TRIANGLE_HEIGHT) / 2;
  const apex = down ? centre.y + halfHeight : centre.y - halfHeight;
  const base = down ? centre.y - halfHeight : centre.y + halfHeight;
  return [
    { x: centre.x, y: apex },
    { x: centre.x + radius, y: base },
    { x: centre.x - radius, y: base },
  ];
}

/** The dash pattern a stroke of `style` uses (`geometry::dash_pattern`). */
export function pineDashPattern(style: LineStyle): readonly number[] {
  switch (style) {
    case 'dashed':
      return [6, 4];
    case 'dotted':
      return [1, 3];
    default:
      return [];
  }
}

/** Whether `style` puts an arrowhead at the line's first and second point (`geometry::arrowheads`). */
export function arrowheads(style: LineStyle): readonly [boolean, boolean] {
  switch (style) {
    case 'arrow_left':
      return [true, false];
    case 'arrow_right':
      return [false, true];
    case 'arrow_both':
      return [true, true];
    default:
      return [false, false];
  }
}

// MARK: Series alignment

/**
 * Per-bar series are right-aligned with the candles: the last value belongs to the last candle.
 * Returns the index into a series of `seriesLen` for the visible candle `candleIndex`
 * (`geometry::series_index`).
 */
export function seriesIndex(
  seriesLen: number,
  candleCount: number,
  candleIndex: number,
): number | null {
  const index = seriesLen - candleCount + candleIndex;
  return index >= 0 && index < seriesLen ? index : null;
}

/**
 * The visible candle slot of an absolute Pine `bar_index` (drawing-object coordinates); may be
 * negative or past the last candle (`geometry::candle_index_for_bar`).
 */
export function candleIndexForBar(bar: number, barCount: number, candleCount: number): number {
  return bar - (barCount - candleCount);
}

/** The index of the bar of `bars` that opens at `timeMs`, or `null` when none does. */
function barOpenedAt(bars: Float64Array, timeMs: number): number | null {
  let [low, high] = [0, barCount(bars)];
  while (low < high) {
    const middle = (low + high) >>> 1;
    const open = bars[middle * BAR_STRIDE + BAR_OFFSET.openTime] ?? Number.NaN;
    if (open === timeMs) return middle;
    if (open < timeMs) low = middle + 1;
    else high = middle;
  }
  return null;
}

/**
 * The bar of the chart's `bars` an output's bar 0 ran on: the one opening at its `firstBarTime`,
 * else where its last bar is the chart's newest. A strategy that skips the forming bar ends before
 * the newest bar, and a phone's cap starts after the oldest (the chart accuracy review's R1).
 */
export function outputStart(
  pine: Pick<DecodedPineOutput, 'barCount' | 'firstBarTime'>,
  bars: Float64Array,
): number {
  const time = pine.firstBarTime;
  const anchored = typeof time === 'number' ? barOpenedAt(bars, time) : null;
  return anchored ?? candleIndexForBar(0, pine.barCount, barCount(bars));
}

/**
 * How many of an output's bars lie past the chart's bar `end - 1`: the `tail` every alignment
 * here reads, negative when the output ends before it.
 */
export function outputTail(
  pine: Pick<DecodedPineOutput, 'barCount' | 'firstBarTime'>,
  bars: Float64Array,
  end: number,
): number {
  return outputStart(pine, bars) + pine.barCount - end;
}

// MARK: Value range and overlay extent

/**
 * The lowest and the highest price of each plot and plotcandle that shows in the pane, over the
 * bars in view, and with `bases` the baseline of the filled styles. A plot gives its extremes
 * alone, not a value a bar (the second charts review's R11): the extent is the same, and the scan
 * keeps nothing of the bars.
 */
function seriesValues(
  pine: DecodedPineOutput,
  candleCount: number,
  tail = 0,
  bases = true,
): number[] {
  const values: number[] = [];
  const total = candleCount + tail;
  for (const output of pine.plots) {
    if ((output.display & DISPLAY.pane) === 0) continue;
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < candleCount; i += 1) {
      const slot = seriesIndex(output.values.length, total, i);
      if (slot === null) continue;
      const value = output.values[slot];
      if (value === undefined || !Number.isFinite(value)) continue;
      if (value < low) low = value;
      if (value > high) high = value;
    }
    if (low <= high) values.push(low, high);
    const filled =
      output.style === 'histogram' || output.style === 'columns' || output.style === 'area';
    if (bases && filled) {
      const base = output.histBase ?? 0;
      if (Number.isFinite(base)) values.push(base);
    }
  }
  for (const output of pine.candles) {
    if ((output.display & DISPLAY.pane) === 0) continue;
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < candleCount; i += 1) {
      const slot = seriesIndex(output.opens.length, total, i);
      if (slot === null) continue;
      const open = output.opens[slot] ?? Number.NaN;
      const barHigh = output.highs[slot] ?? Number.NaN;
      const barLow = output.lows[slot] ?? Number.NaN;
      const close = output.closes[slot] ?? Number.NaN;
      if (
        !Number.isFinite(open) ||
        !Number.isFinite(barHigh) ||
        !Number.isFinite(barLow) ||
        !Number.isFinite(close)
      ) {
        continue;
      }
      const extremes = drawnExtremes(open, barHigh, barLow, close);
      if (extremes.low < low) low = extremes.low;
      if (extremes.high > high) high = extremes.high;
    }
    if (low <= high) values.push(low, high);
  }
  return values;
}

/**
 * The bars a line or a box spans once extended: from its left end, or from the far left when it
 * extends left, to its right end, or the far right.
 */
function extendedSpan(a: number, b: number, extend: LineExtend): readonly [number, number] {
  return [
    extendsLeft(extend) ? Number.NEGATIVE_INFINITY : Math.min(a, b),
    extendsRight(extend) ? Number.POSITIVE_INFINITY : Math.max(a, b),
  ];
}

/**
 * The prices a line reaches over the bars `first..last`: its extended geometry (`extendedLine`)
 * cut to those bars, its slope followed to where it enters and leaves them. A vertical line keeps
 * its two prices, as it is drawn; none when it misses the bars.
 */
function lineReach(
  line: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number },
  extend: LineExtend,
  first: number,
  last: number,
): readonly number[] {
  if (line.x1 === line.x2) {
    return line.x1 >= first && line.x1 <= last ? [line.y1, line.y2] : [];
  }
  const [from, to] = extendedSpan(line.x1, line.x2, extend);
  const low = Math.max(from, first);
  const high = Math.min(to, last);
  if (low > high) return [];
  const slope = (line.y2 - line.y1) / (line.x2 - line.x1);
  const at = (x: number): number => line.y1 + slope * (x - line.x1);
  return [at(low), at(high)];
}

/**
 * Boxes, lines, labels and polylines that overlap the visible bars (and `futureBarsCount` past
 * them) (`geometry::drawing_values`). A line counts with the prices its visible part reaches, and
 * a line or a box that extends counts wherever its extension crosses the bars: one whose ends are
 * both out of view still holds the scale it is drawn on (the chart accuracy review's R4).
 */
export function drawingValues(
  pine: DecodedPineOutput,
  candleCount: number,
  futureBarsCount = 0,
  tail = 0,
): number[] {
  if (candleCount <= 0) return [];
  const activeBarCount = pine.barCount - tail;
  const first = activeBarCount - candleCount;
  const last = activeBarCount - 1 + futureBarsCount;
  const inView = (a: number, b: number): boolean =>
    Math.min(a, b) <= last && Math.max(a, b) >= first;
  const values: number[] = [];

  for (const item of pine.boxes) {
    if (!isBoxComplete(item)) continue;
    const [from, to] = extendedSpan(item.left, item.right, item.extend);
    if (from <= last && to >= first) values.push(item.top, item.bottom);
  }
  for (const item of pine.lines) {
    if (isLineComplete(item)) values.push(...lineReach(item, item.extend, first, last));
  }
  for (const item of pine.labels) {
    if (
      isLabelComplete(item) &&
      item.yloc === 'price' &&
      item.x !== null &&
      item.y !== null &&
      item.x >= first &&
      item.x <= last
    ) {
      values.push(item.y);
    }
  }
  for (const polyline of pine.polylines) {
    if (polyline.points.length === 0) continue;
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (const point of polyline.points) {
      if (point.index < low) low = point.index;
      if (point.index > high) high = point.index;
    }
    if (indexIsKnown(low) && inView(low, high)) {
      for (const point of polyline.points) {
        values.push(point.price);
      }
    }
  }
  return values;
}

/**
 * The un-padded vertical extent (`{ low, high }`) of a script pane's value-anchored outputs over
 * the visible bars; `null` when nothing finite is shown.
 */
export function paneExtent(pine: DecodedPineOutput, candleCount: number, tail = 0): Extent | null {
  const values = [
    ...seriesValues(pine, candleCount, tail),
    ...drawingValues(pine, candleCount, 0, tail),
  ];
  for (const line of pine.hlines) {
    if (line.value !== null && Number.isFinite(line.value)) values.push(line.value);
  }
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (Number.isFinite(value)) {
      if (value < low) low = value;
      if (value > high) high = value;
    }
  }
  return low <= high ? { low, high } : null;
}

/**
 * Vertical domain for a script pane (`geometry::pane_value_range`): every value-anchored output in
 * view, padded so nothing touches the frame (`padding` is a share of the range).
 */
export function paneValueRange(
  pine: DecodedPineOutput,
  candleCount: number,
  padding: number,
  tail = 0,
): readonly [number, number] {
  const extent = paneExtent(pine, candleCount, tail);
  if (extent === null) return [0, 1];
  const { low, high } = extent;
  if (low === high) {
    const inset = Math.max(Math.abs(low) * 0.01, 0.01);
    return [low - inset, high + inset];
  }
  const inset = (high - low) * padding;
  return [low - inset, high + inset];
}

/**
 * Slots past the last candle that this script's drawings reach, capped
 * (`geometry::future_bars`). Drawings placed by time (`xloc.bar_time`) are mapped by the renderer
 * and not counted. `tail` is how many of the output's bars lie past the last candle (`outputTail`):
 * a strategy's that skips the forming bar is -1.
 */
export function futureBars(pine: DecodedPineOutput, candleCount: number, tail = 0): number {
  if (candleCount <= 0) return 0;
  const lastBar = pine.barCount - 1;
  let reach = lastBar;

  for (const item of pine.boxes) {
    if (isBoxComplete(item) && !item.timeAnchored) {
      if (indexIsKnown(item.left) && item.left > reach) reach = item.left;
      if (indexIsKnown(item.right) && item.right > reach) reach = item.right;
    }
  }
  for (const item of pine.lines) {
    if (isLineComplete(item) && !item.timeAnchored) {
      if (indexIsKnown(item.x1) && item.x1 > reach) reach = item.x1;
      if (indexIsKnown(item.x2) && item.x2 > reach) reach = item.x2;
    }
  }
  for (const item of pine.labels) {
    if (isLabelComplete(item) && !item.timeAnchored && indexIsKnown(item.x) && item.x > reach) {
      reach = item.x;
    }
  }

  const cap = Math.floor(candleCount * MAXIMUM_FUTURE_SHARE);
  return Math.min(Math.max(reach - lastBar + tail, 0), cap);
}

/** What overlay scripts add to the chart's own geometry (`geometry::OverlayExtent`). */
export interface OverlayExtent {
  readonly futureBars: number;
  readonly values: readonly number[];
}

/**
 * The extent of every overlay script in `outputs` (`geometry::overlay_extent`): bar slots past the
 * last candle for drawings anchored beyond the latest bar, and prices the vertical scale has to
 * reach. Scripts in their own pane add nothing. `tails[i]` is `outputs[i]`'s `outputTail`.
 */
export function overlayExtent(
  outputs: readonly DecodedPineOutput[],
  candleCount: number,
  tails: readonly number[] = [],
): OverlayExtent {
  if (candleCount <= 0) return { futureBars: 0, values: [] };
  let maxFuture = 0;
  for (const output of outputs) {
    if (output.overlay) {
      maxFuture = Math.max(maxFuture, futureBars(output, candleCount));
    }
  }
  const allValues: number[] = [];
  for (const [index, output] of outputs.entries()) {
    if (!output.overlay) continue;
    const tail = tails[index] ?? 0;
    for (const value of seriesValues(output, candleCount, tail, false)) {
      if (Number.isFinite(value)) allValues.push(value);
    }
    for (const line of output.hlines) {
      if (line.value !== null && Number.isFinite(line.value)) allValues.push(line.value);
    }
    for (const value of drawingValues(output, candleCount, maxFuture, tail)) {
      if (Number.isFinite(value)) allValues.push(value);
    }
  }
  return { futureBars: maxFuture, values: allValues };
}
