// Swing pivots as the engine finds them, for the tests of the scripts built on them (Divergence,
// Market Structure): bar `p` is a swing high when its high is at least each of the `left` highs
// before it and above each of the `right` highs after it (PineTS's `ta.pivothigh`: a tie with an
// earlier bar counts, a tie with a later one does not), a swing low likewise; each is known on bar
// `p + right`.
import type { Candle } from '@md/protocol/base';

export interface Swing {
  /** The swing's bar. */
  readonly bar: number;
  /** The bar it is known on. */
  readonly known: number;
  readonly price: number;
}

export function swings(
  candles: readonly Candle[],
  left: number,
  right: number,
  side: 'high' | 'low',
): Swing[] {
  const value = (i: number) => {
    const c = candles[i];
    if (c === undefined) return Number.NaN;
    return side === 'high' ? c.high : c.low;
  };
  const beats = (a: number, b: number, strict: boolean) =>
    side === 'high' ? (strict ? a > b : a >= b) : strict ? a < b : a <= b;
  const out: Swing[] = [];
  for (let p = left; p + right < candles.length; p += 1) {
    const here = value(p);
    let swing = true;
    for (let k = 1; k <= left && swing; k += 1) swing = beats(here, value(p - k), false);
    for (let k = 1; k <= right && swing; k += 1) swing = beats(here, value(p + k), true);
    if (swing) out.push({ bar: p, known: p + right, price: here });
  }
  return out;
}
