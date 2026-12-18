// Ported from DegenView src/ui/drawing/layer/{shape,draw,text}.rs (GPL-3.0-only).
// Shared projection, hit-test, handle, bounds and painting helpers for the five v1 shape tools
// (rectangle, ellipse, path, brush, arrow).
import type { Ctx2D, Point, Rect } from '@md/chart/api';
import { packedCss, withOpacity } from '@md/chart/theme';
import {
  allFinitePoints,
  arrowhead,
  bounds,
  distanceToPolyline,
  pointDistance,
  polygonContains,
  rectExpand,
  scaleVec,
  subPoints,
} from '@md/core/drawing/geometry';
import type { ResolvedTextStyle } from '@md/core/drawing/style';
import type { LineEnd } from '@md/protocol/drawing';
import { BOX_HANDLES, type Handle, type ToolContext } from '../../api/index.ts';
import {
  boxHandlePoint,
  fillPath,
  HALO_ALPHA,
  type StrokeLook,
  strokePath,
} from '../../framework/index.ts';

/** Space (px) kept between a shape's text and the box edge it sits against (`TEXT_PAD`). */
export const TEXT_PAD = 5;
/** Narrowest width (px) at which shape text wraps (`MIN_WRAP`). */
export const MIN_WRAP = 20;
/** Margin (px) added beyond half the stroke width for standard shapes (`shape::shape`). */
export const SHAPE_BOUNDS_MARGIN = 8;
/** Margin (px) added beyond half the stroke width for freehand strokes (`shape::freehand`). */
export const FREEHAND_BOUNDS_MARGIN = 2;

/** Where a shape's text sits on screen (`TextPlace`). */
export type ShapeTextPlace =
  | { readonly kind: 'inside'; readonly rect: Rect }
  | { readonly kind: 'at'; readonly point: Point; readonly above: boolean };

/** The arrowhead `[length, halfWidth]` for a line of `width` px (`head_size`). */
export function headSize(width: number): readonly [length: number, halfWidth: number] {
  const length = 8 + width * 2.5;
  return [length, length * 0.5];
}

/**
 * `points` with arrowheads at the chosen ends (`with_heads`): the line is pulled back so it does
 * not poke through a head, and each head is a solid triangle `[tip, left, right]`.
 */
export function withHeads(
  points: readonly Point[],
  left: LineEnd,
  right: LineEnd,
  width: number,
): { readonly line: Point[]; readonly heads: Point[][] } {
  const line = points.map((pt) => ({ x: pt.x, y: pt.y }));
  const heads: Point[][] = [];
  const [length, half] = headSize(width);
  if (line.length >= 2 && right === 'arrow') {
    const from = line[line.length - 2];
    const tip = line[line.length - 1];
    if (from !== undefined && tip !== undefined) {
      const dist = pointDistance(from, tip);
      const reach = Math.min(length, dist * 0.9);
      const head = arrowhead(from, tip, reach, (half * reach) / length);
      if (head !== null) {
        heads.push([...head]);
        const direction = scaleVec(subPoints(tip, from), 1 / Math.max(dist, 1e-3));
        line[line.length - 1] = subPoints(tip, scaleVec(direction, reach * 0.8));
      }
    }
  }
  if (line.length >= 2 && left === 'arrow') {
    const from = line[1];
    const tip = line[0];
    if (from !== undefined && tip !== undefined) {
      const dist = pointDistance(from, tip);
      const reach = Math.min(length, dist * 0.9);
      const head = arrowhead(from, tip, reach, (half * reach) / length);
      if (head !== null) {
        heads.push([...head]);
        const direction = scaleVec(subPoints(tip, from), 1 / Math.max(dist, 1e-3));
        line[0] = subPoints(tip, scaleVec(direction, reach * 0.8));
      }
    }
  }
  return { line, heads };
}

/** Anchor handles for each vertex in `points` (`vertex_handles`). */
export function vertexHandles(points: readonly Point[]): Handle[] {
  return points.map((pt, index) => ({
    part: { kind: 'anchor', index },
    x: pt.x,
    y: pt.y,
    control: false,
  }));
}

/** The eight box handles around `rect` (`box_handles`). */
export function boxHandles(rect: Rect): Handle[] {
  return BOX_HANDLES.map((handle) => {
    const pos = boxHandlePoint(handle, rect);
    return {
      part: { kind: 'box', handle },
      x: pos.x,
      y: pos.y,
      control: false,
    };
  });
}

/**
 * Computes the screen bounding box of all `points` touched by a shape, expanded outward by
 * `margin` (`Screen::finish`). Returns `null` if any coordinate is non-finite or `points` is empty.
 */
export function finishBounds(points: readonly Point[], margin: number): Rect | null {
  if (points.length === 0 || !allFinitePoints(points)) return null;
  const raw = bounds(points);
  return raw === null ? null : rectExpand(raw, margin);
}

