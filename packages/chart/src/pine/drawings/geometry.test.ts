// Ported from DegenView src/ui/pine/geometry.rs and src/pine/outputs/mod.rs (GPL-3.0-only).
// The drawing objects' geometry tests of geometry.rs (its series, range and marker tests are
// K-05's, in `pine/series/series.test.ts`), and `table_position_parts` from outputs/mod.rs.
import type { TableCell } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import type { Point } from '../../api/index.ts';
import {
  arrowhead,
  boxTextPlacement,
  cellRect,
  extendedLine,
  gridLines,
  labelLayout,
  measureTable,
  polylinePoints,
  rectCenter,
  rectFromCenterSize,
  type Size2,
  tableHorizontal,
  tableOrigin,
  tableSize,
  tableVertical,
} from './geometry.ts';

const pos = (x: number, y: number): Point => ({ x, y });

function table(columns: number, rows: number, cells: TableCell[]) {
  return { columns, rows, cells };
}

function cell(column: number, row: number, text: string): TableCell {
  return {
    column,
    row,
    text,
    textColor: 0,
    backgroundColor: null,
    textSize: 'normal',
    columnSpan: 1,
    rowSpan: 1,
    textHorizontalAlign: 'center',
    textVerticalAlign: 'center',
    width: 0,
    height: 0,
    tooltip: null,
  };
}

const measure = (text: string, font: number): Size2 => ({
  width: ([...text].length * font) / 2,
  height: font,
});

