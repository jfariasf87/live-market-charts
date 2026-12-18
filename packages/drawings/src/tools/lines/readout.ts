// Ported from DegenView src/ui/drawing/render.rs (`ArrowReadout`) and
// src/ui/drawing/layer/draw.rs (`label_card`, `draw_arrow_extras`) (GPL-3.0-only).
// Line statistics readout (price range, percent, bars, duration, signed periods, screen angle)
// and the small card used for end price labels and statistics on two-point lines.
import type { CssColor, Ctx2D, Point } from '@md/chart/api';
import { withOpacity } from '@md/chart/theme';
import { lineStatsAny, type ResolvedDrawingStyle } from '@md/core/drawing/style';
import { fixed } from '@md/core/format';
import type { Drawing, LineStats } from '@md/protocol/drawing';
import { DRAWING_TEXT_EN, type DrawingText, type ToolContext } from '../../api/index.ts';
import {
  barsBetween,
  barsText,
  duration,
  percentText,
  priceText,
  type RulerReadout,
  rulerReadout,
} from '../../framework/index.ts';

const MONO_FONT = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const CARD_LINE_HEIGHT = 13;
const CARD_PAD_X = 6;
const CARD_PAD_Y = 4;
const CARD_RADIUS = 4;
const CARD_FILL_ALPHA = 0.92;
const END_LABEL_OFFSET = 8;
const STATS_OFFSET_Y = 14;

/** What a two-point line measures between its two ends (`ArrowReadout`). */
export interface ArrowReadout {
  readonly ruler: RulerReadout;
  /** Signed bar count from the first anchor to the second (negative when pointing back). */
  readonly periods: number;
  /** Direction on screen in degrees, counter-clockwise from +x (rising right is positive). */
  readonly angleDeg: number;
}

/** Builds an `ArrowReadout` from market endpoints and their projected screen positions. */
export function arrowReadout(
  startPrice: number,
  endPrice: number,
  bars: number,
  periods: number,
  spanSecs: number,
  start: Point,
  end: Point,
): ArrowReadout {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  // `+ 0` reads a level line drawn rightwards as 0°, where DegenView prints -0°; drawn leftwards
  // it is -180°, as there.
  const angleDeg = Math.hypot(dx, dy) > 1e-3 ? (Math.atan2(-dy, dx) * 180) / Math.PI + 0 : 0;
  return {
    ruler: rulerReadout(startPrice, endPrice, bars, spanSecs),
    periods,
    angleDeg,
  };
}

/** The text lines for the enabled statistics, price and percent first (`ArrowReadout::lines`). */
export function arrowReadoutLines(
  readout: ArrowReadout,
  stats: LineStats,
  formatPrice: (value: number) => string,
  text: DrawingText = DRAWING_TEXT_EN,
): string[] {
  const lines: string[] = [];
  if (stats.priceRange && stats.percent) {
    lines.push(`${priceText(readout.ruler, formatPrice)} (${percentText(readout.ruler)})`);
  } else if (stats.priceRange) {
    lines.push(priceText(readout.ruler, formatPrice));
  } else if (stats.percent) {
    lines.push(percentText(readout.ruler));
  }

  const span: string[] = [];
  if (stats.bars) span.push(barsText(readout.ruler, text));
  if (stats.time) {
    const spanText = duration(readout.ruler.spanSecs);
    if (spanText !== '') span.push(spanText);
  }
  if (span.length > 0) lines.push(span.join(' · '));

  const shape: string[] = [];
  if (stats.distance) {
    shape.push(text.periods(readout.periods));
  }
  if (stats.angle) {
    shape.push(`${fixed(readout.angleDeg, 0)}°`);
  }
  if (shape.length > 0) lines.push(shape.join(' · '));

  return lines;
}

type AnchorX = 'left' | 'center' | 'right';
type AnchorY = 'top' | 'middle' | 'bottom';

/** Paints a small plate with lines of monospace text, anchored by `(alignX, alignY)` at `at`. */
export function paintLabelCard(
  ctx: Ctx2D,
  at: Point,
  alignX: AnchorX,
  alignY: AnchorY,
  lines: readonly string[],
  accent: CssColor,
  tool: ToolContext,
): void {
  if (lines.length === 0) return;
  let maxTextWidth = 0;
  for (const line of lines) {
    const width = tool.measure(line, MONO_FONT).width;
    if (width > maxTextWidth) maxTextWidth = width;
  }
  const width = maxTextWidth + CARD_PAD_X * 2;
  const height = lines.length * CARD_LINE_HEIGHT + CARD_PAD_Y * 2;
  const left = alignX === 'left' ? at.x : alignX === 'right' ? at.x - width : at.x - width / 2;
  const top = alignY === 'top' ? at.y : alignY === 'bottom' ? at.y - height : at.y - height / 2;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(left, top, width, height, CARD_RADIUS);
  ctx.fillStyle = withOpacity(tool.theme.palette.surface, CARD_FILL_ALPHA);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.stroke();

  ctx.font = MONO_FONT;
  ctx.fillStyle = accent;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i];
    if (text !== undefined) {
      ctx.fillText(text, left + CARD_PAD_X, top + CARD_PAD_Y + (i + 0.5) * CARD_LINE_HEIGHT);
    }
  }
  ctx.restore();
}

/** Paints end price labels and statistics cards for two-point lines (`draw_arrow_extras`). */
export function paintLineExtras(
  ctx: Ctx2D,
  ends: readonly [Point, Point],
  drawing: Drawing,
  style: ResolvedDrawingStyle,
  accent: CssColor,
  selected: boolean,
  tool: ToolContext,
): void {
  const [first, second] = drawing.anchors;
  if (first === undefined || second === undefined) return;
  const [start, end] = ends;

  if (style.priceLabels) {
    const pairs: readonly (readonly [Point, Point, number])[] = [
      [start, end, first.price],
      [end, start, second.price],
    ];
    for (const [point, other, price] of pairs) {
      const dx = point.x - other.x;
      const dy = point.y - other.y;
      const length = Math.hypot(dx, dy);
      // Away from the other end; on it when the ends coincide (egui's `normalized`).
      const dirX = length > 0 ? dx / length : 0;
      const dirY = length > 0 ? dy / length : 0;
      const at: Point = {
        x: point.x + dirX * END_LABEL_OFFSET,
        y: point.y + dirY * END_LABEL_OFFSET,
      };
      paintLabelCard(
        ctx,
        at,
        dirX >= 0 ? 'left' : 'right',
        'middle',
        [tool.format.price(price)],
        accent,
        tool,
      );
    }
  }

  if (lineStatsAny(style.stats) && (selected || style.stats.alwaysShow)) {
    const bars = barsBetween(first.time, second.time, tool);
    const periods =
      Math.round(tool.projection.indexOfTime(second.time)) -
      Math.round(tool.projection.indexOfTime(first.time));
    const readout = arrowReadout(
      first.price,
      second.price,
      bars,
      periods,
      Math.trunc((second.time - first.time) / 1000),
      start,
      end,
    );
    const lines = arrowReadoutLines(readout, style.stats, tool.format.price, tool.text);
    const anchor: Point =
      style.stats.position === 'left'
        ? start
        : style.stats.position === 'right'
          ? end
          : { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
    // Beside the line, on the side away from the text, so the two never collide.
    const rising = end.y <= start.y;
    const at: Point = { x: anchor.x, y: anchor.y + (rising ? STATS_OFFSET_Y : -STATS_OFFSET_Y) };
    paintLabelCard(ctx, at, 'center', rising ? 'top' : 'bottom', lines, accent, tool);
  }
}
