// Ported from DegenView src/ui/drawing/layer/edit.rs (`resize_box`, `edited`, `translate`,
// `dragged_width`) (GPL-3.0-only).
// What dragging a part of a placed drawing does to it: pure functions of the drawing, the drag and
// the frame, so every tool is tested without a chart. The result is a new drawing; the caller turns
// the difference into a command.
import type { Point } from '@md/chart/api';
import { constrainAnchors, withDrawingStyle } from '@md/core/drawing/model';
import { MIN_BOX_WIDTH } from '@md/core/drawing/style';
import { type Anchor, type Drawing, MAX_BOX_WIDTH } from '@md/protocol/drawing';
import type { BoxHandle, DrawingPart, EditDrag, ToolContext, ToolSpec } from '../api/index.ts';
import { anchorAt, pointOf } from './anchors.ts';

/** Which vertical edge a box handle holds: `true` the left, `false` the right, `null` neither. */
function horizontalEdge(handle: BoxHandle): boolean | null {
  if (handle === 'top_left' || handle === 'bottom_left' || handle === 'left') return true;
  if (handle === 'top_right' || handle === 'bottom_right' || handle === 'right') return false;
  return null;
}

/** Which horizontal edge a box handle holds: `true` the top, `false` the bottom, `null` neither. */
function verticalEdge(handle: BoxHandle): boolean | null {
  if (handle === 'top_left' || handle === 'top_right' || handle === 'top') return true;
  if (handle === 'bottom_left' || handle === 'bottom_right' || handle === 'bottom') return false;
  return null;
}

/** Where a box handle sits on a box (`BoxHandle::position`). */
export function boxHandlePoint(
  handle: BoxHandle,
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): Point {
  const left = horizontalEdge(handle);
  const top = verticalEdge(handle);
  return {
    x: left === null ? box.x + box.width / 2 : left ? box.x : box.x + box.width,
    y: top === null ? box.y + box.height / 2 : top ? box.y : box.y + box.height,
  };
}

/**
 * A box's two corner anchors with `handle` dragged to `to`, the opposite edges left in place
 * (`resize_box`). Each axis is written to whichever stored anchor owns that edge, so the stored
 * order survives and dragging past the opposite edge flips the box without a special case.
 */
export function resizeBox(a: Anchor, b: Anchor, handle: BoxHandle, to: Anchor): [Anchor, Anchor] {
  let [first, second] = [{ ...a }, { ...b }];
  const left = horizontalEdge(handle);
  if (left !== null) {
    if (left === first.time <= second.time) first = { ...first, time: to.time };
    else second = { ...second, time: to.time };
  }
  const top = verticalEdge(handle);
  if (top !== null) {
    if (top === first.price >= second.price) first = { ...first, price: to.price };
    else second = { ...second, price: to.price };
  }
  return [first, second];
}

/**
 * Every anchor moved by `delta` pixels on screen (`translate`): each anchor's point is moved and read
 * back, which keeps a move right on a logarithmic scale and over gaps in time.
 */
export function translated(anchors: readonly Anchor[], delta: Point, ctx: ToolContext): Anchor[] {
  return anchors.map((anchor) => {
    const at = pointOf(anchor, ctx);
    return anchorAt({ x: at.x + delta.x, y: at.y + delta.y }, ctx);
  });
}

/** Whether two anchor lists hold the same coordinates. */
export function sameAnchors(a: readonly Anchor[], b: readonly Anchor[]): boolean {
  return (
    a.length === b.length &&
    a.every((anchor, index) => anchor.time === b[index]?.time && anchor.price === b[index]?.price)
  );
}

/**
 * `original` after `part` was dragged from `press` to `pointer` (`edited`). `target` is where an
 * anchor handle lands: the pointer, or the magnet's pick. The body moves every anchor by the
 * pointer's travel; an anchor handle moves that anchor; a box handle moves the edges it holds; the
 * width handle sets the width a text box wraps at, a style change. The tool's own rule follows
 * (`ToolSpec.edit`), then core's constraints (`constrainAnchors`: a horizontal line keeps its
 * time, and the like).
 */
export function edited(
  original: Drawing,
  part: DrawingPart,
  press: Point,
  pointer: Point,
  target: Anchor,
  ctx: ToolContext,
  spec: ToolSpec,
  geometry: unknown,
): Drawing {
  const delta = { x: pointer.x - press.x, y: pointer.y - press.y };
  let anchors: Anchor[] = original.anchors.map((anchor) => ({ ...anchor }));
  let result = original;
  switch (part.kind) {
    case 'body':
      anchors = translated(original.anchors, delta, ctx);
      break;
    case 'anchor':
      if (part.index >= 0 && part.index < anchors.length) anchors[part.index] = { ...target };
      break;
    case 'box': {
      const [a, b] = anchors;
      if (a !== undefined && b !== undefined) {
        const [first, second] = resizeBox(a, b, part.handle, target);
        anchors[0] = first;
        anchors[1] = second;
      }
      break;
    }
    case 'width': {
      const box = geometry === null ? null : (spec.textBox?.(geometry) ?? null);
      if (box !== null) {
        const width = Math.min(Math.max(box.width + delta.x, MIN_BOX_WIDTH), MAX_BOX_WIDTH);
        result = withDrawingStyle(original, { ...original.style, wrap: true, boxWidth: width });
      }
      break;
    }
  }
  const drag: EditDrag = { part, press, pointer };
  const ruled = spec.edit?.(original, anchors, drag, ctx) ?? anchors;
  const constrained = constrainAnchors(original.tool, ruled, original.anchors);
  return sameAnchors(constrained, original.anchors) ? result : { ...result, anchors: constrained };
}
