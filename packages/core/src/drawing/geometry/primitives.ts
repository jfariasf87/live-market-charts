// Screen-space 2D primitives matching `@md/chart/api`'s `Point` and `Rect` shapes so drawing tools
// pass `ctx.plot` and projected points straight into `@md/core/drawing/geometry` without adapters.

/** A 2D point in logical screen pixels (matches `@md/chart/api`'s `Point`). */
export type Point = { readonly x: number; readonly y: number };

/** A 2D vector in logical screen pixels. */
export type Vec2 = Point;

/**
 * A rectangle in logical screen pixels: top-left corner and size (matches `@md/chart/api`'s `Rect`).
 */
export type Rect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/** Constructs a screen-space point or vector. */
export function point(x: number, y: number): Point {
  return { x, y };
}

/** Exact coordinate equality (`Pos2 == Pos2`). */
export function pointsEqual(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

/** Vector addition `a + b`. */
export function addPoints(a: Point, b: Vec2): Point {
  return { x: a.x + b.x, y: a.y + b.y };
}

/** Vector difference `a - b`. */
export function subPoints(a: Point, b: Point): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

/** Scalar multiplication `v * s`. */
export function scaleVec(v: Vec2, s: number): Vec2 {
  return { x: v.x * s, y: v.y * s };
}

/** Dot product `a · b`. */
export function dotVec(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

/** Squared Euclidean length of `v`. */
export function vecLengthSq(v: Vec2): number {
  return v.x * v.x + v.y * v.y;
}

/** Euclidean length of `v`. */
export function vecLength(v: Vec2): number {
  return Math.hypot(v.x, v.y);
}

/** Euclidean distance between `a` and `b`. */
export function pointDistance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Linear interpolation `a + (b - a) * t`. */
export function lerpPoint(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Unit vector in the direction of `v`, or `{ x: 0, y: 0 }` for a zero-length vector. */
export function normalizeVec(v: Vec2): Vec2 {
  const length = Math.hypot(v.x, v.y);
  if (length <= 0 || !Number.isFinite(length)) {
    return { x: 0, y: 0 };
  }
  return { x: v.x / length, y: v.y / length };
}

/** Builds a `Rect` from its top-left (`min`) and bottom-right (`max`) corners. */
export function rectFromMinMax(min: Point, max: Point): Rect {
  return { x: min.x, y: min.y, width: max.x - min.x, height: max.y - min.y };
}

/** Builds the smallest `Rect` containing both `a` and `b`. */
export function rectFromTwoPoints(a: Point, b: Point): Rect {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x, b.x);
  const maxY = Math.max(a.y, b.y);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function rectLeft(rect: Rect): number {
  return rect.x;
}

export function rectRight(rect: Rect): number {
  return rect.x + rect.width;
}

export function rectTop(rect: Rect): number {
  return rect.y;
}

export function rectBottom(rect: Rect): number {
  return rect.y + rect.height;
}

export function rectCenter(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** Expands `rect` outward on every side by `delta`. */
export function rectExpand(rect: Rect, delta: number): Rect {
  return {
    x: rect.x - delta,
    y: rect.y - delta,
    width: rect.width + 2 * delta,
    height: rect.height + 2 * delta,
  };
}

/** Shifts `rect` by `delta`. */
export function rectTranslate(rect: Rect, delta: Vec2): Rect {
  return { x: rect.x + delta.x, y: rect.y + delta.y, width: rect.width, height: rect.height };
}

/** Smallest `Rect` covering both `a` and `b`. */
export function rectUnion(a: Rect, b: Rect): Rect {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Whether `a` and `b` overlap (touching edges count). */
export function rectIntersects(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
  );
}

/** Whether `p` lies inside or on the boundary of `rect`. */
export function rectContains(rect: Rect, p: Point): boolean {
  return (
    p.x >= rect.x && p.x <= rect.x + rect.width && p.y >= rect.y && p.y <= rect.y + rect.height
  );
}

/** Whether `inner` lies wholly inside `outer` (touching edges count). */
export function rectContainsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y >= outer.y &&
    inner.y + inner.height <= outer.y + outer.height
  );
}
