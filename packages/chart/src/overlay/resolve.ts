// Ported from DegenView src/ui/chart/card/overlays.rs (`overlay_frame`, `OverlayLine`,
// `OverlayFrame::extent`, `overlay_tag_texts`) (GPL-3.0-only).
// The compared markets resolved against the bars in view: each one's values on those bars, how they
// become heights, and why it is or is not drawn. One resolution per view feeds the price range, the
// axis width, the lines, the tags, the crosshair's rings and card and the app's legend, so none of
// them can disagree. Only the bars in view are aligned, so the work follows the screen, not the
// history the chart holds.
import { isLineChartSource, isSyntheticChartType } from '@md/core/chart/kind';
import {
  type Aligned,
  align,
  legendValue,
  type OverlayMapping,
  overlayMappings,
  ownFitFraction,
  rebasedValue,
} from '@md/core/chart/overlay';
import { formatRelative, isRelative, referenceFrom } from '@md/core/chart/scale';
import { marketKey } from '@md/core/market/instrument';
import { nominalMs } from '@md/core/market/timeframe';
import { BAR_STRIDE, type Candle } from '@md/protocol/base';
import type { ChartType, CompareOverlay, PriceScaleMode, PriceSource } from '@md/protocol/layout';
import {
  BAR_OFFSET,
  barAt,
  barCount,
  barList,
  type ChartMarket,
  type FrameState,
  type OverlayLineState,
  type OverlaySeries,
  type PriceMap,
  priceToY,
  sameChartMarket,
} from '../api/index.ts';
import { takesOverlays } from './rules.ts';

/** The bar length assumed while the chart has no timeframe (`Timeframe::HOUR_1`). */
const DEFAULT_BAR_MS = 3_600_000;

/** One compared market on this view (`OverlayLine`). */
export interface OverlayLine {
  readonly overlay: CompareOverlay;
  /** Its bars, as the chart holds them; `null` until they arrive. */
  readonly bars: Float64Array | null;
  /** Its value on each bar in view, `null` where it has no candle; empty while it is not shown. */
  readonly values: Aligned;
  readonly mapping: OverlayMapping;
  readonly state: OverlayLineState;
}

/** Every compared market of one view, in visual order (`OverlayFrame`). */
export interface OverlayFrame {
  readonly lines: readonly OverlayLine[];
}

/** What a view's overlays are resolved from: a frame, or what a scale contributor is shown. */
export interface OverlayView {
  readonly overlays: readonly OverlaySeries[];
  /** The bars the chart draws and the window of them in view. */
  readonly bars: Float64Array;
  readonly start: number;
  readonly end: number;
  readonly chartType: ChartType;
  readonly market: ChartMarket | null;
}

const NO_LINES: OverlayFrame = { lines: [] };

interface Resolved {
  readonly bars: Float64Array;
  readonly start: number;
  readonly end: number;
  readonly chartType: ChartType;
  readonly market: ChartMarket | null;
  readonly frame: OverlayFrame;
}

interface Memo {
  readonly bars: Float64Array;
  readonly start: number;
  readonly end: number;
  readonly barMs: number;
  readonly source: PriceSource;
  readonly values: Aligned;
}

/**
 * The last resolution of each overlay list: the scale contributor, the layers and the crosshair of
 * one frame all ask, and only the first works. A chart hands out a new list whenever an overlay or
 * its bars change.
 */
const resolved = new WeakMap<readonly OverlaySeries[], Resolved>();
/**
 * Each overlay's values on the last view, by its bars (`OverlayState::memo`): a tick on one market
 * does not align the others again.
 */
const aligned = new WeakMap<Float64Array, Memo>();

/** `bars[start..end]` and the bar after it, if any: the bars a candle can land on. */
function shownBars(bars: Float64Array, start: number, end: number): Candle[] {
  const out: Candle[] = [];
  const last = Math.min(end + 1, barCount(bars));
  for (let index = start; index < last; index += 1) {
    const candle = barAt(bars, index);
    if (candle !== null) out.push(candle);
  }
  return out;
}

