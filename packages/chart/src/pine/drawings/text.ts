// Ported from DegenView src/ui/pine/chart_render.rs (`text_at`, `measure`) (GPL-3.0-only).
// A drawing object's text as egui lays it out without wrapping: one row per line the script wrote
// (`\n`), as wide as its widest line and a font's line high per row, placed by the part of the block
// that sits on a point.
import type { CssColor, Ctx2D, Point } from '../../api/index.ts';
import type { Anchor2, Size2 } from './geometry.ts';

/** How a block's lines line up with each other: `text.align_*` across. */
export type LineAlign = 'left' | 'center' | 'right';

/** A text measured in one font, line by line. */
export interface TextBlock extends Size2 {
  readonly font: string;
  readonly lines: readonly string[];
  /** One row: the font's box, the same for every line. */
  readonly lineHeight: number;
  /** From a row's top down to its baseline. */
  readonly ascent: number;
}

/** The CSS font of Pine text at `size` pixels. */
export function pineFont(size: number, family: string): string {
  return `${size}px ${family}`;
}

/** `text` measured in `size` pixels of `family` (`measure`); leaves the font set on `ctx`. */
export function layoutText(ctx: Ctx2D, text: string, size: number, family: string): TextBlock {
  const font = pineFont(size, family);
  ctx.font = font;
  const lines = text.split('\n');
  let width = 0;
  let ascent = 0;
  let descent = 0;
  for (const line of lines) {
    const metrics = ctx.measureText(line);
    width = Math.max(width, metrics.width);
    ascent = metrics.fontBoundingBoxAscent;
    descent = metrics.fontBoundingBoxDescent;
  }
  const box = ascent + descent;
  const lineHeight = box > 0 ? box : size;
  return { font, lines, width, height: lines.length * lineHeight, lineHeight, ascent };
}

/** How far a block reaches back from its point, for `align` of an extent `size`. */
function back(align: Anchor2['x'], size: number): number {
  return align === 'min' ? 0 : align === 'center' ? size / 2 : size;
}

/**
 * Writes `block` in `color` with the part `anchor` names on `at` (`text_at`), its lines lined up
 * by `align`.
 */
export function drawText(
  ctx: Ctx2D,
  block: TextBlock,
  at: Point,
  anchor: Anchor2,
  color: CssColor,
  align: LineAlign = 'center',
): void {
  const left = at.x - back(anchor.x, block.width);
  const top = at.y - back(anchor.y, block.height);
  const x =
    align === 'left' ? left : align === 'right' ? left + block.width : left + block.width / 2;
  ctx.font = block.font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  block.lines.forEach((line, row) => {
    if (line !== '') ctx.fillText(line, x, top + row * block.lineHeight + block.ascent);
  });
}

/** How a `text.align_*` lines a block's rows up; top, bottom and centre read as centred. */
export function lineAlign(align: 'left' | 'center' | 'right' | 'top' | 'bottom'): LineAlign {
  return align === 'left' || align === 'right' ? align : 'center';
}
