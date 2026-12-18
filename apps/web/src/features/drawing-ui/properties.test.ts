// Ported from DegenView src/ui/drawing/properties/tests.rs (GPL-3.0-only).
// The properties dialog's working copy: the pages each tool offers, what OK keeps, and the
// edits that keep a drawing valid (styles in range, text capped, a visibility that still shows).
import { anchorReads } from '@md/core/drawing/model';
import {
  CAPS,
  capsHas,
  defaultSparseStyle,
  PITCHFORK_VARIANTS,
  pitchforkVariantTool,
  resolveDrawingStyle,
  toolCaps,
  toolSpec,
} from '@md/core/drawing/style';
import { showsRow } from '@md/core/drawing/visibility';
import {
  type Anchor,
  type Drawing,
  STROKE_WIDTH_LIMITS,
  V1_ANCHOR_RULES,
  V1_DRAWING_TOOL_IDS,
  type V1DrawingToolId,
  VISIBILITY_ROWS,
} from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import {
  anchorLabel,
  committed,
  hasFibLevels,
  hasInputsPage,
  hasStylePage,
  parseUtcMinute,
  propertiesOf,
  propertyTabs,
  utcMinuteText,
  withEditedStyle,
  withEditedText,
  withMovedAnchor,
  withPitchforkVariant,
  withVisibility,
} from './properties.ts';

/** DegenView's `drawing(tool)`: a drawing of `tool` on seven hourly anchors. */
function drawing(tool: V1DrawingToolId): Drawing {
  const anchors: Anchor[] = Array.from({ length: 7 }, (_, index) => ({
    time: 1_700_000_000_000 + index * 3_600_000,
    price: 100 + index * 7,
  }));
  const placement = toolSpec(tool).placement;
  let count = 3;
  if (placement.kind === 'points') count = placement.count;
  else if (placement.kind === 'single') count = 1;
  const style = defaultSparseStyle(tool);
  return {
    id: '1',
    tool,
    // A position is placed by one click and stored with three anchors.
    anchors: anchors.slice(0, Math.max(count, V1_ANCHOR_RULES[tool].min)),
    ...(Object.keys(style).length > 0 ? { style } : {}),
  };
}

