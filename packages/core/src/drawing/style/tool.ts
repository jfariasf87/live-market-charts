// Ported from DegenView src/model/drawings/tool.rs (GPL-3.0-only).
// Tool metadata: groups, placement modes, capability bitmask (`Caps`), hotkeys, text limits,
// anchor rules and pitchfork variant mapping over `@md/protocol/drawing`'s tool ids.
import {
  type AnchorRule,
  type DrawingToolId,
  LONG_TEXT_CHARS,
  LONG_TEXT_TOOL_IDS,
  MAX_TEXT_CHARS,
  RESERVED_ANCHOR_RULE,
  type ToolId,
  V1_ANCHOR_RULES,
  type V1DrawingToolId,
} from '@md/protocol/drawing';

/** The crosshair pointer tool, which draws nothing (DegenView's `Tool::Cursor`). */
export const CURSOR_TOOL_ID = 'cursor' as const;
export type AnyToolId = ToolId | typeof CURSOR_TOOL_ID;

/** Where a tool sits in the toolbar's menus (`ToolGroup`). */
export const TOOL_GROUPS = [
  'pointer',
  'fibonacci',
  'gann',
  'measure',
  'brushes',
  'arrows',
  'shapes',
  'trend_lines',
  'channels',
  'pitchforks',
  'text_notes',
  'content',
  'chart_patterns',
  'elliott_waves',
  'cycles',
  'forecasting',
  'volume_based',
  'measurers',
] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/** The groups listed in each toolbar flyout menu, in order (`ToolGroup::*_MENU`). */
export const TOOL_GROUP_MENUS = {
  brushArrowShape: ['brushes', 'arrows', 'shapes'],
  line: ['trend_lines', 'channels', 'pitchforks'],
  note: ['text_notes', 'content'],
  pattern: ['chart_patterns', 'elliott_waves', 'cycles'],
  forecast: ['forecasting', 'volume_based', 'measurers'],
  fib: ['fibonacci', 'gann'],
} as const satisfies Record<string, readonly ToolGroup[]>;

const TOOL_GROUP_TITLES: Readonly<Record<ToolGroup, string>> = {
  pointer: 'Cursor',
  trend_lines: 'Lines',
  fibonacci: 'Fibonacci',
  gann: 'Gann',
  measure: 'Measure',
  brushes: 'Brushes',
  arrows: 'Arrows',
  shapes: 'Shapes',
  channels: 'Channels',
  pitchforks: 'Pitchforks',
  text_notes: 'Text and notes',
  content: 'Content',
  chart_patterns: 'Chart patterns',
  elliott_waves: 'Elliott waves',
  cycles: 'Cycles',
  forecasting: 'Forecasting and measurement',
  volume_based: 'Volume-based',
  measurers: 'Measurers',
};

/** Display title of a toolbar menu group (`ToolGroup::title`). */
export function toolGroupTitle(group: ToolGroup): string {
  return TOOL_GROUP_TITLES[group];
}

/** How a tool's anchors are placed (`Placement`). */
export type Placement =
  | { readonly kind: 'freehand' }
  | { readonly kind: 'single' }
  | { readonly kind: 'points'; readonly count: number }
  | { readonly kind: 'open'; readonly closable: boolean };

/**
 * The style controls a tool offers (`Caps`, stored as a BigInt bitmask so all 33+ bits stay exact).
 * A tool shows only these in its floating toolbar and properties dialog.
 */
export type Caps = bigint;

const bit = (shift: bigint): Caps => 1n << shift;

const CAP_COLOR = bit(0n);
const CAP_WIDTH = bit(1n);
const CAP_DASH = bit(2n);
const CAP_STROKE = CAP_COLOR | CAP_WIDTH;
const CAP_LINE = CAP_STROKE | CAP_DASH;

