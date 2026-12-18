// Ported from DegenView src/model/drawings/{tool,mod}.rs (GPL-3.0-only).
// The drawing tools by name, and how many anchors and how much text a drawing of each carries.
import { z } from 'zod';

/**
 * The tools v1 ships, in DegenView's spellings (`Tool`, snake_case), group by group: seven lines;
 * the parallel channel and the pitchfork (four ids, one per variant: original, Schiff, modified
 * Schiff, inside, as DegenView's `Tool` has them); two Fibonacci tools; five shapes; two
 * annotations; the long and short positions and the date and price range. 21 tools, 24 ids.
 */
export const V1_DRAWING_TOOL_IDS = [
  'trend_line',
  'ray',
  'extended_line',
  'horizontal_line',
  'horizontal_ray',
  'vertical_line',
  'crossline',
  'parallel_channel',
  'pitchfork',
  'schiff_pitchfork',
  'modified_schiff_pitchfork',
  'inside_pitchfork',
  'fib_retracement',
  'fib_extension',
  'rectangle',
  'ellipse',
  'path',
  'brush',
  'arrow',
  'text',
  'price_label',
  'long_position',
  'short_position',
  'date_and_price_range',
] as const;
export type V1DrawingToolId = (typeof V1_DRAWING_TOOL_IDS)[number];

/**
 * The ruler: a tool that measures and draws nothing that is kept. Its measurement is never saved
 * and never an undo step, so no stored drawing and no `DrawingCommand` names it.
 */
export const RULER_TOOL_ID = 'ruler';

/**
 * The rest of DegenView's tools (`Tool::GROUPED`), not drawn by v1. They are valid names so a
 * drawing a later version makes with one still parses here, is kept, and is written back whole.
 */
export const RESERVED_TOOL_IDS = [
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
  'info_line',
  'trend_angle',
  'regression_trend',
  'flat_channel',
  'disjoint_channel',
  'note',
  'price_note',
  'pin',
  'table',
  'callout',
  'comment',
  'signpost',
  'flag_mark',
  'image',
  'post',
  'highlighter',
  'arrow_marker',
  'arrow_mark_up',
  'arrow_mark_down',
  'rotated_rectangle',
  'circle',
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
  'position_forecast',
  'bars_pattern',
  'ghost_feed',
  'sector',
  'anchored_vwap',
  'fixed_range_volume_profile',
  'anchored_volume_profile',
  'price_range',
  'date_range',
] as const;
export type ReservedToolId = (typeof RESERVED_TOOL_IDS)[number];

/** Every tool the toolbar can arm: the v1 tools, the ruler and the reserved names. Closed. */
export const TOOL_IDS = [...V1_DRAWING_TOOL_IDS, RULER_TOOL_ID, ...RESERVED_TOOL_IDS] as const;
export const ToolId = z.enum(TOOL_IDS);
export type ToolId = z.infer<typeof ToolId>;

/** The tools a stored drawing may name: every tool but the ruler. */
export const DRAWING_TOOL_IDS = [...V1_DRAWING_TOOL_IDS, ...RESERVED_TOOL_IDS] as const;
export const DrawingToolId = z.enum(DRAWING_TOOL_IDS);
export type DrawingToolId = z.infer<typeof DrawingToolId>;

/** The most anchors one drawing holds (`MAX_POINTS`): a safety limit far above a hand's. */
export const MAX_POINTS = 5_000;

/** How many anchors a drawing of a tool holds, both ends included. */
export type AnchorRule = { readonly min: number; readonly max: number };

/**
 * The anchors each v1 tool stores, in placement order (DegenView's `Geometry::anchors`):
 *
 * - two-point lines, rectangle, ellipse, arrow, retracement, date and price range: the two ends or
 *   corners;
 * - level lines, crossline, text and price label: the one point (a horizontal line reads only its
 *   price, a vertical line only its time);
 * - parallel channel: the first edge's two ends, then a point on the second edge;
 * - pitchforks: P1, P2, P3;
 * - trend-based fib extension: the trend's two ends, then the point the levels project from;
 * - path: its vertices, at least two; brush: its sampled points, at least one;
 * - long and short position: entry, target, stop (the stop shares the target's time).
 */
export const V1_ANCHOR_RULES = {
  trend_line: { min: 2, max: 2 },
  ray: { min: 2, max: 2 },
  extended_line: { min: 2, max: 2 },
  horizontal_line: { min: 1, max: 1 },
  horizontal_ray: { min: 1, max: 1 },
  vertical_line: { min: 1, max: 1 },
  crossline: { min: 1, max: 1 },
  parallel_channel: { min: 3, max: 3 },
  pitchfork: { min: 3, max: 3 },
  schiff_pitchfork: { min: 3, max: 3 },
  modified_schiff_pitchfork: { min: 3, max: 3 },
  inside_pitchfork: { min: 3, max: 3 },
  fib_retracement: { min: 2, max: 2 },
  fib_extension: { min: 3, max: 3 },
  rectangle: { min: 2, max: 2 },
  ellipse: { min: 2, max: 2 },
  path: { min: 2, max: MAX_POINTS },
  brush: { min: 1, max: MAX_POINTS },
  arrow: { min: 2, max: 2 },
  text: { min: 1, max: 1 },
  price_label: { min: 1, max: 1 },
  long_position: { min: 3, max: 3 },
  short_position: { min: 3, max: 3 },
  date_and_price_range: { min: 2, max: 2 },
} as const satisfies Record<V1DrawingToolId, AnchorRule>;

/**
 * The anchors a reserved tool's drawing may hold: any number up to the limit (a table pinned to
 * the screen has none). Each tool's own rule is set when the tool ships.
 */
export const RESERVED_ANCHOR_RULE = { min: 0, max: MAX_POINTS } as const satisfies AnchorRule;

/** The most characters of text one drawing carries (`MAX_TEXT_CHARS`), counted as code points. */
export const MAX_TEXT_CHARS = 500;
/** The most a note meant to hold a paragraph carries (`LONG_TEXT_CHARS`): pins, notes, callouts. */
export const LONG_TEXT_CHARS = 2_000;
/** The tools whose text may be `LONG_TEXT_CHARS` long (`Tool::max_text`). */
export const LONG_TEXT_TOOL_IDS = [
  'pin',
  'note',
  'callout',
] as const satisfies readonly ReservedToolId[];
