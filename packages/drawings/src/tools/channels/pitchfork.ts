// Ported from DegenView src/ui/drawing/layer/{line_shapes,draw}.rs (`pitchfork`, `Prong`, the
// painting of bands and guides) (GPL-3.0-only).
// The four Andrews pitchforks (Original, Schiff, Modified Schiff, Inside) through three pivots.
// They differ only in where the median starts (`fork` in `@md/core/drawing/geometry`): the
// median, the levels parallel to it on both sides, and the regions between neighbouring lines are
// worked here in screen space, so a fork keeps its shape when the chart is zoomed.
import type { Ctx2D, Point, Rect } from '@md/chart/api';
import { opaque, packedCss, withOpacity } from '@md/chart/theme';
import {
  addPoints,
  allFinitePoints,
  clipPolygon,
  FORK_LENGTH,
  fork,
  forkLevelEnd,
  forkLevelStart,
  forkMedianEnd,
  lineInRect,
  polygonContains,
  reach,
  rectContains,
  rectExpand,
  scaleVec,
  subPoints,
  vecLength,
} from '@md/core/drawing/geometry';
import { type PitchforkVariant, resolveDrawingStyle, withAlpha } from '@md/core/drawing/style';
import type { PackedColor } from '@md/protocol/base';
import type { Drawing, V1DrawingToolId } from '@md/protocol/drawing';
import type { LineDash } from '@md/protocol/layout';
import type { Handle, PaintState, ToolContext, ToolSpec } from '../../api/index.ts';
import {
  emphasized,
  fillPath,
  paintHalo,
  pointOf,
  strokeLook,
  strokePath,
  tracePath,
} from '../../framework/index.ts';
import {
  anchorHandle,
  finishBounds,
  nearStrokes,
  paintStyledLines,
  type StyledLine,
} from './shared.ts';

/** A guide's alpha, of the stroke's colour (`with_alpha_byte(color, 160)`). */
const GUIDE_ALPHA = 160 / 255;
/** A guide's dashes and gaps (`Shape::dashed_line(.., 4.0, 3.0)`). */
const GUIDE_DASH: readonly number[] = [4, 3];

/** A region between two neighbouring lines of a fork, cut to the plot (`shape::Band`). */
export interface ForkBand {
  readonly polygon: readonly Point[];
  readonly color: PackedColor;
}

/** The projected screen shape of a pitchfork for one frame (`shape::Screen`). */
export interface PitchforkGeometry {
  /** The median, as much of it as shows; the pivots' segment when the fork has no handle. */
  readonly lines: readonly (readonly [Point, Point])[];
  /** The enabled levels on both sides of the median, from the lowest ratio to the highest. */
  readonly styled: readonly StyledLine[];
  /** The regions between neighbouring lines, lowest key first, each in its outer line's colour. */
  readonly bands: readonly ForkBand[];
  /** The two segments joining the pivots, shown while the fork is selected. */
  readonly guides: readonly (readonly [Point, Point])[];
  /** P1, P2 and P3. */
  readonly handles: readonly Handle[];
  readonly bounds: Rect;
  /** Whether the style paints the bands, and so whether a press inside one picks the fork. */
  readonly fillEnabled: boolean;
}

/** One line of a fork before it is cut to the plot (`Prong`). */
interface Prong {
  /** Where it sits across the fork: the median is 0, a level is its ratio on either side. */
  readonly key: number;
  readonly start: Point;
  readonly end: Point;
  readonly color: PackedColor;
  readonly width: number;
  readonly dash: LineDash;
  readonly median: boolean;
}

