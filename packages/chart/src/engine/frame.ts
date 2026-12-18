// Ported from DegenView src/ui/chart/card/frame.rs (`frame_layout`: the axis width its labels ask
// for), src/ui/chart/card/view.rs (`ChartCard::view`, `slot_width`), src/ui/chart/card/mod.rs
// (`reserved_slots_with`) and src/ui/chart/card/frame.rs (`paint_frame`'s time ticks)
// (GPL-3.0-only).
// One frame, resolved from a chart's state: the split by height, the scales, the axis width their
// labels ask for, the window and its time ticks, the projection, the theme and the format. Every
// painter draws from what this returns and nothing else.
import { type ResolvedCanvas, tickBudget, visibleWindow } from '@md/core/chart/canvas';
import { formatPrice, formatStudyValue, priceFormatOf } from '@md/core/chart/format';
import type { ChartViewport } from '@md/core/chart/viewport';
import { type ZoneClock, zoneClock } from '@md/core/format';
import { isIntraday } from '@md/core/market/timeframe';
import { BAR_STRIDE } from '@md/protocol/base';
import {
  CHART_STYLE_DEFAULTS,
  type ChartStyle,
  type ChartType,
  type PineInstanceId,
  type PriceScaleMode,
} from '@md/protocol/layout';
import {
  type AxisTick,
  BAR_OFFSET,
  type BarWindow,
  barCount,
  CHART_TEXT_EN,
  type ChartMarket,
  type ChartPalette,
  type ChartSize,
  type ChartText,
  type CursorMode,
  createProjection,
  type DrawingsFrame,
  type FrameFormat,
  type FramePointer,
  type FrameState,
  type OverlaySeries,
  type PaneFrame,
  type PineFrame,
  type PriceScaleFrame,
  type TimeZoneFrame,
  timeIndex,
} from '../api/index.ts';
import {
  type ChartLayout,
  PANE_SCALE_INSET,
  type PaneEntry,
  placeAxis,
  priceAxisWidth,
  splitChart,
} from '../layout/index.ts';
import {
  type Extent,
  mainScaleBasis,
  paneRange,
  paneScaleFrame,
  priceScaleFrame,
  type ScaleBasis,
  seriesExtent,
  tagLabel,
} from '../scale/index.ts';
import { resolveFrameTheme, scaleMetrics } from '../theme/index.ts';
import { timeAxisTicks } from './time-axis.ts';

/** How wide `text` is set in the CSS `font`, in CSS pixels. */
export type TextMeasure = (text: string, font: string) => number;

/** Everything a frame is built from: the chart's state as its handle set it. */
export interface ChartModel {
  readonly size: ChartSize;
  /** The frame clock, monotonic, in milliseconds. */
  readonly now: number;
  /** The wall clock, in epoch milliseconds. */
  readonly wallNow: number;
  /** The zone times are written in: `local` or an IANA name. */
  readonly timeZone: string;
  /** Whether the countdown to the forming candle's close shows. */
  readonly countdown: boolean;
  readonly topInset: number;
  readonly palette: ChartPalette;
  readonly text?: ChartText;
  readonly canvas: ResolvedCanvas;
  readonly market: ChartMarket | null;
  readonly chartType: ChartType;
  readonly style: ChartStyle;
  readonly scaleMode: PriceScaleMode;
  /** The market's own bars, and the bars the chart draws (constructed for a price-based type). */
  readonly candles: Float64Array;
  readonly bars: Float64Array;
  readonly viewport: ChartViewport;
  /** The instances with an output, in their `order`. */
  readonly pine: readonly PineFrame[];
  readonly overlays: readonly OverlaySeries[];
  readonly drawings: DrawingsFrame;
  readonly cursor: CursorMode;
  readonly pointer: FramePointer | null;
  readonly maximizedPane: PineInstanceId | null;
}

