// Ported from DegenView src/model/chart/canvas/mod.rs (GPL-3.0-only).
// @md/core/chart/canvas: everything about how a chart looks that is not its data or its bars
// (background, grid, pane separators, crosshair and its values box, watermark, scale text and
// lines, the on-chart buttons and the margins around the price range), and the geometry the
// renderer shares with the settings: tick positions, the axis width, the visible window, the
// margin transform and the pane split.
//
// The canvas is presentation only: nothing here reaches the market data, the constructed bars,
// the indicators or Pine, and a change to it never reruns any of them. The stored form is
// `@md/protocol/layout`'s sparse `CanvasSettings`; `resolveCanvas` fills it with its defaults for
// the renderer. A colour that is `null` there follows the app theme, so a chart that was never
// customised changes with the theme while an explicit colour survives a theme switch.
import type { PackedColor } from '@md/protocol/base';
import {
  type BackgroundMode,
  type ButtonVisibility,
  CANVAS_DEFAULTS,
  type CanvasBackground,
  type CanvasButtons,
  type CanvasLine,
  type CanvasMargins,
  type CanvasScales,
  type CanvasSettings,
  type CanvasWatermark,
  type LineDash,
  MAX_COMBINED_MARGIN,
  MAX_RIGHT_MARGIN,
  MAX_VERTICAL_MARGIN,
  type PriceRange,
  type ScaleTextSize,
  type WatermarkMode,
} from '@md/protocol/layout';
import { clamp, powi, roundHalfAway } from './numbers.ts';

// MARK: Labels and switches

/** What the settings call each background mode (`BackgroundMode::label`). */
export const BACKGROUND_MODE_LABELS = {
  solid: 'Solid',
  gradient: 'Gradient',
} as const satisfies Record<BackgroundMode, string>;

/** What the settings call each line style (`LineDash::label`). */
export const LINE_DASH_LABELS = {
  solid: 'Solid',
  dashed: 'Dashed',
  dotted: 'Dotted',
} as const satisfies Record<LineDash, string>;

/** What the settings call each watermark mode (`WatermarkMode::label`). */
export const WATERMARK_MODE_LABELS = {
  hidden: 'Hidden',
  symbol: 'Symbol',
  replay: 'Replay mode',
} as const satisfies Record<WatermarkMode, string>;

/** What the settings call each button visibility (`ButtonVisibility::label`). */
export const BUTTON_VISIBILITY_LABELS = {
  always: 'Always visible',
  on_hover: 'Visible on mouse over',
  never: 'Never visible',
} as const satisfies Record<ButtonVisibility, string>;

/**
 * Whether the watermark is drawn while a replay is (or is not) running (`WatermarkMode::shows`).
 * `symbol` always shows it; `replay` only during a replay, and with no replay nothing, never the
 * symbol.
 */
export function watermarkShows(mode: WatermarkMode, replaying: boolean): boolean {
  switch (mode) {
    case 'hidden':
      return false;
    case 'symbol':
      return true;
    case 'replay':
      return replaying;
  }
}

/**
 * Whether a button group is wanted given whether the pointer is over the chart
 * (`ButtonVisibility::wanted`). Hiding a group hides only the buttons: gestures and keys keep
 * working.
 */
export function buttonsWanted(visibility: ButtonVisibility, hovered: boolean): boolean {
  switch (visibility) {
    case 'always':
      return true;
    case 'on_hover':
      return hovered;
    case 'never':
      return false;
  }
}

/** A scale text size as the settings list it (`ScaleTextSize::label`): `12 pt`. */
export function scaleTextLabel(size: ScaleTextSize): string {
  return `${size} pt`;
}

/** The time axis reads one point smaller than the price axis (`ScaleTextSize::time_points`). */
export function timeAxisPoints(size: ScaleTextSize): number {
  return size - 1;
}

// MARK: The resolved canvas

/** `T` with every field filled, except the colours `Colors`, which are `null` to follow the theme. */
type Resolved<T, Colors extends keyof T = never> = {
  readonly [Key in Exclude<keyof T, Colors>]-?: Exclude<T[Key], undefined>;
} & {
  readonly [Key in Colors]-?: Exclude<T[Key], undefined> | null;
};

