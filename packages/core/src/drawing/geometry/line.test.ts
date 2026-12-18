// Ported from DegenView src/ui/drawing/geometry/line/tests.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { PITCHFORK_VARIANTS, type PitchforkVariant } from '../style/index.ts';
import {
  addPoints,
  channelOffset,
  clipPolygon,
  disjointEnd,
  dotVec,
  type Fork,
  fork,
  forkLevelEnd,
  forkLevelStart,
  forkMedianEnd,
  lineInRect,
  type Point,
  point,
  pointDistance,
  type Rect,
  reach,
  rectContains,
  rectExpand,
  rectFromMinMax,
  signedArea2,
  subPoints,
  textAngle,
  yAt,
} from './index.ts';

const FRAC_PI_2 = Math.PI / 2;

function p(x: number, y: number): Point {
  return point(x, y);
}

function plot(): Rect {
  return rectFromMinMax(p(0, 0), p(100, 100));
}

function near(a: Point, b: Point): boolean {
  return pointDistance(a, b) < 1e-3;
}

const P1 = p(0, 0);
const P2 = p(10, 10);
const P3 = p(20, 0);

function build(variant: PitchforkVariant): Fork {
  const built = fork(variant, P1, P2, P3);
  if (built === null) {
    throw new Error(`expected fork for ${variant}`);
  }
  return built;
}

