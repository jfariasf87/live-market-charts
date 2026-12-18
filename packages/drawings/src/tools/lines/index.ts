// Ported from DegenView src/ui/drawing/layer/{line_shapes,mod}.rs (GPL-3.0-only).
// The seven v1 line drawing tools as `ToolSpec` rows: trend line, ray, extended line, horizontal
// line, horizontal ray, vertical line and crossline.
import type { Point } from '@md/chart/api';
import { snapAngle } from '@md/core/drawing/geometry';
import type { V1DrawingToolId } from '@md/protocol/drawing';
import type { ToolSpec } from '../../api/index.ts';
import {
  hitTestLine,
  type LineGeometry,
  projectCrossLine,
  projectLevelLine,
  projectTwoPointLine,
  projectVerticalLine,
} from './geometry.ts';
import { paintLine } from './paint.ts';

/** Shift snaps two-point lines to multiples of 45 degrees (`layer/mod.rs::constrained`). */
function constrainLineAngle(placed: readonly Point[], pointer: Point, shift: boolean): Point {
  const first = placed[0];
  return shift && first !== undefined ? snapAngle(first, pointer) : pointer;
}

function twoPointLineTool(
  id: Extract<V1DrawingToolId, 'trend_line' | 'ray' | 'extended_line'>,
  handlesOnHover = false,
): ToolSpec<LineGeometry> {
  return {
    id,
    constrain: constrainLineAngle,
    geometry: projectTwoPointLine,
    hitTest: hitTestLine,
    handles: (geometry) => geometry.handles,
    bounds: (geometry) => geometry.bounds,
    paint: paintLine,
    textBox: (geometry) => geometry.textBox,
    ...(handlesOnHover ? { handlesOnHover: true } : {}),
  };
}

/** Trend line: two-point segment (optionally extended), ends grab on hover. */
export const TREND_LINE_TOOL: ToolSpec<LineGeometry> = twoPointLineTool('trend_line', true);

/** Ray: two-point line starting at its first anchor and extending through the second. */
export const RAY_TOOL: ToolSpec<LineGeometry> = twoPointLineTool('ray');

/** Extended line: two-point line running edge-to-edge through both anchors. */
export const EXTENDED_LINE_TOOL: ToolSpec<LineGeometry> = twoPointLineTool('extended_line');

/** Horizontal line: level line across the plot at one price, with a price tag on the axis. */
export const HORIZONTAL_LINE_TOOL: ToolSpec<LineGeometry> = {
  id: 'horizontal_line',
  geometry: (drawing, ctx) => projectLevelLine(drawing, ctx, false),
  hitTest: hitTestLine,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintLine,
  textBox: (geometry) => geometry.textBox,
  tags: (geometry) => geometry.tags,
};

/** Horizontal ray: level line from its origin to the plot's right edge, with a price tag. */
export const HORIZONTAL_RAY_TOOL: ToolSpec<LineGeometry> = {
  id: 'horizontal_ray',
  geometry: (drawing, ctx) => projectLevelLine(drawing, ctx, true),
  hitTest: hitTestLine,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintLine,
  textBox: (geometry) => geometry.textBox,
  tags: (geometry) => geometry.tags,
};

/** Vertical line: full-height line at one time, with a time tag on the axis. */
export const VERTICAL_LINE_TOOL: ToolSpec<LineGeometry> = {
  id: 'vertical_line',
  geometry: projectVerticalLine,
  hitTest: hitTestLine,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintLine,
  textBox: (geometry) => geometry.textBox,
  tags: (geometry) => geometry.tags,
};

/** Crossline: both a horizontal and a vertical line through one point, with both axis tags. */
export const CROSSLINE_TOOL: ToolSpec<LineGeometry> = {
  id: 'crossline',
  geometry: projectCrossLine,
  hitTest: hitTestLine,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintLine,
  tags: (geometry) => geometry.tags,
};

/** The seven line tools, in `V1_DRAWING_TOOL_IDS` order, for `V1_TOOL_SPECS`. */
export const LINE_TOOL_SPECS: readonly ToolSpec[] = [
  TREND_LINE_TOOL,
  RAY_TOOL,
  EXTENDED_LINE_TOOL,
  HORIZONTAL_LINE_TOOL,
  HORIZONTAL_RAY_TOOL,
  VERTICAL_LINE_TOOL,
  CROSSLINE_TOOL,
];

export type { LineGeometry } from './geometry.ts';
export { OFF_PLOT, withHeads } from './geometry.ts';
export { type ArrowReadout, arrowReadout, arrowReadoutLines } from './readout.ts';
export { INVITATION, type LineTextLayout, layoutLineText, type TextPlace } from './text.ts';
