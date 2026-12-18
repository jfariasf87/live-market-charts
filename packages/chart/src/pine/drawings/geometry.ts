// Ported from DegenView src/ui/pine/geometry.rs (`arrowhead`, `extended_line`, `polyline_points`,
// `box_text_placement`, `label_layout`, the table layout) and src/pine/outputs/mod.rs
// (`TablePosition::horizontal`, `TablePosition::vertical`) (GPL-3.0-only).
// Pure geometry for a script's drawing objects: where a line's arrowheads and extensions go, the
// points of a curved polyline, where a box's text sits, a label's bubble, pointer and glyph for
// each `label.style_*`, and a table's grid. Nothing here paints; the painters and tests share it.
import type {
  LabelStyle,
  LineExtend,
  TableCell,
  TablePosition,
  TextAlign,
} from '@md/protocol/pine';
import type { Point, Rect } from '../../api/index.ts';
import { extendsLeft, extendsRight, fontSize } from '../series/geometry.ts';

// MARK: Rectangles

/** A width and a height, in CSS pixels. */
export interface Size2 {
  readonly width: number;
  readonly height: number;
}

/** The rectangle from `min` to `max` (egui's `Rect::from_min_max`). */
export function rectFromMinMax(min: Point, max: Point): Rect {
  return { x: min.x, y: min.y, width: max.x - min.x, height: max.y - min.y };
}

/** The rectangle of `size` centred on `centre` (egui's `Rect::from_center_size`). */
export function rectFromCenterSize(centre: Point, size: Size2): Rect {
  return {
    x: centre.x - size.width / 2,
    y: centre.y - size.height / 2,
    width: size.width,
    height: size.height,
  };
}

