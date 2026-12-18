// Ported from DegenView src/ui/drawing/layer/line_shapes.rs (`line_family`, `level`, `vertical`,
// `cross`) and src/ui/drawing/layer/shape.rs (`Screen::finish`, `Screen::hits_body`, `with_heads`)
// (GPL-3.0-only).
// Pure screen-space projection and hit-testing for the seven v1 line tools: trend line, ray,
// extended line, horizontal line, horizontal ray, vertical line and crossline.
import type { Point, Rect } from '@md/chart/api';
import { packedCss } from '@md/chart/theme';
import {
  allFinitePoints,
  arrowhead,
  distanceToPolyline,
  isFinitePoint,
  lerpPoint,
  lineInRect,
  pointDistance,
  bounds as pointsBounds,
  polygonContains,
  rectContains,
  rectExpand,
} from '@md/core/drawing/geometry';
import { resolveDrawingStyle } from '@md/core/drawing/style';
import type { Drawing, LineEnd } from '@md/protocol/drawing';
import {
  DRAWING_TEXT_EN,
  type DrawingTag,
  type Handle,
  type ToolContext,
} from '../../api/index.ts';
import { pointOf } from '../../framework/index.ts';
import { layoutLineText, type TextPlace } from './text.ts';

/**
 * How far (px) beyond the plot a line at a price or a time may be and still be built: its stroke
 * may reach in (`OFF_PLOT`).
 */
export const OFF_PLOT = 12;

/** Bounds padding beyond half the stroke width (`line_shapes.rs::project`). */
const BOUNDS_MARGIN_EXTRA = 8;

/** Screen-space shape of any of the seven line tools (`Screen` subset for line tools). */
export interface LineGeometry {
  /** Open polylines to stroke, already clipped to the plot and pulled back for arrowheads. */
  readonly lines: readonly (readonly Point[])[];
  /** Solid polygons painted in the stroke colour (arrowheads on two-point lines). */
  readonly solids: readonly (readonly Point[])[];
  /** Grab handles for selection and hover-handles. */
  readonly handles: readonly Handle[];
  /** Bounding box covering lines, solids and handles, expanded by `stroke.width / 2 + 8`. */
  readonly bounds: Rect;
  /** Optional midpoint dot for two-point lines (`style.middlePoint`). */
  readonly middleDot: Point | null;
  /** Unclipped projected anchor pair for two-point lines' end price labels and statistics. */
  readonly arrow: readonly [Point, Point] | null;
  /** Where inline text is placed along the line or column; `null` for crossline or off-plot. */
  readonly text: TextPlace | null;
  /** Axis-aligned hit/editor box for the text (or the "Add text" invitation). */
  readonly textBox: Rect | null;
  /** Axis tags (price on the price axis, time on the time axis). */
  readonly tags: readonly DrawingTag[];
}

function anchorSpot(index: number, pos: Point): Handle {
  return { part: { kind: 'anchor', index }, x: pos.x, y: pos.y, control: false };
}

/** Arrowhead size `(length, halfWidth)` for a line of `width` (`shape.rs::head_size`). */
function headSize(width: number): readonly [length: number, half: number] {
  const length = 8 + width * 2.5;
  return [length, length * 0.5];
}

/**
 * `points` with arrowheads at the chosen ends: the line is pulled back so it does not poke
 * through a head, and each head is a solid triangle (`shape.rs::with_heads`).
 */
export function withHeads(
  input: readonly Point[],
  left: LineEnd,
  right: LineEnd,
  width: number,
): { readonly path: Point[]; readonly heads: Point[][] } {
  const points = input.map((pt) => ({ ...pt }));
  const heads: Point[][] = [];
  const [length, half] = headSize(width);

  if (points.length >= 2 && right === 'arrow') {
    const from = points[points.length - 2];
    const tip = points[points.length - 1];
    if (from !== undefined && tip !== undefined) {
      const dist = pointDistance(from, tip);
      const reach = Math.min(length, dist * 0.9);
      const head = arrowhead(from, tip, reach, (half * reach) / length);
      if (head !== null) {
        heads.push([...head]);
        const inv = 1 / Math.max(dist, 1e-3);
        const dirX = (tip.x - from.x) * inv;
        const dirY = (tip.y - from.y) * inv;
        points[points.length - 1] = {
          x: tip.x - dirX * (reach * 0.8),
          y: tip.y - dirY * (reach * 0.8),
        };
      }
    }
  }

  if (points.length >= 2 && left === 'arrow') {
    const from = points[1];
    const tip = points[0];
    if (from !== undefined && tip !== undefined) {
      const dist = pointDistance(from, tip);
      const reach = Math.min(length, dist * 0.9);
      const head = arrowhead(from, tip, reach, (half * reach) / length);
      if (head !== null) {
        heads.push([...head]);
        const inv = 1 / Math.max(dist, 1e-3);
        const dirX = (tip.x - from.x) * inv;
        const dirY = (tip.y - from.y) * inv;
        points[0] = {
          x: tip.x - dirX * (reach * 0.8),
          y: tip.y - dirY * (reach * 0.8),
        };
      }
    }
  }

  return { path: points, heads };
}

