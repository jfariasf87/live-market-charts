// Ported from DegenView src/ui/chart/card/mod.rs (`set_chart_type`'s reset, `near_oldest`),
// src/ui/chart/card/bar_marker.rs (`scroll_to_time`) and src/ui/chart/card/view.rs (`reset_view`)
// (GPL-3.0-only).
// The chart engine without a DOM: the state a chart's handle sets, the frame built from it, the
// layers painted from that frame, and the events it sends. `createChart` (`./dom.ts`) puts it on a
// page with two canvases, the animation frame and the host's size; tests drive it as it is, with
// recording contexts. Gestures (K-03), the crosshair (K-04) and the outputs' painters plug in
// through `addLayer`, `addContributor`, `attachInput`, `setPointer` and `moveViewport`. Compared
// markets' bars (K-08) are held here, each in a store of its own fed like the chart's.
import { type ResolvedCanvas, resolveCanvas, visibleWindow } from '@md/core/chart/canvas';
import { isSyntheticChartType, priceSourceValue } from '@md/core/chart/kind';
import { ConstructedBars } from '@md/core/chart/synthetic';
import {
  type ChartViewport,
  clampHorizontal,
  DEFAULT_VIEWPORT,
  type HorizontalViewport,
  offsetLimits,
  restoreViewport,
  savedViewport,
  showsNewest,
} from '@md/core/chart/viewport';
import { marketKey } from '@md/core/market/instrument';
import { BAR_STRIDE } from '@md/protocol/base';
import type { DrawingId, StoredDrawing } from '@md/protocol/drawing';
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
import {
  type ArmedTool,
  BAR_OFFSET,
  barAt,
  barCount,
  CHART_TEXT_EN,
  type ChartEventName,
  type ChartEvents,
  type ChartHandle,
  type ChartKeyEvent,
  type ChartListener,
  type ChartMarket,
  type ChartPalette,
  type ChartSize,
  type ChartText,
  type Ctx2D,
  type CursorMode,
  DEFAULT_CURSOR,
  DRAWING_PREFS_DEFAULTS,
  type DrawingPort,
  type DrawingPrefs,
  type DrawingsFrame,
  FRAME_PARTS,
  type FramePart,
  type FramePointer,
  type FrameState,
  type Layer,
  type LayerCanvas,
  LayerStack,
  type LinkState,
  type OverlayBars,
  type OverlayLegendEntry,
  type OverlaySeries,
  type PineFrame,
  type PineOutputView,
  type PinePlacement,
  type ScrollResult,
  sameChartMarket,
  type ViewportCause,
} from '../api/index.ts';
import { HitRegistry } from '../hit/index.ts';
import type { ChartLayout } from '../layout/index.ts';
import { overlayFrameOf } from '../overlay/resolve.ts';
import { barCountdown } from '../render/countdown.ts';
import { ENGINE_LAYERS } from '../render/index.ts';
import {
  type BuiltFrame,
  buildFrame,
  type FrameCache,
  reservedSlots,
  type ScaleContributor,
  type TextMeasure,
} from './frame.ts';
import { openingBars } from './opening.ts';

/** What the engine is made with. */
export interface EngineOptions {
  readonly palette: ChartPalette;
  readonly text?: ChartText;
  readonly size: ChartSize;
  /** How wide a text is in a CSS font: the canvas measures it, a test's fixed advance does. */
  readonly measure: TextMeasure;
  /** Asks the host for an animation frame, in which it calls `paint`: something changed. */
  readonly requestFrame?: () => void;
  /** The frame clock, monotonic, in milliseconds. */
  readonly now?: () => number;
  /** The wall clock in epoch milliseconds: whether the newest candle is still forming. */
  readonly wallClock?: () => number;
  readonly drawings?: DrawingPort;
  /** After `resize`: the host resizes its canvases and paints them at once. */
  readonly onResize?: (size: ChartSize) => void;
  /** After `destroy`: the host takes its canvases down. */
  readonly onDestroy?: () => void;
  /** Makes a canvas for `paintImage`; defaults to the document's or `OffscreenCanvas`. */
  readonly createCanvas?: (width: number, height: number) => HTMLCanvasElement | OffscreenCanvas;
  /**
   * The narrowest slot the chart opens with, in CSS pixels: on a plot too narrow for the default
   * bar count at that width it opens with fewer (`openingBars`). The app's charts set it
   * (`OPENING_SLOT_PX`, in `createChart`); without it a chart opens with the default count at any
   * width, as DegenView's does.
   */
  readonly openingSlot?: number;
}

/**
 * The chart's input module as the engine calls it (K-03's `Interaction`): the keys the app hands
 * over, and what the engine does under a gesture in progress.
 */
export interface EngineInput {
  /** A key the app handed the chart; returns whether it was spent. */
  key(event: ChartKeyEvent): boolean;
  /**
   * The market changed, the series was swapped for a price-based one or back, the tool changed, or
   * the chart is going: the gesture in progress is dropped where it is.
   */
  abandon(): void;
  /**
   * `bars` arrived past the newest bar while it was out of view, and the offset grew by them: a
   * drag measuring from its press counts them too, or the chart would jump back.
   */
  arrived(bars: number): void;
  /** A drag or a pinch is moving the view: a linked chart's move waits for it to end. */
  navigating?(): boolean;
}

/** How many screens from the oldest bar held the view counts as near it (`NEAR_OLDEST_SCREENS`). */
const NEAR_OLDEST_SCREENS = 2;
/**
 * The parts of a frame a change can touch without moving its geometry: the cached frame is patched
 * with them instead of being built again, so a pointer move never rescans the bars.
 */
