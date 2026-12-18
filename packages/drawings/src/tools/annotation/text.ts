// Ported from DegenView src/ui/drawing/layer/{text,note_shapes}.rs (`dimensions`, `Width`) and
// src/ui/drawing/layer/draw.rs (`draw_text`, `TextPlace::Inside`) (GPL-3.0-only).
// Words inside a box: how big the box is for them, and where they sit in it. The same layout sizes
// the box and paints the words, so the shape a click is tested against, the handles and the editor
// open over the box the text is painted in.
import type { CssColor, Ctx2D, Point, Rect } from '@md/chart/api';
import { boxSize, type Vec2 } from '@md/core/drawing/geometry';
import {
  type ResolvedDrawingStyle,
  type ResolvedTextStyle,
  wrappedWidth,
} from '@md/core/drawing/style';
import { DRAWING_TEXT_EN, type ToolContext } from '../../api/index.ts';
import { paintLineText, TEXT_PAD, textFont, wrapText } from '../lines/text.ts';
import { MIN_WRAP } from '../shapes/shared.ts';

/** The height of a line, as a multiple of the text's size: what the line tools lay text out at. */
const LINE_HEIGHT = 1.25;

/** Words laid out in lines: ready to size a box and to paint. */
export interface TextBlock {
  readonly lines: readonly string[];
  /** The widest line. */
  readonly width: number;
  readonly height: number;
  readonly lineHeight: number;
  readonly font: string;
}

/**
 * `text` in `style`, wrapped at `wrap` pixels (never narrower than `MIN_WRAP`; `Infinity` for no
 * wrapping), as the context that paints it will set it (`layout_job`). `italic` forces the faint
 * invitation's slant.
 */
export function layoutBlock(
  text: string,
  style: ResolvedTextStyle,
  wrap: number,
  tool: ToolContext,
  italic = false,
): TextBlock {
  const font = textFont(style, tool.theme.palette.fontFamily, italic);
  const lines = wrapText(text, Math.max(wrap, MIN_WRAP), font, tool.measure);
  let width = 0;
  for (const line of lines) width = Math.max(width, tool.measure(line, font).width);
  const lineHeight = style.size * LINE_HEIGHT;
  return { lines, width, height: Math.max(lines.length, 1) * lineHeight, lineHeight, font };
}

/**
 * The size of the box that holds `shown` (`dimensions`): as wide as the words, or as wide as the
 * style says (`wrapped`) with the words wrapped to it, and as tall as the lines come to. An empty
 * text measures as a placeholder.
 */
export function boxDimensions(
  shown: string,
  style: ResolvedDrawingStyle,
  wrapped: boolean,
  tool: ToolContext,
): Vec2 {
  const words = shown.trim() === '' ? (tool.text ?? DRAWING_TEXT_EN).placeholder : shown;
  if (!wrapped) {
    const natural = layoutBlock(words, style.text, Number.POSITIVE_INFINITY, tool);
    return boxSize({ x: natural.width, y: natural.height }, TEXT_PAD, { x: 0, y: 0 });
  }
  const outer = wrappedWidth(style);
  const block = layoutBlock(words, style.text, outer - 2 * TEXT_PAD, tool);
  return { x: outer, y: Math.ceil(block.height) + 2 * TEXT_PAD };
}

/**
 * Paints `block` centred on `center`, each line aligned within the block as the text's alignment
 * says: the words of a plate, and of a box once its place is worked out.
 */
export function paintBlock(
  ctx: Ctx2D,
  block: TextBlock,
  center: Point,
  align: ResolvedTextStyle['align'],
  color: CssColor,
): void {
  const box: Rect = {
    x: center.x - block.width / 2,
    y: center.y - block.height / 2,
    width: block.width,
    height: block.height,
  };
  paintLineText(ctx, { ...block, center, angle: 0, box }, align, color);
}

/**
 * Paints `text` inside `rect` (`draw_text`, `TextPlace::Inside`): wrapped to the box less its
 * padding, the block placed by the text's own alignment, each line aligned within it.
 */
export function paintBoxText(
  ctx: Ctx2D,
  rect: Rect,
  text: string,
  style: ResolvedTextStyle,
  color: CssColor,
  tool: ToolContext,
  italic = false,
): void {
  if (text.trim() === '') return;
  const block = layoutBlock(text, style, rect.width - 2 * TEXT_PAD, tool, italic);
  let left: number;
  if (style.align === 'left') left = rect.x + TEXT_PAD;
  else if (style.align === 'right') left = rect.x + rect.width - TEXT_PAD - block.width;
  else left = rect.x + rect.width / 2 - block.width / 2;
  let top: number;
  if (style.valign === 'top') top = rect.y + TEXT_PAD;
  else if (style.valign === 'bottom') top = rect.y + rect.height - TEXT_PAD - block.height;
  else top = rect.y + rect.height / 2 - block.height / 2;
  paintBlock(
    ctx,
    block,
    { x: left + block.width / 2, y: top + block.height / 2 },
    style.align,
    color,
  );
}