function projectFork(
  variant: PitchforkVariant,
): (drawing: Drawing, ctx: ToolContext) => PitchforkGeometry | null {
  return (drawing, ctx) => {
    const [a, b, c] = drawing.anchors;
    if (a === undefined || b === undefined || c === undefined) return null;
    const [p1, p2, p3] = [pointOf(a, ctx), pointOf(b, ctx), pointOf(c, ctx)];
    if (!allFinitePoints([p1, p2, p3])) return null;

    const style = resolveDrawingStyle(drawing.style);
    const { plot } = ctx;
    const before = style.extendLeft;
    const after = style.extendRight;
    const handles = [anchorHandle(0, p1), anchorHandle(1, p2), anchorHandle(2, p3)];
    const guides: readonly (readonly [Point, Point])[] = [
      [p1, p2],
      [p2, p3],
    ];
    const lines: (readonly [Point, Point])[] = [];
    const styled: StyledLine[] = [];
    const bands: ForkBand[] = [];
    const finish = (): PitchforkGeometry | null => {
      const bounds = finishBounds(
        [
          ...lines,
          ...styled.map((line) => line.path),
          ...bands.map((each) => each.polygon),
          ...guides,
          handles,
        ],
        style.stroke.width,
      );
      return bounds === null
        ? null
        : { lines, styled, bands, guides, handles, bounds, fillEnabled: style.fill.enabled };
    };

    const built = fork(variant, p1, p2, p3);
    if (built === null) {
      // No handle to run lines along: the pivots' segment stands for the fork.
      lines.push([p1, p2]);
      return finish();
    }

    const oneColor = (color: PackedColor): PackedColor =>
      style.useOneColor ? style.stroke.color : color;
    const prongs: Prong[] = [
      {
        key: 0,
        start: built.origin,
        end: forkMedianEnd(built),
        color: style.stroke.color,
        width: style.stroke.width,
        dash: style.stroke.dash,
        median: true,
      },
    ];
    for (const level of style.pitchforkLevels) {
      if (!level.line.enabled || level.ratio === 0) continue;
      for (const side of [-1, 1]) {
        prongs.push({
          key: level.ratio * side,
          start: forkLevelStart(built, level.ratio, side),
          end: forkLevelEnd(built, level.ratio, side),
          color: oneColor(level.line.color),
          width: level.line.width,
          dash: level.line.dash,
          median: false,
        });
      }
    }
    prongs.sort((x, y) => x.key - y.key);

    for (const prong of prongs) {
      const piece = lineInRect(prong.start, prong.end, plot, before, after);
      if (piece === null) continue;
      if (prong.median) lines.push(piece);
      else styled.push({ path: piece, color: prong.color, width: prong.width, dash: prong.dash });
    }

    // The regions between neighbouring lines, from the base on, in the colour of the outer line.
    const direction = scaleVec(built.handle, 1 / vecLength(built.handle));
    const run = reach(built.origin, plot) + vecLength(built.handle) * FORK_LENGTH;
    const along = (prong: Prong): readonly [Point, Point] => {
      const from = prong.median
        ? addPoints(built.origin, scaleVec(built.handle, built.start))
        : prong.start;
      return [
        before ? subPoints(from, scaleVec(direction, run)) : from,
        after ? addPoints(from, scaleVec(direction, run)) : prong.end,
      ];
    };
    for (let index = 1; index < prongs.length; index += 1) {
      const [lower, upper] = [prongs[index - 1], prongs[index]];
      if (lower === undefined || upper === undefined) continue;
      const outer = Math.abs(lower.key) >= Math.abs(upper.key) ? lower : upper;
      const [s0, e0] = along(lower);
      const [s1, e1] = along(upper);
      bands.push({
        polygon: clipPolygon([s0, e0, e1, s1], plot),
        color: withAlpha(outer.color, style.fill.color & 0xff),
      });
    }
    return finish();
  };
}

function hitFork(geometry: PitchforkGeometry, point: Point, tolerance: number): boolean {
  if (!rectContains(rectExpand(geometry.bounds, tolerance), point)) return false;
  if (nearStrokes(geometry.lines, geometry.styled, point, tolerance)) return true;
  return (
    geometry.fillEnabled && geometry.bands.some((each) => polygonContains(each.polygon, point))
  );
}

function paintFork(
  ctx: Ctx2D,
  geometry: PitchforkGeometry,
  drawing: Drawing,
  state: PaintState,
): void {
  const style = resolveDrawingStyle(drawing.style);
  const look = strokeLook(drawing.style);
  if (style.fill.enabled) {
    for (const each of geometry.bands) fillPath(ctx, each.polygon, packedCss(each.color));
  }
  paintStyledLines(ctx, geometry.styled);
  if (emphasized(state)) {
    for (const median of geometry.lines) paintHalo(ctx, median, look);
  }
  for (const median of geometry.lines) strokePath(ctx, median, look);
  if (state.selected) {
    // The construction lines joining the pivots, in the stroke's colour made faint.
    ctx.save();
    ctx.strokeStyle = withOpacity(opaque(look.color), GUIDE_ALPHA);
    ctx.lineWidth = 1;
    ctx.setLineDash([...GUIDE_DASH]);
    for (const guide of geometry.guides) {
      tracePath(ctx, guide);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function pitchforkTool(
  id: Extract<
    V1DrawingToolId,
    'pitchfork' | 'schiff_pitchfork' | 'modified_schiff_pitchfork' | 'inside_pitchfork'
  >,
  variant: PitchforkVariant,
): ToolSpec<PitchforkGeometry> {
  return {
    id,
    geometry: projectFork(variant),
    hitTest: hitFork,
    handles: (geometry) => geometry.handles,
    bounds: (geometry) => geometry.bounds,
    paint: paintFork,
  };
}

/** Original pitchfork: the median starts at P1. */
export const PITCHFORK = pitchforkTool('pitchfork', 'standard');

/** Schiff pitchfork: the median starts at P1's time, at the price halfway to P2. */
export const SCHIFF_PITCHFORK = pitchforkTool('schiff_pitchfork', 'schiff');

/** Modified Schiff pitchfork: the median starts halfway between P1 and P2 in time and price. */
export const MODIFIED_SCHIFF_PITCHFORK = pitchforkTool(
  'modified_schiff_pitchfork',
  'modified_schiff',
);

/** Inside pitchfork: the median runs from the middle of P1 and P2 to P3, levels across P1 and P2. */
export const INSIDE_PITCHFORK = pitchforkTool('inside_pitchfork', 'inside');
