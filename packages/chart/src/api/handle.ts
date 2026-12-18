// The handle a view drives one chart through, and the signature of the factory that makes one.
// `createChart` itself is the engine's (K-01); everything here is types, so the view (W-02a), the
// engine and the drawing framework meet at this file.
//
// The handle holds no copy of the app's state. The app owns the chart's configuration, its bars
// and its drawings and hands each over when it changes; the chart answers with events. A drawing
// is never edited by the chart: what the user did to one is a `drawingCommands` batch the app
// applies (and undoes), then hands back with `setDrawings`.
import type { HorizontalViewport } from '@md/core/chart/viewport';
import type { DrawingCommandBatch, DrawingId, StoredDrawing } from '@md/protocol/drawing';
import type {
  CanvasSettings,
  ChartStyle,
  ChartType,
  CompareOverlay,
  OverlayId,
  PineInstanceId,
  PriceScaleMode,
  SavedViewport,
} from '@md/protocol/layout';
import type { CursorMode } from './cursor.ts';
import type { DrawingPort, TextEditRequest } from './drawing-port.ts';
import type { ArmedTool, ChartMarket, ChartSize, DrawingPrefs } from './frame.ts';
import type { ChartKeyEvent, PointerKind } from './input.ts';
import type {
  OverlayLegendEntry,
  OverlaySeries,
  PineOutputView,
  PinePlacement,
} from './outputs.ts';
import type { ChartText } from './text.ts';
import type { ChartPalette } from './theme.ts';

/** Why the viewport moved. */
export const VIEWPORT_CAUSES = ['user', 'data', 'api'] as const;
/**
 * - `user`: a gesture, a navigation button, a key, Zoom In: navigation to keep, and the only kind
 *   linked charts follow (agent-guides/charts.md, Navigation).
 * - `data`: bars arrived or were replaced, and the view kept its bars or followed the newest.
 * - `api`: the app set it (`setViewport`, `setMarket`, `scrollToTime`).
 */
export type ViewportCause = (typeof VIEWPORT_CAUSES)[number];

/** The viewport after a change, in the saved form (bars, not pixels). */
export interface ViewportChangedEvent {
  readonly viewport: SavedViewport;
  readonly cause: ViewportCause;
  /** The open times of the first and the last bar in view; `null` with no bar in view. */
  readonly visibleTimes: { readonly first: number; readonly last: number } | null;
}

/**
 * Where the crosshair is. The time follows the pointer freely between bars (it does not snap);
 * `barIndex` is the bar whose slot it is over, which may lie past either end of the data.
 */
export interface CrosshairPosition {
  /** The time at the pointer's slot position, interpolated (`Projection.timeAt`). */
  readonly time: number;
  /** A whole bar index into the bars the chart draws. */
  readonly barIndex: number;
  /** A real price on the price chart, or a pane's own value when `pane` is set. */
  readonly price: number;
  /** The script pane under the pointer; `null` on the price chart. */
  readonly pane: PineInstanceId | null;
}

/** The crosshair moved; `position` is `null` once the pointer has left the chart. */
export interface CrosshairMovedEvent {
  readonly position: CrosshairPosition | null;
}

/**
 * The view came within two screens of the oldest bar held, or the first bars arrived
 * (chart-navigation.md, Older history). The app decides whether a page is due, and answers with
 * `prependBars`; the chart asks again on the next move while it stays near.
 */
export interface OlderHistoryNeededEvent {
  /** The open time of the oldest bar held. */
  readonly oldestTime: number;
}

/** What a right-click or a long touch landed on (DegenView's `context::Target`, plus drawings). */
export type ChartTarget =
  | { readonly kind: 'drawing'; readonly id: DrawingId }
  | { readonly kind: 'plot' }
  | { readonly kind: 'price_axis' }
  | { readonly kind: 'time_axis' }
  | { readonly kind: 'pane'; readonly instanceId: PineInstanceId };

/**
 * A context menu is asked for (DegenView's `ChartContext`): taken once at the press and never
 * recomputed from where the pointer goes next. A drawing under the press is the target before the
 * chart is (agent-guides/charts.md, Context menus).
 */
