// Ported from DegenView src/ui/pine/chart_render.rs (`PineLayer::draw_boxes`, `draw_linefills`,
// `draw_polylines`, `draw_lines`, `draw_labels`, `label_geometry`, `label_y`, `draw_tables`,
// `table_placements`, `has_tooltips`, `hover_targets`, `label_targets`, `table_targets`,
// `target_at`, `hover_targets_in_order`, `draw_label_shape`, `draw_glyph`, `draw_table`)
// (GPL-3.0-only).
// A script's drawing objects (`box.new`, `linefill.new`, `polyline.new`, `line.new`, `label.new`,
// `table.new`) painted for one target area, the price chart or a script pane, and the places a
// script gave a tooltip, in the order they are drawn. Drawings carry absolute bar indices; the
// series painter's target maps them to the bars in view.
import { BAR_STRIDE } from '@md/protocol/base';
import type { Decoded, LabelOutput, TableOutput } from '@md/protocol/pine';
import { BAR_OFFSET, type CssColor, type Ctx2D, type Point, type Rect } from '../../api/index.ts';
import { contains } from '../../hit/index.ts';
import { packedCss } from '../../theme/index.ts';
import {
  arrowheads,
  candleIndexForBar,
  extendsLeft,
  extendsRight,
  fontSize,
  isBoxComplete,
  isLabelComplete,
  isLineComplete,
  isVisible,
  MARKER_OFFSET,
  pineDashPattern,
} from '../series/geometry.ts';
import type { PineRenderTarget } from '../series/paint.ts';
import { fillPolygon, strokePolyline, strokeSegment } from '../series/primitives.ts';
import {
  arrowhead,
  boxTextPlacement,
  CELL_PADDING,
  CENTER_CENTER,
  cellRect,
  extendedLine,
  gridLines,
  type LabelGlyph,
  type LabelLayout,
  labelLayout,
  measureTable,
  polylinePoints,
  rectCenter,
  rectExtendWith,
  rectFromMinMax,
  rectIntersect,
  rectIsPositive,
  rectShrink,
  rectUnion,
  TABLE_MARGIN,
  type TableLayout,
  tableOrigin,
  tableSize,
} from './geometry.ts';
import { drawText, layoutText, lineAlign, type TextBlock } from './text.ts';

/** A label bubble's pointer: its half-width and its length (`LABEL_POINTER`). */
export const LABEL_POINTER = 5;
/** What a label bubble adds around its text (`LABEL_PADDING`). */
export const LABEL_PADDING = { x: 10, y: 6 } as const;
/** How far a box's text keeps from the edge it is aligned to. */
const BOX_TEXT_MARGIN = 4;
/** The corner radii of a label bubble and of a `label.style_square`. */
const BUBBLE_CORNER = 3;
const SQUARE_CORNER = 2;
/** The stroke of a marker glyph's lines (`draw_glyph`). */
const GLYPH_STROKE = 2;

function css(color: number): CssColor {
  return packedCss(color >>> 0);
}

function finite(point: Point): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function shownCount(target: PineRenderTarget): number {
  return Math.max(0, target.end - target.start);
}

/**
 * The x of an absolute bar index (`x_bar`): drawings line up with the script's bars where the
 * target places them, its last bar `tail` bars past the last bar in view.
 */
export function barX(target: PineRenderTarget, bar: number): number {
  const ran = target.pine.barCount - target.tail;
  return target.xForIndex(candleIndexForBar(bar, ran, shownCount(target)));
}

function pointAt(target: PineRenderTarget, bar: number, price: number): Point {
  return { x: barX(target, bar), y: target.yFor(price) };
}

// MARK: Boxes

