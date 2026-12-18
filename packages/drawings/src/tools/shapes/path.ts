// Ported from DegenView src/ui/drawing/layer/{shape,draw}.rs (`Geometry::Path`) (GPL-3.0-only).
// The path drawing tool: an open multi-vertex polyline with optional start and end arrowheads and
// a handle at every vertex.
import type { Point, Rect } from '@md/chart/api';
import {
  allFinitePoints,
  distanceToPolyline,
  rectContains,
  rectExpand,
} from '@md/core/drawing/geometry';
import { resolveDrawingStyle } from '@md/core/drawing/style';
import type { Handle, ToolSpec } from '../../api/index.ts';
import { emphasized, paintHalo, pointOf, strokeLook, strokePath } from '../../framework/index.ts';
import {
  finishBounds,
  hitsSolids,
  paintSolids,
  paintSolidsHalo,
  SHAPE_BOUNDS_MARGIN,
  vertexHandles,
  withHeads,
} from './shared.ts';

/** Projected screen shape of a path drawing for one frame. */
export interface PathGeometry {
  /** The polyline with ends pulled back from any arrowheads. */
  readonly line: readonly Point[];
  /** Solid triangular arrowheads at the start and/or end. */
  readonly heads: readonly (readonly Point[])[];
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
}

/** The path tool (`path`). */
export const PATH: ToolSpec<PathGeometry> = {
  id: 'path',
  geometry(drawing, ctx) {
    if (drawing.anchors.length < 2) return null;
    const anchors = drawing.anchors.map((anchor) => pointOf(anchor, ctx));
    if (!allFinitePoints(anchors)) return null;

    const style = resolveDrawingStyle(drawing.style);
    const { line, heads } = withHeads(anchors, style.headStart, style.headEnd, style.stroke.width);
    const handles = vertexHandles(anchors);
    const allPoints: Point[] = [...line, ...heads.flat(), ...anchors];
    const computedBounds = finishBounds(allPoints, style.stroke.width / 2 + SHAPE_BOUNDS_MARGIN);
    if (computedBounds === null) return null;

    return {
      line,
      heads,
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
  paint(ctx, geometry, drawing, state) {
    const look = strokeLook(drawing.style);
    if (emphasized(state)) {
      paintHalo(ctx, geometry.line, look, false);
      paintSolidsHalo(ctx, geometry.heads, look);
    }
    strokePath(ctx, geometry.line, look, false);
    paintSolids(ctx, geometry.heads, look);
  },
};