describe('Pine drawing geometry (DegenView src/ui/pine/geometry.rs)', () => {
  it('an_arrowhead_points_along_the_line', () => {
    const head = arrowhead(pos(10, 0), pos(0, 0), 4, 2);
    expect(head).not.toBeNull();
    expect(head?.[0]).toEqual(pos(10, 0));
    expect(head?.[1]).toEqual(pos(6, 2));
    expect(head?.[2]).toEqual(pos(6, -2));
    expect(arrowhead(pos(0, 0), pos(0, 0), 4, 2)).toBeNull();
  });

  it('extended_lines_follow_their_slope_to_the_plots_edges', () => {
    const rect = { x: 0, y: 0, width: 100, height: 100 };
    const [a, b] = [pos(40, 40), pos(60, 50)];
    expect(extendedLine(a, b, 'none', rect)).toEqual([a, b]);
    const [left, right] = extendedLine(a, b, 'both', rect);
    expect(left).toEqual(pos(0, 20));
    expect(right).toEqual(pos(100, 70));
    // The order of the ends does not matter.
    expect(extendedLine(b, a, 'right', rect)).toEqual([a, pos(100, 70)]);
    const vertical = [pos(5, 0), pos(5, 9)] as const;
    expect(extendedLine(vertical[0], vertical[1], 'both', rect)).toEqual(vertical);
  });

  it('straight_polylines_keep_their_points_and_curves_pass_through_them', () => {
    const points = [pos(0, 0), pos(10, 10), pos(20, 0)];
    expect(polylinePoints(points, false, false)).toEqual(points);
    expect(polylinePoints(points.slice(0, 2), true, false)).toEqual(points.slice(0, 2));
    const curve = polylinePoints(points, true, false);
    expect(curve).toHaveLength(1 + 2 * 12);
    expect(curve[0]).toEqual(points[0]);
    // The spline passes through each point.
    expect(curve[12]).toEqual(points[1]);
    expect(curve[24]).toEqual(points[2]);
    const closed = polylinePoints(points, true, true);
    expect(closed).toHaveLength(1 + 3 * 12);
    // It wraps to the start.
    expect(Math.abs((closed.at(-1)?.x ?? Number.NaN) - 0)).toBeLessThan(1e-4);
    expect(polylinePoints([], true, false)).toEqual([]);
  });

  it('box_text_anchors_to_the_aligned_edge', () => {
    const rect = { x: 10, y: 20, width: 100, height: 50 };
    let placed = boxTextPlacement(rect, 'left', 'top', 4);
    expect(placed.point).toEqual(pos(14, 24));
    expect(placed.anchor).toEqual({ x: 'min', y: 'min' });
    placed = boxTextPlacement(rect, 'right', 'bottom', 4);
    expect(placed.point).toEqual(pos(106, 66));
    expect(placed.anchor).toEqual({ x: 'max', y: 'max' });
    placed = boxTextPlacement(rect, 'center', 'center', 4);
    expect(placed.point).toEqual(rectCenter(rect));
    expect(placed.anchor).toEqual({ x: 'center', y: 'center' });
  });

  it('label_down_sits_above_its_anchor_with_a_pointer', () => {
    const anchor = pos(100, 100);
    const size = { width: 40, height: 20 };
    const layout = labelLayout('label_down', anchor, size, 5);
    expect(layout.body).toEqual({ x: 80, y: 75, width: 40, height: 20 });
    expect(layout.shape).toEqual({ kind: 'bubble', pointer: [pos(95, 95), anchor, pos(105, 95)] });
    // label_up hangs below the anchor.
    expect(labelLayout('label_up', anchor, size, 5).body.y).toBe(105);
    const left = labelLayout('label_left', anchor, size, 5);
    expect([left.body.x, left.body.y]).toEqual([105, 90]);
    const right = labelLayout('label_right', anchor, size, 5);
    expect(right.body.x + right.body.width).toBe(95);
  });

  it('corner_labels_anchor_a_corner_of_the_bubble', () => {
    const anchor = pos(50, 50);
    const size = { width: 30, height: 10 };
    const upperLeft = labelLayout('label_upper_left', anchor, size, 4);
    expect([upperLeft.body.x, upperLeft.body.y]).toEqual([50, 50]);
    expect(upperLeft.shape).toEqual({
      kind: 'bubble',
      pointer: [pos(54, 50), anchor, pos(50, 54)],
    });
    const lowerRight = labelLayout('label_lower_right', anchor, size, 4);
    expect([
      lowerRight.body.x + lowerRight.body.width,
      lowerRight.body.y + lowerRight.body.height,
    ]).toEqual([50, 50]);
  });

  it('plain_shapes_centre_on_the_anchor', () => {
    const anchor = pos(50, 50);
    const size = { width: 30, height: 40 };
    const square = labelLayout('square', anchor, size, 4);
    expect(rectCenter(square.body)).toEqual(anchor);
    expect(square.shape).toEqual({ kind: 'rectangle' });
    // The diameter is the text's diagonal.
    expect(labelLayout('circle', anchor, size, 4).body.width).toBe(50);
    const diamond = labelLayout('diamond', anchor, size, 4);
    expect([diamond.body.width, diamond.body.height]).toEqual([60, 80]);
    expect(labelLayout('none', anchor, size, 4).shape).toEqual({ kind: 'text_only' });
    expect(labelLayout('label_center', anchor, size, 4).shape).toEqual({
      kind: 'bubble',
      pointer: [],
    });
  });

  it('marker_labels_put_a_glyph_on_the_anchor_and_the_text_beside_it', () => {
    const anchor = pos(50, 50);
    const size = { width: 30, height: 12 };
    const down = labelLayout('triangle_down', anchor, size, 4);
    expect(down.shape).toEqual({ kind: 'marker', glyph: 'triangle_down' });
    expect(down.glyph).toEqual(rectFromCenterSize(anchor, { width: 12, height: 12 }));
    // Text above the glyph.
    expect(down.body.y + down.body.height).toBe(44);
    const up = labelLayout('arrow_up', anchor, size, 4);
    // Text below the glyph.
    expect(up.body.y).toBe(56);
    expect(up.shape).toEqual({ kind: 'marker', glyph: 'arrow_up' });
  });

  it('a_table_grid_is_as_wide_as_its_widest_cell_in_each_column', () => {
    const t = table(2, 2, [cell(0, 0, 'ab'), cell(0, 1, 'abcd'), cell(1, 0, 'x'), cell(1, 1, '')]);
    const layout = measureTable(t, { width: 400, height: 300 }, measure);
    expect(layout.widths).toEqual([24 + 12, 6 + 12]);
    expect(layout.heights).toEqual([12 + 6, 12 + 6]);
    expect(tableSize(layout)).toEqual({ width: 54, height: 36 });
    const wide = { ...cell(0, 0, 'a'), width: 50, height: 10 };
    const minimums = measureTable(table(1, 1, [wide]), { width: 400, height: 300 }, measure);
    // Percent minimums.
    expect([minimums.widths[0], minimums.heights[0]]).toEqual([200, 30]);
  });

  it('a_merged_cell_widens_only_the_last_column_it_spans_and_only_when_needed', () => {
    const merged = { ...cell(0, 0, 'a long merged heading'), columnSpan: 2 };
    const t = table(2, 1, [merged]);
    const layout = measureTable(t, { width: 400, height: 300 }, measure);
    expect(layout.widths).toEqual([0, 21 * 6 + 12]);
    const roomy = table(2, 1, [merged, cell(0, 0, 'x')]);
    const roomyLayout = measureTable(roomy, { width: 400, height: 300 }, () => ({
      width: 10,
      height: 12,
    }));
    // The text already fits: nothing widens.
    expect(roomyLayout.widths).toEqual([22, 0 + 0]);
    const rect = cellRect(layout, merged, pos(5, 5));
    expect(rect.width).toBe(layout.widths.reduce((total, width) => total + width, 0));
  });

  it('tables_pin_to_the_corner_or_edge_they_name', () => {
    const area = { x: 8, y: 8, width: 200, height: 100 };
    const size = { width: 40, height: 20 };
    expect(tableOrigin(size, 'top_left', area)).toEqual(pos(8, 8));
    expect(tableOrigin(size, 'top_right', area)).toEqual(pos(168, 8));
    expect(tableOrigin(size, 'middle_center', area)).toEqual(pos(88, 48));
    expect(tableOrigin(size, 'bottom_right', area)).toEqual(pos(168, 88));
  });

  it('grid_separators_skip_the_stretches_through_merged_cells', () => {
    const merged = { ...cell(0, 0, 'head'), columnSpan: 2 };
    const t = table(2, 2, [merged, cell(0, 1, 'a'), cell(1, 1, 'b')]);
    const layout = { widths: [10, 10], heights: [5, 5] };
    const frame = { x: 0, y: 0, ...tableSize(layout) };
    const lines = gridLines(t, layout, frame);
    // The column boundary at x = 10 runs only through the second row; the row boundary at y = 5
    // is complete (nothing merges across rows).
    expect(lines).toContainEqual([pos(10, 5), pos(10, 10)]);
    expect(lines).not.toContainEqual([pos(10, 0), pos(10, 5)]);
    expect(lines).toContainEqual([pos(0, 5), pos(10, 5)]);
    expect(lines).toContainEqual([pos(10, 5), pos(20, 5)]);
    expect(lines).toHaveLength(3);
  });
});

