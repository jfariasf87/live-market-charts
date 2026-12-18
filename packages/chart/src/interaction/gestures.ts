// Ported from DegenView src/ui/chart/card/navigation.rs (`handle_input`, `scroll_and_zoom`,
// `zoom_by`, `stretch_prices`, `begin_gesture`, `update_gesture`, `cancel_gesture`, `set_cursor`,
// `handle_axis_double_click`, `apply_navigation`, `set_zoom`), src/ui/chart/card/zoom_rect.rs
// (`handle_zoom`, `apply_zoom`), src/ui/chart/card/values_tooltip.rs (the long press) and
// src/ui/chart/card/live_overlays.rs (the buttons' clicks) (GPL-3.0-only).
// What a chart does with a pointer, a wheel and a key. Every gesture edits the engine's one
// viewport (`moveViewport`) and nothing else; which gesture a press starts is decided by where it
// lands and, over the plot, by whether the drawing layer claimed it first. A finger is an equal
// input: one finger pans, two pinch, a long press shows the values, a double tap resets an axis.
// The browser glue (`./dom.ts`) turns DOM events into `pointer` and `wheel` calls; tests make the
// calls directly.
import {
  type ChartViewport,
  clampHorizontal,
  DEFAULT_HORIZONTAL,
  DEFAULT_VERTICAL,
  DEFAULT_VIEWPORT,
  maxVisible,
  PanGesture,
  scrollBy,
  setVisible,
  stretchHorizontal,
  stretchVertical,
  type VerticalViewport,
  zoom,
  zoomAt,
} from '@md/core/chart/viewport';
import type { DrawingId } from '@md/protocol/drawing';
import { MIN_VISIBLE_BARS, type PineInstanceId } from '@md/protocol/layout';
import {
  barCount,
  type ChartKeyEvent,
  type ChartPointerEvent,
  type ContextMenuEvent,
  type CrosshairPosition,
  cursorCaps,
  type DrawingResponse,
  type FramePointer,
  type FrameState,
  type PointerKind,
  type PointerShape,
  type Rect,
  ZOOM_IN,
} from '../api/index.ts';
import type { ChartEngine, EngineInput } from '../engine/engine.ts';
import { contains, type RegionHit, regionAt } from '../hit/index.ts';
import { CLICKABLE, type NavAction, TOUCH_HOVER_MS } from './buttons.ts';
import { ButtonLayers, type ButtonTarget, type InteractionView } from './layers.ts';
import { type ChartWheelEvent, pinchFactor, scaleFactor, wheelFactor } from './wheel.ts';

/** How far a press may move and still be a click (egui's click distance). */
export const CLICK_DISTANCE = 6;
/**
 * A press held still this long is a drag on a mouse or a pen (egui's `max_click_duration`), and
 * on a touch screen a long touch: the context menu, unless the values tooltip has the press.
 */
export const LONG_TOUCH_MS = 800;
/**
 * A press held still on the plot this long shows the values (chart-cursors.md, Values tooltip on
 * long press; ours, under the 0.8 s long touch, so a touch shows it first).
 */
export const VALUES_HOLD_MS = 500;
/** The price axis' drag: this many pixels double or halve the range (`AXIS_POINTS_PER_DOUBLING`). */
export const AXIS_POINTS_PER_DOUBLING = 120;
/** The time axis' drag: this many pixels double or halve the bars (`TIME_POINTS_PER_DOUBLING`). */
export const TIME_POINTS_PER_DOUBLING = 160;

/** Calls `callback` after `ms`; the function returned cancels it. */
export type Timer = (ms: number, callback: () => void) => () => void;

const browserTimer: Timer = (ms, callback) => {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
};

/** What an interaction is made with. */
export interface InteractionOptions {
  /** The frame clock, in milliseconds: the engine's. Default `performance.now`. */
  readonly now?: () => number;
  /** Default `setTimeout`. */
  readonly timer?: Timer;
  /**
   * Look, do not touch: the crosshair only, under a mouse or a pen hovering or a finger held still
   * (`VALUES_HOLD_MS`) and following it until it lifts, and nothing that changes the chart: no
   * drags, wheel, pinch, buttons, menus or drawings. For a room's viewer, whose charts follow the
   * owner's, so the values show on a phone too.
   */
  readonly look?: boolean;
}

/** A press on a chart that is only looked at: a finger or a pen, until it has been held still. */
interface LookPress {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly coarse: boolean;
  holding: boolean;
  cancel: (() => void) | null;
}

/** A pointer event the chart took, with the region it landed in, for the chart's own modules. */
export type PointerObserver = (event: ChartPointerEvent, region: RegionHit) => void;

type Gesture =
  | { readonly kind: 'pan'; readonly drag: PanGesture; readonly vertical: boolean }
  | { readonly kind: 'price_axis'; readonly origin: VerticalViewport }
  | { readonly kind: 'time_axis'; readonly originVisible: number }
  | { readonly kind: 'zoom' };

const GESTURE_CURSORS: Readonly<Record<Gesture['kind'], string>> = {
  pan: 'grabbing',
  price_axis: 'ns-resize',
  time_axis: 'ew-resize',
  zoom: 'zoom-in',
};

/** Who a press belongs to. */
type Owner = 'chart' | 'port' | 'button' | 'menu';

/** The primary press in progress: a mouse button, a pen or one finger. */
interface Press {
  readonly pointerId: number;
  readonly pointerType: PointerKind;
  readonly coarse: boolean;
  /** Where it went down. */
  readonly x: number;
  readonly y: number;
  readonly region: RegionHit;
  readonly clickCount: number;
  /** The down event itself, for the context menu's hit test. */
  readonly down: ChartPointerEvent;
  owner: Owner;
  /** The button it pressed, when its owner is `button`. */
  button: { readonly id: string; readonly target: ButtonTarget } | null;
  /** The view where the gesture found it: what Escape puts back. */
  start: ChartViewport;
  /** Moved past the click distance, or held past `LONG_TOUCH_MS` on a mouse: a drag. */
  decided: boolean;
  /** Left the click distance at some point: never a click again. */
  moved: boolean;
  gesture: Gesture | null;
  /** The values tooltip has the press (chart-cursors.md). */
  holding: boolean;
  /** Escape, a second button or a lost window ended it: the rest of it does nothing. */
  cancelled: boolean;
  lastX: number;
  lastY: number;
  readonly timers: (() => void)[];
}

