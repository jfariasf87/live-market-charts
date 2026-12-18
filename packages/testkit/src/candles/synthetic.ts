// Ported from DegenView src/pine/tests/corpus.rs (`synthetic_bars`, `SyntheticSecurityData`)
// (GPL-3.0-only).
// The corpus test's deterministic random walks: the chart's bars from one fixed seed, and each
// `request.security` symbol's own walk seeded by the symbol's name, so a failure reproduces on
// every machine and every test that needs candles gets the same ones DegenView's tests ran on.
import type { Candle } from '@md/protocol/base';
import type { SecurityDataSource, SecurityRequest } from '@md/protocol/pine';
import { toBarBlock } from './block.ts';
import { CORPUS_SEED, fnv1a64, Lcg, utf8Bytes } from './lcg.ts';

/** Where the corpus' bars start: 2023-11-14T22:13:20Z (`START_MS`). */
export const CORPUS_START_MS = 1_700_000_000_000;
/** The corpus' default bar length, one minute (`PINE_CORPUS_SPACING` unset). */
export const CORPUS_SPACING_MS = 60_000;
/** How many bars before the chart's first a security's walk starts (`HISTORY`). */
export const SECURITY_HISTORY_BARS = 500;

/**
 * One step of the walk: the close moves up to 2 % either way from the open (never under 1), the
 * high and low reach up to 1 % past the body, the volume is 100 to 1,000. The draws are taken in
 * the order the Rust evaluates them: close, high, low, volume.
 */
function step(random: Lcg, open: number, openTime: number, closeTime: number): Candle {
  const close = Math.max(open * (1 + (random.next() - 0.5) * 0.04), 1);
  const high = Math.max(open, close) * (1 + random.next() * 0.01);
  const low = Math.min(open, close) * (1 - random.next() * 0.01);
  const volume = 100 + random.next() * 900;
  return { openTime, closeTime, open, high, low, close, volume };
}

/** Where the chart's walk starts and how long each bar is. */
export interface SyntheticBarsOptions {
  /** The first bar's open time. Default `CORPUS_START_MS`. */
  readonly startMs?: number;
  /** Every bar's length. Default `CORPUS_SPACING_MS`. */
  readonly spacingMs?: number;
}

/**
 * The chart's bars of the corpus test (`synthetic_bars`): `count` bars from 100, bar `i` open at
 * `startMs + i * spacingMs` and closed one spacing later. The Rust engine's smoke run used the
 * same walk at an hour's spacing.
 */
export function syntheticBars(count: number, options: SyntheticBarsOptions = {}): Candle[] {
  const startMs = options.startMs ?? CORPUS_START_MS;
  const spacingMs = options.spacingMs ?? CORPUS_SPACING_MS;
  const random = new Lcg(CORPUS_SEED);
  const bars: Candle[] = [];
  let close = 100;
  for (let index = 0; index < count; index += 1) {
    const bar = step(random, close, startMs + index * spacingMs, startMs + (index + 1) * spacingMs);
    bars.push(bar);
    close = bar.close;
  }
  return bars;
}

/** What a series is asked for by (`SecurityKey`): a symbol as written, a length in seconds. */
export interface SecurityKey {
  readonly symbol: string;
  readonly interval: number;
}

/**
 * The corpus' `request.security` data (`SyntheticSecurityData`): every symbol has a walk of its
 * own, seeded by the FNV-1a hash of its name, from `SECURITY_HISTORY_BARS` bars before the chart's
 * range to its end, like a data feed with more history than the chart shows. Every bar is closed.
 */
export class SyntheticSecurityData implements SecurityDataSource {
  /** The chart's first and last bar open times. */
  readonly rangeStartMs: number;
  readonly rangeEndMs: number;

  constructor(rangeStartMs: number, rangeEndMs: number) {
    this.rangeStartMs = rangeStartMs;
    this.rangeEndMs = rangeEndMs;
  }

  /**
   * The provider the corpus gives a session over `bars` (`corpus_session`): the range from the
   * first bar's open to the last's. `bars` must not be empty.
   */
  static over(bars: readonly Candle[]): SyntheticSecurityData {
    const first = bars[0];
    if (first === undefined) {
      throw new RangeError('SyntheticSecurityData.over needs at least one bar.');
    }
    return new SyntheticSecurityData(first.openTime, bars.at(-1)?.openTime ?? first.openTime);
  }

  /**
   * The series of `key` (`SecurityDataProvider::candles`), or `null` for a length under a
   * millisecond. Lengths are whole milliseconds, cut toward zero as Rust's `as i64` cuts them.
   */
  klines(key: SecurityKey): Candle[] | null {
    const intervalMs = Math.trunc(key.interval * 1000);
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return null;
    const random = new Lcg(fnv1a64(utf8Bytes(key.symbol)));
    const bars: Candle[] = [];
    let openTime = this.rangeStartMs - SECURITY_HISTORY_BARS * intervalMs;
    let close = 100;
    while (openTime <= this.rangeEndMs) {
      const bar = step(random, close, openTime, openTime + intervalMs);
      bars.push(bar);
      close = bar.close;
      openTime += intervalMs;
    }
    return bars;
  }

  /** `klines` for a bridge request, as a bar block. The span is ignored, as in the corpus. */
  async candles(request: SecurityRequest): Promise<Float64Array | null> {
    const bars = this.klines({ symbol: request.symbol, interval: request.intervalSeconds });
    return bars === null ? null : toBarBlock(bars);
  }
}
