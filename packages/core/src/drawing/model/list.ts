// Ported from DegenView src/model/drawings/mod.rs (GPL-3.0-only).
// Pure helpers for constructing, constraining, validating and querying drawings over
// `@md/protocol/drawing`'s flat `Drawing` / `StoredDrawing` shapes. The app's persistence, REST
// routes and server store validate rows with `@md/protocol`'s `StoredDrawing` and `MarketDrawings`
// schemas.
import {
  type Anchor,
  type Drawing,
  type DrawingId,
  type DrawingStyle,
  type DrawingToolId,
  type DrawingVisibility,
  isReadableDrawing,
  MAX_POINTS,
  type StoredDrawing,
} from '@md/protocol/drawing';
import {
  type AnyToolId,
  compactStyle,
  defaultStyle,
  sanitizeStyle,
  toolMaxText,
} from '../style/index.ts';
import { normalizeVisibility } from '../visibility/index.ts';

const DEFAULT_POSITION_TARGET = 0.04;
const DEFAULT_POSITION_STOP = 0.02;
const DEFAULT_POSITION_WIDTH_MS = 24 * 60 * 60 * 1000;
/** Rust's `f64::MIN_POSITIVE` (smallest positive normal IEEE-754 double). */
const F64_MIN_POSITIVE = 2.2250738585072014e-308;

const FLOAT64_BUF = new Float64Array(1);
const BIGUINT64_BUF = new BigUint64Array(FLOAT64_BUF.buffer);
const U64_MASK = 0xffff_ffff_ffff_ffffn;

/** Whether an anchor has a finite time and price (`Anchor::is_finite`). */
export function isAnchorFinite(anchor: Anchor): boolean {
  return Number.isFinite(anchor.time) && Number.isFinite(anchor.price);
}

/** Exact equality of two anchors' time and price. */
export function anchorsEqual(a: Anchor, b: Anchor): boolean {
  return a.time === b.time && a.price === b.price;
}

/** Exact overflow-safe midpoint of two integer timestamps, matching Rust's integer division. */
function midTime(a: number, b: number): number {
  return Math.trunc(a / 2) + Math.trunc(b / 2) + Math.trunc(((a % 2) + (b % 2)) / 2);
}

function midAnchor(a: Anchor, b: Anchor): Anchor {
  return {
    time: a.time + Math.trunc((b.time - a.time) / 2),
    price: (a.price + b.price) / 2,
  };
}

function alongAnchor(a: Anchor, b: Anchor, t: number): Anchor {
  return {
    time: a.time + Math.trunc((b.time - a.time) * t),
    price: a.price + (b.price - a.price) * t,
  };
}

/**
 * The fourth anchor `d` of a disjoint channel built from three clicks (`disjoint_end`):
 * its second edge as long as its first, ending at the matching time.
 */
export function disjointChannelEnd(a: Anchor, b: Anchor, c: Anchor): Anchor {
  const dt = b.time - a.time;
  const time = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, c.time + dt));
  return {
    time,
    price: c.price + (b.price - a.price),
  };
}

/**
 * A position's default `[entry, target, stop]` anchors when only `entry` is known
 * (`Geometry::default_position`): 4% target, 2% stop (2:1 reward/risk), 24h wide.
 */
export function defaultPositionAnchors(
  side: 'long' | 'short',
  entry: Anchor,
): [Anchor, Anchor, Anchor] {
  const sign = side === 'long' ? 1 : -1;
  const unit = Math.max(Math.abs(entry.price) * DEFAULT_POSITION_TARGET, F64_MIN_POSITIVE);
  const targetPrice = entry.price + sign * unit;
  const stopPrice = entry.price - sign * unit * (DEFAULT_POSITION_STOP / DEFAULT_POSITION_TARGET);
  const time = Math.min(Number.MAX_SAFE_INTEGER, entry.time + DEFAULT_POSITION_WIDTH_MS);
  return [{ ...entry }, { time, price: targetPrice }, { time, price: stopPrice }];
}

