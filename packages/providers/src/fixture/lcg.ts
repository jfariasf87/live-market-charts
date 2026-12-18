// Ported from DegenView src/pine/tests/corpus.rs (GPL-3.0-only).
// Mirrors `@md/testkit/candles` (`lcg.ts` + `synthetic.ts`) bit for bit without importing
// `@md/testkit` across the production layering boundary (`tools/layering.ts` restricts
// `@md/testkit` to test files). `fixture.test.ts` asserts bit-for-bit equality with `@md/testkit`.
import type { Candle, EpochMs } from '@md/protocol/base';

const U64 = 64;
const MULTIPLIER = 6_364_136_223_846_793_005n;
const INCREMENT = 1_442_695_040_888_963_407n;

/** The seed of DegenView's Pine corpus walk (`synthetic_bars`). */
export const CORPUS_SEED = 0x2545_f491_4f6c_dd1dn;

/** Deterministic 64-bit Knuth MMIX LCG matching `@md/testkit/candles`'s `Lcg` bit for bit. */
export class FixtureLcg {
  #state: bigint;

  constructor(seed: bigint) {
    this.#state = BigInt.asUintN(U64, seed);
  }

  /** Next draw in `[0, 1)`. */
  next(): number {
    this.#state = BigInt.asUintN(U64, this.#state * MULTIPLIER + INCREMENT);
    return Number(this.#state >> 11n) / 2 ** 53;
  }
}

const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const FNV_PRIME = 0x0000_0100_0000_01b3n;

/** 64-bit FNV-1a hash matching `@md/testkit/candles`'s `fnv1a64`. */
export function fnv1a64(bytes: Iterable<number>): bigint {
  let hash = FNV_OFFSET;
  for (const byte of bytes) {
    hash = BigInt.asUintN(U64, (hash ^ BigInt(byte & 0xff)) * FNV_PRIME);
  }
  return hash;
}

const utf8Encoder = new TextEncoder();

/** Seeds a symbol's walk deterministically from its UTF-8 bytes. */
export function symbolSeed(symbol: string): bigint {
  return fnv1a64(utf8Encoder.encode(symbol));
}

/**
 * One step of DegenView's corpus random walk (`synthetic.ts` `step`): close moves up to +/-2%
 * (floored at 1), high/low extend up to 1% past the body, volume is in `[100, 1000)`.
 */
export function stepCandle(
  random: FixtureLcg,
  open: number,
  openTime: EpochMs,
  closeTime: EpochMs,
): Candle {
  const close = Math.max(open * (1 + (random.next() - 0.5) * 0.04), 1);
  const high = Math.max(open, close) * (1 + random.next() * 0.01);
  const low = Math.min(open, close) * (1 - random.next() * 0.01);
  const volume = 100 + random.next() * 900;
  return { openTime, closeTime, open, high, low, close, volume };
}
