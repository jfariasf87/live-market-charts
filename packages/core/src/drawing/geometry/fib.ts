// Ported from DegenView src/model/fib/{mod,style}.rs (and the Gann features of gann.rs plus
// `format_ratio` from src/model/pattern/mod.rs, GPL-3.0-only).
// Fibonacci & Gann level arithmetic (retracement, extension, time lines), tool feature tables,
// ratio formatting and level-list / FibStyle helpers. Pure: levels are worked from real prices and
// bar indexes, never from pixels.
import type { PackedColor } from '@md/protocol/base';
import {
  type DrawingToolId,
  FIB_RETRACEMENT_LEVELS,
  type FibLevel,
  type HorizontalAlign,
  MAX_FIB_LEVELS,
  MAX_LEVEL_RATIO,
  STROKE_WIDTH_LIMITS,
  type VerticalAlign,
} from '@md/protocol/drawing';
import { clamp } from '../../chart/canvas/numbers.ts';
import { fixed } from '../../format/index.ts';
import { type AnyToolId, packRgba, type ResolvedMiddleLineStyle } from '../style/index.ts';

// MARK: FibKind & Features

/** Which Fibonacci drawing a tool is (`FibKind`). */
export const FIB_KINDS = [
  'retracement',
  'extension',
  'channel',
  'time_zone',
  'speed_fan',
  'trend_time',
  'circles',
  'spiral',
  'speed_arcs',
  'wedge',
  'pitchfan',
] as const;
export type FibKind = (typeof FIB_KINDS)[number];

/** Which Gann drawing a tool is (`GannKind`). */
export const GANN_KINDS = ['box', 'square_fixed', 'square', 'fan'] as const;
export type GannKind = (typeof GANN_KINDS)[number];

/** What names a level in the level editor beside its ratio (`Caption`). */
export const FIB_CAPTIONS = ['none', 'angle', 'arc'] as const;
export type FibCaption = (typeof FIB_CAPTIONS)[number];

/** The controls a Fibonacci or Gann tool really has (`Features`). */
export type FibFeatures = {
  readonly trendLine: boolean;
  readonly extend: boolean;
  readonly reverse: boolean;
  readonly logLevels: boolean;
  readonly prices: boolean;
  readonly percent: boolean;
  readonly align: boolean;
  readonly sides: boolean;
  readonly grid: string;
  readonly fullCircles: boolean;
  readonly counterclockwise: boolean;
  readonly readout: boolean;
  readonly scale: boolean;
  readonly labels: boolean;
  readonly captions: readonly [FibCaption, FibCaption, FibCaption];
  readonly corners: boolean;
  readonly secondFill: string;
  readonly lists: readonly [string, string, string];
};

/** A tool with none of the optional controls (`Features::NONE`). */
export const FIB_FEATURES_NONE: FibFeatures = {
  trendLine: false,
  extend: false,
  reverse: false,
  logLevels: false,
  prices: false,
  percent: false,
  align: false,
  sides: false,
  grid: '',
  fullCircles: false,
  counterclockwise: false,
  readout: false,
  scale: false,
  labels: false,
  captions: ['none', 'none', 'none'],
  corners: false,
  secondFill: '',
  lists: ['', '', ''],
};

const FIB_KIND_TOOLS: Readonly<Record<FibKind, DrawingToolId>> = {
  retracement: 'fib_retracement',
  extension: 'fib_extension',
  channel: 'fib_channel',
  time_zone: 'fib_time_zone',
  trend_time: 'fib_trend_time',
  speed_fan: 'fib_speed_fan',
  circles: 'fib_circles',
  spiral: 'fib_spiral',
  speed_arcs: 'fib_speed_arcs',
  wedge: 'fib_wedge',
  pitchfan: 'pitchfan',
};

const GANN_KIND_TOOLS: Readonly<Record<GannKind, DrawingToolId>> = {
  box: 'gann_box',
  square_fixed: 'gann_square_fixed',
  square: 'gann_square',
  fan: 'gann_fan',
};

export function fibKindTool(kind: FibKind): DrawingToolId {
  return FIB_KIND_TOOLS[kind];
}