/**
 * Deterministic 64-bit seed of a ghost feed starting at `start` (`Geometry::ghost_seed`).
 * Computed with 64-bit unsigned `BigInt` arithmetic to match Rust's `u64` bit-for-bit.
 */
export function ghostSeed(start: Anchor): bigint {
  FLOAT64_BUF[0] = start.price;
  const priceBits = BIGUINT64_BUF[0] ?? 0n;
  const timeU64 = BigInt.asUintN(64, BigInt(Math.trunc(start.time)));
  const prod = (timeU64 * 0x9e37_79b9_7f4a_7c15n) & U64_MASK;
  const rotated = ((prod << 17n) | (prod >> (64n - 17n))) & U64_MASK;
  return (rotated ^ priceBits) & U64_MASK;
}

/**
 * Which parts of anchor `index` mean something for `tool`, as `[readsTime, readsPrice]`
 * (`Geometry::reads`). Coordinates not read are where a handle was left and are not offered in
 * the Coordinates tab.
 */
export function anchorReads(
  tool: DrawingToolId,
  index: number,
): readonly [readsTime: boolean, readsPrice: boolean] {
  if (tool === 'horizontal_line') return [false, true];
  if (tool === 'flat_channel' && index === 2) return [false, true];
  if (tool === 'vertical_line' || tool === 'regression_trend') return [true, false];
  if (tool === 'disjoint_channel' && index === 3) return [true, false];
  if (tool === 'signpost' && index === 1) return [false, true];
  if ((tool === 'long_position' || tool === 'short_position') && index === 2) return [false, true];
  if (
    tool === 'anchored_vwap' ||
    tool === 'anchored_volume_profile' ||
    tool === 'fixed_range_volume_profile' ||
    tool === 'date_range'
  ) {
    return [true, false];
  }
  return [true, true];
}

/**
 * Brings `anchors` (just edited from `original`) back to the invariants `tool` requires
 * (`Geometry::constrain`):
 * - `horizontal_line` keeps its original time;
 * - `vertical_line` keeps its original price;
 * - `flat_channel` keeps its level edge (`c`) at the midpoint time of `a` and `b`;
 * - `signpost` keeps its label on its anchor's time;
 * - `long_position` / `short_position` keeps its stop on its target's time.
 */
export function constrainAnchors(
  tool: DrawingToolId,
  anchors: readonly Anchor[],
  original: readonly Anchor[],
): Anchor[] {
  const next = anchors.map((anchor) => ({ ...anchor }));
  const first = next[0];
  const origFirst = original[0];
  if (tool === 'horizontal_line' && first && origFirst) {
    first.time = origFirst.time;
  } else if (tool === 'vertical_line' && first && origFirst) {
    first.price = origFirst.price;
  } else if (tool === 'flat_channel') {
    const [a, b, c] = next;
    if (a && b && c) {
      c.time = midTime(a.time, b.time);
    }
  } else if (tool === 'signpost') {
    const [anchor, label] = next;
    if (anchor && label) {
      label.time = anchor.time;
    }
  } else if (tool === 'long_position' || tool === 'short_position') {
    const [, target, stop] = next;
    if (target && stop) {
      stop.time = target.time;
    }
  }
  return next;
}

const FIB_POINT_COUNTS: Readonly<Partial<Record<DrawingToolId, number>>> = {
  fib_retracement: 2,
  fib_extension: 3,
  fib_channel: 3,
  fib_time_zone: 2,
  fib_speed_fan: 2,
  fib_trend_time: 3,
  fib_circles: 2,
  fib_spiral: 2,
  fib_speed_arcs: 2,
  fib_wedge: 3,
  pitchfan: 3,
};

const GANN_TOOLS: ReadonlySet<DrawingToolId> = new Set([
  'gann_box',
  'gann_square_fixed',
  'gann_square',
  'gann_fan',
]);