export type ResolvedBackground = Resolved<CanvasBackground, 'solid' | 'top' | 'bottom'>;
export type ResolvedLine = Resolved<CanvasLine, 'color'>;
export type ResolvedWatermark = Resolved<CanvasWatermark, 'color'>;
export type ResolvedScales = Resolved<CanvasScales, 'textColor' | 'lineColor'>;
export type ResolvedButtons = Resolved<CanvasButtons>;
export type ResolvedMargins = Resolved<CanvasMargins>;

/** Every canvas setting of one chart, filled (DegenView's `ChartCanvas`). */
export interface ResolvedCanvas {
  readonly background: ResolvedBackground;
  readonly verticalGrid: ResolvedLine;
  readonly horizontalGrid: ResolvedLine;
  readonly paneSeparator: ResolvedLine;
  readonly crosshair: ResolvedLine;
  readonly watermark: ResolvedWatermark;
  readonly scales: ResolvedScales;
  readonly buttons: ResolvedButtons;
  readonly margins: ResolvedMargins;
  readonly ohlcReadout: boolean;
}

/** The widths a canvas line may take, in points (`LINE_WIDTHS`). */
export const LINE_WIDTH_LIMITS = { min: 1, max: 4 } as const;

/** `line` with its width forced into `LINE_WIDTH_LIMITS` (`LineAppearance::sanitized`). */
export function sanitizeLine(line: ResolvedLine): ResolvedLine {
  return { ...line, width: clamp(line.width, LINE_WIDTH_LIMITS.min, LINE_WIDTH_LIMITS.max) };
}

/**
 * The margins forced into range (`ChartMargins::sanitized`): each within its bounds, the vertical
 * pair leaving at least a fifth of the height for the price.
 */
export function sanitizeMargins(margins: ResolvedMargins): ResolvedMargins {
  let top = Math.min(margins.top, MAX_VERTICAL_MARGIN);
  let bottom = Math.min(margins.bottom, MAX_VERTICAL_MARGIN);
  const right = Math.min(margins.right, MAX_RIGHT_MARGIN);
  const combined = top + bottom;
  if (combined > MAX_COMBINED_MARGIN) {
    // Both are at most 45, so the excess is at most 10: take it off the larger first.
    const excess = combined - MAX_COMBINED_MARGIN;
    if (top >= bottom) {
      top -= excess;
    } else {
      bottom -= excess;
    }
  }
  return { top, bottom, right };
}

/**
 * Values a hand-edited or stale canvas may hold, forced into what the renderer accepts
 * (`ChartCanvas::sanitized`): every line's width and the margins.
 */
export function sanitizeCanvas(canvas: ResolvedCanvas): ResolvedCanvas {
  return {
    ...canvas,
    verticalGrid: sanitizeLine(canvas.verticalGrid),
    horizontalGrid: sanitizeLine(canvas.horizontalGrid),
    paneSeparator: sanitizeLine(canvas.paneSeparator),
    crosshair: sanitizeLine(canvas.crosshair),
    margins: sanitizeMargins(canvas.margins),
  };
}

function resolveLine(
  line: CanvasLine | undefined,
  defaults: Omit<ResolvedLine, 'color'>,
): ResolvedLine {
  return {
    visible: line?.visible ?? defaults.visible,
    color: line?.color ?? null,
    dash: line?.dash ?? defaults.dash,
    width: line?.width ?? defaults.width,
  };
}

function color(value: PackedColor | undefined): PackedColor | null {
  return value ?? null;
}

/**
 * Every canvas setting of a chart, an absent one at its default in `CANVAS_DEFAULTS` and an absent
 * colour following the theme (`ChartCanvas`'s `#[serde(default)]`), sanitized as the chart reads
 * it. A chart with no canvas at all is `DEFAULT_CANVAS`.
 */