export function fibKindOfTool(tool: AnyToolId): FibKind | null {
  switch (tool) {
    case 'fib_retracement':
      return 'retracement';
    case 'fib_extension':
      return 'extension';
    case 'fib_channel':
      return 'channel';
    case 'fib_time_zone':
      return 'time_zone';
    case 'fib_trend_time':
      return 'trend_time';
    case 'fib_speed_fan':
      return 'speed_fan';
    case 'fib_circles':
      return 'circles';
    case 'fib_spiral':
      return 'spiral';
    case 'fib_speed_arcs':
      return 'speed_arcs';
    case 'fib_wedge':
      return 'wedge';
    case 'pitchfan':
      return 'pitchfan';
    default:
      return null;
  }
}

export function gannKindTool(kind: GannKind): DrawingToolId {
  return GANN_KIND_TOOLS[kind];
}

export function gannKindOfTool(tool: AnyToolId): GannKind | null {
  switch (tool) {
    case 'gann_box':
      return 'box';
    case 'gann_square_fixed':
      return 'square_fixed';
    case 'gann_square':
      return 'square';
    case 'gann_fan':
      return 'fan';
    default:
      return null;
  }
}

/** How many anchors a Fibonacci tool takes (`FibKind::points`). */
export function fibKindPoints(kind: FibKind): number {
  switch (kind) {
    case 'retracement':
    case 'time_zone':
    case 'speed_fan':
    case 'circles':
    case 'spiral':
    case 'speed_arcs':
      return 2;
    case 'extension':
    case 'channel':
    case 'trend_time':
    case 'wedge':
    case 'pitchfan':
      return 3;
  }
}

/** The controls a Fibonacci tool honours (`FibKind::features`). */
export function fibKindFeatures(kind: FibKind): FibFeatures {
  switch (kind) {
    case 'retracement':
    case 'extension':
      return {
        ...FIB_FEATURES_NONE,
        trendLine: true,
        extend: true,
        reverse: true,
        logLevels: true,
        prices: true,
        percent: true,
        align: true,
        labels: true,
        lists: ['Levels', '', ''],
      };
    case 'channel':
      return {
        ...FIB_FEATURES_NONE,
        extend: true,
        prices: true,
        percent: true,
        align: true,
        labels: true,
        lists: ['Levels', '', ''],
      };
    case 'time_zone':
    case 'trend_time':
      return {
        ...FIB_FEATURES_NONE,
        trendLine: true,
        align: true,
        labels: true,
        lists: ['Levels', '', ''],
      };
    case 'speed_fan':
      return {
        ...FIB_FEATURES_NONE,
        reverse: true,
        sides: true,
        grid: 'Grid',
        labels: true,
        lists: ['Price levels', 'Time levels', ''],
      };
    case 'circles':
    case 'wedge':
      return {
        ...FIB_FEATURES_NONE,
        trendLine: true,
        percent: true,
        labels: true,
        lists: ['Levels', '', ''],
      };
    case 'spiral':
      return {
        ...FIB_FEATURES_NONE,
        counterclockwise: true,
      };
    case 'speed_arcs':
      return {
        ...FIB_FEATURES_NONE,
        trendLine: true,
        percent: true,
        fullCircles: true,
        labels: true,
        lists: ['Levels', '', ''],
      };
    case 'pitchfan':
      return {
        ...FIB_FEATURES_NONE,
        lists: ['Levels', '', ''],
      };
  }
}

/** The controls a Gann tool honours (`GannKind::features`). */
export function gannKindFeatures(kind: GannKind): FibFeatures {
  switch (kind) {
    case 'box':
      return {
        ...FIB_FEATURES_NONE,
        reverse: true,
        sides: true,
        grid: 'Angles',
        labels: true,
        secondFill: 'Vertical background',
        lists: ['Price levels', 'Time levels', ''],
      };
    case 'fan':
      return {
        ...FIB_FEATURES_NONE,
        labels: true,
        lists: ['Angles', '', ''],
        captions: ['angle', 'none', 'none'],
      };
    case 'square':
      return {
        ...FIB_FEATURES_NONE,
        reverse: true,
        readout: true,
        scale: true,
        labels: true,
        secondFill: 'Arcs background',
        lists: ['Levels', 'Fan lines', 'Arcs'],
        captions: ['none', 'angle', 'arc'],
        corners: true,
      };
    case 'square_fixed':
      return {
        ...FIB_FEATURES_NONE,
        reverse: true,
        secondFill: 'Arcs background',
        lists: ['Levels', 'Fan lines', 'Arcs'],
        captions: ['none', 'angle', 'arc'],
        corners: true,
      };
  }
}

