// Ported from DegenView src/ui/drawing/geometry/annotation.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import {
  BUBBLE_ARC_STEPS,
  boxSize,
  bubble,
  COMMENT_TAIL,
  commentRect,
  FLAG_POLE,
  FLAG_SIZE,
  flag,
  PIN_HEIGHT,
  PIN_RADIUS,
  type Point,
  PRICE_LABEL_GAP,
  PRICE_LABEL_TAIL,
  pin,
  pinNoteRect,
  point,
  pointsEqual,
  priceLabelRect,
  type Rect,
  rectBottom,
  rectCenter,
  rectContains,
  rectContainsRect,
  rectExpand,
  rectLeft,
  rectRight,
  rectTop,
  subPoints,
  vecLength,
} from './index.ts';

function rect(x: number, y: number, width: number, height: number): Rect {
  return { x, y, width, height };
}

/** Whether the open segments `a`-`b` and `c`-`d` cross (touching ends do not count). */
function cross(a: Point, b: Point, c: Point, d: Point): boolean {
  const side = (p: Point, q: Point, r: Point): number =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = side(c, d, a);
  const d2 = side(c, d, b);
  const d3 = side(a, b, c);
  const d4 = side(a, b, d);
  return d1 * d2 < -1e-3 && d3 * d4 < -1e-3;
}

function isSimple(points: readonly Point[]): boolean {
  const count = points.length;
  for (let i = 0; i < count; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % count];
    if (!a || !b) continue;
    for (let j = i + 2; j < count; j += 1) {
      if (i === 0 && j === count - 1) {
        continue;
      }
      const c = points[j];
      const d = points[(j + 1) % count];
      if (!c || !d) continue;
      if (cross(a, b, c, d)) {
        return false;
      }
    }
  }
  return true;
}

