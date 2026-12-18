// What a tool reads of the chart it draws on: one frame's projection and bars, the magnet in force
// and the kind of pointer. Built by the framework for each event and each paint from the
// `FrameState`, so a tool never sees the engine and a test builds one in a few lines.
import {
  barAt,
  barCount,
  type Ctx2DTextMetrics,
  type FrameFormat,
  type FrameTheme,
  type MagnetMode,
  type Projection,
  type Rect,
} from '@md/chart/api';
import type { Candle } from '@md/protocol/base';
import type { DrawingText } from './text.ts';

/**
 * The bars the chart draws (DegenView's `TimeIndex::bars`): the constructed bars on a price-based
 * type, else the candles. Bar `i` sits at index `i` of the projection.
 */
export interface BarAccess {
  readonly count: number;
  /** Bar `index`, or `null` off the data (a blank slot, a fractional index). */
  at(index: number): Candle | null;
}

/** A `BarAccess` over a bar block. */
export function barAccess(block: Float64Array): BarAccess {
  const count = barCount(block);
  return { count, at: (index) => barAt(block, index) };
}

/**
 * One frame, as a tool reads it. Drawings live on the price chart only: the projection's price
 * map is the price chart's, and a pane value is never a drawing's price.
 */
export interface ToolContext {
  /** Anchors to pixels and back: `x(indexOfTime(time))`, `y(price)`, and their inverses. */
  readonly projection: Projection;
  /** The price chart's plot; endless lines are cut to it. */
  readonly plot: Rect;
  readonly bars: BarAccess;
  /**
   * The magnet in force for this event: the tab's mode with the invert key (`modKey`) applied.
   * The framework snaps placed and dragged anchors with it, never freehand samples or a drawing
   * moved whole (drawing-tools.md, Magnet and Keep drawing).
   */
  readonly magnet: MagnetMode;
  /** The pointer is a finger: handles and strokes reach further (`handleReach`). */
  readonly coarse: boolean;
  /** How the chart writes prices and times: a tool's labels and statistics agree with the axes. */
  readonly format: FrameFormat;
  readonly theme: FrameTheme;
  /** Words the drawing tools paint on the canvas; defaults to `DRAWING_TEXT_EN`. */
  readonly text?: DrawingText;
  /**
   * `text` measured in the CSS `font`, as the painting context will draw it: what a tool sizes a
   * text box with before it paints (DegenView's `Projection.measure`).
   */
  measure(text: string, font: string): Ctx2DTextMetrics;
}