/** The controls of `tool`, or `null` when it is not a Fibonacci or Gann tool (`features_of`). */
export function fibFeaturesOf(tool: AnyToolId): FibFeatures | null {
  const fib = fibKindOfTool(tool);
  if (fib !== null) {
    return fibKindFeatures(fib);
  }
  const gann = gannKindOfTool(tool);
  if (gann !== null) {
    return gannKindFeatures(gann);
  }
  return null;
}

// MARK: Level arithmetic

function interpolatePrice(from: number, to: number, ratio: number, log: boolean): number | null {
  if (!(Number.isFinite(from) && Number.isFinite(to) && Number.isFinite(ratio))) {
    return null;
  }
  const price =
    log && from > 0 && to > 0
      ? Math.exp(Math.log(from) + (Math.log(to) - Math.log(from)) * ratio)
      : from + (to - from) * ratio;
  return Number.isFinite(price) ? price : null;
}

/**
 * The price of a retracement level: `0` sits on `end`, `1` on `start`, so dragging from a low to a
 * high puts the `0.618` retracement 61.8% of the way back down. With `log` the ratio divides the
 * move of `ln(price)` when both prices are positive (`retracement_price`).
 */
export function retracementPrice(
  start: number,
  end: number,
  ratio: number,
  log: boolean,
): number | null {
  return interpolatePrice(end, start, ratio, log);
}

/**
 * The price of an extension level: `0` sits on `p3` and `1` is a move as long as `p1`→`p2` from
 * `p3`, so level `r` is `p3 + r * (p2 - p1)`; with `log`, in `ln(price)` when all three are
 * positive (`extension_price`).
 */
export function extensionPrice(
  p1: number,
  p2: number,
  p3: number,
  ratio: number,
  log: boolean,
): number | null {
  if (
    !(Number.isFinite(p1) && Number.isFinite(p2) && Number.isFinite(p3) && Number.isFinite(ratio))
  ) {
    return null;
  }
  const price =
    log && p1 > 0 && p2 > 0 && p3 > 0
      ? Math.exp(Math.log(p3) + (Math.log(p2) - Math.log(p1)) * ratio)
      : p3 + (p2 - p1) * ratio;
  return Number.isFinite(price) ? price : null;
}

/**
 * The bar index of a time line: `origin + ratio * interval`. `null` for non-finite inputs or
 * overflow (`time_line`).
 */
export function timeLine(origin: number, interval: number, ratio: number): number | null {
  if (!(Number.isFinite(origin) && Number.isFinite(interval) && Number.isFinite(ratio))) {
    return null;
  }
  const index = origin + interval * ratio;
  return Number.isFinite(index) ? index : null;
}

/**
 * A ratio as printed: `precision` places (at most 6), round-half-to-even via `@md/core/format`'s
 * `fixed()`, trailing zeros dropped (`0.618`, `1.272`, `0.5`, `1`) (`format_ratio`).
 */
export function formatRatio(value: number, precision: number): string {
  const places = Math.min(Math.max(0, Math.trunc(precision)), 6);
  const text = fixed(value, places);
  if (text.includes('.')) {
    return text.replace(/0+$/, '').replace(/\.$/, '');
  }
  return text;
}

/** A level's ratio as printed: `0.618`, or `61.8%` when `percent` (`level_label`). */
export function levelLabel(ratio: number, percent: boolean): string {
  return percent ? `${formatRatio(ratio * 100, 1)}%` : formatRatio(ratio, 3);
}

// MARK: FibLevel lists & FibToolStyle (from DegenView src/model/fib/style.rs)

/** The most entries the second and third level lists hold (`MAX_SMALL_LEVELS`). */
export const MAX_SMALL_FIB_LEVELS = 12;
/** The most a Gann square's price per bar may be set to (`MAX_SCALE`). */
export const MAX_FIB_SCALE = 1.0e9;

