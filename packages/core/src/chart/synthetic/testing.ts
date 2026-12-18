// Ported from DegenView src/model/chart/synthetic/mod.rs (`mod testing`) (GPL-3.0-only).
import type { Candle } from '@md/protocol/base';

export const STEP = 3_600_000;

export function candle(
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
): Candle {
  return {
    openTime: index * STEP,
    closeTime: (index + 1) * STEP - 1,
    open,
    high,
    low,
    close,
    volume: 10,
  };
}

/** Candles that open and close at the same level, `closes` apart one hour each. */
export function closes(values: readonly number[]): Candle[] {
  return values.map((close, index) => candle(index, close, close, close, close));
}

/** A time after every candle of `source` closed. */
export function after(source: readonly Candle[]): number {
  const last = source[source.length - 1];
  return last !== undefined ? last.closeTime + 1 : 0;
}
