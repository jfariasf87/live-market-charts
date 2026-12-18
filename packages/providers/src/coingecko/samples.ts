// Ported from DegenView src/model/market/samples/mod.rs (GPL-3.0-only).
// CoinGecko's price samples: `/market_chart` returns one price per sample, and how far apart the
// samples are depends on how many days are asked for. A candle is built from the samples that fall
// in its bucket, so they must be no coarser than the candle.
// Note: `@md/core/market/natives` keeps a private copy of the three sample spacings for
// `sourceServes`; this module owns the tiers and `chartDays`.
import { nominalMs } from '@md/core/market/timeframe';
import type { Timeframe } from '@md/protocol/base';

const DAY_MS = 86_400_000;

/** One CoinGecko `/market_chart` sampling tier (`samples::TIERS`). */
export interface CoinGeckoSampleTier {
  /** Most days asked to stay within this sampling resolution. */
  readonly maxDays: number;
  /** Spacing between consecutive price samples, in milliseconds. */
  readonly spacingMs: number;
}

/**
 * `(maxDays, spacingMs)` tiers of CoinGecko's free `/market_chart` endpoint:
 * - up to 1 day: every 5 minutes (300,000 ms);
 * - up to 90 days: every hour (3,600,000 ms);
 * - up to 365 days: every day (86,400,000 ms).
 */
export const COINGECKO_SAMPLE_TIERS: readonly CoinGeckoSampleTier[] = Object.freeze([
  Object.freeze({ maxDays: 1, spacingMs: 300_000 }),
  Object.freeze({ maxDays: 90, spacingMs: 3_600_000 }),
  Object.freeze({ maxDays: 365, spacingMs: 86_400_000 }),
]);

/** The sample spacings (in ms) owned by CoinGecko (`300_000`, `3_600_000`, `86_400_000`). */
export const COINGECKO_SAMPLE_SPACINGS_MS: readonly number[] = Object.freeze(
  COINGECKO_SAMPLE_TIERS.map((tier) => tier.spacingMs),
);

/** How far back CoinGecko's free `/market_chart` endpoint reaches, in days. */
export const COINGECKO_MAX_HISTORY_DAYS = 365;

/**
 * The days to ask `/market_chart` for to chart `limit` candles of `timeframe`: as many as the
 * candles cover, up to the deepest tier whose sample spacing divides the candle, or `null` when
 * none does (one-minute candles, and any length that is not a whole number of five minutes). A
 * source that cannot reach `limit` candles gives fewer; a shorter candle is never made.
 */
export function chartDays(timeframe: Timeframe, limit: number): number | null {
  const length = nominalMs(timeframe);
  const safeLimit = Math.max(0, Math.trunc(limit));
  const wanted = Math.max(Math.floor((safeLimit * length + DAY_MS - 1) / DAY_MS), 1);

  let deepest: number | null = null;
  for (const tier of COINGECKO_SAMPLE_TIERS) {
    if (length % tier.spacingMs === 0) {
      deepest = deepest === null ? tier.maxDays : Math.max(deepest, tier.maxDays);
    }
  }
  return deepest === null ? null : Math.min(wanted, deepest);
}
