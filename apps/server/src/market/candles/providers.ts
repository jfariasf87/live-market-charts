// What the candle service, the stream manager and the quotes service share about the providers:
// which one serves each source, how a timeframe is folded from what a provider serves, and which
// sources draw a line of points, asked for again only a point apart (the second charts review's
// R9).
import { isLineChartSource } from '@md/core/chart/kind';
import { type FoldPlan, planFold } from '@md/core/market/bucket';
import { sourceNatives, sourceServes } from '@md/core/market/natives';
import { timeframeLabel } from '@md/core/market/timeframe';
import type { SourceId, Timeframe } from '@md/protocol/base';
import type { MarketProvider } from '@md/providers/provider';

/** The providers a service is made with: by source, as a record, or as a list. */
export type ProviderSourceInput =
  | ReadonlyMap<SourceId, MarketProvider>
  | Partial<Readonly<Record<SourceId, MarketProvider>>>
  | readonly MarketProvider[];

/** The provider of each source in `input`. */
export function buildProviderMap(input: ProviderSourceInput): Map<SourceId, MarketProvider> {
  const map = new Map<SourceId, MarketProvider>();
  if (input instanceof Map) {
    for (const [source, provider] of input) {
      map.set(source, provider);
    }
    return map;
  }
  if (Array.isArray(input)) {
    for (const provider of input) {
      map.set(provider.source, provider);
    }
    return map;
  }
  for (const [source, provider] of Object.entries(input)) {
    if (provider !== undefined) {
      map.set(source as SourceId, provider);
    }
  }
  return map;
}

/**
 * How `provider` makes `target`'s candles: folded from the coarsest of its native timeframes that
 * nests in it, or the target itself for a source sampled at any length (CoinGecko, a prediction
 * market's line). `null` when it cannot.
 */
export function foldPlanFor(provider: MarketProvider, target: Timeframe): FoldPlan | null {
  const canonical = timeframeLabel(target);
  if (provider.natives.length > 0) {
    return planFold(canonical, provider.natives);
  }
  if (sourceNatives(provider.source).length === 0 && sourceServes(provider.source, canonical)) {
    return { target: canonical, base: canonical };
  }
  return null;
}

/**
 * Whether `source` draws a line of points (`@md/core/market/line`): a market drawn as a line with
 * no candles of its own to fold, a prediction market. Its provider has no request for its newest
 * points alone, so a refresh downloads the whole line: it is asked for again a point apart
 * (`lineRefreshMs`), and its newest point follows the market's quotes in between.
 */
export function isPointLine(source: SourceId): boolean {
  return isLineChartSource(source) && sourceNatives(source).length === 0;
}
