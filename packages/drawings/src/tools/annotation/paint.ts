// Ported from DegenView src/ui/drawing/layer/draw.rs (`paint`: the fill, the frames, the text; the
// `TextMode::Invite` text place) (GPL-3.0-only).
// Paints a Text or Price label drawing with the framework's fill and stroke helpers: the box
// filled, its border (or, with none, a faint frame while it is hovered or selected), then its
// words. Handles and a locked drawing's frame are the framework's.
import type { Ctx2D } from '@md/chart/api';
import { packedCss, withOpacity } from '@md/chart/theme';
import { CAPS, capsHas, resolveDrawingStyle, toolCaps } from '@md/core/drawing/style';
import type { Drawing } from '@md/protocol/drawing';
import { DRAWING_TEXT_EN, type PaintState, type ToolContext } from '../../api/index.ts';
import { emphasized, fillPath, strokeLook, strokePath } from '../../framework/index.ts';
import { textColor } from '../lines/text.ts';
import type { AnnotationGeometry } from './geometry.ts';
import { paintBoxText } from './text.ts';

/** The alpha of the frame a box without a border shows while hovered or selected (`120 / 255`). */
const FRAME_ALPHA = 120 / 255;

/** What the box says: what its tool writes itself, then its own words (`shown_text`). */
function shownText(heading: string | null, own: string): string {
  if (heading === null) return own;
  return own.trim() === '' ? heading : `${heading}\n${own}`;
}

/** Paints one Text or Price label drawing from its projected `geometry`. */
export function paintAnnotation(
  ctx: Ctx2D,
  geometry: AnnotationGeometry,
  drawing: Drawing,
  state: PaintState,
  tool: ToolContext,
): void {
  const style = resolveDrawingStyle(drawing.style);
  const look = strokeLook(drawing.style);

  if (style.fill.enabled) fillPath(ctx, geometry.outline, packedCss(style.fill.color));
  if (style.border.enabled) {
    const { color, width, dash } = style.border;
    strokePath(ctx, geometry.outline, { color: packedCss(color), width, dash }, true);
  } else if (emphasized(state)) {
    // A box without a border still shows how far it reaches while it is hovered or selected.
    const faint = { color: withOpacity(look.color, FRAME_ALPHA), width: 1, dash: 'solid' } as const;
    strokePath(ctx, geometry.outline, faint, true);
  }

  // A selected box that takes its words where it sits shows where to click, faintly, when it has
  // none or hides them.
  const invite =
    state.selected &&
    !state.preview &&
    drawing.locked !== true &&
    capsHas(toolCaps(drawing.tool), CAPS.INLINE_TEXT);
  if (style.hideText && !invite) return;

  const own = drawing.text ?? '';
  if (invite && (own.trim() === '' || style.hideText)) {
    const words = own.trim() === '' ? (tool.text ?? DRAWING_TEXT_EN).addText : own;
    paintBoxText(ctx, geometry.box, words, style.text, textColor(style.text, true), tool, true);
    return;
  }
  paintBoxText(
    ctx,
    geometry.box,
    shownText(geometry.heading, own),
    style.text,
    textColor(style.text, false),
    tool,
  );
}