const PATTERN_POINT_COUNTS: Readonly<Partial<Record<DrawingToolId, number>>> = {
  xabcd_pattern: 5,
  cypher_pattern: 5,
  head_and_shoulders: 7,
  abcd_pattern: 4,
  triangle_pattern: 4,
  three_drives_pattern: 6,
};

const WAVE_POINT_COUNTS: Readonly<Partial<Record<DrawingToolId, number>>> = {
  elliott_impulse: 6,
  elliott_correction: 4,
  elliott_triangle: 6,
  elliott_double_combo: 4,
  elliott_triple_combo: 6,
};

const CYCLE_TOOLS: ReadonlySet<DrawingToolId> = new Set([
  'cyclic_lines',
  'time_cycles',
  'sine_line',
]);

const PITCHFORK_TOOLS: ReadonlySet<DrawingToolId> = new Set([
  'pitchfork',
  'schiff_pitchfork',
  'modified_schiff_pitchfork',
  'inside_pitchfork',
]);

const SINGLE_ANNOTATION_TOOLS: ReadonlySet<DrawingToolId> = new Set([
  'text',
  'comment',
  'price_label',
  'flag_mark',
  'pin',
]);

const LEADER_TOOLS: ReadonlySet<DrawingToolId> = new Set(['note', 'price_note', 'callout']);

const TWO_POINT_DISTINCT_TOOLS: ReadonlySet<DrawingToolId> = new Set([
  'arrow_marker',
  'arrow',
  'rectangle',
  'circle',
  'ellipse',
  'trend_line',
  'ray',
  'info_line',
  'extended_line',
  'trend_angle',
  'position_forecast',
  'ghost_feed',
  'price_range',
  'date_range',
  'date_and_price_range',
]);

const SINGLE_POINT_TOOLS: ReadonlySet<DrawingToolId> = new Set([
  'arrow_mark_up',
  'arrow_mark_down',
  'horizontal_line',
  'horizontal_ray',
  'vertical_line',
  'crossline',
  'table',
  'anchored_vwap',
  'anchored_volume_profile',
]);

function hasAnyDistinctPair(points: readonly Anchor[]): boolean {
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    if (prev && curr && !anchorsEqual(prev, curr)) return true;
  }
  return false;
}

/**
 * Builds the preview anchor list for `tool` given the anchors placed so far plus the live pointer
 * (`Geometry::preview`). Returns `undefined` for tools that draw no preview geometry (`cursor`,
 * `brush`, `ruler`, `image`, `post`, `bars_pattern`), for empty anchors, or for non-finite values.
 */
