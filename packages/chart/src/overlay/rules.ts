// Ported from DegenView src/workspace/overlay/actions.rs (`can_compare`, `reverts_to_regular`,
// `add_overlay`'s and `apply_overlay_command`'s axis switch) and src/ui/chart/settings/compare.rs
// (the notice an axis that cannot compare gets) (GPL-3.0-only).
// What the compared markets ask of the chart's axis, for the app to apply with the edit that
// makes them so (one undo step: the edit and the mode it changes). The chart never changes its own
// mode; it draws the one it is given.
import { effectiveChartType, isLineChartSource, isSyntheticChartType } from '@md/core/chart/kind';
import type { SourceId } from '@md/protocol/base';
import type { ChartType, CompareOverlay, PriceScaleMode } from '@md/protocol/layout';

/**
 * Whether a chart of `source` drawn as `chartType` can take compared markets (`can_compare`): a
 * line-only source (prediction markets, indices) has no candles to rebase against, and a price-based
 * type has no time axis to share.
 */
export function takesOverlays(chartType: ChartType, source: SourceId): boolean {
  return !isLineChartSource(source) && !isSyntheticChartType(effectiveChartType(chartType, source));
}

/** The axes that only compared markets call for: with none left they go back to Regular. */
export function revertsToRegular(mode: PriceScaleMode): boolean {
  return mode === 'percent' || mode === 'indexed_to_100';
}

/**
 * The axis once a market is added to `before` (`add_overlay`): the first line on the chart's own
 * scale switches a Regular axis to Percent, the only axis on which a rebased line reads as a
 * comparison (TradingView's "Same % scale" does the same). Only the first: once the chart compares
 * something, the axis the user picked is theirs. A new overlay is always on the chart's scale.
 */
export function modeAfterAdding(
  before: readonly CompareOverlay[],
  mode: PriceScaleMode,
): PriceScaleMode {
  const firstOnMainScale = !before.some((overlay) => overlay.scale.kind === 'main');
  return firstOnMainScale && mode === 'regular' ? 'percent' : mode;
}

/**
 * The axis once an edit left `after` (`apply_overlay_command`): taking the last compared market off
 * (one at a time or all at once) puts Percent or Indexed to 100 back to Regular, as adding the first
 * switched it. A Logarithmic axis is a choice of its own and stays.
 */
export function modeAfterEditing(
  after: readonly CompareOverlay[],
  mode: PriceScaleMode,
): PriceScaleMode {
  return after.length === 0 && revertsToRegular(mode) ? 'regular' : mode;
}

/** Whether any of `overlays` is rebased onto the chart's scale, the only kind Percent is for. */
function rebasesOnChart(overlays: readonly CompareOverlay[]): boolean {
  return overlays.some((overlay) => overlay.scale.kind === 'main');
}

/**
 * The axis once an edit turned `before` into `after` (ours; DegenView has no line at its own
 * price). Percent comes with the rebased lines: the first one, added or switched to, puts a
 * Regular axis on Percent, as `modeAfterAdding` does, and taking the last one off (removed, or
 * switched to its own price or scale) puts Percent or Indexed to 100 back to Regular, as
 * `modeAfterEditing` does for the last market. A line at its own price reads on any axis.
 */
export function modeAfterChange(
  before: readonly CompareOverlay[],
  after: readonly CompareOverlay[],
  mode: PriceScaleMode,
): PriceScaleMode {
  const had = rebasesOnChart(before);
  const has = rebasesOnChart(after);
  if (!had && has) return modeAfterAdding(before, mode);
  if (had && !has) return revertsToRegular(mode) ? 'regular' : mode;
  return modeAfterEditing(after, mode);
}

/**
 * Whether the axis cannot compare the markets drawn on it (the Compare page's notice): a shown
 * market on the chart's scale over a Regular or Logarithmic axis, which reads rebased prices
 * rather than each market's change. Percent and Indexed to 100 are the remedy.
 */
export function axisCannotCompare(
  overlays: readonly CompareOverlay[],
  mode: PriceScaleMode,
): boolean {
  return (
    !revertsToRegular(mode) &&
    overlays.some((overlay) => overlay.visible && overlay.scale.kind === 'main')
  );
}