/** `box.new()`: a fill, a border in its style and the text at its alignment. */
export function paintBoxes(ctx: Ctx2D, target: PineRenderTarget): void {
  const { plot } = target;
  for (const item of target.pine.boxes) {
    if (!isBoxComplete(item)) continue;
    let left = barX(target, item.left);
    let right = barX(target, item.right);
    if (extendsLeft(item.extend)) left = Math.min(left, right) - plot.width * 2;
    if (extendsRight(item.extend)) right = Math.max(left, right) + plot.width * 2;
    const top = target.yFor(item.top);
    const bottom = target.yFor(item.bottom);
    if (![left, right, top, bottom].every(Number.isFinite)) continue;
    const rect = rectFromMinMax(
      { x: Math.min(left, right), y: Math.min(top, bottom) },
      { x: Math.max(left, right), y: Math.max(top, bottom) },
    );
    if (item.backgroundColor !== null && isVisible(item.backgroundColor)) {
      ctx.fillStyle = css(item.backgroundColor);
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    }
    if (item.borderColor !== null && item.borderWidth > 0 && isVisible(item.borderColor)) {
      const maxX = rect.x + rect.width;
      const maxY = rect.y + rect.height;
      strokePolyline(
        ctx,
        [
          { x: rect.x, y: rect.y },
          { x: maxX, y: rect.y },
          { x: maxX, y: maxY },
          { x: rect.x, y: maxY },
          { x: rect.x, y: rect.y },
        ],
        css(item.borderColor),
        item.borderWidth,
        pineDashPattern(item.borderStyle),
      );
    }
    if (item.text !== '' && isVisible(item.textColor)) {
      const block = layoutText(ctx, item.text, fontSize(item.textSize), target.fontFamily);
      const { point, anchor } = boxTextPlacement(
        rect,
        item.textHorizontalAlign,
        item.textVerticalAlign,
        BOX_TEXT_MARGIN,
      );
      // The text stays inside its box: a long one is cut at the border, never runs past it.
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, rect.width, rect.height);
      ctx.clip();
      drawText(ctx, block, point, anchor, css(item.textColor), lineAlign(item.textHorizontalAlign));
      ctx.restore();
    }
  }
}

// MARK: Line fills, polylines and lines

/**
 * `linefill.new()`: the quadrilateral between its two lines' points, under the lines. DegenView
 * fills it as two triangles (`a, b, d` and `a, d, c`); one polygon `a, b, d, c` covers the same
 * ground for lines that do not cross, without a seam along the diagonal, and between lines that do
 * it fills the two lobes between them.
 */
export function paintLinefills(ctx: Ctx2D, target: PineRenderTarget): void {
  const { lines } = target.pine;
  for (const fill of target.pine.linefills) {
    const first = lines.find((line) => line.id === fill.line1);
    const second = lines.find((line) => line.id === fill.line2);
    if (first === undefined || second === undefined) continue;
    if (!isLineComplete(first) || !isLineComplete(second) || !isVisible(fill.color)) continue;
    const a = pointAt(target, first.x1, first.y1);
    const b = pointAt(target, first.x2, first.y2);
    const c = pointAt(target, second.x1, second.y1);
    const d = pointAt(target, second.x2, second.y2);
    if (![a, b, c, d].every(finite)) continue;
    fillPolygon(ctx, [a, b, d, c], css(fill.color));
  }
}

/**
 * `polyline.new()`: segments, or a spline with `curved`, through its points; filled when closed
 * with a fill colour, stroked in its line colour.
 */
export function paintPolylines(ctx: Ctx2D, target: PineRenderTarget): void {
  for (const polyline of target.pine.polylines) {
    if (polyline.points.length <= 1) continue;
    const locations = polyline.points.map((point) => pointAt(target, point.index, point.price));
    if (!locations.every(finite)) continue;
    const path = polylinePoints(locations, polyline.curved, polyline.closed);
    if (polyline.closed && polyline.fillColor !== null && isVisible(polyline.fillColor)) {
      fillPolygon(ctx, path, css(polyline.fillColor));
    }
    if (polyline.lineColor === null || polyline.width === 0 || !isVisible(polyline.lineColor)) {
      continue;
    }
    const first = path[0];
    const stroke = polyline.closed && first !== undefined ? [...path, first] : path;
    strokePolyline(
      ctx,
      stroke,
      css(polyline.lineColor),
      polyline.width,
      pineDashPattern(polyline.style),
    );
  }
}

/**
 * `line.new()`: a segment in its width and style, run on to the plot's edges where it extends,
 * with an arrowhead at an end its style names.
 */
export function paintLines(ctx: Ctx2D, target: PineRenderTarget): void {
  for (const line of target.pine.lines) {
    if (!isLineComplete(line) || !isVisible(line.color)) continue;
    const start = pointAt(target, line.x1, line.y1);
    const end = pointAt(target, line.x2, line.y2);
    if (!finite(start) || !finite(end)) continue;
    const [from, to] = extendedLine(start, end, line.extend, target.plot);
    const width = Math.max(line.width, 1);
    const color = css(line.color);
    strokePolyline(ctx, [from, to], color, width, pineDashPattern(line.style));
    const [showStart, showEnd] = arrowheads(line.style);
    const size = width * 2 + 6;
    for (const [show, tip, origin] of [
      [showStart, start, end],
      [showEnd, end, start],
    ] as const) {
      if (!show) continue;
      const head = arrowhead(tip, origin, size, size / 2.5);
      if (head !== null) fillPolygon(ctx, head, color);
    }
  }
}