export function previewAnchors(tool: AnyToolId, anchors: readonly Anchor[]): Anchor[] | undefined {
  const last = anchors.at(-1);
  const first = anchors[0];
  if (!last || !first || !anchors.every(isAnchorFinite)) return undefined;

  const at = (index: number): Anchor => ({ ...(anchors[index] ?? last) });

  switch (tool) {
    case 'cursor':
    case 'brush':
    case 'ruler':
    case 'image':
    case 'post':
    case 'bars_pattern':
      return undefined;
    case 'highlighter':
    case 'path':
    case 'polyline':
      return anchors.map((anchor) => ({ ...anchor }));
    case 'arrow_mark_up':
    case 'arrow_mark_down':
    case 'horizontal_line':
    case 'horizontal_ray':
    case 'vertical_line':
    case 'crossline':
    case 'table':
    case 'text':
    case 'comment':
    case 'price_label':
    case 'flag_mark':
    case 'pin':
    case 'anchored_vwap':
    case 'anchored_volume_profile':
      return [{ ...last }];
    case 'long_position':
      return defaultPositionAnchors('long', last);
    case 'short_position':
      return defaultPositionAnchors('short', last);
    case 'rotated_rectangle':
    case 'parallel_channel':
    case 'arc':
    case 'sector':
    case 'pitchfork':
    case 'schiff_pitchfork':
    case 'modified_schiff_pitchfork':
    case 'inside_pitchfork':
      return [{ ...first }, at(1), { ...last }];
    case 'triangle':
      return [{ ...first }, at(1), at(2)];
    case 'curve':
      if (anchors.length >= 3) {
        return [{ ...first }, at(1), { ...last }];
      }
      return [{ ...first }, { ...last }, midAnchor(first, last)];
    case 'double_curve':
      if (anchors.length <= 2) {
        return [
          { ...first },
          { ...last },
          alongAnchor(first, last, 1 / 3),
          alongAnchor(first, last, 2 / 3),
        ];
      }
      if (anchors.length === 3) {
        return [{ ...first }, at(1), { ...last }, { ...last }];
      }
      return [{ ...first }, at(1), at(2), { ...last }];
    case 'flat_channel': {
      const a = { ...first };
      const b = at(1);
      return [a, b, { time: midAnchor(a, b).time, price: last.price }];
    }
    case 'disjoint_channel': {
      const a = { ...first };
      const b = at(1);
      const c = anchors.length >= 3 ? { ...last } : { ...a };
      return [a, b, c, disjointChannelEnd(a, b, c)];
    }
    case 'signpost':
      return [{ ...first }, { time: first.time, price: last.price }];
    default: {
      const multiCount =
        FIB_POINT_COUNTS[tool] ??
        PATTERN_POINT_COUNTS[tool] ??
        WAVE_POINT_COUNTS[tool] ??
        (GANN_TOOLS.has(tool) ? 2 : undefined);
      if (multiCount !== undefined) {
        return Array.from({ length: multiCount }, (_, i) => at(i));
      }
      // Every remaining 2-point tool (lines, shapes, leaders, cycles, forecast, ghost, profile, range).
      return [{ ...first }, { ...last }];
    }
  }
}

/**
 * Validates and normalises placement anchors for `tool` (`Geometry::from_anchors` +
 * `Drawing::build`). Returns `undefined` when the anchor count, finiteness or extent does not make
 * a valid drawing for `tool`.
 */
