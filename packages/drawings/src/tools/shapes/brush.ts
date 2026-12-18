// Ported from DegenView src/ui/drawing/layer/{shape,draw}.rs (`freehand`, `Drawing::Brush`)
// (GPL-3.0-only).
// The brush drawing tool: a freehand stroke smoothed with two Chaikin passes (`smooth(..., 2, 40_000)`),
// re-simplified at 0.15 px (`simplify`), with a single-click dot given a 0.01 px segment so round
// caps and distance tests treat it uniformly, and no handles (the framework outlines its bounds).
import type { Point, Rect } from '@md/chart/api';
import { withOpacity } from '@md/chart/theme';
import {
  allFinitePoints,
  distanceToPolyline,
  rectContains,
  rectExpand,
  simplify,
  smooth,
} from '@md/core/drawing/geometry';
import { resolveDrawingStyle } from '@md/core/drawing/style';
import type { ToolSpec } from '../../api/index.ts';
import { emphasized, HALO_ALPHA, pointOf, strokeLook, strokePath } from '../../framework/index.ts';
import { FREEHAND_BOUNDS_MARGIN, finishBounds } from './shared.ts';

/** Number of Chaikin smoothing passes applied to a projected freehand stroke (`shape::freehand`). */
export const BRUSH_SMOOTH_PASSES = 2;
/** Point cap for Chaikin smoothing of a freehand stroke (`shape::freehand`). */
export const BRUSH_SMOOTH_LIMIT = 40_000;
/** Post-smoothing Ramer-Douglas-Peucker epsilon in px (`shape::freehand`). */
export const BRUSH_POST_SIMPLIFY_EPSILON = 0.15;
/** How much wider than the stroke a brush's halo is (`stroke_mesh(path, width + 6.0, ..)`). */
export const BRUSH_HALO_EXTRA_WIDTH = 6;

/** Projected screen shape of a brush drawing for one frame. */
export interface BrushGeometry {
  /** Smoothed polyline; a single-point dot has a 0.01 px horizontal hair segment. */
  readonly line: readonly Point[];
  readonly bounds: Rect;
}

/** The brush tool (`brush`). */
export const BRUSH: ToolSpec<BrushGeometry> = {
  id: 'brush',
  geometry(drawing, ctx) {
    if (drawing.anchors.length === 0) return null;
    const raw = drawing.anchors.map((anchor) => pointOf(anchor, ctx));
    if (!allFinitePoints(raw)) return null;

    const smoothed = simplify(
      smooth(raw, BRUSH_SMOOTH_PASSES, BRUSH_SMOOTH_LIMIT),
      BRUSH_POST_SIMPLIFY_EPSILON,
    );
    const first = smoothed[0];
    if (first === undefined) return null;
    const line: Point[] =
      smoothed.length === 1 ? [first, { x: first.x + 0.01, y: first.y }] : smoothed;

    const style = resolveDrawingStyle(drawing.style);
    const computedBounds = finishBounds(line, style.stroke.width / 2 + FREEHAND_BOUNDS_MARGIN);
    if (computedBounds === null) return null;

    return {
      line,
      bounds: computedBounds,
    };
  },
  hitTest(geometry, point, tolerance) {
    if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
    return distanceToPolyline(point, geometry.line, false) <= tolerance;
  },
  handles: () => [],
  bounds: (geometry) => geometry.bounds,
  paint(ctx, geometry, drawing, state) {
    // DegenView paints a stroke as one solid mesh, whatever pattern the style holds, and its halo
    // as a second mesh 6 px wider (other shapes' halos are 5 px wider).
    const { color, width } = strokeLook(drawing.style);
    if (emphasized(state)) {
      strokePath(ctx, geometry.line, {
        color: withOpacity(color, HALO_ALPHA),
        width: width + BRUSH_HALO_EXTRA_WIDTH,
        dash: 'solid',
      });
    }
    strokePath(ctx, geometry.line, { color, width, dash: 'solid' });
  },
};
