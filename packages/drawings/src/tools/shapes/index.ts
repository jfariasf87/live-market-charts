// @md/drawings/tools/shapes: the five v1 shape tools (rectangle, ellipse, path, brush, arrow).
import type { ToolSpec } from '../../api/index.ts';
import { ARROW } from './arrow.ts';
import { BRUSH } from './brush.ts';
import { ELLIPSE } from './ellipse.ts';
import { PATH } from './path.ts';
import { RECTANGLE } from './rectangle.ts';

/** The five v1 shape tool specs in `V1_DRAWING_TOOL_IDS` order. */
export const SHAPE_TOOL_SPECS: readonly ToolSpec[] = [RECTANGLE, ELLIPSE, PATH, BRUSH, ARROW];

export {
  ARROW,
  type ArrowGeometry,
  type ArrowReadout,
  arrowReadout,
  arrowReadoutLines,
} from './arrow.ts';
export { BRUSH, type BrushGeometry } from './brush.ts';
export { ELLIPSE, type EllipseGeometry } from './ellipse.ts';
export { PATH, type PathGeometry } from './path.ts';
export { RECTANGLE, type RectangleGeometry } from './rectangle.ts';