describe('properties/tests.rs', () => {
  it('a_ruler_and_an_unreadable_row_have_no_properties', () => {
    // A ruler is a measurement here, never a row; a row a newer version wrote has none.
    expect(propertiesOf({ id: 'later', tool: 'wolfe_wave' })).toBeNull();
    expect(propertiesOf(undefined)).toBeNull();
    expect(propertiesOf(drawing('trend_line'))?.id).toBe('1');
  });

  it('a_dialog_offers_only_the_pages_its_tool_supports', () => {
    for (const tool of V1_DRAWING_TOOL_IDS) {
      const tabs = propertyTabs(tool);
      const caps = toolCaps(tool);
      expect(tabs.includes('style'), `${tool} style`).toBe(hasStylePage(caps));
      expect(tabs.includes('text'), `${tool} text`).toBe(
        capsHas(caps, CAPS.TEXT) || capsHas(caps, CAPS.AUTO_TEXT),
      );
      expect(tabs.includes('levels'), `${tool} levels`).toBe(
        capsHas(caps, CAPS.LEVELS) || hasFibLevels(tool),
      );
      expect(tabs.includes('inputs'), `${tool} inputs`).toBe(hasInputsPage(caps));
      expect(tabs.includes('coordinates'), `${tool} coordinates`).toBe(tool !== 'brush');
      expect(tabs.includes('visibility'), tool).toBe(true);
    }
    // The pages come in one order, Style first.
    expect(propertyTabs('parallel_channel')).toEqual([
      'style',
      'levels',
      'text',
      'coordinates',
      'visibility',
    ]);
    expect(propertyTabs('long_position')).toEqual([
      'style',
      'inputs',
      'text',
      'coordinates',
      'visibility',
    ]);
    expect(propertyTabs('brush')).toEqual(['style', 'visibility']);
  });

  it('escape_cancels_and_return_applies_the_working_copy', () => {
    // What OK keeps, as one batch; the dialog's keys are the page's test.
    const original = drawing('rectangle');
    const edited = withEditedText(original, 'edited');
    const batch = committed([original], original, edited);
    expect(batch).toEqual([{ kind: 'retext', id: '1', text: 'edited', previous: '' }]);
    expect(committed([original], original, original), 'nothing changed: no step').toBeNull();
  });

  it('the_pitchfork_style_switches_the_construction_and_keeps_the_pivots_and_the_look', () => {
    const fork = drawing('pitchfork');
    const pivots = fork.anchors;
    const styled = withEditedStyle(fork, (style) => {
      const level = style.pitchforkLevels[0];
      if (level !== undefined) level.line.enabled = true;
      style.stroke.color = 0x010203ff;
    });
    for (const variant of PITCHFORK_VARIANTS) {
      const switched = withPitchforkVariant(styled, variant);
      expect(switched.tool, 'the dialog follows the tool').toBe(pitchforkVariantTool(variant));
      expect(switched.anchors).toEqual(pivots);
      expect(switched.style, 'every level and colour is kept').toEqual(styled.style);
      // Kept, it is the new tool in the same place, one step.
      const batch = committed([fork], fork, switched);
      if (variant === 'standard') expect(batch).not.toBeNull();
      else expect(batch?.map((command) => command.kind)).toEqual(['delete', 'create']);
    }
    // A drawing that is no pitchfork has no construction to switch.
    expect(withPitchforkVariant(drawing('trend_line'), 'schiff').tool).toBe('trend_line');
  });

  it('the_levels_and_inputs_pages_edit_the_style_the_drawing_keeps', () => {
    const fork = withEditedStyle(drawing('pitchfork'), (style) => {
      const level = style.pitchforkLevels[1];
      if (level !== undefined) {
        level.line.enabled = true;
        level.ratio = 0.7;
      }
      style.useOneColor = true;
    });
    const back = JSON.parse(JSON.stringify(fork)) as Drawing;
    expect(back.style?.pitchforkLevels?.[1]?.ratio).toBe(0.7);
    expect(back.style?.useOneColor).toBe(true);
    // Absurd ratios are brought into range, never stored (the regression is not a tool here).
    const absurd = withEditedStyle(drawing('pitchfork'), (style) => {
      const level = style.pitchforkLevels[0];
      if (level !== undefined) level.ratio = Number.POSITIVE_INFINITY;
    });
    expect(Number.isFinite(resolveDrawingStyle(absurd.style).pitchforkLevels[0]?.ratio)).toBe(true);
  });

  it('the_coordinates_tab_leaves_out_what_an_anchor_does_not_read', () => {
    // A horizontal line has a price and no time; a vertical line the opposite.
    for (const [tool, price, time] of [
      ['horizontal_line', true, false],
      ['vertical_line', false, true],
      ['horizontal_ray', true, true],
    ] as const) {
      expect(anchorReads(tool, 0), tool).toEqual([time, price]);
    }
    expect(anchorLabel('horizontal_line', 0)).toBe('Price level');
    expect(anchorLabel('parallel_channel', 2)).toBe('Offset point');
    expect(anchorLabel('schiff_pitchfork', 2)).toBe('Point 3');
    expect(anchorLabel('path', 5), 'a vertex past the names').toBe('Point 6');
    expect(anchorLabel('long_position', 2)).toBe('Stop');
  });

  it('a_trend_line_takes_text_in_the_dialog_like_any_other_line', () => {
    let draft = drawing('trend_line');
    draft = withEditedText(draft, 'support');
    expect(draft.text).toBe('support');
    expect(draft.tool).toBe('trend_line');
    expect(propertyTabs(draft.tool)).toContain('text');
    draft = withEditedText(draft, '');
    expect(draft.text).toBeUndefined();
  });

  it('editing_a_coordinate_moves_that_anchor_and_refreshes_its_text', () => {
    // DegenView moves a triangle's second point; a pitchfork has three points that read both.
    const before = drawing('pitchfork').anchors;
    const moved = { time: 1_800_000_000_000, price: -12.5 };
    const after = withMovedAnchor(drawing('pitchfork'), 1, moved).anchors;
    expect(after[0]).toEqual(before[0]);
    expect(after[1], 'negative prices are allowed').toEqual(moved);
    expect(after[2]).toEqual(before[2]);
    expect(utcMinuteText(moved.time)).toBe('2027-01-15T08:00');
    // A position's stop keeps its target's time.
    const position = drawing('long_position');
    const target = withMovedAnchor(position, 1, { time: 1_800_000_000_000, price: 200 });
    expect(target.anchors[2]?.time).toBe(1_800_000_000_000);
  });

  it('a_picked_time_reads_back_as_the_same_utc_minute', () => {
    const picked = 1_800_000_060_000;
    expect(parseUtcMinute(utcMinuteText(picked))).toBe(picked);
    expect(parseUtcMinute('not a time')).toBeNull();
    expect(parseUtcMinute('2026-13-40T99:99')).not.toBe(picked);
  });

  it('the_dialog_never_stores_an_out_of_range_style', () => {
    const kept = withEditedStyle(drawing('rectangle'), (style) => {
      style.stroke.width = 1e9;
      style.text.size = Number.NaN;
    });
    const style = resolveDrawingStyle(kept.style);
    expect(style.stroke.width).toBe(STROKE_WIDTH_LIMITS.max);
    expect(Number.isFinite(style.text.size)).toBe(true);
    // Text is capped, and a drawing without a text field refuses it.
    const long = withEditedText(drawing('rectangle'), 'x'.repeat(10_000));
    expect([...(long.text ?? '')].length).toBeLessThanOrEqual(500);
    expect(withEditedText(drawing('brush'), 'ignored').text).toBeUndefined();
  });

  it('visibility_edits_keep_at_least_one_timeframe', () => {
    let draft = drawing('ellipse');
    for (const row of VISIBILITY_ROWS) draft = withVisibility(draft, row, false);
    const shown = VISIBILITY_ROWS.filter((row) => showsRow(draft.visibility, row));
    expect(shown, 'the last one cannot be switched off').toHaveLength(1);
    // Showing every row again leaves no visibility stored.
    for (const row of VISIBILITY_ROWS) draft = withVisibility(draft, row, true);
    expect(draft.visibility).toBeUndefined();
    const batch = committed(
      [drawing('ellipse')],
      drawing('ellipse'),
      withVisibility(drawing('ellipse'), 'days', false),
    );
    expect(batch).toEqual([
      { kind: 'set_visibility', id: '1', visibility: { days: false }, previous: {} },
    ]);
  });

  it('keeps a style, its anchors and its text as one step, each with what it replaces', () => {
    const original = drawing('rectangle');
    let draft = withEditedStyle(original, (style) => {
      style.stroke.width = 4;
    });
    draft = withMovedAnchor(draft, 0, { time: 1_700_000_000_000, price: 90 });
    draft = withEditedText(draft, 'zone');
    const batch = committed([original], original, draft);
    expect(batch?.map((command) => command.kind)).toEqual(['set_anchors', 'restyle', 'retext']);
    expect(batch?.[1]).toMatchObject({ previous: original.style ?? {} });
  });
});
