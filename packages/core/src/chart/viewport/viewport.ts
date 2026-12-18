// Ported from DegenView src/model/chart/viewport/mod.rs (GPL-3.0-only).
// The one description of what part of a chart the user is looking at.
//
// Every pan, zoom and scale gesture edits a `ChartViewport`; the plot, the grid, the series,
// indicators, Pine visuals, drawings and the crosshair all read the window and the price range it
// resolves to. Nothing keeps an offset of its own, and nothing here touches data: a viewport only
// says which bars and which prices are on screen.
//
// Horizontal state counts in bars and is continuous: the chart follows the pointer by fractions of
// a bar. Vertical state is either automatic (the visible bars decide the range) or manual (the
// user has placed the range). Viewports are values: every edit returns a new one.
import {
  AUTOSCALE_ZOOM_LIMITS,
  DEFAULT_VISIBLE_BARS,
  MAX_RESTORED_VISIBLE_BARS,
  MIN_VISIBLE_BARS,
  type PriceRange,
  type SavedViewport,
} from '@md/protocol/layout';
import { clamp, roundHalfAway } from '../canvas/numbers.ts';

/** A manual range may not shrink below this share of its centre, so the scale never degenerates. */
export const MIN_RELATIVE_SPAN = 1e-9;

/** `f64::MIN_POSITIVE`, the smallest normal double. */
const MIN_POSITIVE = 2 ** -1022;

// MARK: Price range

/** Whether `range` can be drawn on a scale of this kind (`PriceRange::is_valid`). */
export function isValidRange(range: PriceRange, logarithmic: boolean): boolean {
  return (
    Number.isFinite(range.minimum) &&
    Number.isFinite(range.maximum) &&
    range.maximum > range.minimum &&
    (!logarithmic || range.minimum > 0)
  );
}

/** The range in the scale's own space: the prices, or their logarithms. */
function inScaleSpace(range: PriceRange, logarithmic: boolean): readonly [number, number] {
  return logarithmic
    ? [Math.log(range.minimum), Math.log(range.maximum)]
    : [range.minimum, range.maximum];
}

function fromScaleSpace(low: number, high: number, logarithmic: boolean): PriceRange | null {
  const range = logarithmic
    ? { minimum: Math.exp(low), maximum: Math.exp(high) }
    : { minimum: low, maximum: high };
  return isValidRange(range, logarithmic) ? range : null;
}

/**
 * `range` moved by `fraction` of its own height (positive moves toward higher prices), in the
 * scale's space (`PriceRange::shifted`). `null` where the result could not be drawn.
 */
export function shiftedRange(
  range: PriceRange,
  fraction: number,
  logarithmic: boolean,
): PriceRange | null {
  if (!isValidRange(range, logarithmic) || !Number.isFinite(fraction)) {
    return null;
  }
  const [low, high] = inScaleSpace(range, logarithmic);
  const delta = (high - low) * fraction;
  return fromScaleSpace(low + delta, high + delta, logarithmic);
}

/**
 * `range` stretched by `factor` about its centre (above 1 shows more), in the scale's space
 * (`PriceRange::scaled`). `null` where the result could not be drawn.
 */
export function scaledRange(
  range: PriceRange,
  factor: number,
  logarithmic: boolean,
): PriceRange | null {
  if (!isValidRange(range, logarithmic) || !Number.isFinite(factor) || factor <= 0) {
    return null;
  }
  const [low, high] = inScaleSpace(range, logarithmic);
  const mid = (low + high) / 2;
  const half = ((high - low) / 2) * factor;
  const next = fromScaleSpace(mid - half, mid + half, logarithmic);
  if (next === null) {
    return null;
  }
  // A span lost to rounding is not a scale either.
  const centre = Math.max(Math.abs((next.minimum + next.maximum) / 2), MIN_POSITIVE);
  return (next.maximum - next.minimum) / centre >= MIN_RELATIVE_SPAN ? next : null;
}

// MARK: Vertical

/** How the price axis picks its range (`VerticalViewport`). */
export interface VerticalViewport {
  /** The axis drag's stretch of the automatic range about its centre; `1` is none. */
  readonly zoom: number;
  /**
   * The range the user placed by dragging the chart. While set, the visible bars no longer decide
   * the range (autoscale is off) until it is cleared.
   */
  readonly manual: PriceRange | null;
}

/** Autoscale at the natural scale: a freshly opened chart, and where a reset goes. */
export const DEFAULT_VERTICAL: VerticalViewport = Object.freeze({ zoom: 1, manual: null });

