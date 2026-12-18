// Ported from DegenView src/pine/tests/corpus.rs (GPL-3.0-only).
// The fixed-seed generator behind the corpus test's candles, and the FNV-1a hash that seeds a
// security's own walk. Both are u64 arithmetic, done here in BigInt so every value matches the
// Rust bit for bit.

const U64 = 64;
/** The LCG's multiplier and increment (Knuth's MMIX constants, as `corpus.rs` has them). */
const MULTIPLIER = 6_364_136_223_846_793_005n;
const INCREMENT = 1_442_695_040_888_963_407n;
/** The seed of the chart's own walk (`synthetic_bars`). */
export const CORPUS_SEED = 0x2545_f491_4f6c_dd1dn;

/**
 * The corpus' random source: `state = state * 6364136223846793005 + 1442695040888963407` (mod
 * 2^64), and each draw is the top 53 bits of the new state over 2^53, a double in `[0, 1)`.
 */
export class Lcg {
  #state: bigint;

  constructor(seed: bigint) {
    this.#state = BigInt.asUintN(U64, seed);
  }

  /** The next draw, in `[0, 1)`. */
  next(): number {
    this.#state = BigInt.asUintN(U64, this.#state * MULTIPLIER + INCREMENT);
    // 53 bits fit a double exactly, and so does the division by a power of two.
    return Number(this.#state >> 11n) / 2 ** 53;
  }
}

const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const FNV_PRIME = 0x0000_0100_0000_01b3n;

/** FNV-1a, 64 bits, over `bytes` (`fnv`). */
export function fnv1a64(bytes: Iterable<number>): bigint {
  let hash = FNV_OFFSET;
  for (const byte of bytes) {
    hash = BigInt.asUintN(U64, (hash ^ BigInt(byte & 0xff)) * FNV_PRIME);
  }
  return hash;
}

/** `text` in UTF-8, as Rust's `str::as_bytes` gives it. */
export function utf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (const character of text) {
    const point = character.codePointAt(0) ?? 0;
    if (point < 0x80) {
      bytes.push(point);
    } else if (point < 0x800) {
      bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f));
    } else if (point < 0x1_0000) {
      bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f));
    } else {
      bytes.push(
        0xf0 | (point >> 18),
        0x80 | ((point >> 12) & 0x3f),
        0x80 | ((point >> 6) & 0x3f),
        0x80 | (point & 0x3f),
      );
    }
  }
  return bytes;
}
