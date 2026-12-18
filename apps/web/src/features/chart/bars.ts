// Candles as the bar blocks a chart holds (`@md/protocol/base`): `BAR_STRIDE` doubles a bar, in
// `BAR_FIELDS` order, oldest first. The chart copies nothing it is given, so every block is new.
import { BAR_FIELDS, BAR_STRIDE, type Candle } from '@md/protocol/base';

/** `candles` as a new bar block. A forming bar keeps its `UNCONFIRMED_CLOSE_TIME`. */
export function barBlock(candles: readonly Candle[]): Float64Array {
  const block = new Float64Array(candles.length * BAR_STRIDE);
  candles.forEach((candle, bar) => {
    BAR_FIELDS.forEach((field, offset) => {
      block[bar * BAR_STRIDE + offset] = candle[field];
    });
  });
  return block;
}

/** The index of the first of the ascending `candles` that opens at or after `time`. */
export function firstFrom(candles: readonly Candle[], time: number): number {
  let low = 0;
  let high = candles.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const candle = candles[middle];
    if (candle !== undefined && candle.openTime < time) low = middle + 1;
    else high = middle;
  }
  return low;
}
