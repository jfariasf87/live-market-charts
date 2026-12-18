// Ported from DegenView src/ui/drawing/geometry/mod.rs (GPL-3.0-only).
// Pure screen-space geometry for the drawing tools: distances, bounds, Bézier/arc/ellipse
// flattening, rotated rectangles, shift constraints, arrowheads, Liang-Barsky clipping,
// Ramer-Douglas-Peucker simplification, Chaikin smoothing, even-odd polygon fill, single-alpha
// stroke triangulation and pixel-grid stroke masks.
import type { PackedColor } from '@md/protocol/base';
import { clamp, roundHalfAway } from '../../chart/canvas/numbers.ts';
import {
  addPoints,
  dotVec,
  lerpPoint,
  type Point,
  pointDistance,
  pointsEqual,
  type Rect,
  rectBottom,
  rectExpand,
  rectLeft,
  rectRight,
  rectTop,
  scaleVec,
  subPoints,
  type Vec2,
  vecLength,
} from './primitives.ts';

const PI = Math.PI;
const TAU = Math.PI * 2;
/** Matches Rust `f32::EPSILON` (`2^-23`) for segment/edge degeneracy thresholds. */
const F32_EPSILON = 2 ** -23;
const TRANSPARENT: PackedColor = 0x0000_0000;

/** How far (px) a flattened curve may stray from the true curve (`FLATNESS`). */
export const FLATNESS = 0.25;
/** The most segments one flattened curve or arc uses (`MAX_CURVE_SEGMENTS`). */
export const MAX_CURVE_SEGMENTS = 256;
/** Coordinates beyond this are treated as off the end of the world (`LIMIT`). */
export const LIMIT = 1.0e7;

/** Pixel size of the fixed arrow-mark glyph (`MARK_*`). */
export const MARK_HEAD_WIDTH = 20;
export const MARK_HEAD_HEIGHT = 12;
export const MARK_STEM_WIDTH = 8;
export const MARK_STEM_HEIGHT = 14;
/** How far the glyph's tip sits clear of the anchor (`MARK_GAP`). */
export const MARK_GAP = 4;

/** The most pixels one stroke mask may cover; a bigger stroke falls back to the mesh. */
export const MAX_MASK_PIXELS = 12_000_000;
/** The most pixel visits a stroke mask may cost to build. */
const MAX_MASK_WORK = 60_000_000;

/** Whether `point` has finite coordinates within `LIMIT`. */
export function isFinitePoint(point: Point): boolean {
  return (
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    Math.abs(point.x) < LIMIT &&
    Math.abs(point.y) < LIMIT
  );
}

/** Whether every point in `points` passes `isFinitePoint`. */
export function allFinitePoints(points: readonly Point[]): boolean {
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (pt === undefined || !isFinitePoint(pt)) {
      return false;
    }
  }
  return true;
}

function copysign(magnitude: number, sign: number): number {
  const abs = Math.abs(magnitude);
  return sign < 0 || Object.is(sign, -0) ? -abs : abs;
}

function remEuclid(value: number, modulus: number): number {
  const r = value % modulus;
  return r < 0 ? r + modulus : r;
}

// MARK: Distances and bounds

/** Inline scalar form of `distanceToSegment` for hot loops (rasterizer). */
function distanceToSegmentXY(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lengthSq = abx * abx + aby * aby;
  if (lengthSq <= F32_EPSILON) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / lengthSq, 0, 1);
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

/** Distance from `point` to the segment `a`–`b` (`distance_to_segment`). */
export function distanceToSegment(point: Point, a: Point, b: Point): number {
  return distanceToSegmentXY(point.x, point.y, a.x, a.y, b.x, b.y);
}

/**
 * Distance from `point` to the nearest segment of a polyline (`closed` adds the last→first
 * segment). A single point is a dot (`distance_to_polyline`).
 */
export function distanceToPolyline(
  point: Point,
  points: readonly Point[],
  closed: boolean,
): number {
  const len = points.length;
  if (len === 0) {
    return Number.POSITIVE_INFINITY;
  }
  const first = points[0];
  if (first === undefined) {
    return Number.POSITIVE_INFINITY;
  }
  if (len === 1) {
    return pointDistance(point, first);
  }
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < len - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a === undefined || b === undefined) continue;
    const d = distanceToSegment(point, a, b);
    if (d < best) {
      best = d;
    }
  }
  if (closed) {
    const last = points[len - 1];
    if (last !== undefined) {
      const d = distanceToSegment(point, last, first);
      if (d < best) {
        best = d;
      }
    }
  }
  return best;
}

/** The smallest rectangle holding every point; `null` for no points (`bounds`). */
export function bounds(points: readonly Point[]): Rect | null {
  const first = points[0];
  if (first === undefined) {
    return null;
  }
  let minX = first.x;
  let minY = first.y;
  let maxX = first.x;
  let maxY = first.y;
  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];
    if (pt === undefined) continue;
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Whether `point` is inside `polygon` by the even-odd rule (a ray cast to the right; a point on
 * the boundary may fall either way). The rule the fill uses too, so what is filled is what can be
 * picked (`polygon_contains`).
 */
export function polygonContains(polygon: readonly Point[], point: Point): boolean {
  const len = polygon.length;
  if (len < 3) {
    return false;
  }
  let inside = false;
  let previous = polygon[len - 1];
  if (previous === undefined) {
    return false;
  }
  for (let i = 0; i < len; i += 1) {
    const current = polygon[i];
    if (current === undefined) continue;
    if (current.y > point.y !== previous.y > point.y) {
      const x =
        previous.x + ((point.y - previous.y) / (current.y - previous.y)) * (current.x - previous.x);
      if (point.x < x) {
        inside = !inside;
      }
    }
    previous = current;
  }
  return inside;
}

