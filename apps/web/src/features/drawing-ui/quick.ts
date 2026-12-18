// Ported from DegenView src/ui/drawing/layer/menu.rs (`style_controls`, `has_style_controls`,
// `FONT_SIZES`, `WIDTHS`) (GPL-3.0-only).
// The floating toolbar's quick settings: only the ones the drawing's tool has (`toolCaps`), each a
// change of the style that is one restyle.
import { CAPS, capsHas, type ResolvedDrawingStyle, toolCaps } from '@md/core/drawing/style';
import type { PackedColor } from '@md/protocol/base';
import type { Drawing } from '@md/protocol/drawing';

/** The font sizes the toolbar's size menu offers for a text box. */
export const FONT_SIZES = [10, 11, 12, 14, 16, 18, 20, 24, 32, 48] as const;
/** The stroke widths the toolbar's width menu offers. */
export const WIDTHS = [1, 2, 3, 4, 6, 8, 12, 20, 40] as const;

/** Which quick settings the toolbar shows for one drawing. */
export interface QuickControls {
  readonly lineColor: boolean;
  readonly fillColor: boolean;
  readonly borderColor: boolean;
  readonly textColor: boolean;
  /** The size, bold and italic of a text box's words. */
  readonly font: boolean;
  readonly width: boolean;
  readonly dash: boolean;
  /** A position's own: Compact and Always stats. */
  readonly position: boolean;
}

/** Whether the drawing has words to colour: words of its own, or typed ones. */
function hasText(drawing: Drawing): boolean {
  const caps = toolCaps(drawing.tool);
  return (
    capsHas(caps, CAPS.AUTO_TEXT) ||
    (capsHas(caps, CAPS.INLINE_TEXT) && (drawing.text ?? '') !== '')
  );
}

/** The quick settings `drawing`'s tool offers (`style_controls`). */
export function quickControls(drawing: Drawing): QuickControls {
  const caps = toolCaps(drawing.tool);
  const text = hasText(drawing);
  return {
    lineColor: capsHas(caps, CAPS.COLOR),
    fillColor: capsHas(caps, CAPS.FILL),
    borderColor: capsHas(caps, CAPS.BOX),
    textColor: text,
    font: capsHas(caps, CAPS.BOX) && text,
    width: capsHas(caps, CAPS.WIDTH),
    dash: capsHas(caps, CAPS.DASH),
    position: capsHas(caps, CAPS.POSITION),
  };
}

/** Whether the toolbar has any quick setting for `drawing`, so the rule after them divides. */
export function hasStyleControls(drawing: Drawing): boolean {
  return Object.values(quickControls(drawing)).some(Boolean);
}

/** The index of the value of `values` nearest `value`: the one a picker shows as chosen. */
export function nearestIndex(values: readonly number[], value: number): number {
  let best = 0;
  values.forEach((each, index) => {
    if (Math.abs(each - value) < Math.abs((values[best] ?? 0) - value)) best = index;
  });
  return best;
}

/**
 * The line colour set to `color`. A tool with neither a width nor a box (an arrow mark, a flag)
 * is all one colour, so its words take it too.
 */
export function withLineColor(drawing: Drawing, color: PackedColor) {
  const caps = toolCaps(drawing.tool);
  return (style: ResolvedDrawingStyle): void => {
    style.stroke.color = color;
    if (!capsHas(caps, CAPS.WIDTH) && !capsHas(caps, CAPS.BOX)) style.text.color = color;
  };
}

/** The fill set to `color`, and on: picking a fill shows it. */
export function withFillColor(color: PackedColor) {
  return (style: ResolvedDrawingStyle): void => {
    style.fill.color = color;
    style.fill.enabled = true;
  };
}

/** The border set to `color`, and on. */
export function withBorderColor(color: PackedColor) {
  return (style: ResolvedDrawingStyle): void => {
    style.border.color = color;
    style.border.enabled = true;
  };
}
