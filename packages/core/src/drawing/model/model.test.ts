// Ported from DegenView src/model/drawings/mod.rs (27 of its 36 tests, GPL-3.0-only). The other 9
// tested its reader of DegenView's own JSON files, which this app does not import.
import {
  type Anchor,
  Drawing,
  DrawingStyle,
  type DrawingToolId,
  MAX_POINTS,
  MAX_TEXT_CHARS,
  type StoredDrawing,
  type UnreadableDrawing,
} from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import {
  baseStyleDefaults,
  CAPS,
  capsHas,
  compactStyle,
  defaultStyle,
  GROUPED_TOOL_IDS,
  PITCHFORK_VARIANTS,
  packRgba,
  pitchforkVariantOfTool,
  pitchforkVariantTool,
  resolveStyle,
  TOOL_GROUP_MENUS,
  toolCaps,
  toolSpec,
  toolsInMenu,
  trendLineStyle,
} from '../style/index.ts';
import { ALL_VISIBLE, isDrawingVisible, withVisibilityRow } from '../visibility/index.ts';
import {
  anchorReads,
  applyBatch,
  applyCommand,
  buildDrawing,
  constrainAnchors,
  ghostSeed,
  normalizeAnchorsForBuild,
  previewAnchors,
  reorderTargetIndex,
  withDrawingHidden,
  withDrawingLocked,
  withDrawingStyle,
  withDrawingText,
  withDrawingVisibility,
} from './index.ts';

const anchor = (time: number, price: number): Anchor => ({ time, price });
// Through JSON and the protocol's schema, as the store writes a drawing and reads it back: a
// drawing the protocol refuses fails here.
const roundTrip = (value: Drawing): Drawing =>
  Drawing.parse(JSON.parse(JSON.stringify(value))) as Drawing;

function sampleDrawing(
  tool: DrawingToolId,
  id: string,
  anchors: readonly Anchor[],
  style: DrawingStyle,
): Drawing | undefined {
  if (tool === 'bars_pattern') {
    const at = anchors.at(-1);
    if (!at || !anchors[0]) return undefined;
    const bars = Array.from({ length: 5 }, (_, index) => [index, index + 2, index - 1, index + 1]);
    const compacted = compactStyle(style);
    const drawing: Record<string, unknown> = {
      id,
      tool,
      anchors: [{ ...at }],
      fromMs: anchors[0].time,
      toMs: anchors[0].time + 4 * 60_000,
      bars,
    };
    if (Object.keys(compacted).length > 0) drawing.style = compacted;
    return drawing as Drawing;
  }
  if (tool === 'post' || capsHas(toolCaps(tool), CAPS.CONTENT)) {
    const at = anchors[0];
    if (!at) return undefined;
    const compacted = compactStyle(style);
    const drawing: Record<string, unknown> = {
      id,
      tool,
      anchors: [{ ...at }],
      content:
        tool === 'post'
          ? { link: 'https://x.com/degenview/status/1750000000000000000' }
          : { hash: 'a'.repeat(64), name: 'sample.png', size: [200, 100] },
    };
    if (Object.keys(compacted).length > 0) drawing.style = compacted;
    return drawing as Drawing;
  }
  return buildDrawing(tool, id, anchors, style);
}

function richStyle(): DrawingStyle {
  const style = baseStyleDefaults();
  const pf = style.pitchforkLevels[3];
  if (pf) {
    pf.line.enabled = true;
    pf.ratio = 0.7;
  }
  const ch = style.channelLevels[1];
  if (ch) ch.line.enabled = true;
  style.useOneColor = true;
  style.timeLabel = true;
  style.hideText = true;
  style.text.orientation = 'vertical';
  style.border.enabled = true;
  style.border.color = packRgba(10, 20, 30, 200);
  style.wrap = true;
  style.boxWidth = 180;
  style.position.account = 25_000;
  style.position.riskPercent = false;
  style.position.risk = 125.5;
  style.position.compact = true;
  style.measure.volume = false;
  return style;
}

function rect(id: string): Drawing {
  const drawing = buildDrawing('rectangle', id, [anchor(0, 1), anchor(10, 2)], baseStyleDefaults());
  if (!drawing) throw new Error('expected rectangle');
  return drawing;
}

