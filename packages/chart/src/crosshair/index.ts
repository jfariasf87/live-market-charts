// Ported from DegenView src/ui/chart/card/{crosshair,values_tooltip,cursor,demonstration}.rs
// (GPL-3.0-only).
// The crosshair and what rides on it: its vertical and horizontal lines, their price and time tags
// on the axes, the OHLC and compared-markets readouts, the values tooltip on long press, the Dot
// cursor's dot, another chart's linked crosshair column, and Demonstration's fading marks.
import { COLLAPSED_PANE_HEIGHT } from '@md/core/chart/canvas';
import {
  chartTypeDataClass,
  isSyntheticChartType,
  priceSourceValue,
  valueSourceFor,
} from '@md/core/chart/kind';
import type { Anchor } from '@md/protocol/drawing';
import {
  barAt,
  barCount,
  type ChartMarket,
  type ChartPointerEvent,
  type Ctx2D,
  cursorCaps,
  type FrameState,
  LAYERS,
  type Layer,
  type Point,
  type Projection,
  type Rect,
  sameChartMarket,
} from '../api/index.ts';
import type { ChartEngine } from '../engine/engine.ts';
import { contains, type RegionHit } from '../hit/index.ts';
import { CLICK_DISTANCE, type Interaction } from '../interaction/gestures.ts';
import { MIN_PLOT_HEIGHT } from '../layout/index.ts';
import { overlayFrameOf } from '../overlay/resolve.ts';
import { horizontalLines, verticalLines } from '../render/index.ts';
import { themeMetrics, withOpacity } from '../theme/index.ts';
import { type Mark, Marks } from './demo.ts';
import { keptLegend, paintLegend } from './legend.ts';
import {
  barColorFor,
  belowHeader,
  paintOhlcReadout,
  paintOverlayReadout,
  paintOverlayRings,
  previousCloseAt,
  readoutRows,
  type SyntheticCache,
} from './readout.ts';
import { paintValuesTooltip } from './values-tooltip.ts';

/** The fill of the crosshair's price and time tags (`Color32::from_gray(79)`). */
export const TAG_FILL = '#4f4f4f';
/** The colour of Demonstration's dots and strokes (`kit::ORANGE`). */
export const DEMO_ORANGE = '#ff9f0a';
/** The Dot cursor's radius in CSS pixels (`cursor::DOT_RADIUS`). */
export const DOT_RADIUS = 3;
/** Demonstration's stroke width and dot radius (`demonstration::{STROKE_WIDTH, DOT_RADIUS}`). */
export const DEMO_STROKE_WIDTH = 4;
export const DEMO_DOT_RADIUS = 6;
/** The time tag's width at a 9 px time-axis font (`116.0 * time_size / 9.0`). */
const TIME_TAG_WIDTH_AT_9 = 116;

/** What the crosshair is made with. */
export interface CrosshairOptions {
  /** The frame clock (the one pointer events carry), for marks that fade. */
  readonly now: () => number;
  /**
   * The chart's legend (`legend.ts`) in place of the crosshair's boxed readout: always there, at
   * the plot's top over the app's header, on the bar under the crosshair or the newest at rest,
   * telling where its place ends (`legendChanged`) so the app puts its header under it. The app's
   * charts have it (`createChart`); without it the readout is DegenView's box, under the header.
   */
  readonly legend?: boolean;
}

interface ResolvedCrosshair {
  readonly x: number;
  readonly isOwner: boolean;
}

function mainVisible(frame: FrameState): boolean {
  return frame.scale !== null && frame.plot.height >= MIN_PLOT_HEIGHT;
}

/**
 * Where the crosshair's column lies on this chart's plot (`ChartCard::crosshair_column`). The
 * owner's is under its pointer; any other chart's is at `engine.linkedCrosshairTime`, wherever
 * that falls on its own bars. A price-based chart, or one that does not reach the instant on
 * screen, has none.
 */