/**
 * Twice the signed area of a polygon (positive when the points run clockwise on screen, where y
 * grows downwards) (`signed_area2`).
 */
export function signedArea2(polygon: readonly Point[]): number {
  const len = polygon.length;
  if (len === 0) {
    return 0;
  }
  let sum = 0;
  let previous = polygon[len - 1];
  if (previous === undefined) {
    return 0;
  }
  for (let i = 0; i < len; i += 1) {
    const current = polygon[i];
    if (current === undefined) continue;
    sum += previous.x * current.y - current.x * previous.y;
    previous = current;
  }
  return sum;
}

// MARK: Curves

/** Evaluates the quadratic Bézier `(p0, p1, p2)` at `t` (`quad_point`). */
export function quadPoint(p0: Point, p1: Point, p2: Point, t: number): Point {
  return lerpPoint(lerpPoint(p0, p1, t), lerpPoint(p1, p2, t), t);
}

/** Evaluates the cubic Bézier `(p0, p1, p2, p3)` at `t` (`cubic_point`). */
export function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const a = quadPoint(p0, p1, p2, t);
  const b = quadPoint(p1, p2, p3, t);
  return lerpPoint(a, b, t);
}

function segmentsFor(deviation: number): number {
  if (!Number.isFinite(deviation)) {
    return 1;
  }
  return Math.trunc(clamp(Math.ceil(Math.sqrt(deviation / FLATNESS)), 2, MAX_CURVE_SEGMENTS));
}

/** A quadratic Bézier as a polyline within `FLATNESS` of the curve; endpoints are exact (`flatten_quad`). */
export function flattenQuad(p0: Point, p1: Point, p2: Point): Point[] {
  if (!allFinitePoints([p0, p1, p2])) {
    return [p0, p2];
  }
  // A uniform split of n pieces strays at most |p0 - 2p1 + p2| / (4n²).
  const second = Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y);
  const n = segmentsFor(second * 0.25);
  const out: Point[] = [];
  for (let i = 0; i <= n; i += 1) {
    out.push(quadPoint(p0, p1, p2, i / n));
  }
  return out;
}

/** A cubic Bézier as a polyline within `FLATNESS` of the curve (`flatten_cubic`). */
export function flattenCubic(p0: Point, p1: Point, p2: Point, p3: Point): Point[] {
  if (!allFinitePoints([p0, p1, p2, p3])) {
    return [p0, p3];
  }
  const d1 = Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y);
  const d2 = Math.hypot(p1.x - 2 * p2.x + p3.x, p1.y - 2 * p2.y + p3.y);
  const n = segmentsFor(Math.max(d1, d2) * 0.75);
  const out: Point[] = [];
  for (let i = 0; i <= n; i += 1) {
    out.push(cubicPoint(p0, p1, p2, p3, i / n));
  }
  return out;
}

/**
 * A circular arc: the circle through three points, from the first to the second, bulging through
 * the third (`Arc`).
 */
export type Arc = {
  readonly center: Point;
  readonly radius: number;
  readonly startAngle: number;
  /** Signed sweep in radians; negative runs the other way round the circle. */
  readonly sweep: number;
};

/**
 * The arc from `start` to `end` through `through`. `null` when the three points are (nearly)
 * collinear, coincide or would need a circle too large to draw: callers fall back to the straight
 * chord (`arc_through`).
 */
export function arcThrough(start: Point, end: Point, through: Point): Arc | null {
  if (!allFinitePoints([start, end, through])) {
    return null;
  }
  const { x: ax, y: ay } = start;
  const { x: bx, y: by } = end;
  const { x: cx, y: cy } = through;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  // `d` is four times the triangle's area: tiny against the longest side means collinear.
  const longest = Math.max(
    pointDistance(start, end),
    pointDistance(start, through),
    pointDistance(end, through),
  );
  if (longest < 1e-3 || Math.abs(d) < 1e-6 * longest * longest) {
    return null;
  }
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const radius = Math.hypot(ax - ux, ay - uy);
  if (!Number.isFinite(radius) || radius > 1.0e6 || radius < 1e-3) {
    return null;
  }
  const a0 = Math.atan2(ay - uy, ax - ux);
  const a1 = Math.atan2(by - uy, bx - ux);
  const am = Math.atan2(cy - uy, cx - ux);
  const counter = remEuclid(a1 - a0, TAU);
  const mid = remEuclid(am - a0, TAU);
  // Walk the way that meets `through` before `end`.
  const sweep = mid <= counter ? counter : counter - TAU;
  return {
    center: { x: ux, y: uy },
    radius,
    startAngle: a0,
    sweep,
  };
}

/** Point on `arc` at parameter `t` in `[0, 1]` (`Arc::point`). */
export function arcPoint(arc: Arc, t: number): Point {
  const angle = arc.startAngle + arc.sweep * t;
  return {
    x: arc.center.x + Math.cos(angle) * arc.radius,
    y: arc.center.y + Math.sin(angle) * arc.radius,
  };
}

/** The arc as a polyline within `FLATNESS`, endpoints included (`Arc::flatten`). */
export function flattenArc(arc: Arc): Point[] {
  // A chord of angle θ strays r(1 - cos(θ/2)) from the circle.
  const step =
    arc.radius <= FLATNESS ? PI / 2 : 2 * Math.acos(clamp(1 - FLATNESS / arc.radius, -1, 1));
  const n = Math.trunc(
    clamp(Math.ceil(Math.abs(arc.sweep) / Math.max(step, 1e-3)), 4, MAX_CURVE_SEGMENTS * 2),
  );
  const out: Point[] = [];
  for (let i = 0; i <= n; i += 1) {
    out.push(arcPoint(arc, i / n));
  }
  return out;
}