describe('drawing/model (DegenView model/drawings/mod.rs)', () => {
  it('a_shape_round_trips_through_json', () => {
    const drawing = buildDrawing(
      'curve',
      '9',
      [anchor(0, 1), anchor(100, 2), anchor(50, 3)],
      defaultStyle('curve'),
    );
    expect(drawing).toBeDefined();
    if (!drawing) return;
    const back = roundTrip(drawing);
    expect(back).toEqual(drawing);
    expect(back.tool).toBe('curve');
  });

  it('a_trend_line_is_one_shape_with_a_geometry_like_every_other_line', () => {
    const line = buildDrawing(
      'trend_line',
      '1',
      [anchor(10, 1.5), anchor(20, 2.5)],
      defaultStyle('trend_line'),
    );
    expect(line).toBeDefined();
    if (!line) return;
    expect(line.tool).toBe('trend_line');
    expect(resolveStyle(line)).toEqual(trendLineStyle());
    const texted = withDrawingText(line, 'support');
    expect(texted.text).toBe('support');
    expect(texted.anchors).toEqual(line.anchors);
    expect(texted.tool).toBe('trend_line');
    expect(withDrawingText(texted, '')).toEqual(line);
  });

  it('a_styled_trend_line_keeps_its_style_through_json_and_is_sanitized', () => {
    const style = trendLineStyle();
    style.stroke.color = packRgba(255, 193, 7, 255);
    style.stroke.dash = 'dashed';
    style.extendRight = true;
    const line = buildDrawing('trend_line', '4', [anchor(0, 1), anchor(60_000, 2)], style);
    expect(line).toBeDefined();
    if (!line) return;
    const json = JSON.stringify(line);
    expect(json).toContain('"style"');
    const back = JSON.parse(json) as Drawing;
    expect(back).toEqual(line);
    const resolved = resolveStyle(back);
    expect(resolved.stroke.color).toBe(packRgba(255, 193, 7, 255));
    expect(resolved.extendRight).toBe(true);
    expect(resolved.extendLeft).toBe(false);

    const wild = { ...style, stroke: { ...style.stroke, width: Number.NaN } };
    const restyled = withDrawingStyle(line, wild);
    expect(Number.isFinite(resolveStyle(restyled).stroke.width)).toBe(true);
    const locked = withDrawingLocked(restyled, true);
    expect(locked.locked).toBe(true);
  });

  it('building_checks_the_anchor_count_and_extent', () => {
    const a = anchor(0, 1);
    const b = anchor(10, 2);
    const style = baseStyleDefaults();
    expect(buildDrawing('rectangle', '1', [a, b], style)).toBeDefined();
    expect(buildDrawing('rectangle', '1', [a], style)).toBeUndefined();
    expect(buildDrawing('rectangle', '1', [a, a], style)).toBeUndefined();
    expect(buildDrawing('triangle', '1', [a, b, b], style)).toBeDefined();
    expect(buildDrawing('triangle', '1', [a, b], style)).toBeUndefined();
    expect(buildDrawing('double_curve', '1', [a, b, a, b], style)).toBeDefined();
    expect(buildDrawing('arrow_mark_up', '1', [a], style)).toBeDefined();
    expect(buildDrawing('arrow_mark_up', '1', [a, b], style)).toBeUndefined();
    expect(buildDrawing('path', '1', [a], style)).toBeUndefined();
    expect(buildDrawing('polyline', '1', [a, b], style)).toBeDefined();
    expect(buildDrawing('cursor', '1', [a, b], style)).toBeUndefined();
    expect(buildDrawing('brush', '1', [], style)).toBeUndefined();
    expect(buildDrawing('brush', '1', [a], style)).toBeDefined();
    const nan = anchor(0, Number.NaN);
    expect(buildDrawing('rectangle', '1', [a, nan], style)).toBeUndefined();
    const tooMany = Array.from({ length: MAX_POINTS + 1 }, () => a);
    expect(buildDrawing('path', '1', tooMany, style)).toBeUndefined();
  });

  it('every_grouped_tool_builds_and_reports_itself', () => {
    const anchors = Array.from({ length: 7 }, (_, i) => anchor(i * 10, 1 + i));
    for (const tool of GROUPED_TOOL_IDS) {
      const placement = toolSpec(tool).placement;
      const count =
        placement.kind === 'points' ? placement.count : placement.kind === 'single' ? 1 : 3;
      const drawing = sampleDrawing(tool, '5', anchors.slice(0, count), defaultStyle(tool));
      expect(drawing, `${tool} did not build`).toBeDefined();
      if (!drawing) continue;
      expect(drawing.tool).toBe(tool);
      const kept =
        tool === 'disjoint_channel'
          ? 4
          : tool === 'long_position' || tool === 'short_position'
            ? 3
            : tool === 'bars_pattern'
              ? 1
              : count;
      expect(drawing.anchors.length, tool).toBe(Math.max(1, kept));
      expect(drawing.id).toBe('5');
    }
  });

  it('every_new_geometry_round_trips_with_a_customised_style', () => {
    const anchors = Array.from({ length: 7 }, (_, i) => anchor(i * 60_000, 100 + i * 7.5));
    for (const tool of GROUPED_TOOL_IDS) {
      const placement = toolSpec(tool).placement;
      const count =
        placement.kind === 'points' ? placement.count : placement.kind === 'single' ? 1 : undefined;
      if (count === undefined) continue;
      const built = sampleDrawing(tool, '3', anchors.slice(0, count), richStyle());
      expect(built, tool).toBeDefined();
      if (!built) continue;
      const drawing = withDrawingText(built, 'on the line');
      const back = roundTrip(drawing);
      expect(back, tool).toEqual(drawing);
      expect(back.tool).toBe(tool);
      expect(back.text).toBe(drawing.text);
    }
  });

  it('a_style_that_uses_none_of_the_new_features_is_written_without_them', () => {
    const compacted = compactStyle(baseStyleDefaults());
    const keys = Object.keys(compacted);
    for (const feature of [
      'pitchforkLevels',
      'channelLevels',
      'useOneColor',
      'timeLabel',
      'hideText',
      'border',
      'wrap',
      'boxWidth',
      'position',
      'measure',
      'fib',
    ]) {
      expect(keys, `${feature} would rewrite stored drawings`).not.toContain(feature);
    }
    expect(compacted.text?.orientation).toBeUndefined();

    const used = compactStyle(richStyle());
    expect(used.pitchforkLevels).toBeDefined();
    expect(used.timeLabel).toBe(true);

    // A wrong-sized array is no style: the row does not decode, and the style is the default.
    const row = DrawingStyle.safeParse(JSON.parse('{"stroke":{"width":3},"pitchforkLevels":[]}'));
    const partial = row.success ? resolveStyle({ style: row.data }) : baseStyleDefaults();
    expect(partial, 'a wrong-sized array is no style').toEqual(baseStyleDefaults());

    const bare = resolveStyle({ style: { stroke: { width: 3 } } });
    expect(bare.pitchforkLevels).toEqual(baseStyleDefaults().pitchforkLevels);
  });

  it('every_forecast_volume_and_measurement_tool_says_which_it_is_and_round_trips', () => {
    const anchors = Array.from({ length: 7 }, (_, i) =>
      anchor(i * 60_000, 100 + (i % 3) * 7.5 + i),
    );
    for (const tool of toolsInMenu(TOOL_GROUP_MENUS.forecast)) {
      const placement = toolSpec(tool).placement;
      const count = placement.kind === 'points' ? placement.count : 1;
      const drawing = sampleDrawing(tool, '7', anchors.slice(0, count), richStyle());
      expect(drawing, tool).toBeDefined();
      if (!drawing) continue;
      expect(drawing.tool).toBe(tool);
      expect(roundTrip(drawing)).toEqual(drawing);

      const plain = sampleDrawing(tool, '7', anchors.slice(0, count), defaultStyle(tool));
      expect(plain).toBeDefined();
      if (!plain) continue;
      for (const key of ['position', 'measure'] as const) {
        expect(plain.style?.[key], `${tool} writes ${key}`).toBeUndefined();
      }
    }
  });

  it('a_position_is_a_box_whose_target_and_stop_share_its_right_edge', () => {
    const entry = anchor(1_000, 100);
    const long = normalizeAnchorsForBuild('long_position', [
      entry,
      anchor(9_000, 110),
      anchor(4_000, 95),
    ]);
    expect(long).toEqual([entry, anchor(9_000, 110), anchor(9_000, 95)]);
    const short = normalizeAnchorsForBuild('short_position', [
      entry,
      anchor(9_000, 90),
      anchor(9_000, 105),
    ]);
    expect(short).toEqual([entry, anchor(9_000, 90), anchor(9_000, 105)]);
    if (!long) return;

    // Dragging the stop sideways changes nothing about when it is: only its price is its own.
    const dragged = constrainAnchors(
      'long_position',
      [long[0] as Anchor, long[1] as Anchor, anchor(1, 92)],
      long,
    );
    expect(dragged[2]).toEqual(anchor(9_000, 92));
    expect(anchorReads('long_position', 2)).toEqual([false, true]);
    expect(anchorReads('long_position', 1)).toEqual([true, true]);

    // Dragging the target sideways takes the stop with it.
    const wider = constrainAnchors(
      'long_position',
      [long[0] as Anchor, anchor(20_000, 110), long[2] as Anchor],
      long,
    );
    expect(wider[2]?.time).toBe(20_000);

    // Every anchor must be a number.
    expect(
      normalizeAnchorsForBuild('long_position', [
        entry,
        anchor(9_000, Number.NaN),
        anchor(9_000, 95),
      ]),
    ).toBeUndefined();
  });

  it('a_position_from_its_entry_alone_has_a_target_a_stop_and_a_width', () => {
    const entry = anchor(0, 100);
    for (const [tool, sign] of [
      ['long_position', 1],
      ['short_position', -1],
    ] as const) {
      const anchors = normalizeAnchorsForBuild(tool, [entry]);
      expect(anchors, tool).toHaveLength(3);
      if (!anchors) continue;
      const [e, target, stop] = anchors as [Anchor, Anchor, Anchor];
      expect(sign * (target.price - e.price), tool).toBeGreaterThan(0);
      expect(sign * (e.price - stop.price), tool).toBeGreaterThan(0);
      const reward = Math.abs(target.price - e.price);
      const risk = Math.abs(e.price - stop.price);
      expect(Math.abs(reward / risk - 2)).toBeLessThan(1e-9);
      expect(target.time).toBeGreaterThan(e.time);
      expect(target.time).toBe(stop.time);
    }
    // Even a price of nothing makes a position that can be drawn.
    const free = normalizeAnchorsForBuild('long_position', [anchor(0, 0)]);
    expect(free).toBeDefined();
    const drawn = free && buildDrawing('long_position', '1', free);
    expect(drawn && Drawing.safeParse(drawn).success).toBe(true);
  });

  it('the_range_tools_read_what_they_measure', () => {
    const a = anchor(0, 1);
    const b = anchor(60_000, 2);
    expect(normalizeAnchorsForBuild('price_range', [a, b])).toEqual([a, b]);
    expect(normalizeAnchorsForBuild('date_range', [a, b])).toEqual([a, b]);
    expect(normalizeAnchorsForBuild('date_and_price_range', [a, b])).toEqual([a, b]);
    // A date range has no price to edit.
    expect([anchorReads('date_range', 0), anchorReads('date_range', 1)]).toEqual([
      [true, false],
      [true, false],
    ]);
    expect(anchorReads('price_range', 0)).toEqual([true, true]);
    expect(anchorReads('date_and_price_range', 1)).toEqual([true, true]);
    // Two anchors on one point measure nothing.
    expect(normalizeAnchorsForBuild('price_range', [a, a])).toBeUndefined();
  });

  it('the_volume_tools_read_the_bar_and_need_a_range_where_they_have_one', () => {
    const a = anchor(0, 1);
    const b = anchor(60_000, 2);
    expect(normalizeAnchorsForBuild('anchored_vwap', [a])).toEqual([a]);
    expect(normalizeAnchorsForBuild('anchored_volume_profile', [a])).toEqual([a]);
    expect(normalizeAnchorsForBuild('fixed_range_volume_profile', [a, b])).toEqual([a, b]);
    for (const tool of [
      'anchored_vwap',
      'anchored_volume_profile',
      'fixed_range_volume_profile',
    ] as const) {
      expect(anchorReads(tool, 0)).toEqual([true, false]);
    }
    expect(anchorReads('fixed_range_volume_profile', 1)).toEqual([true, false]);
    // A range of one moment is no range, however far apart its prices are.
    expect(
      normalizeAnchorsForBuild('fixed_range_volume_profile', [a, anchor(0, 9)]),
    ).toBeUndefined();
    expect(normalizeAnchorsForBuild('anchored_vwap', [a, b])).toBeUndefined();
  });

  it('a_ghost_feed_always_starts_with_the_same_seed_for_the_same_start', () => {
    const a = anchor(5, 1);
    const b = anchor(60_000, 2);
    const first = normalizeAnchorsForBuild('ghost_feed', [a, b]);
    const again = normalizeAnchorsForBuild('ghost_feed', [a, anchor(120_000, 3)]);
    const other = normalizeAnchorsForBuild('ghost_feed', [anchor(6, 1), b]);
    // DegenView stores the seed in the geometry; the flat drawing derives it from its first
    // anchor, so a drawing's seed is `ghostSeed(anchors[0])`.
    expect(first && again && other).toBeTruthy();
    if (!first || !again || !other) return;
    expect(ghostSeed(first[0] as Anchor)).toBe(ghostSeed(again[0] as Anchor));
    expect(ghostSeed(first[0] as Anchor)).not.toBe(ghostSeed(other[0] as Anchor));
    expect(previewAnchors('ghost_feed', [a, b])).toEqual(first);
  });

  it('a_sector_needs_a_radius_and_a_bars_pattern_needs_the_chart', () => {
    const c = anchor(0, 1);
    const r = anchor(60_000, 1);
    const t = anchor(60_000, 3);
    expect(normalizeAnchorsForBuild('sector', [c, r, t])).toBeDefined();
    expect(normalizeAnchorsForBuild('sector', [c, c, t])).toBeUndefined();
    // Copying bars needs bars: three clicks alone cannot make one, nor preview one.
    expect(normalizeAnchorsForBuild('bars_pattern', [c, r, t])).toBeUndefined();
    expect(previewAnchors('bars_pattern', [c, r])).toBeUndefined();
    const sample = sampleDrawing('bars_pattern', '1', [c, r, t], baseStyleDefaults());
    expect(sample).toBeDefined();
    expect(sample?.anchors).toEqual([t]);
    expect(sample?.tool).toBe('bars_pattern');
  });

  it('every_pattern_wave_and_cycle_is_one_shape_that_says_which_and_round_trips', () => {
    const anchors = Array.from({ length: 7 }, (_, i) =>
      anchor(i * 60_000, 100 + (i % 3) * 7.5 + i),
    );
    for (const tool of toolsInMenu(TOOL_GROUP_MENUS.pattern)) {
      const placement = toolSpec(tool).placement;
      expect(placement.kind).toBe('points');
      if (placement.kind !== 'points') continue;
      const drawing = buildDrawing(
        tool,
        '7',
        anchors.slice(0, placement.count),
        defaultStyle(tool),
      );
      expect(drawing, tool).toBeDefined();
      if (!drawing) continue;
      expect(drawing.tool).toBe(tool);
      expect(drawing.anchors).toEqual(anchors.slice(0, placement.count));
      expect(roundTrip(drawing)).toEqual(drawing);
    }
  });

  it('building_a_pattern_checks_the_pivot_count_and_that_they_are_not_all_one_point', () => {
    const a = anchor(0, 1);
    const style = baseStyleDefaults();
    const spread = Array.from({ length: 9 }, (_, i) => anchor(i * 10, i));
    for (const tool of toolsInMenu(TOOL_GROUP_MENUS.pattern).filter(
      (t) => toolSpec(t).group !== 'cycles',
    )) {
      const placement = toolSpec(tool).placement;
      if (placement.kind !== 'points') throw new Error('expected points');
      const count = placement.count;
      expect(buildDrawing(tool, '1', spread.slice(0, count), style), tool).toBeDefined();
      expect(buildDrawing(tool, '1', spread.slice(0, count - 1), style), tool).toBeUndefined();
      expect(buildDrawing(tool, '1', spread.slice(0, count + 1), style), tool).toBeUndefined();
      expect(
        buildDrawing(
          tool,
          '1',
          Array.from({ length: count }, () => a),
          style,
        ),
        tool,
      ).toBeUndefined();
    }
    // A cycle's two anchors must be at different times.
    expect(buildDrawing('cyclic_lines', '1', [a, anchor(0, 9)], style)).toBeUndefined();
    expect(buildDrawing('cyclic_lines', '1', [a, anchor(1, 1)], style)).toBeDefined();
  });

  it('degenerate_placements_make_no_new_shape', () => {
    const a = anchor(0, 1);
    const b = anchor(60_000, 2);
    const c = anchor(30_000, 3);
    const style = baseStyleDefaults();
    const multiTools: readonly DrawingToolId[] = [
      'ray',
      'info_line',
      'extended_line',
      'trend_angle',
      'parallel_channel',
      'flat_channel',
      'disjoint_channel',
      'pitchfork',
      'schiff_pitchfork',
      'modified_schiff_pitchfork',
      'inside_pitchfork',
    ];
    for (const tool of multiTools) {
      const placement = toolSpec(tool).placement;
      if (placement.kind !== 'points') throw new Error('expected points');
      const count = placement.count;
      const same = Array.from({ length: count }, () => a);
      expect(buildDrawing(tool, '1', same, style), tool).toBeUndefined();
      expect(buildDrawing(tool, '1', [a, b, c].slice(0, count), style), tool).toBeDefined();
      expect(buildDrawing(tool, '1', [a, b, c].slice(0, count - 1), style), tool).toBeUndefined();
    }
    // A regression through one bar has nothing to fit.
    expect(buildDrawing('regression_trend', '1', [a, anchor(0, 9)], style)).toBeUndefined();
    expect(buildDrawing('regression_trend', '1', [a, b], style)).toBeDefined();
    // A level or a cross needs just its point.
    for (const tool of [
      'horizontal_line',
      'horizontal_ray',
      'vertical_line',
      'crossline',
    ] as const) {
      expect(buildDrawing(tool, '1', [a], style), tool).toBeDefined();
      expect(buildDrawing(tool, '1', [a, b], style), tool).toBeUndefined();
    }
  });

  it('a_disjoint_channel_starts_as_long_as_its_first_edge', () => {
    const a = anchor(0, 10);
    const b = anchor(60_000, 14);
    const c = anchor(90_000, 20);
    const built = normalizeAnchorsForBuild('disjoint_channel', [a, b, c]);
    expect(built).toBeDefined();
    expect(built?.[3]?.time).toBe(150_000);
    // The preview of the same three clicks is the same shape.
    expect(previewAnchors('disjoint_channel', [a, b, c])).toEqual(built);
  });

  it('pitchfork_tools_map_to_their_variants_and_back', () => {
    for (const variant of PITCHFORK_VARIANTS) {
      expect(pitchforkVariantOfTool(pitchforkVariantTool(variant))).toBe(variant);
    }
    expect(pitchforkVariantOfTool('rectangle')).toBeUndefined();
    const anchors = [anchor(0, 1), anchor(10, 5), anchor(20, 2)];
    for (const variant of PITCHFORK_VARIANTS) {
      const tool = pitchforkVariantTool(variant);
      const drawing = buildDrawing(tool, '1', anchors, baseStyleDefaults());
      expect(drawing).toBeDefined();
      expect(drawing?.tool).toBe(tool);
      expect(drawing && pitchforkVariantOfTool(drawing.tool)).toBe(variant);
    }
  });

  it('editing_keeps_each_tool_what_it_is', () => {
    const at = anchor(5_000, 10);
    const moved = anchor(9_000, 12);
    expect(constrainAnchors('horizontal_line', [moved], [at])).toEqual([anchor(5_000, 12)]);
    expect(constrainAnchors('vertical_line', [moved], [at])).toEqual([anchor(9_000, 10)]);
    expect(constrainAnchors('horizontal_ray', [moved], [at])).toEqual([moved]);
    const flat = [anchor(0, 1), anchor(100, 3), anchor(7, 2)];
    expect(constrainAnchors('flat_channel', flat, flat)[2]).toEqual(anchor(50, 2));
    // What each anchor reads.
    expect(anchorReads('horizontal_line', 0)).toEqual([false, true]);
    expect(anchorReads('vertical_line', 0)).toEqual([true, false]);
    expect(anchorReads('flat_channel', 2)).toEqual([false, true]);
    expect(anchorReads('flat_channel', 0)).toEqual([true, true]);
    expect([anchorReads('regression_trend', 0), anchorReads('regression_trend', 1)]).toEqual([
      [true, false],
      [true, false],
    ]);
  });

  it('a_preview_is_always_a_recognisable_shape', () => {
    const a = anchor(0, 1);
    const b = anchor(30, 4);
    for (const tool of GROUPED_TOOL_IDS.filter(
      (t) => t !== 'brush' && t !== 'image' && t !== 'post' && t !== 'bars_pattern',
    )) {
      expect(previewAnchors(tool, [a]), tool).toBeDefined();
      expect(previewAnchors(tool, [a, b]), tool).toBeDefined();
    }
    expect(previewAnchors('rectangle', [])).toBeUndefined();
    expect(previewAnchors('cursor', [a, b])).toBeUndefined();
    // A curve is straight until its control is placed, then bends to the pointer.
    expect(previewAnchors('curve', [a, b])?.[2]).toEqual(anchor(15, 2.5));
    const bent = anchor(15, 9);
    expect(previewAnchors('curve', [a, b, bent])).toEqual([a, b, bent]);
    // A double curve places its controls one after the other.
    const dc3 = previewAnchors('double_curve', [a, b, bent]);
    expect([dc3?.[2], dc3?.[3]]).toEqual([bent, bent]);
    // The full set of anchors previews the same shape it commits.
    const c = anchor(10, 7);
    const d = anchor(20, 0);
    expect(previewAnchors('double_curve', [a, b, c, d])).toEqual(
      normalizeAnchorsForBuild('double_curve', [a, b, c, d]),
    );
    expect(previewAnchors('triangle', [a, b, c])).toEqual(
      normalizeAnchorsForBuild('triangle', [a, b, c]),
    );
    expect(previewAnchors('rectangle', [a, anchor(1, Number.NaN)])).toBeUndefined();
  });

  it('commands_apply_in_order_and_report_real_edits_only', () => {
    const initial: StoredDrawing[] = [rect('1'), rect('2'), rect('3')];
    // A no-op batch changes nothing and is no edit.
    const noop = applyBatch(initial, [
      { kind: 'lock', id: '2', locked: false, previous: false },
      { kind: 'lock', id: '99', locked: true, previous: false },
      { kind: 'delete', drawing: rect('99'), index: 99 },
      { kind: 'reorder', id: '99', from: 0, to: 1 },
    ]);
    expect(noop.changed).toBe(false);
    expect(noop.drawings).toHaveLength(3);

    // A real batch reports one change, however many commands it holds.
    const real = applyBatch(initial, [
      { kind: 'lock', id: '2', locked: true, previous: false },
      { kind: 'create', drawing: rect('4'), index: 3 },
      { kind: 'delete', drawing: rect('1'), index: 0 },
    ]);
    expect(real.changed).toBe(true);
    expect(real.drawings.map((d) => d.id)).toEqual(['2', '3', '4']);
    expect((real.drawings[0] as Drawing).locked).toBe(true);
  });

  it('reordering_moves_a_drawing_through_the_stack_and_stops_at_the_ends', () => {
    let drawings: StoredDrawing[] = [rect('1'), rect('2'), rect('3')];

    const move = (id: string, step: number): boolean => {
      const target = reorderTargetIndex(drawings, id, step);
      if (!target) return false;
      const res = applyCommand(drawings, { kind: 'reorder', id, from: target.from, to: target.to });
      drawings = res.drawings;
      return res.changed;
    };

    expect(move('1', 1)).toBe(true);
    expect(drawings.map((d) => d.id)).toEqual(['2', '1', '3']);
    expect(move('1', 99)).toBe(true);
    expect(drawings.map((d) => d.id)).toEqual(['2', '3', '1']);
    expect(move('1', 1)).toBe(false);
    expect(move('1', -9)).toBe(true);
    expect(drawings.map((d) => d.id)).toEqual(['1', '2', '3']);
  });

  it('a_ruler_is_never_an_edit', () => {
    // Protocol excludes 'ruler' from Drawing and DrawingCommand by construction;
    // buildDrawing refuses it and commands targeting a transient ruler row are never edits.
    expect(buildDrawing('ruler', '9', [anchor(0, 1), anchor(5, 2)])).toBeUndefined();
    const list: StoredDrawing[] = [rect('1')];
    const pseudoRuler = { id: '9', tool: 'ruler', anchors: [anchor(0, 1), anchor(5, 2)] };
    const createRes = applyCommand(list, {
      kind: 'create',
      drawing: pseudoRuler as unknown as Drawing,
      index: 1,
    });
    expect(createRes.changed).toBe(false);
    expect(createRes.drawings).toEqual(list);
  });

  it('anchors_can_be_replaced_one_by_one', () => {
    const anchors = normalizeAnchorsForBuild('double_curve', [
      anchor(0, 1),
      anchor(10, 2),
      anchor(3, 5),
      anchor(7, 5),
    ]);
    expect(anchors).toBeDefined();
    if (!anchors) return;
    // DegenView edits one anchor in place; here the edit is a `set_anchors` of the whole list
    // with that one anchor changed, as a handle drag sends it.
    const curve: Drawing = { id: '1', tool: 'double_curve', anchors };
    const replaced = anchors.map((pt, i) => (i === 3 ? anchor(8, 9) : pt));
    const edited = applyCommand([curve], {
      kind: 'set_anchors',
      id: '1',
      anchors: replaced,
      previous: anchors,
    }).drawings[0] as Drawing;
    expect(edited.anchors[3]).toEqual(anchor(8, 9));
    expect(edited.anchors).toHaveLength(4);
    expect(edited.anchors.slice(0, 3)).toEqual(anchors.slice(0, 3));
  });

  it('visibility_is_a_predicate_and_hidden_hides', () => {
    let drawing = buildDrawing('rectangle', '1', [anchor(0, 1), anchor(1, 2)], baseStyleDefaults());
    expect(drawing).toBeDefined();
    if (!drawing) return;
    expect(isDrawingVisible(drawing, '1h')).toBe(true);
    drawing = withDrawingVisibility(drawing, withVisibilityRow(ALL_VISIBLE, 'hours', false));
    expect(isDrawingVisible(drawing, '1h')).toBe(false);
    expect(isDrawingVisible(drawing, '1D')).toBe(true);
    drawing = withDrawingHidden(drawing, true);
    expect(isDrawingVisible(drawing, '1D')).toBe(false);
    const unreadable: UnreadableDrawing = { id: 'u-1', tool: 'hologram' };
    expect(isDrawingVisible(unreadable, '1D')).toBe(false);
  });

  it('text_is_capped_and_a_brush_width_follows_its_style', () => {
    const ellipse = buildDrawing('ellipse', '1', [anchor(0, 1), anchor(1, 2)], baseStyleDefaults());
    expect(ellipse).toBeDefined();
    if (!ellipse) return;
    const capped = withDrawingText(ellipse, 'x'.repeat(MAX_TEXT_CHARS + 50));
    expect([...(capped.text ?? '')]).toHaveLength(MAX_TEXT_CHARS);

    const brush = buildDrawing('brush', '2', [anchor(0, 1)], defaultStyle('brush'));
    expect(brush).toBeDefined();
    if (!brush) return;
    const style = resolveStyle(brush);
    style.stroke.width = 7;
    const updated = withDrawingStyle(brush, style);
    expect(resolveStyle(updated).stroke.width).toBe(7);
  });
});
