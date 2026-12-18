// Ported from DegenView src/service/market/candles.rs (GPL-3.0-only).
// Maps core's `sourcePlan` / `planFold` null answers to `ProviderError` (`unsupported_timeframe`).
import { type FoldPlan, planFold } from '@md/core/market/bucket';
import { sourcePlan } from '@md/core/market/natives';
import { normalizeCandles } from '@md/core/market/normalize';
import type { SourceId, Timeframe } from '@md/protocol/base';
import { type ProviderResult, unsupportedTimeframe } from '../provider/index.ts';

export { normalizeCandles };

/**
 * How `source` makes `timeframe` from the native candles it serves (`candles::plan`), or an
 * `unsupported_timeframe` error when no native nests in it.
 */
export function planForSource(source: SourceId, timeframe: Timeframe): ProviderResult<FoldPlan> {
  const plan = sourcePlan(source, timeframe);
  if (plan === null) {
    return { ok: false, error: unsupportedTimeframe(source, timeframe) };
  }
  return { ok: true, value: plan };
}

/**
 * Like `planForSource`, for a provider whose native list is passed explicitly (such as a fixture).
 */
export function planForNatives(
  source: SourceId,
  natives: readonly Timeframe[],
  timeframe: Timeframe,
): ProviderResult<FoldPlan> {
  const plan = planFold(timeframe, natives);
  if (plan === null) {
    return { ok: false, error: unsupportedTimeframe(source, timeframe) };
  }
  return { ok: true, value: plan };
}
