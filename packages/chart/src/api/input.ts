// The input a chart's gestures and its drawing layer read: Pointer Events from a mouse, a pen or a
// finger, normalised by the engine into one shape in CSS pixels, and key events as the app passes
// them on. Touch is first-class: nothing here needs hover.

/**
 * Where a pointer event is in its gesture: `down` and `up` for a button or a contact, `move`
 * between them or while hovering, `cancel` when the gesture is taken away (the browser cancelled
 * it, a second finger turned it into a pinch, the window lost focus), `leave` when a hovering
 * pointer left the chart.
 */
export const POINTER_PHASES = ['down', 'move', 'up', 'cancel', 'leave'] as const;
export type PointerPhase = (typeof POINTER_PHASES)[number];

/** `PointerEvent.pointerType`. */
export const POINTER_KINDS = ['mouse', 'pen', 'touch'] as const;
export type PointerKind = (typeof POINTER_KINDS)[number];

/** The buttons: a touch or a pen contact is `primary`, a pen's barrel button `secondary`. */
export const POINTER_BUTTONS = ['primary', 'secondary', 'middle'] as const;
export type PointerButton = (typeof POINTER_BUTTONS)[number];

/** How close in time and space a press must follow the last one to count as its repeat. */
export const CLICK_REPEAT = { ms: 500, px: 6 } as const;

/** One pointer event, normalised. */
export interface ChartPointerEvent {
  readonly phase: PointerPhase;
  /** From the chart host's top-left corner, in CSS pixels. */
  readonly x: number;
  readonly y: number;
  readonly pointerId: number;
  readonly pointerType: PointerKind;
  /** The first finger of a multi-touch, or any mouse or pen. Only primary pointers draw. */
  readonly isPrimary: boolean;
  /**
   * A finger rather than a mouse or a pen: targets grow (a drawing's handles take a 20 px reach,
   * see `@md/drawings/api`).
   */
  readonly coarse: boolean;
  /** On `down` and `up`, the button that changed; `null` otherwise. */
  readonly button: PointerButton | null;
  /** Whether the primary button (a contact, for touch and pen) is held after this event. */
  readonly pressed: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  /** The platform's command key: ⌘ on Apple platforms, Ctrl elsewhere (the magnet's invert key). */
  readonly modKey: boolean;
  /**
   * On `down` and `up`: 1 for a press, 2 for one that follows the last within `CLICK_REPEAT` (a
   * double-click or double-tap), and so on. 0 on every other phase.
   */
  readonly clickCount: number;
  /** When it happened, in milliseconds on the frame clock (`FrameState.now`). */
  readonly time: number;
}

/**
 * A key press, in `KeyboardEvent`'s own names, so the app can pass a DOM event as it is. The keys a
 * chart answers: Escape, Enter, Backspace and Delete.
 */
export interface ChartKeyEvent {
  /** `KeyboardEvent.key`: `'Escape'`, `'Enter'`, `'Backspace'`, `'Delete'`, `'a'`. */
  readonly key: string;
  /** `KeyboardEvent.code`: the key's place on the keyboard (`'KeyA'`). */
  readonly code: string;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
}