export function resolveCanvas(settings: CanvasSettings | undefined): ResolvedCanvas {
  const defaults = CANVAS_DEFAULTS;
  const { background, watermark, scales, buttons, margins } = settings ?? {};
  return sanitizeCanvas({
    background: {
      mode: background?.mode ?? defaults.background.mode,
      solid: color(background?.solid),
      top: color(background?.top),
      bottom: color(background?.bottom),
    },
    verticalGrid: resolveLine(settings?.verticalGrid, defaults.verticalGrid),
    horizontalGrid: resolveLine(settings?.horizontalGrid, defaults.horizontalGrid),
    paneSeparator: resolveLine(settings?.paneSeparator, defaults.paneSeparator),
    crosshair: resolveLine(settings?.crosshair, defaults.crosshair),
    watermark: {
      mode: watermark?.mode ?? defaults.watermark.mode,
      color: color(watermark?.color),
    },
    scales: {
      textColor: color(scales?.textColor),
      textSize: scales?.textSize ?? defaults.scales.textSize,
      lineColor: color(scales?.lineColor),
    },
    buttons: {
      navigation: buttons?.navigation ?? defaults.buttons.navigation,
      pane: buttons?.pane ?? defaults.buttons.pane,
    },
    margins: {
      top: margins?.top ?? defaults.margins.top,
      bottom: margins?.bottom ?? defaults.margins.bottom,
      right: margins?.right ?? defaults.margins.right,
    },
    ohlcReadout: settings?.ohlcReadout ?? defaults.ohlcReadout,
  });
}

/** The canvas of a chart never customised (`ChartCanvas::default`), every colour the theme's. */
export const DEFAULT_CANVAS: ResolvedCanvas = resolveCanvas(undefined);

// MARK: Price ticks

const MAX_TICKS = 40;

/**
 * The prices a scale labels, which the horizontal grid is drawn at too: one list, so a grid line
 * can never sit away from its label (`price_ticks`).
 *
 * `minimum..=maximum` is the scale's range; `maxCount` is how many fit at the label spacing. A
 * linear scale gets multiples of a "nice" step (1, 2, 2.5 or 5 × a power of ten). A logarithmic one
 * gets 1/2/5 × a power of ten, thinned until they fit, or the same linear multiples while the range
 * is too narrow for decades to mean anything.
 */
export function priceTicks(
  minimum: number,
  maximum: number,
  logarithmic: boolean,
  maxCount: number,
): number[] {
  if (!(Number.isFinite(minimum) && Number.isFinite(maximum)) || minimum >= maximum) {
    return [];
  }
  if (maxCount < 1) {
    return [];
  }
  const count = Math.min(maxCount, MAX_TICKS);
  if (logarithmic && minimum > 0 && maximum / minimum >= 3) {
    return logarithmicTicks(minimum, maximum, count);
  }
  const step = niceStep((maximum - minimum) / count);
  if (!(Number.isFinite(step) && step > 0)) {
    return [];
  }
  const ticks = multiples(minimum, maximum, step);
  // A scale that has room for two labels never gets one: halve the step once.
  if (ticks.length < 2 && count >= 2) {
    const finer = multiples(minimum, maximum, step / 2);
    if (finer.length > ticks.length) {
      return finer;
    }
  }
  return ticks;
}

/** `i64::MAX as f64` (and minus `i64::MIN`): where a float cast to a whole `i64` saturates. */
const I64_LIMIT = 2 ** 63;

/** The multiples of `step` inside `minimum..=maximum`. */
function multiples(minimum: number, maximum: number, step: number): number[] {
  const first = Math.ceil(minimum / step);
  const last = Math.floor(maximum / step);
  if (!(Number.isFinite(first) && Number.isFinite(last)) || last - first > MAX_TICKS) {
    return [];
  }
  // DegenView counts the multiples in whole `i64`s, which saturate: so do these. Counting from the
  // first by whole steps keeps a loop past 2^53, where `index + 1` would be `index`, finite, and
  // `-0 + 0` is the +0 tick Rust's whole 0 gives.
  const from = clamp(first, -I64_LIMIT, I64_LIMIT);
  const count = clamp(last, -I64_LIMIT, I64_LIMIT) - from;
  const ticks: number[] = [];
  for (let offset = 0; offset <= count; offset += 1) {
    ticks.push((from + offset) * step);
  }
  return ticks;
}

