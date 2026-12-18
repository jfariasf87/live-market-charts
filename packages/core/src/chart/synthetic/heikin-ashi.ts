// Ported from DegenView src/model/chart/synthetic/heikin_ashi.rs (GPL-3.0-only).
// Heikin Ashi: one smoothed bar per source candle.
//
//   close = (open + high + low + close) / 4
//   open  = (previous open + previous close) / 2      first bar: (open + close) / 2
//   high  = max(high, open, close)
//   low   = min(low, open, close)
//
// The open is recursive, so the series is computed over every loaded candle, never from the
// visible left edge.
import type { Candle } from '@md/protocol/base';
import { type BuildResume, OHLC_SHAPE, type SyntheticBar } from './shared.ts';

/**
 * Builds Heikin Ashi bars from `source` (`heikin_ashi::build`), or with `resume` goes on from its
 * bars: one a candle, so they are the bars of the candles before `resume.from`.
 */
export function buildHeikinAshiBars(
  source: readonly Candle[],
  forming: number | null,
  resume?: BuildResume,
): SyntheticBar[] {
  const count = source.length;
  const kept = resume?.bars.length ?? 0;
  const bars: SyntheticBar[] = resume?.bars ?? new Array(count);
  bars.length = count;
  const last = kept > 0 ? bars[kept - 1] : undefined;
  let prevOpen = last?.open ?? 0;
  let prevClose = last?.close ?? 0;
  for (let index = kept; index < count; index += 1) {
    const bar = source[index];
    if (bar === undefined) continue;
    const close = (bar.open + bar.high + bar.low + bar.close) / 4;
    const open = index === 0 ? (bar.open + bar.close) / 2 : (prevOpen + prevClose) / 2;
    bars[index] = {
      open,
      high: Math.max(bar.high, open, close),
      low: Math.min(bar.low, open, close),
      close,
      volume: bar.volume,
      firstSource: index,
      lastSource: index,
      openTime: bar.openTime,
      closeTime: bar.closeTime,
      confirmed: forming !== index,
      shape: OHLC_SHAPE,
    };
    prevOpen = open;
    prevClose = close;
  }
  return bars;
}
