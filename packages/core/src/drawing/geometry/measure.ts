// Ported from DegenView src/model/forecast/measure.rs (GPL-3.0-only).
// The three measurers (Price range, Date range, Date and price range): percentage change, tick
// counts and summed bar volume from real anchor prices and bar indexes, never from pixels.
import type { Candle } from '@md/protocol/base';
import type { DrawingToolId } from '@md/protocol/drawing';
import { clamp, roundHalfAway } from '../../chart/canvas/numbers.ts';
import type { AnyToolId } from '../style/index.ts';

/** Which measurer a tool is (`MeasureKind`). */
export const MEASURE_KINDS = ['price', 'date', 'date_and_price'] as const;
export type MeasureKind = (typeof MEASURE_KINDS)[number];

const MEASURE_KIND_TOOLS: Readonly<Record<MeasureKind, DrawingToolId>> = {
  price: 'price_range',
  date: 'date_range',
  date_and_price: 'date_and_price_range',
};

export function measureKindTool(kind: MeasureKind): DrawingToolId {
  return MEASURE_KIND_TOOLS[kind];
}

export function measureKindOfTool(tool: AnyToolId): MeasureKind | null {
  switch (tool) {
    case 'price_range':
      return 'price';
    case 'date_range':
      return 'date';
    case 'date_and_price_range':
      return 'date_and_price';
    default:
      return null;
  }
}

/** Whether the measurement has a price part (`MeasureKind::has_price`). */
export function measureKindHasPrice(kind: MeasureKind): boolean {
  return kind !== 'date';
}

/** Whether the measurement has a time part (`MeasureKind::has_time`). */
export function measureKindHasTime(kind: MeasureKind): boolean {
  return kind !== 'price';
}

/**
 * The percentage change from `from` to `to`, or `null` when `from` is nothing to measure against
 * (zero or non-finite) or the ratio overflows (`percent_change`).
 */
export function percentChange(from: number, to: number): number | null {
  if (!(Number.isFinite(from) && Number.isFinite(to)) || from === 0) {
    return null;
  }
  const change = ((to - from) / Math.abs(from)) * 100;
  return Number.isFinite(change) ? change : null;
}

/** How many `tick`s there are between two prices, or `null` for an invalid tick (`ticks_between`). */
export function ticksBetween(from: number, to: number, tick: number): number | null {
  if (!(Number.isFinite(from) && Number.isFinite(to) && Number.isFinite(tick)) || tick <= 0) {
    return null;
  }
  const ticks = (to - from) / tick;
  return Number.isFinite(ticks) ? ticks : null;
}

/**
 * The volume of the bars from fractional index `first` to `second` (each rounded half-away to the
 * nearest bar and clamped to `bars`, in either order), both included, or `null` when there are no
 * bars or total volume is zero / non-finite (`volume_over`).
 */
export function volumeOver(
  bars: readonly Pick<Candle, 'volume'>[],
  first: number,
  second: number,
): number | null {
  if (bars.length === 0 || !(Number.isFinite(first) && Number.isFinite(second))) {
    return null;
  }
  const last = bars.length - 1;
  const clampIndex = (index: number): number => clamp(roundHalfAway(index), 0, last);
  const low = clampIndex(Math.min(first, second));
  const high = clampIndex(Math.max(first, second));
  let total = 0;
  for (let i = low; i <= high; i += 1) {
    const bar = bars[i];
    if (bar !== undefined) {
      total += bar.volume;
    }
  }
  return Number.isFinite(total) && total > 0 ? total : null;
}
