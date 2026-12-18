// Ported from DegenView src/model/market/live/mod.rs (GPL-3.0-only).
// Live candles from a socket and how they meet the REST snapshots that refresh a chart.
//
// The rules are pure so the candle service, the stream manager and every compared market fold
// alike: the caller owns the feed and the clock.
import {
  type Candle,
  type EpochMs,
  type Timeframe,
  UNCONFIRMED_CLOSE_TIME,
} from '@md/protocol/base';
import { bucketStartMs, nextBucketStartMs } from '../bucket/index.ts';
import { timeframeLabel } from '../timeframe/index.ts';

/** Exact field-for-field candle equality (Rust `#[derive(PartialEq)]` on `Kline`). */
function candlesEqual(a: Candle, b: Candle): boolean {
  return (
    a.openTime === b.openTime &&
    a.closeTime === b.closeTime &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.volume === b.volume
  );
}

/**
 * Whether `candle` has closed by `nowMs` (DegenView's `last_candle_is_closed` / `forming_index`).
 * A candle marked with `UNCONFIRMED_CLOSE_TIME` is never final.
 */
export function isBarFinal(candle: Candle, nowMs: EpochMs): boolean {
  return candle.closeTime !== UNCONFIRMED_CLOSE_TIME && candle.closeTime <= nowMs;
}

/** Whether the newest candle of `candles` has closed by `nowMs` (`false` for an empty series). */
export function isLastBarClosed(candles: readonly Candle[], nowMs: EpochMs): boolean {
  const last = candles.at(-1);
  return last !== undefined && isBarFinal(last, nowMs);
}

/**
 * Folds a live kline into `candles`: it replaces the newest candle of its open time or follows it.
 * A kline older than the newest candle (a late final tick of the bar before one REST already
 * brought) is ignored, so the series stays ascending. Returns whether `candles` changed.
 */
export function applyLive(candles: Candle[], kline: Candle): boolean {
  const last = candles.at(-1);
  if (last !== undefined) {
    if (last.openTime === kline.openTime) {
      const changed = !candlesEqual(last, kline);
      candles[candles.length - 1] = { ...kline };
      return changed;
    }
    if (last.openTime > kline.openTime) {
      return false;
    }
  }
  candles.push({ ...kline });
  return true;
}

/** The result of folding a live base kline into a target series (`LiveFold.apply`). */
export interface LiveFoldResult {
  /** Open time of the bucket that changed (DegenView's `Option<i64>` return). */
  readonly openTime: EpochMs;
  /** The updated or newly opened candle for that bucket. */
  readonly candle: Candle;
  /** Whether `candle` itself has closed by `nowMs` (`false` when `nowMs` is omitted). */
  readonly final: boolean;
  /**
   * The previous newest candle when this kline opened a newer bucket (rolling over from it), or
   * `null` when it updated the current bucket or started an empty series.
   */
  readonly closed: Candle | null;
}

/** The bucket being built inside `LiveFold`. */
class Forming {
  readonly target: Timeframe;
  readonly openTime: EpochMs;
  /** The candle the series held for this bucket before the first live kline of it. */
  held: Candle | null;
  /** The volume of that first kline, already in `held`. */
  readonly firstVolume: number;
  /** The latest state of each live base bar of the bucket, keyed by `openTime`. */
  readonly bars: Map<EpochMs, Candle>;

  private constructor(
    target: Timeframe,
    openTime: EpochMs,
    held: Candle | null,
    firstVolume: number,
  ) {
    this.target = target;
    this.openTime = openTime;
    this.held = held;
    this.firstVolume = firstVolume;
    this.bars = new Map();
  }

  static begin(
    target: Timeframe,
    openTime: EpochMs,
    held: Candle | undefined,
    first: Candle,
  ): Forming {
    const matchingHeld = held !== undefined && held.openTime === openTime ? { ...held } : null;
    return new Forming(target, openTime, matchingHeld, first.volume);
  }

  /** A bucket made of base bars alone, the way REST brought them. */
  static fromBars(target: Timeframe, openTime: EpochMs, bars: readonly Candle[]): Forming {
    const forming = new Forming(target, openTime, null, 0);
    for (const bar of bars) {
      forming.take(bar);
    }
    return forming;
  }

  isOf(target: Timeframe, openTime: EpochMs): boolean {
    return this.target === target && this.openTime === openTime;
  }