const GRAY = packRgba(120, 123, 134, 255);
const RED = packRgba(242, 54, 69, 255);
const ORANGE = packRgba(255, 152, 0, 255);
const GREEN = packRgba(76, 175, 80, 255);
const TEAL = packRgba(8, 153, 129, 255);
const CYAN = packRgba(0, 188, 212, 255);
const BLUE = packRgba(41, 98, 255, 255);
const PURPLE = packRgba(156, 39, 176, 255);
const PINK = packRgba(233, 30, 99, 255);
const VIOLET = packRgba(103, 58, 183, 255);
const LIGHT_GREEN = packRgba(129, 199, 132, 255);
const LIGHT_ORANGE = packRgba(255, 183, 77, 255);
const LAVENDER = packRgba(179, 157, 219, 255);
const MAUVE = packRgba(149, 117, 205, 255);
const SLATE = packRgba(149, 152, 161, 255);
const SALMON = packRgba(247, 124, 128, 255);
const NAVY = packRgba(21, 56, 153, 204);

/**
 * A Fibonacci or Gann level entry: `@md/protocol/drawing`'s `FibLevel` plus the optional `alt`
 * corner flag carried by Gann square arcs (preserved as an unknown field on the protocol row).
 */
export type FibLevelEntry = FibLevel & { readonly alt?: boolean };

/** Default single level (`FibLevel::default`). */
export function defaultFibLevel(): FibLevelEntry {
  return {
    ratio: 1,
    enabled: true,
    color: GRAY,
    width: 2,
    dash: 'solid',
  };
}

function makeLevel(ratio: number, color: PackedColor, enabled: boolean): FibLevelEntry {
  return {
    ratio,
    enabled,
    color,
    width: 2,
    dash: 'solid',
  };
}

function cloneLevel(level: FibLevelEntry): FibLevelEntry {
  return { ...level };
}

/** Copies `levels`, truncated to `capacity` (`LevelSet::from_levels`). */
export function fibLevelsFrom(
  levels: readonly FibLevelEntry[],
  capacity: number = MAX_FIB_LEVELS,
): FibLevelEntry[] {
  return levels.slice(0, Math.max(0, Math.trunc(capacity))).map(cloneLevel);
}

/** Appends `level` if below `capacity`; returns the new list and whether it was added (`LevelSet::push`). */
export function pushFibLevel(
  levels: readonly FibLevelEntry[],
  level: FibLevelEntry,
  capacity: number = MAX_FIB_LEVELS,
): { readonly levels: FibLevelEntry[]; readonly added: boolean } {
  if (levels.length >= capacity) {
    return { levels: levels.map(cloneLevel), added: false };
  }
  return { levels: [...levels.map(cloneLevel), cloneLevel(level)], added: true };
}

/** Removes the level at `index` if in bounds (`LevelSet::remove`). */
export function removeFibLevel(levels: readonly FibLevelEntry[], index: number): FibLevelEntry[] {
  if (index < 0 || index >= levels.length) {
    return levels.map(cloneLevel);
  }
  return [...levels.slice(0, index), ...levels.slice(index + 1)].map(cloneLevel);
}

/** Moves the level at `index` one place up (`-1`) or down (`1`) (`LevelSet::shift`). */
export function shiftFibLevel(
  levels: readonly FibLevelEntry[],
  index: number,
  by: -1 | 1,
): FibLevelEntry[] {
  const target = index + by;
  const out = levels.map(cloneLevel);
  if (index < 0 || index >= out.length || target < 0 || target >= out.length) {
    return out;
  }
  const current = out[index];
  const other = out[target];
  if (current !== undefined && other !== undefined) {
    out[index] = other;
    out[target] = current;
  }
  return out;
}

/**
 * The level a new row starts as: one step past the last ratio in the last one's look, or a plain
 * level for an empty list (`LevelSet::next_level`).
 */
export function nextFibLevel(levels: readonly FibLevelEntry[]): FibLevelEntry {
  const last = levels[levels.length - 1];
  if (last === undefined) {
    return defaultFibLevel();
  }
  return {
    ...last,
    ratio: Math.min(last.ratio + 1, MAX_LEVEL_RATIO),
  };
}

