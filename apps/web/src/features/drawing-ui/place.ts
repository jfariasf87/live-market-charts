// Ported from DegenView src/ui/drawing/layer/menu.rs (`bounds_of`, `toolbar`'s placement) and
// src/ui/drawing/layer/text_edit.rs (`EDITOR_WIDTH`, `EDITOR_MAX_WIDTH`, `editor_width`)
// (GPL-3.0-only).
// Where what floats over a drawing goes, in CSS pixels from the chart host's top-left: the
// selection's extent on screen (from the tools' own shapes, as the chart paints them), the
// toolbar above it (below when there is no room), and the editor over a text's place.

import type { Ctx2DTextMetrics } from '@md/chart/api';
import { type FrameState, fixedAdvanceMetrics, type Rect } from '@md/chart/api';
import { barAccess, type ToolContext } from '@md/drawings/api';
import type { DrawingController } from '@md/drawings/framework';
import type { Drawing, DrawingId } from '@md/protocol/drawing';

/** The gap (px) between the toolbar and the selection it floats over. */
export const TOOLBAR_GAP = 8;
/** Room (px) the toolbar keeps above the plot's top before it goes under the selection. */
const TOOLBAR_ROOM = 40;
/** How close (px) the toolbar may come to the plot's edges. */
export const TOOLBAR_INSET = 4;
/** The width (px) the editor starts at, and the widest it grows to follow a wide box. */
export const EDITOR_WIDTH = 200;
export const EDITOR_MAX_WIDTH = 480;

/** One frame as a tool reads it, for the shapes the controller keeps. */
export function toolContextOf(
  frame: FrameState,
  measure: (text: string, font: string) => Ctx2DTextMetrics = fixedAdvanceMetrics,
): ToolContext {
  return {
    projection: frame.projection,
    plot: frame.plot,
    bars: barAccess(frame.bars),
    magnet: frame.drawings.prefs.magnet,
    coarse: false,
    format: frame.format,
    theme: frame.theme,
    measure,
  };
}

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

function intersection(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right >= x && bottom >= y ? { x, y, width: right - x, height: bottom - y } : null;
}

/**
 * The extent on screen of the drawings `ids` names that show on this chart, cut to the plot: a
 * shape running off the plot keeps its toolbar over the part that shows. `null` when none shows.
 */
export function selectionBounds(
  controller: DrawingController,
  frame: FrameState,
  ids: readonly DrawingId[],
  context: ToolContext = toolContextOf(frame),
): Rect | null {
  const input = { timeframe: frame.market?.timeframe ?? null };
  let bounds: Rect | null = null;
  for (const row of frame.drawings.list) {
    if (!ids.includes(row.id) || !controller.shows(row, input)) continue;
    const drawing = row as Drawing;
    const spec = controller.specOf(drawing);
    const geometry = controller.geometry(drawing, context);
    const rect = spec === undefined || geometry === null ? null : spec.bounds(geometry);
    if (rect !== null) bounds = bounds === null ? rect : union(bounds, rect);
  }
  return bounds === null ? null : intersection(bounds, frame.plot);
}

/** Where the toolbar's middle sits, and whether it hangs above that point or below it. */
export interface ToolbarPlace {
  readonly x: number;
  readonly y: number;
  readonly above: boolean;
}

/** Above the selection, or below it when there is no room above (`toolbar`). */
export function toolbarPlace(bounds: Rect, plot: Rect): ToolbarPlace {
  const above = bounds.y - TOOLBAR_GAP > plot.y + TOOLBAR_ROOM;
  return {
    x: bounds.x + bounds.width / 2,
    y: above ? bounds.y - TOOLBAR_GAP : bounds.y + bounds.height + TOOLBAR_GAP,
    above,
  };
}

/** The left edge of a toolbar `width` wide centred on `x`, kept inside the plot. */
export function toolbarLeft(x: number, width: number, plot: Rect): number {
  const min = plot.x + TOOLBAR_INSET;
  const max = plot.x + plot.width - TOOLBAR_INSET - width;
  return Math.max(min, Math.min(x - width / 2, Math.max(min, max)));
}

/** How wide the editor of a text box `box` wide is (`editor_width`). */
export function editorWidth(box: Rect): number {
  return box.width > 0
    ? Math.min(Math.max(box.width, EDITOR_WIDTH), EDITOR_MAX_WIDTH)
    : EDITOR_WIDTH;
}