function crosshairColumn(frame: FrameState, linkedTime: number | null): ResolvedCrosshair | null {
  const { pointer, plot, projection, bars, chartType } = frame;
  if (pointer !== null && (pointer.region === 'plot' || pointer.region === 'pane')) {
    if (pointer.x >= plot.x && pointer.x <= plot.x + plot.width) {
      return { x: pointer.x, isOwner: true };
    }
  }
  if (linkedTime === null || !Number.isFinite(linkedTime)) return null;
  if (isSyntheticChartType(chartType) || barCount(bars) === 0) return null;
  const x = projection.x(projection.indexOfTime(linkedTime));
  if (!Number.isFinite(x) || x < plot.x || x > plot.x + plot.width) return null;
  return { x, isOwner: false };
}

function anchorAt(point: Point, projection: Projection): Anchor {
  const time = projection.timeAt(projection.indexAt(point.x));
  return {
    time: Number.isFinite(time) ? Math.max(time, 0) : 0,
    price: projection.priceAt(point.y),
  };
}

function pointOf(anchor: Anchor, projection: Projection): Point {
  return {
    x: projection.x(projection.indexOfTime(anchor.time)),
    y: projection.y(anchor.price),
  };
}

function clampToPlot(plot: Rect, x: number, y: number): Point {
  return {
    x: Math.min(Math.max(x, plot.x), plot.x + plot.width),
    y: Math.min(Math.max(y, plot.y), plot.y + plot.height),
  };
}

function paintFilledCircle(
  ctx: Ctx2D,
  x: number,
  y: number,
  radius: number,
  fill: string,
  stroke?: { readonly color: string; readonly width: number },
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke !== undefined) {
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.setLineDash([]);
    ctx.stroke();
  }
  ctx.restore();
}

function paintPriceTag(ctx: Ctx2D, frame: FrameState, y: number, price: number): void {
  const metrics = themeMetrics(frame.theme);
  const half = metrics.tagHalfHeight;
  const left = frame.plot.x + frame.plot.width + 3;
  const right = frame.size.cssWidth - 3;
  const width = Math.max(right - left, 0);
  const height = half * 2;
  ctx.save();
  ctx.fillStyle = frame.theme.palette.crosshairTag ?? TAG_FILL;
  ctx.fillRect(left, y - half, width, height);
  ctx.font = frame.theme.priceFont;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(frame.format.tag(price), left + width / 2, y);
  ctx.restore();
}

function paintTimeTag(ctx: Ctx2D, frame: FrameState, x: number, openTime: number): void {
  const metrics = themeMetrics(frame.theme);
  const tagWidth = (TIME_TAG_WIDTH_AT_9 * metrics.timeSize) / 9;
  const tagHeight = Math.max(metrics.timeAxisHeight - 6, 0);
  const { plot, timeAxis } = frame;
  const centerY = frame.size.cssHeight - metrics.timeAxisHeight / 2;
  const axisTop = plot.y + plot.height;
  const axisBottom = timeAxis.y + timeAxis.height;
  const left = Math.max(x - tagWidth / 2, plot.x);
  const right = Math.min(x + tagWidth / 2, plot.x + plot.width);
  const top = Math.max(centerY - tagHeight / 2, axisTop);
  const bottom = Math.min(centerY + tagHeight / 2, axisBottom);
  if (right <= left || bottom <= top) return;
  ctx.save();
  ctx.fillStyle = frame.theme.palette.crosshairTag ?? TAG_FILL;
  ctx.fillRect(left, top, right - left, bottom - top);
  ctx.font = frame.theme.timeFont;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(frame.timeZone.timestamp(openTime), (left + right) / 2, (top + bottom) / 2);
  ctx.restore();
}

/**
 * The Dot cursor: a small mark under the live pointer where the system pointer is hidden
 * (`ChartCard::paint_dot`). Only while the interaction actually hides it (`dot_shown`): a pan's
 * grabbing hand, a button, Zoom In or a drawing's own cursor shows instead of the dot.
 */