/** `entry`'s values on the bars in view, from the memo while nothing they came from changed. */
function valuesOf(
  overlay: CompareOverlay,
  candles: Float64Array,
  view: OverlayView,
  shown: () => Candle[],
  barMs: number,
): Aligned {
  const held = aligned.get(candles);
  if (
    held !== undefined &&
    held.bars === view.bars &&
    held.start === view.start &&
    held.end === view.end &&
    held.barMs === barMs &&
    held.source === overlay.source
  ) {
    return held.values;
  }
  // A market drawn as a line has points: each goes on the bar that holds its instant (R8).
  const values = align(
    shown(),
    { start: 0, end: view.end - view.start },
    barMs,
    barList(candles),
    barMs,
    overlay.source,
    isLineChartSource(overlay.market.source) ? 'line' : 'candles',
  );
  aligned.set(candles, {
    bars: view.bars,
    start: view.start,
    end: view.end,
    barMs,
    source: overlay.source,
    values,
  });
  return values;
}

/**
 * The overlays of `view` resolved against its bars (`ChartCard::overlay_frame`). The reference a
 * line on the chart's scale is rebased onto is the close of the first bar in view, as the scale's
 * is. A list with nothing in view still has a line per overlay, with no values.
 */
export function resolveOverlays(view: OverlayView): OverlayFrame {
  const { overlays, bars, chartType, market } = view;
  if (overlays.length === 0) return NO_LINES;
  const held = resolved.get(overlays);
  if (
    held !== undefined &&
    held.bars === bars &&
    held.start === view.start &&
    held.end === view.end &&
    held.chartType === chartType &&
    sameChartMarket(held.market, market)
  ) {
    return held.frame;
  }

  const total = barCount(bars);
  const inView = view.end > view.start && view.end <= total;
  // A line-only market (a day's rate, a prediction market) has no candles to rebase another
  // market against, whatever was compared on the market before (R17).
  const supported =
    market === null
      ? !isSyntheticChartType(chartType)
      : takesOverlays(chartType, market.market.source);
  const barMs = market === null ? DEFAULT_BAR_MS : nominalMs(market.timeframe);
  const own = market === null ? null : marketKey(market.market);
  const firstClose = inView
    ? (bars[view.start * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN)
    : Number.NaN;
  const reference = referenceFrom(firstClose) ?? null;
  let shown: Candle[] | null = null;
  const shownOnce = (): Candle[] => {
    shown ??= shownBars(bars, view.start, view.end);
    return shown;
  };

  const entries = overlays.map((entry) => {
    const blocked = own !== null && marketKey(entry.overlay.market) === own;
    const hasCandles = entry.bars !== null && barCount(entry.bars) > 0;
    const wanted = supported && inView && entry.overlay.visible && !blocked && hasCandles;
    const values: Aligned =
      wanted && entry.bars !== null
        ? valuesOf(entry.overlay, entry.bars, view, shownOnce, barMs)
        : [];
    return { entry, blocked, hasCandles, values };
  });
  const mappings = overlayMappings(
    entries.map(({ entry, values }) => ({ scale: entry.overlay.scale, values })),
    reference,
  );
  const lines = entries.map(({ entry, blocked, hasCandles, values }, index): OverlayLine => {
    const mapping: OverlayMapping = mappings[index] ?? { kind: 'unmapped' };
    let state: OverlayLineState;
    if (!supported) state = 'unsupported';
    else if (blocked) state = 'blocked';
    else if (!entry.overlay.visible) state = 'hidden';
    else if (!hasCandles) state = 'waiting';
    else if (values.every((value) => value === null)) state = 'no_overlap';
    else if (mapping.kind === 'unmapped') state = 'no_baseline';
    else state = 'drawn';
    return { overlay: entry.overlay, bars: entry.bars, values, mapping, state };
  });
  const frame: OverlayFrame = { lines };
  resolved.set(overlays, { bars, start: view.start, end: view.end, chartType, market, frame });
  return frame;
}

/** The overlays of a frame, resolved once for all its painters. */
export function overlayFrameOf(frame: FrameState): OverlayFrame {
  return resolveOverlays({
    overlays: frame.overlays,
    bars: frame.bars,
    start: frame.window.start,
    end: frame.window.end,
    chartType: frame.chartType,
    market: frame.market,
  });
}

/**
 * Whether the market is meant to be on this chart, drawn or not for now (loading, nothing in
 * view): hidden, blocked and unsupported ones are not (`OverlayLine::listed`).
 */
export function isListed(line: OverlayLine): boolean {
  return line.state !== 'hidden' && line.state !== 'blocked' && line.state !== 'unsupported';
}

/** The newest value in view and its index among the bars in view (`OverlayLine::last`). */
export function lastInView(
  line: OverlayLine,
): { readonly index: number; readonly value: number } | null {
  for (let index = line.values.length - 1; index >= 0; index -= 1) {
    const value = line.values[index];
    if (value !== null && value !== undefined) return { index, value };
  }
  return null;
}

/**
 * Whether the line is drawn against the chart's own axis, rebased or at its own price, so the axis
 * has to reach it and its tag goes on the axis.
 */
export function onChartAxis(line: OverlayLine): boolean {
  return line.mapping.kind === 'main' || line.mapping.kind === 'price';
}

/**
 * Where `value` is drawn on the price chart whose map is `scale` (`OverlayLine::y`): on the chart's
 * scale (rebased, or at its own price), or within its own fit of the plot's height. `null` for an
 * unmapped line or a height no plot has.
 */
export function overlayLineY(line: OverlayLine, value: number, scale: PriceMap): number | null {
  let y: number;
  if (line.mapping.kind === 'main' || line.mapping.kind === 'price') {
    const rebased = rebasedValue(line.mapping, value);
    if (rebased === null) return null;
    y = priceToY(scale, rebased);
  } else if (line.mapping.kind === 'own') {
    y = scale.top + scale.height * (1 - ownFitFraction(line.mapping.fit, value));
  } else {
    return null;
  }
  return Number.isFinite(y) ? y : null;
}

/**
 * The value as the legend, the tag and the crosshair read it (`OverlayLine::text`): on the chart's
 * scale in Percent or Indexed to 100, the market's own change from its first value in view (a
 * rebased line has no price of its own there); otherwise its price, written by `price`. A line at
 * its own price is written by `axis` where it has one: a tag reads as the chart's own last-price
 * tag does, a change on a relative axis.
 */
export function overlayLineText(
  line: OverlayLine,
  value: number,
  mode: PriceScaleMode,
  price: (value: number) => string,
  axis: (value: number) => string = price,
): string {
  if (line.mapping.kind === 'main' && isRelative(mode)) {
    return formatRelative(mode, legendValue(mode, line.mapping.baseline, value), undefined);
  }
  return line.mapping.kind === 'price' ? axis(value) : price(value);
}

/**
 * The prices the chart's axis has to reach for the lines on its scale to be seen
 * (`OverlayFrame::extent`): every value in view, rebased as it is drawn.
 */
export function mainExtent(frame: OverlayFrame): { low: number; high: number } | null {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const line of frame.lines) {
    if (line.state !== 'drawn' || !onChartAxis(line)) continue;
    for (const value of line.values) {
      if (value === null) continue;
      const price = rebasedValue(line.mapping, value);
      if (price === null || !Number.isFinite(price)) continue;
      if (price < low) low = price;
      if (price > high) high = price;
    }
  }
  return low <= high ? { low, high } : null;
}

/**
 * The last-value tags the axis column has to hold (`overlay_tag_texts`): every labelled line on
 * the chart's scale, in the plot or not, so the axis does not change width as one leaves it.
 * `price` and `axis` write them as `overlayLineText` does.
 */
export function axisTagTexts(
  frame: OverlayFrame,
  mode: PriceScaleMode,
  price: (value: number) => string,
  axis: (value: number) => string = price,
): string[] {
  const texts: string[] = [];
  for (const line of frame.lines) {
    if (line.state !== 'drawn' || !line.overlay.showLabel || !onChartAxis(line)) continue;
    const last = lastInView(line);
    if (last !== null) texts.push(overlayLineText(line, last.value, mode, price, axis));
  }
  return texts;
}
