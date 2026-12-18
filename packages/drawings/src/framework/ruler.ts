// Ported from DegenView src/ui/drawing/render.rs (`RulerReadout`, `duration`, `draw_ruler`,
// `TimeIndex::bars_between`) (GPL-3.0-only).
// The ruler: a measurement, not a drawing. It is stretched like a two-point tool, shows the price
// change, the percent, the bars and the time between its corners, and stays on screen until the
// next press on the plot, Escape, or the tool going down. No drawing holds it and no command names
// it, so it is never saved, synced or an undo step (`RULER_TOOL_ID`, design note on T-01).
import type { Ctx2D, FrameState, Rect } from '@md/chart/api';
import { withOpacity } from '@md/chart/theme';
import { fixed } from '@md/core/format';
import type { Anchor } from '@md/protocol/drawing';
import {
  DRAWING_TEXT_EN,
  type DrawingText,
  HANDLE_RADIUS,
  type ToolContext,
} from '../api/index.ts';
import { pointOf } from './anchors.ts';
import { paintHandle } from './paint.ts';

/** What a ruler measures (`RulerReadout`): pure data, so the text is tested without a painter. */
export interface RulerReadout {
  /** The end's price less the start's. */
  readonly priceDelta: number;
  /** The change as a percent of the start's price; 0 from a zero start. */
  readonly percent: number;
  /** The bars it spans, both ends included. */
  readonly bars: number;
  /** The time it spans, in whole seconds. */
  readonly spanSecs: number;
}

/** The readout of a ruler from `start` to `end` over `bars` bars (`RulerReadout::new`). */
export function rulerReadout(
  startPrice: number,
  endPrice: number,
  bars: number,
  spanSecs: number,
): RulerReadout {
  const priceDelta = endPrice - startPrice;
  return {
    priceDelta,
    percent: startPrice !== 0 ? (priceDelta / startPrice) * 100 : 0,
    bars,
    spanSecs: Math.abs(spanSecs),
  };
}

/** The bars between two times, both included (`bars_between`). */
export function barsBetween(first: number, second: number, ctx: ToolContext): number {
  const { projection } = ctx;
  const a = Math.round(projection.indexOfTime(first));
  const b = Math.round(projection.indexOfTime(second));
  return Number.isFinite(a) && Number.isFinite(b) ? Math.abs(b - a) + 1 : 1;
}

/** The readout of the ruler between `a` and `b` on this frame. */
export function readoutBetween(a: Anchor, b: Anchor, ctx: ToolContext): RulerReadout {
  return rulerReadout(
    a.price,
    b.price,
    barsBetween(a.time, b.time, ctx),
    Math.trunc((b.time - a.time) / 1000),
  );
}

/** A flat move counts as up, like a 0 % change (`is_upward`). */
export function isUpward(readout: RulerReadout): boolean {
  return readout.priceDelta >= 0;
}

function sign(readout: RulerReadout): string {
  return readout.priceDelta < 0 ? '-' : '+';
}

/** `+4.23%` (`percent_text`). */
export function percentText(readout: RulerReadout): string {
  return `${sign(readout)}${fixed(Math.abs(readout.percent), 2)}%`;
}

/** The change in the chart's own price writing (`price_text`): `+12.34`. */
export function priceText(readout: RulerReadout, price: (value: number) => string): string {
  return `${sign(readout)}${price(Math.abs(readout.priceDelta))}`;
}

/** `1 bar`, `23 bars` (`bars_text`). */
export function barsText(readout: RulerReadout, text: DrawingText = DRAWING_TEXT_EN): string {
  return text.bars(readout.bars);
}