/** An ellipse as a polygon within `FLATNESS` (no repeated closing point) (`ellipse_polygon`). */
export function ellipsePolygon(center: Point, rxIn: number, ryIn: number): Point[] {
  const rx = Math.abs(rxIn);
  const ry = Math.abs(ryIn);
  if (
    !isFinitePoint(center) ||
    !Number.isFinite(rx) ||
    !Number.isFinite(ry) ||
    rx > LIMIT ||
    ry > LIMIT
  ) {
    return [];
  }
  const r = Math.max(rx, ry);
  const step = r <= FLATNESS ? PI / 2 : 2 * Math.acos(clamp(1 - FLATNESS / r, -1, 1));
  const n = Math.trunc(clamp(Math.ceil(TAU / Math.max(step, 1e-3)), 12, 720));
  const out: Point[] = [];
  for (let i = 0; i < n; i += 1) {
    const angle = (TAU * i) / n;
    out.push({
      x: center.x + Math.cos(angle) * rx,
      y: center.y + Math.sin(angle) * ry,
    });
  }
  return out;
}

// MARK: Rectangles

/**
 * The four corners of the rotated rectangle whose first edge is `a`→`b` and whose width is the
 * signed perpendicular distance of `width` from that edge's line. `null` for a zero-length edge. A
 * `width` on the line gives a flat rectangle (two coincident edges), not an error (`rotated_rect`).
 */
export function rotatedRect(
  a: Point,
  b: Point,
  width: Point,
): readonly [Point, Point, Point, Point] | null {
  if (!allFinitePoints([a, b, width])) {
    return null;
  }
  const edge = subPoints(b, a);
  const length = vecLength(edge);
  if (length < 1e-3) {
    return null;
  }
  const direction = scaleVec(edge, 1 / length);
  const normal: Vec2 = { x: -direction.y, y: direction.x };
  const offset = dotVec(subPoints(width, a), normal);
  const shift = scaleVec(normal, offset);
  return [a, b, addPoints(b, shift), addPoints(a, shift)];
}

/**
 * The rectangle with opposite corners `anchor` and `pointer`, constrained to a square when
 * `square` (the side is the longer of the two, the drag direction is kept) (`constrained_corner`).
 */
export function constrainedCorner(anchor: Point, pointer: Point, square: boolean): Point {
  if (!square) {
    return pointer;
  }
  const delta = subPoints(pointer, anchor);
  const side = Math.max(Math.abs(delta.x), Math.abs(delta.y));
  return {
    x: anchor.x + copysign(side, delta.x),
    y: anchor.y + copysign(side, delta.y),
  };
}

/**
 * `pointer` moved onto the nearest multiple of 45° around `from` (the Shift constraint of a line)
 * (`snap_angle`).
 */
export function snapAngle(from: Point, pointer: Point): Point {
  const delta = subPoints(pointer, from);
  const length = vecLength(delta);
  if (length < 1e-3 || !Number.isFinite(length)) {
    return pointer;
  }
  const step = PI / 4;
  const angle = roundHalfAway(Math.atan2(delta.y, delta.x) / step) * step;
  return {
    x: from.x + Math.cos(angle) * length,
    y: from.y + Math.sin(angle) * length,
  };
}

// MARK: Arrows

/**
 * The triangular head at `tip` of a line coming from `from`: `[tip, left, right]`. `null` when
 * the line has no length (`arrowhead`).
 */
export function arrowhead(
  from: Point,
  tip: Point,
  length: number,
  halfWidth: number,
): readonly [Point, Point, Point] | null {
  const delta = subPoints(tip, from);
  const line = vecLength(delta);
  if (!Number.isFinite(line) || line < 1e-3) {
    return null;
  }
  const direction = scaleVec(delta, 1 / line);
  const base = subPoints(tip, scaleVec(direction, length));
  const normal: Vec2 = { x: -direction.y, y: direction.x };
  const side = scaleVec(normal, halfWidth);
  return [tip, addPoints(base, side), subPoints(base, side)];
}

/**
 * A solid arrow from `tail` to `tip`: a shaft that widens from a thin tail to `thickness`, then a
 * head. The polygon, clockwise from the tail's left side. `null` for no length (`arrow_marker`).
 */
export function arrowMarker(tail: Point, tip: Point, thicknessIn: number): Point[] | null {
  const delta = subPoints(tip, tail);
  const length = vecLength(delta);
  if (!Number.isFinite(length) || length < 1) {
    return null;
  }
  const direction = scaleVec(delta, 1 / length);
  const normal: Vec2 = { x: -direction.y, y: direction.x };
  const thickness = clamp(thicknessIn, 1, 40);
  const headHalf = thickness * 2.2;
  const headLength = Math.min(thickness * 3.6 + 4, length * 0.6);
  const shaftHalf = thickness * 0.9;
  const base = subPoints(tip, scaleVec(direction, headLength));
  const tailHalf = shaftHalf * 0.25;
  return [
    addPoints(tail, scaleVec(normal, tailHalf)),
    addPoints(base, scaleVec(normal, shaftHalf)),
    addPoints(base, scaleVec(normal, headHalf)),
    tip,
    subPoints(base, scaleVec(normal, headHalf)),
    subPoints(base, scaleVec(normal, shaftHalf)),
    subPoints(tail, scaleVec(normal, tailHalf)),
  ];
}

/**
 * The outline of an up or down arrow mark whose tip points at `at` from below (`up`) or above
 * (`!up`). The glyph has a fixed pixel size, whatever the chart's scales (`arrow_mark`).
 */
export function arrowMark(at: Point, up: boolean): Point[] {
  const sign = up ? 1 : -1;
  const tip: Point = { x: at.x, y: at.y + MARK_GAP * sign };
  const headBase = tip.y + MARK_HEAD_HEIGHT * sign;
  const end = headBase + MARK_STEM_HEIGHT * sign;
  const head = MARK_HEAD_WIDTH / 2;
  const stem = MARK_STEM_WIDTH / 2;
  return [
    tip,
    { x: tip.x + head, y: headBase },
    { x: tip.x + stem, y: headBase },
    { x: tip.x + stem, y: end },
    { x: tip.x - stem, y: end },
    { x: tip.x - stem, y: headBase },
    { x: tip.x - head, y: headBase },
  ];
}

