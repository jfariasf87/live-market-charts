// Ported from DegenView src/ui/drawing/geometry/annotation.rs (GPL-3.0-only).
// Pure screen-space shapes of the text and note tools: box sizing, rounded speech bubbles with
// sliding tails, comments, price labels, flags, pins and pin-note placement on the plot.
import { clamp } from '../../chart/canvas/numbers.ts';
import {
  type Point,
  type Rect,
  rectBottom,
  rectLeft,
  rectRight,
  rectTop,
  type Vec2,
} from './primitives.ts';

/** Points per quarter-circle of a rounded corner (`ARC_STEPS`). */
export const BUBBLE_ARC_STEPS = 6;

/** The width of the small tail joining a pin's note to its pin (`PIN_NOTE_TAIL`). */
export const PIN_NOTE_TAIL = 10;

/** How far (px) a comment's box sits above its anchor, its left inset and its tail width. */
export const COMMENT_GAP = 12;
export const COMMENT_TAIL_INSET = 16;
export const COMMENT_TAIL = 12;

/** How far (px) a price label's box is right of its anchor, and its pointer width. */
export const PRICE_LABEL_GAP = 9;
export const PRICE_LABEL_TAIL = 12;

/** How tall the pole of a flag is, and the flag's size, in px. */
export const FLAG_POLE = 26;
export const FLAG_SIZE: Vec2 = { x: 17, y: 12 };

/** The radius of a pin's head and the distance from its point to the head's centre, in px. */
export const PIN_RADIUS = 8;
export const PIN_HEIGHT = 21;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * A box of `text` plus `pad` on every side, never smaller than `min`. The text's size is rounded
 * up so the text always fits the box it is laid out in (`box_size`).
 */
export function boxSize(text: Vec2, pad: number, min: Vec2): Vec2 {
  return {
    x: Math.max(Math.ceil(text.x) + 2 * pad, min.x),
    y: Math.max(Math.ceil(text.y) + 2 * pad, min.y),
  };
}

type BubbleSide = 'top' | 'right' | 'bottom' | 'left';

/**
 * The edge of `rect` a tail to `tip` leaves from: the one `tip` is furthest beyond. `null` when
 * the tip is on or inside the box. Ties break to the later side, matching Rust `Iterator::max_by`.
 */
function tailSide(rect: Rect, tip: Point): BubbleSide | null {
  const candidates: readonly (readonly [BubbleSide, number])[] = [
    ['top', rectTop(rect) - tip.y],
    ['right', tip.x - rectRight(rect)],
    ['bottom', tip.y - rectBottom(rect)],
    ['left', rectLeft(rect) - tip.x],
  ];
  let bestSide: BubbleSide | null = null;
  let bestBeyond = 0.5;
  for (const [side, beyond] of candidates) {
    if (beyond > 0.5 && (bestSide === null || beyond >= bestBeyond)) {
      bestSide = side;
      bestBeyond = beyond;
    }
  }
  return bestSide;
}

/**
 * The closed outline of `rect` with rounded corners of `radius`, and a tail to `tip` when there is
 * one: a triangle of `tailWidth` on the edge nearest the tip, slid along it as far as the corners
 * allow so the outline never crosses itself. Clockwise on screen, starting at the top edge
 * (`bubble`).
 */
export function bubble(
  rect: Rect,
  radiusIn: number,
  tip: Point | null,
  tailWidth: number,
): Point[] {
  const radius = clamp(radiusIn, 0, Math.min(rect.width, rect.height) / 2);
  const side = tip !== null ? tailSide(rect, tip) : null;

  const along = (low: number, high: number, wanted: number): readonly [number, number] => {
    const room = Math.max(high - low - 2 * radius, 0);
    const width = Math.min(tailWidth, room);
    const center =
      room > 0
        ? clamp(wanted, low + radius + width / 2, high - radius - width / 2)
        : (low + high) / 2;
    return [center, width];
  };

  const points: Point[] = [];
  const pushCorner = (cx: number, cy: number, fromDeg: number): void => {
    for (let step = 0; step <= BUBBLE_ARC_STEPS; step += 1) {
      const angle = (fromDeg + (90 * step) / BUBBLE_ARC_STEPS) * DEG_TO_RAD;
      points.push({
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
      });
    }
  };

  const left = rectLeft(rect);
  const top = rectTop(rect);
  const right = rectRight(rect);
  const bottom = rectBottom(rect);

  pushCorner(left + radius, top + radius, 180);
  if (side === 'top' && tip !== null) {
    const [center, width] = along(left, right, tip.x);
    if (width >= 1) {
      points.push({ x: center - width / 2, y: top }, tip, { x: center + width / 2, y: top });
    }
  }
  pushCorner(right - radius, top + radius, 270);
  if (side === 'right' && tip !== null) {
    const [center, width] = along(top, bottom, tip.y);
    if (width >= 1) {
      points.push({ x: right, y: center - width / 2 }, tip, { x: right, y: center + width / 2 });
    }
  }
  pushCorner(right - radius, bottom - radius, 0);
  if (side === 'bottom' && tip !== null) {
    const [center, width] = along(left, right, tip.x);
    if (width >= 1) {
      points.push({ x: center + width / 2, y: bottom }, tip, { x: center - width / 2, y: bottom });
    }
  }
  pushCorner(left + radius, bottom - radius, 90);
  if (side === 'left' && tip !== null) {
    const [center, width] = along(top, bottom, tip.y);
    if (width >= 1) {
      points.push({ x: left, y: center + width / 2 }, tip, { x: left, y: center - width / 2 });
    }
  }
  return points;
}