function paintDot(ctx: Ctx2D, frame: FrameState, systemPointer: string): void {
  const caps = cursorCaps(frame.cursor);
  if (caps.pointer !== 'hidden' || systemPointer !== 'none' || !mainVisible(frame)) return;
  const { pointer, plot, theme } = frame;
  if (pointer === null || pointer.region !== 'plot' || !contains(plot, pointer.x, pointer.y)) {
    return;
  }
  paintFilledCircle(ctx, pointer.x, pointer.y, DOT_RADIUS, theme.palette.text, {
    color: theme.background.top,
    width: 1,
  });
}

function paintMark(ctx: Ctx2D, projection: Projection, mark: Mark, alpha: number): void {
  if (alpha <= 0) return;
  const ink = alpha >= 1 ? DEMO_ORANGE : withOpacity(DEMO_ORANGE, alpha);
  if (mark.shape.kind === 'dot') {
    const at = pointOf(mark.shape.at, projection);
    if (Number.isFinite(at.x) && Number.isFinite(at.y)) {
      paintFilledCircle(ctx, at.x, at.y, DEMO_DOT_RADIUS, ink);
    }
    return;
  }
  const screen = mark.shape.points
    .map((point) => pointOf(point, projection))
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (screen.length === 0) return;
  if (screen.length === 1) {
    const only = screen[0];
    if (only !== undefined) {
      paintFilledCircle(ctx, only.x, only.y, DEMO_STROKE_WIDTH / 2, ink);
    }
    return;
  }
  const first = screen[0];
  const last = screen.at(-1);
  if (first !== undefined) paintFilledCircle(ctx, first.x, first.y, DEMO_STROKE_WIDTH / 2, ink);
  if (last !== undefined) paintFilledCircle(ctx, last.x, last.y, DEMO_STROKE_WIDTH / 2, ink);
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.lineWidth = DEMO_STROKE_WIDTH;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);
  ctx.beginPath();
  screen.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  ctx.stroke();
  ctx.restore();
}

function paintDemonstration(ctx: Ctx2D, frame: FrameState, demo: Marks, now: number): void {
  if (!mainVisible(frame) || !cursorCaps(frame.cursor).highlights) return;
  demo.prune(now);
  const held = demo.marks();
  if (held.length === 0) return;
  const { plot, projection } = frame;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  for (const mark of held) {
    paintMark(ctx, projection, mark, Marks.alpha(mark, now));
  }
  ctx.restore();
}

interface DemoPress {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly altKey: boolean;
  dragging: boolean;
}

/**
 * Puts the crosshair layer on `engine` (`LAYERS.crosshair`): the lines and their axis tags, the
 * readout, the values tooltip of a long press, the Dot cursor's dot, another chart's linked column
 * (`engine.linkedCrosshairTime`) and Demonstration's fading marks, heard through
 * `interaction.observe`. Returns what takes it all off again.
 */
