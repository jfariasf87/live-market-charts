// Ported from DegenView src/ui/chart/card/frame.rs (`paint_frame`'s script tooltips),
// src/ui/chart/card/scripts.rs (`draw_script_pane`'s tooltip) and
// src/ui/chart/card/live_overlays.rs (`pine_tooltip`, `PINE_TOOLTIP_WIDTH`) (GPL-3.0-only).
// The tooltip a script gave the label or table cell under the pointer, floating over the chart once
// the pointer has rested there, as egui shows a tooltip: after half a second still, and at once
// while another is already up.
import {
  type Ctx2D,
  type FramePointer,
  type FrameState,
  LAYERS,
  type Layer,
} from '../../api/index.ts';
import { TOOLTIP_BOX_OPACITY } from '../../crosshair/values-tooltip.ts';
import type { HitRegistry } from '../../hit/index.ts';
import { withOpacity } from '../../theme/index.ts';
import { panePlotRect, resolvePineFrames } from '../panes/index.ts';
import { mainShown, targetForMain, targetForPane } from '../series/paint.ts';
import {
  type HoverTarget,
  hasTooltips,
  hoverTargets,
  hoverTargetsInOrder,
  targetAt,
} from './paint.ts';
import { pineFont } from './text.ts';

/** How long the pointer rests on a target before its tooltip shows (egui's `tooltip_delay`). */
export const TOOLTIP_DELAY = 500;
/** The widest a tooltip's text runs before it wraps (`PINE_TOOLTIP_WIDTH`). */
export const TOOLTIP_MAX_WIDTH = 320;
const TOOLTIP_FONT_SIZE = 12;
/** The tooltip's margin around its text (egui's popup margin). */
const TOOLTIP_MARGIN = 6;
/** How far the tooltip sits from the pointer. */
const TOOLTIP_OFFSET = 16;

/**
 * The script tooltip at `pointer` (`paint_frame` and `draw_script_pane`): over the price chart the
 * scripts' labels and tables in the order they are painted (`hoverTargetsInOrder`), over a script
 * pane that script's own. `null` over nothing with a tooltip.
 */
export function pineTooltipAt(
  ctx: Ctx2D,
  frame: FrameState,
  pointer: Pick<FramePointer, 'x' | 'y' | 'region' | 'pane'>,
): HoverTarget | null {
  if (frame.pine.length === 0) return null;
  const point = { x: pointer.x, y: pointer.y };
  if (pointer.region === 'plot') {
    if (!mainShown(frame)) return null;
    const layers = resolvePineFrames(frame.pine).overlayOutputs.map(
      (entry) => [targetForMain(frame, entry.output), entry.behind] as const,
    );
    return targetAt(hoverTargetsInOrder(layers, ctx), point);
  }
  if (pointer.region !== 'pane') return null;
  const pane = frame.panes.find((candidate) => candidate.instanceId === pointer.pane);
  if (pane === undefined) return null;
  const rect = panePlotRect(frame.plot, pane);
  const entry = resolvePineFrames(frame.pine).paneOutputs.find(
    (candidate) => candidate.instanceId === pane.instanceId,
  );
  if (rect === null || entry === undefined || !hasTooltips(entry.output)) return null;
  return targetAt(
    hoverTargets(ctx, targetForPane(frame, pane.instanceId, rect, entry.output)),
    point,
  );
}

/** `word` cut anywhere into rows no wider than `maxWidth`, as egui cuts a word too long to fit. */
function breakAnywhere(ctx: Ctx2D, word: string, maxWidth: number): string[] {
  const rows: string[] = [];
  let row = '';
  for (const char of word) {
    if (row !== '' && ctx.measureText(row + char).width > maxWidth) {
      rows.push(row);
      row = char;
    } else {
      row += char;
    }
  }
  rows.push(row);
  return rows;
}

/**
 * `text` in rows no wider than `maxWidth` in the font set on `ctx`: each line the script wrote,
 * wrapped between words, a word wider than a row cut where it reaches the edge.
 */
export function wrapText(ctx: Ctx2D, text: string, maxWidth: number): string[] {
  const fits = (candidate: string): boolean => ctx.measureText(candidate).width <= maxWidth;
  const rows: string[] = [];
  for (const paragraph of text.split('\n')) {
    let row = '';
    for (const token of paragraph.match(/\S+\s*/g) ?? []) {
      const word = token.trimEnd();
      if (fits((row + word).trimEnd())) {
        row += token;
        continue;
      }
      if (row !== '') rows.push(row.trimEnd());
      if (fits(word)) {
        row = token;
        continue;
      }
      const pieces = breakAnywhere(ctx, word, maxWidth);
      rows.push(...pieces.slice(0, -1));
      row = `${pieces.at(-1) ?? ''}${token.slice(word.length)}`;
    }
    rows.push(row.trimEnd());
  }
  return rows;
}

