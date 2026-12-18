// Ported from DegenView src/ui/chart/card/{frame,view}.rs (`FrameData`, `FrameLayout`, `View`)
// (GPL-3.0-only).
// Everything one frame is painted from, resolved once: the geometry, the scales and their ticks,
// the projection, the theme, and the data. A layer paints from it alone, so every painter is a
// function of (context, frame) and runs in a Node test.
import { marketKey } from '@md/core/market/instrument';
import type { MarketRef, Timeframe } from '@md/protocol/base';
import type { DrawingId, StoredDrawing, ToolId } from '@md/protocol/drawing';
import type { ChartStyle, ChartType, PineInstanceId, PriceScaleMode } from '@md/protocol/layout';
import { SETTINGS_DEFAULTS, type Settings } from '@md/protocol/settings';
import type { CursorMode } from './cursor.ts';
import type { Rect } from './geometry.ts';
import type { OverlaySeries, PineFrame } from './outputs.ts';
import type { BarWindow, PriceMap, Projection } from './projection.ts';
import type { ChartText } from './text.ts';
import type { FrameTheme } from './theme.ts';

/** A chart host's size in CSS pixels, and the device pixel ratio its canvases are backed at. */
export interface ChartSize {
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly dpr: number;
}

/**
 * The market and the timeframe a chart shows. Drawings show by timeframe and the time axis words
 * its labels by it; `title` names the market instead of its symbol (a DEX pair, an event).
 */
export interface ChartMarket {
  readonly market: MarketRef;
  readonly timeframe: Timeframe;
  readonly title?: string;
}

/**
 * Whether `a` and `b` are one market (by `marketKey`, as a provider names it) on one timeframe;
 * the title is not part of it.
 */
export function sameChartMarket(a: ChartMarket | null, b: ChartMarket | null): boolean {
  if (a === null || b === null) return a === b;
  return marketKey(a.market) === marketKey(b.market) && a.timeframe === b.timeframe;
}

/**
 * A labelled place on an axis: a price (price axis) or a bar index (time axis), and its text. The
 * grid lines stand on the same ticks, so a line never sits away from its label (chart-canvas.md,
 * Vertical / horizontal grid lines).
 */
export interface AxisTick {
  readonly value: number;
  readonly label: string;
}

/**
 * A pane's price scale (DegenView's `PriceScale`): its map, and what the axis says along it. In
 * Percent and Indexed to 100 the map is the Regular one; only the labels and tags read the change
 * from `reference` (price-scale.md, What each mode means).
 */
export interface PriceScaleFrame extends PriceMap {
  readonly mode: PriceScaleMode;
  /** The close of the first bar the plot shows; `null` without a finite, non-zero one. */
  readonly reference: number | null;
  /** Grid lines and labels, bottom to top; prices even in a relative mode. */
  readonly ticks: readonly AxisTick[];
}

/**
 * One script pane, under the time axis, in the order of the chart's scripts (chart-canvas.md,
 * Panes). Panes share the price chart's bar window and time axis.
 */
export interface PaneFrame {
  readonly instanceId: PineInstanceId;
  /** The script's name, on the pane's title strip. */
  readonly name: string;
  /** The whole pane; a collapsed one is its 24 px title strip. */
  readonly rect: Rect;
  /** Its price-axis column, right of `rect`. */
  readonly axis: Rect;
  readonly collapsed: boolean;
  /** It fills the chart; the price chart then draws only its time axis. */
  readonly maximized: boolean;
  /** Its own scale, autoscaled every frame; `null` while collapsed. */
  readonly scale: PriceScaleFrame | null;
}

/** How a frame writes numbers and times, so every painter's text agrees with the axes. */
export interface FrameFormat {
  /**
   * A real price as the chart writes it: the readout, the ruler, Fibonacci and position labels.
   * Never a percentage: these keep real prices in every mode (price-scale.md, Axis ticks and
   * labels).
   */
  price(price: number): string;
  /**
   * A tag on a price-axis column as the axis reads it: the last price, the crosshair's pill, a
   * drawing's price tag. On the price chart in Percent or Indexed to 100 this is the change from
   * the reference; on a script pane (`pane`) it is the pane's value.
   */
  tag(price: number, pane?: PineInstanceId): string;
  /**
   * A time as the time axis writes it, `MM-DD HH:MM` in the chart's time zone: a drawing's time
   * tag and label.
   */
  time(timeMs: number): string;
}

/**
 * The zone a frame writes its times in, and its short name in the time axis' corner (`EST`,
 * `GMT+5:30`), where a tap opens the list of zones. The candles stay as the exchange cut them.
 */
export interface TimeZoneFrame {
  /** `local` or an IANA name, as the app set it. */
  readonly zone: string;
  /** The zone's short name now. */
  readonly name: string;
  /** Where the name is drawn, at the time axis' right end; `null` with no room for it. */
  readonly place: Rect | null;
  /**
   * A moment in full, `YYYY-MM-DD HH:MM`, as the chart reads its bars' times (the zone's clock,
   * or UTC for bars of a day or longer): the crosshair's time tag, the values tooltip's title.
   */
  timestamp(timeMs: number): string;
}

