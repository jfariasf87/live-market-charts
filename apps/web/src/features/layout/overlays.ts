// Pure compare-overlay edits on a layout chart, combining `@md/core/chart/overlay` list operations
// with `@md/chart/overlay` scale-mode rules so the overlay edit and any automatic Regular <-> Percent
// axis switch happen together in a single undo step.
import { modeAfterChange } from '@md/chart/overlay';
import {
  type AddOverlayOptions,
  type AddOverlayOutcome,
  addOverlay,
  applyOverlayCommand,
  defaultOverlayScale,
  type OverlayCommand,
} from '@md/core/chart/overlay';
import type { MarketRef } from '@md/protocol/base';
import type { ChartId, LayoutContent } from '@md/protocol/layout';

export interface LayoutAddOverlayResult {
  readonly content: LayoutContent;
  readonly outcome: AddOverlayOutcome;
  readonly changed: boolean;
}

export interface LayoutEditOverlayResult {
  readonly content: LayoutContent;
  readonly changed: boolean;
}

/**
 * Adds `market` as a compare overlay on `chartId`: at its own price when it is the chart's asset on
 * another exchange, otherwise rebased (`defaultOverlayScale`), unless `options` name a scale. The
 * first rebased line over a Regular axis switches it to Percent in the same step.
 */
export function addChartOverlay(
  content: LayoutContent,
  chartId: ChartId,
  market: MarketRef,
  options?: AddOverlayOptions,
): LayoutAddOverlayResult {
  const target = content.charts.find((chart) => chart.id === chartId);
  if (target === undefined) {
    return { content, outcome: { kind: 'main_market' }, changed: false };
  }
  const result = addOverlay(target.overlays, target.market, market, {
    ...options,
    scale: options?.scale ?? defaultOverlayScale(target.market, market),
  });
  if (result.outcome.kind !== 'added') {
    return { content, outcome: result.outcome, changed: false };
  }
  const nextScale = modeAfterChange(target.overlays, result.overlays, target.scaleMode);
  const charts = content.charts.map((chart) =>
    chart.id === chartId ? { ...chart, overlays: result.overlays, scaleMode: nextScale } : chart,
  );
  return {
    content: { ...content, charts },
    outcome: result.outcome,
    changed: true,
  };
}

/**
 * Applies `command` to `chartId`'s overlays. The first rebased line (switched to) puts a Regular
 * axis on Percent; taking the last rebased line or the last overlay off puts a Percent or Indexed
 * axis back to Regular (Logarithmic stays), in the same undo step.
 */
export function editChartOverlays(
  content: LayoutContent,
  chartId: ChartId,
  command: OverlayCommand,
): LayoutEditOverlayResult {
  const target = content.charts.find((chart) => chart.id === chartId);
  if (target === undefined) return { content, changed: false };
  const result = applyOverlayCommand(target.overlays, command);
  if (!result.changed) return { content, changed: false };
  const nextScale = modeAfterChange(target.overlays, result.overlays, target.scaleMode);
  const charts = content.charts.map((chart) =>
    chart.id === chartId ? { ...chart, overlays: result.overlays, scaleMode: nextScale } : chart,
  );
  return { content: { ...content, charts }, changed: true };
}
