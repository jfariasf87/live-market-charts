// Ported from DegenView src/ui/chart/card/overlays.rs (`spread`, and where `paint_overlay_tags`
// puts each tag) (GPL-3.0-only).
// Where the compared markets' last-value tags go: on the price axis for a line on the chart's
// scale, pushed off the chart's own last-price tag, and in the plot's right edge for one on a
// scale of its own. Their painter reads these places, and so does the countdown under the
// last-price tag, which gives way to a tag on the axis.
import { BAR_STRIDE, type PackedColor } from '@md/protocol/base';
import { BAR_OFFSET, barCount, type FrameState, type Rect } from '../api/index.ts';
import { MIN_PLOT_HEIGHT } from '../layout/index.ts';
import { themeMetrics } from '../theme/index.ts';
import {
  lastInView,
  onChartAxis,
  overlayFrameOf,
  overlayLineText,
  overlayLineY,
} from './resolve.ts';

/** A tag to place: its height, its fill and its text. */
export interface Tag {
  readonly y: number;
  readonly fill: PackedColor;
  readonly text: string;
}

/**
 * Pushes tags apart so neighbours do not stack, keeping them in the plot, top to bottom
 * (`spread`). One that sits on a tag the chart itself draws (its last price, at `fixed`) steps off
 * it to the side it was already on, instead of hiding it.
 */
export function spread(
  tags: readonly Tag[],
  half: number,
  plot: Rect,
  fixed: number | null,
): Tag[] {
  const gap = 2 * half + 1;
  const moved = tags.map((tag) => {
    if (fixed === null || Math.abs(tag.y - fixed) >= gap) return tag;
    return { ...tag, y: tag.y >= fixed ? fixed + gap : fixed - gap };
  });
  moved.sort((a, b) => a.y - b.y);
  const top = plot.y + half;
  const bottom = plot.y + plot.height - half;
  let floor = Number.NEGATIVE_INFINITY;
  return moved.map((tag) => {
    const y = Math.min(Math.max(Math.max(tag.y, floor), top), bottom);
    floor = y + gap;
    return { ...tag, y };
  });
}

/** The compared markets' tags as they are placed: on the price axis, and inside the plot. */
export interface CompareTags {
  readonly axis: readonly Tag[];
  readonly inside: readonly Tag[];
}

const NO_TAGS: CompareTags = { axis: [], inside: [] };

/**
 * Where `frame`'s compared markets' last values are tagged: each labelled line drawn whose last
 * value in view is on the plot, spread apart; none while the chart shows no price.
 */
export function compareTags(frame: FrameState): CompareTags {
  const { plot, scale } = frame;
  if (scale === null || plot.height < MIN_PLOT_HEIGHT) return NO_TAGS;
  const axis: Tag[] = [];
  const inside: Tag[] = [];
  for (const line of overlayFrameOf(frame).lines) {
    if (line.state !== 'drawn' || !line.overlay.showLabel) continue;
    const last = lastInView(line);
    if (last === null) continue;
    const y = overlayLineY(line, last.value, scale);
    if (y === null || y < plot.y || y > plot.y + plot.height) continue;
    const text = overlayLineText(
      line,
      last.value,
      scale.mode,
      frame.format.price,
      frame.format.tag,
    );
    (onChartAxis(line) ? axis : inside).push({ y, fill: line.overlay.color, text });
  }
  if (axis.length === 0 && inside.length === 0) return NO_TAGS;
  const half = themeMetrics(frame.theme).tagHalfHeight;
  const count = barCount(frame.candles);
  const lastClose = frame.candles[(count - 1) * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
  const mainY = count > 0 ? frame.projection.y(lastClose) : Number.NaN;
  return {
    axis: spread(axis, half, plot, Number.isFinite(mainY) ? mainY : null),
    inside: spread(inside, half, plot, null),
  };
}