/** Computes expanded bounds across all screen points, or `null` if empty / non-finite (`Screen::finish`). */
function finishBounds(
  lines: readonly (readonly Point[])[],
  solids: readonly (readonly Point[])[],
  handles: readonly Handle[],
  strokeWidth: number,
): Rect | null {
  const all: Point[] = [];
  for (const path of lines) all.push(...path);
  for (const solid of solids) all.push(...solid);
  for (const handle of handles) all.push({ x: handle.x, y: handle.y });
  if (all.length === 0 || !allFinitePoints(all)) return null;
  const raw = pointsBounds(all);
  if (raw === null) return null;
  return rectExpand(raw, strokeWidth / 2 + BOUNDS_MARGIN_EXTRA);
}

function computeTextBox(place: TextPlace | null, drawing: Drawing, ctx: ToolContext): Rect | null {
  if (place === null) return null;
  const style = resolveDrawingStyle(drawing.style);
  const raw = drawing.text ?? '';
  const empty = raw.trim() === '';
  const words = empty ? (ctx.text ?? DRAWING_TEXT_EN).addText : raw;
  // Where the editor opens on a selected line: the invitation, or hidden text shown faint, is
  // italic (`TextMode::Invite`).
  const layout = layoutLineText(
    place,
    words,
    style.text,
    ctx.theme.palette.fontFamily,
    ctx.measure,
    empty || style.hideText,
  );
  return layout?.box ?? null;
}

/**
 * Trend line, ray and extended line: one line through `a` and `b`, continued past either by
 * `style.extendLeft` / `style.extendRight` (`line_shapes.rs::line_family`).
 */
export function projectTwoPointLine(drawing: Drawing, ctx: ToolContext): LineGeometry | null {
  const [a, b] = drawing.anchors;
  if (a === undefined || b === undefined) return null;
  const pa = pointOf(a, ctx);
  const pb = pointOf(b, ctx);
  if (!allFinitePoints([pa, pb])) return null;

  const style = resolveDrawingStyle(drawing.style);
  const before = style.extendLeft;
  const after = style.extendRight;
  const lines: Point[][] = [];
  let solids: Point[][] = [];

  const clipped = lineInRect(pa, pb, ctx.plot, before, after);
  if (clipped !== null) {
    const [from, to] = clipped;
    // An end that is clipped or continued has no anchor to carry a head.
    const headFor = (wanted: LineEnd, anchored: boolean, end: Point, anchor: Point): LineEnd =>
      anchored && pointDistance(end, anchor) < 0.5 ? wanted : 'plain';
    const built = withHeads(
      [from, to],
      headFor(style.headStart, !before, from, pa),
      headFor(style.headEnd, !after, to, pb),
      style.stroke.width,
    );
    lines.push(built.path);
    solids = built.heads;
  }

  const handles: Handle[] = [anchorSpot(0, pa), anchorSpot(1, pb)];
  const bounds = finishBounds(lines, solids, handles, style.stroke.width);
  if (bounds === null) return null;

  // Text follows the stretch between the anchors, or what shows of the line if that is out of view.
  const textStretch =
    lineInRect(pa, pb, ctx.plot, false, false) ?? lineInRect(pa, pb, ctx.plot, before, after);
  const text: TextPlace | null =
    textStretch === null ? null : { kind: 'line', from: textStretch[0], to: textStretch[1] };

  return {
    lines,
    solids,
    handles,
    bounds,
    middleDot: style.middlePoint ? lerpPoint(pa, pb, 0.5) : null,
    arrow: [pa, pb],
    text,
    textBox: computeTextBox(text, drawing, ctx),
    tags: [],
  };
}

/**
 * Horizontal line across the plot, or (`ray`) horizontal ray from its origin to the right edge
 * (`line_shapes.rs::level`).
 */