export function normalizeAnchorsForBuild(
  tool: AnyToolId,
  anchors: readonly Anchor[],
): Anchor[] | undefined {
  if (tool === 'cursor' || tool === 'ruler') return undefined;
  if (anchors.length > MAX_POINTS || !anchors.every(isAnchorFinite)) return undefined;

  const clone = (list: readonly Anchor[]): Anchor[] => list.map((a) => ({ ...a }));

  if (tool === 'brush' || tool === 'highlighter') {
    return anchors.length >= 1 ? clone(anchors) : undefined;
  }
  if (tool === 'path' || tool === 'polyline') {
    return anchors.length >= 2 ? clone(anchors) : undefined;
  }
  if (tool === 'bars_pattern' || tool === 'image' || tool === 'post') {
    // Require external content (copied bars, chosen image or link card) before building.
    return undefined;
  }
  if (SINGLE_POINT_TOOLS.has(tool) || SINGLE_ANNOTATION_TOOLS.has(tool)) {
    return anchors.length === 1 ? clone(anchors) : undefined;
  }
  if (TWO_POINT_DISTINCT_TOOLS.has(tool) || LEADER_TOOLS.has(tool) || GANN_TOOLS.has(tool)) {
    const [a, b] = anchors;
    return anchors.length === 2 && a && b && !anchorsEqual(a, b) ? clone(anchors) : undefined;
  }
  if (tool === 'signpost') {
    const [anchor, label] = anchors;
    if (anchors.length !== 2 || !anchor || !label || anchor.price === label.price) {
      return undefined;
    }
    return [{ ...anchor }, { time: anchor.time, price: label.price }];
  }
  if (
    tool === 'regression_trend' ||
    tool === 'fixed_range_volume_profile' ||
    CYCLE_TOOLS.has(tool)
  ) {
    const [a, b] = anchors;
    return anchors.length === 2 && a && b && a.time !== b.time ? clone(anchors) : undefined;
  }
  if (tool === 'triangle') {
    return anchors.length === 3 ? clone(anchors) : undefined;
  }
  if (
    tool === 'rotated_rectangle' ||
    tool === 'arc' ||
    tool === 'curve' ||
    tool === 'parallel_channel' ||
    tool === 'sector' ||
    PITCHFORK_TOOLS.has(tool)
  ) {
    const [a, b] = anchors;
    return anchors.length === 3 && a && b && !anchorsEqual(a, b) ? clone(anchors) : undefined;
  }
  if (tool === 'double_curve') {
    const [a, b] = anchors;
    return anchors.length === 4 && a && b && !anchorsEqual(a, b) ? clone(anchors) : undefined;
  }
  if (tool === 'flat_channel') {
    const [a, b, c] = anchors;
    if (anchors.length !== 3 || !a || !b || !c || anchorsEqual(a, b)) return undefined;
    return [{ ...a }, { ...b }, { time: midTime(a.time, b.time), price: c.price }];
  }
  if (tool === 'disjoint_channel') {
    const [a, b, c] = anchors;
    if (anchors.length !== 3 || !a || !b || !c || anchorsEqual(a, b)) return undefined;
    return [{ ...a }, { ...b }, { ...c }, disjointChannelEnd(a, b, c)];
  }
  if (tool === 'long_position' || tool === 'short_position') {
    const side = tool === 'long_position' ? 'long' : 'short';
    if (anchors.length === 1 && anchors[0]) {
      return defaultPositionAnchors(side, anchors[0]);
    }
    if (anchors.length === 3 && anchors[0] && anchors[1] && anchors[2]) {
      return [
        { ...anchors[0] },
        { ...anchors[1] },
        { time: anchors[1].time, price: anchors[2].price },
      ];
    }
    return undefined;
  }

  const multiCount =
    FIB_POINT_COUNTS[tool] ?? PATTERN_POINT_COUNTS[tool] ?? WAVE_POINT_COUNTS[tool];
  if (multiCount !== undefined) {
    return anchors.length === multiCount && hasAnyDistinctPair(anchors)
      ? clone(anchors)
      : undefined;
  }

  return undefined;
}

/** Caps `text` to `tool`'s Unicode code point limit (`Drawing::set_text`). */
export function capDrawingText(tool: DrawingToolId, text: string): string {
  const limit = toolMaxText(tool);
  const chars = [...text];
  return chars.length <= limit ? text : chars.slice(0, limit).join('');
}

/**
 * Builds a new `Drawing` for `tool` through `anchors` (`Drawing::build`).
 * Returns `undefined` for `cursor`, `ruler`, tools requiring external content, or invalid anchors.
 * Sanitizes and compacts `style` (defaulting to `defaultStyle(tool)` when omitted).
 */
export function buildDrawing(
  tool: AnyToolId,
  id: DrawingId,
  anchors: readonly Anchor[],
  style?: DrawingStyle,
): Drawing | undefined {
  const normalized = normalizeAnchorsForBuild(tool, anchors);
  if (!normalized || tool === 'cursor' || tool === 'ruler') return undefined;
  const effectiveStyle = compactStyle(sanitizeStyle(style ?? defaultStyle(tool)));
  const drawing: Drawing = {
    id,
    tool,
    anchors: normalized,
  };
  if (Object.keys(effectiveStyle).length > 0) {
    drawing.style = effectiveStyle;
  }
  return drawing;
}

/** Returns `drawing` under a new id (`Drawing::with_id`), preserving unknown fields. */
export function withDrawingId(drawing: Drawing, id: DrawingId): Drawing {
  return { ...drawing, id };
}

/** Returns `drawing` with a sanitized, sparse `style` (`Drawing::set_style`). */
export function withDrawingStyle(drawing: Drawing, style: DrawingStyle): Drawing {
  const compacted = compactStyle(sanitizeStyle(style));
  if (Object.keys(compacted).length === 0) {
    const { style: _removed, ...rest } = drawing;
    return rest as Drawing;
  }
  return { ...drawing, style: compacted };
}

