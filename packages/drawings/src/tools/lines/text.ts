// Ported from DegenView src/ui/drawing/layer/draw.rs (`draw_text`, `paint_turned`, `INVITATION`)
// and src/ui/drawing/layer/shape.rs (`TextPlace::Line`, `TextPlace::Column`) (GPL-3.0-only).
// Layout and Canvas2D painting for text along a line or beside a vertical column.
import type { CssColor, Ctx2D, Ctx2DTextMetrics, Point, Rect } from '@md/chart/api';
import { packedCss } from '@md/chart/theme';
import { textAngle } from '@md/core/drawing/geometry';
import type { ResolvedTextStyle } from '@md/core/drawing/style';

/** Space (px) between text and the line it sits against (`TEXT_GAP`). */
export const TEXT_GAP = 4;
/** Space (px) kept between text and the end of the line it sits on (`TEXT_PAD`). */
export const TEXT_PAD = 5;
/** Maximum line width (px) before wrapping (`draw_text`'s `320.0`). */
export const TEXT_MAX_WIDTH = 320;
/** What the empty text place of a selected drawing invites (`INVITATION`). */
export const INVITATION = 'Add text';
/** How much of its text's alpha the invitation, or hidden text when selected, keeps (`45 / 100`). */
const INVITATION_PERCENT = 45;
const FRAC_PI_2 = Math.PI / 2;

/** Where a line drawing's text sits (`TextPlace::Line` / `TextPlace::Column`). */
export type TextPlace =
  | { readonly kind: 'line'; readonly from: Point; readonly to: Point }
  | { readonly kind: 'column'; readonly x: number; readonly top: number; readonly bottom: number };

/** Laid-out text ready for painting and hit-testing. */
export interface LineTextLayout {
  readonly center: Point;
  readonly width: number;
  readonly height: number;
  /** Radians clockwise on screen. */
  readonly angle: number;
  readonly lines: readonly string[];
  readonly lineHeight: number;
  readonly font: string;
  /** Axis-aligned box where the in-place editor opens and accepts clicks. */
  readonly box: Rect;
}

/** Builds the CSS font string for a drawing's text style. */
export function textFont(style: ResolvedTextStyle, family: string, forceItalic = false): string {
  const italic = forceItalic || style.italic ? 'italic ' : '';
  const weight = style.bold ? '700 ' : '';
  return `${italic}${weight}${style.size}px ${family}`;
}

/** Wraps `text` on explicit newlines and at `maxWidth` pixels using `measure`. */
export function wrapText(
  text: string,
  maxWidth: number,
  font: string,
  measure: (text: string, font: string) => Ctx2DTextMetrics,
): string[] {
  const out: string[] = [];
  const paragraphs = text.split(/\r?\n/);
  for (const paragraph of paragraphs) {
    if (paragraph === '') {
      out.push('');
      continue;
    }
    if (measure(paragraph, font).width <= maxWidth) {
      out.push(paragraph);
      continue;
    }
    const words = paragraph.split(/(\s+)/);
    let current = '';
    for (const token of words) {
      if (token === '') continue;
      const candidate = current === '' ? token.trimStart() : current + token;
      if (candidate === '') continue;
      if (current !== '' && measure(candidate, font).width > maxWidth) {
        out.push(current.trimEnd());
        current = token.trimStart();
      } else {
        current = candidate;
      }
    }
    if (current !== '') out.push(current.trimEnd());
  }
  return out;
}