export const CAPS = {
  NONE: 0n,
  COLOR: CAP_COLOR,
  WIDTH: CAP_WIDTH,
  DASH: CAP_DASH,
  FILL: bit(3n),
  TEXT: bit(4n),
  EXTEND: bit(5n),
  MIDDLE_LINE: bit(6n),
  ENDS: bit(7n),
  STATS: bit(8n),
  PRICE_LABELS: bit(9n),
  MIDDLE_POINT: bit(10n),
  LEVELS: bit(11n),
  REGRESSION: bit(12n),
  ORIENTATION: bit(13n),
  TIME_LABEL: bit(14n),
  INLINE_TEXT: bit(15n),
  BOX: bit(16n),
  TEXT_FIRST: bit(17n),
  AUTO_TEXT: bit(18n),
  COLLAPSIBLE: bit(19n),
  EMOJI: bit(20n),
  TABLE: bit(21n),
  CONTENT: bit(22n),
  PATTERN: bit(23n),
  WAVE: bit(24n),
  POSITION: bit(25n),
  BARS: bit(26n),
  GHOST: bit(27n),
  VWAP: bit(28n),
  PROFILE: bit(29n),
  MEASURE: bit(30n),
  FORECAST: bit(31n),
  FIB: bit(32n),
  STROKE: CAP_STROKE,
  LINE: CAP_LINE,
} as const;

export function capsWith(caps: Caps, other: Caps): Caps {
  return caps | other;
}

export function capsWithout(caps: Caps, other: Caps): Caps {
  return caps & ~other;
}

export function capsHas(caps: Caps, other: Caps): boolean {
  return (caps & other) === other && other !== 0n;
}

export function capsIsEmpty(caps: Caps): boolean {
  return caps === 0n;
}

/** Static descriptor of a tool (`ToolSpec`). */
export type ToolSpec = {
  readonly label: string;
  readonly group: ToolGroup;
  readonly placement: Placement;
  readonly caps: Caps;
};

/**
 * Every tool that lives in a flyout menu, in DegenView's exact display order (`Tool::GROUPED`).
 * Matches the 86 `DRAWING_TOOL_IDS` (every tool except `cursor` and `ruler`).
 */
export const GROUPED_TOOL_IDS: readonly DrawingToolId[] = [
  'fib_retracement',
  'fib_extension',
  'fib_channel',
  'fib_time_zone',
  'fib_speed_fan',
  'fib_trend_time',
  'fib_circles',
  'fib_spiral',
  'fib_speed_arcs',
  'fib_wedge',
  'pitchfan',
  'gann_box',
  'gann_square_fixed',
  'gann_square',
  'gann_fan',
  'trend_line',
  'ray',
  'info_line',
  'extended_line',
  'trend_angle',
  'horizontal_line',
  'horizontal_ray',
  'vertical_line',
  'crossline',
  'parallel_channel',
  'regression_trend',
  'flat_channel',
  'disjoint_channel',
  'pitchfork',
  'schiff_pitchfork',
  'modified_schiff_pitchfork',
  'inside_pitchfork',
  'text',
  'note',
  'price_note',
  'pin',
  'table',
  'callout',
  'comment',
  'price_label',
  'signpost',
  'flag_mark',
  'image',
  'post',
  'brush',
  'highlighter',
  'arrow_marker',
  'arrow',
  'arrow_mark_up',
  'arrow_mark_down',
  'rectangle',
  'rotated_rectangle',
  'path',
  'circle',
  'ellipse',
  'polyline',
  'triangle',
  'arc',
  'curve',
  'double_curve',
  'xabcd_pattern',
  'cypher_pattern',
  'head_and_shoulders',
  'abcd_pattern',
  'triangle_pattern',
  'three_drives_pattern',
  'elliott_impulse',
  'elliott_correction',
  'elliott_triangle',
  'elliott_double_combo',
  'elliott_triple_combo',
  'cyclic_lines',
  'time_cycles',
  'sine_line',
  'long_position',
  'short_position',
  'position_forecast',
  'bars_pattern',
  'ghost_feed',
  'sector',
  'anchored_vwap',
  'fixed_range_volume_profile',
  'anchored_volume_profile',
  'price_range',
  'date_range',
  'date_and_price_range',
] as const;

const FREEHAND: Placement = { kind: 'freehand' };
const SINGLE: Placement = { kind: 'single' };
const points = (count: number): Placement => ({ kind: 'points', count });
const open = (closable: boolean): Placement => ({ kind: 'open', closable });

const SHAPE_LINE = CAPS.LINE | CAPS.FILL;
const FIB_LEVELS = CAPS.LINE | CAPS.FILL | CAPS.FIB;
const LINE_CAPS =
  CAPS.LINE |
  CAPS.EXTEND |
  CAPS.ENDS |
  CAPS.MIDDLE_POINT |
  CAPS.PRICE_LABELS |
  CAPS.STATS |
  CAPS.TEXT |
  CAPS.INLINE_TEXT;
