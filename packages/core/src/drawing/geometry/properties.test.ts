// Property-based tests for @md/core/drawing/geometry invariants.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  clipPolygon,
  clipSegment,
  distanceToPolyline,
  fillEvenOdd,
  lineInRect,
  type Point,
  point,
  pointDistance,
  positionStats,
  type Rect,
  rectContains,
  rectExpand,
  retracementPrice,
  signedArea2,
  simplify,
  trapezoidArea,
} from './index.ts';

const coord = fc.double({ min: -5_000, max: 5_000, noNaN: true, noDefaultInfinity: true });
const pointArb: fc.Arbitrary<Point> = fc.record({ x: coord, y: coord });
const rectArb: fc.Arbitrary<Rect> = fc.record({
  x: fc.double({ min: -1_000, max: 1_000, noNaN: true, noDefaultInfinity: true }),
  y: fc.double({ min: -1_000, max: 1_000, noNaN: true, noDefaultInfinity: true }),
  width: fc.double({ min: 1, max: 2_000, noNaN: true, noDefaultInfinity: true }),
  height: fc.double({ min: 1, max: 2_000, noNaN: true, noDefaultInfinity: true }),
});

describe('drawing/geometry properties', () => {
  it('lineInRect always returns endpoints inside rect and matches clipSegment on bounded segments', () => {
    fc.assert(
      fc.property(
        pointArb,
        pointArb,
        rectArb,
        fc.boolean(),
        fc.boolean(),
        (a, b, rect, before, after) => {
          const clipped = lineInRect(a, b, rect, before, after);
          if (clipped !== null) {
            const padded = rectExpand(rect, 1e-6);
            expect(rectContains(padded, clipped[0])).toBe(true);
            expect(rectContains(padded, clipped[1])).toBe(true);
          }
          if (!before && !after && pointDistance(a, b) > 0) {
            const seg = clipSegment(a, b, rect);
            if (clipped === null) {
              expect(seg).toBeNull();
            } else {
              expect(seg).not.toBeNull();
              if (seg) {
                expect(pointDistance(clipped[0], seg[0])).toBeLessThan(1e-6);
                expect(pointDistance(clipped[1], seg[1])).toBeLessThan(1e-6);
              }
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('clipPolygon keeps every vertex inside rect and never increases convex area', () => {
    fc.assert(
      fc.property(pointArb, pointArb, pointArb, rectArb, (a, b, c, rect) => {
        const tri = [a, b, c];
        const clipped = clipPolygon(tri, rect);
        const padded = rectExpand(rect, 1e-5);
        for (const pt of clipped) {
          expect(rectContains(padded, pt)).toBe(true);
        }
        const origArea = Math.abs(signedArea2(tri)) / 2;
        const clipArea = Math.abs(signedArea2(clipped)) / 2;
        expect(clipArea).toBeLessThanOrEqual(origArea + 1e-4);
        expect(clipArea).toBeLessThanOrEqual(rect.width * rect.height + 1e-4);
      }),
      { numRuns: 200 },
    );
  });

  it('fillEvenOdd preserves triangle area regardless of winding order', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 5, max: 300, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 5, max: 300, noNaN: true, noDefaultInfinity: true }),
        (x, y, w, h) => {
          const tri = [point(x, y), point(x + w, y), point(x, y + h)];
          const expected = (w * h) / 2;
          const cwArea = trapezoidArea(fillEvenOdd(tri));
          const ccwArea = trapezoidArea(fillEvenOdd(tri.slice().reverse()));
          expect(Math.abs(cwArea - expected)).toBeLessThan(1e-2);
          expect(Math.abs(ccwArea - expected)).toBeLessThan(1e-2);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('retracementPrice is exact at endpoints and geometric mean at 0.5 on log scale', () => {
    const pos = fc.double({ min: 1e-3, max: 1e6, noNaN: true, noDefaultInfinity: true });
    fc.assert(
      fc.property(pos, pos, (start, end) => {
        const at0 = retracementPrice(start, end, 0, true);
        const at1 = retracementPrice(start, end, 1, true);
        const mid = retracementPrice(start, end, 0.5, true);
        expect(at0).not.toBeNull();
        expect(at1).not.toBeNull();
        expect(mid).not.toBeNull();
        if (at0 === null || at1 === null || mid === null) return;
        expect(Math.abs(at0 - end) / Math.max(1, end)).toBeLessThan(1e-11);
        expect(Math.abs(at1 - start) / Math.max(1, start)).toBeLessThan(1e-11);
        const geom = Math.sqrt(start * end);
        expect(Math.abs(mid - geom) / Math.max(1, geom)).toBeLessThan(1e-11);
      }),
      { numRuns: 200 },
    );
  });

  it('positionStats is mirror-symmetric between long and short', () => {
    const entryArb = fc.double({ min: 50, max: 10_000, noNaN: true, noDefaultInfinity: true });
    const distArb = fc.double({ min: 0.5, max: 40, noNaN: true, noDefaultInfinity: true });
    fc.assert(
      fc.property(entryArb, distArb, distArb, (entry, stopDist, targetDist) => {
        const s = {
          account: 10_000,
          lot: 1,
          risk: 2,
          riskIsPercent: true,
          leverage: 5,
          pointValue: 1,
          qtyPrecision: 4,
        };
        const long = positionStats('long', entry, entry - stopDist, entry + targetDist, s);
        const short = positionStats('short', entry, entry + stopDist, entry - targetDist, s);
        expect(Math.abs(long.targetDistance - short.targetDistance)).toBeLessThan(1e-9);
        expect(Math.abs(long.stopDistance - short.stopDistance)).toBeLessThan(1e-9);
        expect(long.quantity).toBe(short.quantity);
        if (long.riskReward !== null && short.riskReward !== null) {
          expect(Math.abs(long.riskReward - short.riskReward)).toBeLessThan(1e-9);
        }
        if (long.profit !== null && short.profit !== null) {
          expect(Math.abs(long.profit - short.profit)).toBeLessThan(1e-6);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('simplify preserves endpoints and keeps every original point within epsilon', () => {
    const polylineArb = fc.array(
      fc.record({
        x: fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
        y: fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
      }),
      { minLength: 2, maxLength: 50 },
    );
    const epsArb = fc.double({ min: 0.1, max: 20, noNaN: true, noDefaultInfinity: true });
    fc.assert(
      fc.property(polylineArb, epsArb, (points, epsilon) => {
        const kept = simplify(points, epsilon);
        expect(kept.length).toBeGreaterThanOrEqual(2);
        expect(kept.length).toBeLessThanOrEqual(points.length);
        expect(kept[0]).toEqual(points[0]);
        expect(kept[kept.length - 1]).toEqual(points[points.length - 1]);
        for (const pt of points) {
          expect(distanceToPolyline(pt, kept, false)).toBeLessThanOrEqual(epsilon + 1e-6);
        }
      }),
      { numRuns: 150 },
    );
  });
});