const PATCHED_PARTS: ReadonlySet<FramePart> = new Set(['pointer', 'tool', 'drawings', 'clock']);
/** The most measured texts the engine remembers before it starts over. */
const MEASURE_CACHE_LIMIT = 4096;

const EMPTY = new Float64Array(0);

/**
 * The market's bars. A block the app hands over is held as it is; the first live update copies it
 * once into a buffer with room to grow, so a forming bar or a new one is then written in place
 * instead of copying the history on every tick.
 */
class BarStore {
  #buffer: Float64Array = EMPTY;
  #count = 0;
  /** The buffer is the store's own: a block handed over stays the caller's, never written to. */
  #owned = false;
  /**
   * The last view handed out, until the bars change: one object for the same bars, which the
   * caches of painters and compared markets key on.
   */
  #view: Float64Array | null = null;

  get count(): number {
    return this.#count;
  }

  /** The bars held, oldest first: a view of the buffer, no copy. */
  view(): Float64Array {
    this.#view ??= this.#buffer.subarray(0, this.#count * BAR_STRIDE);
    return this.#view;
  }

  replace(block: Float64Array): void {
    this.#buffer = block;
    this.#count = barCount(block);
    this.#owned = false;
    this.#view = null;
  }

  splice(from: number, block: Float64Array): void {
    this.#view = null;
    const start = Math.min(Math.max(Math.floor(from), 0), this.#count);
    const added = barCount(block);
    const count = start + added;
    if (!this.#owned || count * BAR_STRIDE > this.#buffer.length) {
      const capacity = Math.max(count, Math.ceil(this.#count * 1.5), 64) * BAR_STRIDE;
      const grown = new Float64Array(capacity);
      grown.set(this.#buffer.subarray(0, start * BAR_STRIDE));
      this.#buffer = grown;
      this.#owned = true;
    }
    this.#buffer.set(block.subarray(0, added * BAR_STRIDE), start * BAR_STRIDE);
    this.#count = count;
  }

  prepend(block: Float64Array): void {
    const added = barCount(block);
    if (added === 0) return;
    const grown = new Float64Array((added + this.#count) * BAR_STRIDE);
    grown.set(block.subarray(0, added * BAR_STRIDE));
    grown.set(this.view(), added * BAR_STRIDE);
    this.#buffer = grown;
    this.#count += added;
    this.#owned = true;
    this.#view = null;
  }

  clear(): void {
    this.replace(EMPTY);
  }
}

type Listener = (event: never) => void;

/** One compared market's bars, as its `OverlayBars` feed them. */
interface HeldOverlay {
  readonly store: BarStore;
  /** Bars were handed over, possibly none; until then the overlay is waiting for them. */
  held: boolean;
  /** The market and timeframe the feed said they are of (`OverlayBars.setMarket`). */
  feed: ChartMarket | null;
}

/**
 * The newest price `source` reads off `block`'s bars (`overlay_last_price`): any finite one, zero
 * too, as the line draws it (`align`). DegenView skipped to the newest positive one, so a market
 * that fell to zero went on showing the price it had before.
 */
function lastValue(block: Float64Array | null, overlay: CompareOverlay): number | null {
  if (block === null) return null;
  for (let index = barCount(block) - 1; index >= 0; index -= 1) {
    const candle = barAt(block, index);
    const value = candle === null ? Number.NaN : priceSourceValue(overlay.source, candle);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function validPixelRatio(pixelRatio: number | undefined, fallback: number): number {
  if (pixelRatio !== undefined && Number.isFinite(pixelRatio) && pixelRatio > 0) {
    return pixelRatio;
  }
  return Number.isFinite(fallback) && fallback > 0 ? fallback : 1;
}

function defaultCreateCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof globalThis.document?.createElement === 'function') {
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  throw new Error('This environment provides no canvas for chart image export.');
}

function canvas2DContext(
  canvas: HTMLCanvasElement | OffscreenCanvas,
): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D {
  const ctx = 'tagName' in canvas ? canvas.getContext('2d') : canvas.getContext('2d');
  if (ctx === null) throw new Error('This browser gives the chart no 2D canvas.');
  return ctx;
}

/** One chart's engine: the `ChartHandle`, plus the seams the chart's own modules plug into. */
export class ChartEngine implements ChartHandle {
  /** The chart's layers, its own and those added. */
  readonly layers = new LayerStack();
  /** The targets the layers drew (buttons, tooltips), for the gestures to find under a point. */
  readonly hits = new HitRegistry();

  readonly #options: EngineOptions;
  readonly #now: () => number;
  readonly #wallClock: () => number;
  readonly #measured = new Map<string, number>();
  readonly #listeners = new Map<ChartEventName, Set<Listener>>();
  readonly #pine = new Map<PineInstanceId, PineFrame>();
  readonly #revisions = new Map<PineInstanceId, number>();
  readonly #candles = new BarStore();
  /** A price-based type's bars, kept between ticks so a tick builds the tail alone (R14). */
  readonly #constructed = new ConstructedBars();
  /** The first drawn bar the last change of the bars changed. */
  #barsFrom = 0;
  #contributors: ScaleContributor[] = [];
  #input: EngineInput | null = null;

  #size: ChartSize;
  #palette: ChartPalette;
  #text: ChartText;
  #topInset = 0;
  /** Where the legend's place ends, as the crosshair's legend last said: 0 for none. */
  #legendBottom = 0;
  /** The zone times are written in; UTC until the app names one. */
  #timeZone = 'UTC';
  #countdown = false;
  /** The countdown's text as last painted, to repaint it only when it changes. */
  #countdownText: string | null = null;
  #canvas: ResolvedCanvas = resolveCanvas(undefined);
  #market: ChartMarket | null = null;
  #chartType: ChartType = 'candles';
  #style: ChartStyle = {};
  #scaleMode: PriceScaleMode = 'regular';
  #bars: Float64Array = EMPTY;
  #viewport: ChartViewport = DEFAULT_VIEWPORT;
  /**
   * Nobody chose how many bars the view shows: it is the count the chart opens with for its plot's
   * width (`openingBars`), fitted again when the plot's width is known or changes, and left out of
   * what the chart saves. A zoom or a saved count ends it; a new market or Reset starts it again.
   */
  #opening = true;
  /**
   * The offset from the newest bar a saved place (`setViewport`) asked for that the bars held do
   * not reach yet; `null` when none waits.
   */
  #pendingOffset: number | null = null;
  /** The compared markets as the app listed them, in visual order. */
  #overlayList: readonly CompareOverlay[] = [];
  /** Each compared market's bars, by id: listed or about to be. */
  readonly #overlayBars = new Map<OverlayId, HeldOverlay>();
  readonly #overlayHandles = new Map<OverlayId, OverlayBars>();
  readonly #overlayListeners = new Map<OverlayId, Set<Listener>>();
  /** The list with each one's bars, as frames show it: one array until either changes. */
  #overlays: readonly OverlaySeries[] = [];
  #drawings: DrawingsFrame = {
    list: [],
    selected: [],
    hovered: null,
    armed: null,
    prefs: DRAWING_PREFS_DEFAULTS,
  };
  #cursor: CursorMode = DEFAULT_CURSOR;
  #pointer: FramePointer | null = null;
  #maximizedPane: PineInstanceId | null = null;
  #linkedCrosshair: number | null = null;
  #built: BuiltFrame | null = null;
  /** The cached frame's pointer, cursor or drawings are out of date. */
  #stale = false;
  readonly #cache: FrameCache = {};
  #candlesView: Float64Array = EMPTY;
  #lastViewport: string | null = null;
  #destroyed = false;

  constructor(options: EngineOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => performance.now());
    this.#wallClock = options.wallClock ?? (() => Date.now());
    this.#size = options.size;
    this.#palette = options.palette;
    this.#text = options.text ?? CHART_TEXT_EN;
    for (const layer of ENGINE_LAYERS) this.layers.add(layer);
    for (const layer of options.drawings?.layers ?? []) this.layers.add(layer);
  }

  // MARK: Frames and painting

  /** The frame the chart shows now, built from its state if anything changed since the last. */
  frame(): FrameState {
    return this.#build().frame;
  }

  /** Where the frame's parts are, for what places itself against them (gestures, buttons). */
  layout(): ChartLayout {
    return this.#build().layout;
  }

  /** Whether a canvas waits to be painted. */
  needsFrame(): boolean {
    return this.layers.needsFrame();
  }

  /**
   * Paints every canvas that waits, each `contexts` entry already scaled by the device pixel ratio,
   * and returns the canvases painted.
   */
  paint(contexts: Readonly<Record<LayerCanvas, Ctx2D>>): LayerCanvas[] {
    const { frame } = this.#build();
    const wallNow = this.#wallClock();
    this.#countdownText = this.#barCountdown()?.text ?? null;
    return this.layers.paint({ ...frame, now: this.#now(), wallNow }, contexts);
  }

  /**
   * Paints a clean snapshot of the chart's current frame into `ctx` (already scaled by
   * `pixelRatio`, defaulting to the chart's current ratio): every scene layer in its paint order,
   * without the crosshair, hover or selection marks, leaving the live canvases and their dirty
   * state untouched.
   */
  paintImageTo(ctx: Ctx2D, pixelRatio?: number): void {
    const { frame } = this.#build();
    const dpr = validPixelRatio(pixelRatio, frame.size.dpr);
    const snapshot: FrameState = {
      ...frame,
      size: {
        cssWidth: frame.size.cssWidth,
        cssHeight: frame.size.cssHeight,
        dpr,
      },
      now: this.#now(),
      wallNow: this.#wallClock(),
      pointer: null,
      drawings: {
        ...frame.drawings,
        selected: [],
        hovered: null,
        armed: null,
      },
    };
    ctx.clearRect(0, 0, snapshot.size.cssWidth, snapshot.size.cssHeight);
    for (const layer of this.layers.layersOf('scene')) layer.paint(ctx, snapshot);
  }

  paintImage(pixelRatio?: number): HTMLCanvasElement | OffscreenCanvas {
    const { frame } = this.#build();
    const dpr = validPixelRatio(pixelRatio, frame.size.dpr);
    const width = Math.max(Math.round(frame.size.cssWidth * dpr), 1);
    const height = Math.max(Math.round(frame.size.cssHeight * dpr), 1);
    const make = this.#options.createCanvas ?? defaultCreateCanvas;
    const canvas = make(width, height);
    const ctx = canvas2DContext(canvas);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.paintImageTo(ctx satisfies Ctx2D, dpr);
    return canvas;
  }

  /**
   * Repaints the instances whose output moved since the last look (the output store updates a view
   * in place and moves its `revision`). Returns whether one did.
   */
  checkPine(): boolean {
    let moved = false;
    for (const [instanceId, instance] of this.#pine) {
      if (this.#revisions.get(instanceId) !== instance.output.revision) {
        this.#revisions.set(instanceId, instance.output.revision);
        moved = true;
      }
    }
    if (moved) this.#changed(['pine', 'layout', 'view']);
    return moved;
  }

  // MARK: Seams for the chart's own modules

  /** Adds a layer to the chart; it is painted from the next frame. */
  addLayer(layer: Layer): void {
    this.layers.add(layer);
    this.#options.requestFrame?.();
  }

  removeLayer(id: string): void {
    this.layers.remove(id);
    this.#options.requestFrame?.();
  }

  /** Gives a part of the chart a say in its scales; the function returned takes it back. */
  addContributor(contributor: ScaleContributor): () => void {
    this.#contributors = [...this.#contributors, contributor];
    this.#changed(['layout', 'view']);
    return () => {
      this.#contributors = this.#contributors.filter((held) => held !== contributor);
      this.#changed(['layout', 'view']);
    };
  }

  /**
   * Hands the chart's input to `input`: keys go to it, and it hears what the engine does under a
   * gesture. The function returned takes it back.
   */
  attachInput(input: EngineInput): () => void {
    this.#input = input;
    return () => {
      if (this.#input === input) this.#input = null;
    };
  }

  /** The drawing framework the chart was made with, for the input module to route to. */
  get drawingPort(): DrawingPort | undefined {
    return this.#options.drawings;
  }

  /** A module's own state changed (a button's hover, a rectangle): repaints what reads `parts`. */
  repaint(parts: readonly FramePart[]): void {
    this.#changed(parts);
  }

  /** The drawing under the pointer, as the drawing layer says; tells listeners when it changes. */
  setHoveredDrawing(id: DrawingId | null): void {
    if (this.#drawings.hovered === id) return;
    this.#drawings = { ...this.#drawings, hovered: id };
    this.#changed(['drawings']);
    this.#emit('drawingHovered', { id });
  }

  /** The pointer over the chart, as the gestures place it; `null` once it left. */
  setPointer(pointer: FramePointer | null): void {
    this.#pointer = pointer;
    this.#changed(['pointer']);
  }

  /** Where the chart looks now. */
  get viewport(): ChartViewport {
    return this.#viewport;
  }

  /**
   * Moves the view (a gesture, a navigation button), kept within the data and its limits. A saved
   * place still waiting for older bars (`setViewport`) is given up: this move is where to look.
   */
  moveViewport(viewport: ChartViewport, cause: ViewportCause): void {
    this.#pendingOffset = null;
    // Another bar count is a count somebody chose: a zoom, a linked chart's.
    this.#opening &&= viewport.horizontal.visible === this.#viewport.horizontal.visible;
    this.#viewport = {
      horizontal: clampHorizontal(viewport.horizontal, barCount(this.#bars)),
      vertical: viewport.vertical,
    };
    this.#changed(['view']);
    this.#viewportMoved(cause);
  }

  /** Fills the chart with one pane's contents, or gives the price chart back with `null`. */
  setMaximizedPane(instanceId: PineInstanceId | null): void {
    this.#maximizedPane = instanceId;
    this.#changed(['layout', 'view']);
  }

  /** The time another chart's crosshair is at, for the crosshair layer; `null` for none. */
  get linkedCrosshairTime(): number | null {
    return this.#linkedCrosshair;
  }

  /**
   * Where the legend's place at the plot's top ends, in CSS pixels from the host's top: the app's
   * header over the plot goes under it. 0 on a chart without a legend, or with it turned off.
   */
  get legendBottom(): number {
    return this.#legendBottom;
  }

  /** For the crosshair's legend: where its place ends now; `legendChanged` says so on a change. */
  setLegendBottom(bottom: number): void {
    const next = Number.isFinite(bottom) ? Math.max(Math.ceil(bottom), 0) : 0;
    if (next === this.#legendBottom) return;
    this.#legendBottom = next;
    this.#emit('legendChanged', { bottom: next });
  }

  // MARK: Data

  setMarket(market: ChartMarket | null): void {
    if (sameChartMarket(this.#market, market)) {
      if (market?.title !== this.#market?.title) {
        this.#market = market;
        this.#changed(['look']);
      }
      return;
    }
    this.#market = market;
    this.#candles.clear();
    this.#rebuildBars(0);
    // The compared markets' bars were fetched for the market that is going.
    for (const held of this.#overlayBars.values()) {
      held.store.clear();
      held.held = false;
    }
    this.#refreshOverlays();
    this.#viewport = DEFAULT_VIEWPORT;
    this.#opening = true;
    this.#pendingOffset = null;
    this.#options.drawings?.abandon();
    this.#input?.abandon();
    this.#changed([...FRAME_PARTS]);
    this.#fitOpening();
    this.#viewportMoved('api');
    this.#barsChanged();
  }

  setBars(block: Float64Array): void {
    const first = this.#candles.count === 0;
    this.#candles.replace(block);
    this.#rebuildBars(0);
    this.#viewport = {
      ...this.#viewport,
      horizontal: clampHorizontal(this.#viewport.horizontal, barCount(this.#bars)),
    };
    this.#resumeSavedPlace();
    this.#changed(['bars', 'view', 'layout']);
    // The price axis is as wide as its labels: with bars, the plot's width is known.
    this.#fitOpening();
    this.#viewportMoved('data', first && this.#candles.count > 0);
    this.#barsChanged();
  }

  spliceBars(from: number, block: Float64Array): void {
    const before = barCount(this.#bars);
    // Read before the bars change: the newest bar in view slides with the data.
    const followed = showsNewest(this.#viewport.horizontal, this.#reserved());
    this.#candles.splice(from, block);
    this.#rebuildBars(from);
    const added = barCount(this.#bars) - before;
    let { horizontal } = this.#viewport;
    // Out of view, new bars must not move the bars on screen: the offset from the newest grows.
    if (added > 0 && !followed) {
      horizontal = { ...horizontal, rightOffset: horizontal.rightOffset + added };
      // The saved place waiting for older bars is as many further from the newest.
      if (this.#pendingOffset !== null) this.#pendingOffset += added;
      this.#input?.arrived(added);
    }
    this.#viewport = {
      ...this.#viewport,
      horizontal: clampHorizontal(horizontal, barCount(this.#bars)),
    };
    this.#changed(['bars', 'view', 'layout']);
    this.#viewportMoved('data');
    this.#barsChanged();
  }

  prependBars(block: Float64Array): void {
    this.#candles.prepend(block);
    this.#rebuildBars(0);
    this.#resumeSavedPlace();
    this.#changed(['bars', 'view', 'layout']);
    this.#viewportMoved('data');
    this.#barsChanged();
  }

  /**
   * Moves the view on toward the saved place waiting for older bars, as far as the bars held now
   * let it. Once there it waits no more: it is the chart's own view, which the data clamps as it
   * clamps any.
   */
  #resumeSavedPlace(): void {
    const wanted = this.#pendingOffset;
    if (wanted === null) return;
    const horizontal = clampHorizontal(
      { ...this.#viewport.horizontal, rightOffset: wanted },
      barCount(this.#bars),
    );
    if (horizontal.rightOffset >= wanted) this.#pendingOffset = null;
    this.#viewport = { ...this.#viewport, horizontal };
  }

  // MARK: Looks

  setChartType(type: ChartType): void {
    if (type === this.#chartType) return;
    const before = this.#chartType;
    this.#chartType = type;
    this.#rebuildBars(0);
    // A price-based type has its own number of bars: the old series' scroll position means
    // nothing on it.
    if (isSyntheticChartType(before) || isSyntheticChartType(type)) {
      this.#viewport = {
        ...this.#viewport,
        horizontal: { ...this.#viewport.horizontal, rightOffset: 0 },
      };
      this.#input?.abandon();
    }
    this.#changed(['look', 'bars', 'view', 'layout']);
    this.#viewportMoved('api');
    this.#barsChanged();
  }

  setStyle(style: ChartStyle): void {
    this.#style = style;
    const before = this.#bars;
    this.#rebuildBars(0);
    this.#changed(['look', 'bars', 'view', 'layout', 'theme']);
    // Only a price-based type builds its bars from the style.
    if (this.#bars !== before) this.#barsChanged();
  }

  setCanvas(canvas: CanvasSettings): void {
    this.#canvas = resolveCanvas(canvas);
    this.#changed(['theme', 'layout', 'view']);
  }

  setScaleMode(mode: PriceScaleMode): void {
    if (mode === this.#scaleMode) return;
    this.#scaleMode = mode;
    this.#changed(['look', 'view', 'layout']);
  }

  setPalette(palette: ChartPalette): void {
    this.#palette = palette;
    this.#changed(['theme', 'layout']);
  }

  setText(text: ChartText): void {
    if (text === this.#text) return;
    this.#text = text;
    this.#changed(['look', 'layout', 'pointer', 'overlays', 'pine', 'drawings']);
  }

  setTopInset(inset: number): void {
    this.#topInset = Number.isFinite(inset) ? Math.max(inset, 0) : 0;
    this.#changed(['layout', 'view']);
  }

  setTimeZone(zone: string): void {
    if (zone === this.#timeZone) return;
    this.#timeZone = zone;
    this.#changed(['look', 'layout']);
  }

  setBarCountdown(shown: boolean): void {
    if (shown === this.#countdown) return;
    this.#countdown = shown;
    this.#changed(['look']);
  }

  /**
   * Repaints the countdown when its text moved on with the wall clock. Returns whether it did. The
   * host calls it when `clockDelay` said the text would change.
   */
  checkClock(): boolean {
    const text = this.#barCountdown()?.text ?? null;
    if (text === this.#countdownText) return false;
    this.#countdownText = text;
    this.#changed(['clock']);
    return true;
  }

  /** In how many milliseconds the countdown's text changes; `null` while none shows. */
  clockDelay(): number | null {
    return this.#barCountdown()?.changesIn ?? null;
  }

  #barCountdown() {
    return barCountdown({
      shown: this.#countdown,
      chartType: this.#chartType,
      market: this.#market,
      candles: this.#candlesView,
      nowMs: this.#wallClock(),
    });
  }

  // MARK: Outputs

  setPine(instanceId: PineInstanceId, view: PineOutputView, placement: PinePlacement): void {
    this.#pine.set(instanceId, { instanceId, placement, output: view });
    this.#revisions.set(instanceId, view.revision);
    this.#changed(['pine', 'layout', 'view']);
  }

  pineChanged(): void {
    this.checkPine();
  }

  removePine(instanceId: PineInstanceId): void {
    if (!this.#pine.delete(instanceId)) return;
    this.#revisions.delete(instanceId);
    if (this.#maximizedPane === instanceId) this.#maximizedPane = null;
    this.#changed(['pine', 'layout', 'view']);
  }

  setOverlays(overlays: readonly OverlaySeries[]): void {
    this.#overlayList = overlays.map((entry) => entry.overlay);
    this.#dropUnlistedOverlays();
    for (const { overlay, bars } of overlays) {
      const held = this.#heldOverlay(overlay.id);
      if (bars === null) held.store.clear();
      else held.store.replace(bars);
      held.held = bars !== null;
    }
    this.#overlaysChanged();
  }

  setOverlayList(overlays: readonly CompareOverlay[]): void {
    const before = new Map(this.#overlayList.map((overlay) => [overlay.id, overlay.market]));
    this.#overlayList = overlays;
    this.#dropUnlistedOverlays();
    for (const overlay of overlays) {
      const was = before.get(overlay.id);
      const held = this.#overlayBars.get(overlay.id);
      // The same id on another market: its bars are the other market's.
      if (was !== undefined && held !== undefined && marketKey(was) !== marketKey(overlay.market)) {
        held.store.clear();
        held.held = false;
      }
    }
    this.#overlaysChanged();
  }

  overlayBars(id: OverlayId): OverlayBars {
    const known = this.#overlayHandles.get(id);
    if (known !== undefined) return known;
    const bars = (change: (store: BarStore) => void): void => {
      const held = this.#heldOverlay(id);
      change(held.store);
      held.held = true;
      this.#overlaysChanged();
    };
    const handle: OverlayBars = {
      setMarket: (market) => {
        const held = this.#heldOverlay(id);
        if (sameChartMarket(held.feed, market)) return;
        held.feed = market;
        held.store.clear();
        held.held = false;
        this.#overlaysChanged();
      },
      setBars: (block) => bars((store) => store.replace(block)),
      spliceBars: (from, block) => bars((store) => store.splice(from, block)),
      prependBars: (block) => bars((store) => store.prepend(block)),
      on: (name, listener) => {
        // Older pages are all a compared market is asked for.
        if (name !== 'olderHistoryNeeded') return () => {};
        let listeners = this.#overlayListeners.get(id);
        if (listeners === undefined) {
          listeners = new Set();
          this.#overlayListeners.set(id, listeners);
        }
        const held = listener as Listener;
        listeners.add(held);
        return () => {
          listeners.delete(held);
        };
      },
    };
    this.#overlayHandles.set(id, handle);
    return handle;
  }

  overlayLegend(): readonly OverlayLegendEntry[] {
    const { lines } = overlayFrameOf(this.frame());
    return lines.map((line) => ({
      id: line.overlay.id,
      state: line.state,
      lastPrice: lastValue(line.bars, line.overlay),
    }));
  }

  // MARK: Drawings

  setDrawings(drawings: readonly StoredDrawing[]): void {
    const held = new Set(drawings.map((drawing) => drawing.id));
    this.#drawings = {
      ...this.#drawings,
      list: drawings,
      selected: this.#drawings.selected.filter((id) => held.has(id)),
      hovered:
        this.#drawings.hovered !== null && held.has(this.#drawings.hovered)
          ? this.#drawings.hovered
          : null,
    };
    this.#changed(['drawings']);
  }

  selectDrawings(ids: readonly DrawingId[]): void {
    const held = new Set(this.#drawings.list.map((drawing) => drawing.id));
    const selected = ids.filter((id) => held.has(id));
    this.#drawings = { ...this.#drawings, selected };
    this.#changed(['drawings']);
    this.#emit('drawingsSelected', { ids: selected });
  }

  armTool(tool: ArmedTool | null): void {
    this.#options.drawings?.abandon();
    if (tool !== this.#drawings.armed) this.#input?.abandon();
    this.#drawings = { ...this.#drawings, armed: tool };
    this.#changed(['tool', 'drawings']);
  }

  setCursor(mode: CursorMode): void {
    this.#cursor = mode;
    this.#changed(['pointer']);
  }

  setDrawingPrefs(prefs: DrawingPrefs): void {
    this.#drawings = { ...this.#drawings, prefs };
    this.#changed(['drawings']);
  }

  // MARK: View

  /**
   * The view as a layout keeps it. The bar count a chart opened with is not part of it (nobody
   * chose it, and it fits this plot's width): a chart restored without one opens with its own.
   */
  getViewport(): SavedViewport {
    const saved = savedViewport(this.#viewport);
    if (!this.#opening) return saved;
    const { visibleBars: _opening, ...chosen } = saved;
    return chosen;
  }

  /**
   * Looks where a layout saved the chart looking. A place further back than the bars held reach
   * waits for older pages: each moves the view on toward it, until it is there, the person moves
   * the chart, another view is asked for or another market opens (the Astra review's sixth
   * finding: the first page alone used to decide, and the view stayed where it clamped).
   */
  setViewport(viewport: SavedViewport): void {
    const restored = restoreViewport(viewport);
    this.#place(restored, viewport.visibleBars === undefined);
    const wanted = restored.horizontal.rightOffset;
    this.#pendingOffset = this.#viewport.horizontal.rightOffset < wanted ? wanted : null;
  }

  /**
   * Puts the view where the app asks (`setViewport`, `resetView`), kept within the data and its
   * limits; with `opening`, at the bar count the chart opens with for its plot's width.
   */
  #place(viewport: ChartViewport, opening: boolean): void {
    this.#pendingOffset = null;
    this.#opening = opening;
    this.#viewport = {
      horizontal: clampHorizontal(viewport.horizontal, barCount(this.#bars)),
      vertical: viewport.vertical,
    };
    this.#changed(['view']);
    this.#fitOpening();
    this.#viewportMoved('api');
  }

  /**
   * Fits the bar count to the plot's width while nobody chose one, on a chart given a narrowest
   * slot to open with (`openingBars`), keeping the view's offset from the newest bar. Called once the frame's other inputs are current; says
   * whether the view changed. A chart with no width yet (not laid out) is left as it is.
   */
  #fitOpening(): boolean {
    const slot = this.#options.openingSlot;
    if (!this.#opening || slot === undefined) return false;
    const plotWidth = this.#build().frame.plot.width;
    if (!(plotWidth > 0)) return false;
    const { horizontal } = this.#viewport;
    const visible = openingBars(plotWidth, this.#reserved(), slot);
    if (visible === horizontal.visible) return false;
    this.#viewport = {
      ...this.#viewport,
      horizontal: clampHorizontal({ ...horizontal, visible }, barCount(this.#bars)),
    };
    this.#changed(['view']);
    return true;
  }

  /**
   * Puts the bar holding `time` in the middle of the view (`scroll_to_time`): a time past the
   * newest bar goes to the newest, one before the oldest held goes as far back as the view may and
   * says so.
   */
  scrollToTime(time: number): ScrollResult {
    const total = barCount(this.#bars);
    if (total === 0) return 'no_bars';
    const { horizontal } = this.#viewport;
    const openTime = (index: number): number =>
      this.#bars[index * BAR_STRIDE + BAR_OFFSET.openTime] ?? 0;
    if (time < openTime(0)) {
      this.moveViewport(
        {
          ...this.#viewport,
          horizontal: { ...horizontal, rightOffset: offsetLimits(horizontal, total)[1] },
        },
        'api',
      );
      return 'before_history';
    }
    let [low, high] = [0, total];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (openTime(middle) <= time) low = middle + 1;
      else high = middle;
    }
    const index = Math.max(low - 1, 0);
    const rightOffset = total - 1 - index - horizontal.visible / 2;
    this.moveViewport({ ...this.#viewport, horizontal: { ...horizontal, rightOffset } }, 'api');
    return 'scrolled';
  }

  /**
   * Back to the newest bars at the spacing the chart opens with, autoscaled (`reset_view`).
   */
  resetView(): void {
    this.#place(DEFAULT_VIEWPORT, true);
  }

  showLinkedCrosshair(time: number | null): void {
    if (time === this.#linkedCrosshair) return;
    this.#linkedCrosshair = time;
    this.#changed(['pointer']);
  }

  linkState(): LinkState | null {
    if (isSyntheticChartType(this.#chartType)) return null;
    return {
      bars: this.#bars,
      horizontal: this.#viewport.horizontal,
      navigating: this.#input?.navigating?.() === true,
    };
  }

  followLink(horizontal: HorizontalViewport): void {
    if (isSyntheticChartType(this.#chartType)) return;
    this.moveViewport({ horizontal, vertical: this.#viewport.vertical }, 'api');
  }

  resize(size: ChartSize): void {
    this.#size = size;
    // A resized canvas is cleared: every canvas paints again.
    this.#changed([...FRAME_PARTS]);
    // The host's doing, not the person's: nothing linked follows it, and nothing saves it.
    if (this.#fitOpening()) this.#viewportMoved('api');
    this.#options.onResize?.(size);
  }

  // MARK: Input and lifetime

  key(event: ChartKeyEvent): boolean {
    if (this.#input !== null) return this.#input.key(event);
    const port = this.#options.drawings;
    if (port === undefined) return false;
    const response = port.key(event, this.frame());
    if (response.repaint) this.#changed(['tool', 'drawings']);
    return response.claimed;
  }

  on<Name extends ChartEventName>(name: Name, listener: ChartListener<Name>): () => void {
    let listeners = this.#listeners.get(name);
    if (listeners === undefined) {
      listeners = new Set();
      this.#listeners.set(name, listeners);
    }
    const held = listener as Listener;
    listeners.add(held);
    return () => {
      listeners.delete(held);
    };
  }

  destroy(): void {
    this.#destroyed = true;
    this.#input?.abandon();
    this.#input = null;
    this.#listeners.clear();
    this.#options.drawings?.abandon();
    this.#options.onDestroy?.();
  }

  /** Sends `event` to every listener of `name`. For the chart's own modules (gestures, drawings). */
  emit<Name extends ChartEventName>(name: Name, event: ChartEvents[Name]): void {
    this.#emit(name, event);
  }

  // MARK: Internals

  #emit<Name extends ChartEventName>(name: Name, event: ChartEvents[Name]): void {
    if (this.#destroyed) return;
    for (const listener of [...(this.#listeners.get(name) ?? [])]) {
      (listener as ChartListener<Name>)(event);
    }
  }

  /** The bars the chart draws changed: linked charts map time on them, overlays page against them. */
  #barsChanged(): void {
    this.#emit('barsChanged', { count: barCount(this.#bars), from: this.#barsFrom });
    this.#askOverlayHistory();
  }

  #heldOverlay(id: OverlayId): HeldOverlay {
    let held = this.#overlayBars.get(id);
    if (held === undefined) {
      held = { store: new BarStore(), held: false, feed: null };
      this.#overlayBars.set(id, held);
    }
    return held;
  }

  /** The bars of every overlay the list does not name go. */
  #dropUnlistedOverlays(): void {
    const listed = new Set(this.#overlayList.map((overlay) => overlay.id));
    for (const id of [...this.#overlayBars.keys()]) {
      if (!listed.has(id)) this.#overlayBars.delete(id);
    }
  }

  /** The list with each overlay's bars, as the next frame shows them. */
  #refreshOverlays(): void {
    this.#overlays = this.#overlayList.map((overlay) => {
      const held = this.#overlayBars.get(overlay.id);
      return { overlay, bars: held?.held === true ? held.store.view() : null };
    });
  }

  #overlaysChanged(): void {
    this.#refreshOverlays();
    this.#changed(['overlays', 'view', 'layout']);
    this.#askOverlayHistory();
  }

  /**
   * Asks each compared market that begins after the chart's oldest candle for an older page of it
   * (`OverlayHub`'s paging rule): only one that is shown, holds bars, is not the chart's own market
   * and sits on a chart with a time axis to share. The app's feed decides whether one is due.
   */
  #askOverlayHistory(): void {
    if (this.#destroyed || this.#overlayListeners.size === 0) return;
    if (this.#candles.count === 0 || isSyntheticChartType(this.#chartType)) return;
    const chartOldest = this.#candlesView[BAR_OFFSET.openTime] ?? Number.NaN;
    const own = this.#market === null ? null : marketKey(this.#market.market);
    for (const overlay of this.#overlayList) {
      const listeners = this.#overlayListeners.get(overlay.id);
      const held = this.#overlayBars.get(overlay.id);
      if (!overlay.visible || listeners === undefined || held === undefined) continue;
      if (held.store.count === 0 || marketKey(overlay.market) === own) continue;
      const oldestTime = held.store.view()[BAR_OFFSET.openTime] ?? Number.NaN;
      if (!(oldestTime > chartOldest)) continue;
      for (const listener of [...listeners]) {
        (listener as ChartListener<'olderHistoryNeeded'>)({ oldestTime });
      }
    }
  }

  #changed(parts: readonly FramePart[]): void {
    if (parts.every((part) => PATCHED_PARTS.has(part))) this.#stale = true;
    else this.#built = null;
    this.layers.changed(parts);
    if (!this.#destroyed && this.layers.needsFrame()) this.#options.requestFrame?.();
  }

  #measure(text: string, font: string): number {
    const key = `${font}\n${text}`;
    const known = this.#measured.get(key);
    if (known !== undefined) return known;
    if (this.#measured.size >= MEASURE_CACHE_LIMIT) this.#measured.clear();
    const width = this.#options.measure(text, font);
    this.#measured.set(key, width);
    return width;
  }

  #build(): BuiltFrame {
    if (this.#built !== null && this.#stale) {
      const { frame } = this.#built;
      this.#built = {
        ...this.#built,
        frame: { ...frame, pointer: this.#pointer, cursor: this.#cursor, drawings: this.#drawings },
      };
    }
    this.#stale = false;
    if (this.#built === null) {
      this.#built = buildFrame(
        {
          size: this.#size,
          now: this.#now(),
          wallNow: this.#wallClock(),
          timeZone: this.#timeZone,
          countdown: this.#countdown,
          topInset: this.#topInset,
          palette: this.#palette,
          text: this.#text,
          canvas: this.#canvas,
          market: this.#market,
          chartType: this.#chartType,
          style: this.#style,
          scaleMode: this.#scaleMode,
          candles: this.#candlesView,
          bars: this.#bars,
          viewport: this.#viewport,
          pine: [...this.#pine.values()].sort((a, b) => a.placement.order - b.placement.order),
          overlays: this.#overlays,
          drawings: this.#drawings,
          cursor: this.#cursor,
          pointer: this.#pointer,
          maximizedPane: this.#maximizedPane,
        },
        (text, font) => this.#measure(text, font),
        this.#contributors,
        this.#cache,
      );
    }
    return this.#built;
  }

  /** The bars drawn, after the candles changed from candle `from` on (0: any may have). */
  #rebuildBars(from: number): void {
    const candles = this.#candles.view();
    this.#candlesView = candles;
    const built = isSyntheticChartType(this.#chartType)
      ? this.#constructed.update(candles, from, this.#chartType, this.#style, this.#wallClock())
      : null;
    if (built === null) this.#constructed.reset();
    this.#bars = built?.bars ?? candles;
    this.#barsFrom = built?.from ?? Math.min(Math.max(Math.floor(from), 0), barCount(candles));
  }

  #reserved(): number {
    return reservedSlots(this.#canvas.margins.right, this.#contributors, {
      bars: this.#bars,
      candles: this.#candlesView,
      chartType: this.#chartType,
      market: this.#market,
      style: this.#style,
      pine: [...this.#pine.values()],
      overlays: this.#overlays,
    });
  }

  /**
   * Says the viewport moved when what it shows changed (a no-op change says nothing), and asks
   * for older history while the view is within two screens of the oldest bar held, or when the
   * first bars arrived (`near_oldest`, `OlderHistory::untouched`).
   */
  #viewportMoved(cause: ViewportCause, firstBars = false): void {
    const total = barCount(this.#bars);
    const { horizontal } = this.#viewport;
    const window = visibleWindow(
      total,
      horizontal.visible,
      horizontal.rightOffset,
      this.#reserved(),
    );
    const openTime = (index: number): number =>
      this.#bars[index * BAR_STRIDE + BAR_OFFSET.openTime] ?? 0;
    const visibleTimes =
      window.end > window.start
        ? { first: openTime(window.start), last: openTime(window.end - 1) }
        : null;
    const key = JSON.stringify([savedViewport(this.#viewport), visibleTimes]);
    const moved = key !== this.#lastViewport;
    this.#lastViewport = key;
    if (moved) {
      this.#emit('viewportChanged', { viewport: this.getViewport(), cause, visibleTimes });
    }
    // A compared market still short of the chart's history asks again as the view moves, as the
    // chart's own does; a change of bars asks by itself (`#barsChanged`).
    if (moved && cause !== 'data') this.#askOverlayHistory();
    const candles = this.#candlesView;
    if (this.#candles.count === 0) return;
    const near = window.start <= horizontal.visible * NEAR_OLDEST_SCREENS;
    if (firstBars || (moved && near)) {
      this.#emit('olderHistoryNeeded', {
        oldestTime: candles[BAR_OFFSET.openTime] ?? 0,
      });
    }
  }
}