/** The smallest 1, 2, 2.5 or 5 × 10ⁿ that is at least `raw`. */
function niceStep(raw: number): number {
  if (!(Number.isFinite(raw) && raw > 0)) {
    return Number.NaN;
  }
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  return (
    [1, 2, 2.5, 5, 10]
      .map((mantissa) => mantissa * magnitude)
      .find((step) => step >= raw * (1 - 1e-9)) ?? 10 * magnitude
  );
}

/** The decades and steps within them a logarithmic scale tries, coarsest first. */
const LOG_LADDERS: readonly (readonly number[])[] = [[1], [1, 3], [1, 2, 5], [1, 2, 3, 5, 7]];

function logarithmicTicks(minimum: number, maximum: number, maxCount: number): number[] {
  const lowDecade = Math.floor(Math.log10(minimum));
  const highDecade = Math.ceil(Math.log10(maximum));
  const decades: number[] = [];
  for (let decade = lowDecade; decade <= highDecade; decade += 1) {
    decades.push(decade);
  }
  const inRange = (value: number): boolean => value >= minimum && value <= maximum;
  // The decades alone first, then ever more of them in each decade, while they still fit.
  let best: number[] = [];
  for (const mantissas of LOG_LADDERS) {
    const ticks = decades
      .flatMap((decade) => mantissas.map((mantissa) => mantissa * powi(10, decade)))
      .filter(inRange);
    if (ticks.length > maxCount) {
      break;
    }
    best = ticks;
  }
  if (best.length === 0) {
    // Fewer than one decade tick fits (a wide range, a tiny pane): thin the decades.
    const powers = decades.map((decade) => powi(10, decade)).filter(inRange);
    const stride = Math.max(Math.ceil(powers.length / Math.max(maxCount, 1)), 1);
    best = powers.filter((_, index) => index % stride === 0);
  }
  return best;
}

/** How many labels a scale of `height` points holds at `spacing` between them (`tick_budget`). */
export function tickBudget(height: number, spacing: number): number {
  if (!(Number.isFinite(height) && Number.isFinite(spacing)) || height <= 0 || spacing <= 0) {
    return 0;
  }
  return Math.max(Math.floor(height / spacing), 1);
}

/**
 * Room the price axis keeps around its widest label: the label's right inset plus the margin a
 * price tag needs on both sides.
 */
const AXIS_PADDING = 17;
/** The axis grows in steps of this many points, so a label gaining a pixel does not resize the plot. */
const AXIS_STEP = 4;

/**
 * The width of the price axis that holds `widestLabel` points of text (`axis_width`): never under
 * `floor`, never over `ceiling`, and rounded up to a whole step.
 */
export function axisWidth(widestLabel: number, floor: number, ceiling: number): number {
  const wanted = Number.isFinite(widestLabel) ? Math.max(widestLabel, 0) + AXIS_PADDING : 0;
  const stepped = Math.ceil(wanted / AXIS_STEP) * AXIS_STEP;
  return clamp(stepped, floor, Math.max(ceiling, floor));
}

// MARK: Time ticks

/**
 * Which of the `length` shown bars carry a time label and a vertical grid line (`time_ticks`):
 * every `step`-th bar counted from the first bar of the whole series (`firstShown` is the index of
 * the first shown bar), so a label stays on its bar while the chart pans instead of sliding to
 * another one. `labelWidth` is how wide one label is drawn, in points. The result holds indices
 * into the shown bars.
 */
export function timeTicks(
  firstShown: number,
  length: number,
  slotWidth: number,
  labelWidth: number,
): number[] {
  const step = timeTickStep(slotWidth, labelWidth);
  const ticks: number[] = [];
  for (let index = 0; index < length; index += 1) {
    if ((firstShown + index) % step === 0) {
      ticks.push(index);
    }
  }
  return ticks;
}

/** The least room between two time labels' centres, in points. */
const TIME_LABEL_SPACING = 100;
/** The least gap between two time labels, in points. */
const TIME_LABEL_GAP = 16;

/**
 * Bars between two time labels (`time_tick_step`): a label about every 100 points, however many
 * bars share them (a price-based chart may show a dozen bars across the plot), or further apart
 * when labels `labelWidth` wide would not leave a gap between them: a large axis font, or a
 * picture's larger text.
 */