  /**
   * Takes in the state of a base bar, from the socket or from REST. A bar's volume is a running
   * total that only grows, so the state with more of it is the later one and replaces what is
   * stored; one with less is an older account and is dropped. On a tie the arriving state wins.
   */
  take(bar: Candle): void {
    const stored = this.bars.get(bar.openTime);
    if (stored !== undefined && bar.volume < stored.volume) {
      return;
    }
    this.bars.set(bar.openTime, { ...bar });
  }

  /** The bucket as a candle: its bars folded in ascending open-time order, joined with `held`. */
  candle(): Candle | null {
    if (this.bars.size === 0) return null;
    const ordered = [...this.bars.values()].sort((a, b) => a.openTime - b.openTime);
    const first = ordered[0];
    if (first === undefined) return null;
    const candle: Candle = {
      ...first,
      openTime: this.openTime,
      closeTime: nextBucketStartMs(this.target, this.openTime) - 1,
    };
    for (let i = 1; i < ordered.length; i += 1) {
      const bar = ordered[i];
      if (bar === undefined) continue;
      candle.high = Math.max(candle.high, bar.high);
      candle.low = Math.min(candle.low, bar.low);
      candle.close = bar.close;
      candle.volume += bar.volume;
    }
    if (this.held !== null) {
      candle.open = this.held.open;
      candle.high = Math.max(candle.high, this.held.high);
      candle.low = Math.min(candle.low, this.held.low);
      candle.volume += this.held.volume - this.firstVolume;
    }
    return candle;
  }
}

/**
 * Folds the live klines of a source's own (base) candle length into the series of a coarser
 * timeframe, the way the source's candles of that length fold: a `22m` chart takes the one-minute
 * stream.
 *
 * A kline is a running total of its bar, sent over and over until the bar closes, so the forming
 * bucket is rebuilt from the latest state of each base bar it holds, never added to. What the
 * socket did not see of the bucket (the bars before it connected) is what the series held of it
 * when its first kline arrived, so the bucket keeps its open, its range and its volume. The one
 * bar that was open then is already in that figure, so only what it traded since counts. When the
 * REST answer brings the bucket's own base bars (`mergeFetched`), the bucket is those bars
 * instead, and the held candle is not needed.
 */
export class LiveFold {
  private forming: Forming | null = null;

  /**
   * Forgets the bucket in progress: the series now holds a fresher account of it than the
   * socket's bars (a refresh replaced it), or is another market's or timeframe's.
   */
  reset(): void {
    this.forming = null;
  }

  /**
   * Merges a REST answer into `current`, the candles held, as `mergeFetched` does, and tells the
   * fold what the answer is. `bars` are the base candles of the answer's newest bucket of `target`,
   * fetched on their own (empty when the source has the target itself or the request failed).
   *
   * An answer no socket bar is newer than (`liveOpen` is `null`) replaces the forming bucket, so
   * the fold starts it again. With `bars`, the forming bucket is those bars merged with the
   * socket's, bar by bar (the state with more volume wins), so what the socket missed before it
   * connected, or while it was quiet, is not lost and nothing is counted twice; a bucket the socket
   * has not reached yet starts from them, and one newer than them is left alone. The merged series
   * then takes the forming candle in place of its newest candle, never an older one: REST's
   * finished copy of an earlier bucket stays. With no `bars` the held-candle rule of `apply`
   * stands in.
   */
  mergeFetched(
    target: Timeframe,
    fetched: readonly Candle[],
    bars: readonly Candle[],
    current: readonly Candle[],
    liveOpen: EpochMs | null,
    limit: number,
  ): Candle[] {
    const canonicalTarget = timeframeLabel(target);
    if (liveOpen === null) {
      this.reset();
    }
    const lastBar = bars.at(-1);
    const bucket = lastBar !== undefined ? bucketStartMs(canonicalTarget, lastBar.openTime) : null;
    if (bucket !== null) {
      const currentForming = this.forming;
      if (currentForming?.isOf(canonicalTarget, bucket)) {
        for (const bar of bars) {
          currentForming.take(bar);
        }
        currentForming.held = null;
      } else if (
        currentForming !== null &&
        currentForming.target === canonicalTarget &&
        currentForming.openTime > bucket
      ) {
        // Bars of a bucket older than the forming one are ignored.
      } else {
        this.forming = Forming.fromBars(canonicalTarget, bucket, bars);
      }
    }
    const merged = mergeFetched(fetched, current, liveOpen, limit);
    const activeForming = this.forming;
    if (bucket !== null && activeForming?.isOf(canonicalTarget, bucket)) {
      const lastMerged = merged.at(-1);
      if (lastMerged === undefined || lastMerged.openTime <= bucket) {
        const candle = activeForming.candle();
        if (candle !== null) {
          applyLive(merged, candle);
        }
      }
    }
    return merged;
  }