/** The enabled levels with a finite ratio, in the list's order (`LevelSet::active`). */
export function activeFibLevels(levels: readonly FibLevelEntry[]): FibLevelEntry[] {
  return levels.filter((level) => level.enabled && Number.isFinite(level.ratio)).map(cloneLevel);
}

/**
 * Every ratio finite and within `±MAX_LEVEL_RATIO`, every width in range, and no two levels on the
 * same `(ratio, alt)` (the later one is dropped) (`LevelSet::sanitized`).
 */
export function sanitizeFibLevelList(
  levels: readonly FibLevelEntry[],
  capacity: number = MAX_FIB_LEVELS,
): FibLevelEntry[] {
  const clean: FibLevelEntry[] = [];
  for (const raw of levels) {
    if (clean.length >= capacity) break;
    if (!Number.isFinite(raw.ratio)) continue;
    const ratio = clamp(raw.ratio, -MAX_LEVEL_RATIO, MAX_LEVEL_RATIO);
    const width = Number.isFinite(raw.width)
      ? clamp(raw.width, STROKE_WIDTH_LIMITS.min, STROKE_WIDTH_LIMITS.max)
      : 2;
    const alt = Boolean(raw.alt);
    if (clean.some((kept) => kept.ratio === ratio && Boolean(kept.alt) === alt)) {
      continue;
    }
    clean.push({ ...raw, ratio, width });
  }
  return clean;
}

/** The retracement's, extension's and channel's 24 slots: the first eleven on (`retracement_levels`). */
export function retracementLevels(): FibLevelEntry[] {
  return FIB_RETRACEMENT_LEVELS.map(cloneLevel);
}

/** The speed fan's seven ratios of the box, for each of its two families of rays (`fan_levels`). */
export function fanLevels(): FibLevelEntry[] {
  return [
    makeLevel(0, GRAY, true),
    makeLevel(0.25, ORANGE, true),
    makeLevel(0.382, CYAN, true),
    makeLevel(0.5, GREEN, true),
    makeLevel(0.618, TEAL, true),
    makeLevel(0.75, BLUE, true),
    makeLevel(1, GRAY, true),
  ];
}

/** The Gann fan's nine angles: 1x8 to 8x1, as price over time (`gann_angles`). */
export function gannAngles(): FibLevelEntry[] {
  return [
    makeLevel(1 / 8, ORANGE, true),
    makeLevel(1 / 4, TEAL, true),
    makeLevel(1 / 3, GREEN, true),
    makeLevel(1 / 2, TEAL, true),
    makeLevel(1, CYAN, true),
    makeLevel(2, BLUE, true),
    makeLevel(3, PURPLE, true),
    makeLevel(4, PINK, true),
    makeLevel(8, RED, true),
  ];
}

/** A Gann square's six grid levels (`square_levels`). */
export function squareLevels(): FibLevelEntry[] {
  return [
    makeLevel(0, GRAY, true),
    makeLevel(0.25, ORANGE, true),
    makeLevel(0.382, CYAN, true),
    makeLevel(0.5, GREEN, true),
    makeLevel(0.618, TEAL, true),
    makeLevel(1, GRAY, true),
  ];
}

/** A Gann square's eleven fan lines: 8x1 to 1x8, only 2x1, 1x1 and 1x2 drawn (`square_fans`). */
export function squareFans(): FibLevelEntry[] {
  return [
    makeLevel(8, LAVENDER, false),
    makeLevel(5, RED, false),
    makeLevel(4, GRAY, false),
    makeLevel(3, ORANGE, false),
    makeLevel(2, CYAN, true),
    makeLevel(1, GREEN, true),
    makeLevel(1 / 2, TEAL, true),
    makeLevel(1 / 3, TEAL, false),
    makeLevel(1 / 4, BLUE, false),
    makeLevel(1 / 5, MAUVE, false),
    makeLevel(1 / 8, LAVENDER, false),
  ];
}

