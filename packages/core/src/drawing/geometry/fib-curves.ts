// Ported from DegenView src/ui/drawing/geometry/fib/mod.rs (GPL-3.0-only).
// Pure screen-space geometry for Fibonacci and Gann curves: adaptive visibility-culled curve
// sampling, ellipses, arcs, discs, annuli, the golden spiral and fan bands.
import { clamp } from '../../chart/canvas/numbers.ts';
import { isFinitePoint } from './core.ts';
import { clipPolygon, reach } from './line.ts';
import {
  addPoints,
  dotVec,
  lerpPoint,
  normalizeVec,
  type Point,
  pointDistance,
  pointsEqual,
  type Rect,
  rectExpand,
  rectFromTwoPoints,
  rectIntersects,
  rectUnion,
  scaleVec,
  type Vec2,
} from './primitives.ts';

const PI = Math.PI;
const TAU = Math.PI * 2;
const FRAC_PI_2 = Math.PI / 2;

/** How far (px) a flattened Fibonacci curve may stray from the true curve (`TOLERANCE`). */
export const FIB_CURVE_TOLERANCE = 0.25;
/** The most points one sampled curve makes (`MAX_POINTS` in `fib/mod.rs`). */
export const MAX_CURVE_POINTS = 6_000;
/** How deep a stretch of a curve is split. */
const MAX_DEPTH = 24;
/** The most pieces a curve starts out as. */
const MAX_INITIAL = 512;
/** A curve whose size is beyond this (px) is not drawn: off the end of the world. */
const MAX_SIZE = 5.0e6;

/** The golden ratio (`PHI`), the growth of the Fibonacci spiral every quarter turn. */
export const PHI = (1 + Math.sqrt(5)) / 2;

/**
 * The curve `pointAt` over `range = [from, to]`, as the polylines of it that can be seen in
 * `rect`, each flattened to within `FIB_CURVE_TOLERANCE`. `initial` is how many pieces the range
 * starts out as; `keepHidden` keeps stretches outside `rect` as coarse segments, for polygons
 * clipped afterwards (`sample`).
 */
export function sampleCurve(
  pointAt: (t: number) => Point,
  range: readonly [number, number],
  initialIn: number,
  rect: Rect,
  keepHidden: boolean,
): Point[][] {
  const [from, to] = range;
  const initial = Math.trunc(clamp(initialIn, 8, MAX_INITIAL));
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) {
    return [];
  }
  const runs: Point[][] = [];
  let budget = MAX_CURVE_POINTS;

  const pushSegment = (a: Point, b: Point): void => {
    const lastRun = runs[runs.length - 1];
    const lastPoint = lastRun?.[lastRun.length - 1];
    if (lastRun !== undefined && lastPoint !== undefined && pointsEqual(lastPoint, a)) {
      lastRun.push(b);
    } else {
      runs.push([a, b]);
    }
    if (budget > 0) {
      budget -= 1;
    }
  };

  const refine = (ta: number, tb: number, pa: Point, pb: Point, depth: number): void => {
    const middle = (ta + tb) / 2;
    const pm = pointAt(middle);
    if (!isFinitePoint(pm)) {
      return;
    }
    const chord = lerpPoint(pa, pb, 0.5);
    const sagitta = pointDistance(pm, chord);
    // Where the stretch of curve can be: its chord and middle, plus a margin for bow.
    const region = rectExpand(
      rectUnion(rectFromTwoPoints(pa, pb), rectFromTwoPoints(pm, pm)),
      2 * sagitta + FIB_CURVE_TOLERANCE,
    );
    const visible = rectIntersects(region, rect);
    if (!visible && !keepHidden) {
      return;
    }
    if (visible && sagitta > FIB_CURVE_TOLERANCE && depth < MAX_DEPTH && budget > 2) {
      refine(ta, middle, pa, pm, depth + 1);
      refine(middle, tb, pm, pb, depth + 1);
    } else {
      pushSegment(pa, pb);
    }
  };

  const step = (to - from) / initial;
  let beforeT = from;
  let beforeP = pointAt(from);
  for (let index = 1; index <= initial; index += 1) {
    const t = index === initial ? to : from + step * index;
    const hereP = pointAt(t);
    if (isFinitePoint(beforeP) && isFinitePoint(hereP)) {
      refine(beforeT, t, beforeP, hereP, 0);
    }
    beforeT = t;
    beforeP = hereP;
  }
  return runs;
}

// MARK: Ellipses

function onEllipse(center: Point, rx: number, ry: number, t: number): Point {
  return {
    x: center.x + rx * Math.cos(t),
    y: center.y + ry * Math.sin(t),
  };
}

function initialPieces(rx: number, ry: number): number {
  const size = Math.max(rx, ry);
  return Math.trunc(Math.min(64 + Math.sqrt(size) * 2, MAX_INITIAL));
}

function validEllipse(center: Point, rx: number, ry: number): boolean {
  return (
    isFinitePoint(center) &&
    Number.isFinite(rx) &&
    Number.isFinite(ry) &&
    rx >= 0 &&
    ry >= 0 &&
    Math.max(rx, ry) <= MAX_SIZE
  );
}

/**
 * The ellipse about `center` with radii `rx`, `ry`, as the polylines of it inside `rect`. `null`
 * when off the end of the world (`ellipse`).
 */
export function sampleEllipse(center: Point, rx: number, ry: number, rect: Rect): Point[][] | null {
  return sampleArc(center, rx, ry, [0, TAU], rect);
}

