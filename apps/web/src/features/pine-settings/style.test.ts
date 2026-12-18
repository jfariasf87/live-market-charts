// Ported from DegenView src/pine/outputs/style_overrides.rs, src/ui/pine/style_view.rs and
// src/ui/pine/settings_popover.rs (tests) (GPL-3.0-only).
// `StyleOverrides::apply` and `style_rows` run inside the engine (the adapter's `setStyle` and
// `styleRows`): their tests (`apply_hides_recolors_and_thickens`,
// `style_rows_skip_hidden_plots`, `a_candle_offers_its_body_wick_and_border_a_bar_only_its_colour`,
// `editable_false_keeps_a_candle_out_of_the_style_settings`,
// `candle_parts_are_restyled_apart_and_a_bar_as_one_colour`) are the engine's, and the chart's
// restyle through it is in pine-runtime's tests.
import type { StyleRow } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { appliedStyle, dialogTitle, visiblePage } from './settings.ts';
import {
  cleared,
  colorOf,
  hasChanges,
  hasPerBarRows,
  hex,
  isHidden,
  pruned,
  setting,
  styleKey,
  widthOf,
} from './style.ts';

function row(kind: StyleRow['kind'], color: number | null, width: number | null): StyleRow {
  return { kind, outputId: 0, title: 'Plot 1', defaultColor: color, defaultWidth: width };
}

describe('StyleOverrides (style_overrides.rs)', () => {
  it('width_is_clamped', () => {
    const style = { [styleKey('plot', 0, 'width')]: '99' };
    expect(widthOf(style, 'plot', 0)).toBe(20);
  });

  it('keys, settings, changes and clearing follow the row', () => {
    let style = setting({}, 'plot', 0, 'visible', 'false');
    style = setting(style, 'plot', 0, 'color', hex(0x00ff00ff));
    expect(style).toEqual({ 'plot.0.visible': 'false', 'plot.0.color': '00FF00FF' });
    expect(isHidden(style, 'plot', 0)).toBe(true);
    expect(colorOf(style, 'plot', 0)).toBe(0x00ff00ff);
    expect(hasChanges(style, row('plot', 1, 1))).toBe(true);
    expect(hasChanges(style, { ...row('plot', 1, 1), outputId: 10 })).toBe(false);
    expect(cleared(style, row('plot', 1, 1))).toEqual({});
    expect(setting(style, 'plot', 0, 'visible', null)).toEqual({ 'plot.0.color': '00FF00FF' });
    expect(colorOf({ 'plot.0.color': 'zz' }, 'plot', 0)).toBeNull();
  });
});

describe('the Style page (style_view.rs)', () => {
  it('the_footnote_shows_only_for_outputs_the_script_colours_per_bar', () => {
    expect(hasPerBarRows([row('plot', 1, 2)])).toBe(false);
    expect(hasPerBarRows([row('plot', null, 2)])).toBe(true);
    expect(hasPerBarRows([row('candle', null, null)])).toBe(false);
  });
});

describe('the settings popover (settings_popover.rs)', () => {
  it('a_script_with_nothing_to_style_stays_on_its_inputs', () => {
    expect(visiblePage(false, false, 'style')).toBe('inputs');
  });

  it('the_pages_follow_what_the_script_has', () => {
    // Both: the switcher is there and the choice is kept.
    expect(visiblePage(true, true, 'style')).toBe('style');
    expect(visiblePage(true, true, 'inputs')).toBe('inputs');
    // Only inputs: no Style page to be on.
    expect(visiblePage(true, false, 'style')).toBe('inputs');
    // Only style: straight to it, whatever page was remembered.
    expect(visiblePage(false, true, 'inputs')).toBe('style');
    // Neither: the empty inputs page.
    expect(visiblePage(false, false, 'style')).toBe('inputs');
  });

  it('apply_drops_style_choices_for_outputs_that_are_gone', () => {
    const style = { 'plot.0.visible': 'false', 'plot.9.visible': 'false' };
    const kept = appliedStyle(style, [row('plot', 0xff0000ff, 2)]);
    expect(Object.keys(kept)).toEqual(['plot.0.visible']);
    // With no rows to judge by (the script has not run) nothing is dropped.
    expect(appliedStyle(style, [])).toEqual(style);
    expect(pruned(style, [])).toEqual({});
  });

  it('the title is the declaration’s, else Script', () => {
    expect(dialogTitle(null)).toBe('Script');
  });
});
