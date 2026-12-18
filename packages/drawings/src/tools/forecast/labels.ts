// Ported from DegenView src/ui/drawing/layer/draw.rs (`draw_labels`, `LABEL_GAP`,
// `LABEL_CLEARANCE`, `LABEL_TRIES`) and `PivotLabel`, `LabelLook::Plate` in shape.rs
// (GPL-3.0-only).
// Text on a plate of its own colour, pinned to a point of a shape: a position's stats, a
// measurement's numbers. Each is laid out when it is painted, where text can be sized, and gives
// way along its push to the labels already placed, so two never sit on each other.
import type { CssColor, Ctx2D, Point, Rect } from '@md/chart/api';
import type { ResolvedTextStyle } from '@md/core/drawing/style';
import type { ToolContext } from '../../api/index.ts';
import { intersects } from '../../framework/index.ts';
import { layoutBlock, paintBlock } from '../annotation/text.ts';

/** A label on a plate of its own colour, in an ink of its own (`PivotLabel`, `LabelLook::Plate`). */
export interface PlateLabel {
  /** The point it is pinned to. */
  readonly at: Point;
  /** One or more lines. */
  readonly text: string;
  readonly fill: CssColor;
  readonly ink: CssColor;
  /** `on` the point, or `beside` it, kept a gap off along its `push` (`LabelPlace`). */
  readonly place: 'on' | 'beside';
  /** The way it sits from its point and gives way to another label: -1 up, 1 down. */
  readonly push: number;
  /** Shown only while the drawing is selected (a position's stats, unless always shown). */
  readonly onSelect: boolean;
}

/** Space (px) between a point and the plate beside it. */
const LABEL_GAP = 7;
/** Space (px) kept between two plates that would meet. */
const LABEL_CLEARANCE = 2;
/** How many times a plate gives way to the ones already placed before it stays where it is. */
const LABEL_TRIES = 5;
/** The widest a plate's text runs before it wraps. */
const LABEL_WRAP = 600;
/** A plate's padding round its text, and the radius of its corners. */
const PLATE_PAD = { x: 6, y: 2.5 } as const;
const PLATE_RADIUS = 4;

/**
 * Paints `labels` in order (`draw_labels`), those that wait for a selection only while
 * `selected`. A plate that meets one already placed moves a step along its push, up to
 * `LABEL_TRIES` times, then stays where it is.
 */
export function paintPlateLabels(
  ctx: Ctx2D,
  labels: readonly PlateLabel[],
  style: ResolvedTextStyle,
  selected: boolean,
  tool: ToolContext,
): void {
  const placed: Rect[] = [];
  for (const label of labels) {
    if (label.onSelect && !selected) continue;
    const block = layoutBlock(label.text, style, LABEL_WRAP, tool);
    const width = block.width + 2 * PLATE_PAD.x;
    const height = block.height + 2 * PLATE_PAD.y;
    const step = height + LABEL_CLEARANCE;
    const rectAt = (tries: number): Rect => {
      const along = tries * step;
      const centreY =
        label.place === 'on'
          ? label.at.y + label.push * along
          : label.at.y + label.push * (LABEL_GAP + height / 2 + along);
      return { x: label.at.x - width / 2, y: centreY - height / 2, width, height };
    };
    let rect = rectAt(0);
    for (let tries = 1; tries <= LABEL_TRIES; tries += 1) {
      if (!placed.some((other) => intersects(other, rect))) break;
      rect = rectAt(tries);
    }
    placed.push(rect);

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.width, rect.height, PLATE_RADIUS);
    ctx.fillStyle = label.fill;
    ctx.fill();
    ctx.restore();
    paintBlock(
      ctx,
      block,
      { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
      style.align,
      label.ink,
    );
  }
}
