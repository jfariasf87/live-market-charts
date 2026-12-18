// Ported from DegenView src/ui/drawing/layer/note_shapes.rs (`text_box`, `price_label`,
// `anchor_handle`, `width_handle`) and `Screen::{finish, hits_body}` in shape.rs (GPL-3.0-only).
// The screen shapes of the Text and Price label tools: a box of words with its top-left corner on
// the anchor, and a tag to the right of the anchor that points at the price it names. Boxes are
// sized with the context that paints them (`ToolContext.measure`), so the shape a click is tested
// against, the handles and the editor's place are the ones the words are painted in.
import type { Point, Rect } from '@md/chart/api';
import {
  allFinitePoints,
  bubble,
  distanceToPolyline,
  PRICE_LABEL_TAIL,
  priceLabelRect,
  rectContains,
  rectExpand,
} from '@md/core/drawing/geometry';
import { resolveDrawingStyle } from '@md/core/drawing/style';
import type { Drawing } from '@md/protocol/drawing';
import type { Handle, ToolContext } from '../../api/index.ts';
import { pointOf } from '../../framework/index.ts';
import { finishBounds } from '../shapes/shared.ts';
import { boxDimensions } from './text.ts';

/** The corner radius of the Text tool's plain box (`BOX_CORNER`). */
const BOX_CORNER = 3;
/** The corner radius of a price label's tag (`TAG_CORNER`). */
const TAG_CORNER = 4;
/** How far (px) a box's bounds reach past what it touches (`finish(6.0)`). */
const BOUNDS_MARGIN = 6;

/** What a Text or Price label drawing projects to for one frame. */
export interface AnnotationGeometry {
  /** The anchor on screen. */
  readonly at: Point;
  /** The box the words sit in: where a click lands though nothing is painted there. */
  readonly box: Rect;
  /** The closed outline of the box, with the tail to the anchor where there is one. */
  readonly outline: readonly Point[];
  /** What the tool writes itself above the drawing's own words: a price label's price. */
  readonly heading: string | null;
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
}

/** The handle that moves the anchor (`anchor_handle`). */
function anchorHandle(at: Point): Handle {
  return { part: { kind: 'anchor', index: 0 }, x: at.x, y: at.y, control: false };
}

/** The handle that drags a box's width, on the middle of its right edge (`width_handle`). */
function widthHandle(box: Rect): Handle {
  return {
    part: { kind: 'width' },
    x: box.x + box.width,
    y: box.y + box.height / 2,
    control: true,
  };
}

/** The anchor on screen, or `null` for a drawing without one or one that is not a number. */
function anchorPoint(drawing: Drawing, ctx: ToolContext): Point | null {
  const [anchor] = drawing.anchors;
  if (anchor === undefined) return null;
  const at = pointOf(anchor, ctx);
  return allFinitePoints([at]) ? at : null;
}

/** `shape` with its bounds made from everything it touches (`Screen::finish`). */
function finished(shape: Omit<AnnotationGeometry, 'bounds'>): AnnotationGeometry | null {
  const { box } = shape;
  const bounds = finishBounds(
    [
      ...shape.outline,
      { x: box.x, y: box.y },
      { x: box.x + box.width, y: box.y + box.height },
      ...shape.handles,
    ],
    BOUNDS_MARGIN,
  );
  return bounds === null ? null : { ...shape, bounds };
}

/** The Text tool: a box with its top-left corner on the anchor (`text_box`). */
export function projectText(drawing: Drawing, ctx: ToolContext): AnnotationGeometry | null {
  const at = anchorPoint(drawing, ctx);
  if (at === null) return null;
  const style = resolveDrawingStyle(drawing.style);
  const size = boxDimensions(drawing.text ?? '', style, style.wrap, ctx);
  const box: Rect = { x: at.x, y: at.y, width: size.x, height: size.y };
  return finished({
    at,
    box,
    outline: bubble(box, BOX_CORNER, null, 0),
    heading: null,
    handles: [anchorHandle(at), widthHandle(box)],
  });
}

/**
 * The Price label tool: a tag to the right of the anchor, pointing at it, with the price the
 * anchor stands at (`price_label`). The price is worked out here, from the anchor, in the chart's
 * own format, so it follows the anchor and is never stored.
 */
export function projectPriceLabel(drawing: Drawing, ctx: ToolContext): AnnotationGeometry | null {
  const at = anchorPoint(drawing, ctx);
  const [anchor] = drawing.anchors;
  if (at === null || anchor === undefined) return null;
  const price = ctx.format.price(anchor.price);
  const size = boxDimensions(price, resolveDrawingStyle(drawing.style), false, ctx);
  const box = priceLabelRect(at, size);
  return finished({
    at,
    box,
    outline: bubble(box, TAG_CORNER, at, PRICE_LABEL_TAIL),
    heading: price,
    handles: [anchorHandle(at)],
  });
}

/**
 * Whether a press at `point` is on the drawing (`Screen::hits_body`): inside the box, whether or
 * not it is filled, or on the tail that reaches the anchor.
 */
export function hitTestAnnotation(
  geometry: AnnotationGeometry,
  point: Point,
  tolerance: number,
): boolean {
  if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
  return (
    distanceToPolyline(point, geometry.outline, true) <= tolerance ||
    rectContains(rectExpand(geometry.box, tolerance), point)
  );
}