const LEVEL_LINE = CAPS.LINE | CAPS.TEXT | CAPS.INLINE_TEXT | CAPS.PRICE_LABELS | CAPS.ORIENTATION;
const CHANNEL_CAPS = SHAPE_LINE | CAPS.EXTEND | CAPS.TEXT | CAPS.INLINE_TEXT;
const FORK_CAPS = CAPS.LINE | CAPS.FILL | CAPS.EXTEND | CAPS.LEVELS;
const NOTE_CAPS = CAPS.BOX | CAPS.FILL | CAPS.TEXT | CAPS.INLINE_TEXT;
const PATTERN_CAPS = CAPS.LINE | CAPS.FILL | CAPS.AUTO_TEXT | CAPS.PATTERN;
const WAVE_CAPS = CAPS.LINE | CAPS.AUTO_TEXT | CAPS.WAVE;
const POSITION_CAPS = CAPS.COLOR | CAPS.WIDTH | CAPS.AUTO_TEXT | CAPS.PRICE_LABELS | CAPS.POSITION;
const MEASURE_CAPS = SHAPE_LINE | CAPS.MEASURE | CAPS.TEXT | CAPS.AUTO_TEXT;

const spec = (label: string, group: ToolGroup, placement: Placement, caps: Caps): ToolSpec => ({
  label,
  group,
  placement,
  caps,
});

