// Ported from DegenView src/pine/compiler/program.rs (`VisualOutput::has_forced_overlay`,
// `VisualOutput::split_forced_overlay`) and src/model/pine/instance.rs (`VisualOrder::behind`)
// (GPL-3.0-only).
// Bridges an instance's decoded output store to the chart's `PineOutputView`, and splits
// `force_overlay` outputs off a pane script without mutating the store's own buffers.
import type { VisualOrder } from '@md/protocol/layout';
import {
  type ArrowOutput,
  type CandleOutput,
  type Decoded,
  DISPLAY,
  type FillOutput,
  type MarkerOutput,
  type PlotOutput,
} from '@md/protocol/pine';
import type { DecodedPineOutput, PineOutputView } from '../../api/index.ts';

/**
 * The structural shape of an output store (such as `@md/pine-bridge`'s `PineOutputStore`), typed
 * here so `@md/chart` stays independent of `@md/pine-bridge`.
 */
export interface PineStoreSource {
  readonly rev: number | null;
  readonly output: DecodedPineOutput | null;
  /** Where `output`'s bars sit on the chart's (`DecodedPineOutput.firstBarTime`). */
  readonly firstBarTime?: number | null;
}

/** An empty decoded Pine output snapshot (`overlay: true`, 0 bars, no outputs). */
export const EMPTY_PINE_OUTPUT: DecodedPineOutput = {
  overlay: true,
  barCount: 0,
  behindChart: false,
  plots: [],
  hlines: [],
  markers: [],
  arrows: [],
  backgrounds: [],
  barColors: [],
  fills: [],
  candles: [],
  lines: [],
  labels: [],
  boxes: [],
  linefills: [],
  polylines: [],
  tables: [],
  strategy: null,
};

/**
 * Creates a live `PineOutputView` backed by `store`. As deltas are applied to `store`, `revision`
 * and every output collection read the store's latest state in place; the owner says the chart's
 * `pineChanged()` when it applied one, and the next frame paints it. Before the first snapshot the view is
 * empty and says `fallbackOverlay`, the script's declared `overlay`, so a pane script's pane does
 * not wait for its first output to appear.
 */
export function createPineStoreView(
  store: PineStoreSource,
  fallbackOverlay = true,
): PineOutputView {
  return {
    get revision() {
      return store.rev ?? 0;
    },
    get overlay() {
      return store.output?.overlay ?? fallbackOverlay;
    },
    get barCount() {
      return store.output?.barCount ?? 0;
    },
    get firstBarTime() {
      return store.firstBarTime ?? null;
    },
    get behindChart() {
      return store.output?.behindChart ?? false;
    },
    get plots() {
      return store.output?.plots ?? EMPTY_PINE_OUTPUT.plots;
    },
    get hlines() {
      return store.output?.hlines ?? EMPTY_PINE_OUTPUT.hlines;
    },
    get markers() {
      return store.output?.markers ?? EMPTY_PINE_OUTPUT.markers;
    },
    get arrows() {
      return store.output?.arrows ?? EMPTY_PINE_OUTPUT.arrows;
    },
    get backgrounds() {
      return store.output?.backgrounds ?? EMPTY_PINE_OUTPUT.backgrounds;
    },
    get barColors() {
      return store.output?.barColors ?? EMPTY_PINE_OUTPUT.barColors;
    },
    get fills() {
      return store.output?.fills ?? EMPTY_PINE_OUTPUT.fills;
    },
    get candles() {
      return store.output?.candles ?? EMPTY_PINE_OUTPUT.candles;
    },
    get lines() {
      return store.output?.lines ?? EMPTY_PINE_OUTPUT.lines;
    },
    get labels() {
      return store.output?.labels ?? EMPTY_PINE_OUTPUT.labels;
    },
    get boxes() {
      return store.output?.boxes ?? EMPTY_PINE_OUTPUT.boxes;
    },
    get linefills() {
      return store.output?.linefills ?? EMPTY_PINE_OUTPUT.linefills;
    },
    get polylines() {
      return store.output?.polylines ?? EMPTY_PINE_OUTPUT.polylines;
    },
    get tables() {
      return store.output?.tables ?? EMPTY_PINE_OUTPUT.tables;
    },
    get strategy() {
      return store.output?.strategy ?? null;
    },
  };
}

/**
 * Whether an overlay script's visuals go behind the chart's own candles (`VisualOrder::behind`).
 */
export function isBehindChart(order: VisualOrder, declaredBehind: boolean): boolean {
  switch (order) {
    case 'script':
      return declaredBehind;
    case 'front':
      return false;
    case 'behind':
      return true;
  }
}

/**
 * Whether a script with its own pane asked (`force_overlay`) for some of its plots, markers,
 * arrows, candles or drawings to be drawn on the main chart (`VisualOutput::has_forced_overlay`).
 */
export function hasForcedOverlay(output: DecodedPineOutput): boolean {
  return (
    output.plots.some((plot) => plot.forceOverlay) ||
    output.markers.some((marker) => marker.forceOverlay) ||
    output.arrows.some((arrow) => arrow.forceOverlay) ||
    output.candles.some((candle) => candle.forceOverlay) ||
    output.lines.some((line) => line.forceOverlay) ||
    output.labels.some((label) => label.forceOverlay) ||
    output.boxes.some((boxed) => boxed.forceOverlay) ||
    output.tables.some((table) => table.forceOverlay) ||
    output.polylines.some((polyline) => polyline.forceOverlay)
  );
}

