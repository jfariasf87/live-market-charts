// Ported from DegenView src/ui/drawing/geometry/fib/tests.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import {
  addPoints,
  annulus,
  direction,
  distanceToPolyline,
  FIB_CURVE_TOLERANCE,
  fanBand,
  goldenSpiral,
  lerpPoint,
  MAX_CURVE_POINTS,
  PHI,
  type Point,
  point,
  pointDistance,
  polygonContains,
  rectContains,
  rectExpand,
  rectFromMinMax,
  rectTranslate,
  sampleArc,
  sampleCurve,
  sampleDisc,
  sampleEllipse,
  scaleVec,
  signedArea2,
  sweep,
} from './index.ts';

const PI = Math.PI;
const FRAC_PI_2 = Math.PI / 2;
const FRAC_PI_4 = Math.PI / 4;
const PLOT = rectFromMinMax(point(0, 0), point(1000, 400));

function flatteningError(runs: readonly (readonly Point[])[], center: Point, r: number): number {
  let worst = 0;
  for (const run of runs) {
    for (let i = 0; i < run.length - 1; i += 1) {
      const a = run[i];
      const b = run[i + 1];
      if (!a || !b) continue;
      const err = Math.abs(r - pointDistance(lerpPoint(a, b, 0.5), center));
      if (err > worst) worst = err;
    }
  }
  return worst;
}

function area(polygon: readonly Point[]): number {
  return Math.abs(signedArea2(polygon)) / 2;
}