/** What a contributor reads to say what it draws. */
export interface ContributorView {
  readonly bars: Float64Array;
  readonly candles: Float64Array;
  readonly chartType: ChartType;
  /** The chart's market and timeframe: compared markets align on its bar length. */
  readonly market: ChartMarket | null;
  /** As set: the price format the axis writes a tag in. */
  readonly style: ChartStyle;
  readonly pine: readonly PineFrame[];
  readonly overlays: readonly OverlaySeries[];
  /** The bars in view: indices into `bars`. */
  readonly start: number;
  readonly end: number;
}

/**
 * A part of the chart that draws on its scales besides the main series, and so has a say in them
 * (DegenView's `ChartCard::view` and `frame_layout` reading the compared markets and the scripts):
 * what it reaches on the price chart or in a script pane over the bars in view, the texts it
 * writes on the price axis, and the free slots it needs past the newest bar. Every method is
 * optional: a contributor answers only for what it draws.
 */
export interface ScaleContributor {
  readonly id: string;
  /** Free slots it needs past the newest bar: an overlay script drawing into the future. */
  futureBars?(view: Omit<ContributorView, 'start' | 'end'>): number;
  /** What it draws on the price chart's scale, rebased as it is drawn; `null` for nothing. */
  main?(view: ContributorView): Extent | null;
  /** What it draws in the script pane of `instanceId`; `null` for nothing. */
  pane?(instanceId: PineInstanceId, view: ContributorView): Extent | null;
  /** The tags it writes on the price axis, which the axis must be wide enough for. */
  axisTexts?(view: ContributorView, basis: ScaleBasis): readonly string[];
}

/**
 * What a chart's frames keep from one to the next: the scans over every bar in view, which a frame
 * that only re-lays them out (a resize, the header's inset, the theme) needs again unchanged. Each
 * is keyed by everything it was made from; the bars by identity, as a chart replaces its block
 * whenever they change.
 */
export interface FrameCache {
  extent?: {
    readonly bars: Float64Array;
    readonly start: number;
    readonly end: number;
    readonly chartType: ChartType;
    readonly style: ChartStyle;
    readonly value: Extent | null;
  };
  ticks?: {
    readonly bars: Float64Array;
    readonly start: number;
    readonly end: number;
    readonly slotWidth: number;
    readonly labelWidth: number;
    readonly zone: string;
    readonly value: readonly AxisTick[];
  };
}

/** A frame, with what built it for the engine's own use. */
export interface BuiltFrame {
  readonly frame: FrameState;
  readonly layout: ChartLayout;
  /** The price chart's scale before its ticks; `null` with no bar in view. */
  readonly basis: ScaleBasis | null;
}

/** Every time label is as wide as this one: the eleven characters `MM-DD HH:MM` takes. */
export const TIME_LABEL_SAMPLE = '00-00 00:00';

/** A time as the chart writes it on `clock`: month, day, hours and minutes (its timestamp's `[5..]`). */
export function timeLabel(clock: ZoneClock, timeMs: number): string {
  return clock.timestamp(timeMs).slice(5);
}

/** The room the zone's name keeps on each side in the time axis' corner. */
const ZONE_LABEL_PAD = 6;

const DAY_MS = 86_400_000;

/**
 * The clock a chart's bars are read on: its time zone's for bars shorter than a day, UTC for a day
 * or longer, whose dates are the exchange's own buckets (a daily candle is its UTC day wherever it
 * is looked at). Without a market, the bars' average length decides.
 */
function barClock(zone: string, market: ChartMarket | null, bars: Float64Array): ZoneClock {
  if (market !== null) return zoneClock(isIntraday(market.timeframe) ? zone : 'UTC');
  const count = barCount(bars);
  const first = bars[BAR_OFFSET.openTime] ?? 0;
  const last = bars[(count - 1) * BAR_STRIDE + BAR_OFFSET.openTime] ?? first;
  const daily = count > 1 && (last - first) / (count - 1) >= DAY_MS;
  return zoneClock(daily ? 'UTC' : zone);
}

/** The script panes of `pine`: every visible instance whose output is not an overlay, in order. */
export function paneEntries(pine: readonly PineFrame[]): PaneEntry[] {
  return pine
    .filter((instance) => instance.placement.visible && !instance.output.overlay)
    .map((instance) => ({
      instanceId: instance.instanceId,
      name: instance.placement.name,
      collapsed: instance.placement.paneCollapsed === true,
    }));
}

