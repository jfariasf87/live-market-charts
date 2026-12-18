// Ported from DegenView src/model/chart/synthetic/mod.rs (GPL-3.0-only).
// @md/core/chart/synthetic: price-based chart constructions (Heikin Ashi, Renko, Line Break,
// Kagi, Point & Figure and Range) and `ticker.*()` construction modifiers.
export * from './build.ts';
export { ConstructedBars, type ConstructedUpdate, constructedBars } from './constructed.ts';
export { buildHeikinAshiBars } from './heikin-ashi.ts';
export { buildKagiBars } from './kagi.ts';
export { buildLineBreakBars } from './line-break.ts';
export { buildPointFigureBars } from './point-figure.ts';
export { buildRangeBars } from './range.ts';
export { buildRenkoBars } from './renko.ts';
export {
  type BarShape,
  type BuildResume,
  DEFAULT_NOW_MS,
  formingIndex,
  isSyntheticBarUp,
  type SyntheticBar,
  type SyntheticSeries,
  syntheticCandles,
  UNCONFIRMED_CLOSE_TIME,
} from './shared.ts';
export type { TickerModifier } from './ticker.ts';
export * as ticker from './ticker.ts';
