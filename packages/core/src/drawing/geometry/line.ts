// Ported from DegenView src/ui/drawing/geometry/line/mod.rs (GPL-3.0-only).
// Pure screen-space geometry for lines, channels and pitchforks: open-range Liang-Barsky clipping
// against the plot, Sutherland-Hodgman polygon clipping, text angle, channel offsets and pitchfork
// constructions.
import type { PitchforkVariant } from '../style/index.ts';
import {
  addPoints,
  dotVec,
  lerpPoint,
  type Point,
  pointDistance,
  type Rect,
  rectBottom,
  rectLeft,
  rectRight,
  rectTop,
  scaleVec,
  subPoints,
  type Vec2,
  vecLength,
} from './primitives.ts';

const PI = Math.PI;
const FRAC_PI_2 = Math.PI / 2;

/** Points further than this are off the end of the world (`LIMIT` in `line/mod.rs`). */
const LINE_LIMIT = 1.0e9;

function finite(pt: Point): boolean {
  return (
    Number.isFinite(pt.x) &&
    Number.isFinite(pt.y) &&
    Math.abs(pt.x) < LINE_LIMIT &&
    Math.abs(pt.y) < LINE_LIMIT
  );
}

// MARK: Lines without an end

/**
 * The part of the line through `a` and `b` that lies inside `rect`. `before` continues the line
 * past `a` forever and `after` past `b`; with neither it is the segment `a`–`b`. `null` when that
 * misses the rectangle, or for coincident points (`line_in_rect`).
 *
 * Liang–Barsky on the line's parameter in `f64`: the parameter range is left open for an unbounded
 * side, so a line anchored a million pixels away still lands on the edge.
 */
export function lineInRect(
  a: Point,
  b: Point,
  rect: Rect,
  before: boolean,
  after: boolean,
): readonly [Point, Point] | null {
  if (!finite(a) || !finite(b)) {
    return null;
  }
  const ax = a.x;
  const ay = a.y;
  const dx = b.x - ax;
  const dy = b.y - ay;
  if (dx === 0 && dy === 0) {
    return null;
  }
  let t0 = before ? Number.NEGATIVE_INFINITY : 0;
  let t1 = after ? Number.POSITIVE_INFINITY : 1;
  const checks: readonly (readonly [number, number])[] = [
    [-dx, ax - rectLeft(rect)],
    [dx, rectRight(rect) - ax],
    [-dy, ay - rectTop(rect)],
    [dy, rectBottom(rect) - ay],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) {
        return null;
      }
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t0) t0 = r;
      } else {
        if (r < t1) t1 = r;
      }
    }
  }
  if (t0 > t1 || !Number.isFinite(t0) || !Number.isFinite(t1)) {
    return null;
  }
  return [
    { x: ax + dx * t0, y: ay + dy * t0 },
    { x: ax + dx * t1, y: ay + dy * t1 },
  ];
}

/**
 * The distance from `from` to the corner of `rect` furthest from it: a length that reaches across
 * the whole rectangle and no further (`reach`).
 */
export function reach(from: Point, rect: Rect): number {
  const left = rectLeft(rect);
  const right = rectRight(rect);
  const top = rectTop(rect);
  const bottom = rectBottom(rect);
  return Math.max(
    pointDistance(from, { x: left, y: top }),
    pointDistance(from, { x: right, y: top }),
    pointDistance(from, { x: left, y: bottom }),
    pointDistance(from, { x: right, y: bottom }),
  );
}

function crossX(a: Point, b: Point, x: number): Point {
  const t = (x - a.x) / (b.x - a.x);
  return { x, y: a.y + (b.y - a.y) * t };
}

function crossY(a: Point, b: Point, y: number): Point {
  const t = (y - a.y) / (b.y - a.y);
  return { x: a.x + (b.x - a.x) * t, y };
}

type ClipEdge = {
  readonly inside: (pt: Point, rect: Rect) => boolean;
  readonly cross: (a: Point, b: Point, rect: Rect) => Point;
};

const CLIP_EDGES: readonly ClipEdge[] = [
  { inside: (p, r) => p.x >= rectLeft(r), cross: (a, b, r) => crossX(a, b, rectLeft(r)) },
  { inside: (p, r) => p.x <= rectRight(r), cross: (a, b, r) => crossX(a, b, rectRight(r)) },
  { inside: (p, r) => p.y >= rectTop(r), cross: (a, b, r) => crossY(a, b, rectTop(r)) },
  { inside: (p, r) => p.y <= rectBottom(r), cross: (a, b, r) => crossY(a, b, rectBottom(r)) },
];

/**
 * `polygon` cut to `rect` (Sutherland–Hodgman). Exact for a convex polygon, which every band of a
 * channel or a pitchfork is; a concave one may keep zero-width bridges, which fill nothing
 * (`clip_polygon`).
 */
export function clipPolygon(polygon: readonly Point[], rect: Rect): Point[] {
  if (polygon.length < 3 || !polygon.every(finite)) {
    return [];
  }
  let output: Point[] = polygon.slice();
  for (const edge of CLIP_EDGES) {
    if (output.length === 0) {
      break;
    }
    const input = output;
    output = [];
    let previous = input[input.length - 1];
    if (previous === undefined) {
      break;
    }
    for (const current of input) {
      const prevIn = edge.inside(previous, rect);
      const currIn = edge.inside(current, rect);
      if (prevIn && currIn) {
        output.push(current);
      } else if (prevIn && !currIn) {
        output.push(edge.cross(previous, current, rect));
      } else if (!prevIn && currIn) {
        output.push(edge.cross(previous, current, rect));
        output.push(current);
      }
      previous = current;
    }
  }
  return output;
}

