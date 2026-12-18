// Ported from DegenView src/model/chart/synthetic/renko.rs (GPL-3.0-only).
// Renko: bricks of a fixed size that form when price moves a full brick beyond the last one.
//
// * A brick continues the trend when price travels one box past the last brick's close.
// * It reverses only after price travels one box past the last brick's open, i.e. two boxes from
//   the close, so small reversals do not draw.
// * One source candle can form several bricks (a run) or none.
//
// The first brick is measured from the first price read (the first close, or the first open with
// the high/low source). Only bricks price has completed exist, and the ones a still-forming candle
// has completed so far are unconfirmed. With `wicks`, a brick's wick reaches the highest high and
// lowest low of the candles since the previous brick.
import type { Candle } from '@md/protocol/base';
import type { ConstructionSource } from '@md/protocol/layout';
import {
  type BuildResume,
  fillPricePath,
  OHLC_SHAPE,
  type SyntheticBar,
  tolerance,
} from './shared.ts';

/**
 * Builds Renko bricks from `source` (`renko::build`), or with `resume` goes on from its bricks:
 * the state after the last of them is that brick and a pending one starting empty on its candle,
 * so `resume.from` is the candle after the last brick's.
 */
export function buildRenkoBars(
  source: readonly Candle[],
  size: number,
  priceSource: ConstructionSource,
  wicks: boolean,
  forming: number | null,
  resume?: BuildResume,
): SyntheticBar[] {
  if (!(Number.isFinite(size) && size > 0)) {
    return [];
  }
  const slack = tolerance(size);
  const bars: SyntheticBar[] = resume?.bars ?? [];
  const lastKept = bars.at(-1);
  let hasLast = lastKept !== undefined;
  let lastOpen = lastKept?.open ?? 0;
  let lastClose = lastKept?.close ?? 0;
  let hasReference = lastKept !== undefined;
  let reference = 0;
  // After a brick, a further one starts empty: no volume, its extremes the brick's close.
  let hasPending = lastKept !== undefined;
  let pendingFirstSource = lastKept?.lastSource ?? 0;
  let pendingVolume = 0;
  let pendingHigh = lastClose;
  let pendingLow = lastClose;
  const path: [number, number, number, number] = [0, 0, 0, 0];

  for (
    let index = lastKept === undefined ? 0 : (resume?.from ?? 0);
    index < source.length;
    index += 1
  ) {
    const candle = source[index];
    if (candle === undefined) continue;
    if (hasPending) {
      pendingVolume += candle.volume;
      if (candle.high > pendingHigh) pendingHigh = candle.high;
      if (candle.low < pendingLow) pendingLow = candle.low;
    } else {
      hasPending = true;
      pendingFirstSource = index;
      pendingVolume = candle.volume;
      pendingHigh = candle.high;
      pendingLow = candle.low;
    }

    const count = fillPricePath(candle, priceSource, path);
    for (let step = 0; step < count; step += 1) {
      const price = path[step];
      if (price === undefined) continue;
      if (!hasReference) {
        hasReference = true;
        reference = price;
      }
      const anchor = reference;
      for (;;) {
        let nextOpen: number;
        let nextClose: number;
        if (!hasLast) {
          if (price >= anchor + size - slack) {
            nextOpen = anchor;
            nextClose = anchor + size;
          } else if (price <= anchor - size + slack) {
            nextOpen = anchor;
            nextClose = anchor - size;
          } else {
            break;
          }
        } else if (lastClose > lastOpen) {
          if (price >= lastClose + size - slack) {
            nextOpen = lastClose;
            nextClose = lastClose + size;
          } else if (price <= lastOpen - size + slack) {
            nextOpen = lastOpen;
            nextClose = lastOpen - size;
          } else {
            break;
          }
        } else if (price <= lastClose - size + slack) {
          nextOpen = lastClose;
          nextClose = lastClose - size;
        } else if (price >= lastOpen + size - slack) {
          nextOpen = lastOpen;
          nextClose = lastOpen + size;
        } else {
          break;
        }

        const formedFirstSource = hasPending ? pendingFirstSource : index;
        const formedVolume = hasPending ? pendingVolume : candle.volume;
        const formedHigh = hasPending ? pendingHigh : candle.high;
        const formedLow = hasPending ? pendingLow : candle.low;
        const top = Math.max(nextOpen, nextClose);
        const bottom = Math.min(nextOpen, nextClose);
        const firstCandle = source[formedFirstSource];

        bars.push({
          open: nextOpen,
          high: wicks ? Math.max(top, formedHigh) : top,
          low: wicks ? Math.min(bottom, formedLow) : bottom,
          close: nextClose,
          volume: formedVolume,
          firstSource: formedFirstSource,
          lastSource: index,
          openTime: firstCandle !== undefined ? firstCandle.openTime : candle.openTime,
          closeTime: candle.closeTime,
          confirmed: forming !== index,
          shape: OHLC_SHAPE,
        });

        hasLast = true;
        lastOpen = nextOpen;
        lastClose = nextClose;
        // A further brick of the same candle starts empty: its volume and extremes went with the
        // first.
        hasPending = true;
        pendingFirstSource = index;
        pendingVolume = 0;
        pendingHigh = nextClose;
        pendingLow = nextClose;
      }
    }
  }
  return bars;
}