describe('drawing/geometry fib curves (DegenView ui/drawing/geometry/fib/tests.rs)', () => {
  it('a_ring_on_screen_is_one_closed_loop_within_a_quarter_of_a_pixel_of_the_circle', () => {
    const center = point(500, 200);
    const runs = sampleEllipse(center, 150, 150, PLOT);
    expect(runs).not.toBeNull();
    if (!runs) return;
    expect(runs).toHaveLength(1);
    const ring = runs[0];
    expect(ring).toBeDefined();
    if (!ring) return;
    const first = ring[0];
    const last = ring[ring.length - 1];
    expect(first && last).toBeTruthy();
    if (!first || !last) return;
    expect(pointDistance(first, last)).toBeLessThan(1e-3);
    for (const pt of ring) {
      expect(Math.abs(pointDistance(pt, center) - 150)).toBeLessThan(1e-3);
    }
    const error = flatteningError(runs, center, 150);
    expect(error).toBeLessThanOrEqual(FIB_CURVE_TOLERANCE + 1e-3);
  });

  it('an_ellipse_has_its_two_radii', () => {
    const center = point(500, 200);
    const runs = sampleEllipse(center, 200, 80, PLOT);
    expect(runs).not.toBeNull();
    if (!runs) return;
    const all = runs.flat();
    for (const pt of all) {
      const dx = (pt.x - 500) / 200;
      const dy = (pt.y - 200) / 80;
      expect(Math.abs(dx * dx + dy * dy - 1)).toBeLessThan(1e-4);
    }
    const minX = Math.min(...all.map((pt) => pt.x));
    const maxY = Math.max(...all.map((pt) => pt.y));
    expect(Math.abs(minX - 300)).toBeLessThan(0.5);
    expect(Math.abs(maxY - 280)).toBeLessThan(0.5);
  });

  it('a_circle_far_bigger_than_the_plot_is_sampled_only_where_it_crosses', () => {
    const radius = 1e6;
    const center = point(500, 100 + radius);
    const runs = sampleEllipse(center, radius, radius, PLOT);
    expect(runs).not.toBeNull();
    if (!runs) return;
    const all = runs.flat();
    expect(all.length).toBeGreaterThan(2);
    expect(all.length).toBeLessThan(400);
    for (const pt of all) {
      expect(pt.y).toBeLessThan(1200);
    }
    const error = flatteningError(runs, center, radius);
    expect(error).toBeLessThanOrEqual(FIB_CURVE_TOLERANCE + 0.05);
    const top = Math.min(...all.map((pt) => pt.y));
    expect(Math.abs(top - 100)).toBeLessThan(0.5);
  });

  it('a_circle_that_misses_the_plot_has_nothing_to_draw', () => {
    const runs = sampleEllipse(point(500, 200), 40, 40, rectTranslate(PLOT, point(5000, 0)));
    expect(runs).toEqual([]);
    // A circle that surrounds the plot without touching it too.
    const surrounding = sampleEllipse(point(500, 200), 5000, 5000, PLOT);
    expect(surrounding).toEqual([]);
  });

  it('a_bad_ellipse_is_refused_not_drawn', () => {
    expect(sampleEllipse(point(Number.NaN, 0), 10, 10, PLOT)).toBeNull();
    expect(sampleEllipse(point(0, 0), Number.POSITIVE_INFINITY, 10, PLOT)).toBeNull();
    expect(sampleEllipse(point(0, 0), -3, 10, PLOT)).toBeNull();
    expect(sampleEllipse(point(0, 0), 1e12, 10, PLOT)).toBeNull();
    // Flat ellipses are still drawn, as the line they are.
    const flat = sampleEllipse(point(500, 200), 0, 80, PLOT);
    expect(flat).not.toBeNull();
    if (!flat) return;
    expect(flat.flat().every((pt) => Math.abs(pt.x - 500) < 1e-3)).toBe(true);
  });

  it('an_arc_is_the_part_of_the_circle_between_its_angles', () => {
    const center = point(500, 200);
    const runs = sampleArc(center, 100, 100, [FRAC_PI_2, PI + FRAC_PI_2], PLOT);
    expect(runs).not.toBeNull();
    if (!runs) return;
    for (const pt of runs.flat()) {
      expect(pt.x).toBeLessThanOrEqual(500 + 1e-3);
      expect(Math.abs(pointDistance(pt, center) - 100)).toBeLessThan(1e-3);
    }
    const run0 = runs[0];
    expect(run0).toBeDefined();
    if (!run0) return;
    const first = run0[0];
    const last = run0[run0.length - 1];
    expect(first && last).toBeTruthy();
    if (!first || !last) return;
    expect(pointDistance(first, point(500, 300))).toBeLessThan(1e-3);
    expect(pointDistance(last, point(500, 100))).toBeLessThan(1e-3);
  });

  it('a_golden_spiral_is_phi_wider_every_quarter_turn', () => {
    const center = point(500, 200);
    const r0 = 20;
    const theta = 0.3;
    for (const clockwise of [true, false]) {
      const runs = goldenSpiral(center, r0, theta, clockwise, PLOT);
      expect(runs).not.toBeNull();
      if (!runs) continue;
      const sign = clockwise ? 1 : -1;
      const onCurve = (quarters: number): Point => {
        const r = r0 * PHI ** quarters;
        const t = theta + sign * quarters * FRAC_PI_2;
        return point(500 + r * Math.cos(t), 200 + r * Math.sin(t));
      };
      for (const quarters of [-2, -1, 0, 1, 2, 3]) {
        const want = onCurve(quarters);
        const near = Math.min(...runs.map((run) => distanceToPolyline(want, run, false)));
        expect(near).toBeLessThan(0.3);
      }
      const anchor = onCurve(0);
      expect(runs.some((run) => distanceToPolyline(anchor, run, false) < 0.3)).toBe(true);
    }
  });

  it('a_golden_spiral_winds_outward_and_is_bounded', () => {
    const center = point(500, 200);
    const runs = goldenSpiral(center, 30, 0, true, PLOT);
    expect(runs).not.toBeNull();
    if (!runs) return;
    for (const run of runs) {
      for (let i = 0; i < run.length - 1; i += 1) {
        const a = run[i];
        const b = run[i + 1];
        if (!a || !b) continue;
        expect(pointDistance(b, center)).toBeGreaterThanOrEqual(pointDistance(a, center) - 0.05);
      }
    }
    for (const radius of [0.01, 0.5, 30, 4000, 2e6]) {
      const sampled = goldenSpiral(center, radius, 1, true, PLOT);
      expect(sampled).not.toBeNull();
      if (!sampled) continue;
      const count = sampled.reduce((sum, run) => sum + run.length, 0);
      expect(count).toBeLessThanOrEqual(2 * MAX_CURVE_POINTS);
    }
    expect(goldenSpiral(center, 1e9, 0, true, PLOT)).toBeNull();
    expect(goldenSpiral(center, 0, 0, true, PLOT)).toBeNull();
    expect(goldenSpiral(point(Number.NaN, 0), 10, 0, true, PLOT)).toBeNull();
  });

  it('a_disc_is_the_circles_area_and_is_cut_to_the_plot', () => {
    const center = point(500, 200);
    const whole = sampleDisc(center, 100, 100, [0, 2 * PI], null, PLOT);
    const want = PI * 100 * 100;
    expect(Math.abs(area(whole) - want) / want).toBeLessThan(0.002);
    // A disc spilling off the top keeps only the part inside.
    const cut = sampleDisc(point(500, -50), 100, 100, [0, 2 * PI], null, PLOT);
    expect(cut.every((pt) => pt.y >= -1e-3)).toBe(true);
    const segment = 100 ** 2 * Math.acos(0.5) - 50 * Math.sqrt(100 ** 2 - 50 ** 2);
    expect(Math.abs(area(cut) - segment) / segment).toBeLessThan(0.005);
    expect(sampleDisc(point(5000, 5000), 100, 100, [0, 2 * PI], null, PLOT)).toEqual([]);
  });

  it('a_pie_slice_and_a_half_disc_are_the_right_part_of_the_disc', () => {
    const center = point(500, 200);
    const half = sampleDisc(center, 100, 100, [FRAC_PI_2, PI + FRAC_PI_2], center, PLOT);
    expect(polygonContains(half, point(450, 200))).toBe(true);
    expect(polygonContains(half, point(550, 200))).toBe(false);
    const want = (PI * 100 * 100) / 2;
    expect(Math.abs(area(half) - want) / want).toBeLessThan(0.005);
    const quarter = sampleDisc(center, 100, 100, [0, FRAC_PI_2], center, PLOT);
    expect(Math.abs(area(quarter) - want / 2) / (want / 2)).toBeLessThan(0.005);
  });

  it('an_annulus_fills_the_ring_between_two_circles_and_nothing_else', () => {
    const center = point(500, 200);
    const outer = sampleDisc(center, 150, 150, [0, 2 * PI], null, PLOT);
    const inner = sampleDisc(center, 80, 80, [0, 2 * PI], null, PLOT);
    const ring = annulus(outer, inner);
    expect(polygonContains(ring, point(500 + 115, 200))).toBe(true);
    expect(polygonContains(ring, point(500, 200 - 120))).toBe(true);
    expect(polygonContains(ring, center)).toBe(false);
    expect(polygonContains(ring, point(500 + 40, 200))).toBe(false);
    expect(polygonContains(ring, point(500 + 170, 200))).toBe(false);
    expect(annulus(outer, [])).toEqual(outer);
    expect(annulus([], inner)).toEqual([]);
  });

  it('a_fan_band_covers_the_wedge_between_two_rays_and_no_more', () => {
    const origin = point(100, 300);
    const a = direction(0);
    const b = direction(-PI / 3);
    const band = fanBand(origin, a, b, PLOT);
    const inside = addPoints(origin, scaleVec(direction(-PI / 6), 300));
    expect(polygonContains(band, inside)).toBe(true);
    expect(polygonContains(band, addPoints(origin, scaleVec(direction(-1.4), 100)))).toBe(false);
    expect(polygonContains(band, addPoints(origin, point(300, 20)))).toBe(false);
    expect(band.every((pt) => rectContains(rectExpand(PLOT, 0.01), pt))).toBe(true);
    // Rays nearly opposite are still covered across the plot.
    const wide = fanBand(origin, direction(0.1), direction(-3), PLOT);
    expect(polygonContains(wide, point(300, 100))).toBe(true);
  });

  it('a_sweep_is_the_short_way_round_and_signed', () => {
    expect(Math.abs(sweep(0, FRAC_PI_2) - FRAC_PI_2)).toBeLessThan(1e-12);
    expect(Math.abs(sweep(0, 3 * FRAC_PI_2) + FRAC_PI_2)).toBeLessThan(1e-12);
    expect(Math.abs(sweep(FRAC_PI_4, -FRAC_PI_4) + FRAC_PI_2)).toBeLessThan(1e-12);
    expect(Math.abs(sweep(6, 0.1) - (0.1 - 6 + 2 * PI))).toBeLessThan(1e-12);
    // Half a turn is positive, never minus pi.
    expect(Math.abs(sweep(0, PI) - PI)).toBeLessThan(1e-12);
    expect(Math.abs(sweep(0, -PI) - PI)).toBeLessThan(1e-12);
  });

  it('sampling_stops_at_the_budget_however_wild_the_curve', () => {
    const wild = (t: number): Point =>
      point(Math.sin(t * 1000) * 500 + 500, Math.cos(t * 777) * 200 + 200);
    const runs = sampleCurve(wild, [0, 10], 512, PLOT, false);
    const count = runs.reduce((sum, run) => sum + run.length, 0);
    expect(count).toBeLessThanOrEqual(3 * MAX_CURVE_POINTS);
    const nothing = (): Point => point(Number.NaN, Number.NaN);
    expect(sampleCurve(nothing, [0, 1], 64, PLOT, false)).toEqual([]);
    expect(sampleCurve(wild, [1, 1], 64, PLOT, false)).toEqual([]);
  });
});