export function projectLevelLine(
  drawing: Drawing,
  ctx: ToolContext,
  ray: boolean,
): LineGeometry | null {
  const [anchor] = drawing.anchors;
  if (anchor === undefined) return null;
  const at = pointOf(anchor, ctx);
  if (!isFinitePoint(at)) return null;

  const style = resolveDrawingStyle(drawing.style);
  const { plot } = ctx;
  const plotLeft = plot.x;
  const plotRight = plot.x + plot.width;
  const plotTop = plot.y;
  const plotBottom = plot.y + plot.height;
  const y = at.y;
  const inView = y >= plotTop - OFF_PLOT && y <= plotBottom + OFF_PLOT;
  const left = ray ? Math.max(at.x, plotLeft) : plotLeft;

  const lines: Point[][] = [];
  const handles: Handle[] = [];
  let text: TextPlace | null = null;

  if (inView && left <= plotRight) {
    const from: Point = { x: left, y };
    const to: Point = { x: plotRight, y };
    lines.push([from, to]);
    text = { kind: 'line', from, to };
    if (ray) {
      if (at.x >= plotLeft && at.x <= plotRight) handles.push(anchorSpot(0, at));
    } else {
      handles.push(anchorSpot(0, { x: plotLeft + plot.width / 2, y }));
    }
  }

  const tags: DrawingTag[] = [];
  if (style.priceLabels && y >= plotTop && y <= plotBottom && left <= plotRight) {
    tags.push({ axis: 'price', value: anchor.price, color: packedCss(style.stroke.color) });
  }

  const bounds = finishBounds(lines, [], handles, style.stroke.width);
  if (bounds === null) return null;

  return {
    lines,
    solids: [],
    handles,
    bounds,
    middleDot: null,
    arrow: null,
    text,
    textBox: computeTextBox(text, drawing, ctx),
    tags,
  };
}

/** Vertical line from the top of the plot to its bottom (`line_shapes.rs::vertical`). */
export function projectVerticalLine(drawing: Drawing, ctx: ToolContext): LineGeometry | null {
  const [anchor] = drawing.anchors;
  if (anchor === undefined) return null;
  const at = pointOf(anchor, ctx);
  if (!isFinitePoint(at)) return null;

  const style = resolveDrawingStyle(drawing.style);
  const { plot } = ctx;
  const plotLeft = plot.x;
  const plotRight = plot.x + plot.width;
  const plotTop = plot.y;
  const plotBottom = plot.y + plot.height;
  const x = at.x;

  const lines: Point[][] = [];
  const handles: Handle[] = [];
  const tags: DrawingTag[] = [];
  let text: TextPlace | null = null;

  if (x >= plotLeft - OFF_PLOT && x <= plotRight + OFF_PLOT) {
    lines.push([
      { x, y: plotTop },
      { x, y: plotBottom },
    ]);
    text = { kind: 'column', x, top: plotTop, bottom: plotBottom };
    handles.push(anchorSpot(0, { x, y: plotTop + plot.height / 2 }));
    if (style.timeLabel && x >= plotLeft && x <= plotRight) {
      tags.push({ axis: 'time', value: anchor.time, color: packedCss(style.stroke.color) });
    }
  }

  const bounds = finishBounds(lines, [], handles, style.stroke.width);
  if (bounds === null) return null;

  return {
    lines,
    solids: [],
    handles,
    bounds,
    middleDot: null,
    arrow: null,
    text,
    textBox: computeTextBox(text, drawing, ctx),
    tags,
  };
}

/** A horizontal and a vertical line through one point (`line_shapes.rs::cross`). */
export function projectCrossLine(drawing: Drawing, ctx: ToolContext): LineGeometry | null {
  const [anchor] = drawing.anchors;
  if (anchor === undefined) return null;
  const at = pointOf(anchor, ctx);
  if (!isFinitePoint(at)) return null;

  const style = resolveDrawingStyle(drawing.style);
  const { plot } = ctx;
  const plotLeft = plot.x;
  const plotRight = plot.x + plot.width;
  const plotTop = plot.y;
  const plotBottom = plot.y + plot.height;
  const { x, y } = at;

  const lines: Point[][] = [];
  if (y >= plotTop - OFF_PLOT && y <= plotBottom + OFF_PLOT) {
    lines.push([
      { x: plotLeft, y },
      { x: plotRight, y },
    ]);
  }
  if (x >= plotLeft - OFF_PLOT && x <= plotRight + OFF_PLOT) {
    lines.push([
      { x, y: plotTop },
      { x, y: plotBottom },
    ]);
  }

  const handles: Handle[] = [anchorSpot(0, at)];
  const color = packedCss(style.stroke.color);
  const tags: DrawingTag[] = [];
  if (style.priceLabels && y >= plotTop && y <= plotBottom) {
    tags.push({ axis: 'price', value: anchor.price, color });
  }
  if (style.timeLabel && x >= plotLeft && x <= plotRight) {
    tags.push({ axis: 'time', value: anchor.time, color });
  }

  const bounds = finishBounds(lines, [], handles, style.stroke.width);
  if (bounds === null) return null;

  return {
    lines,
    solids: [],
    handles,
    bounds,
    middleDot: null,
    arrow: null,
    text: null,
    textBox: null,
    tags,
  };
}

/**
 * Whether `point` hits the line's body: within `tolerance` of a visible line segment or
 * arrowhead (`Screen::hits_body`).
 */
export function hitTestLine(geometry: LineGeometry, point: Point, tolerance: number): boolean {
  if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
  for (const path of geometry.lines) {
    if (distanceToPolyline(point, path, false) <= tolerance) return true;
  }
  for (const solid of geometry.solids) {
    if (polygonContains(solid, point) || distanceToPolyline(point, solid, true) <= tolerance) {
      return true;
    }
  }
  return false;
}
