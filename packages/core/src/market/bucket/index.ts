// Ported from DegenView src/model/market/bucket/{mod,plan}.rs (GPL-3.0-only).
// Public entry point for `@md/core/market/bucket`: bucket boundaries, folds, gap fills and the
// plan that serves a timeframe from a source's native candles.

export {
  bucketStartMs,
  fillGaps,
  foldBase,
  foldCandles,
  nextBucketStartMs,
} from './bucket.ts';
export {
  baseCount,
  type FoldPlan,
  foldWithPlan,
  isNativePlan,
  newestBucket,
  perTarget,
  planFold,
  shapeAnswer,
  shapeWindowAnswer,
} from './plan.ts';
