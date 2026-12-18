// Ported from DegenView src/ui/drawing/layer/{shape,draw,mod}.rs (`Geometry::Arrow`,
// `draw_arrow_extras`, `label_card`) and src/ui/drawing/render.rs (`ArrowReadout`) (GPL-3.0-only).
// The arrow drawing tool: a two-point line with configurable start/end arrowheads (end arrow on by
// default), Shift snapping to multiples of 45°, optional middle dot, end price labels, statistics
// card (`ArrowReadout`), and text above the midpoint.
import type { CssColor, Ctx2D, Point, Rect } from '@md/chart/api';
import { withOpacity } from '@md/chart/theme';
import {
  addPoints,
  allFinitePoints,
  distanceToPolyline,
  lerpPoint,
  rectContains,
  rectExpand,
  scaleVec,
  snapAngle,
  subPoints,
  vecLength,
} from '@md/core/drawing/geometry';
import { lineStatsAny, resolveDrawingStyle } from '@md/core/drawing/style';
import { fixed } from '@md/core/format';
import type { LineStats } from '@md/protocol/drawing';
import type { Handle, ToolContext, ToolSpec } from '../../api/index.ts';
import {
  barsBetween,
  barsText,
  duration,
  emphasized,
  paintHalo,
  percentText,
  pointOf,
  priceText,
  type RulerReadout,
  rulerReadout,
  strokeLook,
  strokePath,
} from '../../framework/index.ts';
import {
  finishBounds,
  hitsSolids,
  paintShapeText,
  paintSolids,
  paintSolidsHalo,
  SHAPE_BOUNDS_MARGIN,
  type ShapeTextPlace,
  vertexHandles,
  withHeads,
} from './shared.ts';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/**
 * What an arrow measures between its two ends (`ArrowReadout`): the ruler's numbers plus the
 * signed period count and the on-screen angle in degrees. Pure data so the text is tested without
 * a painter.
 */
export interface ArrowReadout {
  readonly ruler: RulerReadout;
  /** The signed number of bars from the first end to the second (negative when it points back). */
  readonly periods: number;
  /**
   * The arrow's direction on screen in degrees, counter-clockwise from the +x axis (so an arrow
   * rising to the right reads positive).
   */
  readonly angleDeg: number;
}

/** Builds an `ArrowReadout` from its endpoints' prices, bar counts, time span and screen points (`ArrowReadout::new`). */
export function arrowReadout(
  startPrice: number,
  endPrice: number,
  bars: number,
  periods: number,
  spanSecs: number,
  start: Point,
  end: Point,
): ArrowReadout {
  const delta = subPoints(end, start);
  const angleDeg = vecLength(delta) > 1e-3 ? (Math.atan2(-delta.y, delta.x) * 180) / Math.PI : 0;
  return {
    ruler: rulerReadout(startPrice, endPrice, bars, spanSecs),
    periods,
    angleDeg,
  };
}

/**
 * The text lines for the enabled arrow statistics, price and percent first (`ArrowReadout::lines`).
 */
export function arrowReadoutLines(
  readout: ArrowReadout,
  stats: LineStats,
  formatPrice: (price: number) => string,
): string[] {
  const lines: string[] = [];
  const wantPrice = Boolean(stats.priceRange);
  const wantPercent = Boolean(stats.percent);
  if (wantPrice && wantPercent) {
    lines.push(`${priceText(readout.ruler, formatPrice)} (${percentText(readout.ruler)})`);
  } else if (wantPrice) {
    lines.push(priceText(readout.ruler, formatPrice));
  } else if (wantPercent) {
    lines.push(percentText(readout.ruler));
  }

  const span: string[] = [];
  if (stats.bars) {
    span.push(barsText(readout.ruler));
  }
  if (stats.time) {
    const dur = duration(readout.ruler.spanSecs);
    if (dur !== '') {
      span.push(dur);
    }
  }
  if (span.length > 0) {
    lines.push(span.join(' · '));
  }

  const shape: string[] = [];
  if (stats.distance) {
    const sign = readout.periods < 0 ? '-' : '+';
    shape.push(`${sign}${Math.abs(readout.periods)} periods`);
  }
  if (stats.angle) {
    shape.push(`${fixed(readout.angleDeg, 0)}°`);
  }
  if (shape.length > 0) {
    lines.push(shape.join(' · '));
  }
  return lines;
}

type CardAlign = 'left-center' | 'right-center' | 'center-top' | 'center-bottom';

/**
 * The unit vector from `other` to `point` as egui's `normalized` gives it: zero for two points
 * on one spot (the label then sits on its end), and +x when the numbers are not finite.
 */
function awayFrom(point: Point, other: Point): Point {
  const delta = subPoints(point, other);
  const len = vecLength(delta);
  const away = len > 0 ? scaleVec(delta, 1 / len) : delta;
  return Number.isFinite(away.x) ? away : { x: 1, y: 0 };
}