describe('drawing/geometry annotation (DegenView ui/drawing/geometry/annotation.rs)', () => {
  it('a_box_fits_its_text_and_padding_and_never_shrinks_below_its_minimum', () => {
    expect(boxSize(point(40.2, 14.1), 5, point(0, 0))).toEqual(point(51, 25));
    expect(boxSize(point(1, 1), 5, point(30, 20))).toEqual(point(30, 20));
  });

  it('a_bubble_without_a_tip_is_a_rounded_rectangle_inside_its_rect', () => {
    const box = rect(10, 20, 80, 30);
    const outline = bubble(box, 6, null, 12);
    expect(outline).toHaveLength(4 * (BUBBLE_ARC_STEPS + 1));
    expect(outline.every((pt) => rectContains(rectExpand(box, 0.01), pt))).toBe(true);
    expect(isSimple(outline)).toBe(true);
    // A tip inside the box makes no tail either.
    expect(bubble(box, 6, rectCenter(box), 12)).toEqual(outline);
  });

  it('a_tail_reaches_its_tip_from_the_nearest_edge_without_crossing_the_outline', () => {
    const box = rect(100, 100, 90, 34);
    let count = 0;
    for (let xi = -6; xi <= 14; xi += 1) {
      for (let yi = -6; yi <= 10; yi += 1) {
        const tip = point(100 + xi * 20 - 40, 100 + yi * 17 - 40);
        if (rectContains(rectExpand(box, 0.5), tip)) {
          continue;
        }
        const outline = bubble(box, 6, tip, 12);
        expect(outline.some((pt) => pointsEqual(pt, tip))).toBe(true);
        expect(isSimple(outline)).toBe(true);
        // Only the tip is outside the rectangle.
        const outside = outline.filter((pt) => !rectContains(rectExpand(box, 0.01), pt)).length;
        expect(outside).toBe(1);
        count += 1;
      }
    }
    expect(count).toBeGreaterThan(200);
  });

  it('a_tail_slides_along_its_edge_but_stays_clear_of_the_corners', () => {
    const box = rect(0, 0, 100, 40);
    // Far to the left of a tip above: the tail is clamped to the first straight stretch.
    const outline = bubble(box, 8, point(-500, -30), 12);
    const base = outline.filter((pt) => pt.y === 0 && pt.x >= 0);
    expect(base.every((pt) => pt.x >= 8 - 0.01 && pt.x <= 92 + 0.01)).toBe(true);
    expect(isSimple(outline)).toBe(true);
    // A box too narrow for a tail between its corners has none rather than a broken one.
    const narrow = rect(0, 0, 14, 40);
    const narrowOutline = bubble(narrow, 8, point(7, -20), 12);
    expect(isSimple(narrowOutline)).toBe(true);
  });

  it('the_comment_and_the_price_label_point_at_their_anchor', () => {
    const tip = point(300, 200);
    const size = point(80, 30);
    const comment = commentRect(tip, size);
    expect(
      rectBottom(comment) < tip.y && rectLeft(comment) < tip.x && tip.x < rectRight(comment),
    ).toBe(true);
    const commentOutline = bubble(comment, 6, tip, COMMENT_TAIL);
    expect(commentOutline.some((pt) => pointsEqual(pt, tip)) && isSimple(commentOutline)).toBe(
      true,
    );
    const label = priceLabelRect(tip, size);
    expect(rectCenter(label).y).toBe(tip.y);
    expect(rectLeft(label) - tip.x).toBe(PRICE_LABEL_GAP);
    const labelOutline = bubble(label, 4, tip, PRICE_LABEL_TAIL);
    expect(labelOutline.some((pt) => pointsEqual(pt, tip)) && isSimple(labelOutline)).toBe(true);
    // The pointer leaves from the middle of the left edge.
    expect(labelOutline.some((pt) => pt.x === rectLeft(label) && pt.y < tip.y)).toBe(true);
    expect(labelOutline.some((pt) => pt.x === rectLeft(label) && pt.y > tip.y)).toBe(true);
  });

  it('a_flag_stands_on_its_anchor_and_flies_to_the_right', () => {
    const base = point(50, 80);
    const [[foot, top], cloth] = flag(base);
    expect(foot).toEqual(base);
    expect(top).toEqual(point(50, 80 - FLAG_POLE));
    expect(cloth[0]).toEqual(top);
    expect(
      cloth.every((pt) => pt.x >= base.x && pt.y >= top.y && pt.y <= top.y + FLAG_SIZE.y),
    ).toBe(true);
    expect(isSimple(cloth)).toBe(true);
  });

  it('a_pin_is_a_drop_with_its_point_on_the_anchor', () => {
    const tip = point(120, 200);
    const [drop, head] = pin(tip);
    expect(drop[0]).toEqual(tip);
    expect(head).toEqual(point(120, 200 - PIN_HEIGHT));
    // Every other point lies on the head's circle, none below the point.
    for (const pt of drop.slice(1)) {
      expect(Math.abs(vecLength(subPoints(pt, head)) - PIN_RADIUS)).toBeLessThan(0.01);
      expect(pt.y).toBeLessThanOrEqual(tip.y);
    }
    expect(isSimple(drop)).toBe(true);
  });

  it('a_pins_note_opens_above_it_and_stays_on_the_plot_and_off_the_pin', () => {
    const plot = rect(0, 0, 800, 500);
    const size = point(220, 60);
    const tip = point(400, 300);
    const note = pinNoteRect(tip, size, plot);
    expect(rectBottom(note)).toBeLessThan(tip.y - PIN_HEIGHT - PIN_RADIUS);
    expect(rectCenter(note).x).toBe(400);
    // Near the top there is no room above: it opens below the point.
    const low = pinNoteRect(point(400, 40), size, plot);
    expect(rectTop(low)).toBeGreaterThan(40);
    // Near either side it is slid back onto the plot.
    for (const x of [-50, 5, 795, 900]) {
      const slid = pinNoteRect(point(x, 300), size, plot);
      expect(rectLeft(slid) >= rectLeft(plot) && rectRight(slid) <= rectRight(plot)).toBe(true);
    }
    // A note wider than the plot is pinned to its left edge, not thrown off it.
    const wide = pinNoteRect(tip, point(900, 40), plot);
    expect(rectLeft(wide)).toBe(rectLeft(plot) + 4);
  });

  it('a_pins_note_taller_than_either_side_is_held_on_the_plot', () => {
    const plot = rect(0, 0, 800, 500);
    const cases: readonly (readonly [Point, number])[] = [
      [point(400, 250), 460],
      [point(400, 100), 700],
      [point(400, 450), 700],
      [point(400, 250), 300],
    ];
    for (const [tip, height] of cases) {
      const note = pinNoteRect(tip, point(220, height), plot);
      expect(rectContainsRect(plot, note)).toBe(true);
    }
  });
});