/** A Gann square's eleven arcs (`square_arcs`), all drawn. */
export function squareArcs(): FibLevelEntry[] {
  const arc = (ratio: number, alt: boolean, color: PackedColor): FibLevelEntry =>
    alt ? { ...makeLevel(ratio, color, true), alt: true } : makeLevel(ratio, color, true);
  return [
    arc(1, false, ORANGE),
    arc(1, true, ORANGE),
    arc(1.5, false, ORANGE),
    arc(2, false, CYAN),
    arc(2, true, CYAN),
    arc(3, false, GREEN),
    arc(3, true, GREEN),
    arc(4, false, TEAL),
    arc(4, true, TEAL),
    arc(5, false, BLUE),
    arc(5, true, BLUE),
  ];
}

/** The circles' and speed arcs' eleven radii, all drawn (`circle_levels`). */
export function circleLevels(): FibLevelEntry[] {
  return [
    makeLevel(0.236, RED, true),
    makeLevel(0.382, ORANGE, true),
    makeLevel(0.5, TEAL, true),
    makeLevel(0.618, GREEN, true),
    makeLevel(0.786, CYAN, true),
    makeLevel(1, GRAY, true),
    makeLevel(1.618, BLUE, true),
    makeLevel(2.618, PINK, true),
    makeLevel(3.618, BLUE, true),
    makeLevel(4.236, PINK, true),
    makeLevel(4.618, RED, true),
  ];
}

/** The wedge's eleven radii, the first six drawn (`wedge_levels`). */
export function wedgeLevels(): FibLevelEntry[] {
  return [
    makeLevel(0.236, RED, true),
    makeLevel(0.382, ORANGE, true),
    makeLevel(0.5, GREEN, true),
    makeLevel(0.618, TEAL, true),
    makeLevel(0.786, CYAN, true),
    makeLevel(1, GRAY, true),
    makeLevel(1.618, BLUE, false),
    makeLevel(2.618, RED, false),
    makeLevel(3.618, VIOLET, false),
    makeLevel(4.236, PINK, false),
    makeLevel(4.618, PINK, false),
  ];
}

/** The pitchfan's nine rays on either side of its median, two drawn (`pitchfan_levels`). */
export function pitchfanLevels(): FibLevelEntry[] {
  return [
    makeLevel(0.25, LIGHT_ORANGE, false),
    makeLevel(0.382, LIGHT_GREEN, false),
    makeLevel(0.5, CYAN, true),
    makeLevel(0.618, TEAL, false),
    makeLevel(0.75, CYAN, false),
    makeLevel(1, BLUE, true),
    makeLevel(1.5, PURPLE, false),
    makeLevel(1.75, PINK, false),
    makeLevel(2, SALMON, false),
  ];
}

/** The time zone's eleven lines: the first in grey, the rest in blue (`time_zone_levels`). */
export function timeZoneLevels(): FibLevelEntry[] {
  return [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89].map((multiple) =>
    makeLevel(multiple, multiple === 0 ? GRAY : BLUE, true),
  );
}

/** The trend-based time's eleven lines, the half off (`trend_time_levels`). */
export function trendTimeLevels(): FibLevelEntry[] {
  return [
    makeLevel(0, GRAY, true),
    makeLevel(0.382, RED, true),
    makeLevel(0.5, LIGHT_GREEN, false),
    makeLevel(0.618, GREEN, true),
    makeLevel(1, TEAL, true),
    makeLevel(1.382, CYAN, true),
    makeLevel(1.618, GRAY, true),
    makeLevel(2, BLUE, true),
    makeLevel(2.382, PINK, true),
    makeLevel(2.618, PURPLE, true),
    makeLevel(3, VIOLET, true),
  ];
}

/** Which sides of a fan or box print their level values (`LabelSides`). */
export type LabelSides = {
  left: boolean;
  right: boolean;
  top: boolean;
  bottom: boolean;
};

/** Full Fibonacci/Gann tool style (DegenView `src/model/fib/style.rs::FibStyle`). */
export type FibToolStyle = {
  levels: FibLevelEntry[];
  second: FibLevelEntry[];
  third: FibLevelEntry[];
  reverse: boolean;
  logLevels: boolean;
  showLabels: boolean;
  showPrices: boolean;
  asPercent: boolean;
  labelH: HorizontalAlign;
  labelV: VerticalAlign;
  sides: LabelSides;
  trendLine: boolean;
  fullCircles: boolean;
  counterclockwise: boolean;
  readout: boolean;
  grid: ResolvedMiddleLineStyle;
  scale: number;
  secondFill: boolean;
};

