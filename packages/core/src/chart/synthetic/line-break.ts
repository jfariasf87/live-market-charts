// Ported from DegenView src/model/chart/synthetic/line_break.rs (GPL-3.0-only).
// Line Break (three-line break by default): a new line forms only when a close breaks out of the
// recent lines, so noise inside them draws nothing.
//
// * Continuation: a close beyond the last line's end adds a line in the same direction, opening at
//   that line's close.
// * Reversal: a close beyond the whole run of the last `lines` lines, on the other side, adds a
//   line the other way, opening at the last line's open.
//
// The first line forms on the first close that differs from the first close, opening there. A
// source candle makes at most one line, from its close.
import type { Candle } from '@md/protocol/base';
import { type BuildResume, OHLC_SHAPE, type SyntheticBar } from './shared.ts';

/**
 * Builds Line Break bars from `source` (`line_break::build`), or with `resume` goes on from its
 * lines: after the last of them a pending one starts empty on its candle, so `resume.from` is the
 * candle after the last line's.
 */
export function buildLineBreakBars(
  source: readonly Candle[],
  lines: number,
  forming: number | null,
  resume?: BuildResume,
): SyntheticBar[] {
  const windowSize = Math.max(Math.trunc(lines), 1);
  const bars: SyntheticBar[] = resume?.bars ?? [];
  const lastKept = bars.at(-1);
  let hasReference = lastKept !== undefined;
  let reference = 0;
  let hasPending = lastKept !== undefined;
  let pendingFirstSource = lastKept?.lastSource ?? 0;
  let pendingVolume = 0;

  for (
    let index = lastKept === undefined ? 0 : (resume?.from ?? 0);
    index < source.length;
    index += 1
  ) {
    const candle = source[index];
    if (candle === undefined) continue;
    if (hasPending) {
      pendingVolume += candle.volume;
    } else {
      hasPending = true;
      pendingFirstSource = index;
      pendingVolume = candle.volume;
    }

    const close = candle.close;
    if (!hasReference) {
      hasReference = true;
      reference = close;
    }

    let nextOpen: number | null = null;
    const count = bars.length;
    if (count === 0) {
      if (close !== reference) {
        nextOpen = reference;
      }
    } else {
      const last = bars[count - 1];
      if (last !== undefined) {
        const start = count > windowSize ? count - windowSize : 0;
        let highest = Number.NEGATIVE_INFINITY;
        let lowest = Number.POSITIVE_INFINITY;
        for (let i = start; i < count; i += 1) {
          const item = bars[i];
          if (item === undefined) continue;
          if (item.high > highest) highest = item.high;
          if (item.low < lowest) lowest = item.low;
        }
        if (last.close > last.open) {
          if (close > last.close) {
            nextOpen = last.close;
          } else if (close < lowest) {
            nextOpen = last.open;
          }
        } else if (close < last.close) {
          nextOpen = last.close;
        } else if (close > highest) {
          nextOpen = last.open;
        }
      }
    }

    if (nextOpen === null) {
      continue;
    }

    const formedFirstSource = hasPending ? pendingFirstSource : index;
    const formedVolume = hasPending ? pendingVolume : candle.volume;
    const firstCandle = source[formedFirstSource];
    const top = nextOpen > close ? nextOpen : close;
    const bottom = nextOpen < close ? nextOpen : close;

    bars.push({
      open: nextOpen,
      high: top,
      low: bottom,
      close,
      volume: formedVolume,
      firstSource: formedFirstSource,
      lastSource: index,
      openTime: firstCandle !== undefined ? firstCandle.openTime : candle.openTime,
      closeTime: candle.closeTime,
      confirmed: forming !== index,
      shape: OHLC_SHAPE,
    });

    hasPending = true;
    pendingFirstSource = index;
    pendingVolume = 0;
  }

  return bars;
}