/** A span as days, hours and minutes, empty under a minute (`duration`). */
export function duration(secs: number): string {
  const minutes = Math.trunc(secs / 60);
  if (minutes < 1) return '';
  const days = Math.trunc(minutes / 1440);
  const hours = Math.trunc(minutes / 60) % 24;
  const mins = minutes % 60;
  if (days === 0) {
    if (hours === 0) return `${mins}m`;
    return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`;
  }
  return hours === 0 ? `${days}d` : `${days}d ${hours}h`;
}

/** `23 bars · 1d 14h`, or the bars alone with no duration to report (`coverage_text`). */
export function coverageText(readout: RulerReadout, text: DrawingText = DRAWING_TEXT_EN): string {
  const span = duration(readout.spanSecs);
  return span === '' ? barsText(readout, text) : `${barsText(readout, text)} · ${span}`;
}

/** The readout card's size, and its gap from the box (`card_size`, `6.0`). */
const CARD = { width: 150, height: 38, gap: 6 } as const;
/** The box's wash (`with_alpha_byte(color, 36)`). */
const WASH_ALPHA = 36 / 255;
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/** The box between the ruler's corners, normalised. */
export function rulerBox(a: Anchor, b: Anchor, ctx: ToolContext): Rect {
  const [p, q] = [pointOf(a, ctx), pointOf(b, ctx)];
  return {
    x: Math.min(p.x, q.x),
    y: Math.min(p.y, q.y),
    width: Math.abs(q.x - p.x),
    height: Math.abs(q.y - p.y),
  };
}

/**
 * The ruler from `a` to `b` (`draw_ruler`): a box washed green when it measures upward and red
 * downward, dashed while it is stretched, its corners marked once it is done; and the readout card
 * under it (over it where the plot ends), kept on the plot.
 */
export function paintRuler(
  ctx: Ctx2D,
  a: Anchor,
  b: Anchor,
  frame: FrameState,
  tool: ToolContext,
  stretching: boolean,
): void {
  const readout = readoutBetween(a, b, tool);
  const { theme, plot } = frame;
  const color = isUpward(readout) ? theme.up : theme.down;
  const box = rulerBox(a, b, tool);
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  ctx.fillStyle = withOpacity(color, WASH_ALPHA);
  ctx.fillRect(box.x, box.y, box.width, box.height);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash(stretching ? [4, 3] : []);
  ctx.strokeRect(box.x + 0.5, box.y + 0.5, Math.max(box.width - 1, 0), Math.max(box.height - 1, 0));
  if (!stretching) {
    const corners = [
      { x: box.x, y: box.y },
      { x: box.x + box.width, y: box.y },
      { x: box.x + box.width, y: box.y + box.height },
      { x: box.x, y: box.y + box.height },
    ];
    for (const corner of corners) {
      paintHandle(
        ctx,
        { ...corner, part: { kind: 'width' }, control: false },
        color,
        theme.palette.surface,
      );
    }
  }
  ctx.restore();

  let top = box.y + box.height + CARD.gap;
  if (top + CARD.height > plot.y + plot.height) {
    top = Math.max(box.y - CARD.gap - CARD.height, plot.y);
  }
  const centre = box.x + box.width / 2;
  const left = Math.min(
    Math.max(centre - CARD.width / 2, plot.x),
    Math.max(plot.x + plot.width - CARD.width, plot.x),
  );
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(left, top, CARD.width, CARD.height, 4);
  ctx.fillStyle = withOpacity(theme.palette.surface, 0.95);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `10px ${MONO}`;
  ctx.fillStyle = color;
  ctx.fillText(
    `${percentText(readout)} (${priceText(readout, frame.format.price)})`,
    left + CARD.width / 2,
    top + 12,
  );
  ctx.font = `9px ${MONO}`;
  ctx.fillStyle = theme.palette.textSecondary;
  ctx.fillText(coverageText(readout, tool.text), left + CARD.width / 2, top + CARD.height - 11);
  ctx.restore();
}

/** How far a ruler's corner reaches, for tests and the cursor: a handle's radius and 3 px. */
export const RULER_CORNER_REACH = HANDLE_RADIUS + 3;