describe('drawing/geometry line (DegenView ui/drawing/geometry/line/tests.rs)', () => {
  // MARK: Lines without an end

  it('a_line_extended_both_ways_runs_edge_to_edge', () => {
    const h = lineInRect(p(10, 50), p(20, 50), plot(), true, true);
    expect(h).not.toBeNull();
    if (!h) return;
    expect(near(h[0], p(0, 50)) && near(h[1], p(100, 50))).toBe(true);
    // A vertical one, and a diagonal one through the corners.
    const v = lineInRect(p(30, 10), p(30, 20), plot(), true, true);
    expect(v).not.toBeNull();
    if (!v) return;
    expect(near(v[0], p(30, 0)) && near(v[1], p(30, 100))).toBe(true);
    const d = lineInRect(p(-50, -50), p(-40, -40), plot(), true, true);
    expect(d).not.toBeNull();
    if (!d) return;
    expect(near(d[0], p(0, 0)) && near(d[1], p(100, 100))).toBe(true);
  });

  it('a_ray_starts_at_its_origin_and_runs_one_way', () => {
    const right = lineInRect(p(50, 50), p(60, 50), plot(), false, true);
    expect(right).not.toBeNull();
    if (!right) return;
    expect(near(right[0], p(50, 50)) && near(right[1], p(100, 50))).toBe(true);
    // Pointing the other way it runs the other way: the direction is origin to second point.
    const left = lineInRect(p(50, 50), p(40, 50), plot(), false, true);
    expect(left).not.toBeNull();
    if (!left) return;
    expect(near(left[0], p(50, 50)) && near(left[1], p(0, 50))).toBe(true);
    // An origin outside the plot starts at the edge the ray enters by.
    const enter = lineInRect(p(-50, 20), p(-40, 20), plot(), false, true);
    expect(enter).not.toBeNull();
    if (!enter) return;
    expect(near(enter[0], p(0, 20)) && near(enter[1], p(100, 20))).toBe(true);
    // Pointing away from the plot it never arrives.
    expect(lineInRect(p(150, 50), p(160, 50), plot(), false, true)).toBeNull();
  });

  it('a_segment_is_clipped_and_one_that_misses_is_nothing', () => {
    const inside = lineInRect(p(10, 10), p(20, 30), plot(), false, false);
    expect(inside).not.toBeNull();
    if (!inside) return;
    expect(near(inside[0], p(10, 10)) && near(inside[1], p(20, 30))).toBe(true);
    const partial = lineInRect(p(-100, 50), p(50, 50), plot(), false, false);
    expect(partial).not.toBeNull();
    if (!partial) return;
    expect(near(partial[0], p(0, 50)) && near(partial[1], p(50, 50))).toBe(true);
    expect(lineInRect(p(-100, 50), p(-10, 50), plot(), false, false)).toBeNull();
    // An infinite line beside the plot, vertical or not, misses it.
    expect(lineInRect(p(-10, 200), p(-10, 300), plot(), true, true)).toBeNull();
    expect(lineInRect(p(-10, 0), p(-5, -50), plot(), true, true)).toBeNull();
  });

  it('degenerate_and_extreme_lines_stay_exact_and_finite', () => {
    expect(lineInRect(p(5, 5), p(5, 5), plot(), true, true)).toBeNull();
    expect(lineInRect(p(Number.NaN, 5), p(5, 6), plot(), true, true)).toBeNull();
    expect(lineInRect(p(5, Number.POSITIVE_INFINITY), p(5, 6), plot(), true, true)).toBeNull();
    // Anchors a million pixels away still land on the plot's edge.
    const far = lineInRect(p(0, 0), p(1e6, 1e6), plot(), true, true);
    expect(far).not.toBeNull();
    if (!far) return;
    expect(near(far[0], p(0, 0)) && near(far[1], p(100, 100))).toBe(true);
    // Nearly vertical across the whole height.
    const vert = lineInRect(p(50, -1e6), p(50.001, 1e6), plot(), true, true);
    expect(vert).not.toBeNull();
    if (!vert) return;
    expect(Math.abs(vert[0].y)).toBeLessThan(1e-3);
    expect(Math.abs(vert[1].y - 100)).toBeLessThan(1e-3);
    expect(Math.abs(vert[0].x - 50)).toBeLessThan(1e-2);
    // Nearly horizontal.
    const horiz = lineInRect(p(-1e6, 40), p(1e6, 40.001), plot(), true, true);
    expect(horiz).not.toBeNull();
    if (!horiz) return;
    expect(Math.abs(horiz[0].x)).toBeLessThan(1e-3);
    expect(Math.abs(horiz[1].x - 100)).toBeLessThan(1e-3);
    // Tiny separation between the anchors still gives a direction.
    expect(lineInRect(p(10, 10), p(10, 10.01), plot(), true, true)).not.toBeNull();
  });

  it('the_reach_spans_the_plot_and_no_more', () => {
    expect(Math.abs(reach(p(0, 0), plot()) - 141.421_36)).toBeLessThan(1e-3);
    expect(Math.abs(reach(p(50, 50), plot()) - 70.710_68)).toBeLessThan(1e-3);
    expect(Math.abs(reach(p(300, 0), plot()) - Math.hypot(300, 100))).toBeLessThan(1e-3);
  });

  it('a_polygon_is_cut_to_the_plot', () => {
    const inside = [p(10, 10), p(20, 10), p(20, 20), p(10, 20)];
    expect(clipPolygon(inside, plot())).toEqual(inside);
    expect(clipPolygon([p(200, 10), p(300, 10), p(250, 50)], plot())).toEqual([]);
    // Half in: the part inside is a 50 x 20 rectangle.
    const half = [p(50, 10), p(150, 10), p(150, 30), p(50, 30)];
    const clipped = clipPolygon(half, plot());
    const area = Math.abs(signedArea2(clipped) / 2);
    expect(Math.abs(area - 1000)).toBeLessThan(1e-2);
    expect(clipped.every((pt) => rectContains(rectExpand(plot(), 1e-3), pt))).toBe(true);
    // A band that covers the whole plot is the plot.
    const cover = [p(-50, -50), p(150, -50), p(150, 150), p(-50, 150)];
    const coverArea = Math.abs(signedArea2(clipPolygon(cover, plot())) / 2);
    expect(Math.abs(coverArea - 10_000)).toBeLessThan(1e-2);
    expect(clipPolygon(inside.slice(0, 2), plot())).toEqual([]);
  });

  // MARK: Text

  it('text_follows_the_line_and_is_never_upside_down', () => {
    const angleDeg = (from: Point, to: Point): number => {
      const radians = textAngle(from, to);
      if (radians === null) throw new Error('expected angle');
      return (radians * 180) / Math.PI;
    };
    expect(Math.abs(angleDeg(p(0, 0), p(10, 0)))).toBeLessThan(1e-4);
    expect(Math.abs(angleDeg(p(0, 0), p(10, -10)) + 45)).toBeLessThan(1e-3);
    expect(Math.abs(angleDeg(p(0, 0), p(10, 10)) - 45)).toBeLessThan(1e-3);
    // The same line drawn from the other end reads the same way.
    expect(Math.abs(angleDeg(p(10, -10), p(0, 0)) + 45)).toBeLessThan(1e-3);
    expect(Math.abs(angleDeg(p(10, 10), p(0, 0)) - 45)).toBeLessThan(1e-3);
    // Vertical either way reads bottom to top.
    expect(Math.abs(angleDeg(p(0, 0), p(0, 10)) - 90)).toBeLessThan(1e-3);
    expect(Math.abs(angleDeg(p(0, 0), p(0, -10)) - 90)).toBeLessThan(1e-3);
    for (let degrees = 0; degrees < 360; degrees += 7) {
      const radians = (degrees * Math.PI) / 180;
      const to = p(Math.cos(radians) * 10, Math.sin(radians) * 10);
      const turned = textAngle(p(0, 0), to);
      expect(turned).not.toBeNull();
      if (turned === null) continue;
      expect(turned).toBeGreaterThan(-FRAC_PI_2 - 1e-5);
      expect(turned).toBeLessThanOrEqual(FRAC_PI_2 + 1e-5);
    }
    expect(textAngle(p(1, 1), p(1, 1))).toBeNull();
  });

  // MARK: Channels

  it('the_second_edge_keeps_the_first_edges_times_and_moves_by_a_price_offset', () => {
    // The edge a→b is y = x; c sits 5 above it at x = 5, so the offset is -5 (screen up).
    expect(channelOffset(p(0, 0), p(10, 10), p(5, 0))).toEqual(p(0, -5));
    // Wherever c is along the second edge, the offset is the same.
    expect(channelOffset(p(0, 0), p(10, 10), p(8, 3))).toEqual(p(0, -5));
    // A reversed edge gives the same offset.
    expect(channelOffset(p(10, 10), p(0, 0), p(5, 0))).toEqual(p(0, -5));
    // A vertical first edge is offset sideways by the perpendicular distance.
    expect(channelOffset(p(0, 0), p(0, 10), p(3, 4))).toEqual(p(3, 0));
    expect(channelOffset(p(1, 1), p(1, 1), p(3, 4))).toEqual(p(0, 0));
  });

  it('a_disjoint_edge_runs_parallel_to_the_first_to_the_given_time', () => {
    const end = disjointEnd(p(0, 0), p(10, 5), p(20, 0), 40);
    expect(near(end, p(40, 10))).toBe(true);
    // Parallel: the same slope as a→b.
    const slope = (a: Point, b: Point): number => (b.y - a.y) / (b.x - a.x);
    expect(Math.abs(slope(p(20, 0), end) - slope(p(0, 0), p(10, 5)))).toBeLessThan(1e-6);
    // Ending before it starts is the same line, run backwards.
    const back = disjointEnd(p(0, 0), p(10, 5), p(20, 0), 0);
    expect(near(back, p(0, -10))).toBe(true);
    expect(yAt(p(0, 0), p(10, 5), 4)).toBe(2);
    expect(yAt(p(3, 0), p(3, 5), 4)).toBeNull();
  });

  // MARK: Pitchforks

  it('the_standard_median_runs_from_p1_through_the_middle_of_p2_and_p3', () => {
    const standard = build('standard');
    expect(standard.origin).toEqual(p(0, 0));
    expect(standard.middle).toEqual(p(15, 5));
    expect(standard.handle).toEqual(p(15, 5));
    expect(standard.half).toEqual(p(5, -5));
    expect(standard.start).toBe(1);
    // The handle ends on the base, and the median goes on to FORK_LENGTH handles.
    expect(addPoints(standard.origin, standard.handle)).toEqual(standard.middle);
    expect(forkMedianEnd(standard)).toEqual(p(30, 10));
  });

  it('level_one_passes_through_p2_and_p3_and_is_parallel_to_the_median', () => {
    const standard = build('standard');
    expect(forkLevelStart(standard, 1, 1)).toEqual(P3);
    expect(forkLevelStart(standard, 1, -1)).toEqual(P2);
    expect(forkLevelStart(standard, 0.5, 1)).toEqual(p(17.5, 2.5));
    // Level 0 is the median's own height on the base.
    expect(forkLevelStart(standard, 0, 1)).toEqual(standard.middle);
    // Every line runs along the handle: the same direction as the median.
    const pairs: readonly (readonly [number, number])[] = [
      [0.5, 1],
      [0.5, -1],
      [1, 1],
      [1, -1],
      [2, 1],
    ];
    for (const [ratio, side] of pairs) {
      const line = subPoints(
        forkLevelEnd(standard, ratio, side),
        forkLevelStart(standard, ratio, side),
      );
      expect(line.x * standard.handle.y - line.y * standard.handle.x).toBe(0);
      expect(dotVec(line, standard.handle)).toBeGreaterThan(0);
      expect(line).toEqual(standard.handle);
    }
  });

  it('schiff_starts_at_p1s_time_at_the_price_halfway_to_p2', () => {
    const schiff = build('schiff');
    expect(schiff.origin).toEqual(p(0, 5));
    // From there to the middle of P2 and P3, which is level.
    expect(schiff.handle).toEqual(p(15, 0));
    expect(schiff.middle).toEqual(p(15, 5));
    expect(schiff.half).toEqual(build('standard').half);
  });

  it('modified_schiff_starts_halfway_between_p1_and_p2_in_time_and_price', () => {
    const modified = build('modified_schiff');
    expect(modified.origin).toEqual(p(5, 5));
    expect(modified.handle).toEqual(p(10, 0));
    expect(modified.middle).toEqual(p(15, 5));
  });

  it('the_inside_fork_runs_from_the_middle_of_p1_p2_to_p3_with_its_levels_across_p1_p2', () => {
    const inside = build('inside');
    expect(inside.origin).toEqual(p(5, 5));
    expect(addPoints(inside.origin, inside.handle)).toEqual(P3);
    expect(inside.start).toBe(0);
    expect(forkLevelStart(inside, 1, 1)).toEqual(P2);
    expect(forkLevelStart(inside, 1, -1)).toEqual(P1);
    expect(forkLevelStart(inside, 0, 1)).toEqual(inside.origin);
  });

  it('the_four_variants_are_distinguishable', () => {
    const handles = PITCHFORK_VARIANTS.map((variant) => {
      const made = build(variant);
      return [made.origin, made.handle] as const;
    });
    for (let i = 0; i < handles.length; i += 1) {
      for (let j = i + 1; j < handles.length; j += 1) {
        expect(handles[i]).not.toEqual(handles[j]);
      }
    }
    // Only the standard one starts at a pivot, only the inside one ends at one.
    expect(handles[0]?.[0]).toEqual(P1);
    const inside = build('inside');
    expect(addPoints(inside.origin, inside.handle)).toEqual(P3);
  });

  it('an_upside_down_fork_mirrors_and_a_degenerate_one_has_no_handle', () => {
    const flip = (q: Point): Point => p(q.x, -q.y);
    for (const variant of PITCHFORK_VARIANTS) {
      const up = fork(variant, P1, P2, P3);
      const down = fork(variant, flip(P1), flip(P2), flip(P3));
      expect(up).not.toBeNull();
      expect(down).not.toBeNull();
      if (!up || !down) continue;
      // Avoid -0 vs +0 mismatches in deep equality while checking exact coordinates.
      expect(near(down.origin, flip(up.origin))).toBe(true);
      expect(near(down.handle, p(up.handle.x, -up.handle.y))).toBe(true);
      expect(near(forkLevelStart(down, 1, 1), flip(forkLevelStart(up, 1, 1)))).toBe(true);
    }
    for (const variant of PITCHFORK_VARIANTS) {
      expect(fork(variant, P1, P1, P1)).toBeNull();
      expect(fork(variant, P1, P2, p(Number.NaN, 0))).toBeNull();
    }
    // P2 and P3 together leave a base of no width but a handle that still points somewhere.
    const narrow = fork('standard', P1, P2, P2);
    expect(narrow).not.toBeNull();
    if (!narrow) return;
    expect(narrow.half).toEqual(p(0, 0));
    expect(forkLevelStart(narrow, 1, 1)).toEqual(narrow.middle);
  });

  it('a_fork_is_unchanged_in_shape_by_zooming_the_axes', () => {
    const scale = (q: Point): Point => p(q.x * 3, q.y * 0.5);
    for (const variant of PITCHFORK_VARIANTS) {
      const before = fork(variant, P1, P2, P3);
      const after = fork(variant, scale(P1), scale(P2), scale(P3));
      expect(before).not.toBeNull();
      expect(after).not.toBeNull();
      if (!before || !after) continue;
      expect(near(after.origin, scale(before.origin))).toBe(true);
      expect(near(forkLevelStart(after, 0.618, -1), scale(forkLevelStart(before, 0.618, -1)))).toBe(
        true,
      );
      expect(near(forkLevelEnd(after, 1.5, 1), scale(forkLevelEnd(before, 1.5, 1)))).toBe(true);
      expect(near(forkMedianEnd(after), scale(forkMedianEnd(before)))).toBe(true);
    }
  });
});