export function rectCenter(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** The smallest rectangle holding both (egui's `Rect::union`). */
export function rectUnion(a: Rect, b: Rect): Rect {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  return rectFromMinMax(
    { x: minX, y: minY },
    { x: Math.max(a.x + a.width, b.x + b.width), y: Math.max(a.y + a.height, b.y + b.height) },
  );
}

/** `rect` grown to hold `point` (egui's `Rect::extend_with`). */
export function rectExtendWith(rect: Rect, point: Point): Rect {
  return rectFromMinMax(
    { x: Math.min(rect.x, point.x), y: Math.min(rect.y, point.y) },
    {
      x: Math.max(rect.x + rect.width, point.x),
      y: Math.max(rect.y + rect.height, point.y),
    },
  );
}

/**
 * Where both overlap (egui's `Rect::intersect`); its width or height is negative when they do
 * not, which `rectIsPositive` reads.
 */
export function rectIntersect(a: Rect, b: Rect): Rect {
  return rectFromMinMax(
    { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
    { x: Math.min(a.x + a.width, b.x + b.width), y: Math.min(a.y + a.height, b.y + b.height) },
  );
}

/** Whether `rect` has an inside (egui's `Rect::is_positive`). */
export function rectIsPositive(rect: Rect): boolean {
  return rect.width > 0 && rect.height > 0;
}

/** `rect` with every edge moved in by `by` (egui's `Rect::shrink`). */
export function rectShrink(rect: Rect, by: number): Rect {
  return {
    x: rect.x + by,
    y: rect.y + by,
    width: rect.width - 2 * by,
    height: rect.height - 2 * by,
  };
}

// MARK: Lines

/** The triangle of an arrowhead at `tip` for a line arriving from `origin` (`arrowhead`). */
export function arrowhead(
  tip: Point,
  origin: Point,
  length: number,
  halfWidth: number,
): readonly [Point, Point, Point] | null {
  const dx = tip.x - origin.x;
  const dy = tip.y - origin.y;
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (distance <= 0) return null;
  const ux = dx / distance;
  const uy = dy / distance;
  const base = { x: tip.x - ux * length, y: tip.y - uy * length };
  return [
    tip,
    { x: base.x - uy * halfWidth, y: base.y + ux * halfWidth },
    { x: base.x + uy * halfWidth, y: base.y - ux * halfWidth },
  ];
}

/**
 * A line's ends, pushed out to `rect`'s edges along its slope where it extends left or right
 * (`extended_line`); the left end comes first. A vertical line never extends.
 */
export function extendedLine(
  a: Point,
  b: Point,
  extend: LineExtend,
  rect: Rect,
): readonly [Point, Point] {
  if (a.x === b.x) return [a, b];
  const slope = (b.y - a.y) / (b.x - a.x);
  let [left, right] = a.x < b.x ? [a, b] : [b, a];
  if (extendsLeft(extend)) {
    left = { x: rect.x, y: left.y - slope * (left.x - rect.x) };
  }
  if (extendsRight(extend)) {
    const edge = rect.x + rect.width;
    right = { x: edge, y: right.y + slope * (edge - right.x) };
  }
  return [left, right];
}

/** Bézier steps per span of a curved polyline. */
const CURVE_SEGMENTS = 12;

/**
 * The points of a polyline (`polyline_points`): straight, or with `curved` a Catmull-Rom spline
 * through every point, flattened to short segments. A closed path wraps around, so the curve is
 * smooth at the joint.
 */
export function polylinePoints(
  points: readonly Point[],
  curved: boolean,
  closed: boolean,
): Point[] {
  const first = points[0];
  if (first === undefined || !curved || points.length <= 2) return [...points];
  const count = points.length;
  const point = (index: number): Point => {
    const at = closed ? ((index % count) + count) % count : Math.min(Math.max(index, 0), count - 1);
    return points[at] ?? first;
  };
  const spans = closed ? count : count - 1;
  const path: Point[] = [first];
  for (let index = 0; index < spans; index += 1) {
    const p0 = point(index - 1);
    const p1 = point(index);
    const p2 = point(index + 1);
    const p3 = point(index + 2);
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
    for (let step = 1; step <= CURVE_SEGMENTS; step += 1) {
      const t = step / CURVE_SEGMENTS;
      const u = 1 - t;
      path.push({
        x: u * u * u * p1.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p2.x,
        y: u * u * u * p1.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p2.y,
      });
    }
  }
  return path;
}

// MARK: Text placement

/** Which part of a text block sits on its point, along one axis (egui's `Align`). */
export type Align = 'min' | 'center' | 'max';

/** Which part of a text block sits on its point (egui's `Align2`). */
export interface Anchor2 {
  readonly x: Align;
  readonly y: Align;
}

export const CENTER_CENTER: Anchor2 = { x: 'center', y: 'center' };

/**
 * Where a box's (or a table cell's) text is drawn and which part of the text sits on that point
 * (`box_text_placement`): `margin` in from the edge it is aligned to, else the centre.
 */
export function boxTextPlacement(
  rect: Rect,
  horizontal: TextAlign,
  vertical: TextAlign,
  margin: number,
): { readonly point: Point; readonly anchor: Anchor2 } {
  const centre = rectCenter(rect);
  const [x, anchorX]: [number, Align] =
    horizontal === 'left'
      ? [rect.x + margin, 'min']
      : horizontal === 'right'
        ? [rect.x + rect.width - margin, 'max']
        : [centre.x, 'center'];
  const [y, anchorY]: [number, Align] =
    vertical === 'top'
      ? [rect.y + margin, 'min']
      : vertical === 'bottom'
        ? [rect.y + rect.height - margin, 'max']
        : [centre.y, 'center'];
  return { point: { x, y }, anchor: { x: anchorX, y: anchorY } };
}

// MARK: Labels

/** A glyph the marker label styles draw at the anchor (`LabelGlyph`). */
export type LabelGlyph =
  | 'cross'
  | 'xcross'
  | 'triangle_up'
  | 'triangle_down'
  | 'arrow_up'
  | 'arrow_down'
  | 'flag';

/** What a label is drawn as behind its text (`LabelShape`). */
export type LabelShape =
  /** A rounded rectangle, with a pointer (three points ending at the anchor) or none. */
  | { readonly kind: 'bubble'; readonly pointer: readonly Point[] }
  | { readonly kind: 'ellipse' }
  | { readonly kind: 'rectangle' }
  | { readonly kind: 'diamond' }
  /** A glyph in `LabelLayout.glyph`, with the text beside it. */
  | { readonly kind: 'marker'; readonly glyph: LabelGlyph }
  /** No bubble, no glyph. */
  | { readonly kind: 'text_only' };

/** Where a label sits (`LabelLayout`). */
export interface LabelLayout {
  /** The rectangle the text is centred in, and for bubbles and shapes the filled area. */
  readonly body: Rect;
  readonly shape: LabelShape;
  readonly glyph: Rect | null;
}

/**
 * Where a label's text and shape sit around its anchor, for each `label.style_*` (`label_layout`).
 * `size` is the text plus padding; `pointer` the half-width and length of a bubble's pointer.
 */
export function labelLayout(
  style: LabelStyle,
  anchor: Point,
  size: Size2,
  pointer: number,
): LabelLayout {
  const p = pointer;
  const rect = (x: number, y: number): Rect => ({ x, y, width: size.width, height: size.height });
  const vertical = (baseY: number): LabelShape => ({
    kind: 'bubble',
    pointer: [{ x: anchor.x - p, y: baseY }, anchor, { x: anchor.x + p, y: baseY }],
  });
  const horizontal = (baseX: number): LabelShape => ({
    kind: 'bubble',
    pointer: [{ x: baseX, y: anchor.y - p }, anchor, { x: baseX, y: anchor.y + p }],
  });
  const centred = rect(anchor.x - size.width / 2, anchor.y - size.height / 2);
  const simple = (body: Rect, shape: LabelShape): LabelLayout => ({ body, shape, glyph: null });
  switch (style) {
    case 'label_down': {
      const body = rect(anchor.x - size.width / 2, anchor.y - p - size.height);
      return simple(body, vertical(body.y + body.height));
    }
    case 'label_up': {
      const body = rect(anchor.x - size.width / 2, anchor.y + p);
      return simple(body, vertical(body.y));
    }
    case 'label_left': {
      const body = rect(anchor.x + p, anchor.y - size.height / 2);
      return simple(body, horizontal(body.x));
    }
    case 'label_right': {
      const body = rect(anchor.x - p - size.width, anchor.y - size.height / 2);
      return simple(body, horizontal(body.x + body.width));
    }
    case 'label_lower_left':
    case 'label_lower_right':
    case 'label_upper_left':
    case 'label_upper_right':
      return corner(style, anchor, size, p);
    case 'label_center':
      return simple(centred, { kind: 'bubble', pointer: [] });
    case 'none':
    case 'text_outline':
      return simple(centred, { kind: 'text_only' });
    case 'circle': {
      // A circle that holds the text: its diameter is the text's diagonal.
      const diameter = Math.sqrt(size.width * size.width + size.height * size.height);
      const body = rectFromCenterSize(rectCenter(centred), { width: diameter, height: diameter });
      return simple(body, { kind: 'ellipse' });
    }
    case 'square':
      return simple(centred, { kind: 'rectangle' });
    case 'diamond': {
      // The diamond's corners reach the edges of a rectangle twice as large as the text needs.
      const body = rectFromCenterSize(rectCenter(centred), {
        width: size.width * 2,
        height: size.height * 2,
      });
      return simple(body, { kind: 'diamond' });
    }
    case 'cross':
    case 'xcross':
    case 'flag':
    case 'triangle_down':
    case 'arrow_down':
      return markerLayout(style, anchor, size, true);
    case 'triangle_up':
    case 'arrow_up':
      return markerLayout(style, anchor, size, false);
  }
}

/** The anchor is a corner of the bubble, with a pointer there (`corner`). */
function corner(style: LabelStyle, anchor: Point, size: Size2, p: number): LabelLayout {
  const leftEdge = style === 'label_lower_left' || style === 'label_upper_left';
  const top = style === 'label_upper_left' || style === 'label_upper_right';
  const origin = {
    x: leftEdge ? anchor.x : anchor.x - size.width,
    y: top ? anchor.y : anchor.y - size.height,
  };
  const horizontal = { x: anchor.x + (leftEdge ? p : -p), y: anchor.y };
  const vertical = { x: anchor.x, y: anchor.y + (top ? p : -p) };
  return {
    body: { ...origin, width: size.width, height: size.height },
    shape: { kind: 'bubble', pointer: [horizontal, anchor, vertical] },
    glyph: null,
  };
}

/** The glyph each marker label style draws. */
const MARKER_GLYPHS: Partial<Record<LabelStyle, LabelGlyph>> = {
  cross: 'cross',
  xcross: 'xcross',
  flag: 'flag',
  triangle_down: 'triangle_down',
  triangle_up: 'triangle_up',
  arrow_down: 'arrow_down',
  arrow_up: 'arrow_up',
};

/**
 * A glyph centred on the anchor, as tall as the text line, with the text above or below it
 * (`marker_layout`).
 */
function markerLayout(
  style: LabelStyle,
  anchor: Point,
  size: Size2,
  textAbove: boolean,
): LabelLayout {
  const side = size.height;
  const glyph = rectFromCenterSize(anchor, { width: side, height: side });
  const originY = textAbove ? glyph.y - size.height : glyph.y + glyph.height;
  const body = { x: anchor.x - size.width / 2, y: originY, width: size.width, height: size.height };
  const marker = MARKER_GLYPHS[style] ?? 'arrow_up';
  return { body, shape: { kind: 'marker', glyph: marker }, glyph };
}

// MARK: Tables

/** The padding a table cell adds around its text (`CELL_PADDING`). */
export const CELL_PADDING = { x: 12, y: 6 } as const;
/** The gap between a table and the plot's edge (`TABLE_MARGIN`). */
export const TABLE_MARGIN = 8;

/** A table's column widths and row heights, from its measured cells (`TableLayout`). */
export interface TableLayout {
  readonly widths: readonly number[];
  readonly heights: readonly number[];
}

function sum(values: readonly number[], from = 0, to = values.length): number {
  let total = 0;
  for (let index = from; index < to; index += 1) total += values[index] ?? 0;
  return total;
}

/** The whole grid's size (`TableLayout::size`). */
export function tableSize(layout: TableLayout): Size2 {
  return { width: sum(layout.widths), height: sum(layout.heights) };
}

/** Where `cell` sits, covering every column and row it spans (`TableLayout::rect_of`). */
export function cellRect(
  layout: TableLayout,
  cell: Pick<TableCell, 'column' | 'row' | 'columnSpan' | 'rowSpan'>,
  origin: Point,
): Rect {
  const columns = layout.widths.length;
  const rows = layout.heights.length;
  const lastColumn = Math.min(cell.column + cell.columnSpan, columns);
  const lastRow = Math.min(cell.row + cell.rowSpan, rows);
  const firstColumn = Math.min(cell.column, columns);
  const firstRow = Math.min(cell.row, rows);
  return {
    x: origin.x + sum(layout.widths, 0, firstColumn),
    y: origin.y + sum(layout.heights, 0, firstRow),
    width: sum(layout.widths, firstColumn, Math.max(lastColumn, firstColumn)),
    height: sum(layout.heights, firstRow, Math.max(lastRow, firstRow)),
  };
}

/** A table as its layout reads it. */
export type MeasuredTable = {
  readonly columns: number;
  readonly rows: number;
  readonly cells: readonly TableCell[];
};

/**
 * A cell's `width` or `height` minimum as a share of `extent`: a percentage, `na` and 0 asking for
 * none.
 */
function minimum(extent: number, percent: number | null): number {
  return percent !== null && Number.isFinite(percent) ? (extent * percent) / 100 : 0;
}

/**
 * Sizes the grid to its cell text (`measure_table`). `measure(text, fontSize)` is the text's size;
 * a cell's `width` and `height` are minimums, as a percentage of `area`. A merged cell widens only
 * the last column (and row) it spans, and only when its text does not fit those it spans.
 */
export function measureTable(
  table: MeasuredTable,
  area: Size2,
  measure: (text: string, fontSize: number) => Size2,
): TableLayout {
  const widths = new Array<number>(table.columns).fill(0);
  const heights = new Array<number>(table.rows).fill(0);
  for (const cell of table.cells) {
    if (cell.column >= table.columns || cell.row >= table.rows) continue;
    const size = measure(cell.text, fontSize(cell.textSize));
    const width = Math.max(size.width + CELL_PADDING.x, minimum(area.width, cell.width));
    const height = Math.max(size.height + CELL_PADDING.y, minimum(area.height, cell.height));
    if (cell.columnSpan === 1) widths[cell.column] = Math.max(widths[cell.column] ?? 0, width);
    if (cell.rowSpan === 1) heights[cell.row] = Math.max(heights[cell.row] ?? 0, height);
  }
  for (const cell of table.cells) {
    if (
      (cell.columnSpan <= 1 && cell.rowSpan <= 1) ||
      cell.column >= table.columns ||
      cell.row >= table.rows
    ) {
      continue;
    }
    const size = measure(cell.text, fontSize(cell.textSize));
    const last = Math.min(cell.column + cell.columnSpan, table.columns) - 1;
    const lastRow = Math.min(cell.row + cell.rowSpan, table.rows) - 1;
    const spanWidth = sum(widths, cell.column, last + 1);
    const spanHeight = sum(heights, cell.row, lastRow + 1);
    widths[last] = (widths[last] ?? 0) + Math.max(size.width + CELL_PADDING.x - spanWidth, 0);
    heights[lastRow] =
      (heights[lastRow] ?? 0) + Math.max(size.height + CELL_PADDING.y - spanHeight, 0);
  }
  return { widths, heights };
}

/** The column a table position names (`TablePosition::horizontal`). */
export function tableHorizontal(position: TablePosition): 'left' | 'center' | 'right' {
  switch (position) {
    case 'top_left':
    case 'middle_left':
    case 'bottom_left':
      return 'left';
    case 'top_center':
    case 'middle_center':
    case 'bottom_center':
      return 'center';
    case 'top_right':
    case 'middle_right':
    case 'bottom_right':
      return 'right';
  }
}

/** The row a table position names (`TablePosition::vertical`). */
export function tableVertical(position: TablePosition): 'top' | 'middle' | 'bottom' {
  switch (position) {
    case 'top_left':
    case 'top_center':
    case 'top_right':
      return 'top';
    case 'middle_left':
    case 'middle_center':
    case 'middle_right':
      return 'middle';
    case 'bottom_left':
    case 'bottom_center':
    case 'bottom_right':
      return 'bottom';
  }
}

/** Where a table's top-left corner goes for its `position`, inside `area` (`table_origin`). */
export function tableOrigin(size: Size2, position: TablePosition, area: Rect): Point {
  const centre = rectCenter(area);
  const horizontal = tableHorizontal(position);
  const vertical = tableVertical(position);
  const x =
    horizontal === 'left'
      ? area.x
      : horizontal === 'center'
        ? centre.x - size.width / 2
        : area.x + area.width - size.width;
  const y =
    vertical === 'top'
      ? area.y
      : vertical === 'middle'
        ? centre.y - size.height / 2
        : area.y + area.height - size.height;
  return { x, y };
}

/**
 * The separators between columns and rows, minus the stretches that run through a merged cell
 * (`grid_lines`): each a segment `[from, to]`.
 */
export function gridLines(
  table: Pick<MeasuredTable, 'cells'>,
  layout: TableLayout,
  frame: Rect,
): [Point, Point][] {
  const merged = table.cells.filter((cell) => cell.columnSpan > 1 || cell.rowSpan > 1);
  const crossesColumn = (boundary: number, row: number): boolean =>
    merged.some(
      (cell) =>
        cell.column < boundary &&
        boundary < cell.column + cell.columnSpan &&
        cell.row <= row &&
        row < cell.row + cell.rowSpan,
    );
  const crossesRow = (boundary: number, column: number): boolean =>
    merged.some(
      (cell) =>
        cell.row < boundary &&
        boundary < cell.row + cell.rowSpan &&
        cell.column <= column &&
        column < cell.column + cell.columnSpan,
    );
  const lines: [Point, Point][] = [];
  let x = frame.x;
  for (let boundary = 1; boundary < Math.max(layout.widths.length, 1); boundary += 1) {
    x += layout.widths[boundary - 1] ?? 0;
    let y = frame.y;
    layout.heights.forEach((height, row) => {
      if (!crossesColumn(boundary, row))
        lines.push([
          { x, y },
          { x, y: y + height },
        ]);
      y += height;
    });
  }
  let y = frame.y;
  for (let boundary = 1; boundary < Math.max(layout.heights.length, 1); boundary += 1) {
    y += layout.heights[boundary - 1] ?? 0;
    let across = frame.x;
    layout.widths.forEach((width, column) => {
      if (!crossesRow(boundary, column)) {
        lines.push([
          { x: across, y },
          { x: across + width, y },
        ]);
      }
      across += width;
    });
  }
  return lines;
}