export interface ContextMenuEvent {
  /** Where to open it, in CSS pixels from the host's top-left. */
  readonly x: number;
  readonly y: number;
  readonly pointerType: PointerKind;
  readonly target: ChartTarget;
  /** The time under the press, over the plot, a pane or the time axis; else `null`. */
  readonly time: number | null;
  /** The real price under the press, over the price chart's plot or axis; else `null`. */
  readonly price: number | null;
}

/** A pane button was pressed (DegenView's `PaneAction`, maximize aside: that one is view state). */
export const PANE_ACTIONS = ['move_up', 'move_down', 'toggle_collapse', 'remove'] as const;
export type PaneAction = (typeof PANE_ACTIONS)[number];

/** A script pane's button, for the app to apply to the chart's `pineInstances`. */
export interface PaneActionEvent {
  readonly instanceId: PineInstanceId;
  readonly action: PaneAction;
}

/** The armed tool went down by itself: a drawing finished with Keep drawing off, or a zoom. */
export interface ToolFinishedEvent {
  readonly tool: ArmedTool;
}

/**
 * The bars the chart draws changed: set, spliced, prepended, rebuilt for another chart type, or
 * dropped with the market. Sent after the view has taken them in (a `viewportChanged` with cause
 * `data` comes first when the view moved).
 */
export interface BarsChangedEvent {
  /** How many bars the chart draws now. */
  readonly count: number;
  /**
   * The first of them that changed: the bars before it are as they were (0 for new bars or a page
   * in front; `count` when none did). A live tick changes the forming bar, and on a price-based
   * type the bars that bar built.
   */
  readonly from: number;
}

/** The events of one chart, by name. */
export interface ChartEvents {
  viewportChanged: ViewportChangedEvent;
  crosshairMoved: CrosshairMovedEvent;
  barsChanged: BarsChangedEvent;
  /** One user action on the drawings: one undo step, for the app to apply. */
  drawingCommands: DrawingCommandBatch;
  olderHistoryNeeded: OlderHistoryNeededEvent;
  contextMenu: ContextMenuEvent;
  toolFinished: ToolFinishedEvent;
  drawingHovered: { readonly id: DrawingId | null };
  /** The selection changed, by the user or by `selectDrawings`. */
  drawingsSelected: { readonly ids: readonly DrawingId[] };
  /** A drawing's text is to be typed where it sits (`TextEditRequest`). */
  textEditRequested: TextEditRequest;
  /** A double-click or Enter on a drawing: open its properties. */
  drawingPropertiesRequested: { readonly id: DrawingId };
  paneAction: PaneActionEvent;
  /**
   * The legend's place at the plot's top changed: it ends `bottom` CSS pixels from the host's top
   * (0: no legend), and the app's header over the plot goes under it (`ChartEngine.legendBottom`).
   */
  legendChanged: { readonly bottom: number };
}

export type ChartEventName = keyof ChartEvents;
export type ChartListener<Name extends ChartEventName> = (event: ChartEvents[Name]) => void;

/** Where `scrollToTime` took the view. */
export type ScrollResult = 'scrolled' | 'before_history' | 'no_bars';

/**
 * One compared market's bars, driven with the very calls the chart's own bars take, so the app's
 * series feed (W-02a's `SeriesFeed`) drives an overlay unchanged:
 *
 * - `setMarket`: the market and timeframe these bars are of; a different one drops them;
 * - `setBars`, `spliceBars`, `prependBars`: as the chart's own, on its timeframe;
 * - `on('olderHistoryNeeded')`: the overlay begins after the oldest candle the chart holds, so an
 *   older page of it is wanted (`OverlayHub`'s rule). Asked again after each change of either's
 *   bars and on every move of the view while it still does. It is the only event it sends.
 *
 * Bars may be handed over before or after the overlay is listed; `setOverlayList` drops the bars of
 * an overlay it no longer names.
 */
export type OverlayBars = Pick<
  ChartHandle,
  'setMarket' | 'setBars' | 'spliceBars' | 'prependBars' | 'on'
>;

/** What linked charts read of one chart (`@md/chart/sync`'s `ChartLinks`). */
export interface LinkState {
  /** The bars the chart draws, oldest first: the time axis it is linked by. */
  readonly bars: Float64Array;
  /** Where it looks across them, exactly (a saved viewport rounds the zoom to 2000 bars). */
  readonly horizontal: HorizontalViewport;
  /** A gesture is moving it: a linked chart's move must not take it from under the hand. */
  readonly navigating: boolean;
}