const TOOL_SPECS: Readonly<Record<AnyToolId, ToolSpec>> = {
  cursor: spec('Crosshair', 'pointer', SINGLE, CAPS.NONE),
  trend_line: spec('Trend line', 'trend_lines', points(2), LINE_CAPS),
  ray: spec('Ray', 'trend_lines', points(2), LINE_CAPS),
  info_line: spec('Info line', 'trend_lines', points(2), LINE_CAPS),
  extended_line: spec('Extended line', 'trend_lines', points(2), LINE_CAPS),
  trend_angle: spec('Trend angle', 'trend_lines', points(2), capsWithout(LINE_CAPS, CAPS.ENDS)),
  horizontal_line: spec(
    'Horizontal line',
    'trend_lines',
    SINGLE,
    capsWithout(LEVEL_LINE, CAPS.ORIENTATION),
  ),
  horizontal_ray: spec(
    'Horizontal ray',
    'trend_lines',
    SINGLE,
    capsWithout(LEVEL_LINE, CAPS.ORIENTATION),
  ),
  vertical_line: spec(
    'Vertical line',
    'trend_lines',
    SINGLE,
    capsWith(capsWithout(LEVEL_LINE, CAPS.PRICE_LABELS), CAPS.TIME_LABEL),
  ),
  crossline: spec(
    'Crossline',
    'trend_lines',
    SINGLE,
    CAPS.LINE | CAPS.PRICE_LABELS | CAPS.TIME_LABEL,
  ),
  parallel_channel: spec(
    'Parallel channel',
    'channels',
    points(3),
    CHANNEL_CAPS | CAPS.MIDDLE_LINE | CAPS.LEVELS,
  ),
  regression_trend: spec(
    'Regression trend',
    'channels',
    points(2),
    CAPS.FILL | CAPS.EXTEND | CAPS.REGRESSION,
  ),
  flat_channel: spec('Flat top/bottom', 'channels', points(3), CHANNEL_CAPS | CAPS.PRICE_LABELS),
  disjoint_channel: spec(
    'Disjoint channel',
    'channels',
    points(3),
    CHANNEL_CAPS | CAPS.PRICE_LABELS,
  ),
  pitchfork: spec('Pitchfork', 'pitchforks', points(3), FORK_CAPS),
  schiff_pitchfork: spec('Schiff pitchfork', 'pitchforks', points(3), FORK_CAPS),
  modified_schiff_pitchfork: spec('Modified Schiff pitchfork', 'pitchforks', points(3), FORK_CAPS),
  inside_pitchfork: spec('Inside pitchfork', 'pitchforks', points(3), FORK_CAPS),
  text: spec('Text', 'text_notes', SINGLE, NOTE_CAPS | CAPS.TEXT_FIRST),
  comment: spec('Comment', 'text_notes', SINGLE, NOTE_CAPS | CAPS.TEXT_FIRST),
  price_label: spec('Price label', 'text_notes', SINGLE, CAPS.BOX | CAPS.FILL | CAPS.AUTO_TEXT),
  flag_mark: spec('Flag mark', 'text_notes', SINGLE, CAPS.COLOR),
  pin: spec('Pin', 'text_notes', SINGLE, NOTE_CAPS | CAPS.COLOR | CAPS.COLLAPSIBLE),
  note: spec(
    'Note',
    'text_notes',
    points(2),
    NOTE_CAPS | CAPS.STROKE | CAPS.DASH | CAPS.TEXT_FIRST,
  ),
  price_note: spec('Price note', 'text_notes', points(2), NOTE_CAPS | CAPS.COLOR),
  callout: spec('Callout', 'text_notes', points(2), NOTE_CAPS | CAPS.TEXT_FIRST),
  image: spec('Image', 'content', SINGLE, CAPS.CONTENT),
  post: spec('Post', 'content', SINGLE, CAPS.CONTENT),
  table: spec('Table', 'text_notes', SINGLE, CAPS.BOX | CAPS.FILL | CAPS.AUTO_TEXT | CAPS.TABLE),
  signpost: spec(
    'Signpost',
    'text_notes',
    points(2),
    CAPS.FILL | CAPS.TEXT | CAPS.INLINE_TEXT | CAPS.TEXT_FIRST | CAPS.EMOJI,
  ),
  fib_retracement: spec('Fib retracement', 'fibonacci', points(2), FIB_LEVELS | CAPS.EXTEND),
  fib_extension: spec(
    'Trend-based fib extension',
    'fibonacci',
    points(3),
    FIB_LEVELS | CAPS.EXTEND,
  ),
  fib_channel: spec('Fib channel', 'fibonacci', points(3), FIB_LEVELS | CAPS.EXTEND),
  fib_time_zone: spec('Fib time zone', 'fibonacci', points(2), FIB_LEVELS),
  fib_speed_fan: spec('Fib speed resistance fan', 'fibonacci', points(2), CAPS.FILL | CAPS.FIB),
  fib_trend_time: spec('Trend-based fib time', 'fibonacci', points(3), FIB_LEVELS),
  fib_circles: spec('Fib circles', 'fibonacci', points(2), FIB_LEVELS),
  fib_spiral: spec('Fib spiral', 'fibonacci', points(2), CAPS.LINE | CAPS.FIB),
  fib_speed_arcs: spec('Fib speed resistance arcs', 'fibonacci', points(2), FIB_LEVELS),
  fib_wedge: spec('Fib wedge', 'fibonacci', points(3), FIB_LEVELS),
  pitchfan: spec('Pitchfan', 'fibonacci', points(3), FIB_LEVELS),
  gann_box: spec('Gann box', 'gann', points(2), CAPS.FILL | CAPS.FIB),
  gann_square_fixed: spec('Gann square fixed', 'gann', points(2), CAPS.FILL | CAPS.FIB),
  gann_square: spec('Gann square', 'gann', points(2), CAPS.FILL | CAPS.FIB),
  gann_fan: spec('Gann fan', 'gann', points(2), CAPS.FILL | CAPS.FIB),
  ruler: spec('Ruler', 'measure', points(2), CAPS.NONE),
  brush: spec('Brush', 'brushes', FREEHAND, CAPS.STROKE),
  highlighter: spec('Highlighter', 'brushes', FREEHAND, CAPS.STROKE),
  arrow_marker: spec('Arrow marker', 'arrows', points(2), CAPS.STROKE | CAPS.TEXT),
  arrow: spec(
    'Arrow',
    'arrows',
    points(2),
    CAPS.LINE | CAPS.ENDS | CAPS.MIDDLE_POINT | CAPS.PRICE_LABELS | CAPS.STATS | CAPS.TEXT,
  ),
  arrow_mark_up: spec('Arrow mark up', 'arrows', SINGLE, CAPS.COLOR | CAPS.TEXT),
  arrow_mark_down: spec('Arrow mark down', 'arrows', SINGLE, CAPS.COLOR | CAPS.TEXT),
  rectangle: spec(
    'Rectangle',
    'shapes',
    points(2),
    SHAPE_LINE | CAPS.TEXT | CAPS.EXTEND | CAPS.MIDDLE_LINE,
  ),
  rotated_rectangle: spec('Rotated rectangle', 'shapes', points(3), SHAPE_LINE),
  path: spec('Path', 'shapes', open(false), CAPS.LINE | CAPS.ENDS),
  circle: spec('Circle', 'shapes', points(2), SHAPE_LINE | CAPS.TEXT),
  ellipse: spec('Ellipse', 'shapes', points(2), SHAPE_LINE | CAPS.TEXT),
  polyline: spec('Polyline', 'shapes', open(true), SHAPE_LINE),
  triangle: spec('Triangle', 'shapes', points(3), SHAPE_LINE),
  arc: spec('Arc', 'shapes', points(3), SHAPE_LINE),
  curve: spec('Curve', 'shapes', points(3), SHAPE_LINE | CAPS.ENDS | CAPS.EXTEND),
  double_curve: spec('Double curve', 'shapes', points(4), SHAPE_LINE | CAPS.ENDS | CAPS.EXTEND),
  xabcd_pattern: spec('XABCD pattern', 'chart_patterns', points(5), PATTERN_CAPS),
  cypher_pattern: spec('Cypher pattern', 'chart_patterns', points(5), PATTERN_CAPS),
  head_and_shoulders: spec('Head and shoulders', 'chart_patterns', points(7), PATTERN_CAPS),
  abcd_pattern: spec(
    'ABCD pattern',
    'chart_patterns',
    points(4),
    capsWithout(PATTERN_CAPS, CAPS.FILL),
  ),
  triangle_pattern: spec('Triangle pattern', 'chart_patterns', points(4), PATTERN_CAPS),
  three_drives_pattern: spec('Three drives pattern', 'chart_patterns', points(6), PATTERN_CAPS),
  elliott_impulse: spec(
    'Elliott impulse wave (1\u00b72\u00b73\u00b74\u00b75)',
    'elliott_waves',
    points(6),
    WAVE_CAPS,
  ),
  elliott_correction: spec(
    'Elliott correction wave (A\u00b7B\u00b7C)',
    'elliott_waves',
    points(4),
    WAVE_CAPS,
  ),
  elliott_triangle: spec(
    'Elliott triangle wave (A\u00b7B\u00b7C\u00b7D\u00b7E)',
    'elliott_waves',
    points(6),
    WAVE_CAPS,
  ),
  elliott_double_combo: spec(
    'Elliott double combo wave (W\u00b7X\u00b7Y)',
    'elliott_waves',
    points(4),
    WAVE_CAPS,
  ),
  elliott_triple_combo: spec(
    'Elliott triple combo wave (W\u00b7X\u00b7Y\u00b7X\u00b7Z)',
    'elliott_waves',
    points(6),
    WAVE_CAPS,
  ),
  cyclic_lines: spec('Cyclic lines', 'cycles', points(2), CAPS.LINE),
  time_cycles: spec('Time cycles', 'cycles', points(2), CAPS.LINE | CAPS.FILL),
  sine_line: spec('Sine line', 'cycles', points(2), CAPS.LINE),
  long_position: spec('Long position', 'forecasting', SINGLE, POSITION_CAPS),
  short_position: spec('Short position', 'forecasting', SINGLE, POSITION_CAPS),
  position_forecast: spec(
    'Position forecast',
    'forecasting',
    points(2),
    CAPS.LINE | CAPS.AUTO_TEXT | CAPS.FORECAST,
  ),
  bars_pattern: spec('Bars pattern', 'forecasting', points(3), CAPS.COLOR | CAPS.BARS),
  ghost_feed: spec('Ghost feed', 'forecasting', points(2), CAPS.GHOST),
  sector: spec('Sector', 'forecasting', points(3), SHAPE_LINE),
  anchored_vwap: spec('Anchored VWAP', 'volume_based', SINGLE, CAPS.LINE | CAPS.VWAP),
  fixed_range_volume_profile: spec(
    'Fixed range volume profile',
    'volume_based',
    points(2),
    CAPS.PROFILE,
  ),
  anchored_volume_profile: spec('Anchored volume profile', 'volume_based', SINGLE, CAPS.PROFILE),
  price_range: spec('Price range', 'measurers', points(2), MEASURE_CAPS),
  date_range: spec('Date range', 'measurers', points(2), MEASURE_CAPS),
  date_and_price_range: spec('Date and price range', 'measurers', points(2), MEASURE_CAPS),
};