// MARK: Clipping and extension

/** The part of the segment `a`–`b` inside `rect` (Liang–Barsky), or `null` when it misses (`clip_segment`). */
export function clipSegment(a: Point, b: Point, rect: Rect): readonly [Point, Point] | null {
  if (!allFinitePoints([a, b])) {
    return null;
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const checks: readonly (readonly [number, number])[] = [
    [-dx, a.x - rectLeft(rect)],
    [dx, rectRight(rect) - a.x],
    [-dy, a.y - rectTop(rect)],
    [dy, rectBottom(rect) - a.y],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) {
        return null;
      }
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) {
          return null;
        }
        if (r > t0) t0 = r;
      } else {
        if (r < t0) {
          return null;
        }
        if (r < t1) t1 = r;
      }
    }
  }
  return [
    { x: a.x + dx * t0, y: a.y + dy * t0 },
    { x: a.x + dx * t1, y: a.y + dy * t1 },
  ];
}

/**
 * The line through `a` and `b`, prolonged past `a` (`before`) and/or past `b` (`after`) to the
 * edge of `rect`. Anchors never change: this is a drawing-time projection only. A zero-length line
 * is returned as it is (`extend_to_rect`).
 */
export function extendToRect(
  a: Point,
  b: Point,
  rect: Rect,
  before: boolean,
  after: boolean,
): readonly [Point, Point] {
  const delta = subPoints(b, a);
  const length = vecLength(delta);
  if (!allFinitePoints([a, b]) || length < 1e-3) {
    return [a, b];
  }
  let t0 = before ? Number.NEGATIVE_INFINITY : 0;
  let t1 = after ? Number.POSITIVE_INFINITY : 1;
  const checks: readonly (readonly [number, number])[] = [
    [-delta.x, a.x - rectLeft(rect)],
    [delta.x, rectRight(rect) - a.x],
    [-delta.y, a.y - rectTop(rect)],
    [delta.y, rectBottom(rect) - a.y],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) {
        return [a, b];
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
    return [a, b];
  }
  return [
    { x: a.x + delta.x * t0, y: a.y + delta.y * t0 },
    { x: a.x + delta.x * t1, y: a.y + delta.y * t1 },
  ];
}

// MARK: Simplification and smoothing

/**
 * The indices Ramer–Douglas–Peucker keeps, ascending, so a caller can keep its own data (the
 * stored anchors) for the surviving points rather than a projection round trip of them. Iterative,
 * so a very long stroke cannot overflow the stack (`simplify_indices`).
 */
