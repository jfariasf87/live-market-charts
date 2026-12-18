// Ported from DegenView src/model/chart/synthetic/point_figure.rs (GPL-3.0-only).
// Point & Figure: columns of Xs (rising) and Os (falling) on a grid of boxes of one size.
//
// Price falls into box `floor(price / size)`. A column extends while price enters new boxes in its
// direction, and gives way to a column of the other kind once price has retraced `reversal` boxes
// from the column's far end (three by default). The new column starts one box in from the old
// one's end, so a reversal always covers at least `reversal` boxes.
//
// The first column begins when price first leaves the box of the first price read, and includes
// that box. Only the last column can still grow, so it is the one left unconfirmed.
import type { Candle } from '@md/protocol/base';
import type { ConstructionSource } from '@md/protocol/layout';
import { fillPricePath, type SyntheticBar } from './shared.ts';

interface Column {
  rising: boolean;
  low: number;
  high: number;
  firstSource: number;
  lastSource: number;
  volume: number;
}

function boxOf(price: number, size: number): number {
  return Math.floor(price / size + 1e-9);
}

/** Builds Point & Figure columns from `source` (`point_figure::build`). */
export function buildPointFigureBars(
  source: readonly Candle[],
  size: number,
  reversal: number,
  priceSource: ConstructionSource,
  forming: number | null,
): SyntheticBar[] {
  if (!(Number.isFinite(size) && size > 0)) {
    return [];
  }
  const rev = Math.max(Math.trunc(reversal), 1);
  const finished: Column[] = [];
  let current: Column | null = null;
  let anchor: number | null = null;
  let volume = 0;
  let first: number | null = null;
  const path: [number, number, number, number] = [0, 0, 0, 0];

  for (let index = 0; index < source.length; index += 1) {
    const candle = source[index];
    if (candle === undefined) continue;
    volume += candle.volume;
    if (first === null) {
      first = index;
    }

    const count = fillPricePath(candle, priceSource, path);
    for (let step = 0; step < count; step += 1) {
      const price = path[step];
      if (price === undefined) continue;
      const boxed = boxOf(price, size);
      if (!Number.isFinite(boxed)) continue;
      if (anchor === null) {
        anchor = boxed;
      }
      if (current === null) {
        if (boxed !== anchor) {
          current = {
            rising: boxed > anchor,
            low: boxed < anchor ? boxed : anchor,
            high: boxed > anchor ? boxed : anchor,
            firstSource: first ?? index,
            lastSource: index,
            volume: 0,
          };
        }
      } else if (current.rising) {
        if (boxed > current.high) {
          current.high = boxed;
          current.lastSource = index;
        } else if (current.high - boxed >= rev) {
          const end: number = current.high;
          current.volume = volume;
          volume = 0;
          finished.push(current);
          first = index;
          current = {
            rising: false,
            low: boxed,
            high: end - 1,
            firstSource: index,
            lastSource: index,
            volume: 0,
          };
        }
      } else if (boxed < current.low) {
        current.low = boxed;
        current.lastSource = index;
      } else if (boxed - current.low >= rev) {
        const end: number = current.low;
        current.volume = volume;
        volume = 0;
        finished.push(current);
        first = index;
        current = {
          rising: true,
          low: end + 1,
          high: boxed,
          firstSource: index,
          lastSource: index,
          volume: 0,
        };
      }
    }
  }

  if (current !== null) {
    current.volume = volume;
    finished.push(current);
  }

  const count = finished.length;
  const bars: SyntheticBar[] = new Array(count);
  for (let position = 0; position < count; position += 1) {
    const column = finished[position];
    if (column === undefined) continue;
    const bottom = column.low * size;
    const top = (column.high + 1) * size;
    const firstCandle = source[column.firstSource];
    const lastCandle = source[column.lastSource];
    bars[position] = {
      open: column.rising ? bottom : top,
      high: top,
      low: bottom,
      close: column.rising ? top : bottom,
      volume: column.volume,
      firstSource: column.firstSource,
      lastSource: column.lastSource,
      openTime: firstCandle !== undefined ? firstCandle.openTime : 0,
      closeTime: lastCandle !== undefined ? lastCandle.closeTime : 0,
      confirmed: position + 1 < count && forming !== column.lastSource,
      shape: {
        kind: 'column',
        rising: column.rising,
        boxes: column.high - column.low + 1,
      },
    };
  }
  return bars;
}