/**
 * Paints `text` in a box beside `pointer`, kept inside the chart: below and right of a mouse, above
 * a finger, which would cover it, and on the other side where there is no room.
 */
export function paintTooltip(
  ctx: Ctx2D,
  frame: FrameState,
  text: string,
  pointer: Pick<FramePointer, 'x' | 'y' | 'coarse'>,
): void {
  const { palette } = frame.theme;
  ctx.font = pineFont(TOOLTIP_FONT_SIZE, palette.fontFamily);
  const rows = wrapText(ctx, text, TOOLTIP_MAX_WIDTH);
  const metrics = ctx.measureText(rows[0] ?? '');
  const box = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
  const lineHeight = box > 0 ? box : TOOLTIP_FONT_SIZE;
  const textWidth = rows.reduce((widest, row) => Math.max(widest, ctx.measureText(row).width), 0);
  const width = textWidth + 2 * TOOLTIP_MARGIN;
  const height = rows.length * lineHeight + 2 * TOOLTIP_MARGIN;
  const roomRight = frame.size.cssWidth;
  const roomBottom = frame.size.cssHeight;

  let x = pointer.x + TOOLTIP_OFFSET;
  if (x + width > roomRight) x = pointer.x - TOOLTIP_OFFSET - width;
  const above = pointer.y - TOOLTIP_OFFSET - height;
  const below = pointer.y + TOOLTIP_OFFSET;
  let y = pointer.coarse ? above : below;
  if (pointer.coarse && y < 0) y = below;
  if (!pointer.coarse && y + height > roomBottom) y = above;
  x = Math.min(Math.max(x, 0), Math.max(roomRight - width, 0));
  y = Math.min(Math.max(y, 0), Math.max(roomBottom - height, 0));

  ctx.fillStyle = withOpacity(palette.surface, TOOLTIP_BOX_OPACITY);
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 0.5, y + 0.5, Math.max(width - 1, 0), Math.max(height - 1, 0));
  ctx.fillStyle = palette.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  rows.forEach((row, index) => {
    if (row !== '') {
      ctx.fillText(
        row,
        x + TOOLTIP_MARGIN,
        y + TOOLTIP_MARGIN + index * lineHeight + metrics.fontBoundingBoxAscent,
      );
    }
  });
}

/**
 * The script tooltip's layer, over everything on the overlay canvas as egui's tooltips float over
 * the chart. A mouse shows a tooltip once it has rested `TOOLTIP_DELAY` on a target, or at once
 * while one is already up; a finger shows it while it holds the values, as only a long press puts a
 * finger's pointer on the chart. Nothing shows while a mouse button holds the values, or over a
 * button the chart drew (`hits`).
 */
export function pineTooltipLayer(hits: HitRegistry): Layer {
  let restX = Number.NaN;
  let restY = Number.NaN;
  let restSince = 0;
  let shown = false;
  let waiting = false;
  return {
    id: 'pine-tooltip',
    canvas: LAYERS.navigation.canvas,
    order: LAYERS.navigation.order + 50,
    reads: ['pointer', 'layout', 'theme', 'look', 'bars', 'view', 'pine'],
    paint(ctx, frame) {
      waiting = false;
      const { pointer, now } = frame;
      if (pointer === null) {
        shown = false;
        restX = Number.NaN;
        restY = Number.NaN;
        return;
      }
      if (pointer.x !== restX || pointer.y !== restY) {
        restX = pointer.x;
        restY = pointer.y;
        restSince = now;
      }
      if ((pointer.holding && !pointer.coarse) || hits.at(pointer.x, pointer.y) !== null) {
        shown = false;
        return;
      }
      ctx.save();
      const target = pineTooltipAt(ctx, frame, pointer);
      if (target === null) {
        shown = false;
      } else if (shown || pointer.coarse || now - restSince >= TOOLTIP_DELAY) {
        shown = true;
        paintTooltip(ctx, frame, target.text, pointer);
      } else {
        waiting = true;
      }
      ctx.restore();
    },
    animating() {
      return waiting;
    },
  };
}
