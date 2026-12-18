// Ported from DegenView src/ui/drawing/layer/{shape,line_shapes}.rs (`Styled`, `HandleSpot`,
// `Screen::finish`, `Screen::hits_body`) (GPL-3.0-only).
// What the parallel channel and the four pitchforks share: a line with a look of its own, the
// bounds of what they draw, and the stroke part of picking and painting them.
import type { Ctx2D, Point, Rect } from '@md/chart/api';
import { packedCss } from '@md/chart/theme';
import {
  allFinitePoints,
  distanceToPolyline,
  bounds as pointsBounds,
  rectExpand,
} from '@md/core/drawing/geometry';
import type { PackedColor } from '@md/protocol/base';
import type { LineDash } from '@md/protocol/layout';
import type { Handle } from '../../api/index.ts';
import { strokePath } from '../../framework/index.ts';

/** Bounds padding beyond half the stroke width (`line_shapes.rs::project`: `width / 2 + 8`). */
const BOUNDS_MARGIN_EXTRA = 8;

/**
 * A line with a look of its own: a channel's middle line and extra levels, a pitchfork's levels
 * (`shape::Styled`). It is painted under the drawing's own lines and has no halo.
 */
export interface StyledLine {
  readonly path: readonly [Point, Point];
  readonly color: PackedColor;
  readonly width: number;
  readonly dash: LineDash;
}

/** The handle on anchor `index`, at `at` (`line_shapes.rs::spot`). */
export function anchorHandle(index: number, at: Point): Handle {
  return { part: { kind: 'anchor', index }, x: at.x, y: at.y, control: false };
}

/**
 * The box round everything a drawing shows, grown by half the stroke and 8 px (`Screen::finish`);
 * `null` when there is nothing, or a coordinate is not finite.
 */
export function finishBounds(
  parts: readonly (readonly Point[])[],
  strokeWidth: number,
): Rect | null {
  const all = parts.flat();
  if (all.length === 0 || !allFinitePoints(all)) return null;
  const raw = pointsBounds(all);
  return raw === null ? null : rectExpand(raw, strokeWidth / 2 + BOUNDS_MARGIN_EXTRA);
}

/** Whether `point` is within `tolerance` of a line of the drawing's own or of a styled one. */
export function nearStrokes(
  lines: readonly (readonly Point[])[],
  styled: readonly StyledLine[],
  point: Point,
  tolerance: number,
): boolean {
  return (
    lines.some((path) => distanceToPolyline(point, path, false) <= tolerance) ||
    styled.some((line) => distanceToPolyline(point, line.path, false) <= tolerance)
  );
}

/** Strokes each styled line in its own colour, width and pattern. */
export function paintStyledLines(ctx: Ctx2D, styled: readonly StyledLine[]): void {
  for (const line of styled) {
    strokePath(ctx, line.path, {
      color: packedCss(line.color),
      width: line.width,
      dash: line.dash,
    });
  }
}