/** The box of a comment: above its anchor, the tail leaving from near the left end (`comment_rect`). */
export function commentRect(tip: Point, size: Vec2): Rect {
  return {
    x: tip.x - COMMENT_TAIL_INSET,
    y: tip.y - COMMENT_GAP - size.y,
    width: size.x,
    height: size.y,
  };
}

/** The box of a price label: to the right of its anchor, centred on the price (`price_label_rect`). */
export function priceLabelRect(tip: Point, size: Vec2): Rect {
  return {
    x: tip.x + PRICE_LABEL_GAP,
    y: tip.y - size.y / 2,
    width: size.x,
    height: size.y,
  };
}

/**
 * A flag mark planted at `base`: its pole `[base, top]`, and the flag as a swallow-tailed polygon
 * at the pole's top, flying to the right (`flag`).
 */
export function flag(base: Point): readonly [readonly [Point, Point], Point[]] {
  const top: Point = { x: base.x, y: base.y - FLAG_POLE };
  const width = FLAG_SIZE.x;
  const height = FLAG_SIZE.y;
  const cloth: Point[] = [
    top,
    { x: top.x + width, y: top.y },
    { x: top.x + width * 0.78, y: top.y + height / 2 },
    { x: top.x + width, y: top.y + height },
    { x: top.x, y: top.y + height },
  ];
  return [[base, top], cloth];
}

/**
 * A pin planted at `tip`: a drop with its point on the anchor, and the centre of the head (where
 * the pin's stud sits) (`pin`).
 */
export function pin(tip: Point): readonly [Point[], Point] {
  const center: Point = { x: tip.x, y: tip.y - PIN_HEIGHT };
  // The tangents from the tip meet the head this far round from the direction of the tip.
  const spread = Math.acos(PIN_RADIUS / PIN_HEIGHT) * RAD_TO_DEG;
  const from = 90 + spread;
  const to = 450 - spread;
  const steps = 28;
  const points: Point[] = [tip];
  for (let step = 0; step <= steps; step += 1) {
    const angle = (from + ((to - from) * step) / steps) * DEG_TO_RAD;
    points.push({
      x: center.x + Math.cos(angle) * PIN_RADIUS,
      y: center.y + Math.sin(angle) * PIN_RADIUS,
    });
  }
  return [points, center];
}

/**
 * Where a pin's note opens: centred above the pin, or below its point when there is no room above,
 * and slid sideways to stay on the plot. Never over the pin itself unless it is too tall for
 * either side, in which case it is held on the plot on the side with more room (`pin_note_rect`).
 */
export function pinNoteRect(tip: Point, rawSize: Vec2, plot: Rect): Rect {
  const gap = 6;
  const margin = 4;
  const size: Vec2 = {
    x: Math.min(rawSize.x, Math.max(plot.width - 2 * margin, 0)),
    y: Math.min(rawSize.y, Math.max(plot.height - 2 * margin, 0)),
  };
  const above = tip.y - PIN_HEIGHT - PIN_RADIUS - gap - size.y;
  const below = tip.y + gap;
  const plotTop = rectTop(plot);
  const plotBottom = rectBottom(plot);
  let top: number;
  if (above >= plotTop + margin) {
    top = above;
  } else if (below + size.y <= plotBottom - margin) {
    top = below;
  } else {
    const roomAbove = tip.y - PIN_HEIGHT - PIN_RADIUS - gap - plotTop;
    const roomBelow = plotBottom - below;
    const wanted = roomBelow >= roomAbove ? below : above;
    top = clamp(wanted, plotTop + margin, Math.max(plotBottom - margin - size.y, plotTop + margin));
  }
  const low = rectLeft(plot) + margin;
  const high = Math.max(rectRight(plot) - margin - size.x, low);
  const left = clamp(tip.x - size.x / 2, low, high);
  return { x: left, y: top, width: size.x, height: size.y };
}