/** Whether the visible bars decide the range (`is_auto`). */
export function isAutoscale(vertical: VerticalViewport): boolean {
  return vertical.manual === null;
}

/** Whether anything differs from a freshly opened chart (`is_default`). */
export function isDefaultVertical(vertical: VerticalViewport): boolean {
  return isAutoscale(vertical) && vertical.zoom === 1;
}

/**
 * The range to draw, given what autoscale would show (`VerticalViewport::resolve`): the manual
 * range if there is one the scale can draw, else the automatic one stretched by `zoom` about its
 * centre.
 */
export function resolveVertical(
  vertical: VerticalViewport,
  auto: PriceRange,
  logarithmic: boolean,
): PriceRange {
  const { manual } = vertical;
  if (manual !== null && isValidRange(manual, logarithmic)) {
    return manual;
  }
  if (vertical.zoom === 1) {
    return auto;
  }
  return scaledRange(auto, 1 / vertical.zoom, logarithmic) ?? auto;
}

/**
 * Takes the chart by the body and moves it `dy` points down the plot of `height`: prices and
 * overlays follow the pointer (`VerticalViewport::pan`). `origin` is the range shown when the drag
 * began, so a drag is always measured from its start and never accumulates. Autoscale goes off. A
 * drag that could not be drawn leaves `vertical` as it was.
 */
export function panVertical(
  vertical: VerticalViewport,
  origin: PriceRange,
  dy: number,
  height: number,
  logarithmic: boolean,
): VerticalViewport {
  if (height <= 0) {
    return vertical;
  }
  // Screen y grows downward, prices upward: following the pointer down shows higher prices.
  const range = shiftedRange(origin, dy / height, logarithmic);
  return range === null ? vertical : { ...vertical, manual: range };
}

/**
 * Drags the price axis from `origin` (`VerticalViewport::stretch`): `factor` is how much more of
 * the range is shown. In autoscale it stretches the automatic range; on a manual range it
 * stretches that range about its centre, and a stretch that could not be drawn leaves `vertical`
 * as it was.
 */
export function stretchVertical(
  vertical: VerticalViewport,
  origin: VerticalViewport,
  factor: number,
  logarithmic: boolean,
): VerticalViewport {
  if (origin.manual !== null) {
    const range = scaledRange(origin.manual, factor, logarithmic);
    return range === null ? vertical : { ...vertical, manual: range };
  }
  return {
    zoom: clamp(origin.zoom / factor, AUTOSCALE_ZOOM_LIMITS.min, AUTOSCALE_ZOOM_LIMITS.max),
    manual: null,
  };
}

// MARK: Horizontal

/** Where the bars sit across the plot, and how many fit (`HorizontalViewport`). */
export interface HorizontalViewport {
  /** Bars across the plot, a whole number, not counting the free slots past the newest. */
  readonly visible: number;
  /**
   * How far the view is scrolled back from the newest bar, in bars. Positive shows older history;
   * negative scrolls past the newest bar into empty space. Fractional while dragging.
   */
  readonly rightOffset: number;
}

/** The newest bars at the default spacing: a freshly opened chart. */
export const DEFAULT_HORIZONTAL: HorizontalViewport = Object.freeze({
  visible: DEFAULT_VISIBLE_BARS,
  rightOffset: 0,
});

/**
 * The offsets the view may take over `total` bars (`offset_limits`): back until only
 * `MIN_VISIBLE_BARS` bars of history are left, forward until only that many bars of the series
 * remain on screen.
 */
export function offsetLimits(
  view: HorizontalViewport,
  total: number,
): readonly [low: number, high: number] {
  const oldest = Math.max(total - MIN_VISIBLE_BARS, 0);
  const furthest = Math.max(view.visible - MIN_VISIBLE_BARS, 0);
  return [-furthest, Math.max(oldest, -furthest)];
}

/** Whether the newest bar is held where the right margin puts it (`follows_latest`). */
export function followsLatest(view: HorizontalViewport): boolean {
  return Math.abs(view.rightOffset) < 1e-6;
}

/**
 * Whether the newest bar's centre is inside the plot, with `reserved` free slots past it
 * (`shows_newest`). Scrolled back far enough and it leaves on the right; the left edge is only
 * crossed by an offset `offsetLimits` would not allow.
 */
export function showsNewest(view: HorizontalViewport, reserved: number): boolean {
  return view.rightOffset < reserved + 0.5 && view.rightOffset > 0.5 - view.visible;
}

