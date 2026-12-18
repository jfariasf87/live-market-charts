// Ported from DegenView src/model/market/bucket/plan.rs (GPL-3.0-only).
// How a source serves a timeframe from the candle lengths it has: itself when native, else by
// folding the coarsest finer native one. Every provider plans through this, so what a source can
// chart (`sourceServes`) and what its fetch asks for cannot drift apart.
import type { Candle, Timeframe } from '@md/protocol/base';
import { nominalMs, timeframeLabel, timeframeParts } from '../timeframe/index.ts';
import { bucketStartMs, DAY_MS, foldBase, foldCandles } from './bucket.ts';

/** The most days a calendar month has, for sizing a fold that must hold a whole month. */
const LONGEST_MONTH_DAYS = 31;

/** A target timeframe and the native candle length (`base`) it is served from, both canonical. */
export interface FoldPlan {
  readonly target: Timeframe;
  /** The candle length the source is asked for. */
  readonly base: Timeframe;
}

/** The plan for `target` over a source's `natives`; `null` when none nests in it. */
export function planFold(target: Timeframe, natives: readonly Timeframe[]): FoldPlan | null {
  const base = foldBase(target, natives);
  return base === null ? null : { target: timeframeLabel(target), base };
}

/** Whether the source has the target itself. */
export function isNativePlan(plan: FoldPlan): boolean {
  return plan.base === plan.target;
}

/** The most base candles one target candle holds (a month at its longest). */
export function perTarget(plan: FoldPlan): number {
  const target = timeframeParts(plan.target);
  const base = timeframeParts(plan.base);
  let candles: number;
  if (target.unit === 'month' && base.unit === 'month') {
    candles = Math.trunc(target.count / base.count);
  } else if (target.unit === 'month') {
    const longest = target.count * LONGEST_MONTH_DAYS * DAY_MS;
    candles = Math.ceil(longest / nominalMs(plan.base));
  } else {
    candles = Math.trunc(nominalMs(plan.target) / nominalMs(plan.base));
  }
  return Math.max(candles, 1);
}

/**
 * The base candles to ask for to end with `limit` whole target candles: those, and one more target
 * candle's worth for the fragment the start of the request cuts off. A native target is asked for
 * as it is.
 */
export function baseCount(plan: FoldPlan, limit: number): number {
  return isNativePlan(plan) ? limit : (limit + 1) * perTarget(plan);
}

/**
 * `candles` (ascending, of the base length) as target candles: folded unless the source has the
 * target itself. `truncated` says the series starts where a request stopped, not where the market
 * began, so the fragment a fold makes of its first bucket is dropped.
 */
export function foldWithPlan(
  plan: FoldPlan,
  candles: readonly Candle[],
  truncated: boolean,
): Candle[] {
  return isNativePlan(plan) ? [...candles] : foldCandles(candles, plan.target, truncated);
}

/**
 * The newest `limit` target candles of `candles`, the source's answer to a request for `requested`
 * base candles. An answer that fills the request was cut short of the market's beginning, so its
 * first fold is a fragment and goes.
 */
export function shapeAnswer(
  plan: FoldPlan,
  candles: readonly Candle[],
  requested: number,
  limit: number,
): Candle[] {
  return trimmed(plan, candles, candles.length >= requested, limit);
}

/**
 * `shapeAnswer` for a source that answers a time window, not a count: the window began at
 * `sinceMs`, so even a short answer is cut off when its first candle sits in a bucket that opened
 * before the window did. The candles before `sinceMs` may exist, so that bucket is a fragment, and
 * an answer that is nothing else has no whole candle to show.
 *
 * A bucket opens before the window when its earliest base slot does: the bucket's start moved by
 * the offset the provider stamps its base candles with (none for intraday bars, New York midnight
 * for Alpaca's days and months), so the first bucket of a window that began at the first base bar
 * is whole.
 */
export function shapeWindowAnswer(
  plan: FoldPlan,
  candles: readonly Candle[],
  requested: number,
  sinceMs: number,
  limit: number,
): Candle[] {
  const first = candles[0];
  const last = candles.at(-1);
  const beginsInside = first !== undefined && sinceMs > earliestSlot(plan, first.openTime);
  const inOneBucket =
    first !== undefined &&
    last !== undefined &&
    bucketStartMs(plan.target, first.openTime) === bucketStartMs(plan.target, last.openTime);
  if (beginsInside && inOneBucket) return [];
  return trimmed(plan, candles, candles.length >= requested || beginsInside, limit);
}

/**
 * The candles of `base` (ascending, of the base length) that fall in the same target bucket as the
 * last one: the bars the forming candle is made of. Nothing when the source has the target itself,
 * since then the candle is its own bar.
 */
export function newestBucket(plan: FoldPlan, base: readonly Candle[]): Candle[] {
  const last = base.at(-1);
  if (last === undefined || isNativePlan(plan)) return [];
  const bucket = bucketStartMs(plan.target, last.openTime);
  return base.filter((candle) => bucketStartMs(plan.target, candle.openTime) === bucket);
}

/**
 * Where the first base slot of the target bucket holding `openTime` sits: the bucket's start plus
 * the offset the provider stamps base candles with.
 */
function earliestSlot(plan: FoldPlan, openTime: number): number {
  return bucketStartMs(plan.target, openTime) + openTime - bucketStartMs(plan.base, openTime);
}

function trimmed(
  plan: FoldPlan,
  candles: readonly Candle[],
  truncated: boolean,
  limit: number,
): Candle[] {
  const shown = foldWithPlan(plan, candles, truncated);
  return shown.slice(Math.max(shown.length - limit, 0));
}
