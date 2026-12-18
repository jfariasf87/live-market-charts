// Ported from DegenView src/ui/drawing/layer/{shape,draw,mod}.rs (`Geometry::Rectangle`)
// (GPL-3.0-only).
// The rectangle drawing tool: two opposite corner anchors, eight box handles, Shift for a square,
// optional left/right plot extension, optional middle line, even-odd fill and inside text.
import type { Point, Rect } from '@md/chart/api';
import { packedCss } from '@md/chart/theme';
import {
  allFinitePoints,
  constrainedCorner,
  distanceToPolyline,
  distanceToSegment,
  polygonContains,
  rectBottom,
  rectCenter,
  rectContains,
  rectExpand,
  rectFromTwoPoints,
  rectLeft,
  rectRight,
  rectTop,
} from '@md/core/drawing/geometry';
import { resolveDrawingStyle } from '@md/core/drawing/style';
import type { Handle, ToolSpec } from '../../api/index.ts';
import {
  emphasized,
  fillPath,
  paintHalo,
  pointOf,
  strokeLook,
  strokePath,
} from '../../framework/index.ts';
import {
  boxHandles,
  finishBounds,
  paintShapeText,
  SHAPE_BOUNDS_MARGIN,
  type ShapeTextPlace,
} from './shared.ts';

/** Projected screen shape of a rectangle drawing for one frame. */
export interface RectangleGeometry {
  /** The anchor bounding box (unextended), where the eight box handles and text sit. */
  readonly rect: Rect;
  /** Open border segments when `extendLeft` or `extendRight` is enabled; empty otherwise. */
  readonly lines: readonly (readonly [Point, Point])[];
  /** Closed four-corner outline when neither side is extended; empty when extended. */
  readonly outlines: readonly (readonly Point[])[];
  /** Optional horizontal middle line from `left` to `right` at `rect.center().y`. */
  readonly middle: readonly [Point, Point] | null;
  /** Four-corner polygon for the fill (includes any left/right extension). */
  readonly fill: readonly Point[];
  readonly fillEnabled: boolean;
  readonly text: ShapeTextPlace;
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
}

/** The rectangle tool (`rectangle`). */
export const RECTANGLE: ToolSpec<RectangleGeometry> = {
  id: 'rectangle',
  constrain(placed, pointer, shift) {
    const first = placed[0];
    return first === undefined ? pointer : constrainedCorner(first, pointer, shift);
  },
  geometry(drawing, ctx) {
    const [a, b] = drawing.anchors;
    if (a === undefined || b === undefined) return null;
    const pa = pointOf(a, ctx);
    const pb = pointOf(b, ctx);
    if (!allFinitePoints([pa, pb])) return null;

    const style = resolveDrawingStyle(drawing.style);
    const rect = rectFromTwoPoints(pa, pb);
    const left = style.extendLeft ? Math.min(rectLeft(ctx.plot), rectLeft(rect)) : rectLeft(rect);
    const right = style.extendRight
      ? Math.max(rectRight(ctx.plot), rectRight(rect))
      : rectRight(rect);
    const top = rectTop(rect);
    const bottom = rectBottom(rect);

    const polygon: Point[] = [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
    ];

    const lines: (readonly [Point, Point])[] = [];
    const outlines: Point[][] = [];
    if (style.extendLeft || style.extendRight) {
      lines.push(
        [
          { x: left, y: top },
          { x: right, y: top },
        ],
        [
          { x: left, y: bottom },
          { x: right, y: bottom },
        ],
      );
      if (!style.extendLeft) {
        lines.push([
          { x: left, y: top },
          { x: left, y: bottom },
        ]);
      }
      if (!style.extendRight) {
        lines.push([
          { x: right, y: top },
          { x: right, y: bottom },
        ]);
      }
    } else {
      outlines.push(polygon);
    }

    const middle: readonly [Point, Point] | null = style.middleLine.enabled
      ? [
          { x: left, y: rectCenter(rect).y },
          { x: right, y: rectCenter(rect).y },
        ]
      : null;

    const handles = boxHandles(rect);
    const allPoints: Point[] = [...polygon, ...handles];
    if (middle !== null) allPoints.push(middle[0], middle[1]);
    const computedBounds = finishBounds(allPoints, style.stroke.width / 2 + SHAPE_BOUNDS_MARGIN);
    if (computedBounds === null) return null;

    return {
      rect,
      lines,
      outlines,
      middle,
      fill: polygon,
      fillEnabled: style.fill.enabled,
      text: { kind: 'inside', rect },
      handles,
      bounds: computedBounds,
    };
  },
  hitTest(geometry, point, tolerance) {
    if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
    if (geometry.lines.some((line) => distanceToPolyline(point, line, false) <= tolerance)) {
      return true;
    }
    if (
      geometry.outlines.some((outline) => distanceToPolyline(point, outline, true) <= tolerance)
    ) {
      return true;
    }
    if (
      geometry.middle !== null &&
      distanceToSegment(point, geometry.middle[0], geometry.middle[1]) <= tolerance
    ) {
      return true;
    }
    return (
      geometry.fillEnabled && geometry.fill.length > 0 && polygonContains(geometry.fill, point)
    );
  },
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint(ctx, geometry, drawing, state, tool) {
    const style = resolveDrawingStyle(drawing.style);
    const look = strokeLook(drawing.style);

    if (style.fill.enabled && geometry.fill.length > 0) {
      fillPath(ctx, geometry.fill, packedCss(style.fill.color));
    }
    if (geometry.middle !== null) {
      strokePath(ctx, geometry.middle, {
        color: packedCss(style.middleLine.color),
        width: style.middleLine.width,
        dash: style.middleLine.dash,
      });
    }
    if (emphasized(state)) {
      for (const line of geometry.lines) paintHalo(ctx, line, look, false);
      for (const outline of geometry.outlines) paintHalo(ctx, outline, look, true);
    }
    for (const line of geometry.lines) strokePath(ctx, line, look, false);
    for (const outline of geometry.outlines) strokePath(ctx, outline, look, true);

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
