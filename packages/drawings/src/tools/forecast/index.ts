// @md/drawings/tools/forecast: the Long position, Short position and Date and price range tools, as
// `ToolSpec` rows (DegenView src/ui/drawing/layer/forecast_shapes.rs, docs/forecast-tools.md).
import type { ToolSpec } from '../../api/index.ts';
import { DATE_AND_PRICE_RANGE } from './measure.ts';
import { LONG_POSITION, SHORT_POSITION } from './position.ts';

/** The three forecast tools, in `V1_DRAWING_TOOL_IDS` order. */
export const FORECAST_TOOL_SPECS: readonly ToolSpec[] = [
  LONG_POSITION,
  SHORT_POSITION,
  DATE_AND_PRICE_RANGE,
];

export type { PlateLabel } from './labels.ts';
export { DATE_AND_PRICE_RANGE, type MeasureGeometry } from './measure.ts';
export {
  type ColorBox,
  LONG_POSITION,
  type PositionGeometry,
  SHORT_POSITION,
  sizedPosition,
} from './position.ts';
