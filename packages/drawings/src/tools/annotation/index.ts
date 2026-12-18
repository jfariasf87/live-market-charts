// @md/drawings/tools/annotation: the Text and Price label tools, as `ToolSpec` rows
// (DegenView src/ui/drawing/layer/note_shapes.rs, docs/annotation-tools.md).
import type { ToolSpec } from '../../api/index.ts';
import {
  type AnnotationGeometry,
  hitTestAnnotation,
  projectPriceLabel,
  projectText,
} from './geometry.ts';
import { paintAnnotation } from './paint.ts';

/**
 * Text: a box of words with its top-left corner on the anchor. One click, then the words are
 * typed; nothing is made without them. Its right edge sets the width it wraps at.
 */
export const TEXT: ToolSpec<AnnotationGeometry> = {
  id: 'text',
  geometry: projectText,
  hitTest: hitTestAnnotation,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintAnnotation,
  textBox: (geometry) => geometry.box,
};

/**
 * Price label: a tag right of the anchor, pointing at it, that writes the anchor's price in the
 * chart's own format. The price is never stored, so moving the anchor changes it.
 */
export const PRICE_LABEL: ToolSpec<AnnotationGeometry> = {
  id: 'price_label',
  geometry: projectPriceLabel,
  hitTest: hitTestAnnotation,
  handles: (geometry) => geometry.handles,
  bounds: (geometry) => geometry.bounds,
  paint: paintAnnotation,
};

/** The two annotation tools, in `V1_DRAWING_TOOL_IDS` order. */
export const ANNOTATION_TOOL_SPECS: readonly ToolSpec[] = [TEXT, PRICE_LABEL];

export type { AnnotationGeometry } from './geometry.ts';