export function attachCrosshair(
  engine: ChartEngine,
  interaction: Interaction,
  options: CrosshairOptions,
): () => void {
  const demo = new Marks();
  const syntheticCache: SyntheticCache = {};
  let lastMarket: ChartMarket | null = engine.frame().market;
  let press: DemoPress | null = null;

  const syncState = (frame: FrameState, now: number): boolean => {
    // Another market drops the marks (`abort_drawing`): they point at bars it does not have.
    const marketChanged = !sameChartMarket(lastMarket, frame.market);
    lastMarket = frame.market;
    if (marketChanged) {
      demo.clear();
      press = null;
    }
    const caps = cursorCaps(frame.cursor);
    if (!caps.highlights) {
      demo.clear();
      press = null;
      return false;
    }
    const allowed = mainVisible(frame) && frame.drawings.armed === null;
    if (!allowed) {
      demo.end(now);
      press = null;
    }
    return allowed;
  };

  const stopObserving = interaction.observe((event: ChartPointerEvent, region: RegionHit) => {
    const frame = engine.frame();
    const now = options.now();
    if (!syncState(frame, now)) return;

    if (event.phase === 'down') {
      if (event.button !== 'primary' || !event.isPrimary) return;
      if (region.region !== 'plot' || !contains(frame.plot, event.x, event.y)) return;
      if (engine.hits.at(event.x, event.y) !== null) return;
      press = {
        pointerId: event.pointerId,
        x: event.x,
        y: event.y,
        altKey: event.altKey,
        dragging: false,
      };
      return;
    }

    if (press === null || press.pointerId !== event.pointerId) return;

    if (event.phase === 'move') {
      if (!event.pressed && event.pointerType === 'mouse') {
        demo.end(now);
        press = null;
        engine.repaint(['pointer']);
        return;
      }
      if (!press.dragging && Math.hypot(event.x - press.x, event.y - press.y) > CLICK_DISTANCE) {
        press.dragging = true;
        demo.begin(anchorAt({ x: press.x, y: press.y }, frame.projection), now);
      }
      if (press.dragging && demo.isDrawing()) {
        const clamped = clampToPlot(frame.plot, event.x, event.y);
        demo.extend(anchorAt(clamped, frame.projection));
        engine.repaint(['pointer']);
      }
      return;
    }

    if (event.phase === 'up') {
      if (event.button !== 'primary') return;
      if (press.dragging && demo.isDrawing()) {
        const clamped = clampToPlot(frame.plot, event.x, event.y);
        demo.extend(anchorAt(clamped, frame.projection));
        demo.end(now);
        press = null;
        engine.repaint(['pointer']);
        return;
      }
      if (
        !press.dragging &&
        (event.altKey || press.altKey) &&
        contains(frame.plot, event.x, event.y)
      ) {
        demo.dot(anchorAt({ x: event.x, y: event.y }, frame.projection), now);
        press = null;
        engine.repaint(['pointer']);
        return;
      }
      press = null;
      return;
    }

    if (event.phase === 'cancel') {
      if (demo.isDrawing()) {
        demo.end(now);
        engine.repaint(['pointer']);
      }
      press = null;
    }
  });

  const layer: Layer = {
    id: 'crosshair',
    canvas: LAYERS.crosshair.canvas,
    order: LAYERS.crosshair.order,
    reads: [
      'pointer',
      'layout',
      'theme',
      'look',
      'bars',
      'view',
      'pine',
      'overlays',
      'drawings',
      'tool',
    ],
    paint(ctx, frame) {
      const now = options.now();
      syncState(frame, now);
      const caps = cursorCaps(frame.cursor);
      const showMain = mainVisible(frame);
      const resolved = crosshairColumn(frame, engine.linkedCrosshairTime);
      const legend = options.legend === true && frame.theme.ohlcReadout;
      // The legend's place at the plot's top, the newest bar's rows, and where it ends: the app's
      // header goes under it, so nothing moves as the crosshair comes, goes or changes bar.
      const kept = legend && showMain ? keptLegend(ctx, frame.plot, frame, syntheticCache) : null;
      if (options.legend === true) engine.setLegendBottom(kept === null ? 0 : kept.bottom);
      let legendPainted = false;

      if (resolved !== null) {
        const { x, isOwner } = resolved;
        const { plot, theme, panes, window, projection, bars, scale, pointer } = frame;
        const { dpr } = frame.size;
        const line = theme.crosshair;

        // Vertical line through the price chart and on through each expanded script pane.
        if (caps.lines && showMain) {
          verticalLines(ctx, [x], plot.y, plot.y + plot.height, line, dpr);
        }
        if (caps.lines) {
          for (const pane of panes) {
            if (!pane.collapsed && pane.rect.height > COLLAPSED_PANE_HEIGHT) {
              verticalLines(ctx, [x], pane.rect.y, pane.rect.y + pane.rect.height, line, dpr);
            }
          }
        }

        // Horizontal line and price pill — only on the chart the pointer is over.
        if (showMain && isOwner && pointer !== null && scale !== null) {
          const y = pointer.y;
          if (y >= plot.y && y <= plot.y + plot.height) {
            if (caps.lines) {
              horizontalLines(ctx, plot.x, plot.x + plot.width, [y], line, dpr);
            }
            if (caps.axisTags) {
              paintPriceTag(ctx, frame, y, projection.priceAt(y));
            }
          }
        }

        // Hovered bar in the visible window (`((x - plot.left()) / slot_width - lead).floor()`).
        const rawIndex = Math.floor((x - plot.x) / window.slotWidth - window.lead);
        const shownCount = window.end - window.start;
        if (rawIndex >= 0 && rawIndex < shownCount) {
          const barIndex = window.start + rawIndex;
          const candle = barAt(bars, barIndex);
          if (candle !== null) {
            if (caps.axisTags) {
              paintTimeTag(ctx, frame, x, candle.openTime);
            }
            if (showMain && scale !== null) {
              const below = belowHeader(frame);
              const previousClose = previousCloseAt(frame, barIndex);
              let readoutBottom = below.y - 4;
              if (legend) {
                // A cursor that names no bar (the eraser) leaves the legend on the newest. It is
                // in its place over the header; what goes under the header goes under both.
                const named = caps.readout ? barIndex : null;
                const rows = kept?.rows ?? Infinity;
                const bottom = paintLegend(ctx, plot, frame, named, syntheticCache, rows);
                legendPainted = true;
                readoutBottom = Math.max(bottom, readoutBottom);
              } else if (theme.ohlcReadout && caps.readout) {
                const color = barColorFor(frame, candle, previousClose);
                const items = readoutRows(frame, barIndex, candle, syntheticCache);
                readoutBottom = paintOhlcReadout(ctx, below, items, color, frame);
              }
              // The compared markets' card shows with the crosshair whatever the OHLC box does
              // (`overlay_card::remember` is unconditional): under the box, or where the box
              // would start when it is hidden.
              if (frame.overlays.length > 0) {
                const overlayLines = overlayFrameOf(frame).lines;
                paintOverlayRings(ctx, below, overlayLines, scale, rawIndex, x, frame);
                paintOverlayReadout(
                  ctx,
                  below,
                  overlayLines,
                  scale,
                  rawIndex,
                  readoutBottom,
                  frame,
                );
              }
              if (
                isOwner &&
                pointer?.holding &&
                caps.valuesOnHold &&
                frame.drawings.prefs.valuesTooltip &&
                frame.drawings.armed === null
              ) {
                paintValuesTooltip(
                  ctx,
                  frame,
                  { x: pointer.x, y: pointer.y },
                  barIndex,
                  candle,
                  previousClose,
                  syntheticCache,
                );
              }
              if (
                chartTypeDataClass(frame.chartType) === 'standard_line' &&
                frame.chartType !== 'columns'
              ) {
                const value =
                  frame.chartType === 'hlc_area'
                    ? candle.close
                    : priceSourceValue(valueSourceFor(frame.chartType, frame.style), candle);
                const cx = projection.x(barIndex);
                const cy = projection.y(value);
                if (contains(plot, cx, cy)) {
                  paintFilledCircle(ctx, cx, cy, 4, theme.palette.surface, {
                    color: theme.palette.text,
                    width: 2,
                  });
                }
              }
            }
          }
        }
      }

      // With no bar under a crosshair, the legend names the newest, in its place.
      if (kept !== null && !legendPainted) {
        paintLegend(ctx, frame.plot, frame, null, syntheticCache, kept.rows);
      }
      paintDot(ctx, frame, interaction.cursor());
      paintDemonstration(ctx, frame, demo, now);
    },
    animating(frame) {
      const now = options.now();
      syncState(frame, now);
      demo.prune(now);
      return !demo.isEmpty();
    },
  };

  engine.addLayer(layer);
  return () => {
    stopObserving();
    demo.clear();
    press = null;
    engine.removeLayer(layer.id);
  };
}
