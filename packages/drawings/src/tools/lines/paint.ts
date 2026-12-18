// Ported from DegenView src/ui/drawing/layer/draw.rs (`paint` for lines, heads, middle dot,
// arrow extras and inline text) (GPL-3.0-only).
// Paints any of the seven v1 line tools with `@md/drawings/framework`'s shared stroke, halo and
// fill helpers; handles, locked frames and axis tags are painted by the framework.
import type { Ctx2D } from '@md/chart/api';
import { withOpacity } from '@md/chart/theme';
import { CAPS, capsHas, resolveDrawingStyle, toolCaps } from '@md/core/drawing/style';
import type { Drawing } from '@md/protocol/drawing';
import { DRAWING_TEXT_EN, type PaintState, type ToolContext } from '../../api/index.ts';
import {
  emphasized,
  fillPath,
  HALO_ALPHA,
  paintHalo,
  strokeLook,
  strokePath,
} from '../../framework/index.ts';
import type { LineGeometry } from './geometry.ts';
import { paintLineExtras } from './readout.ts';
import { layoutLineText, paintLineText, textColor } from './text.ts';

/** Halo width around solid arrowheads (`Stroke::new(4.0, ...)`). */
const SOLID_HALO_WIDTH = 4;

/** Paints one line drawing from its projected `geometry`, leaving `ctx` as it found it. */
export function paintLine(
  ctx: Ctx2D,
  geometry: LineGeometry,
  drawing: Drawing,
  state: PaintState,
  tool: ToolContext,
): void {
  const style = resolveDrawingStyle(drawing.style);
  const look = strokeLook(drawing.style);

  if (emphasized(state)) {
    for (const path of geometry.lines) {
      paintHalo(ctx, path, look);
    }
    const solidHalo = {
      color: withOpacity(look.color, HALO_ALPHA),
      width: SOLID_HALO_WIDTH,
      dash: 'solid' as const,
    };
    for (const solid of geometry.solids) {
      strokePath(ctx, solid, solidHalo, true);
    }
  }

  for (const path of geometry.lines) {
    strokePath(ctx, path, look);
  }

  const solidEdge = { color: look.color, width: 1, dash: 'solid' as const };
  for (const solid of geometry.solids) {
    fillPath(ctx, solid, look.color);
    // The hairline stroke antialiases the filled triangle edge (`draw.rs:752`).
    strokePath(ctx, solid, solidEdge, true);
  }

  if (geometry.middleDot !== null) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(
      geometry.middleDot.x,
      geometry.middleDot.y,
      Math.max(look.width + 2, 3),
      0,
      Math.PI * 2,
    );
    ctx.fillStyle = look.color;
    ctx.fill();
    ctx.restore();
  }

  if (geometry.arrow !== null) {
    paintLineExtras(ctx, geometry.arrow, drawing, style, look.color, state.selected, tool);
  }

  if (geometry.text === null) return;
  const invite =
    state.selected &&
    !state.preview &&
    drawing.locked !== true &&
    capsHas(toolCaps(drawing.tool), CAPS.INLINE_TEXT);
  if (style.hideText && !invite) return;

  const rawText = drawing.text ?? '';
  const empty = rawText.trim() === '';
  if (invite && (empty || style.hideText)) {
    const words = empty ? (tool.text ?? DRAWING_TEXT_EN).addText : rawText;
    const layout = layoutLineText(
      geometry.text,
      words,
      style.text,
      tool.theme.palette.fontFamily,
      tool.measure,
      true,
    );
    if (layout !== null) paintLineText(ctx, layout, style.text.align, textColor(style.text, true));
    return;
  }

  if (!empty) {
    const layout = layoutLineText(
      geometry.text,
      rawText,
      style.text,
      tool.theme.palette.fontFamily,
      tool.measure,
    );
    if (layout !== null) {
      paintLineText(ctx, layout, style.text.align, textColor(style.text, false));
    }
  }
}
