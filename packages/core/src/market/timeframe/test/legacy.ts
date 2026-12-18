// Ported from DegenView src/model/market/timeframe/mod.rs (GPL-3.0-only).
// Test data for the ported timeframe and bucket tests.
import type { Timeframe } from '@md/protocol/base';

/** The six lengths older DegenView builds offered, as the variants of a closed enum. */
export const LEGACY_TIMEFRAMES: readonly Timeframe[] = Object.freeze([
  '1h',
  '1D',
  '1W',
  '1M',
  '3M',
  '1Y',
]);
