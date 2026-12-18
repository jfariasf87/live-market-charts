// The browser's side of a chart's input: Pointer Events from a mouse, a pen or a finger, the
// wheel, Safari's trackpad pinch, the context menu and the window's focus, turned into the
// interaction's calls in the shape `@md/chart/api`'s input contract gives them. Nothing here
// decides what a gesture does; it measures, counts clicks and keeps the browser's own gestures
// (scrolling, page zoom, text selection, the long-press callout) off the chart.
import {
  type ChartPointerEvent,
  CLICK_REPEAT,
  type PointerButton,
  type PointerKind,
  type PointerPhase,
} from '../api/index.ts';
import type { Interaction } from './gestures.ts';
import { wheelPixels } from './wheel.ts';

/** The fields of a DOM `PointerEvent` the chart reads. */
export interface PointerLike {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;
  /** The button that changed (0 primary, 1 middle, 2 secondary, -1 none). */
  readonly button: number;
  /** The buttons held after the event, as a bit set (1 primary, 2 secondary, 4 middle). */
  readonly buttons: number;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

const BUTTON_NAMES: Readonly<Record<number, PointerButton>> = {
  0: 'primary',
  1: 'middle',
  2: 'secondary',
};

/** The bit `PointerEvent.buttons` holds for a `button` number. */
const BUTTON_BITS: Readonly<Record<number, number>> = { 0: 1, 1: 4, 2: 2 };

/** `PointerEvent.pointerType`, an unknown kind read as a mouse. */
export function pointerKind(type: string): PointerKind {
  return type === 'touch' || type === 'pen' ? type : 'mouse';
}

/** Counts presses that follow each other within `CLICK_REPEAT`: a double click, a double tap. */
export class ClickCounter {
  #last: { kind: PointerKind; x: number; y: number; time: number; count: number } | null = null;

  /** The count of a press at `(x, y)` at `time`: 1, or one more than the last press it repeats. */
  press(kind: PointerKind, x: number, y: number, time: number): number {
    const last = this.#last;
    const repeat =
      last !== null &&
      last.kind === kind &&
      time - last.time <= CLICK_REPEAT.ms &&
      Math.hypot(x - last.x, y - last.y) <= CLICK_REPEAT.px;
    const count = repeat ? last.count + 1 : 1;
    this.#last = { kind, x, y, time, count };
    return count;
  }
}

/** What a normalised event needs besides the DOM event. */
export interface NormaliseOptions {
  /** The host's top-left corner, in client pixels. */
  readonly left: number;
  readonly top: number;
  readonly clickCount: number;
  /** On the frame clock. */
  readonly time: number;
  /** An Apple platform: ⌘ is the command key, and ⌃-click is a right-click. */
  readonly apple: boolean;
  /** The button that changed, when it is not the event's own (a chorded press). */
  readonly button?: number;
}

/** `event` in the chart's shape (`ChartPointerEvent`). */
export function chartPointerEvent(
  event: PointerLike,
  phase: PointerPhase,
  options: NormaliseOptions,
): ChartPointerEvent {
  const kind = pointerKind(event.pointerType);
  let button: PointerButton | null = null;
  if (phase === 'down' || phase === 'up') {
    button = BUTTON_NAMES[options.button ?? event.button] ?? null;
    // ⌃-click is an Apple mouse's right-click.
    if (options.apple && kind === 'mouse' && button === 'primary' && event.ctrlKey) {
      button = 'secondary';
    }
  }
  return {
    phase,
    x: event.clientX - options.left,
    y: event.clientY - options.top,
    pointerId: event.pointerId,
    pointerType: kind,
    isPrimary: event.isPrimary,
    coarse: kind === 'touch',
    button,
    pressed: (event.buttons & 1) !== 0,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    modKey: options.apple ? event.metaKey : event.ctrlKey,
    clickCount: phase === 'down' || phase === 'up' ? options.clickCount : 0,
    time: options.time,
  };
}

/** Whether the browser runs on an Apple platform. */
export function isApplePlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform);
}

/** Safari's trackpad pinch (`GestureEvent`, not in the DOM types). */
interface GestureLike extends Event {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
}

/** What the listener is made with. */
export interface InputListenerOptions {
  /** The frame clock: the engine's. */
  readonly now: () => number;
  /** Default: read from `navigator.platform`. */
  readonly apple?: boolean;
  /**
   * The chart is only looked at (`InteractionOptions.look`): the page keeps its vertical scroll,
   * the wheel and the pinch, except while a finger is held still on the chart for the values.
   */
  readonly look?: boolean;
}

/**
 * Listens to `host` for the chart's input and hands it to `interaction`; the function returned
 * stops listening and gives the host its styles back. A press is captured, so its moves and its
 * release reach the chart wherever they happen; a release outside the window or a lost focus
 * still ends it.
 */
