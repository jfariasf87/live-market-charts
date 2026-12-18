// How many bars a chart opens with. The default (`DEFAULT_VISIBLE_BARS`, 120) suits a plot wide
// enough to give each bar a few pixels; on a phone's 250 it leaves two pixels a bar, and candles
// are hairlines. So a chart whose bar count nobody chose shows as many of the newest bars as fit
// at a floor on the bar's width, up to the default. A count somebody chose (a zoom, a saved
// layout's) is theirs: this never overrides it, and zooming out past the floor stays possible.
import { DEFAULT_VISIBLE_BARS, MIN_VISIBLE_BARS } from '@md/protocol/layout';

/**
 * The narrowest slot (a bar and the gap beside it) the app's charts open with, in CSS pixels: a
 * candle's body is then three pixels and more, a shape and not a line.
 */
export const OPENING_SLOT_PX = 5;

/**
 * The bars a plot `plotWidth` CSS pixels wide opens with, beside `reserved` free slots past the
 * newest bar, each slot `slot` pixels wide or wider: the default count where it fits, fewer on a
 * narrower plot, never fewer than a chart may show (`MIN_VISIBLE_BARS`).
 */
export function openingBars(plotWidth: number, reserved: number, slot: number): number {
  const free = Number.isFinite(reserved) ? Math.max(reserved, 0) : 0;
  const fit = slot > 0 && Number.isFinite(plotWidth) ? Math.floor(plotWidth / slot - free) : 0;
  return Math.min(Math.max(fit, MIN_VISIBLE_BARS), DEFAULT_VISIBLE_BARS);
}