/** Where a pointer is (DegenView's `navigation::Region`). */
export const POINTER_REGIONS = ['plot', 'price_axis', 'time_axis', 'pane', 'elsewhere'] as const;
export type PointerRegion = (typeof POINTER_REGIONS)[number];

/** The pointer over the chart, for the crosshair and the cursor. */
export interface FramePointer {
  readonly x: number;
  readonly y: number;
  readonly coarse: boolean;
  readonly region: PointerRegion;
  /** The pane under the pointer, when `region` is `pane`. */
  readonly pane?: PineInstanceId;
  /** A long press holds the values tooltip (chart-cursors.md, Values tooltip on long press). */
  readonly holding: boolean;
}

/**
 * How a drawing's anchors snap to the open, high, low or close of the nearest bar, as the app's
 * settings store it (`@md/protocol/settings`, DegenView's `MagnetMode`): `weak` only within 20 px
 * of a price, `strong` always.
 */
export type MagnetMode = Required<Settings>['magnet'];

/**
 * The tab's drawing preferences (DegenView's `DrawingPrefs`, the cursor aside, which the handle
 * takes on its own): the magnet; Keep drawing, which leaves the tool armed after a drawing; and the
 * values tooltip on long press. They are app settings, so they come from `Settings`.
 */
export type DrawingPrefs = Readonly<
  Pick<Required<Settings>, 'magnet' | 'keepDrawing' | 'valuesTooltip'>
>;

/** A tab's preferences before the user changes any: the settings' defaults. */
export const DRAWING_PREFS_DEFAULTS: DrawingPrefs = {
  magnet: SETTINGS_DEFAULTS.magnet,
  keepDrawing: SETTINGS_DEFAULTS.keepDrawing,
  valuesTooltip: SETTINGS_DEFAULTS.valuesTooltip,
};

/**
 * Zoom In: a mode of the tool rail, not a drawing tool. It is never stored, but it takes the place
 * of an armed tool, so arming either puts the other down (chart-navigation.md, Zoom In).
 */
export const ZOOM_IN = 'zoom_in';

/** What the tool rail can arm on a chart. */
export type ArmedTool = ToolId | typeof ZOOM_IN;

/** The drawings of the chart's market and what the drawing layer is doing with them. */
export interface DrawingsFrame {
  /**
   * The market's set, bottom first, rows a newer version wrote included: a command's index counts
   * them (`@md/protocol/drawing`). Only readable rows are drawn or picked.
   */
  readonly list: readonly StoredDrawing[];
  readonly selected: readonly DrawingId[];
  readonly hovered: DrawingId | null;
  readonly armed: ArmedTool | null;
  readonly prefs: DrawingPrefs;
}

/**
 * One frame. Rectangles are in CSS pixels from the host's top-left. Layout, top to bottom: the
 * price chart's plot with its price axis on the right, the time axis under it, then the script
 * panes. The header the app draws over the plot's top covers `topInset`: the price scale starts
 * below it, so bars clear it at rest and may be panned under it (agent-guides/charts.md, The header
 * over the plot).
 */
export interface FrameState {
  readonly size: ChartSize;
  /** The frame clock, in milliseconds: monotonic, the clock pointer events carry. */
  readonly now: number;
  /** The wall clock, in epoch milliseconds: what the countdown to the forming candle's close reads. */
  readonly wallNow: number;
  /** Whether the countdown shows under the last price, as the app set it. */
  readonly countdown: boolean;

  readonly plot: Rect;
  readonly topInset: number;
  /** The price chart's scale; `null` while a script pane is maximized, or with no bar in view. */
  readonly scale: PriceScaleFrame | null;
  /** The price chart's axis column, right of the plot. */
  readonly priceAxis: Rect;
  readonly timeAxis: Rect;
  readonly timeTicks: readonly AxisTick[];
  readonly timeZone: TimeZoneFrame;
  readonly panes: readonly PaneFrame[];
  readonly window: BarWindow;
  readonly projection: Projection;

  readonly theme: FrameTheme;
  readonly format: FrameFormat;
  /** Words painted on the canvas and canvas button tooltips; defaults to `CHART_TEXT_EN`. */
  readonly text?: ChartText;
  /** `null` until the app names the market. */
  readonly market: ChartMarket | null;
  readonly chartType: ChartType;
  /** As set: sparse, every absent field at `CHART_STYLE_DEFAULTS`. */
  readonly style: ChartStyle;

  /** The market's own bars, as the app set them (a bar block, oldest first). */
  readonly candles: Float64Array;
  /**
   * The bars the chart draws, which every index of the frame counts: the constructed bars of a
   * price-based type (whose forming bar closes at `UNCONFIRMED_CLOSE_TIME`), else `candles`.
   */
  readonly bars: Float64Array;
  /** The instances with an output, in `order`. */
  readonly pine: readonly PineFrame[];
  /** The compared markets, in visual order (later on top). */
  readonly overlays: readonly OverlaySeries[];
  readonly drawings: DrawingsFrame;
  readonly cursor: CursorMode;
  /** `null` while no pointer is over the chart. */
  readonly pointer: FramePointer | null;
}