/** The descriptor of `tool` (`Tool::spec`). */
export function toolSpec(tool: AnyToolId): ToolSpec {
  return TOOL_SPECS[tool];
}

/** The display label of `tool` (`Tool::label`). */
export function toolLabel(tool: AnyToolId): string {
  return TOOL_SPECS[tool].label;
}

/** The style capabilities of `tool` (`Tool::caps`). */
export function toolCaps(tool: AnyToolId): Caps {
  return TOOL_SPECS[tool].caps;
}

const LONG_TEXT_SET: ReadonlySet<string> = new Set(LONG_TEXT_TOOL_IDS);

/** The maximum number of Unicode code points of text `tool` may carry (`Tool::max_text`). */
export function toolMaxText(tool: AnyToolId): number {
  return LONG_TEXT_SET.has(tool) ? LONG_TEXT_CHARS : MAX_TEXT_CHARS;
}

/**
 * How many anchors a stored drawing of `tool` holds: the rule `@md/protocol/drawing`'s `Drawing`
 * checks (`V1_ANCHOR_RULES`, and `RESERVED_ANCHOR_RULE` for a tool v1 does not draw, which stays
 * open until that tool ships). Commands keep to it, so every set they write reads back.
 */
export function toolAnchorRule(tool: DrawingToolId): AnchorRule {
  return Object.hasOwn(V1_ANCHOR_RULES, tool)
    ? V1_ANCHOR_RULES[tool as V1DrawingToolId]
    : RESERVED_ANCHOR_RULE;
}

