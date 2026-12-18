// Ported from DegenView src/model/drawings/tool.rs (GPL-3.0-only).
import type { DrawingToolId } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import {
  CAPS,
  CURSOR_TOOL_ID,
  capsHas,
  capsIsEmpty,
  capsWithout,
  defaultStyle,
  GROUPED_TOOL_IDS,
  lineStatsAny,
  packRgba,
  sanitizeStyle,
  TOOL_GROUP_MENUS,
  type ToolGroup,
  toolCaps,
  toolHotkey,
  toolLabel,
  toolSpec,
  toolsInGroup,
  toolsInMenu,
} from './index.ts';

describe('drawing/style tool specs (DegenView model/drawings/tool.rs)', () => {
  it('the_two_menus_list_every_tool_once_in_their_groups', () => {
    expect(GROUPED_TOOL_IDS).toHaveLength(86);
    const menus: readonly (readonly ToolGroup[])[] = [
      TOOL_GROUP_MENUS.brushArrowShape,
      TOOL_GROUP_MENUS.line,
      TOOL_GROUP_MENUS.note,
      TOOL_GROUP_MENUS.pattern,
      TOOL_GROUP_MENUS.forecast,
      TOOL_GROUP_MENUS.fib,
    ];
    for (let index = 0; index < GROUPED_TOOL_IDS.length; index += 1) {
      const tool = GROUPED_TOOL_IDS[index];
      if (!tool) continue;
      expect(GROUPED_TOOL_IDS.slice(0, index)).not.toContain(tool);
      const group = toolSpec(tool).group;
      const inMenuCount = menus.filter((menu) => menu.includes(group)).length;
      expect(inMenuCount, `${tool} is in exactly one menu`).toBe(1);
    }
    const counts = (groups: readonly ToolGroup[]): number[] =>
      groups.map((group) => toolsInGroup(group).length);
    expect(counts(TOOL_GROUP_MENUS.brushArrowShape)).toEqual([2, 4, 10]);
    expect(counts(TOOL_GROUP_MENUS.line)).toEqual([9, 4, 4]);
    expect(counts(TOOL_GROUP_MENUS.note)).toEqual([10, 2]);
    expect(counts(TOOL_GROUP_MENUS.pattern)).toEqual([6, 5, 3]);
    expect(counts(TOOL_GROUP_MENUS.forecast)).toEqual([6, 3, 3]);
    expect(counts(TOOL_GROUP_MENUS.fib)).toEqual([11, 4]);
    expect(toolsInMenu(TOOL_GROUP_MENUS.line)).toHaveLength(17);
    expect(toolsInMenu(TOOL_GROUP_MENUS.pattern)).toHaveLength(14);
    expect(toolsInMenu(TOOL_GROUP_MENUS.forecast)).toHaveLength(12);
    expect(toolsInMenu(TOOL_GROUP_MENUS.fib)).toHaveLength(15);
    expect(GROUPED_TOOL_IDS as readonly string[]).not.toContain('ruler');
  });

  it('the_new_tools_place_as_tradingview_does', () => {
    const anchors = (tool: DrawingToolId): number | undefined => {
      const placement = toolSpec(tool).placement;
      if (placement.kind === 'points') return placement.count;
      if (placement.kind === 'single') return 1;
      return undefined;
    };
    for (const tool of [
      'trend_line',
      'ray',
      'info_line',
      'extended_line',
      'trend_angle',
      'regression_trend',
    ] as const) {
      expect(anchors(tool), tool).toBe(2);
    }
    for (const tool of [
      'horizontal_line',
      'horizontal_ray',
      'vertical_line',
      'crossline',
    ] as const) {
      expect(anchors(tool), tool).toBe(1);
    }
    for (const tool of [
      'parallel_channel',
      'flat_channel',
      'disjoint_channel',
      'pitchfork',
      'schiff_pitchfork',
      'modified_schiff_pitchfork',
      'inside_pitchfork',
    ] as const) {
      expect(anchors(tool), tool).toBe(3);
    }
  });

  it('hotkeys_are_the_documented_alt_letters', () => {
    const keys = GROUPED_TOOL_IDS.flatMap((tool) => {
      const key = toolHotkey(tool);
      return key !== undefined ? ([[tool, key]] as const) : [];
    });
    expect(keys).toEqual([
      ['fib_retracement', 'F'],
      ['trend_line', 'T'],
      ['horizontal_line', 'H'],
      ['horizontal_ray', 'J'],
      ['vertical_line', 'V'],
      ['crossline', 'C'],
    ]);
  });

  it('the_new_tools_start_in_the_charting_librarys_look', () => {
    const ray = defaultStyle('ray');
    expect(ray.extendRight).toBe(true);
    expect(ray.extendLeft).toBe(false);

    const extended = defaultStyle('extended_line');
    expect(extended.extendLeft).toBe(true);
    expect(extended.extendRight).toBe(true);

    const info = defaultStyle('info_line');
    expect(info.stats.alwaysShow).toBe(true);
    expect(lineStatsAny(info.stats)).toBe(true);
    expect(info.stats.angle && info.stats.distance && info.stats.time).toBe(true);

    expect(defaultStyle('horizontal_line').priceLabels).toBe(true);

    const vertical = defaultStyle('vertical_line');
    expect(vertical.timeLabel).toBe(true);
    expect(vertical.text.orientation).toBe('vertical');

    const cross = defaultStyle('crossline');
    expect(cross.priceLabels && cross.timeLabel).toBe(true);

    const parallel = defaultStyle('parallel_channel');
    expect(parallel.middleLine.enabled && parallel.fill.enabled).toBe(true);
    expect(parallel.stroke.color).toBe(packRgba(41, 98, 255, 255));
    expect(defaultStyle('flat_channel').stroke.color).toBe(packRgba(255, 152, 0, 255));
    expect(defaultStyle('disjoint_channel').stroke.color).toBe(packRgba(8, 153, 129, 255));

    const fork = defaultStyle('pitchfork');
    expect(fork.stroke.color).toBe(packRgba(242, 54, 69, 255));
    const on = fork.pitchforkLevels
      .filter((level) => level.line.enabled)
      .map((level) => level.ratio);
    expect(on).toEqual([0.5, 1]);
    // All four variants start alike: the variant is geometry, not look.
    expect(fork).toEqual(defaultStyle('inside_pitchfork'));
  });

  it('caps_offer_each_new_tool_only_what_it_can_honour', () => {
    expect(
      capsHas(toolCaps('trend_line'), CAPS.TEXT) && capsHas(toolCaps('trend_line'), CAPS.STATS),
    ).toBe(true);
    expect(capsHas(toolCaps('trend_angle'), CAPS.ENDS)).toBe(false);
    expect(capsHas(toolCaps('vertical_line'), CAPS.ORIENTATION)).toBe(true);
    expect(capsHas(toolCaps('vertical_line'), CAPS.TIME_LABEL)).toBe(true);
    expect(capsHas(toolCaps('vertical_line'), CAPS.PRICE_LABELS)).toBe(false);
    expect(capsHas(toolCaps('horizontal_line'), CAPS.PRICE_LABELS)).toBe(true);
    expect(capsHas(toolCaps('horizontal_line'), CAPS.EXTEND)).toBe(false);
    expect(capsHas(toolCaps('regression_trend'), CAPS.REGRESSION)).toBe(true);
    expect(capsHas(toolCaps('regression_trend'), CAPS.TEXT)).toBe(false);
    expect(
      capsHas(toolCaps('pitchfork'), CAPS.LEVELS) && !capsHas(toolCaps('pitchfork'), CAPS.TEXT),
    ).toBe(true);
    expect(capsHas(toolCaps('parallel_channel'), CAPS.MIDDLE_LINE)).toBe(true);
    expect(capsHas(toolCaps('parallel_channel'), CAPS.LEVELS)).toBe(true);
    expect(capsHas(toolCaps('crossline'), CAPS.TIME_LABEL)).toBe(true);
    expect(capsHas(capsWithout(CAPS.STROKE, CAPS.WIDTH), CAPS.COLOR)).toBe(true);
    expect(capsHas(capsWithout(CAPS.STROKE, CAPS.WIDTH), CAPS.WIDTH)).toBe(false);
  });

  it('every_tool_has_a_label_and_a_default_style_in_range', () => {
    for (const tool of GROUPED_TOOL_IDS) {
      expect(toolLabel(tool).length, tool).toBeGreaterThan(0);
      const style = defaultStyle(tool);
      expect(style, tool).toEqual(sanitizeStyle(style));
    }
  });

  it('caps_say_what_each_tool_offers', () => {
    expect(capsHas(toolCaps('rectangle'), CAPS.FILL)).toBe(true);
    expect(capsHas(toolCaps('rectangle'), CAPS.MIDDLE_LINE)).toBe(true);
    expect(capsHas(toolCaps('rectangle'), CAPS.EXTEND)).toBe(true);
    expect(capsHas(toolCaps('triangle'), CAPS.TEXT)).toBe(false);
    expect(capsHas(toolCaps('arrow'), CAPS.STATS)).toBe(true);
    expect(capsHas(toolCaps('arrow'), CAPS.FILL)).toBe(false);
    // The marks are colour and text only: their size is fixed.
    expect(capsHas(toolCaps('arrow_mark_up'), CAPS.COLOR)).toBe(true);
    expect(capsHas(toolCaps('arrow_mark_up'), CAPS.WIDTH)).toBe(false);
    expect(capsIsEmpty(toolCaps(CURSOR_TOOL_ID))).toBe(true);
    expect(capsHas(CAPS.NONE, CAPS.NONE)).toBe(false);
  });

  it('placement_counts_match_the_documented_anchor_numbers', () => {
    const pointsCount = (tool: DrawingToolId): number | undefined => {
      const placement = toolSpec(tool).placement;
      return placement.kind === 'points' ? placement.count : undefined;
    };
    expect(pointsCount('rectangle')).toBe(2);
    expect(pointsCount('rotated_rectangle')).toBe(3);
    expect(pointsCount('triangle')).toBe(3);
    expect(pointsCount('curve')).toBe(3);
    expect(pointsCount('double_curve')).toBe(4);
    expect(toolSpec('polyline').placement).toEqual({ kind: 'open', closable: true });
    expect(toolSpec('path').placement).toEqual({ kind: 'open', closable: false });
    expect(toolSpec('highlighter').placement).toEqual({ kind: 'freehand' });
  });

  it('defaults_follow_the_documented_colours', () => {
    expect(defaultStyle('brush').stroke.color).toBe(packRgba(255, 159, 10, 255));
    expect(defaultStyle('arrow_mark_up').stroke.color).toBe(packRgba(8, 153, 129, 255));
    expect(defaultStyle('arrow_mark_down').stroke.color).toBe(packRgba(204, 47, 60, 255));
    expect(defaultStyle('highlighter').stroke.width).toBe(20);
    expect(defaultStyle('rectangle').fill.enabled).toBe(true);
    expect(defaultStyle('curve').fill.enabled).toBe(false);
    expect(defaultStyle('arrow').headEnd).toBe('arrow');
    expect(defaultStyle('rectangle').middleLine.dash).toBe('dashed');
  });
});
