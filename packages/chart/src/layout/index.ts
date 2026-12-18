// Ported from DegenView src/ui/chart/card/frame.rs (`ChartCard::frame_layout`), the pane geometry
// of src/ui/chart/card/scripts.rs (`draw_script_pane`) and src/ui/chart/card/mod.rs
// (`MIN_PLOT_HEIGHT`, `truncated`) (GPL-3.0-only).
// Where a frame's parts go, top to bottom: the price chart's plot with its price axis on the right,
// the time axis under it, then the script panes, which share the axis column. The axis is as wide
// as the widest label it holds, and the labels depend on the scales, which depend on the heights:
// so the layout is made in two steps, the split by height first, then the axis width.
import { axisWidth, type PaneHeights, splitPanes } from '@md/core/chart/canvas';
import type { PineInstanceId } from '@md/protocol/layout';
import type { ChartSize, Rect } from '../api/index.ts';
import type { ScaleMetrics } from '../theme/index.ts';

/** The least a price chart is worth drawing: below it only its time axis stays. */
export const MIN_PLOT_HEIGHT = 16;
/** How far a pane's scale stays inside its top and bottom, so its outermost labels fit. */
export const PANE_SCALE_INSET = 8;
/** The longest pane title written out; a longer one is cut and ends in an ellipsis. */
export const PANE_TITLE_CHARS = 36;

/** One script pane as the layout needs it: who it is, what it is called, whether it is folded. */
export interface PaneEntry {
  readonly instanceId: PineInstanceId;
  readonly name: string;
  readonly collapsed: boolean;
}

/** A pane's band across the chart, before the axis column is taken out of it. */
export interface PaneBand {
  readonly entry: PaneEntry;
  readonly top: number;
  readonly height: number;
}

/** The chart split by height: what every scale needs before the axis width is known. */
export interface ChartSplit {
  readonly size: ChartSize;
  /** The price chart and its time axis, above the panes, full width. */
  readonly main: Rect;
  /** The plot's bottom, which is the time axis' top. */
  readonly plotBottom: number;
  readonly timeAxisHeight: number;
  readonly heights: PaneHeights;
  readonly panes: readonly PaneBand[];
  /** The maximized pane, when it is one of `panes`. */
  readonly maximized: PineInstanceId | null;
}

/**
 * Splits a chart of `size` into its main area and its panes (`frame_layout`, before the axis):
 * expanded panes share 30 % of the height, a collapsed one is its 24 px strip, and a maximized one
 * takes all but the strips and the time axis (`splitPanes`).
 */
export function splitChart(
  size: ChartSize,
  panes: readonly PaneEntry[],
  maximized: PineInstanceId | null,
  timeAxisHeight: number,
): ChartSplit {
  const width = Number.isFinite(size.cssWidth) ? Math.max(size.cssWidth, 0) : 0;
  const height = Number.isFinite(size.cssHeight) ? Math.max(size.cssHeight, 0) : 0;
  const shown = panes.some((pane) => pane.instanceId === maximized) ? maximized : null;
  const heights = splitPanes(
    height,
    panes.map((pane) => ({ id: pane.instanceId, collapsed: pane.collapsed })),
    shown,
    timeAxisHeight,
  );
  const paneArea = heights.panes.reduce((sum, each) => sum + each, 0);
  const mainHeight = Math.max(height - paneArea, 0);
  let top = mainHeight;
  const bands = panes.map((entry, index) => {
    const band = { entry, top, height: heights.panes[index] ?? 0 };
    top += band.height;
    return band;
  });
  return {
    size,
    main: { x: 0, y: 0, width, height: mainHeight },
    plotBottom: Math.max(mainHeight - timeAxisHeight, 0),
    timeAxisHeight,
    heights,
    panes: bands,
    maximized: shown,
  };
}

/** The price axis' width for its widest label (`axis_width`), within what the text size allows. */
export function priceAxisWidth(widestLabel: number, metrics: ScaleMetrics): number {
  return axisWidth(widestLabel, metrics.minAxisWidth, metrics.maxAxisWidth);
}

/** One script pane, placed. */
export interface PaneLayout {
  readonly entry: PaneEntry;
  /** The pane left of the axis column; a collapsed one is its title strip. */
  readonly rect: Rect;
  /** Its price-axis column. */
  readonly axis: Rect;
  /** Where its scale runs: the pane less `PANE_SCALE_INSET` at the top and the bottom. */
  readonly scaleTop: number;
  readonly scaleHeight: number;
  /**
   * Whether a separator lies on its top edge: every pane but one maximized under the time axis,
   * whose line the time axis already draws.
   */
  readonly separated: boolean;
}

/** Every part of a frame, placed. */
export interface ChartLayout {
  readonly split: ChartSplit;
  readonly axisWidth: number;
  readonly plot: Rect;
  readonly priceAxis: Rect;
  /** Under the plot only: the corner under the price axis is neither axis. */
  readonly timeAxis: Rect;
  readonly panes: readonly PaneLayout[];
  /** The price chart has room to be drawn; if not, only its time axis stays. */
  readonly mainVisible: boolean;
}

/** `split` with the axis column `width` wide taken out of its right side (`frame_layout`). */
export function placeAxis(split: ChartSplit, width: number): ChartLayout {
  const { main, plotBottom } = split;
  const axis = Math.min(Math.max(width, 0), main.width);
  const right = main.width - axis;
  const panes = split.panes.map(
    (band, index): PaneLayout => ({
      entry: band.entry,
      rect: { x: 0, y: band.top, width: right, height: band.height },
      axis: { x: right, y: band.top, width: axis, height: band.height },
      scaleTop: band.top + PANE_SCALE_INSET,
      scaleHeight: Math.max(band.height - 2 * PANE_SCALE_INSET, 0),
      separated: index > 0 || !split.heights.mainCollapsed || band.top > main.y + main.height,
    }),
  );
  return {
    split,
    axisWidth: axis,
    plot: { x: 0, y: 0, width: right, height: plotBottom },
    priceAxis: { x: right, y: 0, width: axis, height: plotBottom },
    timeAxis: { x: 0, y: plotBottom, width: right, height: main.height - plotBottom },
    panes,
    mainVisible: plotBottom >= MIN_PLOT_HEIGHT,
  };
}

/** `label` cut to `max` characters, the last an ellipsis (`truncated`). */
export function truncated(label: string, max: number): string {
  const characters = [...label];
  if (characters.length <= max) return label;
  return `${characters.slice(0, Math.max(max - 1, 0)).join('')}…`;
}
