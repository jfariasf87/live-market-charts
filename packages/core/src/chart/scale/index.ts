// Ported from DegenView src/model/chart/price_scale.rs (GPL-3.0-only).
// The four price-scale modes of a chart and the maths that tells them apart.
//
// - Regular: the axis shows prices, equal price differences take equal heights.
// - Percent: the axis shows the change from a reference price, `100 * (price - ref) / |ref|`.
// - Indexed to 100: the same, plus 100, so the reference reads `100`.
// - Logarithmic: the axis shows prices, equal ratios take equal heights.
//
// Percent and indexed are linear in the price: they move no pixel, only what the axis, its tags and
// the crosshair say. Every price a chart stores, draws from or sends (drawing anchors, alerts,
// orders) stays a real price; a display value never goes back into any of them.
//
// The reference is the close of the first bar the chart shows, so it follows a pan. This is what
// TradingView's docs say ("the first value on the chart is the base"); that the first bar may be
// cut by the plot's edge and still count is inferred, and no live TradingView chart was compared.
//
// The mode itself is `PriceScaleMode` from `@md/protocol/layout`, whose names are the stored ones
// and whose `PRICE_SCALE_MODES` is the menu order.

import { PRICE_SCALE_MODES, type PriceScaleMode } from '@md/protocol/layout';
import { fixed, groupThousands } from '../../format/index.ts';
import { placesForStep } from '../format/index.ts';

/** The menu's name of each mode. */
export const PRICE_SCALE_MODE_LABEL = {
  regular: 'Regular',
  percent: 'Percent',
  indexed_to_100: 'Indexed to 100',
  logarithmic: 'Logarithmic',
} as const satisfies Record<PriceScaleMode, string>;

/**
 * The mode a stored name stands for, read leniently: a name this version does not know (a newer
 * build's) is Regular, so a DegenView layout always opens. Our own layouts are validated with the
 * protocol's `PriceScaleMode`, which refuses an unknown name instead.
 */
export function priceScaleModeFromName(name: string): PriceScaleMode {
  return PRICE_SCALE_MODES.find((mode) => mode === name) ?? 'regular';
}

/** The legacy on/off log switch older DegenView builds stored. */
export function priceScaleModeFromLogFlag(logarithmic: boolean): PriceScaleMode {
  return logarithmic ? 'logarithmic' : 'regular';
}

/** Whether the axis shows a change from a reference rather than prices. */
export function isRelative(mode: PriceScaleMode): boolean {
  return mode === 'percent' || mode === 'indexed_to_100';
}

export function isLogarithmic(mode: PriceScaleMode): boolean {
  return mode === 'logarithmic';
}

/**
 * What a shortcut for `target` does from `current`: choosing the mode already active goes back to
 * Regular, as TradingView's Alt+P and Alt+L do.
 */
export function toggled(current: PriceScaleMode, target: PriceScaleMode): PriceScaleMode {
  return current === target ? 'regular' : target;
}

/**
 * The reference a close can serve as: a finite, non-zero price. Anything else (no bar yet, a zero
 * close) leaves the scale without one, and the axis shows prices until there is one.
 */
export function referenceFrom(close: number): number | undefined {
  return Number.isFinite(close) && close !== 0 ? close : undefined;
}

/**
 * Whether a logarithmic scale can draw a view whose lowest price is `low`: a logarithm is
 * undefined at zero and below. A view that cannot is drawn linear (and the mode stays chosen, so
 * the log scale returns with the data); a price is never clamped to a tiny positive one.
 */
export function canDrawLogarithmic(low: number): boolean {
  return Number.isFinite(low) && low > 0;
}

/**
 * What the axis reads at `price`. Regular and Logarithmic read the price itself; Percent and
 * Indexed read the change from `reference`, and nothing without one. A result that is not finite
 * is nothing too.
 */
export function display(
  mode: PriceScaleMode,
  reference: number | undefined,
  price: number,
): number | undefined {
  let value: number;
  if (mode === 'regular' || mode === 'logarithmic') {
    value = price;
  } else if (reference === undefined) {
    return undefined;
  } else if (mode === 'percent') {
    value = percent(price, reference);
  } else {
    value = 100 + percent(price, reference);
  }
  return Number.isFinite(value) ? value : undefined;
}

/** The price an axis `value` stands for: `display`'s inverse. */
export function fromDisplay(
  mode: PriceScaleMode,
  reference: number | undefined,
  value: number,
): number | undefined {
  let price: number;
  if (mode === 'regular' || mode === 'logarithmic') {
    price = value;
  } else if (reference === undefined) {
    return undefined;
  } else if (mode === 'percent') {
    price = fromPercent(value, reference);
  } else {
    price = fromPercent(value - 100, reference);
  }
  return Number.isFinite(price) ? price : undefined;
}

/**
 * The change from `reference` in percent. Divided by `|reference|`, so a fall below a negative
 * reference still reads negative.
 */
function percent(price: number, reference: number): number {
  return (100 * (price - reference)) / Math.abs(reference);
}

function fromPercent(change: number, reference: number): number {
  return reference + (change * Math.abs(reference)) / 100;
}

/** An index or a percentage never needs more than this many places. */
const MAX_PLACES = 4;

/**
 * An axis value of a relative mode as text. `step` is the distance to the next tick and gives the
 * places a tick needs; without one (a tag) two are written. Percent always carries its sign and
 * never reads `-0%`; thousands are grouped. Not finite reads `—`.
 */
export function formatRelative(
  mode: PriceScaleMode,
  value: number,
  step: number | undefined,
): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const places = Math.min(step === undefined ? 2 : placesForStep(step), MAX_PLACES);
  const magnitude = fixed(Math.abs(value), places);
  const negative = value < 0 && /[1-9]/.test(magnitude);
  if (mode === 'percent') {
    if (/^[0.]*$/.test(magnitude)) {
      return '0%';
    }
    return `${negative ? '-' : '+'}${groupThousands(magnitude)}%`;
  }
  return `${negative ? '-' : ''}${groupThousands(magnitude)}`;
}
