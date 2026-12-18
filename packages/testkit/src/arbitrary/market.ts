// Timeframes in their canonical text and markets as `@md/protocol/base` names them.
import { type MarketRef, SOURCE_IDS, type Timeframe } from '@md/protocol/base';
import * as fc from 'fast-check';

/**
 * Timeframes in their one canonical text (DegenView's `Timeframe::new` and its `Display`): a
 * count of minutes that makes whole hours is written in hours, so `60m` never appears and `1h`
 * does; `24h` and `1D` are both canonical (two units of one length); 12 months is `1Y`. Every
 * value matches `TIMEFRAME_PATTERN`.
 */
export function canonicalTimeframe(): fc.Arbitrary<Timeframe> {
  return fc.oneof(
    fc
      .integer({ min: 1, max: 1_439 })
      .filter((minutes) => minutes % 60 !== 0)
      .map((minutes) => `${minutes}m`),
    fc.integer({ min: 1, max: 24 }).map((hours) => `${hours}h`),
    fc.integer({ min: 1, max: 365 }).map((days) => `${days}D`),
    fc.integer({ min: 1, max: 52 }).map((weeks) => `${weeks}W`),
    fc.integer({ min: 1, max: 11 }).map((months) => `${months}M`),
    fc.constant('1Y'),
  );
}

/** How providers spell a market's symbol: `BTCUSDT`, `BTC-USD`, `XBT/USD`, `0x…`. */
const SYMBOL_PATTERN = /^[A-Z0-9][A-Za-z0-9._:/-]{0,39}$/;

/**
 * Markets on every provider (`MarketRef`), with symbols as providers spell them: no whitespace to
 * trim, so a parse returns them unchanged.
 */
export function marketRef(): fc.Arbitrary<MarketRef> {
  return fc.record({
    source: fc.constantFrom(...SOURCE_IDS),
    symbol: fc.stringMatching(SYMBOL_PATTERN),
  });
}