/** The view with its offset a number the window can use and inside its limits (`clamp`). */
export function clampHorizontal(view: HorizontalViewport, total: number): HorizontalViewport {
  const [low, high] = offsetLimits(view, total);
  const rightOffset = Number.isFinite(view.rightOffset) ? clamp(view.rightOffset, low, high) : 0;
  return { visible: view.visible, rightOffset };
}

/**
 * Drags the chart `dx` points to the right from where it was when the drag began at `origin`,
 * over bars `slotWidth` points wide (`HorizontalViewport::pan`). The chart follows the pointer
 * exactly: dragging right reveals older bars. Fractions of a bar are kept.
 */
export function panHorizontal(
  view: HorizontalViewport,
  origin: number,
  dx: number,
  slotWidth: number,
  total: number,
): HorizontalViewport {
  const rightOffset =
    slotWidth > 0 && Number.isFinite(slotWidth) ? origin + dx / slotWidth : view.rightOffset;
  return clampHorizontal({ visible: view.visible, rightOffset }, total);
}

/** Moves by whole `bars` (the scroll buttons and keys; `scroll_by`). */
export function scrollBy(
  view: HorizontalViewport,
  bars: number,
  total: number,
): HorizontalViewport {
  return clampHorizontal({ visible: view.visible, rightOffset: view.rightOffset + bars }, total);
}

/**
 * The most bars the plot may show over `total` (`max_visible`): all of them, but never fewer than
 * the default, so a market with little history (a young pool, a coarse timeframe) keeps the same
 * bar width as a deep one and leaves the free space on the left instead of jumping to fit.
 */
export function maxVisible(total: number): number {
  return Math.max(total, DEFAULT_VISIBLE_BARS);
}

/** Shows `count` bars, within `MIN_VISIBLE_BARS` and `maxVisible(total)` (`set_visible`). */
export function setVisible(
  view: HorizontalViewport,
  count: number,
  total: number,
): HorizontalViewport {
  const visible = clamp(count, MIN_VISIBLE_BARS, maxVisible(total));
  return clampHorizontal({ visible, rightOffset: view.rightOffset }, total);
}

/**
 * Shows `count` bars (within the limits of `setVisible`) while the slot at `anchor` stays where it
 * is on the plot, so the bar under the pointer does not slide (`zoom_at`). `anchor` is the fraction
 * of the plot's width, 0 at its left edge and 1 at its right (where the newest bar rests, and where
 * `setVisible` alone keeps it); one that is not a number is the right edge. `reserved` is the free
 * slots past the newest bar that share the plot.
 */
export function zoomAt(
  view: HorizontalViewport,
  count: number,
  anchor: number,
  reserved: number,
  total: number,
): HorizontalViewport {
  const at = Number.isFinite(anchor) ? clamp(anchor, 0, 1) : 1;
  const slotsBefore = view.visible + reserved;
  // The offset moves before it is clamped: `setVisible` clamping the old one first would eat a
  // negative offset (the view in the empty space past the newest bar) on zooming in.
  const visible = clamp(count, MIN_VISIBLE_BARS, maxVisible(total));
  const slotsAfter = visible + reserved;
  const rightOffset = view.rightOffset + (1 - at) * (slotsBefore - slotsAfter);
  return clampHorizontal({ visible, rightOffset }, total);
}

/**
 * Drags the time axis (`HorizontalViewport::stretch`): `factor` is how many more bars are shown
 * than the `originVisible` the drag began with, the newest bar staying put. A factor that is not a
 * positive number leaves `view` as it was.
 */
export function stretchHorizontal(
  view: HorizontalViewport,
  originVisible: number,
  factor: number,
  total: number,
): HorizontalViewport {
  if (!(Number.isFinite(factor) && factor > 0)) {
    return view;
  }
  return setVisible(view, roundHalfAway(originVisible * factor), total);
}

// MARK: Whole view

/** The whole view of one chart (`ChartViewport`). */
export interface ChartViewport {
  readonly horizontal: HorizontalViewport;
  readonly vertical: VerticalViewport;
}

/** The newest bars at the natural scale: a freshly opened chart, and where a reset goes. */
export const DEFAULT_VIEWPORT: ChartViewport = Object.freeze({
  horizontal: DEFAULT_HORIZONTAL,
  vertical: DEFAULT_VERTICAL,
});

/**
 * How far a drag must stray vertically before it takes the price range with it, so a drag meant to
 * scroll through time does not switch autoscale off by hand jitter. The distance already
 * travelled counts once it does: the chart never lags the pointer.
 */
