// Ported from DegenView src/ui/chart/card/frame.rs (`split_forced_overlays`, `frame_layout`'s
// `pane_outputs`, `overlay_outputs` and `bar_color_outputs`) and src/ui/chart/card/scripts.rs
// (`draw_script_pane`) (GPL-3.0-only).
// Resolves which Pine outputs paint on the price chart (behind or in front of the candles) and
// which paint in their own script panes, and provides the `ScaleContributor` that fits the main
// scale, each pane's scale, and the right margin's future bars to what the scripts draw.
import type { PineInstanceId, VisualOrder } from '@md/protocol/layout';
import {
  barCount,
  type DecodedPineOutput,
  type PaneFrame,
  type PineFrame,
  type Rect,
} from '../../api/index.ts';
import type { ContributorView, ScaleContributor } from '../../engine/frame.ts';
import type { Extent } from '../../scale/index.ts';
import { futureBars, outputTail, overlayExtent, paneExtent } from '../series/geometry.ts';
import { hasForcedOverlay, isBehindChart, splitForcedOverlay } from '../store-adapter/index.ts';

/** One overlay output placed on the price chart, with whether it sits behind the candles. */
export interface PlacedOverlayOutput {
  readonly instanceId: PineInstanceId;
  readonly visualOrder: VisualOrder;
  readonly behind: boolean;
  readonly output: DecodedPineOutput;
}

/** One non-overlay output placed in its own script pane. */
export interface PlacedPaneOutput {
  readonly instanceId: PineInstanceId;
  readonly name: string;
  readonly collapsed: boolean;
  readonly visualOrder: VisualOrder;
  readonly output: DecodedPineOutput;
}

/** The visible scripts of a frame split into their overlay, pane and `barcolor()` outputs. */
export interface ResolvedPineFrames {
  readonly overlayOutputs: readonly PlacedOverlayOutput[];
  readonly paneOutputs: readonly PlacedPaneOutput[];
  readonly barColorOutputs: readonly DecodedPineOutput[];
}

/**
 * Splits a chart's `pine` instances into the overlay outputs (including `force_overlay` items
 * split off from pane scripts), the pane outputs, and the `barcolor()` outputs (`split_forced_overlays`
 * and `frame_layout`). Hidden instances are skipped.
 */
export function resolvePineFrames(pine: readonly PineFrame[]): ResolvedPineFrames {
  const visible = [...pine]
    .filter((instance) => instance.placement.visible)
    .sort((a, b) => a.placement.order - b.placement.order);

  const overlayOutputs: PlacedOverlayOutput[] = [];
  const paneOutputs: PlacedPaneOutput[] = [];
  const barColorOutputs: DecodedPineOutput[] = [];

  for (const instance of visible) {
    const { instanceId, placement, output } = instance;
    barColorOutputs.push(output);

    if (!output.overlay && hasForcedOverlay(output)) {
      const [pane, forced] = splitForcedOverlay(output);
      paneOutputs.push({
        instanceId,
        name: placement.name,
        collapsed: placement.paneCollapsed === true,
        visualOrder: placement.visualOrder,
        output: pane,
      });
      overlayOutputs.push({
        instanceId,
        visualOrder: placement.visualOrder,
        behind: isBehindChart(placement.visualOrder, forced.behindChart),
        output: forced,
      });
    } else if (!output.overlay) {
      paneOutputs.push({
        instanceId,
        name: placement.name,
        collapsed: placement.paneCollapsed === true,
        visualOrder: placement.visualOrder,
        output,
      });
    } else {
      overlayOutputs.push({
        instanceId,
        visualOrder: placement.visualOrder,
        behind: isBehindChart(placement.visualOrder, output.behindChart),
        output,
      });
    }
  }

  return { overlayOutputs, paneOutputs, barColorOutputs };
}

/**
 * The plot rectangle inside a script `pane` (`draw_script_pane`: `price_plot.left()..right()`
 * horizontally, `pane.top() + 8..pane.bottom() - 8` vertically); `null` while collapsed or too
 * short to draw in.
 */
export function panePlotRect(framePlot: Rect, pane: PaneFrame): Rect | null {
  if (pane.collapsed || pane.scale === null || pane.scale.height <= 1) return null;
  return {
    x: framePlot.x,
    y: pane.scale.top,
    width: framePlot.width,
    height: pane.scale.height,
  };
}

function extentFromValues(values: readonly number[]): Extent | null {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (Number.isFinite(value)) {
      if (value < low) low = value;
      if (value > high) high = value;
    }
  }
  return low <= high ? { low, high } : null;
}

/**
 * The scale contributor for Pine outputs (`engine.addContributor`):
 * - `futureBars`: slots past the newest bar that overlay drawings reach;
 * - `main`: the vertical extent of overlay scripts (and `force_overlay` outputs) on the price chart;
 * - `pane`: the vertical extent of a script pane's outputs (`buildFrame` pads it with `paneRange`).
 *
 * Both extents read the bars in view, as the main series does. DegenView's `overlay_extent` and
 * `pane_value_range` read the newest bars whatever the scroll, which stretches a scrolled-back
 * scale to values off screen. `futureBars` caps the reach at the bars held, not at the bars shown
 * as DegenView does: the engine gives it no viewport.
 */
export const pineScaleContributor: ScaleContributor = {
  id: 'pine-series',
  futureBars(view: Omit<ContributorView, 'start' | 'end'>): number {
    const total = barCount(view.bars);
    if (total === 0) return 0;
    const { overlayOutputs } = resolvePineFrames(view.pine);
    let maxFuture = 0;
    for (const entry of overlayOutputs) {
      const ahead = outputTail(entry.output, view.bars, total);
      maxFuture = Math.max(maxFuture, futureBars(entry.output, total, ahead));
    }
    return maxFuture;
  },
  main(view: ContributorView): Extent | null {
    const total = barCount(view.bars);
    const start = Math.max(0, view.start);
    const end = Math.min(total, view.end);
    const shownCount = Math.max(0, end - start);
    if (shownCount === 0) return null;
    const { overlayOutputs } = resolvePineFrames(view.pine);
    if (overlayOutputs.length === 0) return null;
    const extent = overlayExtent(
      overlayOutputs.map((entry) => entry.output),
      shownCount,
      overlayOutputs.map((entry) => outputTail(entry.output, view.bars, end)),
    );
    return extentFromValues(extent.values);
  },
  pane(instanceId: PineInstanceId, view: ContributorView): Extent | null {
    const total = barCount(view.bars);
    const start = Math.max(0, view.start);
    const end = Math.min(total, view.end);
    const shownCount = Math.max(0, end - start);
    if (shownCount === 0) return null;
    const { paneOutputs } = resolvePineFrames(view.pine);
    const entry = paneOutputs.find((candidate) => candidate.instanceId === instanceId);
    if (entry === undefined) return null;
    return paneExtent(entry.output, shownCount, outputTail(entry.output, view.bars, end));
  },
};