export function listenForInput(
  host: HTMLElement,
  interaction: Interaction,
  options: InputListenerOptions,
): () => void {
  const view = host.ownerDocument.defaultView;
  const apple = options.apple ?? isApplePlatform(view?.navigator.platform ?? '');
  const clicks = new ClickCounter();
  /** Each primary press's count, for its release. */
  const counts = new Map<number, number>();
  /** The pointers with a button or a contact down on the chart. */
  const held = new Set<number>();
  const style = host.style;
  const kept = {
    touchAction: style.touchAction,
    userSelect: style.userSelect,
    webkitUserSelect: style.getPropertyValue('-webkit-user-select'),
    webkitTouchCallout: style.getPropertyValue('-webkit-touch-callout'),
    cursor: style.cursor,
    title: host.title,
  };
  // Every touch gesture over the chart is the chart's: no scroll, no page zoom, no callout. A chart
  // only looked at leaves the page its vertical scroll.
  style.touchAction = options.look === true ? 'pan-y' : 'none';
  style.userSelect = 'none';
  style.setProperty('-webkit-user-select', 'none');
  style.setProperty('-webkit-touch-callout', 'none');

  const show = (): void => {
    const cursor = interaction.cursor();
    if (style.cursor !== cursor) style.cursor = cursor;
    const tip = interaction.tooltip() ?? '';
    if (host.title !== tip) host.title = tip;
  };

  const send = (event: PointerEvent, phase: PointerPhase, button?: number): void => {
    const box = host.getBoundingClientRect();
    const time = options.now();
    const changed = button ?? event.button;
    let clickCount = 0;
    if (phase === 'down' && changed === 0) {
      clickCount = clicks.press(
        pointerKind(event.pointerType),
        event.clientX - box.left,
        event.clientY - box.top,
        time,
      );
      counts.set(event.pointerId, clickCount);
    } else if (phase === 'up' && changed === 0) {
      clickCount = counts.get(event.pointerId) ?? 1;
      counts.delete(event.pointerId);
    }
    const normalised = chartPointerEvent(event, phase, {
      left: box.left,
      top: box.top,
      clickCount,
      time,
      apple,
      ...(button === undefined ? {} : { button }),
    });
    interaction.pointer(normalised);
    show();
  };

  const onDown = (event: PointerEvent): void => {
    held.add(event.pointerId);
    try {
      host.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser no longer tracks: its release will not come, the blur ends it.
    }
    send(event, 'down');
  };
  const onMove = (event: PointerEvent): void => {
    // Another button pressed or let go while one is held arrives as a move (Pointer Events'
    // chorded buttons): it is a press or a release of that button.
    if (event.button >= 0 && held.has(event.pointerId)) {
      const bit = BUTTON_BITS[event.button] ?? 0;
      send(event, (event.buttons & bit) !== 0 ? 'down' : 'up', event.button);
      return;
    }
    send(event, 'move');
  };
  const onUp = (event: PointerEvent): void => {
    held.delete(event.pointerId);
    send(event, 'up');
  };
  const onCancel = (event: PointerEvent): void => {
    held.delete(event.pointerId);
    counts.delete(event.pointerId);
    send(event, 'cancel');
  };
  const onLostCapture = (event: PointerEvent): void => {
    if (!held.delete(event.pointerId)) return;
    counts.delete(event.pointerId);
    send(event, 'cancel');
  };
  const onLeave = (event: PointerEvent): void => {
    if (event.pointerType === 'touch' || held.has(event.pointerId)) return;
    send(event, 'leave');
  };
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const box = host.getBoundingClientRect();
    interaction.wheel({
      x: event.clientX - box.left,
      y: event.clientY - box.top,
      deltaX: wheelPixels(event.deltaX, event.deltaMode, box.height),
      deltaY: wheelPixels(event.deltaY, event.deltaMode, box.height),
      zoom: event.ctrlKey || event.metaKey,
    });
    show();
  };
  const onMenu = (event: Event): void => {
    // The chart has its own menu (`contextMenu`), and a long touch is its long press.
    event.preventDefault();
  };
  let scale = 1;
  const onGestureStart = (event: Event): void => {
    event.preventDefault();
    scale = (event as GestureLike).scale || 1;
  };
  const onGestureChange = (event: Event): void => {
    event.preventDefault();
    const gesture = event as GestureLike;
    const box = host.getBoundingClientRect();
    const next = gesture.scale || scale;
    interaction.trackpadPinch(gesture.clientX - box.left, gesture.clientY - box.top, scale, next);
    scale = next;
    show();
  };
  const onTouchMove = (event: Event): void => {
    // A finger held still for the values moves the crosshair, not the page.
    if (event.cancelable && interaction.holding()) event.preventDefault();
  };
  const onBlur = (): void => {
    held.clear();
    counts.clear();
    interaction.blur();
    show();
  };

  const pointers: [string, (event: never) => void, AddEventListenerOptions?][] = [
    ['pointerdown', onDown],
    ['pointermove', onMove],
    ['pointerup', onUp],
    ['pointercancel', onCancel],
    ['lostpointercapture', onLostCapture],
    ['pointerleave', onLeave],
    ['contextmenu', onMenu],
  ];
  const listeners: [string, (event: never) => void, AddEventListenerOptions?][] =
    options.look === true
      ? [...pointers, ['touchmove', onTouchMove, { passive: false }]]
      : [
          ...pointers,
          ['wheel', onWheel, { passive: false }],
          ['gesturestart', onGestureStart, { passive: false }],
          ['gesturechange', onGestureChange, { passive: false }],
          ['gestureend', onMenu, { passive: false }],
        ];
  for (const [type, listener, settings] of listeners) {
    host.addEventListener(type, listener as EventListener, settings);
  }
  view?.addEventListener('blur', onBlur);
  show();

  return () => {
    for (const [type, listener, settings] of listeners) {
      host.removeEventListener(type, listener as EventListener, settings);
    }
    view?.removeEventListener('blur', onBlur);
    style.touchAction = kept.touchAction;
    style.userSelect = kept.userSelect;
    style.setProperty('-webkit-user-select', kept.webkitUserSelect);
    style.setProperty('-webkit-touch-callout', kept.webkitTouchCallout);
    style.cursor = kept.cursor;
    host.title = kept.title;
  };
}
