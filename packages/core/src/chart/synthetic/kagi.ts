// Ported from DegenView src/model/chart/synthetic/kagi.rs (GPL-3.0-only).
// Kagi: one connected line that changes direction only when price turns back by the reversal
// amount, and changes thickness when it breaks the previous shoulder or waist.
//
// A bar here is one vertical segment (`open` where it starts, `close` where it ends); the
// horizontal step to the next segment is drawn at that level. While price keeps going the same way
// the segment just grows. When it retraces a full reversal amount from the segment's end the
// segment is finished and a new one begins at that end, going the other way.
//
// Thickness (yang/yin): a rising segment turns thick when it passes the previous peak, a falling
// segment turns thin when it passes the previous trough, and until then keeps the thickness it
// had. The first segment is thick if it rises and thin if it falls.
import type { Candle } from '@md/protocol/base';
import type { ConstructionSource } from '@md/protocol/layout';
import { fillPricePath, type SyntheticBar, tolerance } from './shared.ts';

interface Segment {
  start: number;
  end: number;
  rising: boolean;
  thick: boolean;
  /** The level the thickness changed at, within this segment. */
  switchLevel: number | null;
  firstSource: number;
  volume: number;
  lastSource: number;
}

/** Builds Kagi segments from `source` (`kagi::build`). */
export function buildKagiBars(
  source: readonly Candle[],
  reversal: number,
  priceSource: ConstructionSource,
  forming: number | null,
): SyntheticBar[] {
  if (!(Number.isFinite(reversal) && reversal > 0)) {
    return [];
  }
  const slack = tolerance(reversal);
  const finished: Segment[] = [];
  let current: Segment | null = null;
  let reference: number | null = null;
  let lastPeak: number | null = null;
  let lastTrough: number | null = null;
  let volumeSinceSegment = 0;
  let firstSinceSegment: number | null = null;
  const path: [number, number, number, number] = [0, 0, 0, 0];

  for (let index = 0; index < source.length; index += 1) {
    const candle = source[index];
    if (candle === undefined) continue;
    volumeSinceSegment += candle.volume;
    if (firstSinceSegment === null) {
      firstSinceSegment = index;
    }

    const count = fillPricePath(candle, priceSource, path);
    for (let step = 0; step < count; step += 1) {
      const price = path[step];
      if (price === undefined) continue;
      if (reference === null) {
        reference = price;
      }
      const anchor = reference;
      if (current === null) {
        const moved = price - anchor;
        if (Math.abs(moved) >= reversal - slack) {
          current = {
            start: anchor,
            end: price,
            rising: moved > 0,
            thick: moved > 0,
            switchLevel: null,
            firstSource: firstSinceSegment ?? index,
            volume: 0,
            lastSource: index,
          };
        }
      } else {
        const extendsSegment = current.rising ? price > current.end : price < current.end;
        const turned = current.rising
          ? price <= current.end - reversal + slack
          : price >= current.end + reversal - slack;

        if (extendsSegment) {
          current.end = price;
          current.lastSource = index;
          if (current.rising) {
            if (!current.thick && lastPeak !== null && price > lastPeak) {
              current.thick = true;
              current.switchLevel = lastPeak;
            }
          } else if (current.thick && lastTrough !== null && price < lastTrough) {
            current.thick = false;
            current.switchLevel = lastTrough;
          }
        } else if (turned) {
          const rising = !current.rising;
          const thick = current.thick;
          const end = current.end;
          if (current.rising) {
            lastPeak = end;
          } else {
            lastTrough = end;
          }
          // Volume since the last segment closed belongs to the one that closed.
          current.volume = volumeSinceSegment;
          finished.push(current);

          const started: Segment = {
            start: end,
            end: price,
            rising,
            thick,
            switchLevel: null,
            firstSource: index,
            volume: 0,
            lastSource: index,
          };
          // The new segment starts thin or thick as the old one ended; a turn alone does not
          // change it.
          if (started.rising) {
            if (!started.thick && lastPeak !== null && price > lastPeak) {
              started.thick = true;
              started.switchLevel = lastPeak;
            }
          } else if (started.thick && lastTrough !== null && price < lastTrough) {
            started.thick = false;
            started.switchLevel = lastTrough;
          }
          current = started;
          volumeSinceSegment = 0;
          firstSinceSegment = index;
        }
      }
    }
  }

  if (current !== null) {
    current.volume = volumeSinceSegment;
    finished.push(current);
  }

  const count = finished.length;
  const bars: SyntheticBar[] = new Array(count);
  for (let position = 0; position < count; position += 1) {
    const segment = finished[position];
    if (segment === undefined) continue;
    const firstCandle = source[segment.firstSource];
    const lastCandle = source[segment.lastSource];
    bars[position] = {
      open: segment.start,
      high: Math.max(segment.start, segment.end),
      low: Math.min(segment.start, segment.end),
      close: segment.end,
      volume: segment.volume,
      firstSource: segment.firstSource,
      lastSource: segment.lastSource,
      openTime: firstCandle !== undefined ? firstCandle.openTime : 0,
      closeTime: lastCandle !== undefined ? lastCandle.closeTime : 0,
      confirmed: position + 1 < count && forming !== segment.lastSource,
      shape: {
        kind: 'kagi',
        thick: segment.thick,
        switchLevel: segment.switchLevel,
      },
    };
  }
  return bars;
}