/**
 * The part of the ellipse about `center` between angles `range`, as the polylines of it inside
 * `rect` (`arc`).
 */
export function sampleArc(
  center: Point,
  rx: number,
  ry: number,
  range: readonly [number, number],
  rect: Rect,
): Point[][] | null {
  if (!validEllipse(center, rx, ry)) {
    return null;
  }
  return sampleCurve(
    (t) => onEllipse(center, rx, ry, t),
    range,
    initialPieces(rx, ry),
    rectExpand(rect, 1),
    false,
  );
}

/**
 * The convex polygon of the part of the ellipse's disc between `range` (a whole disc when it spans
 * a turn), joined to `apex` when given, cut to `rect`. Empty when it misses `rect` (`disc`).
 */
export function sampleDisc(
  center: Point,
  rx: number,
  ry: number,
  range: readonly [number, number],
  apex: Point | null,
  rect: Rect,
): Point[] {
  if (!validEllipse(center, rx, ry)) {
    return [];
  }
  const runs = sampleCurve(
    (t) => onEllipse(center, rx, ry, t),
    range,
    initialPieces(rx, ry),
    rectExpand(rect, 1),
    true,
  );
  const polygon: Point[] = [];
  for (const run of runs) {
    for (const pt of run) {
      const last = polygon[polygon.length - 1];
      if (last === undefined || !pointsEqual(last, pt)) {
        polygon.push(pt);
      }
    }
  }
  if (apex !== null) {
    polygon.push(apex);
  }
  return clipPolygon(polygon, rect);
}

/**
 * The region between two nested convex loops as one polygon for even-odd fill: the outer loop, a
 * bridge to the inner one, the inner loop and the bridge back. Just the outer loop when the inner
 * one has fewer than 3 points (`annulus`).
 */
export function annulus(outer: readonly Point[], inner: readonly Point[]): Point[] {
  if (outer.length < 3) {
    return [];
  }
  const firstOuter = outer[0];
  if (firstOuter === undefined) {
    return [];
  }
  const polygon: Point[] = outer.slice();
  const firstInner = inner[0];
  if (inner.length >= 3 && firstInner !== undefined) {
    polygon.push(firstOuter);
    for (const pt of inner) {
      polygon.push(pt);
    }
    polygon.push(firstInner);
  }
  return polygon;
}

// MARK: Spiral

/**
 * The golden spiral about `center` through the point at distance `radius` and angle `theta` (a
 * quarter turn grows it by `PHI`), as the polylines of it inside `rect`. `clockwise` is the way it
 * winds outward on screen (`golden_spiral`).
 */
export function goldenSpiral(
  center: Point,
  radius: number,
  theta: number,
  clockwise: boolean,
  rect: Rect,
): Point[][] | null {
  if (!isFinitePoint(center) || !(Number.isFinite(radius) && radius > 1e-3 && radius <= MAX_SIZE)) {
    return null;
  }
  const r0 = radius;
  const maxReach = Math.max(reach(center, rect), r0) * 2;
  const lnPhi = Math.log(PHI);
  // The angle at which the radius is `r`: a quarter turn per factor of PHI.
  const turns = (r: number): number => (FRAC_PI_2 * Math.log(r / r0)) / lnPhi;
  const inward = turns(FIB_CURVE_TOLERANCE);
  const outward = turns(maxReach);
  const dir = clockwise ? 1 : -1;
  const pointAt = (angle: number): Point => {
    const r = r0 * PHI ** (angle / FRAC_PI_2);
    const t = theta + dir * angle;
    return {
      x: center.x + r * Math.cos(t),
      y: center.y + r * Math.sin(t),
    };
  };
  // Cut so that no piece turns more than a sixth of a turn.
  const pieces = Math.trunc(clamp(Math.ceil((outward - inward) / (PI / 6)), 16, MAX_INITIAL));
  return sampleCurve(pointAt, [inward, outward], pieces, rectExpand(rect, 1), false);
}

// MARK: Fans

/**
 * The polygon of the wedge from `origin` between unit directions `a` and `b` (less than a half
 * turn apart), long enough to cover `rect`, cut to it (`fan_band`).
 */
export function fanBand(origin: Point, a: Vec2, b: Vec2, rect: Rect): Point[] {
  const maxReach = reach(origin, rect) * 2 + 1;
  const middle = normalizeVec(addPoints(a, b));
  // The wedge's far edge is a chord; a bisector point past it keeps a wide wedge covering `rect`.
  const halfCos = Math.max(dotVec(a, middle), 0.2);
  return clipPolygon(
    [
      origin,
      addPoints(origin, scaleVec(a, maxReach)),
      addPoints(origin, scaleVec(middle, maxReach / halfCos)),
      addPoints(origin, scaleVec(b, maxReach)),
    ],
    rect,
  );
}

/** A unit vector at `angle` radians (clockwise on screen from the right) (`direction`). */
export function direction(angle: number): Vec2 {
  return { x: Math.cos(angle), y: Math.sin(angle) };
}

/**
 * The signed angle (radians, in `(-π, π]`) from direction `from` to direction `to`: positive is
 * clockwise on screen (`sweep`).
 */
export function sweep(from: number, to: number): number {
  let delta = (to - from) % TAU;
  if (delta > PI) {
    delta -= TAU;
  } else if (delta <= -PI) {
    delta += TAU;
  }
  return delta;
}