/**
 * The free slots kept past the newest bar (`reserved_slots_with`): the canvas' right margin, or
 * more where a contributor (an overlay script) reaches further into the future.
 */
export function reservedSlots(
  rightMargin: number,
  contributors: readonly ScaleContributor[],
  data: Omit<ContributorView, 'start' | 'end'>,
): number {
  let reserved = rightMargin;
  for (const contributor of contributors) {
    const future = contributor.futureBars?.(data) ?? 0;
    if (Number.isFinite(future)) reserved = Math.max(reserved, Math.ceil(future));
  }
  return reserved;
}

function lastClose(block: Float64Array): number | null {
  const count = barCount(block);
  if (count === 0) return null;
  const close = block[(count - 1) * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
  return Number.isFinite(close) ? close : null;
}

function nonNull<Value>(value: Value | null | undefined): value is Value {
  return value !== null && value !== undefined;
}

/**
 * The frame `model` shows. The axis is as wide as the widest label it holds (`frame_layout`): the
 * price chart's ticks, the tags its range's ends and last closes would read, what contributors
 * write on it, and every pane's labels. The scale does not depend on the plot's width, so it is
 * made before the width is known.
 */
export function buildFrame(
  model: ChartModel,
  measure: TextMeasure,
  contributors: readonly ScaleContributor[],
  cache: FrameCache = {},
): BuiltFrame {
  const { bars, candles, chartType, style, viewport } = model;
  const metrics = scaleMetrics(model.canvas.scales.textSize);
  const theme = resolveFrameTheme({
    palette: model.palette,
    canvas: model.canvas,
    up: style.bullish ?? CHART_STYLE_DEFAULTS.bullish,
    down: style.bearish ?? CHART_STYLE_DEFAULTS.bearish,
  });
  const split = splitChart(
    model.size,
    paneEntries(model.pine),
    model.maximizedPane,
    metrics.timeAxisHeight,
  );

  const data = {
    bars,
    candles,
    chartType,
    market: model.market,
    style,
    pine: model.pine,
    overlays: model.overlays,
  };
  const reserved = reservedSlots(model.canvas.margins.right, contributors, data);
  const visible = visibleWindow(
    barCount(bars),
    viewport.horizontal.visible,
    viewport.horizontal.rightOffset,
    reserved,
  );
  const view: ContributorView = { ...data, start: visible.start, end: visible.end };

  const format = priceFormatOf(style);
  const held = cache.extent;
  const series =
    held !== undefined &&
    held.bars === bars &&
    held.start === visible.start &&
    held.end === visible.end &&
    held.chartType === chartType &&
    held.style === style
      ? held.value
      : seriesExtent(bars, visible.start, visible.end, chartType, style);
  cache.extent = { bars, start: visible.start, end: visible.end, chartType, style, value: series };
  const basis = mainScaleBasis({
    bars,
    start: visible.start,
    end: visible.end,
    chartType,
    style,
    extents: contributors.map((contributor) => contributor.main?.(view)).filter(nonNull),
    mode: model.scaleMode,
    margins: model.canvas.margins,
    vertical: viewport.vertical,
    top: model.topInset,
    height: split.plotBottom - model.topInset,
    series,
  });
  const budget = tickBudget(split.plotBottom, metrics.priceTickSpacing);
  const measured = basis === null ? null : priceScaleFrame(basis, format, budget);
  // A maximized pane leaves the price chart only its time axis: no scale to draw on.
  const scale = split.heights.mainCollapsed ? null : measured;

  const paneScales = split.panes.map((band): PriceScaleFrame | null => {
    if (band.entry.collapsed) return null;
    const extents = contributors
      .map((contributor) => contributor.pane?.(band.entry.instanceId, view))
      .filter(nonNull);
    return paneScaleFrame(
      paneRange(extents),
      band.top + PANE_SCALE_INSET,
      Math.max(band.height - 2 * PANE_SCALE_INSET, 0),
      metrics.paneTickSpacing,
    );
  });

  let widest = 0;
  const take = (text: string): void => {
    widest = Math.max(widest, measure(text, theme.priceFont));
  };
  if (basis !== null && measured !== null) {
    for (const tick of measured.ticks) take(tick.label);
    const tagged = [basis.minimum, basis.maximum, lastClose(bars), lastClose(candles)];
    for (const price of tagged) if (price !== null) take(tagLabel(basis, format, price));
    for (const contributor of contributors) {
      for (const text of contributor.axisTexts?.(view, basis) ?? []) take(text);
    }
  }
  for (const paneScale of paneScales) for (const tick of paneScale?.ticks ?? []) take(tick.label);
  const layout = placeAxis(split, priceAxisWidth(widest, metrics));

  const window: BarWindow = {
    start: visible.start,
    end: visible.end,
    lead: visible.lead,
    slots: visible.slots,
    reserved,
    slotWidth: layout.plot.width / visible.slots,
  };
  const labelWidth = measure(TIME_LABEL_SAMPLE, theme.timeFont);
  const clock = barClock(model.timeZone, model.market, bars);
  const ticked = cache.ticks;
  const timeTicks =
    ticked !== undefined &&
    ticked.bars === bars &&
    ticked.start === window.start &&
    ticked.end === window.end &&
    ticked.slotWidth === window.slotWidth &&
    ticked.labelWidth === labelWidth &&
    ticked.zone === clock.zone
      ? ticked.value
      : timeAxisTicks({
          bars,
          start: window.start,
          end: window.end,
          slotWidth: window.slotWidth,
          labelWidth,
          clock,
        });
  cache.ticks = {
    bars,
    start: window.start,
    end: window.end,
    slotWidth: window.slotWidth,
    labelWidth,
    zone: clock.zone,
    value: timeTicks,
  };
  const zoneName = zoneClock(model.timeZone).shortName(model.wallNow);
  const zoneWidth = measure(zoneName, theme.timeFont) + 2 * ZONE_LABEL_PAD;
  const { timeAxis } = layout;
  const timeZone: TimeZoneFrame = {
    zone: model.timeZone,
    name: zoneName,
    place:
      zoneName === '' || timeAxis.height <= 0 || zoneWidth > timeAxis.width / 2
        ? null
        : {
            x: timeAxis.x + timeAxis.width - zoneWidth,
            y: timeAxis.y,
            width: zoneWidth,
            height: timeAxis.height,
          },
    timestamp: (timeMs) => clock.timestamp(timeMs),
  };

  const panes: PaneFrame[] = layout.panes.map((pane, index) => ({
    instanceId: pane.entry.instanceId,
    name: pane.entry.name,
    rect: pane.rect,
    axis: pane.axis,
    collapsed: pane.entry.collapsed,
    maximized: split.maximized === pane.entry.instanceId,
    scale: paneScales[index] ?? null,
  }));
  const projection = createProjection({
    plot: layout.plot,
    window,
    times: timeIndex(bars),
    main: scale,
    panes: panes.map((pane) => ({ instanceId: pane.instanceId, scale: pane.scale })),
  });
  const frameFormat: FrameFormat = {
    price: (price) => formatPrice(format, price),
    tag: (price, pane) => {
      if (pane !== undefined) return formatStudyValue(price);
      return basis === null ? formatPrice(format, price) : tagLabel(basis, format, price);
    },
    time: (timeMs) => timeLabel(clock, timeMs),
  };

  const frame: FrameState = {
    size: model.size,
    now: model.now,
    wallNow: model.wallNow,
    countdown: model.countdown,
    plot: layout.plot,
    topInset: model.topInset,
    scale,
    priceAxis: layout.priceAxis,
    timeAxis: layout.timeAxis,
    timeTicks,
    timeZone,
    panes,
    window,
    projection,
    theme,
    format: frameFormat,
    text: model.text ?? CHART_TEXT_EN,
    market: model.market,
    chartType,
    style,
    candles,
    bars,
    pine: model.pine,
    overlays: model.overlays,
    drawings: model.drawings,
    cursor: model.cursor,
    pointer: model.pointer,
  };
  return { frame, layout, basis };
}
