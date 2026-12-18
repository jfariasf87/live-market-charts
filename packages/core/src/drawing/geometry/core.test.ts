// Ported from DegenView src/ui/drawing/geometry/tests.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { packRgba } from '../style/index.ts';
import {
  allFinitePoints,
  arcThrough,
  arrowhead,
  arrowMark,
  arrowMarker,
  bounds,
  clipSegment,
  constrainedCorner,
  cubicPoint,
  distanceToPolyline,
  distanceToSegment,
  dotVec,
  ellipsePolygon,
  extendToRect,
  FLATNESS,
  fillEvenOdd,
  fillMesh,
  flattenArc,
  flattenCubic,
  flattenQuad,
  isFinitePoint,
  MARK_GAP,
  MARK_HEAD_HEIGHT,
  MARK_HEAD_WIDTH,
  MARK_STEM_HEIGHT,
  MAX_CURVE_SEGMENTS,
  type Point,
  point,
  pointDistance,
  pointsEqual,
  polygonContains,
  quadPoint,
  type Rect,
  rasterizeStroke,
  rectBottom,
  rectContains,
  rectExpand,
  rectFromMinMax,
  rectLeft,
  rectRight,
  rectTop,
  rotatedRect,
  signedArea2,
  simplify,
  smooth,
  snapAngle,
  strokeGeometry,
  strokeMaskAt,
  strokeMaskRect,
  strokeMesh,
  subPoints,
  trapezoidArea,
  vecLength,
} from './index.ts';

const PI = Math.PI;
const TAU = Math.PI * 2;
const TRANSPARENT = 0x0000_0000;

function p(x: number, y: number): Point {
  return point(x, y);
}

function close(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance;
}

/** The signed perpendicular offset a rotated rectangle's third point implies. */
function rotatedRectOffset(a: Point, b: Point, width: Point): number {
  const edge = subPoints(b, a);
  const length = vecLength(edge);
  if (length < 1e-3) {
    return 0;
  }
  const dx = edge.x / length;
  const dy = edge.y / length;
  return dotVec(subPoints(width, a), { x: -dy, y: dx });
}

/** How many of the triangles cover each sample point, over a grid. */
function coverage(
  triangles: readonly (readonly [Point, Point, Point])[],
  area: Rect,
  step: number,
): number[] {
  const counts: number[] = [];
  for (let y = rectTop(area) + 0.123; y < rectBottom(area); y += step) {
    for (let x = rectLeft(area) + 0.071; x < rectRight(area); x += step) {
      const pt = p(x, y);
      let count = 0;
      for (const triangle of triangles) {
        if (polygonContains(triangle, pt)) {
          count += 1;
        }
      }
      counts.push(count);
    }
  }
  return counts;
}

function triangleArea(triangles: readonly (readonly [Point, Point, Point])[]): number {
  let sum = 0;
  for (const t of triangles) {
    sum += Math.abs(signedArea2(t)) / 2;
  }
  return sum;
}