/** Rust's `f64::round`: halves away from zero (`Math.round` takes -2.5 to -2). */
function roundHalfAway(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

function paintLabelCard(
  ctx: Ctx2D,
  at: Point,
  align: CardAlign,
  lines: readonly string[],
  accent: CssColor,
  tool: ToolContext,
): void {
  if (lines.length === 0) return;
  const font = `10px ${MONO}`;
  const sample = tool.measure('Mg', font);
  const lineHeight = Math.max(
    Math.ceil(sample.fontBoundingBoxAscent + sample.fontBoundingBoxDescent),
    12,
  );
  const width = lines.reduce((max, line) => Math.max(max, tool.measure(line, font).width), 0) + 12;
  const height = lines.length * lineHeight + 8;

  let x = at.x;
  let y = at.y;
  if (align === 'left-center') {
    y -= height / 2;
  } else if (align === 'right-center') {
    x -= width;
    y -= height / 2;
  } else if (align === 'center-top') {
    x -= width / 2;
  } else {
    x -= width / 2;
    y -= height;
  }

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, 4);
  ctx.fillStyle = withOpacity(tool.theme.palette.surface, 0.92);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.stroke();

  ctx.font = font;
  ctx.fillStyle = accent;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  lines.forEach((line, index) => {
    ctx.fillText(line, x + 6, y + 4 + index * lineHeight);
  });
  ctx.restore();
}

/** Projected screen shape of an arrow drawing for one frame. */
export interface ArrowGeometry {
  /** The two projected endpoints `[start, end]`, before arrowhead pullback. */
  readonly ends: readonly [Point, Point];
  /** The shaft segment with ends pulled back from any arrowheads. */
  readonly line: readonly Point[];
  /** Solid triangular arrowheads at the start and/or end. */
  readonly heads: readonly (readonly Point[])[];
  /** Optional midpoint disc position when `middlePoint` is enabled. */
  readonly middleDot: Point | null;
  readonly text: ShapeTextPlace;
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
}

/** The arrow tool (`arrow`). */
export const ARROW: ToolSpec<ArrowGeometry> = {
  id: 'arrow',
  constrain(placed, pointer, shift) {
    const first = placed[0];
    return shift && first !== undefined ? snapAngle(first, pointer) : pointer;
  },
  geometry(drawing, ctx) {
    const [a, b] = drawing.anchors;
    if (a === undefined || b === undefined) return null;
    const pa = pointOf(a, ctx);
    const pb = pointOf(b, ctx);
    if (!allFinitePoints([pa, pb])) return null;

    const style = resolveDrawingStyle(drawing.style);
    const { line, heads } = withHeads([pa, pb], style.headStart, style.headEnd, style.stroke.width);
    const midpoint = lerpPoint(pa, pb, 0.5);
    const middleDot = style.middlePoint ? midpoint : null;
    const handles = vertexHandles([pa, pb]);
    const allPoints: Point[] = [...line, ...heads.flat(), pa, pb];
    const computedBounds = finishBounds(allPoints, style.stroke.width / 2 + SHAPE_BOUNDS_MARGIN);
    if (computedBounds === null) return null;

    return {
      ends: [pa, pb],
      line,
      heads,
      middleDot,
      text: { kind: 'at', point: midpoint, above: true },
      handles,
      bounds: computedBounds,
    };
  },
  hitTest(geometry, point, tolerance) {
    if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
    return (
      distanceToPolyline(point, geometry.line, false) <= tolerance ||
      hitsSolids(geometry.heads, point, tolerance)
    );
  },
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint(ctx, geometry, drawing, state, tool) {
    const style = resolveDrawingStyle(drawing.style);
    const look = strokeLook(drawing.style);

    if (emphasized(state)) {
      paintHalo(ctx, geometry.line, look, false);
      paintSolidsHalo(ctx, geometry.heads, look);
    }
    strokePath(ctx, geometry.line, look, false);
    paintSolids(ctx, geometry.heads, look);

    if (geometry.middleDot !== null) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(
        geometry.middleDot.x,
        geometry.middleDot.y,
        Math.max(look.width + 2, 3),
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = look.color;
      ctx.fill();
      ctx.restore();
    }

    const [first, second] = drawing.anchors;
    const [start, end] = geometry.ends;
    if (first !== undefined && second !== undefined) {
      if (style.priceLabels) {
        const pairs = [
          [start, end, first],
          [end, start, second],
        ] as const;
        for (const [point, other, anchor] of pairs) {
          const direction = awayFrom(point, other);
          const at = addPoints(point, scaleVec(direction, 8));
          const align: CardAlign = direction.x >= 0 ? 'left-center' : 'right-center';
          paintLabelCard(ctx, at, align, [tool.format.price(anchor.price)], look.color, tool);
        }
      }
      if (lineStatsAny(style.stats) && (state.selected || style.stats.alwaysShow)) {
        const bars = barsBetween(first.time, second.time, tool);
        const periods =
          roundHalfAway(tool.projection.indexOfTime(second.time)) -
          roundHalfAway(tool.projection.indexOfTime(first.time));
        const spanSecs = Math.trunc((second.time - first.time) / 1000);
        const readout = arrowReadout(
          first.price,
          second.price,
          bars,
          periods,
          spanSecs,
          start,
          end,
        );
        const lines = arrowReadoutLines(readout, style.stats, tool.format.price);
        const at =
          style.stats.position === 'left'
            ? start
            : style.stats.position === 'right'
              ? end
              : lerpPoint(start, end, 0.5);
        const rising = end.y <= start.y;
        const cardAt: Point = { x: at.x, y: at.y + (rising ? 14 : -14) };
        const align: CardAlign = rising ? 'center-top' : 'center-bottom';
        paintLabelCard(ctx, cardAt, align, lines, look.color, tool);
      }
    }

    paintShapeText(
      ctx,
      geometry.text,
      drawing.text,
      style.text,
      style.hideText,
      style.middleLine.enabled,
      tool,
    );
  },
};
