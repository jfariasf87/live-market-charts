// The words the chart engine paints on its canvases and exposes as button tooltips. The app passes
// its active message catalog's chart section; without one, every layer uses English (`CHART_TEXT_EN`).

/** Every word `@md/chart` paints on canvas or attaches to a canvas button tooltip. */
export interface ChartText {
  /** Short OHLC labels in the crosshair readout and values tooltip. */
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volume: string;
  readonly market: string;
  readonly change: string;
  /** Constructed-bar readout labels (Kagi, Point & Figure, Renko, Range, Line Break, Heikin Ashi). */
  readonly from: string;
  readonly to: string;
  readonly line: string;
  readonly thick: string;
  readonly thin: string;
  readonly fromCandle: string;
  readonly toCandle: string;
  readonly live: string;
  /** Fallback titles for unnamed Pine series in the readout and values tooltip. */
  readonly bars: string;
  readonly candles: string;
  readonly plot: string;
  /** Compared-market crosshair card status for a hidden overlay. */
  readonly hidden: string;
  /** Overflow line in the overlay card and values tooltip (`+N more`). */
  readonly more: (count: number) => string;
  /** Constructed chart type names in the crosshair readout. */
  readonly syntheticType: {
    readonly heikinAshi: string;
    readonly brick: string;
    readonly line: string;
    readonly rangeBar: string;
    readonly kagi: string;
    readonly pointAndFigure: string;
  };
  /** Tooltips for the canvas navigation buttons. */
  readonly nav: {
    readonly zoom_in: string;
    readonly zoom_out: string;
    readonly scroll_left: string;
    readonly scroll_right: string;
    readonly reset: string;
  };
  /** Tooltips for the canvas script-pane buttons. */
  readonly pane: {
    readonly moveUp: string;
    readonly moveDown: string;
    readonly expand: string;
    readonly collapse: string;
    readonly restore: string;
    readonly maximize: string;
    readonly remove: string;
  };
}

/** The English defaults used when no custom `ChartText` is passed. */
export const CHART_TEXT_EN: ChartText = {
  open: 'O',
  high: 'H',
  low: 'L',
  close: 'C',
  volume: 'Vol',
  market: 'Mkt',
  change: 'Chg',
  from: 'From',
  to: 'To',
  line: 'Line',
  thick: 'thick',
  thin: 'thin',
  fromCandle: 'From candle',
  toCandle: 'to',
  live: 'Live',
  bars: 'Bars',
  candles: 'Candles',
  plot: 'Plot',
  hidden: 'hidden',
  more: (count) => `+${count} more`,
  syntheticType: {
    heikinAshi: 'Heikin Ashi',
    brick: 'Brick',
    line: 'Line',
    rangeBar: 'Range bar',
    kagi: 'Kagi',
    pointAndFigure: 'Point & Figure',
  },
  nav: {
    zoom_in: 'Zoom in',
    zoom_out: 'Zoom out',
    scroll_left: 'Scroll to the left',
    scroll_right: 'Scroll to the right',
    reset: 'Reset chart view',
  },
  pane: {
    moveUp: 'Move pane up',
    moveDown: 'Move pane down',
    expand: 'Expand pane',
    collapse: 'Collapse pane',
    restore: 'Restore pane',
    maximize: 'Maximize pane',
    remove: 'Remove script from the chart',
  },
};