/** Whether `point` hits any solid polygon in `solids` (`Screen::hits_body` solids arm). */
export function hitsSolids(
  solids: readonly (readonly Point[])[],
  point: Point,
  tolerance: number,
): boolean {
  return solids.some(
    (solid) => polygonContains(solid, point) || distanceToPolyline(point, solid, true) <= tolerance,
  );
}

/** Paints the 4 px halo around each solid polygon in `solids` (`draw::paint` solids halo). */
export function paintSolidsHalo(
  ctx: Ctx2D,
  solids: readonly (readonly Point[])[],
  look: StrokeLook,
): void {
  const haloLook: StrokeLook = {
    color: withOpacity(look.color, HALO_ALPHA),
    width: 4,
    dash: 'solid',
  };
  for (const solid of solids) {
    strokePath(ctx, solid, haloLook, true);
  }
}

/** Paints each solid polygon in `solids` with a 1 px outline (`draw::paint` solids). */
export function paintSolids(
  ctx: Ctx2D,
  solids: readonly (readonly Point[])[],
  look: StrokeLook,
): void {
  const edgeLook: StrokeLook = {
    color: look.color,
    width: 1,
    dash: 'solid',
  };
  for (const solid of solids) {
    fillPath(ctx, solid, look.color);
    strokePath(ctx, solid, edgeLook, true);
  }
}

interface LaidOutLine {
  readonly text: string;
  readonly width: number;
}

function layoutLines(
  text: string,
  font: string,
  wrapWidth: number,
  measure: ToolContext['measure'],
): {
  readonly lines: readonly LaidOutLine[];
  readonly width: number;
  readonly height: number;
  readonly lineHeight: number;
} {
  const limit = Math.max(wrapWidth, MIN_WRAP);
  const sample = measure('Mg', font);
  const lineHeight = Math.max(
    Math.ceil(sample.fontBoundingBoxAscent + sample.fontBoundingBoxDescent),
    12,
  );
  const lines: LaidOutLine[] = [];
  for (const rawLine of text.split('\n')) {
    const fullWidth = measure(rawLine, font).width;
    if (fullWidth <= limit || !rawLine.includes(' ')) {
      lines.push({ text: rawLine, width: fullWidth });
      continue;
    }
    const words = rawLine.split(' ');
    let current = '';
    for (const word of words) {
      const candidate = current === '' ? word : `${current} ${word}`;
      if (current !== '' && measure(candidate, font).width > limit) {
        lines.push({ text: current, width: measure(current, font).width });
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current !== '') {
      lines.push({ text: current, width: measure(current, font).width });
    }
  }
  const width = lines.reduce((max, line) => Math.max(max, line.width), 0);
  const height = lines.length * lineHeight;
  return { lines, width, height, lineHeight };
}

/**
 * Paints a shape's own text at `place` (`draw_text` for `TextPlace::Inside` and `TextPlace::At`).
 * `clearMiddle` lifts vertically-centred text off a rectangle's middle line.
 */
export function paintShapeText(
  ctx: Ctx2D,
  place: ShapeTextPlace,
  text: string | undefined,
  style: ResolvedTextStyle,
  hideText: boolean,
  clearMiddle: boolean,
  tool: ToolContext,
): void {
  if (hideText || text === undefined || text.trim() === '') return;
  const family = tool.theme.palette.fontFamily;
  const font = `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${style.size}px ${family}`;
  const wrapWidth = place.kind === 'inside' ? place.rect.width - TEXT_PAD * 2 : 320;
  const layout = layoutLines(text, font, wrapWidth, tool.measure);

  let x: number;
  let y: number;
  if (place.kind === 'inside') {
    const { rect } = place;
    if (style.align === 'left') x = rect.x + TEXT_PAD;
    else if (style.align === 'right') x = rect.x + rect.width - TEXT_PAD - layout.width;
    else x = rect.x + rect.width / 2 - layout.width / 2;

    if (style.valign === 'top') y = rect.y + TEXT_PAD;
    else if (style.valign === 'bottom') y = rect.y + rect.height - TEXT_PAD - layout.height;
    else if (clearMiddle) y = rect.y + rect.height / 2 - layout.height - 2;
    else y = rect.y + rect.height / 2 - layout.height / 2;
  } else {
    x = place.point.x - layout.width / 2;
    y = place.above ? place.point.y - 6 - layout.height : place.point.y + 6;
  }

  ctx.save();
  ctx.font = font;
  ctx.fillStyle = packedCss(style.color);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  layout.lines.forEach((line, index) => {
    let lineX = x;
    if (style.align === 'center') lineX += (layout.width - line.width) / 2;
    else if (style.align === 'right') lineX += layout.width - line.width;
    ctx.fillText(line.text, lineX, y + index * layout.lineHeight);
  });
  ctx.restore();
}