/**
 * One chart. Every setter takes effect on the next frame (the chart paints on an animation frame,
 * and only the canvases a change touches), so several calls in a row cost one paint. Bar blocks
 * are `BAR_STRIDE` doubles a bar, oldest first (`@md/protocol/base`); the chart copies nothing it
 * is given and the caller must not write to a block after handing it over.
 */
export interface ChartHandle {
  // Data.

  /**
   * The chart's market and timeframe; `null` before the app knows them. A change drops the bars,
   * the overlays' bars, the gesture in progress and the zoom history, and puts the view back to
   * `VIEWPORT_DEFAULTS`, at the bar count the chart opens with (a restored chart calls
   * `setViewport` after).
   */
  setMarket(market: ChartMarket | null): void;
  /** Replaces every bar (a first load, a refresh). The view keeps its offset from the newest. */
  setBars(block: Float64Array): void;
  /**
   * Replaces the bars from index `from` on with `block`: a live update of the forming bar, a new
   * bar after it, or both. `from` is at most the number of bars held. A new bar while the newest is
   * in view slides the chart one slot; while it is out of view the same bars stay on screen
   * (chart-navigation.md, One viewport).
   */
  spliceBars(from: number, block: Float64Array): void;
  /** Puts an older page in front of the bars held. The view does not move. */
  prependBars(block: Float64Array): void;

  // Looks.

  setChartType(type: ChartType): void;
  /** Sparse: every absent field at `CHART_STYLE_DEFAULTS`. */
  setStyle(style: ChartStyle): void;
  /** Sparse: every absent field at `CANVAS_DEFAULTS`, an absent colour following the palette. */
  setCanvas(canvas: CanvasSettings): void;
  setScaleMode(mode: PriceScaleMode): void;
  /** The app theme's colours; handed over again on every light and dark switch. */
  setPalette(palette: ChartPalette): void;
  /** The words the chart paints on its canvases; handed over again on every language switch. */
  setText(text: ChartText): void;
  /** What the app's header covers of the plot's top, in CSS pixels (agent-guides/charts.md). */
  setTopInset(inset: number): void;
  /**
   * The zone the chart writes its times in: `local` (the device's) or an IANA name; UTC until it
   * is set. The time axis puts its ticks on that zone's round times; the bars do not move.
   */
  setTimeZone(zone: string): void;
  /**
   * Whether the countdown to the forming candle's close shows under the last price: the setting,
   * while the market's live data flows. Off until it is set.
   */
  setBarCountdown(shown: boolean): void;

  // Outputs.

  /**
   * Shows a Pine instance's outputs: a view the output store keeps current and where they go.
   * Called again when the placement changes.
   */
  setPine(instanceId: PineInstanceId, view: PineOutputView, placement: PinePlacement): void;
  removePine(instanceId: PineInstanceId): void;
  /**
   * An output view's `revision` moved: the chart repaints what reads the outputs that changed on
   * the next frame. The chart asks for no frame to look for changes itself, so a chart whose
   * outputs stay as they are stays idle.
   */
  pineChanged(): void;
  /**
   * The compared markets in visual order, each with its bars (`null` until they arrive): the
   * whole list and every overlay's bars at once. `setOverlayList` and `overlayBars` do the same in
   * parts.
   */
  setOverlays(overlays: readonly OverlaySeries[]): void;
  /**
   * The compared markets in visual order (later on top), as the chart's `overlays` lists them,
   * hidden ones and the chart's own market included: each keeps its place and is not drawn. The
   * bars held for an overlay stay; those of one no longer listed, or whose market changed, go.
   */
  setOverlayList(overlays: readonly CompareOverlay[]): void;
  /** One compared market's bars, live updates and older pages (`OverlayBars`). */
  overlayBars(id: OverlayId): OverlayBars;
  /** Every listed overlay, in order, with why it is or is not drawn now. */
  overlayLegend(): readonly OverlayLegendEntry[];

  // Drawings.