/**
 * Splits a pane script's output in two (`VisualOutput::split_forced_overlay`): what stays in its
 * pane, and what it forced onto the main chart.
 *
 * A forced plot, marker, arrow or candle stays in the pane output with its pane display bit
 * cleared, so a `fill()` between a forced plot and a pane plot still finds it; a `fill()` between
 * two forced plots goes to the main chart with them. Forced lines, labels, boxes, tables and
 * polylines move to the main chart and leave the pane; a linefill goes with its lines only when
 * both are forced.
 */
export function splitForcedOverlay(
  output: DecodedPineOutput,
): readonly [pane: DecodedPineOutput, forced: DecodedPineOutput] {
  const panePlots: Decoded<PlotOutput>[] = [];
  const forcedPlots: Decoded<PlotOutput>[] = [];
  for (const plot of output.plots) {
    if (plot.forceOverlay) {
      forcedPlots.push(plot);
      panePlots.push({ ...plot, display: plot.display & ~DISPLAY.pane });
    } else {
      panePlots.push(plot);
    }
  }

  const paneMarkers: Decoded<MarkerOutput>[] = [];
  const forcedMarkers: Decoded<MarkerOutput>[] = [];
  for (const marker of output.markers) {
    if (marker.forceOverlay) {
      forcedMarkers.push(marker);
      paneMarkers.push({ ...marker, display: marker.display & ~DISPLAY.pane });
    } else {
      paneMarkers.push(marker);
    }
  }

  const paneArrows: Decoded<ArrowOutput>[] = [];
  const forcedArrows: Decoded<ArrowOutput>[] = [];
  for (const arrow of output.arrows) {
    if (arrow.forceOverlay) {
      forcedArrows.push(arrow);
      paneArrows.push({ ...arrow, display: arrow.display & ~DISPLAY.pane });
    } else {
      paneArrows.push(arrow);
    }
  }

  const paneCandles: Decoded<CandleOutput>[] = [];
  const forcedCandles: Decoded<CandleOutput>[] = [];
  for (const candle of output.candles) {
    if (candle.forceOverlay) {
      forcedCandles.push(candle);
      paneCandles.push({ ...candle, display: candle.display & ~DISPLAY.pane });
    } else {
      paneCandles.push(candle);
    }
  }

  const forcedPlotIds = new Set(forcedPlots.map((plot) => plot.id));
  const paneFills: Decoded<FillOutput>[] = [];
  const forcedFills: Decoded<FillOutput>[] = [];
  for (const fill of output.fills) {
    if (forcedPlotIds.has(fill.plotA) && forcedPlotIds.has(fill.plotB)) {
      forcedFills.push(fill);
    } else {
      paneFills.push(fill);
    }
  }

  const forcedLines = output.lines.filter((line) => line.forceOverlay);
  const paneLines = output.lines.filter((line) => !line.forceOverlay);
  const forcedLabels = output.labels.filter((label) => label.forceOverlay);
  const paneLabels = output.labels.filter((label) => !label.forceOverlay);
  const forcedBoxes = output.boxes.filter((boxed) => boxed.forceOverlay);
  const paneBoxes = output.boxes.filter((boxed) => !boxed.forceOverlay);
  const forcedTables = output.tables.filter((table) => table.forceOverlay);
  const paneTables = output.tables.filter((table) => !table.forceOverlay);
  const forcedPolylines = output.polylines.filter((polyline) => polyline.forceOverlay);
  const panePolylines = output.polylines.filter((polyline) => !polyline.forceOverlay);

  const forcedLineIds = new Set(forcedLines.map((line) => line.id));
  const forcedLinefills = output.linefills.filter(
    (fill) => forcedLineIds.has(fill.line1) && forcedLineIds.has(fill.line2),
  );
  const paneLinefills = output.linefills.filter(
    (fill) => !(forcedLineIds.has(fill.line1) && forcedLineIds.has(fill.line2)),
  );

  const pane: DecodedPineOutput = {
    ...output,
    plots: panePlots,
    markers: paneMarkers,
    arrows: paneArrows,
    candles: paneCandles,
    fills: paneFills,
    lines: paneLines,
    labels: paneLabels,
    boxes: paneBoxes,
    tables: paneTables,
    polylines: panePolylines,
    linefills: paneLinefills,
  };

  const forced: DecodedPineOutput = {
    ...EMPTY_PINE_OUTPUT,
    overlay: true,
    barCount: output.barCount,
    firstBarTime: output.firstBarTime ?? null,
    behindChart: false,
    plots: forcedPlots,
    markers: forcedMarkers,
    arrows: forcedArrows,
    candles: forcedCandles,
    fills: forcedFills,
    lines: forcedLines,
    labels: forcedLabels,
    boxes: forcedBoxes,
    tables: forcedTables,
    polylines: forcedPolylines,
    linefills: forcedLinefills,
  };

  return [pane, forced] as const;
}
