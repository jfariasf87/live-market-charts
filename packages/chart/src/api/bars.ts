// Reading a bar block (`@md/protocol/base`: `BAR_STRIDE` doubles a bar, in `BAR_FIELDS` order,
// oldest first), the form a chart holds its bars, its overlays' bars and its constructed bars in.
import type { BAR_FIELDS, Candle } from '@md/protocol/base';
import { BAR_STRIDE } from '@md/protocol/base';

/**
 * Where each field of a bar sits in a bar block: bar `i`'s close is
 * `block[i * BAR_STRIDE + BAR_OFFSET.close]`.
 */
export const BAR_OFFSET = {
  openTime: 0,
  closeTime: 1,
  open: 2,
  high: 3,
  low: 4,
  close: 5,
  volume: 6,
} as const satisfies Readonly<Record<(typeof BAR_FIELDS)[number], number>>;

/** How many whole bars `block` holds. */
export function barCount(block: Float64Array): number {
  return Math.floor(block.length / BAR_STRIDE);
}

/**
 * `block` as a read-only list of candles, each read from the block when it is indexed: what core's
 * maths over `readonly Candle[]` (a linked chart's `TimeAxis`, a compared market's `align`) takes,
 * without copying a history of 100k bars on every tick. Only `length` and indexing read the block;
 * every other array method works through them.
 */
export function barList(block: Float64Array): readonly Candle[] {
  const count = barCount(block);
  return new Proxy<Candle[]>([], {
    get(target, key, receiver) {
      if (key === 'length') return count;
      if (typeof key === 'string') {
        const first = key.charCodeAt(0);
        // An index is a digit string; anything else is the empty array's own property.
        if (first >= 48 && first <= 57) {
          const index = Number(key);
          if (Number.isInteger(index) && index < count) return barAt(block, index) ?? undefined;
        }
      }
      return Reflect.get(target, key, receiver);
    },
  });
}

/** Bar `index` of `block`, or `null` when there is none there (a blank slot past either end). */
export function barAt(block: Float64Array, index: number): Candle | null {
  if (!Number.isInteger(index) || index < 0 || index >= barCount(block)) return null;
  const at = index * BAR_STRIDE;
  const value = (offset: number): number => block[at + offset] ?? Number.NaN;
  return {
    openTime: value(BAR_OFFSET.openTime),
    closeTime: value(BAR_OFFSET.closeTime),
    open: value(BAR_OFFSET.open),
    high: value(BAR_OFFSET.high),
    low: value(BAR_OFFSET.low),
    close: value(BAR_OFFSET.close),
    volume: value(BAR_OFFSET.volume),
  };
}