/** Computes the centre, angle, wrapped lines and editor box for `text` at `place`. */
export function layoutLineText(
  place: TextPlace,
  text: string,
  style: ResolvedTextStyle,
  fontFamily: string,
  measure: (text: string, font: string) => Ctx2DTextMetrics,
  forceItalic = false,
): LineTextLayout | null {
  if (text.trim() === '') return null;
  const font = textFont(style, fontFamily, forceItalic);
  const lines = wrapText(text, TEXT_MAX_WIDTH, font, measure);
  const lineHeight = style.size * 1.25;
  let width = 0;
  for (const line of lines) {
    const measured = measure(line, font).width;
    if (measured > width) width = measured;
  }
  const height = Math.max(lines.length, 1) * lineHeight;

  if (place.kind === 'line') {
    const { from, to } = place;
    // Read from the left end; a vertical line from the bottom.
    const [left, right] =
      from.x < to.x || (from.x === to.x && from.y > to.y) ? [from, to] : [to, from];
    const dx = right.x - left.x;
    const dy = right.y - left.y;
    const length = Math.hypot(dx, dy);
    const dirX = length > 1e-3 ? dx / length : 1;
    const dirY = length > 1e-3 ? dy / length : 0;

    let angle: number;
    if (style.orientation === 'along') {
      angle = textAngle(left, right) ?? 0;
    } else if (style.orientation === 'horizontal') {
      angle = 0;
    } else {
      angle = -FRAC_PI_2;
    }

    const normalX = -Math.sin(angle);
    const normalY = Math.cos(angle);

    let along: number;
    if (length < width + TEXT_PAD * 2) {
      along = length / 2;
    } else if (style.align === 'left') {
      along = TEXT_PAD + width / 2;
    } else if (style.align === 'right') {
      along = length - TEXT_PAD - width / 2;
    } else {
      along = length / 2;
    }

    const onX = left.x + dirX * along;
    const onY = left.y + dirY * along;
    const lift = height / 2 + TEXT_GAP;
    let center: Point;
    if (style.valign === 'top') {
      center = { x: onX - normalX * lift, y: onY - normalY * lift };
    } else if (style.valign === 'bottom') {
      center = { x: onX + normalX * lift, y: onY + normalY * lift };
    } else {
      center = { x: onX, y: onY };
    }

    const vertical = style.orientation === 'vertical';
    const boxW = vertical ? height : width;
    const boxH = vertical ? width : height;
    const box: Rect = { x: center.x - boxW / 2, y: center.y - boxH / 2, width: boxW, height: boxH };
    return { center, width, height, angle, lines, lineHeight, font, box };
  }

  // `TextPlace::Column`
  const { x, top, bottom } = place;
  const turned = style.orientation !== 'horizontal';
  const down = turned ? width : height;
  const across = turned ? height : width;

  let y: number;
  if (style.valign === 'top') {
    y = top + TEXT_PAD + down / 2;
  } else if (style.valign === 'bottom') {
    y = bottom - TEXT_PAD - down / 2;
  } else {
    y = (top + bottom) / 2;
  }

  let centerX: number;
  if (style.align === 'left') {
    centerX = x - TEXT_GAP - across / 2;
  } else if (style.align === 'right') {
    centerX = x + TEXT_GAP + across / 2;
  } else {
    centerX = x;
  }

  const angle = turned ? -FRAC_PI_2 : 0;
  const center: Point = { x: centerX, y };
  const box: Rect = {
    x: centerX - across / 2,
    y: y - down / 2,
    width: across,
    height: down,
  };
  return { center, width, height, angle, lines, lineHeight, font, box };
}

/** Paints `layout` rotated around its centre in `color`. */
export function paintLineText(
  ctx: Ctx2D,
  layout: LineTextLayout,
  align: ResolvedTextStyle['align'],
  color: CssColor,
): void {
  ctx.save();
  ctx.translate(layout.center.x, layout.center.y);
  if (layout.angle !== 0) ctx.rotate(layout.angle);
  ctx.font = layout.font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = align;
  const drawX = align === 'left' ? -layout.width / 2 : align === 'right' ? layout.width / 2 : 0;
  const startY = -layout.height / 2 + layout.lineHeight / 2;
  for (let i = 0; i < layout.lines.length; i += 1) {
    const line = layout.lines[i];
    if (line !== undefined && line !== '') {
      ctx.fillText(line, drawX, startY + i * layout.lineHeight);
    }
  }
  ctx.restore();
}

/**
 * The CSS colour of a line's text. An invitation keeps 45 % of the text's own alpha byte, in whole
 * bytes as DegenView rounds it (`color[3] * 45 / 100`); the alpha is not applied twice.
 */
export function textColor(style: ResolvedTextStyle, invite: boolean): CssColor {
  if (!invite) return packedCss(style.color);
  const alpha = Math.trunc(((style.color & 0xff) * INVITATION_PERCENT) / 100);
  return packedCss(((style.color & ~0xff) | alpha) >>> 0);
}