export const VERTICAL_ENGAGE = 4;

/**
 * One drag of the chart body, from the press to the release (`PanGesture`). Everything is
 * measured from where the drag began, so the chart stays under the pointer and no event is counted
 * twice.
 */
export class PanGesture {
  #offset: number;
  readonly #shown: PriceRange;
  readonly #vertical: VerticalViewport;
  #engaged = false;

  /** Starts a drag over `view`, whose price axis shows `shown` (`PanGesture::begin`). */
  constructor(view: ChartViewport, shown: PriceRange) {
    this.#offset = view.horizontal.rightOffset;
    this.#shown = shown;
    this.#vertical = view.vertical;
  }

  /**
   * `bars` arrived after the newest bar while the drag was under way: the offset it measures from
   * counts them, or the chart would jump by that many bars.
   */
  arrived(bars: number): void {
    this.#offset += bars;
  }

  /**
   * `view` after the pointer's total movement since the press, `dx` right and `dy` down.
   * `slotWidth` and `plotHeight` are the plot's current measures, `total` the bars the chart has.
   */
  update(
    view: ChartViewport,
    dx: number,
    dy: number,
    slotWidth: number,
    plotHeight: number,
    total: number,
    logarithmic: boolean,
  ): ChartViewport {
    const horizontal = panHorizontal(view.horizontal, this.#offset, dx, slotWidth, total);
    this.#engaged ||= Math.abs(dy) >= VERTICAL_ENGAGE;
    const vertical = this.#engaged
      ? panVertical(this.#vertical, this.#shown, dy, plotHeight, logarithmic)
      : view.vertical;
    return { horizontal, vertical };
  }
}

/**
 * What a layout keeps of `view` (`ChartViewport::saved`, with the `candle_count` and `y_zoom` the
 * chart saves beside it): only what differs from a fresh chart, and only numbers the document
 * accepts. The bar count is kept within `MIN_VISIBLE_BARS` and `MAX_RESTORED_VISIBLE_BARS`, an
 * offset or a stretch that is not a number is left out (a fresh chart's), and so is a price range
 * no scale can draw.
 */
export function savedViewport(view: ChartViewport): SavedViewport {
  const visible = clamp(view.horizontal.visible, MIN_VISIBLE_BARS, MAX_RESTORED_VISIBLE_BARS);
  const { rightOffset } = view.horizontal;
  const { zoom, manual } = view.vertical;
  return {
    ...(visible !== DEFAULT_VISIBLE_BARS && { visibleBars: visible }),
    ...(Number.isFinite(rightOffset) && rightOffset !== 0 && { rightOffset }),
    ...(Number.isFinite(zoom) &&
      zoom !== 1 && {
        autoscaleZoom: clamp(zoom, AUTOSCALE_ZOOM_LIMITS.min, AUTOSCALE_ZOOM_LIMITS.max),
      }),
    ...(manual !== null &&
      isValidRange(manual, false) && {
        priceRange: { minimum: manual.minimum, maximum: manual.maximum },
      }),
  };
}

/**
 * The view `saved` describes (`ChartViewport::restore` and the card's `set_visible_candles` and
 * `set_y_zoom`), refusing numbers a scale cannot use: an absent or unusable field is a fresh
 * chart's. The bar count is whole and within `MIN_VISIBLE_BARS` and `MAX_RESTORED_VISIBLE_BARS`;
 * the chart clamps it and the offset to its series (`setVisible`) once it has bars.
 */
export function restoreViewport(saved: SavedViewport): ChartViewport {
  const { visibleBars, rightOffset, autoscaleZoom, priceRange } = saved;
  return {
    horizontal: {
      visible:
        visibleBars !== undefined && Number.isFinite(visibleBars)
          ? clamp(roundHalfAway(visibleBars), MIN_VISIBLE_BARS, MAX_RESTORED_VISIBLE_BARS)
          : DEFAULT_VISIBLE_BARS,
      rightOffset: rightOffset !== undefined && Number.isFinite(rightOffset) ? rightOffset : 0,
    },
    vertical: {
      zoom:
        autoscaleZoom !== undefined && Number.isFinite(autoscaleZoom)
          ? clamp(autoscaleZoom, AUTOSCALE_ZOOM_LIMITS.min, AUTOSCALE_ZOOM_LIMITS.max)
          : 1,
      manual:
        priceRange !== undefined && isValidRange(priceRange, false)
          ? { minimum: priceRange.minimum, maximum: priceRange.maximum }
          : null,
    },
  };
}
