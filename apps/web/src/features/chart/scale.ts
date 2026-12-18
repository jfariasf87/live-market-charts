// Ported from DegenView src/ui/chart/scale_menu.rs (`corner`, `button_rect`, `ScaleButton`),
// src/ui/shortcut.rs (`scale_mode`, `Chord::label`) and src/model/chart/price_scale.rs
// (`PriceScaleMode::label`) (GPL-3.0-only).
// The price-scale corner: where its button sits (the cell where the price axis meets the time
// axis), what it says, and the shortcuts that switch the mode, Alt+P and Alt+L (⌥P and ⌥L on a
// Mac) as TradingView documents them. A press of the active mode's shortcut goes back to Regular.
import type { Rect } from '@md/chart/api';
import type { PriceScaleMode } from '@md/protocol/layout';
import { en, type Messages } from '../../i18n/index.ts';

/** What the menu calls each mode (`PriceScaleMode::label`). */
export const SCALE_MODE_LABELS = {
  regular: 'Regular',
  percent: 'Percent',
  indexed_to_100: 'Indexed to 100',
  logarithmic: 'Logarithmic',
} as const satisfies Record<PriceScaleMode, string>;

/** The button's side. */
export const SCALE_BUTTON = 20;
/** Space kept between the button and the axes' lines. */
const MARGIN = 2;
/** The corner is left empty below this: the button would crowd the axes. */
const MIN_CELL = 18;
/** A button shrunk below this is not drawn. */
const MIN_BUTTON = 12;

/** The corner cell: right of the plot and under it, `main` being the chart above its panes. */
export function cornerCell(plot: Rect, main: Rect): Rect | null {
  const x = plot.x + plot.width;
  const y = plot.y + plot.height;
  const width = main.x + main.width - x;
  const height = main.y + main.height - y;
  return width >= MIN_CELL && height >= MIN_CELL && plot.width > 0 ? { x, y, width, height } : null;
}

/** Where the button sits in `cell`: centred, and shrunk with a cell smaller than it; else none. */
export function cornerButton(cell: Rect): Rect | null {
  const side = Math.max(
    Math.min(SCALE_BUTTON, cell.width - 2 * MARGIN, cell.height - 2 * MARGIN),
    0,
  );
  if (side < MIN_BUTTON) return null;
  return {
    x: cell.x + (cell.width - side) / 2,
    y: cell.y + (cell.height - side) / 2,
    width: side,
    height: side,
  };
}

/**
 * Whether a chosen Logarithmic is drawn linear for now: the view holds a price at or below zero,
 * which has no logarithm. Only a logarithm can wait for prices.
 */
export function waitingForPrices(mode: PriceScaleMode, logarithmicDrawn: boolean): boolean {
  return mode === 'logarithmic' && !logarithmicDrawn;
}

/** The button's name and tooltip. */
export function scaleTooltip(
  mode: PriceScaleMode,
  logarithmicDrawn: boolean,
  messages: Messages = en,
): string {
  return waitingForPrices(mode, logarithmicDrawn)
    ? messages.chart.scales.tooltipLogLinear
    : messages.chart.scales.tooltip(messages.chart.scales.labels[mode]);
}

/**
 * The key of each mode's shortcut, by its place on the keyboard (`KeyboardEvent.code`): Option
 * turns a letter into a symbol on a Mac, so the letter itself cannot be trusted. TradingView
 * documents none for Indexed to 100, so none is invented.
 */
const SHORTCUT_KEYS = { percent: 'KeyP', logarithmic: 'KeyL' } as const;

/** The shortcut of `mode` as this platform writes it (`⌥P`, `Alt+P`), or `null` for none. */
export function shortcutLabel(mode: PriceScaleMode, apple: boolean): string | null {
  if (mode !== 'percent' && mode !== 'logarithmic') return null;
  const letter = SHORTCUT_KEYS[mode].slice(-1);
  return apple ? `⌥${letter}` : `Alt+${letter}`;
}

/** What a key press is to the scale: the mode whose shortcut it is, or `null`. */
export function scaleShortcut(
  event: Pick<KeyboardEvent, 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
): 'percent' | 'logarithmic' | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.code === SHORTCUT_KEYS.percent) return 'percent';
  if (event.code === SHORTCUT_KEYS.logarithmic) return 'logarithmic';
  return null;
}

/** The mode after `pressed`'s shortcut on a chart in `current`: a toggle back to Regular. */
export function toggledScaleMode(current: PriceScaleMode, pressed: PriceScaleMode): PriceScaleMode {
  return current === pressed ? 'regular' : pressed;
}