// MARK: Labels

/**
 * Where a label's anchor sits vertically (`label_y`): its own price, or just above the high or
 * below the low of its bar for `yloc.abovebar` and `yloc.belowbar`, pinned to the edges of a
 * script pane, which has no candles. `null` when its bar is not in view.
 */
export function labelY(target: PineRenderTarget, label: Decoded<LabelOutput>): number | null {
  if (label.yloc === 'price') return label.y === null ? null : target.yFor(label.y);
  const below = label.yloc === 'below_bar';
  const { plot } = target;
  if (target.inPane) {
    return below ? plot.y + plot.height - MARKER_OFFSET : plot.y + MARKER_OFFSET;
  }
  if (label.x === null) return null;
  const count = shownCount(target);
  const slot = candleIndexForBar(label.x, target.pine.barCount - target.tail, count);
  if (slot < 0 || slot >= count) return null;
  const at = (target.start + slot) * BAR_STRIDE;
  const price = target.bars[at + (below ? BAR_OFFSET.low : BAR_OFFSET.high)];
  if (price === undefined) return null;
  return below ? target.yFor(price) + MARKER_OFFSET : target.yFor(price) - MARKER_OFFSET;
}

/** A label laid out: its bubble, pointer and glyph, and its text measured. */
export interface PlacedLabel {
  readonly layout: LabelLayout;
  readonly text: TextBlock;
}

/**
 * Where a label sits, from its anchor and its measured text (`label_geometry`); `null` when its
 * bar is not in view. Leaves the label's font set on `ctx`.
 */
export function labelGeometry(
  ctx: Ctx2D,
  target: PineRenderTarget,
  label: Decoded<LabelOutput>,
): PlacedLabel | null {
  const y = labelY(target, label);
  if (y === null || label.x === null) return null;
  const anchor = { x: barX(target, label.x), y };
  if (!finite(anchor)) return null;
  const text = layoutText(ctx, label.text, fontSize(label.size), target.fontFamily);
  const size = { width: text.width + LABEL_PADDING.x, height: text.height + LABEL_PADDING.y };
  return { layout: labelLayout(label.style, anchor, size, LABEL_POINTER), text };
}

