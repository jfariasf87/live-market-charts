import { describe, expect, it } from 'vitest';
import {
  DRAWING_TOOL_IDS,
  DrawingToolId,
  RESERVED_TOOL_IDS,
  RULER_TOOL_ID,
  TOOL_IDS,
  ToolId,
  V1_ANCHOR_RULES,
  V1_DRAWING_TOOL_IDS,
} from './tool.ts';

/** DegenView's `Tool::GROUPED`, as `src/model/drawings/tool.rs` lists the variants. */
const DEGENVIEW_GROUPED = [
  'FibRetracement',
  'FibExtension',
  'FibChannel',
  'FibTimeZone',
  'FibSpeedFan',
  'FibTrendTime',
  'FibCircles',
  'FibSpiral',
  'FibSpeedArcs',
  'FibWedge',
  'Pitchfan',
  'GannBox',
  'GannSquareFixed',
  'GannSquare',
  'GannFan',
  'TrendLine',
  'Ray',
  'InfoLine',
  'ExtendedLine',
  'TrendAngle',
  'HorizontalLine',
  'HorizontalRay',
  'VerticalLine',
  'Crossline',
  'ParallelChannel',
  'RegressionTrend',
  'FlatChannel',
  'DisjointChannel',
  'Pitchfork',
  'SchiffPitchfork',
  'ModifiedSchiffPitchfork',
  'InsidePitchfork',
  'Text',
  'Note',
  'PriceNote',
  'Pin',
  'Table',
  'Callout',
  'Comment',
  'PriceLabel',
  'Signpost',
  'FlagMark',
  'Image',
  'Post',
  'Brush',
  'Highlighter',
  'ArrowMarker',
  'Arrow',
  'ArrowMarkUp',
  'ArrowMarkDown',
  'Rectangle',
  'RotatedRectangle',
  'Path',
  'Circle',
  'Ellipse',
  'Polyline',
  'Triangle',
  'Arc',
  'Curve',
  'DoubleCurve',
  'XabcdPattern',
  'CypherPattern',
  'HeadAndShoulders',
  'AbcdPattern',
  'TrianglePattern',
  'ThreeDrivesPattern',
  'ElliottImpulse',
  'ElliottCorrection',
  'ElliottTriangle',
  'ElliottDoubleCombo',
  'ElliottTripleCombo',
  'CyclicLines',
  'TimeCycles',
  'SineLine',
  'LongPosition',
  'ShortPosition',
  'PositionForecast',
  'BarsPattern',
  'GhostFeed',
  'Sector',
  'AnchoredVwap',
  'FixedRangeVolumeProfile',
  'AnchoredVolumeProfile',
  'PriceRange',
  'DateRange',
  'DateAndPriceRange',
];

const snake = (variant: string) => variant.replace(/(?<!^)([A-Z])/g, '_$1').toLowerCase();

describe('tool ids', () => {
  it('spell every one of DegenView’s tools in snake_case, v1 and reserved, each once', () => {
    expect(DEGENVIEW_GROUPED).toHaveLength(86);
    const spelled = DEGENVIEW_GROUPED.map(snake);
    expect([...DRAWING_TOOL_IDS].sort()).toEqual([...spelled].sort());
    // The reserved names keep DegenView's menu order.
    expect(RESERVED_TOOL_IDS.map((id) => spelled.indexOf(id))).toEqual(
      RESERVED_TOOL_IDS.map((id) => spelled.indexOf(id)).sort((a, b) => a - b),
    );
    expect(new Set(TOOL_IDS).size).toBe(87);
  });

  it('ship 21 tools in v1, the pitchfork as one id per variant', () => {
    expect(V1_DRAWING_TOOL_IDS).toHaveLength(24);
    const pitchforks = V1_DRAWING_TOOL_IDS.filter((id) => id.endsWith('pitchfork'));
    expect(pitchforks).toEqual([
      'pitchfork',
      'schiff_pitchfork',
      'modified_schiff_pitchfork',
      'inside_pitchfork',
    ]);
    expect(V1_DRAWING_TOOL_IDS.length - pitchforks.length + 1).toBe(21);
    for (const id of V1_DRAWING_TOOL_IDS) expect(RESERVED_TOOL_IDS).not.toContain(id);
  });

  it('arm the ruler, which no drawing names', () => {
    expect(ToolId.parse(RULER_TOOL_ID)).toBe('ruler');
    expect(DrawingToolId.safeParse(RULER_TOOL_ID).success).toBe(false);
  });

  it('parse a reserved name and refuse one DegenView does not have', () => {
    expect(ToolId.parse('xabcd_pattern')).toBe('xabcd_pattern');
    expect(DrawingToolId.parse('anchored_vwap')).toBe('anchored_vwap');
    for (const unknown of ['cursor', 'wolfe_wave', 'TrendLine', 'trend-line', '']) {
      expect(ToolId.safeParse(unknown).success, unknown).toBe(false);
    }
  });

  it('give every v1 tool an anchor rule DegenView’s placements agree with', () => {
    expect(Object.keys(V1_ANCHOR_RULES).sort()).toEqual([...V1_DRAWING_TOOL_IDS].sort());
    const fixed = (count: number) => ({ min: count, max: count });
    for (const id of [
      'trend_line',
      'ray',
      'extended_line',
      'arrow',
      'rectangle',
      'ellipse',
    ] as const) {
      expect(V1_ANCHOR_RULES[id], id).toEqual(fixed(2));
    }
    for (const id of [
      'horizontal_line',
      'vertical_line',
      'crossline',
      'text',
      'price_label',
    ] as const) {
      expect(V1_ANCHOR_RULES[id], id).toEqual(fixed(1));
    }
    expect(V1_ANCHOR_RULES.parallel_channel).toEqual(fixed(3));
    expect(V1_ANCHOR_RULES.fib_retracement).toEqual(fixed(2));
    expect(V1_ANCHOR_RULES.fib_extension).toEqual(fixed(3));
    // A position is placed with one click and keeps its entry, target and stop.
    expect(V1_ANCHOR_RULES.long_position).toEqual(fixed(3));
    expect(V1_ANCHOR_RULES.path.min).toBe(2);
    expect(V1_ANCHOR_RULES.brush.min).toBe(1);
  });
});
