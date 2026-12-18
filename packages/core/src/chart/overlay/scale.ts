// Ported from DegenView src/model/overlay/scale.rs (GPL-3.0-only).
// How an overlay's values become heights. One engine for every overlay, so no painter repeats the
// arithmetic. Pure.
//
// - Main scale: the overlay is *rebased* onto the main series. Its first visible value is the
//   baseline and is drawn at the main series' reference price (the close of the first shown bar),
//   then scaled by the ratio, `reference * value / baseline`. On the chart's Percent or Indexed
//   axis that reads as the overlay's own percent change from its first visible value, which is
//   what TradingView's "Same % scale" shows (both series start at 0% on the first visible bar). A
//   ratio is multiplicative, so the logarithmic axis works unchanged.
// - Own scale: the group's visible values are fitted to the plot height with a margin. No axis is
//   drawn; the value is in the tag and the legend.
// - Price (ours, not DegenView's): the value is drawn at itself on the chart's axis, for the same
//   asset on another exchange.
//
// The baseline follows the first *visible* value of the overlay, so it moves with a pan. When an
// overlay has no value at the first visible bar, its own first visible value is the baseline.
import type { OverlayId, OverlayScale, PriceScaleMode } from '@md/protocol/layout';
import { display } from '../scale/index.ts';

/** `f64::MIN_POSITIVE`, the smallest normal double. */
const MIN_POSITIVE = 2 ** -1022;

/**
 * The first value in `visible` that a ratio can use (`baseline`). `null` when there is none: the
 * overlay has no baseline and is not drawn on the main scale.
 */
export function baseline(visible: readonly (number | null)[]): number | null {
  for (const value of visible) {
    if (value !== null && Number.isFinite(value) && value > 0) {
      return value;
    }
  }
  return null;
}

/** `value` rebased so `base` sits at `reference` (the main series' reference price; `rebase`). */
export function rebase(value: number, base: number, reference: number): number {
  return (reference * value) / base;
}

/**
 * What the legend and crosshair read for a main-scale overlay: its change in the chart's mode
 * (percent, or indexed), else the real price (`legend_value`).
 */
export function legendValue(mode: PriceScaleMode, base: number | null, value: number): number {
  if (mode === 'percent' || mode === 'indexed_to_100') {
    return display(mode, base ?? undefined, value) ?? value;
  }
  return value;
}

/** The fit of an own-scale group: a price range mapped to the plot's height (`OwnFit`). */
export interface OwnFit {
  readonly low: number;
  readonly high: number;
}

/** Share of the plot height left empty above and below an own-scale group (`OWN_MARGIN`). */
export const OWN_MARGIN = 0.08;

/**
 * The range of every value of `groups` (each a visible slice), or `null` when there is none
 * (`OwnFit::of`). A flat group (one value, or all equal) gets a small range around it so it draws
 * as a level line in the middle instead of dividing by zero.
 */
export function ownFitOf(groups: readonly (readonly (number | null)[])[]): OwnFit | null {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const slice of groups) {
    for (const value of slice) {
      if (value !== null && Number.isFinite(value)) {
        if (value < low) {
          low = value;
        }
        if (value > high) {
          high = value;
        }
      }
    }
  }
  if (!(Number.isFinite(low) && Number.isFinite(high))) {
    return null;
  }
  if (high - low <= Number.EPSILON * Math.max(Math.abs(high), 1)) {
    const pad = Math.max(Math.abs(high) * 0.01, MIN_POSITIVE);
    return { low: low - pad, high: high + pad };
  }
  return { low, high };
}

/**
 * Where `value` sits in the plot (`OwnFit::fraction`): `0` at the bottom edge, `1` at the top,
 * after the margin. Not clamped, so a value outside the fit leaves the plot and is clipped.
 */
export function ownFitFraction(fit: OwnFit, value: number): number {
  const t = (value - fit.low) / (fit.high - fit.low);
  return OWN_MARGIN + t * (1 - 2 * OWN_MARGIN);
}

/**
 * How one overlay's values become heights this frame (`Mapping`). `price` (not in DegenView) is
 * the chart's axis at the value itself.
 */
export type OverlayMapping =
  | { readonly kind: 'unmapped' }
  | { readonly kind: 'main'; readonly baseline: number; readonly reference: number }
  | { readonly kind: 'price' }
  | { readonly kind: 'own'; readonly fit: OwnFit };

/** The price on the chart's axis a value on the chart's scale is drawn at (`Mapping::rebased`). */
export function rebasedValue(mapping: OverlayMapping, value: number): number | null {
  if (mapping.kind === 'price') return value;
  return mapping.kind === 'main' ? rebase(value, mapping.baseline, mapping.reference) : null;
}

/** One input entry to `overlayMappings`. */
export interface OverlayMappingInput {
  readonly scale: OverlayScale;
  readonly values: readonly (number | null)[];
}

/**
 * The mappings of a frame's overlays, in order (`mappings`). Each item is an overlay's scale and
 * its values on the bars in view. `reference` is the main series' reference price (the close of
 * the first bar shown); without one a main-scale overlay is unmapped.
 */
export function overlayMappings(
  items: readonly OverlayMappingInput[],
  reference: number | null,
): OverlayMapping[] {
  const groups = new Map<OverlayId, (readonly (number | null)[])[]>();
  for (const item of items) {
    if (item.scale.kind === 'own') {
      const existing = groups.get(item.scale.group);
      if (existing !== undefined) {
        existing.push(item.values);
      } else {
        groups.set(item.scale.group, [item.values]);
      }
    }
  }
  const fits = new Map<OverlayId, OwnFit | null>();
  for (const [group, slices] of groups) {
    fits.set(group, ownFitOf(slices));
  }
  return items.map((item): OverlayMapping => {
    if (item.scale.kind === 'price') return { kind: 'price' };
    if (item.scale.kind === 'main') {
      const base = baseline(item.values);
      if (reference !== null && Number.isFinite(reference) && reference !== 0 && base !== null) {
        return { kind: 'main', baseline: base, reference };
      }
      return { kind: 'unmapped' };
    }
    const fit = fits.get(item.scale.group) ?? null;
    return fit !== null ? { kind: 'own', fit } : { kind: 'unmapped' };
  });
}