describe('Pine output helpers (DegenView src/pine/outputs/mod.rs)', () => {
  it('table_position_parts', () => {
    expect(tableVertical('top_left')).toBe('top');
    expect(tableHorizontal('top_left')).toBe('left');
    expect(tableVertical('middle_center')).toBe('middle');
    expect(tableHorizontal('bottom_right')).toBe('right');
  });
});

describe('Table layout beyond the ported cases', () => {
  it('pins a table in each of the 9 positions, its frame inside the area', () => {
    const area = { x: 8, y: 8, width: 184, height: 84 };
    const size = { width: 40, height: 20 };
    const expected = {
      top_left: [8, 8],
      top_center: [80, 8],
      top_right: [152, 8],
      middle_left: [8, 40],
      middle_center: [80, 40],
      middle_right: [152, 40],
      bottom_left: [8, 72],
      bottom_center: [80, 72],
      bottom_right: [152, 72],
    } as const;
    for (const [position, [x, y]] of Object.entries(expected)) {
      expect(tableOrigin(size, position as keyof typeof expected, area), position).toEqual(
        pos(x, y),
      );
    }
  });

  it('a cell spanning rows and columns covers them all, clamped to the grid', () => {
    const layout = { widths: [10, 20, 30], heights: [5, 6, 7] };
    const span = { column: 1, row: 1, columnSpan: 2, rowSpan: 2 };
    expect(cellRect(layout, span, pos(100, 200))).toEqual({
      x: 110,
      y: 205,
      width: 50,
      height: 13,
    });
    // A span past the grid's edge stops at it.
    expect(cellRect(layout, { ...span, columnSpan: 9, rowSpan: 9 }, pos(0, 0))).toEqual({
      x: 10,
      y: 5,
      width: 50,
      height: 13,
    });
  });

  it('a merged cell across rows widens only its last row, and skips the row separator inside', () => {
    const merged = { ...cell(0, 0, 'tall'), rowSpan: 2 };
    const tall = (text: string, font: number): Size2 => ({
      width: text.length * font,
      height: text === 'tall' ? 60 : font,
    });
    const t = table(2, 2, [merged, cell(1, 0, 'a'), cell(1, 1, 'b')]);
    const layout = measureTable(t, { width: 400, height: 300 }, tall);
    // Rows 0 and 1 are 18 high from column 1; the merged cell needs 66 over both.
    expect(layout.heights).toEqual([18, 18 + (66 - 36)]);
    const lines = gridLines(t, layout, { x: 0, y: 0, ...tableSize(layout) });
    const rowBoundary = lines.filter(([from, to]) => from.y === 18 && to.y === 18);
    // The row separator runs only under column 1.
    expect(rowBoundary).toEqual([
      [pos(layout.widths[0] ?? 0, 18), pos(tableSize(layout).width, 18)],
    ]);
  });

  it("a merged cell's right edge keeps its separator; only those inside it are left out", () => {
    const merged = { ...cell(0, 0, 'head'), columnSpan: 2 };
    const t = table(3, 2, [merged, cell(2, 0, 'c')]);
    const layout = { widths: [10, 10, 10], heights: [5, 5] };
    const lines = gridLines(t, layout, { x: 0, y: 0, ...tableSize(layout) });
    expect(lines).not.toContainEqual([pos(10, 0), pos(10, 5)]);
    expect(lines).toContainEqual([pos(20, 0), pos(20, 5)]);
  });

  it('a cell out of the grid and an na width are measured as nothing', () => {
    const outside = cell(5, 0, 'far');
    const noWidth = { ...cell(0, 0, 'ab'), width: null, height: Number.NaN };
    const layout = measureTable(
      table(1, 1, [outside, noWidth]),
      { width: 400, height: 300 },
      measure,
    );
    expect(layout).toEqual({ widths: [24], heights: [18] });
  });
});