describe('drawing/geometry core (DegenView ui/drawing/geometry/tests.rs)', () => {
  it('distances_to_segments_and_polylines', () => {
    const a = p(0, 0);
    const b = p(10, 0);
    expect(distanceToSegment(p(5, 3), a, b)).toBe(3);
    expect(distanceToSegment(p(-4, 3), a, b)).toBe(5);
    // A zero-length segment is a point.
    expect(distanceToSegment(p(3, 4), a, a)).toBe(5);
    const square = [p(0, 0), p(10, 0), p(10, 10), p(0, 10)];
    expect(distanceToPolyline(p(0, 5), square, true)).toBe(0);
    expect(distanceToPolyline(p(0, 5), square, false)).toBe(5);
    expect(distanceToPolyline(p(1, 1), [], false)).toBe(Number.POSITIVE_INFINITY);
    expect(distanceToPolyline(p(3, 4), [a], false)).toBe(5);
  });

  it('bounds_cover_every_point', () => {
    expect(bounds([])).toBeNull();
    const rect = bounds([p(3, -1), p(-2, 8), p(5, 4)]);
    expect(rect).not.toBeNull();
    if (!rect) return;
    expect(p(rectLeft(rect), rectTop(rect))).toEqual(p(-2, -1));
    expect(p(rectRight(rect), rectBottom(rect))).toEqual(p(5, 8));
  });

  it('bezier_endpoints_are_exact_and_midpoints_match_the_formula', () => {
    const p0 = p(0, 0);
    const p1 = p(50, 100);
    const p2 = p(100, 0);
    expect(quadPoint(p0, p1, p2, 0)).toEqual(p0);
    expect(quadPoint(p0, p1, p2, 1)).toEqual(p2);
    expect(quadPoint(p0, p1, p2, 0.5)).toEqual(p(50, 50));
    const c1 = p(0, 100);
    const c2 = p(100, 100);
    const cubic = cubicPoint(p0, c1, c2, p2, 0.5);
    expect(close(cubic.x, 50, 1e-4) && close(cubic.y, 75, 1e-4)).toBe(true);
  });

  it('flattened_curves_stay_within_the_flatness_of_the_true_curve', () => {
    const p0 = p(0, 0);
    const p1 = p(300, 600);
    const p2 = p(600, 0);
    const quadLine = flattenQuad(p0, p1, p2);
    expect(quadLine[0]).toEqual(p0);
    expect(quadLine[quadLine.length - 1]).toEqual(p2);
    for (let i = 0; i <= 200; i += 1) {
      const onCurve = quadPoint(p0, p1, p2, i / 200);
      const dist = distanceToPolyline(onCurve, quadLine, false);
      expect(dist).toBeLessThanOrEqual(FLATNESS + 0.01);
    }
    const c1 = p(0, 500);
    const c2 = p(600, -500);
    const cubicLine = flattenCubic(p0, c1, c2, p2);
    for (let i = 0; i <= 200; i += 1) {
      const onCurve = cubicPoint(p0, c1, c2, p2, i / 200);
      expect(distanceToPolyline(onCurve, cubicLine, false)).toBeLessThanOrEqual(FLATNESS + 0.01);
    }
  });

  it('a_flat_curve_needs_few_segments_and_a_huge_one_is_capped', () => {
    const flat = flattenQuad(p(0, 0), p(5, 0), p(10, 0));
    expect(flat.length).toBeLessThanOrEqual(4);
    const huge = flattenCubic(p(0, 0), p(1e6, 1e6), p(-1e6, 1e6), p(10, 0));
    expect(huge.length).toBeLessThanOrEqual(MAX_CURVE_SEGMENTS + 1);
  });

  it('curves_with_bad_numbers_degrade_to_their_chord', () => {
    const bad = p(Number.NaN, 0);
    expect(flattenQuad(p(0, 0), bad, p(1, 1))).toHaveLength(2);
    expect(flattenCubic(p(0, 0), bad, bad, p(1, 1))).toHaveLength(2);
    expect(arcThrough(bad, p(1, 1), p(2, 0))).toBeNull();
  });

  it('an_arc_passes_through_its_three_points', () => {
    const start = p(0, 0);
    const end = p(100, 0);
    const through = p(50, -30);
    const arc = arcThrough(start, end, through);
    expect(arc).not.toBeNull();
    if (!arc) return;
    for (const pt of [start, end, through]) {
      expect(close(pointDistance(arc.center, pt), arc.radius, 0.01)).toBe(true);
    }
    const polyline = flattenArc(arc);
    const first = polyline[0];
    const last = polyline[polyline.length - 1];
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    if (!first || !last) return;
    expect(pointDistance(first, start)).toBeLessThan(0.01);
    expect(pointDistance(last, end)).toBeLessThan(0.01);
    // The bulge passes the third point, on its own side of the chord.
    expect(distanceToPolyline(through, polyline, false)).toBeLessThan(FLATNESS + 0.01);
    expect(polyline.every((pt) => pt.y <= 0.01)).toBe(true);
  });

  it('an_arc_flips_with_the_side_of_the_third_point', () => {
    const start = p(0, 0);
    const end = p(100, 0);
    const upArc = arcThrough(start, end, p(50, -30));
    const downArc = arcThrough(start, end, p(50, 30));
    expect(upArc).not.toBeNull();
    expect(downArc).not.toBeNull();
    if (!upArc || !downArc) return;
    const up = flattenArc(upArc);
    const down = flattenArc(downArc);
    expect(up.every((pt) => pt.y <= 0.01)).toBe(true);
    expect(down.every((pt) => pt.y >= -0.01)).toBe(true);
  });

  it('an_arc_can_be_more_than_a_half_circle', () => {
    // The third point far beyond the chord: the long way round.
    const arc = arcThrough(p(0, 0), p(100, 0), p(50, -200));
    expect(arc).not.toBeNull();
    if (!arc) return;
    expect(Math.abs(arc.sweep)).toBeGreaterThan(PI);
    const polyline = flattenArc(arc);
    expect(distanceToPolyline(p(50, -200), polyline, false)).toBeLessThan(0.5);
  });

  it('collinear_coincident_and_enormous_arcs_are_refused', () => {
    expect(arcThrough(p(0, 0), p(100, 0), p(50, 0))).toBeNull();
    expect(arcThrough(p(0, 0), p(100, 0), p(50, 1e-5))).toBeNull();
    expect(arcThrough(p(5, 5), p(5, 5), p(5, 5))).toBeNull();
    expect(arcThrough(p(0, 0), p(1, 0), p(0.5, 1e-9))).toBeNull();
    // Nearly straight but real: a very large, still finite circle.
    const nearly = arcThrough(p(0, 0), p(1000, 0), p(500, -2));
    if (nearly !== null) {
      expect(Number.isFinite(nearly.radius)).toBe(true);
      expect(flattenArc(nearly).length).toBeLessThanOrEqual(MAX_CURVE_SEGMENTS * 2 + 1);
    }
  });

  it('an_ellipse_polygon_is_round_enough_and_a_circle_when_the_radii_match', () => {
    const polygon = ellipsePolygon(p(100, 50), 80, 30);
    for (const pt of polygon) {
      const normalized = ((pt.x - 100) / 80) ** 2 + ((pt.y - 50) / 30) ** 2;
      expect(close(normalized, 1, 1e-4)).toBe(true);
    }
    const area = Math.abs(signedArea2(polygon)) / 2;
    expect(close(area, PI * 80 * 30, PI * 80 * 30 * 0.01)).toBe(true);
    const circle = ellipsePolygon(p(0, 0), 40, 40);
    expect(circle.every((pt) => close(vecLength(pt), 40, 1e-3))).toBe(true);
    expect(ellipsePolygon(p(Number.NaN, 0), 1, 1)).toEqual([]);
    expect(ellipsePolygon(p(0, 0), Number.POSITIVE_INFINITY, 1)).toEqual([]);
    // A tiny one is still a valid polygon.
    expect(ellipsePolygon(p(0, 0), 0, 0).length).toBeGreaterThanOrEqual(12);
  });

  it('a_rotated_rectangle_has_right_angles_and_the_requested_width', () => {
    const a = p(10, 10);
    const b = p(110, 70);
    const corners = rotatedRect(a, b, p(40, 120));
    expect(corners).not.toBeNull();
    if (!corners) return;
    expect([corners[0], corners[1]]).toEqual([a, b]);
    const edge = (i: number): Point => {
      const c0 = corners[i];
      const c1 = corners[(i + 1) % 4];
      if (!c0 || !c1) return p(0, 0);
      return subPoints(c1, c0);
    };
    for (let i = 0; i < 4; i += 1) {
      expect(Math.abs(dotVec(edge(i), edge((i + 1) % 4)))).toBeLessThan(1e-2);
    }
    // Opposite edges are equal, so the fourth corner is derived, not free.
    expect(close(vecLength(edge(0)), vecLength(edge(2)), 1e-3)).toBe(true);
    expect(close(vecLength(edge(1)), vecLength(edge(3)), 1e-3)).toBe(true);
    const offset = rotatedRectOffset(a, b, p(40, 120));
    expect(close(vecLength(edge(1)), Math.abs(offset), 1e-2)).toBe(true);
    // The third point on the other side flips the rectangle.
    const flipped = rotatedRect(a, b, p(80, -50));
    expect(flipped).not.toBeNull();
    if (!flipped) return;
    expect(rotatedRectOffset(a, b, p(80, -50)) * offset).toBeLessThan(0);
    expect(pointsEqual(flipped[2], corners[2])).toBe(false);
  });

  it('rotated_rectangle_degenerates_safely', () => {
    expect(rotatedRect(p(5, 5), p(5, 5), p(9, 9))).toBeNull();
    expect(rotatedRect(p(0, 0), p(1e-5, 0), p(9, 9))).toBeNull();
    expect(rotatedRect(p(0, 0), p(10, Number.NaN), p(9, 9))).toBeNull();
    // The width point on the edge's own line: a flat rectangle with no area.
    const flat = rotatedRect(p(0, 0), p(10, 0), p(5, 0));
    expect(flat).not.toBeNull();
    if (!flat) return;
    expect(Math.abs(signedArea2(flat))).toBeLessThan(1e-4);
    expect(rotatedRectOffset(p(1, 1), p(1, 1), p(9, 9))).toBe(0);
  });

  it('shift_constraints_make_squares_and_forty_five_degree_lines', () => {
    const anchor = p(10, 10);
    const square = constrainedCorner(anchor, p(60, -20), true);
    expect(square).toEqual(p(60, -40));
    expect(constrainedCorner(anchor, p(60, -20), false)).toEqual(p(60, -20));
    const snapped = snapAngle(anchor, p(100, 18));
    expect(close(snapped.y, 10, 1e-3)).toBe(true);
    expect(close(pointDistance(anchor, snapped), pointDistance(anchor, p(100, 18)), 1e-3)).toBe(
      true,
    );
    const diagonal = snapAngle(anchor, p(60, 70));
    expect(close(diagonal.x - 10, diagonal.y - 10, 1e-2)).toBe(true);
    expect(snapAngle(anchor, anchor)).toEqual(anchor);
  });

  it('an_arrowhead_points_the_way_the_line_runs', () => {
    const head = arrowhead(p(0, 0), p(100, 0), 12, 5);
    expect(head).not.toBeNull();
    if (!head) return;
    expect(head[0]).toEqual(p(100, 0));
    expect(close(head[1].x, 88, 1e-4) && close(head[2].x, 88, 1e-4)).toBe(true);
    expect(close(head[1].y, -head[2].y, 1e-4)).toBe(true);
    const diagonal = arrowhead(p(0, 0), p(30, 40), 10, 4);
    expect(diagonal).not.toBeNull();
    if (!diagonal) return;
    // The base midpoint lies back along the line.
    const base = p((diagonal[1].x + diagonal[2].x) / 2, (diagonal[1].y + diagonal[2].y) / 2);
    expect(close(vecLength(base), 50 - 10, 1e-3)).toBe(true);
    expect(arrowhead(p(5, 5), p(5, 5), 10, 4)).toBeNull();
    expect(arrowhead(p(0, 0), p(Number.NaN, 0), 10, 4)).toBeNull();
  });

  it('an_arrow_marker_is_a_tapered_shaft_and_a_head', () => {
    const polygon = arrowMarker(p(0, 0), p(200, 0), 4);
    expect(polygon).not.toBeNull();
    if (!polygon) return;
    expect(polygon).toHaveLength(7);
    expect(polygon[3]).toEqual(p(200, 0));
    const p0 = polygon[0];
    const p1 = polygon[1];
    const p2 = polygon[2];
    const p6 = polygon[6];
    expect(p0 && p1 && p2 && p6).toBeTruthy();
    if (!p0 || !p1 || !p2 || !p6) return;
    // Symmetric about the axis, wider at the head than at the tail.
    expect(close(p0.y, -p6.y, 1e-4)).toBe(true);
    expect(Math.abs(p2.y)).toBeGreaterThan(Math.abs(p1.y));
    expect(Math.abs(p1.y)).toBeGreaterThan(Math.abs(p0.y));
    // A short marker keeps its head inside its length.
    const short = arrowMarker(p(0, 0), p(10, 0), 4);
    expect(short).not.toBeNull();
    if (!short) return;
    expect(short.every((pt) => pt.x >= -0.01 && pt.x <= 10.01)).toBe(true);
    expect(arrowMarker(p(0, 0), p(0.2, 0), 4)).toBeNull();
  });

  it('arrow_marks_keep_a_fixed_size_and_point_at_the_anchor', () => {
    const up = arrowMark(p(100, 100), true);
    const down = arrowMark(p(100, 100), false);
    const up0 = up[0];
    const up1 = up[1];
    const down0 = down[0];
    expect(up0 && up1 && down0).toBeTruthy();
    if (!up0 || !up1 || !down0) return;
    expect(up0).toEqual(p(100, 100 + MARK_GAP));
    expect(down0).toEqual(p(100, 100 - MARK_GAP));
    // The up arrow lies below the anchor, the down arrow above.
    expect(up.every((pt) => pt.y >= 100)).toBe(true);
    expect(down.every((pt) => pt.y <= 100)).toBe(true);
    const maxY = Math.max(...up.map((pt) => pt.y));
    const height = maxY - up0.y;
    expect(close(height, MARK_HEAD_HEIGHT + MARK_STEM_HEIGHT, 1e-4)).toBe(true);
    const width = Math.max(...up.map((pt) => pt.x)) - Math.min(...up.map((pt) => pt.x));
    expect(close(width, MARK_HEAD_WIDTH, 1e-4)).toBe(true);
    // Moving the anchor only translates it: the size never depends on the chart.
    const moved = arrowMark(p(400, -50), true);
    const m0 = moved[0];
    const m1 = moved[1];
    expect(m0 && m1).toBeTruthy();
    if (!m0 || !m1) return;
    expect(subPoints(m1, m0)).toEqual(subPoints(up1, up0));
  });

  it('polygon_containment_is_even_odd', () => {
    const square = [p(0, 0), p(10, 0), p(10, 10), p(0, 10)];
    expect(polygonContains(square, p(5, 5))).toBe(true);
    expect(polygonContains(square, p(15, 5))).toBe(false);
    expect(polygonContains(square, p(5, -1))).toBe(false);
    // A concave "C": the notch is outside.
    const c = [p(0, 0), p(30, 0), p(30, 10), p(10, 10), p(10, 20), p(30, 20), p(30, 30), p(0, 30)];
    expect(polygonContains(c, p(5, 15))).toBe(true);
    expect(polygonContains(c, p(20, 15))).toBe(false);
    expect(polygonContains(c, p(20, 5))).toBe(true);
    // Degenerate input.
    expect(polygonContains([p(0, 0), p(1, 1)], p(0.5, 0.5))).toBe(false);
  });

  it('a_five_pointed_star_has_a_hole_under_even_odd', () => {
    const star: Point[] = [];
    for (let i = 0; i < 5; i += 1) {
      const angle = (TAU * (i * 2)) / 5 - PI / 2;
      star.push(p(100 + 100 * Math.cos(angle), 100 + 100 * Math.sin(angle)));
    }
    expect(polygonContains(star, p(100, 100))).toBe(false);
    expect(polygonContains(star, p(100, 20))).toBe(true);
  });

  it('the_fill_of_simple_polygons_has_the_right_area', () => {
    const square = [p(0, 0), p(10, 0), p(10, 10), p(0, 10)];
    expect(close(trapezoidArea(fillEvenOdd(square)), 100, 1e-3)).toBe(true);
    const triangle = [p(0, 0), p(20, 0), p(0, 10)];
    expect(close(trapezoidArea(fillEvenOdd(triangle)), 100, 1e-3)).toBe(true);
    // Concave: the C is the 30x30 square minus a 20x10 notch.
    const c = [p(0, 0), p(30, 0), p(30, 10), p(10, 10), p(10, 20), p(30, 20), p(30, 30), p(0, 30)];
    expect(close(trapezoidArea(fillEvenOdd(c)), 900 - 200, 1e-2)).toBe(true);
    // Winding does not matter.
    const reversed = c.slice().reverse();
    expect(close(trapezoidArea(fillEvenOdd(reversed)), 700, 1e-2)).toBe(true);
  });

  it('a_bow_tie_fills_both_wings_and_nothing_between', () => {
    // Two triangles meeting at the centre: (0,0)-(20,20) cross (0,20)-(20,0).
    const bow = [p(0, 0), p(20, 20), p(20, 0), p(0, 20)];
    const area = trapezoidArea(fillEvenOdd(bow));
    // Left and right wings: two triangles of base 20 and height 10.
    expect(close(area, 200, 0.5)).toBe(true);
    expect(polygonContains(bow, p(2, 10))).toBe(true);
    expect(polygonContains(bow, p(10, 2))).toBe(false);
  });

  it('a_star_fill_leaves_its_centre_empty', () => {
    const star: Point[] = [];
    for (let i = 0; i < 5; i += 1) {
      const angle = (TAU * (i * 2)) / 5 - PI / 2;
      star.push(p(100 * Math.cos(angle), 100 * Math.sin(angle)));
    }
    const trapezoids = fillEvenOdd(star);
    const covered = (pt: Point): boolean =>
      trapezoids.some((t) => {
        if (pt.y < t[0].y || pt.y > t[3].y) return false;
        const f = (pt.y - t[0].y) / Math.max(t[3].y - t[0].y, 1e-6);
        const left = t[0].x + (t[3].x - t[0].x) * f;
        const right = t[1].x + (t[2].x - t[1].x) * f;
        return pt.x >= left && pt.x <= right;
      });
    expect(covered(p(0, 0))).toBe(false);
    expect(covered(p(0, -90))).toBe(true);
    expect(covered(p(80, -25))).toBe(true);
    expect(covered(p(60, 45))).toBe(false);
  });

  it('polygon_fill_survives_degenerate_input', () => {
    expect(fillEvenOdd([])).toEqual([]);
    expect(fillEvenOdd([p(0, 0), p(1, 1)])).toEqual([]);
    // All on one horizontal line.
    expect(fillEvenOdd([p(0, 5), p(5, 5), p(9, 5)])).toEqual([]);
    expect(fillEvenOdd([p(0, 0), p(Number.NaN, 1), p(1, 0)])).toEqual([]);
    // Coincident points and a spike do not panic or hang.
    const spiky = [p(0, 0), p(0, 0), p(10, 0), p(10, 0), p(5, 50)];
    const area = trapezoidArea(fillEvenOdd(spiky));
    expect(close(area, 250, 0.5)).toBe(true);
  });

  it('a_dense_self_intersecting_polygon_terminates', () => {
    const zigzag: Point[] = [];
    for (let i = 0; i < 400; i += 1) {
      zigzag.push(p((i * 37) % 211, (i * 91) % 197));
    }
    const trapezoids = fillEvenOdd(zigzag);
    expect(trapezoids.length).toBeLessThan(2_000_000);
    expect(Number.isFinite(trapezoidArea(trapezoids))).toBe(true);
  });

  it('clipping_cuts_a_segment_to_the_rectangle', () => {
    const rect = rectFromMinMax(p(0, 0), p(100, 100));
    const clipped = clipSegment(p(-50, 50), p(150, 50), rect);
    expect(clipped).toEqual([p(0, 50), p(100, 50)]);
    expect(clipSegment(p(10, 10), p(20, 20), rect)).toEqual([p(10, 10), p(20, 20)]);
    expect(clipSegment(p(-10, -10), p(-1, 200), rect)).toBeNull();
    expect(clipSegment(p(0, Number.NaN), p(1, 1), rect)).toBeNull();
    // A point segment outside misses; one inside stays.
    expect(clipSegment(p(200, 200), p(200, 200), rect)).toBeNull();
    expect(clipSegment(p(50, 50), p(50, 50), rect)).not.toBeNull();
  });

  it('a_line_extends_to_the_plot_edge_without_moving_its_anchors', () => {
    const rect = rectFromMinMax(p(0, 0), p(200, 100));
    const a = p(50, 50);
    const b = p(100, 50);
    expect(extendToRect(a, b, rect, true, true)).toEqual([p(0, 50), p(200, 50)]);
    expect(extendToRect(a, b, rect, false, true)).toEqual([a, p(200, 50)]);
    expect(extendToRect(a, b, rect, true, false)).toEqual([p(0, 50), b]);
    expect(extendToRect(a, b, rect, false, false)).toEqual([a, b]);
    // A sloped line stops at the top and bottom edges as well.
    const [c, d] = extendToRect(p(100, 40), p(110, 50), rect, true, true);
    expect(close(c.x - c.y, 60, 0.1) && close(d.x - d.y, 60, 0.1)).toBe(true);
    expect(c.x >= 0 && d.x <= 200 && c.y >= 0 && d.y <= 100).toBe(true);
    // Zero length and non-finite input come back unchanged.
    expect(extendToRect(a, a, rect, true, true)).toEqual([a, a]);
    const bad = p(Number.POSITIVE_INFINITY, 0);
    expect(extendToRect(a, bad, rect, true, true)).toEqual([a, bad]);
  });

  it('simplification_keeps_shape_and_ends', () => {
    const straight: Point[] = [];
    for (let i = 0; i < 100; i += 1) {
      straight.push(p(i, 0.2 * (i % 2)));
    }
    expect(simplify(straight, 0.5)).toEqual([p(0, 0), p(99, 0.2)]);
    // A corner survives.
    const corner: Point[] = [];
    for (let i = 0; i <= 10; i += 1) {
      corner.push(p(i * 10, 0));
    }
    for (let i = 1; i <= 10; i += 1) {
      corner.push(p(100, i * 10));
    }
    expect(simplify(corner, 0.5)).toEqual([p(0, 0), p(100, 0), p(100, 100)]);
    // Nothing to do for short or unthresholded input.
    expect(simplify(corner.slice(0, 2), 1)).toHaveLength(2);
    expect(simplify(corner, 0)).toHaveLength(corner.length);
    expect(simplify(corner, Number.NaN)).toHaveLength(corner.length);
  });

  it('simplifying_a_hundred_thousand_points_is_fast_and_safe', () => {
    const points: Point[] = [];
    for (let i = 0; i < 100_000; i += 1) {
      points.push(p(i * 0.01, Math.sin(i * 0.003) * 50));
    }
    const simplified = simplify(points, 0.25);
    expect(simplified.length).toBeLessThan(points.length / 10);
    expect(simplified[0]).toEqual(points[0]);
    expect(simplified[simplified.length - 1]).toEqual(points[points.length - 1]);
  });

  it('smoothing_keeps_the_ends_and_cuts_corners', () => {
    const corner = [p(0, 0), p(10, 0), p(10, 10)];
    const smoothed = smooth(corner, 2, 1000);
    expect(smoothed[0]).toEqual(corner[0]);
    expect(smoothed[smoothed.length - 1]).toEqual(corner[corner.length - 1]);
    expect(smoothed.length).toBeGreaterThan(corner.length);
    expect(distanceToPolyline(p(10, 0), smoothed, false)).toBeGreaterThan(0.5);
    // The limit stops growth; short input is untouched.
    expect(smooth(corner, 5, 4)).toHaveLength(3);
    expect(smooth(corner.slice(0, 2), 3, 100)).toHaveLength(2);
  });

  it('a_straight_stroke_covers_its_length_times_its_width_plus_two_caps', () => {
    const geometry = strokeGeometry([p(0, 0), p(100, 0)], 10);
    expect(geometry).not.toBeNull();
    if (!geometry) return;
    const area = triangleArea(geometry.triangles);
    const expected = 100 * 10 + PI * 25;
    expect(close(area, expected, expected * 0.01)).toBe(true);
  });

  it('a_stroke_never_covers_a_point_twice', () => {
    const spiral: Point[] = [];
    for (let i = 0; i < 40; i += 1) {
      const angle = i * 0.12;
      spiral.push(p(100 + Math.cos(angle) * (20 + i), 100 + Math.sin(angle) * (20 + i)));
    }
    const paths: Point[][] = [
      [p(20, 20), p(120, 20), p(120, 120)],
      [p(20, 20), p(120, 20), p(120, 120), p(20, 120)],
      [p(20, 60), p(70, 20), p(120, 60), p(170, 20)],
      spiral,
    ];
    for (const path of paths) {
      const geometry = strokeGeometry(path, 12);
      expect(geometry).not.toBeNull();
      const b = bounds(path);
      expect(b).not.toBeNull();
      if (!geometry || !b) continue;
      const area = rectExpand(b, 20);
      const counts = coverage(geometry.triangles, area, 1.7);
      const doubled = counts.filter((count) => count > 1).length;
      const covered = counts.filter((count) => count >= 1).length;
      expect(covered).toBeGreaterThan(100);
      // A few grid points sit on a shared edge; nothing more than that may double.
      expect(doubled * 200).toBeLessThanOrEqual(covered);
    }
  });

  it('a_stroke_covers_its_centre_line_and_stays_within_its_half_width', () => {
    const path = [p(0, 0), p(80, 0), p(80, 80)];
    const geometry = strokeGeometry(path, 10);
    expect(geometry).not.toBeNull();
    if (!geometry) return;
    for (let i = 0; i <= 20; i += 1) {
      const onLine = p(i * 4, 0);
      const hits = geometry.triangles.some(
        (t) => polygonContains(t, onLine) || t.some((v) => pointDistance(v, onLine) < 0.5),
      );
      expect(hits).toBe(true);
    }
    for (const triangle of geometry.triangles) {
      for (const vertex of triangle) {
        expect(distanceToPolyline(vertex, path, false)).toBeLessThanOrEqual(5 + 0.01);
      }
    }
    expect(geometry.outline.length).toBeGreaterThan(6);
  });

  it('a_dot_and_a_doubled_back_stroke_still_draw', () => {
    const dot = strokeGeometry([p(10, 10)], 8);
    expect(dot).not.toBeNull();
    if (!dot) return;
    expect(dot.triangles.length).toBeGreaterThanOrEqual(12);
    const area = triangleArea(dot.triangles);
    expect(close(area, PI * 16, PI * 16 * 0.05)).toBe(true);
    // Repeated points collapse to a dot.
    const repeated = strokeGeometry([p(1, 1), p(1, 1), p(1, 1)], 4);
    expect(repeated).not.toBeNull();
    if (!repeated) return;
    expect(repeated.triangles.length).toBeGreaterThan(0);
    // A path that turns back on itself must not panic or yield non-finite vertices.
    const back = strokeGeometry([p(0, 0), p(50, 0), p(0, 0)], 6);
    expect(back).not.toBeNull();
    if (!back) return;
    expect(back.triangles.every((t) => allFinitePoints(t))).toBe(true);
  });

  it('bad_strokes_are_refused', () => {
    expect(strokeGeometry([], 4)).toBeNull();
    expect(strokeGeometry([p(0, 0), p(1, 1)], 0)).toBeNull();
    expect(strokeGeometry([p(0, 0), p(1, 1)], Number.NaN)).toBeNull();
    expect(strokeGeometry([p(0, 0), p(Number.NaN, 1)], 4)).toBeNull();
    expect(strokeMesh([p(0, 0), p(1e9, 1)], 4, packRgba(255, 0, 0, 255), 1)).toBeNull();
  });

  it('the_stroke_mesh_is_one_colour_inside_and_fades_to_nothing_outside', () => {
    const color = packRgba(242, 54, 69, 51);
    const mesh = strokeMesh([p(0, 0), p(60, 0), p(60, 60)], 10, color, 1);
    expect(mesh).not.toBeNull();
    if (!mesh) return;
    expect(mesh.indices.length % 3).toBe(0);
    expect(mesh.indices.every((index) => index < mesh.vertices.length)).toBe(true);
    const opaque = mesh.vertices.filter((v) => v.color === color).length;
    const faded = mesh.vertices.filter((v) => v.color === TRANSPARENT).length;
    expect(opaque).toBeGreaterThan(0);
    expect(faded).toBeGreaterThan(0);
    expect(opaque + faded).toBe(mesh.vertices.length);
    // Without a feather there is no fade at all.
    const hard = strokeMesh([p(0, 0), p(60, 0)], 10, color, 0);
    expect(hard).not.toBeNull();
    if (!hard) return;
    expect(hard.vertices.every((v) => v.color === color)).toBe(true);
  });

  it('the_fill_mesh_is_a_single_colour_and_empty_for_nothing', () => {
    const color = packRgba(0, 0, 255, 51);
    const mesh = fillMesh([p(0, 0), p(10, 0), p(10, 10), p(0, 10)], color);
    expect(mesh.vertices.length).toBeGreaterThan(0);
    expect(mesh.vertices.every((v) => v.color === color)).toBe(true);
    expect(fillMesh([], color).vertices).toHaveLength(0);
  });

  it('a_stroke_mask_is_full_inside_ramps_at_the_edge_and_empty_outside', () => {
    const mask = rasterizeStroke([p(10, 20), p(60, 20)], 9, 1);
    expect(mask).not.toBeNull();
    if (!mask) return;
    const rect = strokeMaskRect(mask);
    expect(rectContains(rect, p(10, 20)) && rectContains(rect, p(60, 20))).toBe(true);
    const at = (x: number, y: number): number => {
      const col = Math.trunc((x - mask.origin.x) * mask.pixelsPerPoint);
      const row = Math.trunc((y - mask.origin.y) * mask.pixelsPerPoint);
      if (col < 0 || row < 0 || col >= mask.size[0] || row >= mask.size[1]) {
        return 0;
      }
      return strokeMaskAt(mask, col, row);
    };
    expect(at(30, 20)).toBe(255);
    expect(at(30, 23.5)).toBe(255);
    expect(at(30, 24.7)).toBeGreaterThan(0);
    expect(at(30, 24.7)).toBeLessThan(255);
    expect(at(30, 30)).toBe(0);
    // The round caps reach half a width past the ends, and no further.
    expect(at(6, 20)).toBeGreaterThan(200);
    expect(at(0, 20)).toBe(0);
  });

  it('overlapping_parts_of_one_stroke_never_cover_a_pixel_more_than_once', () => {
    // A hairpin: the path doubles back over itself, closer than its own width.
    const path = [p(10, 10), p(80, 10), p(80, 14), p(10, 14)];
    const mask = rasterizeStroke(path, 12, 1);
    expect(mask).not.toBeNull();
    if (!mask) return;
    const col = Math.min(Math.trunc(40 - mask.origin.x), mask.size[0] - 1);
    const row = Math.min(Math.trunc(12 - mask.origin.y), mask.size[1] - 1);
    expect(strokeMaskAt(mask, col, row)).toBe(255);
    // And a self-crossing stroke has the same silhouette as the union of its parts.
    const cross = rasterizeStroke([p(10, 10), p(70, 70), p(10, 70), p(70, 10)], 8, 2);
    expect(cross).not.toBeNull();
    if (!cross) return;
    let full = 0;
    for (const byte of cross.coverage) {
      if (byte === 255) full += 1;
    }
    expect(full).toBeGreaterThan(1000);
  });

  it('a_stroke_mask_follows_the_pixel_grid_at_any_scale', () => {
    for (const ppp of [1, 1.5, 2, 3]) {
      const mask = rasterizeStroke([p(3.3, 4.7), p(20.1, 9.9)], 6, ppp);
      expect(mask).not.toBeNull();
      if (!mask) continue;
      // The origin is a whole number of physical pixels, so the map lands on the grid.
      expect(Math.abs(mask.origin.x * ppp - Math.round(mask.origin.x * ppp))).toBeLessThan(1e-3);
      expect(Math.abs(mask.origin.y * ppp - Math.round(mask.origin.y * ppp))).toBeLessThan(1e-3);
      const rect = strokeMaskRect(mask);
      expect(rectContains(rect, p(3.3, 4.7)) && rectContains(rect, p(20.1, 9.9))).toBe(true);
    }
    // A dot is a disc.
    const dot = rasterizeStroke([p(10, 10)], 8, 1);
    expect(dot).not.toBeNull();
    if (!dot) return;
    let covered = 0;
    for (const byte of dot.coverage) {
      if (byte > 0) covered += 1;
    }
    expect(covered).toBeGreaterThanOrEqual(40);
    expect(covered).toBeLessThan(80);
  });

  it('a_stroke_mask_refuses_bad_or_enormous_input', () => {
    expect(rasterizeStroke([], 4, 1)).toBeNull();
    expect(rasterizeStroke([p(0, 0), p(1, 1)], 0, 1)).toBeNull();
    expect(rasterizeStroke([p(0, 0), p(1, 1)], Number.NaN, 1)).toBeNull();
    expect(rasterizeStroke([p(0, 0), p(1, 1)], 4, 0)).toBeNull();
    expect(rasterizeStroke([p(0, 0), p(Number.NaN, 1)], 4, 1)).toBeNull();
    // Too big to hold: the caller draws the mesh instead.
    expect(rasterizeStroke([p(0, 0), p(9000, 9000)], 20, 2)).toBeNull();
  });

  it('a_dense_long_stroke_masks_in_reasonable_time', () => {
    const points: Point[] = [];
    for (let i = 0; i < 4000; i += 1) {
      points.push(p(20 + i * 0.35, 200 + Math.sin(i * 0.05) * 120));
    }
    const mask = rasterizeStroke(points, 20, 2);
    expect(mask).not.toBeNull();
    if (!mask) return;
    expect(mask.coverage.includes(255)).toBe(true);
    expect(isFinitePoint(mask.origin)).toBe(true);
  });
});