/** Two fingers on the chart. */
interface Pinch {
  readonly ids: readonly [number, number];
  readonly distance: number;
  readonly midX: number;
  /** The midpoint's place across the plot when it began, 0 at the left edge and 1 at the right. */
  readonly anchor: number;
  /** It began over the price axis: it stretches the prices, not the bars. */
  readonly prices: boolean;
  /** The view the pinch found: every step is measured from it. */
  start: ChartViewport;
}

function pointerCss(shape: PointerShape): string {
  switch (shape) {
    case 'crosshair':
      return 'crosshair';
    case 'hidden':
      return 'none';
    case 'arrow':
      return 'default';
  }
}

function sameIds(a: readonly DrawingId[], b: readonly DrawingId[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function samePosition(a: CrosshairPosition | null, b: CrosshairPosition | null): boolean {
  if (a === null || b === null) return a === b;
  return a.time === b.time && a.barIndex === b.barIndex && a.price === b.price && a.pane === b.pane;
}

/** The plot's edges, for Zoom In's rectangle. */
function plotEdges(plot: Rect): zoom.Edges {
  return { left: plot.x, top: plot.y, right: plot.x + plot.width, bottom: plot.y + plot.height };
}

/**
 * One chart's input. It reads the frame the engine shows, moves the engine's viewport, routes
 * drawing input to the engine's drawing port, and paints its own layers: the navigation and pane
 * buttons, a pane's title on hover, and Zoom In's rectangle.
 */
export class Interaction implements EngineInput, InteractionView {
  readonly #engine: ChartEngine;
  readonly #now: () => number;
  readonly #timer: Timer;
  readonly #buttons: ButtonLayers;
  readonly #detach: () => void;
  readonly #observers = new Set<PointerObserver>();

  #press: Press | null = null;
  /** A secondary press the drawing layer claimed: its release is the layer's. */
  #secondary: number | null = null;
  /** The fingers down, by pointer id. */
  readonly #touches = new Map<number, { x: number; y: number }>();
  /** Fingers that take no part: a third one and any after it. */
  readonly #ignored = new Set<number>();
  #pinch: Pinch | null = null;
  /** Where a mouse or a pen hovers; `null` while none is over the chart. */
  #hover: { x: number; y: number; coarse: boolean } | null = null;
  /** When and where the last finger was on the chart, for the on-hover buttons. */
  #lastTouch: { time: number; x: number; y: number } | null = null;
  #touchHoverTimer: (() => void) | null = null;
  /** The drawing layer was given a hover move over the plot, so it is owed a `leave`. */
  #portHovering = false;
  #portCursor: string | null = null;
  /** The unrounded bars shown, while a smooth zoom is still on the count shown (`zoom_exact`). */
  #zoomExact = 0;
  /** The last press was a click, not a drag: only a click starts a double click. */
  #lastClean = false;
  #crosshair: CrosshairPosition | null = null;
  #disposed = false;
  readonly #look: boolean;
  #lookPress: LookPress | null = null;

  constructor(engine: ChartEngine, options: InteractionOptions = {}) {
    this.#engine = engine;
    this.#now = options.now ?? (() => performance.now());
    this.#timer = options.timer ?? browserTimer;
    this.#look = options.look === true;
    this.#buttons = new ButtonLayers(this, engine.hits);
    // A chart only looked at has none of its buttons: they would change it.
    if (!this.#look) for (const layer of this.#buttons.layers) engine.addLayer(layer);
    this.#detach = engine.attachInput(this);
  }

  // MARK: Input

  /** One pointer event over the chart, or of a press that began on it. */
  pointer(event: ChartPointerEvent): void {
    if (this.#disposed) return;
    if (this.#look) {
      this.#lookAt(event);
      this.#repaint();
      return;
    }
    const frame = this.#engine.frame();
    const region = regionAt(frame, event.x, event.y);
    for (const observer of [...this.#observers]) observer(event, region);
    if (event.pointerType === 'touch' && this.#fingers(event)) {
      this.#repaint();
      return;
    }
    switch (event.phase) {
      case 'down':
        this.#down(event, frame, region);
        break;
      case 'move':
        this.#move(event, frame, region);
        break;
      case 'up':
        this.#up(event, frame);
        break;
      case 'cancel':
        this.#cancelled(event);
        break;
      case 'leave':
        this.#leave(event);
        break;
    }
    this.#repaint();
  }

  /**
   * The wheel zooms the bars about the right edge; Ctrl/⌘ with the wheel, and a pinch, zoom them
   * about the pointer; either over the price axis stretches the price range, as dragging the axis
   * does. A sideways swipe scrolls through time (`scroll_and_zoom`).
   */
  wheel(event: ChartWheelEvent): void {
    if (this.#disposed || this.#look) return;
    const frame = this.#engine.frame();
    const chart = { x: 0, y: 0, width: frame.size.cssWidth, height: frame.size.cssHeight };
    if (!contains(chart, event.x, event.y)) return;
    const onPriceAxis =
      frame.scale !== null && regionAt(frame, event.x, event.y).region === 'price_axis';
    if (event.zoom) {
      const factor = pinchFactor(event.deltaY);
      if (onPriceAxis) this.#stretchPrices(factor, frame);
      else this.#zoomBy(factor, this.#anchorAt(event.x, frame), frame);
      this.#refreshPointer();
      return;
    }
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      // Swiping right (content moving right, a negative delta) shows older bars, as dragging does.
      const bars = -event.deltaX / Math.max(frame.window.slotWidth, 1);
      const horizontal = scrollBy(this.#engine.viewport.horizontal, bars, barCount(frame.bars));
      this.#show({ ...this.#engine.viewport, horizontal });
      this.#refreshPointer();
      return;
    }
    if (event.deltaY !== 0) {
      const factor = wheelFactor(event.deltaY);
      if (onPriceAxis) this.#stretchPrices(factor, frame);
      else this.#zoomBy(factor, 1, frame);
      this.#refreshPointer();
    }
  }

  /**
   * A trackpad pinch the browser reports as a scale (Safari's gesture events), about the pointer:
   * the same as a Ctrl wheel. Ignored while fingers are on the chart, which pinch by themselves.
   */
  trackpadPinch(x: number, y: number, before: number, after: number): void {
    if (this.#disposed || this.#look || this.#touches.size > 0) return;
    const frame = this.#engine.frame();
    const chart = { x: 0, y: 0, width: frame.size.cssWidth, height: frame.size.cssHeight };
    if (!contains(chart, x, y)) return;
    const factor = scaleFactor(before, after);
    if (frame.scale !== null && regionAt(frame, x, y).region === 'price_axis') {
      this.#stretchPrices(factor, frame);
    } else {
      this.#zoomBy(factor, this.#anchorAt(x, frame), frame);
    }
    this.#refreshPointer();
  }

  /**
   * A key the app handed the chart. Escape during a drag puts the view back where the press found
   * it and is spent; Escape during Zoom In's rectangle drops it. Every other key, and Escape with
   * no gesture, goes to the drawing layer.
   */
  key(event: ChartKeyEvent): boolean {
    if (this.#disposed) return false;
    if (event.key === 'Escape') {
      const press = this.#press;
      if (press !== null && press.owner === 'chart' && press.gesture !== null && !press.cancelled) {
        press.cancelled = true;
        if (press.gesture.kind !== 'zoom') this.#show(press.start);
        this.#refreshPointer();
        this.#repaint();
        return true;
      }
      const pinch = this.#pinch;
      if (pinch !== null) {
        this.#show(pinch.start);
        this.#endPinch();
        this.#repaint();
        return true;
      }
    }
    const port = this.#engine.drawingPort;
    if (port === undefined) return false;
    const response = port.key(event, this.#engine.frame());
    this.#apply(response);
    return response.claimed;
  }

  /** The window lost focus: every press and pinch ends where it is, and the pointer is gone. */
  blur(): void {
    if (this.#press?.owner === 'port') this.#engine.drawingPort?.abandon();
    this.#drop('drop');
    this.#endLook();
    this.#hover = null;
    this.#portHovering = false;
    this.#place(null);
    this.#repaint();
  }

  /** `EngineInput`: the gesture in progress ends where it is. */
  abandon(): void {
    this.#drop('cancel');
    this.#repaint();
  }

  /** `EngineInput`: bars arrived out of view and the offset grew by them. */
  arrived(bars: number): void {
    const gesture = this.#press?.gesture;
    if (gesture?.kind === 'pan') gesture.drag.arrived(bars);
    const pinch = this.#pinch;
    if (pinch !== null) {
      const { horizontal } = pinch.start;
      pinch.start = {
        ...pinch.start,
        horizontal: { ...horizontal, rightOffset: horizontal.rightOffset + bars },
      };
    }
  }

  /** `EngineInput`: a drag or a pinch is moving the view (a linked chart leaves it alone). */
  navigating(): boolean {
    return (this.#press?.gesture ?? null) !== null || this.#pinch !== null;
  }

  /** Listens to every pointer event the chart takes (a cursor mode's marks); returns a stop. */
  observe(observer: PointerObserver): () => void {
    this.#observers.add(observer);
    return () => {
      this.#observers.delete(observer);
    };
  }

  /** Takes the layers off the chart and lets the engine go. */
  dispose(): void {
    if (this.#disposed) return;
    this.#drop('cancel');
    this.#endLook();
    this.#touchHoverTimer?.();
    if (!this.#look) for (const layer of this.#buttons.layers) this.#engine.removeLayer(layer.id);
    this.#buttons.clear();
    this.#detach();
    this.#disposed = true;
  }

  // MARK: What the host shows

  /** The CSS cursor the host shows now (`set_cursor`). */
  cursor(): string {
    if (this.#pinch !== null) return 'default';
    const frame = this.#engine.frame();
    if (this.#look) {
      // Nothing to drag: the plot's and a pane's pointer, the arrow elsewhere.
      const hover = this.#hover;
      const region = hover === null ? 'elsewhere' : regionAt(frame, hover.x, hover.y).region;
      return region === 'plot' || region === 'pane' ? this.#pointerFor(frame, region) : 'default';
    }
    const press = this.#press;
    if (press !== null) {
      switch (press.owner) {
        case 'button':
          return 'pointer';
        case 'menu':
          return 'default';
        case 'port':
          return this.#portCursor ?? this.#pointerFor(frame, 'plot');
        case 'chart':
          if (press.cancelled) return 'default';
          if (press.gesture !== null) return GESTURE_CURSORS[press.gesture.kind];
          return this.#cursorAt(press.lastX, press.lastY, frame);
      }
    }
    const hover = this.#hover;
    return hover === null ? 'default' : this.#cursorAt(hover.x, hover.y, frame);
  }

  /** What the button under the pointer says, for the host's tooltip; `null` off the buttons. */
  tooltip(): string | null {
    const hover = this.#hover;
    if (hover === null || (this.#press !== null && this.#press.owner !== 'button')) return null;
    return this.#buttonAt(hover.x, hover.y)?.target.label ?? null;
  }

  // MARK: InteractionView (the layers read these)

  zoomSelection(frame: FrameState): zoom.Selection | null {
    const press = this.#press;
    if (press?.gesture?.kind !== 'zoom' || press.cancelled || frame.drawings.armed !== ZOOM_IN) {
      return null;
    }
    return zoom.between([press.x, press.y], [press.lastX, press.lastY], plotEdges(frame.plot));
  }

  chartHovered(now: number): boolean {
    return (
      this.#hover !== null ||
      this.#press !== null ||
      this.#touches.size > 0 ||
      (this.#lastTouch !== null && now - this.#lastTouch.time < TOUCH_HOVER_MS)
    );
  }

  hoveredOver(rect: Rect, now: number): boolean {
    const hover = this.#hover;
    if (hover !== null && contains(rect, hover.x, hover.y)) return true;
    for (const touch of this.#touches.values()) if (contains(rect, touch.x, touch.y)) return true;
    const last = this.#lastTouch;
    return last !== null && now - last.time < TOUCH_HOVER_MS && contains(rect, last.x, last.y);
  }

  litButton(): string | null {
    const press = this.#press;
    if (press?.owner === 'button' && press.button !== null) {
      const under = this.#buttonAt(press.lastX, press.lastY);
      return under?.id === press.button.id ? press.button.id : null;
    }
    if (press !== null) return null;
    const hover = this.#hover;
    if (hover === null) return null;
    const under = this.#buttonAt(hover.x, hover.y);
    return under?.target.enabled === true ? under.id : null;
  }

  // MARK: Fingers

  /**
   * Keeps track of the fingers down. Returns whether the event was the pinch's (or a finger that
   * takes no part), so it goes no further.
   */
  #fingers(event: ChartPointerEvent): boolean {
    const id = event.pointerId;
    const now = this.#now();
    if (event.phase === 'down') {
      this.#touched(event.x, event.y, now);
      if (this.#ignored.has(id) || this.#touches.size >= 2) {
        this.#ignored.add(id);
        return true;
      }
      this.#touches.set(id, { x: event.x, y: event.y });
      if (this.#touches.size === 2) {
        this.#startPinch();
        return true;
      }
      return false;
    }
    if (this.#ignored.has(id)) {
      if (event.phase === 'up' || event.phase === 'cancel') {
        this.#ignored.delete(id);
        this.#touched(event.x, event.y, now, true);
      }
      return true;
    }
    if (event.phase === 'move') {
      if (this.#touches.has(id)) {
        this.#touches.set(id, { x: event.x, y: event.y });
        this.#touched(event.x, event.y, now);
      }
      if (this.#pinch !== null) {
        this.#updatePinch();
        return true;
      }
      return false;
    }
    if (event.phase === 'up' || event.phase === 'cancel') {
      this.#touches.delete(id);
      this.#touched(event.x, event.y, now, true);
      if (this.#pinch !== null) {
        this.#endPinch();
        return true;
      }
    }
    return false;
  }

  /**
   * A finger was at `(x, y)`. While one is down the on-hover buttons stay up; once the last one
   * lifts they stay `TOUCH_HOVER_MS` longer, then fade.
   */
  #touched(x: number, y: number, now: number, lifted = false): void {
    this.#lastTouch = { time: now, x, y };
    this.#touchHoverTimer?.();
    this.#touchHoverTimer = null;
    if (!lifted) return;
    this.#touchHoverTimer = this.#timer(TOUCH_HOVER_MS, () => {
      this.#touchHoverTimer = null;
      this.#repaint();
    });
  }

  #startPinch(): void {
    // A second finger takes the first one's gesture away: it ends where it is.
    const press = this.#press;
    if (press !== null) this.#endPress(press, 'cancel');
    const [a, b] = [...this.#touches.entries()];
    if (a === undefined || b === undefined) return;
    const frame = this.#engine.frame();
    const midX = (a[1].x + b[1].x) / 2;
    const midY = (a[1].y + b[1].y) / 2;
    const { plot } = frame;
    this.#pinch = {
      ids: [a[0], b[0]],
      distance: Math.max(Math.hypot(a[1].x - b[1].x, a[1].y - b[1].y), 1),
      midX,
      anchor: Math.min(Math.max((midX - plot.x) / Math.max(plot.width, 1), 0), 1),
      prices: frame.scale !== null && regionAt(frame, midX, midY).region === 'price_axis',
      start: this.#engine.viewport,
    };
  }

  /**
   * Spreading the fingers shows fewer bars about their midpoint, and the bars under the fingers
   * stay under them as the midpoint moves; over the price axis the price range stretches instead.
   * Every step is measured from where the pinch began, so nothing drifts.
   */
  #updatePinch(): void {
    const pinch = this.#pinch;
    if (pinch === null) return;
    const a = this.#touches.get(pinch.ids[0]);
    const b = this.#touches.get(pinch.ids[1]);
    if (a === undefined || b === undefined) return;
    const ratio = pinch.distance / Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1);
    const frame = this.#engine.frame();
    if (pinch.prices) {
      const logarithmic = frame.scale?.logarithmic ?? false;
      const { vertical } = pinch.start;
      this.#show({
        horizontal: this.#engine.viewport.horizontal,
        vertical: stretchVertical(vertical, vertical, ratio, logarithmic),
      });
      return;
    }
    const total = barCount(frame.bars);
    const { reserved } = frame.window;
    const { horizontal } = pinch.start;
    const zoomed = zoomAt(
      horizontal,
      Math.round(horizontal.visible * ratio),
      pinch.anchor,
      reserved,
      total,
    );
    const slotWidth = frame.plot.width / Math.max(zoomed.visible + reserved, 1);
    const midX = (a.x + b.x) / 2;
    const panned = scrollBy(zoomed, (midX - pinch.midX) / Math.max(slotWidth, 1e-9), total);
    this.#show({ horizontal: panned, vertical: this.#engine.viewport.vertical });
  }

  /**
   * The pinch is over. A finger still down pans nothing: its press ended when the pinch began,
   * and it is not tracked again until it lifts, so the view never jumps to it.
   */
  #endPinch(): void {
    this.#pinch = null;
    this.#touches.clear();
  }

  // MARK: Presses

  #down(event: ChartPointerEvent, frame: FrameState, region: RegionHit): void {
    if (event.button !== 'primary') {
      this.#otherButton(event, frame, region);
      return;
    }
    if (!event.isPrimary) return;
    if (this.#press !== null) this.#endPress(this.#press, 'cancel');
    const press: Press = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      coarse: event.coarse,
      x: event.x,
      y: event.y,
      region,
      clickCount: event.clickCount,
      down: event,
      owner: 'chart',
      button: null,
      start: this.#engine.viewport,
      decided: false,
      moved: false,
      gesture: null,
      holding: false,
      cancelled: false,
      lastX: event.x,
      lastY: event.y,
      timers: [],
    };
    this.#press = press;
    if (event.pointerType !== 'touch')
      this.#hover = { x: event.x, y: event.y, coarse: event.coarse };

    // The chart's own buttons are on top of everything.
    const button = this.#buttonAt(event.x, event.y);
    if (button !== null) {
      press.owner = 'button';
      press.button = button;
      return;
    }

    // Zoom In: a press on the main plot drags a rectangle; drawings and the pan wait.
    const armed = frame.drawings.armed;
    if (armed === ZOOM_IN && region.region === 'plot') {
      press.decided = true;
      press.gesture = { kind: 'zoom' };
      return;
    }

    // The drawings claim drags first (chart-navigation.md, Gestures).
    if (
      region.region === 'plot' &&
      armed !== ZOOM_IN &&
      this.#toPort(event, frame)?.claimed === true
    ) {
      press.owner = 'port';
      if (press.pointerType === 'touch') {
        press.timers.push(this.#timer(LONG_TOUCH_MS, () => this.#longPress(press)));
      }
      return;
    }

    // The chart's: a drag once it moves past a click, or is held; the values on a long hold.
    const caps = cursorCaps(frame.cursor);
    if (
      region.region === 'plot' &&
      caps.valuesOnHold &&
      frame.drawings.prefs.valuesTooltip &&
      armed === null
    ) {
      press.timers.push(this.#timer(VALUES_HOLD_MS, () => this.#hold(press)));
    }
    press.timers.push(this.#timer(LONG_TOUCH_MS, () => this.#longPress(press)));
  }

  #move(event: ChartPointerEvent, frame: FrameState, region: RegionHit): void {
    const press = this.#press;
    if (press !== null && press.pointerId === event.pointerId) {
      if (!event.pressed && press.pointerType === 'mouse') {
        // The button went up somewhere the chart was not told: no stuck drag follows the pointer.
        this.#endPress(press, 'cancel');
        this.#hoverMove(event, frame, region);
        return;
      }
      press.lastX = event.x;
      press.lastY = event.y;
      if (!press.moved && Math.hypot(event.x - press.x, event.y - press.y) > CLICK_DISTANCE) {
        press.moved = true;
        if (!press.holding) this.#clearTimers(press);
      }
      switch (press.owner) {
        case 'port':
          this.#toPort(event, frame);
          break;
        case 'button':
        case 'menu':
          break;
        case 'chart':
          if (press.cancelled) break;
          if (!press.holding) {
            if (!press.decided && press.moved) this.#decide(press);
            if (press.decided) this.#update(press, event.x - press.x, event.y - press.y);
          }
          break;
      }
      if (press.pointerType !== 'touch') {
        this.#hover = { x: event.x, y: event.y, coarse: event.coarse };
        this.#place(this.#pointerAt(event.x, event.y, event.coarse, press.holding));
      } else if (press.holding) {
        this.#place(this.#pointerAt(event.x, event.y, true, true));
      }
      return;
    }
    if (event.pointerType === 'touch') return;
    this.#hoverMove(event, frame, region);
  }

  /** Whether a press is held still for the values: the page's own scroll is kept off it. */
  holding(): boolean {
    return this.#lookPress?.holding === true || this.#press?.holding === true;
  }

  /**
   * A pointer over a chart only looked at (`look`): a mouse or a pen hovering places the crosshair
   * and leaving takes it away; a finger or a pen held still places it, moves it while it stays
   * down, and takes it away as it lifts. A press that moves first is the page's (a scroll).
   */
  #lookAt(event: ChartPointerEvent): void {
    const press = this.#lookPress;
    const own = press !== null && press.pointerId === event.pointerId;
    switch (event.phase) {
      case 'down': {
        if (event.pointerType === 'mouse' || event.button !== 'primary' || !event.isPrimary) {
          return;
        }
        this.#endLook();
        const next: LookPress = {
          pointerId: event.pointerId,
          x: event.x,
          y: event.y,
          coarse: event.coarse,
          holding: false,
          cancel: null,
        };
        next.cancel = this.#timer(VALUES_HOLD_MS, () => {
          // Ending a press cancels this: it fires only for the press still down.
          next.cancel = null;
          next.holding = true;
          this.#place(this.#pointerAt(next.x, next.y, next.coarse, true));
          this.#repaint();
        });
        this.#lookPress = next;
        return;
      }
      case 'move':
        if (own) {
          if (press.holding) this.#place(this.#pointerAt(event.x, event.y, press.coarse, true));
          else if (Math.hypot(event.x - press.x, event.y - press.y) > CLICK_DISTANCE) {
            this.#endLook();
          }
          return;
        }
        if (event.pointerType === 'touch') return;
        this.#hover = { x: event.x, y: event.y, coarse: event.coarse };
        this.#place(this.#pointerAt(event.x, event.y, event.coarse, false));
        return;
      case 'up':
      case 'cancel':
        if (own) this.#endLook();
        return;
      case 'leave':
        if (own) return;
        this.#hover = null;
        this.#place(null);
        return;
    }
  }

  /** Ends a look press: a held one takes its crosshair away, back to a pen's hover if there is one. */
  #endLook(): void {
    const press = this.#lookPress;
    if (press === null) return;
    this.#lookPress = null;
    press.cancel?.();
    if (!press.holding) return;
    const hover = this.#hover;
    this.#place(hover === null ? null : this.#pointerAt(hover.x, hover.y, hover.coarse, false));
  }

  /** A mouse or a pen moving with nothing pressed: the crosshair, and the drawings' hover. */
  #hoverMove(event: ChartPointerEvent, frame: FrameState, region: RegionHit): void {
    this.#hover = { x: event.x, y: event.y, coarse: event.coarse };
    this.#place(this.#pointerAt(event.x, event.y, event.coarse, false));
    const port = this.#engine.drawingPort;
    if (port === undefined) return;
    const overPlot = region.region === 'plot' && frame.drawings.armed !== ZOOM_IN;
    if (overPlot && this.#buttonAt(event.x, event.y) === null) {
      this.#portHovering = true;
      this.#toPort(event, frame);
    } else if (this.#portHovering) {
      this.#portHovering = false;
      this.#toPort({ ...event, phase: 'leave', button: null, clickCount: 0 }, frame);
      this.#portCursor = null;
    }
  }

  #up(event: ChartPointerEvent, frame: FrameState): void {
    if (event.button !== 'primary') {
      if (this.#secondary === event.pointerId && event.button === 'secondary') {
        this.#secondary = null;
        this.#toPort(event, frame);
      }
      return;
    }
    const press = this.#press;
    if (press === null || press.pointerId !== event.pointerId) return;
    this.#press = null;
    this.#clearTimers(press);
    press.lastX = event.x;
    press.lastY = event.y;
    const clean = !press.moved && !press.decided && !press.cancelled;
    switch (press.owner) {
      case 'port':
        this.#toPort(event, frame);
        break;
      case 'button': {
        const under = this.#buttonAt(event.x, event.y);
        if (press.button !== null && under?.id === press.button.id)
          this.#click(press.button.target);
        break;
      }
      case 'menu':
        break;
      case 'chart':
        if (press.gesture?.kind === 'zoom' && !press.cancelled) {
          this.#zoomTo(press, event.x, event.y, frame);
        } else if (clean && !press.holding && press.region.region === 'plot') {
          // A click on the plot the drawing layer did not claim is still its click: it clears
          // the selection, or selects a locked drawing.
          this.#toPort(event, frame);
        } else if (clean && press.clickCount >= 2 && this.#lastClean) {
          this.#doubleClick(press.region);
        }
        break;
    }
    this.#lastClean = clean && press.owner === 'chart';
    if (press.holding || press.pointerType === 'touch') {
      this.#place(
        press.pointerType === 'touch'
          ? null
          : this.#pointerAt(event.x, event.y, event.coarse, false),
      );
    }
  }

  /** The browser took a pointer away (a scroll, a system gesture): its press ends where it is. */
  #cancelled(event: ChartPointerEvent): void {
    const press = this.#press;
    if (press !== null && press.pointerId === event.pointerId) this.#endPress(press, 'cancel');
    if (this.#secondary === event.pointerId) this.#secondary = null;
  }

  /** A hovering mouse or pen left the chart. */
  #leave(event: ChartPointerEvent): void {
    if (this.#press !== null && this.#press.pointerId === event.pointerId) return;
    this.#hover = null;
    this.#place(null);
    if (this.#portHovering) {
      this.#portHovering = false;
      this.#toPort(event, this.#engine.frame());
    }
    this.#portCursor = null;
  }

  /**
   * A press of another button. A second button cancels Zoom In's rectangle; a secondary press the
   * drawing layer does not claim opens the context menu, for what is under it.
   */
  #otherButton(event: ChartPointerEvent, frame: FrameState, region: RegionHit): void {
    const press = this.#press;
    if (press?.gesture?.kind === 'zoom') {
      press.cancelled = true;
      return;
    }
    if (event.button !== 'secondary') return;
    if (press !== null && press.owner === 'chart' && press.decided) return;
    const port = this.#engine.drawingPort;
    if (
      port !== undefined &&
      region.region === 'plot' &&
      frame.drawings.armed !== ZOOM_IN &&
      (press === null || press.owner === 'port') &&
      this.#toPort(event, frame)?.claimed === true
    ) {
      this.#secondary = event.pointerId;
      return;
    }
    this.#menu(event, frame, region);
  }

  /** The values tooltip takes a press held still on the plot. */
  #hold(press: Press): void {
    if (this.#press !== press || press.owner !== 'chart' || press.decided || press.moved) return;
    press.holding = true;
    this.#place(this.#pointerAt(press.lastX, press.lastY, press.coarse, true));
    this.#repaint();
  }

  /**
   * A press held still for `LONG_TOUCH_MS`: on a mouse or a pen the press becomes a drag (egui's
   * click duration), on a touch screen it opens the context menu, unless the values tooltip has it.
   */
  #longPress(press: Press): void {
    if (this.#press !== press || press.moved || press.holding || press.cancelled) return;
    if (press.pointerType !== 'touch') {
      if (press.owner === 'chart' && !press.decided) this.#decide(press);
      this.#repaint();
      return;
    }
    if (press.owner === 'port') this.#toPort(this.#cancelEvent(press), this.#engine.frame());
    else if (press.owner !== 'chart') return;
    press.owner = 'menu';
    this.#menu(press.down, this.#engine.frame(), press.region);
    this.#repaint();
  }

  /** The press is a drag now: the gesture its region starts (`begin_gesture`). */
  #decide(press: Press): void {
    press.decided = true;
    this.#clearTimers(press);
    const frame = this.#engine.frame();
    const view = this.#engine.viewport;
    press.start = view;
    switch (press.region.region) {
      case 'plot':
      case 'pane': {
        // A cursor that uses the drag itself (Demonstration, the Eraser) never pans the plot.
        if (press.region.region === 'plot' && !cursorCaps(frame.cursor).pans) return;
        const scale = press.region.region === 'plot' ? frame.scale : null;
        const shown =
          frame.scale === null
            ? { minimum: 0, maximum: 1 }
            : { minimum: frame.scale.minimum, maximum: frame.scale.maximum };
        press.gesture = {
          kind: 'pan',
          drag: new PanGesture(view, shown),
          vertical: scale !== null,
        };
        return;
      }
      case 'price_axis':
        if (frame.scale !== null) press.gesture = { kind: 'price_axis', origin: view.vertical };
        return;
      case 'time_axis':
        press.gesture = { kind: 'time_axis', originVisible: view.horizontal.visible };
        return;
      case 'elsewhere':
        return;
    }
  }

  /** The gesture after the pointer moved `(dx, dy)` from the press (`update_gesture`). */
  #update(press: Press, dx: number, dy: number): void {
    const gesture = press.gesture;
    if (gesture === null) return;
    const frame = this.#engine.frame();
    const view = this.#engine.viewport;
    const total = barCount(frame.bars);
    const logarithmic = frame.scale?.logarithmic ?? false;
    switch (gesture.kind) {
      case 'pan': {
        const height = frame.scale?.height ?? frame.plot.height;
        const next = gesture.drag.update(
          view,
          dx,
          gesture.vertical ? dy : 0,
          frame.window.slotWidth,
          height,
          total,
          logarithmic,
        );
        this.#show(next);
        return;
      }
      case 'price_axis': {
        // Dragging up stretches the candles taller: a smaller span is shown.
        const factor = 2 ** (dy / AXIS_POINTS_PER_DOUBLING);
        this.#show({
          ...view,
          vertical: stretchVertical(view.vertical, gesture.origin, factor, logarithmic),
        });
        return;
      }
      case 'time_axis': {
        // Dragging right spreads the bars apart, so fewer fit.
        const factor = 2 ** (-dx / TIME_POINTS_PER_DOUBLING);
        this.#show({
          ...view,
          horizontal: stretchHorizontal(view.horizontal, gesture.originVisible, factor, total),
        });
        return;
      }
      case 'zoom':
        return;
    }
  }

  /**
   * Makes Zoom In's rectangle the view (`apply_zoom`): the bars across it, and the prices between
   * its edges. A rectangle too narrow to be a choice changes nothing and leaves the tool armed; one
   * too flat, or whose prices cannot be drawn, zooms the time axis only.
   */
  #zoomTo(press: Press, x: number, y: number, frame: FrameState): void {
    const selection = zoom.between([press.x, press.y], [x, y], plotEdges(frame.plot));
    const { window, plot } = frame;
    const slots = { first: window.start - window.lead, left: plot.x, width: window.slotWidth };
    const horizontal = zoom.horizontal(selection, slots, barCount(frame.bars), window.reserved);
    if (horizontal === null) return;
    let { vertical } = this.#engine.viewport;
    if (zoom.spansPrice(selection) && frame.scale !== null) {
      const range = zoom.priceRange(
        frame.projection.priceAt(selection.top),
        frame.projection.priceAt(selection.bottom),
        frame.scale.logarithmic,
      );
      if (range !== null) vertical = { ...vertical, manual: range };
    }
    this.#show({ horizontal, vertical });
    this.#engine.emit('toolFinished', { tool: ZOOM_IN });
  }

  /** A double click on an axis puts it back (`handle_axis_double_click`). */
  #doubleClick(region: RegionHit): void {
    const view = this.#engine.viewport;
    if (region.region === 'price_axis') this.#show({ ...view, vertical: DEFAULT_VERTICAL });
    if (region.region === 'time_axis') this.#show({ ...view, horizontal: DEFAULT_HORIZONTAL });
  }

  /** Ends `press` where it is. A `cancel` tells the drawing layer it lost the gesture. */
  #endPress(press: Press, how: 'cancel' | 'drop'): void {
    this.#clearTimers(press);
    if (this.#press === press) this.#press = null;
    if (press.owner === 'port' && how === 'cancel') {
      this.#toPort(this.#cancelEvent(press), this.#engine.frame());
    }
    if (press.holding) {
      this.#place(
        press.pointerType === 'touch'
          ? null
          : this.#pointerAt(press.lastX, press.lastY, press.coarse, false),
      );
    }
  }

  /**
   * Drops every press and pinch: the market changed, the tool changed, the window was left. A
   * `cancel` tells the drawing layer it lost its gesture; `drop` is for when it was told already.
   */
  #drop(how: 'cancel' | 'drop'): void {
    const press = this.#press;
    if (press !== null) this.#endPress(press, how);
    this.#secondary = null;
    if (this.#pinch !== null) this.#endPinch();
  }

  #clearTimers(press: Press): void {
    for (const cancel of press.timers.splice(0)) cancel();
  }

  #cancelEvent(press: Press): ChartPointerEvent {
    return {
      ...press.down,
      phase: 'cancel',
      x: press.lastX,
      y: press.lastY,
      button: null,
      pressed: false,
      clickCount: 0,
      time: this.#now(),
    };
  }

  // MARK: Buttons

  /** The chart's own button under a point, once its group is opaque enough to take a press. */
  #buttonAt(x: number, y: number): { readonly id: string; readonly target: ButtonTarget } | null {
    const hit = this.#buttons.at(x, y);
    if (hit === null) return null;
    return this.#buttons.opacity(hit.target, this.#now()) >= CLICKABLE ? hit : null;
  }

  #click(target: ButtonTarget): void {
    if (!target.enabled) return;
    if (target.kind === 'navigation') {
      this.#navigate(target.action);
      this.#refreshPointer();
      return;
    }
    if (target.action === 'toggle_maximize') {
      this.#engine.setMaximizedPane(target.maximized ? null : target.instanceId);
      return;
    }
    this.#engine.emit('paneAction', { instanceId: target.instanceId, action: target.action });
  }

  /** A navigation button, on the viewport the wheel and the drag also drive (`apply_navigation`). */
  #navigate(action: NavAction): void {
    const frame = this.#engine.frame();
    const total = barCount(frame.bars);
    const view = this.#engine.viewport;
    const { visible, rightOffset: offset } = view.horizontal;
    const step = Math.max(Math.floor(visible / 5), 1);
    const maximum = Math.max(total - MIN_VISIBLE_BARS, 0);
    // Sets how many bars are in view, at least one away from the count shown where a rounded
    // factor would stand still (`set_zoom`).
    const zoomTo = (wanted: number, forced: number) =>
      setVisible(
        view.horizontal,
        Math.min(wanted === visible ? forced : wanted, maxVisible(total)),
        total,
      );
    switch (action) {
      case 'zoom_in':
        this.#show({ ...view, horizontal: zoomTo(Math.round(visible * 0.8), visible - 1) });
        return;
      case 'zoom_out':
        this.#show({ ...view, horizontal: zoomTo(Math.round(visible * 1.25), visible + 1) });
        return;
      case 'scroll_left':
        // The chart's right edge moves back in time: older bars come into view.
        this.#show({
          ...view,
          horizontal: { ...view.horizontal, rightOffset: Math.min(offset + step, maximum) },
        });
        return;
      case 'scroll_right':
        // The buttons stop at the newest bar; only a drag goes on into empty space.
        if (offset > 0) {
          this.#show({
            ...view,
            horizontal: { ...view.horizontal, rightOffset: Math.max(offset - step, 0) },
          });
        }
        return;
      case 'reset':
        this.#show(DEFAULT_VIEWPORT);
        return;
    }
  }

  // MARK: The view

  /** Every gesture's edit: a user move, which linked charts follow. */
  #show(viewport: ChartViewport): void {
    const total = barCount(this.#engine.frame().bars);
    this.#engine.moveViewport(
      { horizontal: clampHorizontal(viewport.horizontal, total), vertical: viewport.vertical },
      'user',
    );
  }

  /** Where `x` is across the plot, 0 at its left edge and 1 at its right (`pointer_anchor`). */
  #anchorAt(x: number, frame: FrameState): number {
    return (x - frame.plot.x) / Math.max(frame.plot.width, 1);
  }

  /** Shows `factor` times the bars, the slot at `anchor` staying where it is (`zoom_by`). */
  #zoomBy(factor: number, anchor: number, frame: FrameState): void {
    const view = this.#engine.viewport;
    const { visible } = view.horizontal;
    // The bars shown are whole, so a smooth scroll of less than one bar an event would round
    // away: the unrounded count is kept while it still is the one shown.
    const from = Math.round(this.#zoomExact) === visible ? this.#zoomExact : visible;
    const wanted = from * factor;
    const horizontal = zoomAt(
      view.horizontal,
      Math.round(wanted),
      anchor,
      frame.window.reserved,
      barCount(frame.bars),
    );
    this.#show({ ...view, horizontal });
    this.#zoomExact = Math.round(wanted) === horizontal.visible ? wanted : horizontal.visible;
  }

  /** Shows `factor` times the price range about its centre, as the price axis' drag does. */
  #stretchPrices(factor: number, frame: FrameState): void {
    const { vertical } = this.#engine.viewport;
    const logarithmic = frame.scale?.logarithmic ?? false;
    this.#show({
      ...this.#engine.viewport,
      vertical: stretchVertical(vertical, vertical, factor, logarithmic),
    });
  }

  // MARK: The drawing layer

  /** Hands `event` to the drawing layer and applies its answer. */
  #toPort(event: ChartPointerEvent, frame: FrameState): DrawingResponse | null {
    const port = this.#engine.drawingPort;
    if (port === undefined) return null;
    const response = port.pointer(event, frame);
    this.#apply(response);
    return response;
  }

  /**
   * What the drawing layer made of an event, applied to the chart and told to the app. The
   * commands go first: the app applies them and hands the set back at once, so a new drawing is in
   * the set by the time the selection names it.
   */
  #apply(response: DrawingResponse): void {
    const engine = this.#engine;
    const { armed } = engine.frame().drawings;
    if (response.repaint) engine.repaint(['tool']);
    if (response.scene === true) engine.repaint(['drawings']);
    if (response.commands !== undefined) engine.emit('drawingCommands', response.commands);
    if (!sameIds(response.selection, engine.frame().drawings.selected)) {
      engine.selectDrawings(response.selection);
    }
    engine.setHoveredDrawing(response.hovered);
    this.#portCursor = response.cursor;
    if (response.textEdit !== undefined) engine.emit('textEditRequested', response.textEdit);
    if (response.properties !== undefined) {
      engine.emit('drawingPropertiesRequested', { id: response.properties });
    }
    if (response.toolFinished && armed !== null) engine.emit('toolFinished', { tool: armed });
  }

  /** Opens the context menu for what lies under `event`: a drawing before the chart. */
  #menu(event: ChartPointerEvent, frame: FrameState, region: RegionHit): void {
    const drawing =
      region.region === 'plot' ? (this.#engine.drawingPort?.hitTest(event, frame) ?? null) : null;
    let target: ContextMenuEvent['target'];
    if (drawing !== null) target = { kind: 'drawing', id: drawing };
    else if (region.region === 'plot') target = { kind: 'plot' };
    else if (region.region === 'price_axis') target = { kind: 'price_axis' };
    else if (region.region === 'time_axis') target = { kind: 'time_axis' };
    else if (region.region === 'pane' && region.pane !== undefined) {
      target = { kind: 'pane', instanceId: region.pane };
    } else return;
    const { projection } = frame;
    const timed = region.region !== 'price_axis';
    const time = timed ? projection.timeAt(projection.indexAt(event.x)) : Number.NaN;
    const priced =
      (region.region === 'plot' || region.region === 'price_axis') && frame.scale !== null;
    const price = priced ? projection.priceAt(event.y) : Number.NaN;
    this.#engine.emit('contextMenu', {
      x: event.x,
      y: event.y,
      pointerType: event.pointerType,
      target,
      time: Number.isFinite(time) ? time : null,
      price: Number.isFinite(price) ? price : null,
    });
  }

  // MARK: The pointer on the frame

  #pointerAt(x: number, y: number, coarse: boolean, holding: boolean): FramePointer {
    const hit = regionAt(this.#engine.frame(), x, y);
    return hit.pane === undefined
      ? { x, y, coarse, region: hit.region, holding }
      : { x, y, coarse, region: hit.region, pane: hit.pane, holding };
  }

  /** Puts the pointer on the frame for the crosshair, and tells listeners where it is. */
  #place(pointer: FramePointer | null): void {
    this.#engine.setPointer(pointer);
    const position = pointer === null ? null : this.#position(pointer);
    if (samePosition(position, this.#crosshair)) return;
    this.#crosshair = position;
    this.#engine.emit('crosshairMoved', { position });
  }

  /**
   * The view moved under a pointer that stayed (the wheel, a button, Escape): the crosshair names
   * what is under it now. A pointer move places it itself.
   */
  #refreshPointer(): void {
    const press = this.#press;
    if (press?.holding === true) {
      this.#place(this.#pointerAt(press.lastX, press.lastY, press.coarse, true));
      return;
    }
    const hover = this.#hover;
    if (hover !== null) this.#place(this.#pointerAt(hover.x, hover.y, hover.coarse, false));
  }

  /** The crosshair's place for `pointer`: over the plot or a pane, else none. */
  #position(pointer: FramePointer): CrosshairPosition | null {
    if (pointer.region !== 'plot' && pointer.region !== 'pane') return null;
    const { projection } = this.#engine.frame();
    const index = projection.indexAt(pointer.x);
    const pane: PineInstanceId | null = pointer.region === 'pane' ? (pointer.pane ?? null) : null;
    const price = projection.priceAt(pointer.y, pane ?? undefined);
    const time = projection.timeAt(index);
    if (!(Number.isFinite(index) && Number.isFinite(price) && Number.isFinite(time))) return null;
    return { time, barIndex: Math.floor(index + 0.5), price, pane };
  }

  #pointerFor(frame: FrameState, region: 'plot' | 'pane'): string {
    const css = pointerCss(cursorCaps(frame.cursor).pointer);
    // A pane carries no crosshair of its own, so the dot has nothing to mark there.
    return region === 'pane' && css === 'none' ? 'default' : css;
  }

  #cursorAt(x: number, y: number, frame: FrameState): string {
    if (this.#buttonAt(x, y) !== null) return 'pointer';
    switch (regionAt(frame, x, y).region) {
      case 'plot':
        if (frame.drawings.armed === ZOOM_IN) return 'zoom-in';
        return this.#portCursor ?? this.#pointerFor(frame, 'plot');
      case 'pane':
        return this.#pointerFor(frame, 'pane');
      case 'price_axis':
        return 'ns-resize';
      case 'time_axis':
        return 'ew-resize';
      case 'elsewhere':
        return 'default';
    }
  }

  /** The interaction's own layers read the pointer: they repaint with it. */
  #repaint(): void {
    if (!this.#disposed) this.#engine.repaint(['pointer']);
  }
}