  /** The market's set, bottom first, rows a newer version wrote included. */
  setDrawings(drawings: readonly StoredDrawing[]): void;
  /** Selects these drawings (an Object tree pick, Select all); ids not in the set are left out. */
  selectDrawings(ids: readonly DrawingId[]): void;
  /** Arms a drawing tool or Zoom In; `null` puts it down. Arming drops a draft in progress. */
  armTool(tool: ArmedTool | null): void;
  setCursor(mode: CursorMode): void;
  setDrawingPrefs(prefs: DrawingPrefs): void;

  // View.

  /**
   * Where the chart is looking, in bars: what a saved chart restores. The bar count the chart
   * opened with is left out (nobody chose it: it is as many of the newest bars as fit the plot at
   * a floor on a bar's width, the default count at most); a count the person zoomed to is in it.
   */
  getViewport(): SavedViewport;
  /** Looks where `viewport` says; one without a bar count keeps the count the chart opens with. */
  setViewport(viewport: SavedViewport): void;
  /**
   * Puts the bar holding `time` in the middle of the view (chart-navigation.md, Scrolling to a
   * bar): a time past the newest bar goes to the newest, one before the oldest held goes to the
   * oldest and says so.
   */
  scrollToTime(time: number): ScrollResult;
  /** Newest bars at the count the chart opens with, autoscaled (the Reset button). */
  resetView(): void;
  /**
   * Draws another chart's crosshair column at `time` (the tab's crosshair is shared by time,
   * chart-sync.md, The crosshair); `null` takes it away. A price-based chart draws none.
   */
  showLinkedCrosshair(time: number | null): void;
  /**
   * What linked charts read of this one; `null` while it takes no part: a price-based type, whose
   * slots are price moves, not time (chart-sync.md, Which charts take part).
   */
  linkState(): LinkState | null;
  /**
   * Moves the view across the bars to where a linked chart's navigation put this one. The price
   * scale is never touched. It is the app's move (`viewportChanged` with cause `api`), so it is
   * never followed in turn. A price-based chart stays where it is.
   */
  followLink(horizontal: HorizontalViewport): void;
  /** The host's new size. The canvases are resized and painted at once, not on the next frame. */
  resize(size: ChartSize): void;
  /**
   * Paints a clean snapshot of the chart's current frame onto a new canvas at `pixelRatio` (the
   * chart's current ratio when omitted): every scene layer in its paint order, without the
   * crosshair, hover or selection marks, leaving the live canvases untouched.
   */
  paintImage(pixelRatio?: number): HTMLCanvasElement | OffscreenCanvas;

  // Input and lifetime.

  /**
   * A key the app hands the focused chart: Escape, Enter, Backspace, Delete. Returns whether the
   * chart spent it (a drag cancelled, a draft dropped, a drawing deleted), so nothing else answers.
   */
  key(event: ChartKeyEvent): boolean;
  /** Listens to one event; the function returned stops listening. */
  on<Name extends ChartEventName>(name: Name, listener: ChartListener<Name>): () => void;
  /** Removes the canvases and every listener. The handle must not be used after. */
  destroy(): void;
}

/** What a chart is made with. Everything else is set through the handle before the first frame. */
export interface ChartOptions {
  readonly palette: ChartPalette;
  /** Words the chart paints on its canvases. Default `CHART_TEXT_EN`. */
  readonly text?: ChartText;
  /** The drawing framework; without one the chart shows no drawings and takes no drawing input. */
  readonly drawings?: DrawingPort;
  /** The frame clock in milliseconds, monotonic. Default `performance.now`. */
  readonly now?: () => number;
  /**
   * The wall clock in epoch milliseconds: whether the newest candle still forms, and how long it
   * has left. Default `Date.now`.
   */
  readonly wallClock?: () => number;
  /**
   * Only looked at: a crosshair under a mouse or a pen hovering or a finger held still, and no
   * input that changes the chart (a room's viewer, whose charts follow the owner's). Default false.
   */
  readonly look?: boolean;
}

/**
 * Makes a chart inside `host`, which it fills: two stacked canvases sized to the host's CSS box at
 * `window.devicePixelRatio`, and the host's pointer, wheel and touch input. The engine's
 * implementation is `@md/chart/engine`'s `createChart`.
 */
export type CreateChart = (host: HTMLElement, options: ChartOptions) => ChartHandle;
