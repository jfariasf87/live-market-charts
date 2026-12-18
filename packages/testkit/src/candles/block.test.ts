import { BAR_STRIDE, UNCONFIRMED_CLOSE_TIME } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { fromBarBlock, toBarBlock } from './block.ts';
import { syntheticBars } from './synthetic.ts';

describe('toBarBlock', () => {
  it('lays each bar out in BAR_FIELDS order', () => {
    const block = toBarBlock([
      { openTime: 1, closeTime: 2, open: 3, high: 4, low: 5, close: 6, volume: 7 },
      {
        openTime: 8,
        closeTime: UNCONFIRMED_CLOSE_TIME,
        open: 9,
        high: 10,
        low: 11,
        close: 12,
        volume: 13,
      },
    ]);
    expect([...block]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, UNCONFIRMED_CLOSE_TIME, 9, 10, 11, 12, 13]);
    expect(block.length).toBe(2 * BAR_STRIDE);
  });

  it('round trips through fromBarBlock', () => {
    const bars = syntheticBars(25);
    expect(fromBarBlock(toBarBlock(bars))).toEqual(bars);
    expect(toBarBlock([])).toEqual(new Float64Array(0));
    expect(fromBarBlock(new Float64Array(0))).toEqual([]);
  });

  it('refuses a block that ends inside a bar', () => {
    expect(() => fromBarBlock(new Float64Array(BAR_STRIDE + 1))).toThrow(RangeError);
  });
});