  /**
   * Folds `kline`, a live kline of `base` candles, into `candles`, the series of `target`: the
   * forming bucket's candle replaces the newest candle of its open time or follows it. A kline of
   * a bucket older than the newest candle is ignored, so the series stays ascending. Returns the
   * changed bucket's open time, candle, finality and any rolled-over previous candle, or `null`
   * when nothing changed.
   *
   * When `base` is the target, the kline is the candle itself and replaces it as it is.
   */
  apply(
    target: Timeframe,
    base: Timeframe,
    candles: Candle[],
    kline: Candle,
    nowMs?: EpochMs,
  ): LiveFoldResult | null {
    const canonicalTarget = timeframeLabel(target);
    const canonicalBase = timeframeLabel(base);
    const previous = candles.at(-1);
    if (canonicalBase === canonicalTarget) {
      this.forming = null;
      const next: Candle = { ...kline };
      if (!applyLive(candles, next)) return null;
      return {
        openTime: next.openTime,
        candle: next,
        final: nowMs !== undefined && isBarFinal(next, nowMs),
        closed:
          previous !== undefined && previous.openTime < next.openTime ? { ...previous } : null,
      };
    }
    const openTime = bucketStartMs(canonicalTarget, kline.openTime);
    if (previous !== undefined && previous.openTime > openTime) {
      return null;
    }
    const existing = this.forming;
    const forming = existing?.isOf(canonicalTarget, openTime)
      ? existing
      : Forming.begin(canonicalTarget, openTime, previous, kline);
    this.forming = null;
    forming.take(kline);
    const candle = forming.candle();
    this.forming = forming;
    if (candle === null || !applyLive(candles, candle)) return null;
    return {
      openTime,
      candle: { ...candle },
      final: nowMs !== undefined && isBarFinal(candle, nowMs),
      closed: previous !== undefined && previous.openTime < openTime ? { ...previous } : null,
    };
  }
}

/** The newest bar a socket delivered, and when: what a REST refresh must not overwrite. */
export interface LiveMark {
  readonly openTime: EpochMs;
  readonly arrivedMs: EpochMs;
}

/** Creates a `LiveMark` for a bar with `openTime` delivered at `arrivedMs`. */
export function liveMark(openTime: EpochMs, arrivedMs: EpochMs): LiveMark {
  return { openTime, arrivedMs };
}

/**
 * The open time a refresh must keep held bars from, for a request begun at `requestStartedMs`. A
 * socket that went quiet before the request began is not fresher than the answer, so the snapshot
 * may update the forming bar again.
 */
export function liveMarkGuardFor(
  mark: LiveMark | null | undefined,
  requestStartedMs: EpochMs,
): EpochMs | null {
  if (mark === null || mark === undefined) return null;
  return mark.arrivedMs >= requestStartedMs ? mark.openTime : null;
}

/** First index in ascending `candles` whose `openTime >= threshold` (`slice::partition_point`). */
export function lowerBoundOpenTime(candles: readonly Candle[], threshold: EpochMs): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >>> 1);
    const bar = candles[mid];
    if (bar !== undefined && bar.openTime < threshold) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * A REST snapshot merged over the candles held: bars the socket delivered at or after
 * `liveOpenTime` (from `liveMarkGuardFor`) win over the snapshot's copy of them. Keeps the newest
 * `limit` candles.
 */
export function mergeFetched(
  fetched: readonly Candle[],
  current: readonly Candle[],
  liveOpenTime: EpochMs | null,
  limit: number,
): Candle[] {
  let out = fetched.map((candle) => ({ ...candle }));
  const lastFetched = out.at(-1);
  if (liveOpenTime !== null && lastFetched !== undefined) {
    const threshold = Math.max(liveOpenTime, lastFetched.openTime);
    const newer = lowerBoundOpenTime(current, threshold);
    const firstNewerBar = current[newer];
    if (firstNewerBar !== undefined) {
      const firstNewer = firstNewerBar.openTime;
      out = out.filter((candle) => candle.openTime < firstNewer);
      for (let i = newer; i < current.length; i += 1) {
        const bar = current[i];
        if (bar !== undefined) out.push({ ...bar });
      }
    }
  }
  if (out.length > limit) {
    return out.slice(out.length - Math.max(limit, 0));
  }
  return out;
}