/** Default `FibToolStyle` (`FibStyle::default`). */
export function defaultFibToolStyle(): FibToolStyle {
  return {
    levels: [],
    second: [],
    third: [],
    reverse: false,
    logLevels: false,
    showLabels: true,
    showPrices: true,
    asPercent: false,
    labelH: 'left',
    labelV: 'bottom',
    sides: { left: true, right: true, top: true, bottom: true },
    trendLine: true,
    fullCircles: false,
    counterclockwise: false,
    readout: false,
    grid: {
      enabled: true,
      color: NAVY,
      width: 1,
      dash: 'solid',
    },
    scale: 0,
    secondFill: true,
  };
}

/** The style a new `tool` starts with, or `null` when it is not a Fibonacci or Gann tool (`FibStyle::for_tool`). */
export function fibStyleForTool(tool: AnyToolId): FibToolStyle | null {
  const style = defaultFibToolStyle();
  switch (tool) {
    case 'fib_retracement':
    case 'fib_extension':
      style.levels = retracementLevels();
      break;
    case 'fib_channel':
      style.levels = retracementLevels();
      style.labelV = 'middle';
      break;
    case 'fib_time_zone':
      style.levels = timeZoneLevels();
      style.labelH = 'right';
      style.showPrices = false;
      break;
    case 'fib_trend_time':
      style.levels = trendTimeLevels();
      style.labelH = 'right';
      style.showPrices = false;
      break;
    case 'fib_speed_fan':
      style.levels = fanLevels();
      style.second = fanLevels();
      break;
    case 'fib_circles':
    case 'fib_speed_arcs':
      style.levels = circleLevels();
      break;
    case 'fib_wedge':
      style.levels = wedgeLevels();
      break;
    case 'pitchfan':
      style.levels = pitchfanLevels();
      break;
    case 'fib_spiral':
      break;
    case 'gann_fan':
      style.levels = gannAngles();
      break;
    case 'gann_box':
      style.levels = fanLevels();
      style.second = fanLevels();
      style.grid = {
        enabled: false,
        color: SLATE,
        width: 2,
        dash: 'solid',
      };
      break;
    case 'gann_square':
    case 'gann_square_fixed':
      style.levels = squareLevels();
      style.second = squareFans();
      style.third = squareArcs();
      style.showLabels = tool === 'gann_square';
      break;
    default:
      return null;
  }
  return style;
}

/** Restores the three level lists to `tool`'s defaults, leaving switches untouched (`FibStyle::restore_levels`). */
export function restoreFibLevels(style: FibToolStyle, tool: AnyToolId): FibToolStyle {
  const defaults = fibStyleForTool(tool);
  const copy: FibToolStyle = {
    ...style,
    levels: style.levels.map(cloneLevel),
    second: style.second.map(cloneLevel),
    third: style.third.map(cloneLevel),
    sides: { ...style.sides },
    grid: { ...style.grid },
  };
  if (defaults === null) {
    return copy;
  }
  copy.levels = defaults.levels;
  copy.second = defaults.second;
  copy.third = defaults.third;
  return copy;
}

/** Brings a `FibToolStyle`'s lists and numeric switches into renderer-safe ranges (`FibStyle::sanitized`). */
export function sanitizeFibToolStyle(style: FibToolStyle): FibToolStyle {
  return {
    ...style,
    levels: sanitizeFibLevelList(style.levels, MAX_FIB_LEVELS),
    second: sanitizeFibLevelList(style.second, MAX_SMALL_FIB_LEVELS),
    third: sanitizeFibLevelList(style.third, MAX_SMALL_FIB_LEVELS),
    sides: { ...style.sides },
    grid: {
      ...style.grid,
      width: Number.isFinite(style.grid.width)
        ? clamp(style.grid.width, STROKE_WIDTH_LIMITS.min, STROKE_WIDTH_LIMITS.max)
        : 1,
    },
    scale: Number.isFinite(style.scale) ? clamp(style.scale, 0, MAX_FIB_SCALE) : 0,
  };
}
