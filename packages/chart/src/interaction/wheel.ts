// Ported from DegenView src/ui/chart/card/navigation.rs (`scroll_and_zoom`) (GPL-3.0-only).
// The wheel and the trackpad as a browser reports them, in one shape, and the factors each turns
// into. egui hands DegenView points and a zoom factor; a browser hands over a `WheelEvent` whose
// units and sizes differ by browser, so the steps are fitted to DegenView's: one notch of a mouse
// wheel zooms as one notch does there.

/** `WheelEvent.deltaMode`: pixels, lines or pages. */
export const DELTA_MODES = { pixel: 0, line: 1, page: 2 } as const;

/**
 * What a line of a line-mode wheel counts as: Firefox's three lines a notch then equal Chrome's
 * 100 px notch.
 */
export const PIXELS_PER_LINE = 100 / 3;

/**
 * The plain wheel's zoom a pixel (`1 - delta.y * 0.004` a point): DegenView's 0.004 a point, a
 * 100 px notch counting as egui's 40-point line, so a notch shows 16 % more or fewer bars.
 */
export const WHEEL_ZOOM_PER_PIXEL = 0.0016;

/**
 * How many pixels of a Ctrl/⌘ wheel make one e-fold of the bars shown. A browser reports a
 * trackpad pinch as a Ctrl wheel whose delta is about 100·ln of the pinch's scale (inferred, not
 * verified), so the bars follow the fingers.
 */
export const PINCH_PIXELS_PER_E = 100;

/** The most one wheel event may zoom by: half or twice the bars (`clamp(0.5, 2.0)`). */
export const WHEEL_FACTOR_LIMITS = { min: 0.5, max: 2 } as const;

/** One wheel event over the chart, in CSS pixels. */
export interface ChartWheelEvent {
  /** From the chart host's top-left corner. */
  readonly x: number;
  readonly y: number;
  /** As `WheelEvent` reports them once in pixels: positive is right and down. */
  readonly deltaX: number;
  readonly deltaY: number;
  /** Ctrl or ⌘ held; a trackpad pinch arrives as a Ctrl wheel. */
  readonly zoom: boolean;
}

/** A `WheelEvent` delta in pixels, whatever its mode; `page` is the plot's height. */
export function wheelPixels(delta: number, mode: number, page: number): number {
  if (!Number.isFinite(delta)) return 0;
  if (mode === DELTA_MODES.line) return delta * PIXELS_PER_LINE;
  if (mode === DELTA_MODES.page) return delta * page;
  return delta;
}

function limited(factor: number): number {
  if (!Number.isFinite(factor)) return 1;
  return Math.min(Math.max(factor, WHEEL_FACTOR_LIMITS.min), WHEEL_FACTOR_LIMITS.max);
}

/**
 * The bars-shown factor of a plain wheel step: wheeling down (a positive delta) shows more bars,
 * wheeling up fewer.
 */
export function wheelFactor(deltaY: number): number {
  return limited(1 + deltaY * WHEEL_ZOOM_PER_PIXEL);
}

/** The bars-shown factor of a Ctrl/⌘ wheel step or a pinch reported as one. */
export function pinchFactor(deltaY: number): number {
  return limited(Math.exp(deltaY / PINCH_PIXELS_PER_E));
}

/**
 * The bars-shown factor of a pinch whose scale went from `before` to `after` (Safari's gesture
 * events): spreading the fingers shows fewer bars.
 */
export function scaleFactor(before: number, after: number): number {
  if (!(before > 0 && after > 0)) return 1;
  return limited(before / after);
}
