// Candles to the bar block they travel in (`@md/protocol/base`: `BAR_STRIDE` doubles a bar, in
// `BAR_FIELDS` order) and back.
import { BAR_FIELDS, BAR_STRIDE, type Candle } from '@md/protocol/base';

/** `candles` as a bar block, oldest first. A forming bar keeps its `UNCONFIRMED_CLOSE_TIME`. */
export function toBarBlock(candles: readonly Candle[]): Float64Array {
  const block = new Float64Array(candles.length * BAR_STRIDE);
  candles.forEach((candle, bar) => {
    BAR_FIELDS.forEach((field, offset) => {
      block[bar * BAR_STRIDE + offset] = candle[field];
    });
  });
  return block;
}

/** The candles of a bar block. A trailing partial bar is an error, not a bar. */
export function fromBarBlock(block: Float64Array): Candle[] {
  if (block.length % BAR_STRIDE !== 0) {
    throw new RangeError(
      `A bar block holds ${BAR_STRIDE} values a bar; ${block.length} values are not whole bars.`,
    );
  }
  const candles: Candle[] = [];
  for (let start = 0; start < block.length; start += BAR_STRIDE) {
    const value = (offset: number): number => block[start + offset] ?? Number.NaN;
    candles.push({
      openTime: value(0),
      closeTime: value(1),
      open: value(2),
      high: value(3),
      low: value(4),
      close: value(5),
      volume: value(6),
    });
  }
  return candles;
}
