// Ported from DegenView src/ui/chart/scale_menu.rs (tests) (GPL-3.0-only), with the shortcut rules
// of docs/price-scale.md (Shortcuts): the corner cell and its button, the tooltip of a logarithmic
// scale that cannot be drawn yet, and Alt+P and Alt+L as toggles found by the key's place.
import type { Rect } from '@md/chart/api';
import { describe, expect, it } from 'vitest';
import {
  cornerButton,
  cornerCell,
  SCALE_BUTTON,
  scaleShortcut,
  scaleTooltip,
  shortcutLabel,
  toggledScaleMode,
  waitingForPrices,
} from './scale.ts';

const plot = (): Rect => ({ x: 0, y: 0, width: 700, height: 400 });
const main = (): Rect => ({ x: 0, y: 0, width: 760, height: 428 });

function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

describe('the corner', () => {
  it('the_corner_is_where_the_price_axis_meets_the_time_axis', () => {
    const cell = cornerCell(plot(), main());
    expect(cell).toEqual({ x: 700, y: 400, width: 60, height: 28 });
    if (cell === null) return;
    // The button is inside it, centred and no bigger than its size.
    const button = cornerButton(cell);
    if (button === null) throw new Error('no button');
    expect(contains(cell, button)).toBe(true);
    expect(button.x + button.width / 2).toBe(cell.x + cell.width / 2);
    expect(button.y + button.height / 2).toBe(cell.y + cell.height / 2);
    expect([button.width, button.height]).toEqual([SCALE_BUTTON, SCALE_BUTTON]);
  });

  it('a_corner_too_small_for_the_button_is_left_empty_or_shrinks_it', () => {
    // A hairline of axis, a chart without a plot, a time axis squeezed to nothing.
    expect(cornerCell(plot(), { x: 0, y: 0, width: 708, height: 428 })).toBeNull();
    expect(cornerCell(plot(), { x: 0, y: 0, width: 760, height: 404 })).toBeNull();
    expect(cornerCell({ x: 0, y: 0, width: 0, height: 0 }, main())).toBeNull();
    // Just fitting: the button shrinks with the cell, never past it.
    const tight = { x: 700, y: 400, width: 30, height: 20 };
    const button = cornerButton(tight);
    if (button === null) throw new Error('no button');
    expect(contains(tight, button)).toBe(true);
    expect(button.width).toBeLessThan(SCALE_BUTTON);
  });

  it('a_logarithmic_choice_that_cannot_be_drawn_says_so', () => {
    expect(waitingForPrices('logarithmic', true)).toBe(false);
    expect(scaleTooltip('logarithmic', true)).toBe('Price scale: Logarithmic');
    expect(waitingForPrices('logarithmic', false)).toBe(true);
    expect(scaleTooltip('logarithmic', false)).toContain('linear');
    // Only a logarithm can wait for prices.
    expect(waitingForPrices('percent', false)).toBe(false);
  });
});

describe('the shortcuts', () => {
  const chord = { code: 'KeyP', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false };

  it('are found by the key’s place, with Alt alone', () => {
    // Option+P types π on a Mac: the letter is gone, its place is not.
    expect(scaleShortcut(chord)).toBe('percent');
    expect(scaleShortcut({ ...chord, code: 'KeyL' })).toBe('logarithmic');
    expect(scaleShortcut({ ...chord, altKey: false })).toBeNull();
    expect(scaleShortcut({ ...chord, ctrlKey: true })).toBeNull();
    expect(scaleShortcut({ ...chord, metaKey: true })).toBeNull();
    expect(scaleShortcut({ ...chord, shiftKey: true })).toBeNull();
    expect(scaleShortcut({ ...chord, code: 'KeyI' })).toBeNull();
  });

  it('toggle: the active mode’s shortcut goes back to Regular', () => {
    expect(toggledScaleMode('regular', 'percent')).toBe('percent');
    expect(toggledScaleMode('percent', 'percent')).toBe('regular');
    expect(toggledScaleMode('percent', 'logarithmic')).toBe('logarithmic');
    expect(toggledScaleMode('indexed_to_100', 'logarithmic')).toBe('logarithmic');
  });

  it('are written as the platform writes them, and Indexed to 100 has none', () => {
    expect(shortcutLabel('percent', true)).toBe('⌥P');
    expect(shortcutLabel('logarithmic', false)).toBe('Alt+L');
    expect(shortcutLabel('indexed_to_100', true)).toBeNull();
    expect(shortcutLabel('regular', false)).toBeNull();
  });
});