/** Returns `drawing` with `text` capped to its tool's limit (`Drawing::set_text`). */
export function withDrawingText(drawing: Drawing, text: string): Drawing {
  const capped = capDrawingText(drawing.tool, text);
  if (capped === '') {
    const { text: _removed, ...rest } = drawing;
    return rest as Drawing;
  }
  return { ...drawing, text: capped };
}

/** Returns `drawing` with its `locked` switch updated (`Drawing::set_locked`). */
export function withDrawingLocked(drawing: Drawing, locked: boolean): Drawing {
  if (!locked) {
    const { locked: _removed, ...rest } = drawing;
    return rest as Drawing;
  }
  return { ...drawing, locked: true };
}

/** Returns `drawing` with its `hidden` switch updated (`Drawing::set_hidden`). */
export function withDrawingHidden(drawing: Drawing, hidden: boolean): Drawing {
  if (!hidden) {
    const { hidden: _removed, ...rest } = drawing;
    return rest as Drawing;
  }
  return { ...drawing, hidden: true };
}

/** Returns `drawing` with its normalized `visibility` updated (`Drawing::set_visibility`). */
export function withDrawingVisibility(drawing: Drawing, visibility: DrawingVisibility): Drawing {
  const normalized = normalizeVisibility(visibility);
  if (Object.keys(normalized).length === 0) {
    const { visibility: _removed, ...rest } = drawing;
    return rest as Drawing;
  }
  return { ...drawing, visibility: normalized };
}

/** Finds any row (readable or unreadable) in `drawings` by `id`. */
export function findRowById(
  drawings: readonly StoredDrawing[],
  id: DrawingId,
): StoredDrawing | undefined {
  return drawings.find((row) => row.id === id);
}

/** Index of any row (readable or unreadable) with `id`, or `-1`. */
export function findRowIndexById(drawings: readonly StoredDrawing[], id: DrawingId): number {
  return drawings.findIndex((row) => row.id === id);
}

/** Finds a readable `Drawing` by `id` (never returns an `UnreadableDrawing`). */
export function findDrawingById(
  drawings: readonly StoredDrawing[],
  id: DrawingId,
): Drawing | undefined {
  const row = findRowById(drawings, id);
  return row && isReadableDrawing(row) ? row : undefined;
}

/** Index of a readable `Drawing` with `id`, or `-1` if missing or unreadable. */
export function findDrawingIndexById(drawings: readonly StoredDrawing[], id: DrawingId): number {
  const index = findRowIndexById(drawings, id);
  if (index === -1) return -1;
  const row = drawings[index];
  return row && isReadableDrawing(row) ? index : -1;
}

/** All readable `Drawing`s in `drawings`, preserving bottom-first order. */
export function readableDrawings(drawings: readonly StoredDrawing[]): Drawing[] {
  return drawings.filter(isReadableDrawing);
}

/** Whether any row (readable or unreadable) in `drawings` uses `id`. */
export function hasDrawingId(drawings: readonly StoredDrawing[], id: DrawingId): boolean {
  return drawings.some((row) => row.id === id);
}

/**
 * Computes `{ from, to }` for moving readable drawing `id` by `step` places in the stacking order
 * (positive = forward/top, negative = back/bottom), clamped to `[0, drawings.length - 1]`.
 * Returns `undefined` if `id` is missing or names an unreadable row.
 */
export function reorderTargetIndex(
  drawings: readonly StoredDrawing[],
  id: DrawingId,
  step: number,
): { readonly from: number; readonly to: number } | undefined {
  const from = findDrawingIndexById(drawings, id);
  if (from === -1) return undefined;
  const last = drawings.length - 1;
  const to = Math.max(0, Math.min(last, from + Math.trunc(step)));
  return { from, to };
}