/** The Alt/Option hotkey letter for `tool`, if TradingView defines one (`Tool::hotkey`). */
export function toolHotkey(tool: AnyToolId): string | undefined {
  switch (tool) {
    case 'trend_line':
      return 'T';
    case 'horizontal_line':
      return 'H';
    case 'horizontal_ray':
      return 'J';
    case 'vertical_line':
      return 'V';
    case 'crossline':
      return 'C';
    case 'fib_retracement':
      return 'F';
    default:
      return undefined;
  }
}

/** The grouped tools belonging to `group`, in menu order (`Tool::in_group`). */
export function toolsInGroup(group: ToolGroup): DrawingToolId[] {
  return GROUPED_TOOL_IDS.filter((tool) => TOOL_SPECS[tool].group === group);
}

/** The grouped tools belonging to any of `groups`, in menu order. */
export function toolsInMenu(groups: readonly ToolGroup[]): DrawingToolId[] {
  const set = new Set(groups);
  return GROUPED_TOOL_IDS.filter((tool) => set.has(TOOL_SPECS[tool].group));
}

/** Andrews pitchfork variants (`PitchforkVariant`), mapped to/from their `DrawingToolId`s. */
export const PITCHFORK_VARIANTS = ['standard', 'schiff', 'modified_schiff', 'inside'] as const;
export type PitchforkVariant = (typeof PITCHFORK_VARIANTS)[number];

const PITCHFORK_VARIANT_LABELS: Readonly<Record<PitchforkVariant, string>> = {
  standard: 'Original',
  schiff: 'Schiff',
  modified_schiff: 'Modified Schiff',
  inside: 'Inside',
};

const PITCHFORK_VARIANT_TOOLS: Readonly<Record<PitchforkVariant, DrawingToolId>> = {
  standard: 'pitchfork',
  schiff: 'schiff_pitchfork',
  modified_schiff: 'modified_schiff_pitchfork',
  inside: 'inside_pitchfork',
};

export function pitchforkVariantLabel(variant: PitchforkVariant): string {
  return PITCHFORK_VARIANT_LABELS[variant];
}

export function pitchforkVariantTool(variant: PitchforkVariant): DrawingToolId {
  return PITCHFORK_VARIANT_TOOLS[variant];
}

export function pitchforkVariantOfTool(tool: AnyToolId): PitchforkVariant | undefined {
  switch (tool) {
    case 'pitchfork':
      return 'standard';
    case 'schiff_pitchfork':
      return 'schiff';
    case 'modified_schiff_pitchfork':
      return 'modified_schiff';
    case 'inside_pitchfork':
      return 'inside';
    default:
      return undefined;
  }
}
