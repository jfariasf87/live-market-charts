// Ported from DegenView src/model/chart/synthetic/range.rs (GPL-3.0-only).
// Range bars: a bar closes when its high-to-low span reaches the range, whatever time that took.
//
// * A bar that breaks upward closes at `low + range`; one that breaks downward closes at
//   `high - range`. Every finished bar spans exactly the range.
// * The next bar opens where the last one closed, so there are no gaps, and a candle that moves
//   several ranges makes several bars while a quiet one makes none.
// * The bar still short of the range is shown as the live, unconfirmed bar.
import type { Candle } from '@md/protocol/base';
import { clamp } from '../canvas/numbers.ts';
import { fillPricePath, OHLC_SHAPE, type SyntheticBar, tolerance } from './shared.ts';

/** Builds Range bars from `source` (`range::build`). */
export function buildRangeBars(
  source: readonly Candle[],
  range: number,
  forming: number | null,
): SyntheticBar[] {
  if (!(Number.isFinite(range) && range > 0)) {
    return [];
  }
  const slack = tolerance(range);
  const bars: SyntheticBar[] = [];
  let hasCurrent = false;
  let curOpen = 0;
  let curHigh = 0;
  let curLow = 0;
  let curFirstSource = 0;
  let curVolume = 0;
  const path: [number, number, number, number] = [0, 0, 0, 0];

  for (let index = 0; index < source.length; index += 1) {
    const candle = source[index];
    if (candle === undefined) continue;
    if (hasCurrent) {
      curVolume += candle.volume;
    }

    const count = fillPricePath(candle, 'high_low', path);
    for (let step = 0; step < count; step += 1) {
      const price = path[step];
      if (price === undefined) continue;
      if (!hasCurrent) {
        hasCurrent = true;
        curOpen = price;
        curHigh = price;
        curLow = price;
        curFirstSource = index;
        curVolume = candle.volume;
      }

      for (;;) {
        const high = Math.max(curHigh, price);
        const low = Math.min(curLow, price);
        if (high - low < range - slack) {
          curHigh = high;
          curLow = low;
          break;
        }
        const up = price > curHigh;
        const top = up ? curLow + range : curHigh;
        const bottom = up ? curLow : curHigh - range;
        const close = up ? top : bottom;
        const firstCandle = source[curFirstSource];

        bars.push({
          open: curOpen,
          high: top,
          low: bottom,
          close,
          volume: curVolume,
          firstSource: curFirstSource,
          lastSource: index,
          openTime: firstCandle !== undefined ? firstCandle.openTime : candle.openTime,
          closeTime: candle.closeTime,
          confirmed: forming !== index,
          shape: OHLC_SHAPE,
        });

        curOpen = close;
        curHigh = close;
        curLow = close;
        curFirstSource = index;
        curVolume = 0;
      }
    }
  }

  if (hasCurrent && curHigh > curLow) {
    const last = source.length - 1;
    const lastCandle = source[last];
    if (lastCandle !== undefined) {
      const firstCandle = source[curFirstSource];
      bars.push({
        open: curOpen,
        high: curHigh,
        low: curLow,
        close: clamp(lastCandle.close, curLow, curHigh),
        volume: curVolume,
        firstSource: curFirstSource,
        lastSource: last,
        openTime: firstCandle !== undefined ? firstCandle.openTime : lastCandle.openTime,
        closeTime: lastCandle.closeTime,
        confirmed: false,
        shape: OHLC_SHAPE,
      });
    }
  }

  return bars;
}