export function timeTickStep(slotWidth: number, labelWidth: number): number {
  const slot = Number.isFinite(slotWidth) ? Math.max(slotWidth, 1) : 1;
  const label = Number.isFinite(labelWidth) ? Math.max(labelWidth, 0) : 0;
  const spacing = Math.max(TIME_LABEL_SPACING, label + TIME_LABEL_GAP);
  return clamp(Math.ceil(spacing / slot), 1, 1_000_000);
}

// MARK: Price range

/**
 * The prices the scale spans for data from `low` to `high` (`price_range`), leaving `margins.top`
 * and `margins.bottom` percent of the plot's height above and below it. Margins change where the
 * data sits in the plot, never the prices themselves. A logarithmic scale leaves them in log space,
 * so they are the same share of the height at every price. Data that is not a number gets `0..1`;
 * the result is always a drawable range.
 */
export function priceRange(
  low: number,
  high: number,
  margins: ResolvedMargins,
  logarithmic: boolean,
): PriceRange {
  if (!(Number.isFinite(low) && Number.isFinite(high))) {
    return { minimum: 0, maximum: 1 };
  }
  const [lower, upper] = low <= high ? [low, high] : [high, low];
  const sane = sanitizeMargins(margins);
  const top = sane.top / 100;
  const bottom = sane.bottom / 100;
  const usable = 1 - top - bottom;
  if (logarithmic && lower > 0) {
    const [logLow, logHigh] = [Math.log(lower), Math.log(upper)];
    const [spreadLow, spreadHigh] = spread(logLow, logHigh, top, bottom, usable);
    const [minimum, maximum] = [Math.exp(spreadLow), Math.exp(spreadHigh)];
    if (Number.isFinite(minimum) && Number.isFinite(maximum) && minimum > 0 && minimum < maximum) {
      return { minimum, maximum };
    }
    return { minimum: Math.exp(logLow), maximum: Math.exp(logHigh) };
  }
  const [minimum, maximum] = spread(lower, upper, top, bottom, usable);
  return Number.isFinite(minimum) && Number.isFinite(maximum) && minimum < maximum
    ? { minimum, maximum }
    : { minimum: lower - 1, maximum: upper + 1 };
}

function spread(
  low: number,
  high: number,
  top: number,
  bottom: number,
  usable: number,
): readonly [number, number] {
  const middle = (low + high) / 2;
  // A flat series still needs a span, or it would have no scale at all.
  const floor = Math.max(Math.abs(middle) * 1e-4, 1e-9);
  const span = Math.max(high - low, floor);
  const total = span / Math.max(usable, 0.2);
  // A flat series is centred on its margins' weight rather than on one edge.
  const centred = high - low < floor ? middle - span / 2 : low;
  return [centred - total * bottom, centred + span + total * top];
}

// MARK: Visible window

/**
 * Which bars the plot shows and where they sit in its slots (`canvas::Window`).
 *
 * The plot always has `visible + reserved` equally wide slots. `reserved` are the empty slots the
 * right margin (or an overlay script) keeps past the newest bar; scrolled back by `rightOffset`
 * bars they fill with the bars that follow, so the bar spacing never changes as the chart scrolls.
 * The offset is continuous: between two whole bars the first and last shown bar are cut by the
 * plot's edge (the painter clips them) and `lead` carries the fraction.
 */
export interface VisibleWindow {
  /** The first shown bar and one past the last, as indices into the series. */
  readonly start: number;
  readonly end: number;
  /**
   * Slots between the plot's left edge and the first shown bar's own slot: positive for the empty
   * slots before a series shorter than the window, negative when the first bar is cut by the edge.
   */
  readonly lead: number;
  /** All the slots of the plot. */
  readonly slots: number;
}

/** How many bars `window` shows (`Window::count`). */
export function windowCount(window: VisibleWindow): number {
  return window.end - window.start;
}

/** An offset a float sum left a hair off a whole bar is that whole bar. */
function snapped(value: number): number {
  return roundHalfAway(value * 1e6) / 1e6;
}

