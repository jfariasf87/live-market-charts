// Ported from DegenView src/service/market/candles.rs (GPL-3.0-only).
// Candle clean-up shared by every provider, so one market looks the same whichever source serves
// it. Bucket boundaries, folds and gap filling are `@md/core/market/bucket`.
import type { Candle } from '@md/protocol/base';

/**
 * What every provider's candles pass through: ascending by open time, one candle per open time
 * (the later one wins), no non-finite prices or open times at or before the epoch, and a range
 * that holds its own open and close. A volume that is not finite becomes 0. Zero and negative
 * prices stay: a prediction market's price reaches 0. The input is left as it is.
 */
export function normalizeCandles(candles: readonly Candle[]): Candle[] {
  const kept = candles
    .filter(
      (candle) =>
        candle.openTime > 0 &&
        Number.isFinite(candle.open) &&
        Number.isFinite(candle.high) &&
        Number.isFinite(candle.low) &&
        Number.isFinite(candle.close),
    )
    // A stable sort keeps duplicates in arrival order, so the later one comes last.
    .sort((a, b) => a.openTime - b.openTime);
  const out: Candle[] = [];
  for (const candle of kept) {
    const repaired: Candle = {
      ...candle,
      high: Math.max(candle.high, candle.open, candle.close),
      low: Math.min(candle.low, candle.open, candle.close),
      volume: Number.isFinite(candle.volume) ? candle.volume : 0,
    };
    if (out.at(-1)?.openTime === candle.openTime) {
      out[out.length - 1] = repaired;
    } else {
      out.push(repaired);
    }
  }
  return out;
}
