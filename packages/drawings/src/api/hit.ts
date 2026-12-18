// Ported from DegenView src/ui/drawing/layer/{mod,edit,shape}.rs (`Hit`, `Part`, `BoxHandle`,
// `HandleSpot`, `Screen::handle_at`) and src/ui/drawing/render.rs (`HANDLE_RADIUS`,
// `HIT_TOLERANCE`) (GPL-3.0-only).
// What the pointer is on: a drawing, and which part of it. Selection, the Eraser, the context menu
// and every edit gesture ask the same test, so what can be reached is the same everywhere.
import type { Point } from '@md/chart/api';
import type { DrawingId } from '@md/protocol/drawing';

/** A box's eight handles, corners and edge midpoints, clockwise from the top-left (`BoxHandle`). */
export const BOX_HANDLES = [
  'top_left',
  'top',
  'top_right',
  'right',
  'bottom_right',
  'bottom',
  'bottom_left',
  'left',
] as const;
export type BoxHandle = (typeof BOX_HANDLES)[number];

/**
 * The part of a drawing the pointer is on (`Part`):
 *
 * - `body`: the shape itself; dragging it moves every anchor.
 * - `anchor`: the anchor at `index` of `Drawing.anchors`; dragging it moves that anchor.
 * - `box`: one of a box's eight handles (a rectangle, an ellipse); dragging it moves the edges it
 *   holds, the opposite ones staying put.
 * - `width`: the right edge of a text box; dragging it sets the width the text wraps at.
 */
export type DrawingPart =
  | { readonly kind: 'body' }
  | { readonly kind: 'anchor'; readonly index: number }
  | { readonly kind: 'box'; readonly handle: BoxHandle }
  | { readonly kind: 'width' };

/** The parts a handle can be: every part but the body. */
export type HandlePart = Exclude<DrawingPart, { readonly kind: 'body' }>;

/** A drawing under the pointer, and where on it (`Hit`). A locked one is found but not edited. */
export interface Hit {
  readonly id: DrawingId;
  readonly part: DrawingPart;
  readonly locked: boolean;
}

/** A handle of a selected drawing, where it is drawn (`HandleSpot`). */
export interface Handle {
  readonly part: HandlePart;
  readonly x: number;
  readonly y: number;
  /** A hollow ring, a control point rather than a vertex (a curve's control, a box's width). */
  readonly control: boolean;
}

/** The radius a handle is drawn at, in CSS pixels (`HANDLE_RADIUS`). */
export const HANDLE_RADIUS = 4.5;

/** How far from a handle's centre a press takes it, in CSS pixels. */
export const HANDLE_REACH = {
  /** A mouse or a pen: the drawn radius and 3 px (`HANDLE_REACH`). */
  fine: HANDLE_RADIUS + 3,
  /** A finger: 20 px, so the target is about the 44 px a touch needs (ours). */
  coarse: 20,
} as const;

/** How far from a stroke a press still hits it, before half the stroke's own width. */
export const HIT_TOLERANCE = {
  /** A mouse or a pen (`HIT_TOLERANCE`). */
  fine: 6,
  /** A finger, as far as a handle reaches (ours). */
  coarse: HANDLE_REACH.coarse,
} as const;

/** The reach of a handle for this pointer. */
export function handleReach(coarse: boolean): number {
  return coarse ? HANDLE_REACH.coarse : HANDLE_REACH.fine;
}

/**
 * How far from a stroke `strokeWidth` wide a press hits it for this pointer: the tolerance plus
 * half the width (`HIT_TOLERANCE + stroke.width / 2`).
 */
export function strokeTolerance(coarse: boolean, strokeWidth: number): number {
  return (coarse ? HIT_TOLERANCE.coarse : HIT_TOLERANCE.fine) + strokeWidth / 2;
}

/**
 * The handle a press at `point` takes (`Screen::handle_at`): the nearest within `reach`, or `null`.
 * Of two at one distance, the first listed.
 */
export function handleAt(handles: readonly Handle[], point: Point, reach: number): Handle | null {
  let nearest: Handle | null = null;
  let best = reach;
  for (const handle of handles) {
    const distance = Math.hypot(handle.x - point.x, handle.y - point.y);
    if (distance < best || (distance === best && nearest === null)) {
      nearest = handle;
      best = distance;
    }
  }
  return nearest;
}