// MARK: Text

/**
 * The angle (radians, clockwise on screen) to turn text so it follows the line from `from` to
 * `to`: always within a quarter turn either side of level, so it is never upside down. `null` for
 * a line with no direction (`text_angle`).
 */
export function textAngle(from: Point, to: Point): number | null {
  const delta = subPoints(to, from);
  const length = vecLength(delta);
  if (!Number.isFinite(length) || length <= 1e-3) {
    return null;
  }
  let angle = Math.atan2(delta.y, delta.x);
  if (angle > FRAC_PI_2) {
    angle -= PI;
  } else if (angle <= -FRAC_PI_2) {
    angle += PI;
  }
  return angle;
}

// MARK: Channels

/**
 * The second edge of a parallel channel, as the vector from the first edge's points `a` and `b` to
 * the matching points of the edge through `c`. Keeps `a`'s and `b`'s times and moves by a price
 * offset; a vertical first edge takes the perpendicular offset instead (`channel_offset`).
 */
export function channelOffset(a: Point, b: Point, c: Point): Vec2 {
  const edge = subPoints(b, a);
  if (Math.abs(edge.x) > 1e-3) {
    const onEdge = a.y + (edge.y * (c.x - a.x)) / edge.x;
    return { x: 0, y: c.y - onEdge };
  }
  const length = vecLength(edge);
  if (length < 1e-3) {
    return { x: 0, y: 0 };
  }
  const normal: Vec2 = { x: -edge.y / length, y: edge.x / length };
  const offset = scaleVec(normal, dotVec(subPoints(c, a), normal));
  return { x: offset.x === 0 ? 0 : offset.x, y: offset.y === 0 ? 0 : offset.y };
}

/** Where the line through `a` and `b` is at horizontal position `x`; `null` for a vertical line (`y_at`). */
export function yAt(a: Point, b: Point, x: number): number | null {
  const dx = b.x - a.x;
  if (Math.abs(dx) <= 1e-3) {
    return null;
  }
  return a.y + ((b.y - a.y) * (x - a.x)) / dx;
}

/**
 * The end of a disjoint channel's second edge: the point at `endX` on the line through `c` that
 * runs parallel to `a`→`b`. A vertical first edge is followed by `c + (b - a)` (`disjoint_end`).
 */
export function disjointEnd(a: Point, b: Point, c: Point, endX: number): Point {
  const dx = b.x - a.x;
  if (Math.abs(dx) > 1e-3) {
    const slope = (b.y - a.y) / dx;
    return { x: endX, y: c.y + slope * (endX - c.x) };
  }
  return addPoints(c, subPoints(b, a));
}

// MARK: Pitchforks

/**
 * How far along its handle a pitchfork's lines run when they are not extended, in handle lengths
 * from the median's start (`FORK_LENGTH`).
 */
export const FORK_LENGTH = 2;

/**
 * A pitchfork's construction: where the median starts, the vector of its handle, and the base its
 * other lines are measured across (`Fork`).
 */
export type Fork = {
  readonly origin: Point;
  /** From the origin to the end of the handle; every line of the fork runs along it. */
  readonly handle: Vec2;
  /** The middle of the base, where level 0 sits. */
  readonly middle: Point;
  /** From the middle of the base to its far end (level 1 on one side). */
  readonly half: Vec2;
  /** How far along the handle the other lines start: `1` at a regular fork's base, `0` for inside. */
  readonly start: number;
};

/**
 * The fork `variant` makes of the pivots `p1`, `p2`, `p3`. `null` when its handle has no length
 * (`fork`).
 */
export function fork(variant: PitchforkVariant, p1: Point, p2: Point, p3: Point): Fork | null {
  if (!finite(p1) || !finite(p2) || !finite(p3)) {
    return null;
  }
  let built: Fork;
  if (variant === 'inside') {
    const origin = lerpPoint(p1, p2, 0.5);
    built = {
      origin,
      handle: subPoints(p3, origin),
      middle: origin,
      half: scaleVec(subPoints(p2, p1), 0.5),
      start: 0,
    };
  } else {
    let origin: Point;
    if (variant === 'standard') {
      origin = p1;
    } else if (variant === 'schiff') {
      origin = { x: p1.x, y: (p1.y + p2.y) / 2 };
    } else {
      origin = lerpPoint(p1, p2, 0.5);
    }
    const middle = lerpPoint(p2, p3, 0.5);
    built = {
      origin,
      handle: subPoints(middle, origin),
      middle,
      half: scaleVec(subPoints(p3, p2), 0.5),
      start: 1,
    };
  }
  return vecLength(built.handle) > 1e-3 ? built : null;
}

/** Where the median ends when it is not extended (`Fork::median_end`). */
export function forkMedianEnd(built: Fork): Point {
  return addPoints(built.origin, scaleVec(built.handle, FORK_LENGTH));
}

/**
 * Where the line at `ratio` half-bases from the middle of the base, on `side` (`-1` or `1`),
 * starts: on the base, parallel to the median (`Fork::level_start`).
 */
export function forkLevelStart(built: Fork, ratio: number, side: number): Point {
  return addPoints(built.middle, scaleVec(built.half, ratio * side));
}

/** Where that line ends when it is not extended (`Fork::level_end`). */
export function forkLevelEnd(built: Fork, ratio: number, side: number): Point {
  return addPoints(
    forkLevelStart(built, ratio, side),
    scaleVec(built.handle, FORK_LENGTH - built.start),
  );
}
