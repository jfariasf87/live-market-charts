// Ported from DegenView src/ui/drawing/layer/snap.rs and src/model/drawings/tool.rs (`MagnetMode`,
// GPL-3.0-only).
// Magnet mode cycling/inversion and pure projection-free snapping of a screen point to a bar's
// open, high, low or close.
import type { Candle } from '@md/protocol/base';
import type { Anchor } from '@md/protocol/drawing';

/** How a drawing's anchors snap to the bars' open, high, low and close (`MagnetMode`). */
export const MAGNET_MODES = ['off', 'weak', 'strong'] as const;
export type MagnetMode = (typeof MAGNET_MODES)[number];

/** How near (px) the pointer must be to a price of a bar for the weak magnet to take it. */
export const WEAK_MAGNET_RADIUS = 20;

const MAGNET_LABELS: Readonly<Record<MagnetMode, string>> = {
  off: 'Magnet off',
  weak: 'Weak magnet',
  strong: 'Strong magnet',
};

/** Display label for `mode` (`MagnetMode::label`). */
export function magnetModeLabel(mode: MagnetMode): string {
  return MAGNET_LABELS[mode];
}

/** The next mode when the toolbar button is clicked (`MagnetMode::next`). */
export function nextMagnetMode(mode: MagnetMode): MagnetMode {
  switch (mode) {
    case 'off':
      return 'weak';
    case 'weak':
      return 'strong';
    case 'strong':
      return 'off';
  }
}

/**
 * The mode in force while the invert key (Ctrl/⌘) is held (`MagnetMode::inverted`):
 * turns the magnet on (weak) when off, and off when on.
 */
export function invertMagnetMode(mode: MagnetMode, held: boolean): MagnetMode {
  if (!held) return mode;
  return mode === 'off' ? 'weak' : 'off';
}

/** A 2D point in logical screen pixels. */
export type ScreenPoint = { readonly x: number; readonly y: number };

/** The bar fields the magnet reads (`openTime` and OHLC). */
export type MagnetBar = Pick<Candle, 'openTime' | 'open' | 'high' | 'low' | 'close'>;

/** Projection-free inputs for snapping a pointer to one bar. */
export type SnapToBarOptions = {
  /** Projected x coordinate of `bar.openTime`, in logical pixels. */
  readonly barX: number;
  /** Projects a price to a screen y coordinate, in logical pixels. */
  readonly priceToY: (price: number) => number;
  /** Active magnet mode. */
  readonly mode: MagnetMode;
  /** Distance threshold in pixels for weak mode. Defaults to `WEAK_MAGNET_RADIUS` (20). */
  readonly weakRadius?: number;
};

/**
 * Rounds a fractional bar index (matching Rust's `f64::round`, half away from zero) and checks
 * whether it lands on a real bar in `0..barCount`. Returns `undefined` outside the data or for
 * non-finite values.
 */
export function nearestBarIndex(fractionalIndex: number, barCount: number): number | undefined {
  if (!Number.isFinite(fractionalIndex) || barCount <= 0) return undefined;
  const rounded = Math.sign(fractionalIndex) * Math.round(Math.abs(fractionalIndex));
  if (rounded < 0 || rounded >= barCount) return undefined;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Snaps `point` to the nearest of `bar`'s open, high, low or close under `mode`, or returns
 * `undefined` when it stays where it is (magnet off, non-finite coordinates, no finite OHLC
 * projection, or — in weak mode — farther than `weakRadius` pixels from the snapped point).
 */
export function snapToBar(
  point: ScreenPoint,
  bar: MagnetBar,
  options: SnapToBarOptions,
): Anchor | undefined {
  const { barX, priceToY, mode, weakRadius = WEAK_MAGNET_RADIUS } = options;
  // `snap.rs` does not check the pointer or the bar's x: with a NaN there every distance ties
  // and it snaps to the open, an anchor the pointer never chose. Here that is no snap.
  if (
    mode === 'off' ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !Number.isFinite(barX)
  ) {
    return undefined;
  }

  const candidates = [bar.open, bar.high, bar.low, bar.close];
  let bestPrice: number | undefined;
  let bestY = Number.NaN;
  let bestDy = Number.POSITIVE_INFINITY;

  for (const price of candidates) {
    if (!Number.isFinite(price)) continue;
    const y = priceToY(price);
    if (!Number.isFinite(y)) continue;
    const dy = Math.abs(y - point.y);
    if (dy < bestDy) {
      bestDy = dy;
      bestPrice = price;
      bestY = y;
    }
  }

  if (bestPrice === undefined) return undefined;

  if (mode === 'weak') {
    const distance = Math.hypot(barX - point.x, bestY - point.y);
    if (!Number.isFinite(distance) || distance > weakRadius) {
      return undefined;
    }
  }

  return { time: bar.openTime, price: bestPrice };
}
