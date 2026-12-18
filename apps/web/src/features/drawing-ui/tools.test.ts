// Ported from DegenView src/ui/workspace/tool_sidebar.rs (tests) and
// src/workspace/drawing/tool_rail.rs (tests) (GPL-3.0-only).
// The rail's menus as their rows list the tools: each menu's groups in order, only the tools this
// build draws, every drawn tool in exactly one menu, and the tile that shows the last one used.
import { TOOL_GROUP_MENUS, toolHotkey, toolsInGroup } from '@md/core/drawing/style';
import { V1_DRAWING_TOOL_IDS } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import { toolShortcut } from './shortcuts.ts';
import {
  DEFAULT_MENU_TOOLS,
  isDrawnTool,
  menuOf,
  menuSections,
  menuTools,
  RAIL_MENUS,
  rememberTool,
  toggledTool,
} from './tools.ts';

describe('tool_sidebar.rs', () => {
  it('the_lines_menu_lists_lines_channels_and_pitchforks_in_order', () => {
    const expected = TOOL_GROUP_MENUS.line
      .flatMap((group) => toolsInGroup(group))
      .filter(isDrawnTool);
    const armed = menuTools('lines');
    expect(armed, 'every row, in order').toEqual(expected);
    // DegenView's 17 less the tools not drawn here: info line, trend angle, regression, flat and
    // disjoint channels.
    expect(armed).toHaveLength(12);
    expect(armed[0]).toBe('trend_line');
    expect(armed[7]).toBe('parallel_channel');
    expect(armed[8]).toBe('pitchfork');
    expect(menuSections('lines').map((section) => section.title)).toEqual([
      'Lines',
      'Channels',
      'Pitchforks',
    ]);
  });

  it('the_fibonacci_menu_lists_fibonacci_then_gann_in_order', () => {
    expect(menuTools('fib')).toEqual(['fib_retracement', 'fib_extension']);
    // No Gann tool is drawn yet: its heading is left out, not shown empty.
    expect(menuSections('fib').map((section) => section.title)).toEqual(['Fibonacci']);
  });

  it('the_forecast_menu_lists_forecasting_volume_and_measurement_in_order', () => {
    expect(menuTools('forecast')).toEqual([
      'long_position',
      'short_position',
      'date_and_price_range',
    ]);
    expect(menuSections('forecast').map((section) => section.title)).toEqual([
      'Forecasting and measurement',
      'Measurers',
    ]);
  });

  it('picking_a_row_arms_that_tool_and_closes_the_menu', () => {
    // The grouped menu (brushes, arrows, shapes): its rows, in order.
    const expected = TOOL_GROUP_MENUS.brushArrowShape
      .flatMap((group) => toolsInGroup(group))
      .filter(isDrawnTool);
    expect(menuTools('shapes'), 'every row, in order').toEqual(expected);
    expect(menuTools('shapes')).toEqual(['brush', 'arrow', 'rectangle', 'path', 'ellipse']);
    expect(menuTools('notes')).toEqual(['text', 'price_label']);
  });

  it('the_patterns_menu_lists_patterns_waves_and_cycles_in_order', () => {
    // None of them is drawn yet, so there is no Patterns tile at all.
    const patterns = TOOL_GROUP_MENUS.pattern.flatMap((group) => toolsInGroup(group));
    expect(patterns.filter(isDrawnTool)).toEqual([]);
    expect(RAIL_MENUS).not.toContain('patterns');
  });

  it('the_lines_tile_shows_its_last_tool_and_a_click_arms_it', () => {
    let tiles = DEFAULT_MENU_TOOLS;
    expect(tiles.lines).toBe('trend_line');
    tiles = rememberTool(tiles, 'schiff_pitchfork');
    expect(tiles.lines).toBe('schiff_pitchfork');
    // Arming the Fibonacci tile's tool lights neither of the others.
    tiles = rememberTool(tiles, 'fib_retracement');
    expect(tiles).toEqual({ ...DEFAULT_MENU_TOOLS, lines: 'schiff_pitchfork' });
    expect(menuOf('fib_retracement')).toBe('fib');
    expect(menuOf('pitchfork')).toBe('lines');
    expect(menuOf('ellipse')).toBe('shapes');
    // The ruler and Zoom In are tiles of their own.
    expect(rememberTool(tiles, 'ruler')).toBe(tiles);
    expect(menuOf('zoom_in')).toBeNull();
  });

  it('the_forecast_tile_shows_its_last_tool_and_a_click_arms_it', () => {
    expect(DEFAULT_MENU_TOOLS.forecast).toBe('long_position');
    expect(rememberTool(DEFAULT_MENU_TOOLS, 'date_and_price_range').forecast).toBe(
      'date_and_price_range',
    );
    expect(menuOf('date_and_price_range')).toBe('forecast');
  });

  it('a_row_prints_the_shortcut_of_the_tool_it_arms', () => {
    for (const menu of RAIL_MENUS) {
      for (const tool of menuTools(menu)) {
        expect(toolShortcut(tool) !== null, tool).toBe(toolHotkey(tool) !== undefined);
      }
    }
  });

  it('lists every tool this build draws in exactly one menu', () => {
    const listed = RAIL_MENUS.flatMap((menu) => menuTools(menu));
    expect([...listed].sort()).toEqual([...V1_DRAWING_TOOL_IDS].sort());
    for (const menu of RAIL_MENUS) expect(menuTools(menu)).toContain(DEFAULT_MENU_TOOLS[menu]);
  });
});

describe('tool_rail.rs', () => {
  it('zoom_in_and_a_drawing_tool_are_one_choice', () => {
    // One choice: arming Zoom In puts the drawing tool down, and a tool puts Zoom In down.
    expect(toggledTool('trend_line', 'zoom_in')).toBe('zoom_in');
    expect(toggledTool('zoom_in', 'rectangle')).toBe('rectangle');
    // A second click on the tile puts it down; the cursor puts either down.
    expect(toggledTool('zoom_in', 'zoom_in')).toBeNull();
    expect(toggledTool('rectangle', 'rectangle')).toBeNull();
    expect(toggledTool('rectangle', null)).toBeNull();
  });
});