/**
 * The bars a plot shows of a series of `length` bars, `visible` across it plus `reserved` free
 * slots, scrolled back `rightOffset` bars (`visible_window`). An offset that is not a number is the
 * newest bars.
 */
export function visibleWindow(
  length: number,
  visible: number,
  rightOffset: number,
  reserved: number,
): VisibleWindow {
  const slots = Math.max(visible + reserved, 1);
  const offset = Number.isFinite(rightOffset) ? rightOffset : 0;
  // The slot edge the plot's right side lies on, in bars from the first.
  const edge = Math.max(snapped(length + reserved - offset), 0);
  const first = snapped(edge - slots);
  const start = Math.min(Math.max(Math.floor(first), 0), length);
  const end = Math.max(Math.min(Math.ceil(edge), length), start);
  return { start, end, lead: start - first, slots };
}

// MARK: Panes

/** Height of a collapsed pane: its title strip. */
export const COLLAPSED_PANE_HEIGHT = 24;
/** The share of the chart the expanded script panes share. */
export const PANE_SHARE = 0.3;
/** The least the main chart keeps while panes share the rest. */
const MIN_MAIN_HEIGHT = 90;
/** The smallest a maximized pane is worth drawing. */
const MIN_MAXIMIZED_HEIGHT = 60;

/** What the layout needs to know of one script pane (`PaneSpec`). */
export interface PaneSpec<Id> {
  readonly id: Id;
  readonly collapsed: boolean;
}

/** The vertical split of a chart into its main area (plot and time axis) and its script panes. */
export interface PaneHeights {
  readonly main: number;
  /** One height per pane, in order. */
  readonly panes: readonly number[];
  /** The main area is only its time axis: a pane is maximized. */
  readonly mainCollapsed: boolean;
}

/**
 * Splits `total` points of height (`split_panes`). Expanded panes share `PANE_SHARE` of it, a
 * collapsed pane is its title strip, and a maximized pane (`maximized`, when it is one of `panes`)
 * takes everything but the strips and the `timeAxis`. A chart too short for any of that keeps the
 * plain split.
 */
export function splitPanes<Id>(
  total: number,
  panes: readonly PaneSpec<Id>[],
  maximized: Id | null,
  timeAxis: number,
): PaneHeights {
  const height = Number.isFinite(total) ? Math.max(total, 0) : 0;
  if (panes.length === 0) {
    return { main: height, panes: [], mainCollapsed: false };
  }
  if (maximized !== null && panes.some((pane) => pane.id === maximized)) {
    const strips = (panes.length - 1) * COLLAPSED_PANE_HEIGHT;
    const room = height - timeAxis - strips;
    if (room >= MIN_MAXIMIZED_HEIGHT) {
      return {
        main: timeAxis,
        panes: panes.map((pane) =>
          pane.id === maximized ? roundHalfAway(room) : COLLAPSED_PANE_HEIGHT,
        ),
        mainCollapsed: true,
      };
    }
  }
  const expanded = panes.filter((pane) => !pane.collapsed).length;
  const strips = (panes.length - expanded) * COLLAPSED_PANE_HEIGHT;
  // The main chart keeps its minimum: the panes give way, down to nothing but their strips.
  const allowed = Math.max(height - Math.min(MIN_MAIN_HEIGHT, height * 0.6) - strips, 0);
  const shared = expanded === 0 ? 0 : Math.min(roundHalfAway(height * PANE_SHARE), allowed);
  const each = expanded === 0 ? 0 : roundHalfAway(shared / expanded);
  const heights = panes.map((pane) => (pane.collapsed ? COLLAPSED_PANE_HEIGHT : each));
  // Rounding leaves the last expanded pane the remainder, so the split fills the area exactly.
  const last = panes.findLastIndex((pane) => !pane.collapsed);
  if (last >= 0) {
    const used = heights.reduce((sum, value, index) => (index === last ? sum : sum + value), 0);
    heights[last] = Math.max(shared + strips - used, 0);
  }
  const main = Math.max(height - heights.reduce((sum, value) => sum + value, 0), 0);
  return { main, panes: heights, mainCollapsed: false };
}