/** A label's shape behind its text, in `fill` (`draw_label_shape`). */
export function drawLabelShape(ctx: Ctx2D, layout: LabelLayout, fill: CssColor): void {
  const { body, shape } = layout;
  switch (shape.kind) {
    case 'bubble': {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.roundRect(body.x, body.y, body.width, body.height, BUBBLE_CORNER);
      ctx.fill();
      if (shape.pointer.length === 3) fillPolygon(ctx, shape.pointer, fill);
      break;
    }
    case 'ellipse': {
      const centre = rectCenter(body);
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(centre.x, centre.y, body.width / 2, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'rectangle': {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.roundRect(body.x, body.y, body.width, body.height, SQUARE_CORNER);
      ctx.fill();
      break;
    }
    case 'diamond': {
      const centre = rectCenter(body);
      fillPolygon(
        ctx,
        [
          { x: centre.x, y: body.y },
          { x: body.x + body.width, y: centre.y },
          { x: centre.x, y: body.y + body.height },
          { x: body.x, y: centre.y },
        ],
        fill,
      );
      break;
    }
    case 'marker': {
      if (layout.glyph !== null) drawGlyph(ctx, shape.glyph, layout.glyph, fill);
      break;
    }
    case 'text_only':
      break;
  }
}

/** The simple glyphs of the marker label styles and markers, inside `b` (`draw_glyph`). */
export function drawGlyph(ctx: Ctx2D, glyph: LabelGlyph, b: Rect, fill: CssColor): void {
  const centre = rectCenter(b);
  const right = b.x + b.width;
  const bottom = b.y + b.height;
  switch (glyph) {
    case 'triangle_up':
    case 'arrow_up':
      fillPolygon(
        ctx,
        [
          { x: centre.x, y: b.y },
          { x: right, y: bottom },
          { x: b.x, y: bottom },
        ],
        fill,
      );
      break;
    case 'triangle_down':
    case 'arrow_down':
      fillPolygon(
        ctx,
        [
          { x: centre.x, y: bottom },
          { x: right, y: b.y },
          { x: b.x, y: b.y },
        ],
        fill,
      );
      break;
    case 'flag':
      strokePolyline(
        ctx,
        [
          { x: b.x, y: bottom },
          { x: b.x, y: b.y },
          { x: right, y: b.y + b.height / 3 },
          { x: b.x, y: centre.y },
        ],
        fill,
        GLYPH_STROKE,
      );
      break;
    case 'cross':
      strokeSegment(ctx, { x: centre.x, y: b.y }, { x: centre.x, y: bottom }, fill, GLYPH_STROKE);
      strokeSegment(ctx, { x: b.x, y: centre.y }, { x: right, y: centre.y }, fill, GLYPH_STROKE);
      break;
    case 'xcross':
      strokeSegment(ctx, { x: b.x, y: b.y }, { x: right, y: bottom }, fill, GLYPH_STROKE);
      strokeSegment(ctx, { x: right, y: b.y }, { x: b.x, y: bottom }, fill, GLYPH_STROKE);
      break;
  }
}

/**
 * `label.new()` (`draw_labels`): a bubble with a pointer toward its anchor, a shape or a glyph in
 * the label's colour, and its text, its lines lined up by `textalign`. A transparent colour leaves
 * just the text.
 */
export function paintLabels(ctx: Ctx2D, target: PineRenderTarget): void {
  for (const label of target.pine.labels) {
    if (!isLabelComplete(label)) continue;
    const placed = labelGeometry(ctx, target, label);
    if (placed === null) continue;
    if (label.color !== null && isVisible(label.color)) {
      drawLabelShape(ctx, placed.layout, css(label.color));
    }
    if (isVisible(label.textColor)) {
      drawText(
        ctx,
        placed.text,
        rectCenter(placed.layout.body),
        CENTER_CENTER,
        css(label.textColor),
        lineAlign(label.textAlign),
      );
    }
  }
}

// MARK: Tables

/** A table with cells, measured and pinned to its corner or edge. */
export interface TablePlacement {
  readonly table: Decoded<TableOutput>;
  readonly layout: TableLayout;
  readonly origin: Point;
}

/**
 * Each table that has cells, with its measured layout and the corner it is pinned at, inside the
 * plot `TABLE_MARGIN` in from its edges (`table_placements`).
 */
export function tablePlacements(ctx: Ctx2D, target: PineRenderTarget): TablePlacement[] {
  const area = rectShrink(target.plot, TABLE_MARGIN);
  const measure = (text: string, size: number) => layoutText(ctx, text, size, target.fontFamily);
  const placements: TablePlacement[] = [];
  for (const table of target.pine.tables) {
    if (table.columns <= 0 || table.rows <= 0 || table.cells.length === 0) continue;
    const layout = measureTable(table, area, measure);
    placements.push({
      table,
      layout,
      origin: tableOrigin(tableSize(layout), table.position, area),
    });
  }
  return placements;
}

function inGrid(table: Decoded<TableOutput>, cell: TableOutput['cells'][number]): boolean {
  return cell.column < table.columns && cell.row < table.rows;
}

/**
 * One table (`draw_table`): its background, each cell's background and text, the lines between
 * cells (not through a merged one) and the frame around it.
 */
function drawTable(ctx: Ctx2D, target: PineRenderTarget, placement: TablePlacement): void {
  const { table, layout, origin } = placement;
  const size = tableSize(layout);
  const frame = { x: origin.x, y: origin.y, width: size.width, height: size.height };
  if (table.backgroundColor !== null && isVisible(table.backgroundColor)) {
    ctx.fillStyle = css(table.backgroundColor);
    ctx.fillRect(frame.x, frame.y, frame.width, frame.height);
  }
  for (const cell of table.cells) {
    if (!inGrid(table, cell)) continue;
    const rect = cellRect(layout, cell, origin);
    if (cell.backgroundColor !== null && isVisible(cell.backgroundColor)) {
      ctx.fillStyle = css(cell.backgroundColor);
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    }
    if (cell.text === '' || !isVisible(cell.textColor)) continue;
    const block = layoutText(ctx, cell.text, fontSize(cell.textSize), target.fontFamily);
    const { point, anchor } = boxTextPlacement(
      rect,
      cell.textHorizontalAlign,
      cell.textVerticalAlign,
      CELL_PADDING.x / 2,
    );
    drawText(ctx, block, point, anchor, css(cell.textColor), lineAlign(cell.textHorizontalAlign));
  }
  if (table.borderColor !== null && table.borderWidth > 0 && isVisible(table.borderColor)) {
    const color = css(table.borderColor);
    for (const [from, to] of gridLines(table, layout, frame)) {
      strokeSegment(ctx, from, to, color, table.borderWidth);
    }
  }
  if (table.frameColor !== null && table.frameWidth > 0 && isVisible(table.frameColor)) {
    ctx.strokeStyle = css(table.frameColor);
    ctx.lineWidth = table.frameWidth;
    ctx.setLineDash([]);
    ctx.strokeRect(frame.x, frame.y, frame.width, frame.height);
  }
}

/**
 * `table.new()` grids (`draw_tables`), sized to their cell text and pinned to a corner or edge of
 * the plot. Tables are never value-anchored.
 */
export function paintTables(ctx: Ctx2D, target: PineRenderTarget): void {
  for (const placement of tablePlacements(ctx, target)) drawTable(ctx, target, placement);
}

// MARK: Tooltips

/**
 * A place a script gave a tooltip: a label or a table cell (`HoverTarget`). `rect` is what was
 * drawn there, so the hover and the picture agree.
 */
export interface HoverTarget {
  readonly rect: Rect;
  readonly text: string;
}

/**
 * The tooltip under `pointer` (`target_at`): the last target that holds it, as the later one is
 * drawn on top (tables over labels).
 */
export function targetAt(targets: readonly HoverTarget[], pointer: Point): HoverTarget | null {
  for (let index = targets.length - 1; index >= 0; index -= 1) {
    const target = targets[index];
    if (target !== undefined && contains(target.rect, pointer.x, pointer.y)) return target;
  }
  return null;
}

/** Whether a script gave anything a tooltip, so nothing is measured when it did not (`has_tooltips`). */
export function hasTooltips(pine: PineRenderTarget['pine']): boolean {
  return (
    pine.labels.some((label) => label.tooltip !== null && label.tooltip !== '') ||
    pine.tables.some((table) => table.cells.some((cell) => cell.tooltip !== null))
  );
}

/**
 * The labels' tooltips (`label_targets`). A label is hovered over what it is drawn as: its bubble,
 * its pointer when the bubble is filled (the pointer is only painted then) and a marker's glyph,
 * cut to the plot.
 */
export function labelTargets(ctx: Ctx2D, target: PineRenderTarget): HoverTarget[] {
  const targets: HoverTarget[] = [];
  for (const label of target.pine.labels) {
    if (!isLabelComplete(label) || label.tooltip === null || label.tooltip === '') continue;
    const placed = labelGeometry(ctx, target, label);
    if (placed === null) continue;
    const { layout } = placed;
    let shown = layout.glyph === null ? layout.body : rectUnion(layout.body, layout.glyph);
    if (label.color !== null && isVisible(label.color) && layout.shape.kind === 'bubble') {
      // The triangle's bounding box: a little more than the stem, never less.
      for (const point of layout.shape.pointer) shown = rectExtendWith(shown, point);
    }
    const rect = rectIntersect(shown, target.plot);
    if (rectIsPositive(rect)) targets.push({ rect, text: label.tooltip });
  }
  return targets;
}

/** The table cells' tooltips (`table_targets`), each the cell drawn, cut to the plot. */
export function tableTargets(ctx: Ctx2D, target: PineRenderTarget): HoverTarget[] {
  const targets: HoverTarget[] = [];
  for (const { table, layout, origin } of tablePlacements(ctx, target)) {
    for (const cell of table.cells) {
      if (cell.tooltip === null || !inGrid(table, cell)) continue;
      const rect = rectIntersect(cellRect(layout, cell, origin), target.plot);
      if (rectIsPositive(rect)) targets.push({ rect, text: cell.tooltip });
    }
  }
  return targets;
}

/**
 * One script's tooltips in drawing order (`hover_targets`): labels, then tables, which are painted
 * over them. For several scripts use `hoverTargetsInOrder`.
 */
export function hoverTargets(ctx: Ctx2D, target: PineRenderTarget): HoverTarget[] {
  return [...labelTargets(ctx, target), ...tableTargets(ctx, target)];
}

/**
 * The tooltips of every script on the price chart, last drawn last (`hover_targets_in_order`):
 * the labels of the scripts behind the chart (each layer's `behind`), then the other scripts'
 * labels in layer order, then every script's tables, as the frame paints them. Scripts with no
 * tooltip are not measured.
 */
export function hoverTargetsInOrder(
  layers: readonly (readonly [target: PineRenderTarget, behind: boolean])[],
  ctx: Ctx2D,
): HoverTarget[] {
  const withTips = layers.filter(([target]) => hasTooltips(target.pine));
  const targets: HoverTarget[] = [];
  for (const behind of [true, false]) {
    for (const [target, isBehind] of withTips) {
      if (isBehind === behind) targets.push(...labelTargets(ctx, target));
    }
  }
  for (const [target] of withTips) targets.push(...tableTargets(ctx, target));
  return targets;
}