export function simplifyIndices(points: readonly Point[], epsilon: number): number[] {
  const len = points.length;
  if (len < 3 || !Number.isFinite(epsilon) || epsilon <= 0) {
    const all: number[] = [];
    for (let i = 0; i < len; i += 1) {
      all.push(i);
    }
    return all;
  }
  const keep = new Uint8Array(len);
  keep[0] = 1;
  keep[len - 1] = 1;
  const stack: number[] = [0, len - 1];
  while (stack.length > 0) {
    const last = stack.pop();
    const first = stack.pop();
    if (first === undefined || last === undefined || last <= first + 1) {
      continue;
    }
    const pFirst = points[first];
    const pLast = points[last];
    if (pFirst === undefined || pLast === undefined) {
      continue;
    }
    let far = first;
    let farDistance = 0;
    for (let index = first + 1; index < last; index += 1) {
      const pt = points[index];
      if (pt === undefined) continue;
      const distance = distanceToSegmentXY(pt.x, pt.y, pFirst.x, pFirst.y, pLast.x, pLast.y);
      if (distance > farDistance) {
        far = index;
        farDistance = distance;
      }
    }
    if (farDistance > epsilon) {
      keep[far] = 1;
      stack.push(first, far, far, last);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < len; i += 1) {
    if (keep[i] === 1) {
      out.push(i);
    }
  }
  return out;
}

/** Ramer–Douglas–Peucker: the points kept within `epsilon` of the original, ends included (`simplify`). */
export function simplify(points: readonly Point[], epsilon: number): Point[] {
  const indices = simplifyIndices(points, epsilon);
  const out: Point[] = [];
  for (const index of indices) {
    const pt = points[index];
    if (pt !== undefined) {
      out.push(pt);
    }
  }
  return out;
}

/**
 * Chaikin corner cutting, `passes` times, ends kept. Skipped (the points returned as they are)
 * once the result would pass `limit` points (`smooth`).
 */
export function smooth(points: readonly Point[], passes: number, limit: number): Point[] {
  let current: Point[] = points.slice();
  for (let pass = 0; pass < passes; pass += 1) {
    if (current.length < 3 || current.length * 2 > limit) {
      break;
    }
    const first = current[0];
    const last = current[current.length - 1];
    if (first === undefined || last === undefined) {
      break;
    }
    const next: Point[] = [first];
    for (let i = 0; i < current.length - 1; i += 1) {
      const a = current[i];
      const b = current[i + 1];
      if (a === undefined || b === undefined) continue;
      next.push(lerpPoint(a, b, 0.25));
      next.push(lerpPoint(a, b, 0.75));
    }
    next.push(last);
    current = next;
  }
  return current;
}

// MARK: Polygon fill

/** A horizontal slice of a filled polygon: `[top-left, top-right, bottom-right, bottom-left]`. */
export type Trapezoid = readonly [Point, Point, Point, Point];

type ScanEdge = {
  readonly top: Point;
  readonly bottom: Point;
};

function edgeXAt(edge: ScanEdge, y: number): number {
  const height = edge.bottom.y - edge.top.y;
  if (height <= F32_EPSILON) {
    return edge.top.x;
  }
  return edge.top.x + (edge.bottom.x - edge.top.x) * ((y - edge.top.y) / height);
}

/**
 * The even-odd fill of a closed polygon as horizontal trapezoids. Exact for any polygon: concave,
 * self-intersecting or with a hole made by overlapping loops. A band is split where two edges
 * cross, so no trapezoid is bent. Empty for fewer than three finite points (`fill_even_odd`).
 */
export function fillEvenOdd(polygon: readonly Point[]): Trapezoid[] {
  const len = polygon.length;
  if (len < 3 || !allFinitePoints(polygon)) {
    return [];
  }
  const edges: ScanEdge[] = [];
  let previous = polygon[len - 1];
  if (previous === undefined) {
    return [];
  }
  for (let i = 0; i < len; i += 1) {
    const current = polygon[i];
    if (current === undefined) continue;
    if (Math.abs(current.y - previous.y) > F32_EPSILON) {
      if (previous.y < current.y) {
        edges.push({ top: previous, bottom: current });
      } else {
        edges.push({ top: current, bottom: previous });
      }
    }
    previous = current;
  }
  if (edges.length === 0) {
    return [];
  }

  const sortedY = polygon.map((pt) => pt.y).sort((a, b) => a - b);
  // Rust `Vec::dedup_by` compares each candidate with the last kept element.
  const ys: number[] = [];
  for (const y of sortedY) {
    const kept = ys[ys.length - 1];
    if (kept === undefined || Math.abs(y - kept) >= 1e-4) {
      ys.push(y);
    }
  }

  const out: Trapezoid[] = [];
  let splitsLeft = 20_000;
  const bands: [number, number][] = [];
  for (let i = ys.length - 2; i >= 0; i -= 1) {
    const y0 = ys[i];
    const y1 = ys[i + 1];
    if (y0 !== undefined && y1 !== undefined) {
      bands.push([y0, y1]);
    }
  }

  while (bands.length > 0) {
    const band = bands.pop();
    if (band === undefined) break;
    const [y0, y1] = band;
    if (y1 - y0 < 1e-4) {
      continue;
    }
    const ym = (y0 + y1) / 2;
    const active: [number, number, number][] = [];
    for (const edge of edges) {
      if (edge.top.y <= y0 + 1e-4 && edge.bottom.y >= y1 - 1e-4) {
        active.push([edgeXAt(edge, ym), edgeXAt(edge, y0), edgeXAt(edge, y1)]);
      }
    }
    active.sort((a, b) => a[0] - b[0]);

    // The first crossing is between neighbours: split the band there.
    let crossing: number | undefined;
    for (let i = 0; i < active.length - 1; i += 1) {
      const left = active[i];
      const right = active[i + 1];
      if (left === undefined || right === undefined) continue;
      const gap0 = right[1] - left[1];
      const gap1 = right[2] - left[2];
      if (gap0 * gap1 < 0) {
        crossing = y0 + (y1 - y0) * (gap0 / (gap0 - gap1));
        break;
      }
    }
    if (crossing !== undefined && splitsLeft > 0 && crossing > y0 + 1e-3 && crossing < y1 - 1e-3) {
      splitsLeft -= 1;
      bands.push([crossing, y1]);
      bands.push([y0, crossing]);
      continue;
    }
    for (let i = 0; i + 1 < active.length; i += 2) {
      const left = active[i];
      const right = active[i + 1];
      if (left === undefined || right === undefined) continue;
      out.push([
        { x: left[1], y: y0 },
        { x: right[1], y: y0 },
        { x: right[2], y: y1 },
        { x: left[2], y: y1 },
      ]);
    }
  }
  return out;
}

/** The total area of a set of horizontal trapezoids (`trapezoid_area`). */
export function trapezoidArea(trapezoids: readonly Trapezoid[]): number {
  let sum = 0;
  for (const t of trapezoids) {
    sum += ((t[1].x - t[0].x + (t[2].x - t[3].x)) / 2) * (t[3].y - t[0].y);
  }
  return sum;
}

/** One coloured vertex of a triangulated mesh. */
export type MeshVertex = {
  readonly pos: Point;
  readonly color: PackedColor;
};

/** A triangulated mesh of coloured vertices (`egui::Mesh` equivalent). */
export type Mesh = {
  readonly vertices: MeshVertex[];
  readonly indices: number[];
};

/**
 * A filled polygon as one mesh in one colour (no antialiasing: the outline is stroked over the
 * fill's edge) (`fill_mesh`).
 */
export function fillMesh(polygon: readonly Point[], color: PackedColor): Mesh {
  const vertices: MeshVertex[] = [];
  const indices: number[] = [];
  for (const trapezoid of fillEvenOdd(polygon)) {
    const base = vertices.length;
    for (const corner of trapezoid) {
      vertices.push({ pos: corner, color });
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { vertices, indices };
}

// MARK: Stroke masks

/**
 * The union of a thick round-capped stroke as a coverage map on the physical pixel grid
 * (`StrokeMask`). A translucent stroke is painted from this as one image so every pixel gets the
 * stroke's alpha at most once however the path crosses itself.
 */
export type StrokeMask = {
  /** Where the map's top-left pixel sits on screen, in points, on the pixel grid. */
  readonly origin: Point;
  /** Width and height in physical pixels: `[columns, rows]`. */
  readonly size: readonly [number, number];
  readonly pixelsPerPoint: number;
  /** One coverage byte per pixel, row by row: 255 inside the stroke, a ramp across its edge. */
  readonly coverage: Uint8Array;
};

/** The extent of `mask` on screen (`StrokeMask::rect`). */
export function strokeMaskRect(mask: StrokeMask): Rect {
  return {
    x: mask.origin.x,
    y: mask.origin.y,
    width: mask.size[0] / mask.pixelsPerPoint,
    height: mask.size[1] / mask.pixelsPerPoint,
  };
}

/** Coverage byte at physical pixel `(x, y)` (`StrokeMask::at`). */
export function strokeMaskAt(mask: StrokeMask, x: number, y: number): number {
  return mask.coverage[y * mask.size[0] + x] ?? 0;
}

/**
 * Rasterizes a stroke of `width` points through `points` at `pixelsPerPoint`. `null` for an
 * unusable path or width, or a stroke too big to hold as a map (`rasterize_stroke`).
 */
export function rasterizeStroke(
  points: readonly Point[],
  width: number,
  pixelsPerPoint: number,
): StrokeMask | null {
  if (
    points.length === 0 ||
    !Number.isFinite(width) ||
    width <= 0 ||
    !Number.isFinite(pixelsPerPoint) ||
    pixelsPerPoint <= 0 ||
    !allFinitePoints(points)
  ) {
    return null;
  }
  const ppp = pixelsPerPoint;
  const half = width / 2;
  const rawBounds = bounds(points);
  if (rawBounds === null) {
    return null;
  }
  const expanded = rectExpand(rawBounds, half + 1.5);
  const origin: Point = {
    x: Math.floor(rectLeft(expanded) * ppp) / ppp,
    y: Math.floor(rectTop(expanded) * ppp) / ppp,
  };
  const columns = Math.ceil((rectRight(expanded) - origin.x) * ppp) + 1;
  const rows = Math.ceil((rectBottom(expanded) - origin.y) * ppp) + 1;
  if (
    !Number.isSafeInteger(columns) ||
    !Number.isSafeInteger(rows) ||
    columns <= 0 ||
    rows <= 0 ||
    columns * rows > MAX_MASK_PIXELS
  ) {
    return null;
  }
  const coverage = new Uint8Array(columns * rows);
  const halfPx = half * ppp;
  let work = 0;
  const segCount = points.length === 1 ? 1 : points.length - 1;
  for (let s = 0; s < segCount; s += 1) {
    const a = points[s];
    const b = points.length === 1 ? points[0] : points[s + 1];
    if (a === undefined || b === undefined) continue;
    const minX = Math.min(a.x, b.x);
    const minY = Math.min(a.y, b.y);
    const maxX = Math.max(a.x, b.x);
    const maxY = Math.max(a.y, b.y);
    const x0 = Math.max(0, Math.floor((minX - half - 1 - origin.x) * ppp));
    const y0 = Math.max(0, Math.floor((minY - half - 1 - origin.y) * ppp));
    const x1 = Math.min(columns - 1, Math.ceil((maxX + half + 1 - origin.x) * ppp));
    const y1 = Math.min(rows - 1, Math.ceil((maxY + half + 1 - origin.y) * ppp));
    work += Math.max(0, x1 + 1 - x0) * Math.max(0, y1 + 1 - y0);
    if (work > MAX_MASK_WORK) {
      return null;
    }
    const ax = a.x;
    const ay = a.y;
    const bx = b.x;
    const by = b.y;
    const abx = bx - ax;
    const aby = by - ay;
    const lengthSq = abx * abx + aby * aby;
    const degenerate = lengthSq <= F32_EPSILON;
    for (let y = y0; y <= y1; y += 1) {
      const py = origin.y + (y + 0.5) / ppp;
      const rowOffset = y * columns;
      for (let x = x0; x <= x1; x += 1) {
        const px = origin.x + (x + 0.5) / ppp;
        let dist: number;
        if (degenerate) {
          dist = Math.hypot(px - ax, py - ay);
        } else {
          let t = ((px - ax) * abx + (py - ay) * aby) / lengthSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          dist = Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
        }
        const value = clamp(halfPx - dist * ppp + 0.5, 0, 1);
        if (value > 0) {
          const byte = roundHalfAway(value * 255);
          const idx = rowOffset + x;
          if (byte > (coverage[idx] ?? 0)) {
            coverage[idx] = byte;
          }
        }
      }
    }
  }
  return {
    origin,
    size: [columns, rows],
    pixelsPerPoint: ppp,
    coverage,
  };
}

// MARK: Strokes

/**
 * The triangles of a uniform-width stroke with round joins and caps, and the outline of the whole
 * shape (`StrokeGeometry`). The triangles of a non-self-crossing path never overlap, so a
 * translucent stroke has one alpha everywhere.
 */
export type StrokeGeometry = {
  readonly triangles: (readonly [Point, Point, Point])[];
  readonly outline: Point[];
};

function unitVec(vector: Vec2): Vec2 | null {
  const length = vecLength(vector);
  if (!Number.isFinite(length) || length <= 1e-4) {
    return null;
  }
  return { x: vector.x / length, y: vector.y / length };
}

function leftNormal(direction: Vec2): Vec2 {
  return { x: -direction.y, y: direction.x };
}

function arcPoints(center: Point, from: Vec2, to: Vec2, radius: number, out: Point[]): void {
  // The shorter way round from `from` to `to`, excluding both ends.
  const a0 = Math.atan2(from.y, from.x);
  const a1 = Math.atan2(to.y, to.x);
  let sweep = a1 - a0;
  while (sweep > PI) {
    sweep -= TAU;
  }
  while (sweep < -PI) {
    sweep += TAU;
  }
  const step = radius <= FLATNESS ? PI / 2 : 2 * Math.acos(clamp(1 - FLATNESS / radius, -1, 1));
  const n = Math.ceil(Math.abs(sweep) / Math.max(step, 0.05));
  for (let i = 1; i < n; i += 1) {
    const angle = a0 + (sweep * i) / n;
    out.push({
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
    });
  }
}

function capPoints(center: Point, fromNormal: Vec2, direction: Vec2, radius: number): Point[] {
  const a0 = Math.atan2(fromNormal.y, fromNormal.x);
  const cross = fromNormal.x * direction.y - fromNormal.y * direction.x;
  const sweep = cross > 0 ? PI : -PI;
  const step = radius <= FLATNESS ? PI / 2 : 2 * Math.acos(clamp(1 - FLATNESS / radius, -1, 1));
  const n = Math.max(2, Math.ceil(PI / Math.max(step, 0.05)));
  const out: Point[] = [];
  for (let i = 1; i < n; i += 1) {
    const angle = a0 + (sweep * i) / n;
    out.push({
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
    });
  }
  return out;
}

/**
 * Builds a stroke through `points` of the given `width`. A single point is a dot. Points closer
 * than a hundredth of a pixel to their predecessor are dropped (`stroke_geometry`).
 */
export function strokeGeometry(points: readonly Point[], width: number): StrokeGeometry | null {
  if (!Number.isFinite(width) || width <= 0 || !allFinitePoints(points)) {
    return null;
  }
  const half = width / 2;
  const path: Point[] = [];
  for (const pt of points) {
    const last = path[path.length - 1];
    if (last === undefined || pointDistance(last, pt) > 0.01) {
      path.push(pt);
    }
  }
  const n = path.length;
  if (n === 0) {
    return null;
  }
  const p0 = path[0];
  if (p0 === undefined) {
    return null;
  }
  if (n === 1) {
    // A dot: a regular polygon, fanned.
    const polygon = ellipsePolygon(p0, half, half);
    const triangles: (readonly [Point, Point, Point])[] = [];
    for (let i = 0; i < polygon.length; i += 1) {
      const a = polygon[i];
      const b = polygon[(i + 1) % polygon.length];
      if (a !== undefined && b !== undefined) {
        triangles.push([p0, a, b]);
      }
    }
    return { triangles, outline: polygon };
  }

  const directions: Vec2[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const a = path[i];
    const b = path[i + 1];
    if (a === undefined || b === undefined) continue;
    directions.push(unitVec(subPoints(b, a)) ?? { x: 1, y: 0 });
  }

  const zero: Point = { x: 0, y: 0 };
  const leftIn: Point[] = new Array<Point>(n).fill(zero);
  const leftOut: Point[] = new Array<Point>(n).fill(zero);
  const rightIn: Point[] = new Array<Point>(n).fill(zero);
  const rightOut: Point[] = new Array<Point>(n).fill(zero);
  const leftArc: Point[][] = Array.from({ length: n }, () => []);
  const rightArc: Point[][] = Array.from({ length: n }, () => []);

  const firstDir = directions[0] ?? { x: 1, y: 0 };
  const lastDir = directions[n - 2] ?? { x: 1, y: 0 };
  const firstNormal = leftNormal(firstDir);
  const lastNormal = leftNormal(lastDir);
  const pLast = path[n - 1] ?? p0;

  leftOut[0] = addPoints(p0, scaleVec(firstNormal, half));
  rightOut[0] = subPoints(p0, scaleVec(firstNormal, half));
  leftIn[n - 1] = addPoints(pLast, scaleVec(lastNormal, half));
  rightIn[n - 1] = subPoints(pLast, scaleVec(lastNormal, half));

  for (let i = 1; i < n - 1; i += 1) {
    const d0 = directions[i - 1];
    const d1 = directions[i];
    const pPrev = path[i - 1];
    const p = path[i];
    const pNext = path[i + 1];
    if (!d0 || !d1 || !pPrev || !p || !pNext) continue;
    const n0 = leftNormal(d0);
    const n1 = leftNormal(d1);
    const cross = d0.x * d1.y - d0.y * d1.x;
    if (Math.abs(cross) < 1e-5) {
      if (dotVec(d0, d1) > 0) {
        // Straight on.
        const li = addPoints(p, scaleVec(n0, half));
        const ri = subPoints(p, scaleVec(n0, half));
        leftIn[i] = li;
        leftOut[i] = li;
        rightIn[i] = ri;
        rightOut[i] = ri;
      } else {
        // Doubling back: the left side wraps the tip, the right collapses to the vertex.
        leftIn[i] = addPoints(p, scaleVec(n0, half));
        leftOut[i] = subPoints(p, scaleVec(n0, half));
        rightIn[i] = p;
        rightOut[i] = p;
        leftArc[i] = capPoints(p, n0, d0, half);
      }
      continue;
    }
    // The inner side meets at the miter point, held back from running past the shorter
    // neighbouring segment; the outer side is a round join.
    const denom = Math.max(1 + dotVec(n0, n1), 1e-3);
    let miter = scaleVec(addPoints(n0, n1), 1 / denom);
    const reach = Math.max(Math.min(pointDistance(pPrev, p), pointDistance(pNext, p)), half);
    const miterLen = vecLength(miter) * half;
    if (miterLen > reach) {
      miter = scaleVec(miter, reach / miterLen);
    }
    if (cross > 0) {
      // Turning towards the left normal: the left side is the inside.
      const li = addPoints(p, scaleVec(miter, half));
      leftIn[i] = li;
      leftOut[i] = li;
      rightIn[i] = subPoints(p, scaleVec(n0, half));
      rightOut[i] = subPoints(p, scaleVec(n1, half));
      const rArc = rightArc[i];
      if (rArc) {
        arcPoints(p, { x: -n0.x, y: -n0.y }, { x: -n1.x, y: -n1.y }, half, rArc);
      }
    } else {
      const ri = subPoints(p, scaleVec(miter, half));
      rightIn[i] = ri;
      rightOut[i] = ri;
      leftIn[i] = addPoints(p, scaleVec(n0, half));
      leftOut[i] = addPoints(p, scaleVec(n1, half));
      const lArc = leftArc[i];
      if (lArc) {
        arcPoints(p, n0, n1, half, lArc);
      }
    }
  }

  const triangles: (readonly [Point, Point, Point])[] = [];
  // Segment quads.
  for (let i = 0; i < n - 1; i += 1) {
    const l0 = leftOut[i];
    const r0 = rightOut[i];
    const l1 = leftIn[i + 1];
    const r1 = rightIn[i + 1];
    if (!l0 || !r0 || !l1 || !r1) continue;
    triangles.push([l0, r0, l1], [r0, r1, l1]);
  }
  // Join fans on the outside of each bend.
  for (let i = 1; i < n - 1; i += 1) {
    const center = path[i];
    const li = leftIn[i];
    const lo = leftOut[i];
    const ri = rightIn[i];
    const ro = rightOut[i];
    const la = leftArc[i];
    const ra = rightArc[i];
    if (!center || !li || !lo || !ri || !ro || !la || !ra) continue;
    const joins: readonly (readonly [readonly Point[], Point, Point])[] = [
      [la, li, lo],
      [ra, ri, ro],
    ];
    for (const [arc, from, to] of joins) {
      if (pointsEqual(from, to)) {
        continue;
      }
      const chain: Point[] = [from, ...arc, to];
      for (let j = 0; j < chain.length - 1; j += 1) {
        const a = chain[j];
        const b = chain[j + 1];
        if (a !== undefined && b !== undefined) {
          triangles.push([center, a, b]);
        }
      }
    }
  }
  // Round caps: the end runs left to right round the front, the start right to left round the back.
  const endCap = capPoints(pLast, lastNormal, lastDir, half);
  const startCap = capPoints(
    p0,
    { x: -firstNormal.x, y: -firstNormal.y },
    { x: -firstDir.x, y: -firstDir.y },
    half,
  );
  const liLast = leftIn[n - 1] ?? pLast;
  const riLast = rightIn[n - 1] ?? pLast;
  const roFirst = rightOut[0] ?? p0;
  const loFirst = leftOut[0] ?? p0;
  const caps: readonly (readonly [Point, readonly Point[], Point, Point])[] = [
    [pLast, endCap, liLast, riLast],
    [p0, startCap, roFirst, loFirst],
  ];
  for (const [center, cap, from, to] of caps) {
    const chain: Point[] = [from, ...cap, to];
    for (let j = 0; j < chain.length - 1; j += 1) {
      const a = chain[j];
      const b = chain[j + 1];
      if (a !== undefined && b !== undefined) {
        triangles.push([center, a, b]);
      }
    }
  }

  // The outline: down the left, round the end, back up the right, round the start.
  const outline: Point[] = [loFirst];
  for (let i = 1; i < n - 1; i += 1) {
    const li = leftIn[i];
    const lo = leftOut[i];
    const la = leftArc[i];
    if (!li || !lo || !la) continue;
    outline.push(li);
    for (const pt of la) {
      outline.push(pt);
    }
    if (!pointsEqual(lo, li)) {
      outline.push(lo);
    }
  }
  outline.push(liLast);
  for (const pt of endCap) {
    outline.push(pt);
  }
  outline.push(riLast);
  for (let i = n - 2; i >= 1; i -= 1) {
    const ri = rightIn[i];
    const ro = rightOut[i];
    const ra = rightArc[i];
    if (!ri || !ro || !ra) continue;
    outline.push(ro);
    for (let j = ra.length - 1; j >= 0; j -= 1) {
      const pt = ra[j];
      if (pt !== undefined) {
        outline.push(pt);
      }
    }
    if (!pointsEqual(ro, ri)) {
      outline.push(ri);
    }
  }
  outline.push(roFirst);
  for (const pt of startCap) {
    outline.push(pt);
  }

  return { triangles, outline };
}

/**
 * The stroke as one antialiased mesh: opaque inside, fading to nothing over `feather` pixels
 * outside its outline. `null` when the path or width is unusable (`stroke_mesh`).
 */
export function strokeMesh(
  points: readonly Point[],
  width: number,
  color: PackedColor,
  feather: number,
): Mesh | null {
  const geometry = strokeGeometry(points, width);
  if (geometry === null) {
    return null;
  }
  const vertices: MeshVertex[] = [];
  const indices: number[] = [];
  for (const triangle of geometry.triangles) {
    const base = vertices.length;
    vertices.push(
      { pos: triangle[0], color },
      { pos: triangle[1], color },
      { pos: triangle[2], color },
    );
    indices.push(base, base + 1, base + 2);
  }
  if (feather > 0 && geometry.outline.length >= 3) {
    const { outline } = geometry;
    const clockwise = signedArea2(outline) > 0;
    const count = outline.length;
    const outward: Vec2[] = [];
    for (let i = 0; i < count; i += 1) {
      const previous = outline[(i + count - 1) % count];
      const next = outline[(i + 1) % count];
      if (!previous || !next) continue;
      const tangent = unitVec(subPoints(next, previous)) ?? { x: 1, y: 0 };
      // On screen (y down) a clockwise loop's outside is to the tangent's left.
      const normal = leftNormal(tangent);
      outward.push(clockwise ? normal : { x: -normal.x, y: -normal.y });
    }
    const base = vertices.length;
    for (let i = 0; i < count; i += 1) {
      const pt = outline[i];
      const normal = outward[i];
      if (!pt || !normal) continue;
      vertices.push(
        { pos: pt, color },
        { pos: addPoints(pt, scaleVec(normal, feather)), color: TRANSPARENT },
      );
    }
    for (let i = 0; i < count; i += 1) {
      const j = (i + 1) % count;
      const a = base + 2 * i;
      const b = base + 2 * j;
      indices.push(a, a + 1, b + 1, a, b + 1, b);
    }
  }
  return { vertices, indices };
}
