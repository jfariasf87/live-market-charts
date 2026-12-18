// Ported from DegenView src/ui/drawing/layer/{shape,draw,mod}.rs (`Geometry::Ellipse`)
// (GPL-3.0-only).
// The ellipse drawing tool: two bounding-box corner anchors, eight box handles, Shift for a
// circle, flattened within `FLATNESS` (`ellipsePolygon`), even-odd fill and inside text.
import type { Point, Rect } from '@md/chart/api';
import { packedCss } from '@md/chart/theme';
import {
  allFinitePoints,
  constrainedCorner,
  distanceToPolyline,
  ellipsePolygon,
  polygonContains,
  rectCenter,
  rectContains,
  rectExpand,
  rectFromTwoPoints,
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

/** Projected screen shape of an ellipse drawing for one frame. */
export interface EllipseGeometry {
  /** The bounding rectangle of the two corner anchors. */
  readonly rect: Rect;
  /** Closed polygon approximation of the ellipse within `FLATNESS`. */
  readonly polygon: readonly Point[];
  readonly fillEnabled: boolean;
  readonly text: ShapeTextPlace;
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
}

/** The ellipse tool (`ellipse`). */
export const ELLIPSE: ToolSpec<EllipseGeometry> = {
  id: 'ellipse',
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

    const rect = rectFromTwoPoints(pa, pb);
    const polygon = ellipsePolygon(rectCenter(rect), rect.width / 2, rect.height / 2);
    if (polygon.length === 0) return null;

    const style = resolveDrawingStyle(drawing.style);
    const handles = boxHandles(rect);
    const computedBounds = finishBounds(
      [...polygon, ...handles],
      style.stroke.width / 2 + SHAPE_BOUNDS_MARGIN,
    );
    if (computedBounds === null) return null;

    return {
      rect,
      polygon,
      fillEnabled: style.fill.enabled,
      text: { kind: 'inside', rect },
      handles,
      bounds: computedBounds,
    };
  },
  hitTest(geometry, point, tolerance) {
    if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
    if (distanceToPolyline(point, geometry.polygon, true) <= tolerance) return true;
    return geometry.fillEnabled && polygonContains(geometry.polygon, point);
  },
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint(ctx, geometry, drawing, state, tool) {
    const style = resolveDrawingStyle(drawing.style);
    const look = strokeLook(drawing.style);

    if (style.fill.enabled) {
      fillPath(ctx, geometry.polygon, packedCss(style.fill.color));
    }
    if (emphasized(state)) {
      paintHalo(ctx, geometry.polygon, look, true);
    }
    strokePath(ctx, geometry.polygon, look, true);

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
