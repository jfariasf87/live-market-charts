// Ported from DegenView src/model/cursor/demo.rs,
// src/ui/chart/card/{values_tooltip_tests,canvas_tests,navigation_tests,overlay_tests}.rs
// (GPL-3.0-only).
import { isAutoscale } from '@md/core/chart/viewport';
import { BAR_STRIDE } from '@md/protocol/base';
import type { Anchor, DrawingId } from '@md/protocol/drawing';
import {
  type CompareOverlay,
  DEFAULT_VISIBLE_BARS,
  type PineInstanceId,
} from '@md/protocol/layout';
import { DISPLAY } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import {
  barAt,
  barCount,
  CHART_TEXT_EN,
  type CursorMode,
  type DisplayOp,
  type DisplayValue,
  fixedAdvanceMetrics,
  LAYERS,
  type OverlaySeries,
  type PineOutputView,
  type PinePlacement,
  RecordingContext,
  type Rect,
  ZOOM_IN,
} from '../api/index.ts';
import type { ChartEngine } from '../engine/engine.ts';
import {
  type Drawn,
  type DrawnRect,
  type DrawnText,
  gather,
  HOUR,
  PALETTE,
  paintAll,
  SIZE,
  series,
} from '../engine/testing.ts';
import { FakePort, type Point, plus, Rig, type RigOptions } from '../interaction/testing.ts';
import { packedCss, withOpacity } from '../theme/index.ts';
import { FADE_MS, HOLD_MS, MAX_MARKS, MAX_POINTS, type Mark, Marks } from './demo.ts';
import {
  attachCrosshair,
  DEMO_DOT_RADIUS,
  DEMO_ORANGE,
  DEMO_STROKE_WIDTH,
  DOT_RADIUS,
  TAG_FILL,
} from './index.ts';
import { READOUT_BOX_OPACITY, READOUT_PAD } from './readout.ts';
import { TOOLTIP_BOX_OPACITY, valuesRows } from './values-tooltip.ts';

type PinePlotItem = PineOutputView['plots'][number];
type PineCandleItem = PineOutputView['candles'][number];

// MARK: Helpers

interface DrawnCircle {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly fill: DisplayValue | null;
  readonly stroke: DisplayValue | null;
}

/** Every circle (`arc` then `fill` and/or `stroke`) a display list painted, with its inks. */
function gatherCircles(list: readonly DisplayOp[]): DrawnCircle[] {
  const circles: DrawnCircle[] = [];
  let fillStyle: DisplayValue = '#000000';
  let strokeStyle: DisplayValue = '#000000';
  const saved: { fillStyle: DisplayValue; strokeStyle: DisplayValue }[] = [];
  let arc: { x: number; y: number; radius: number } | null = null;
  let pending: DrawnCircle | null = null;
  const flush = (): void => {
    if (pending !== null) circles.push(pending);
    pending = null;
  };
  for (const entry of list) {
    if (entry.op === 'set') {
      if (entry.prop === 'fillStyle') fillStyle = entry.value;
      if (entry.prop === 'strokeStyle') strokeStyle = entry.value;
      continue;
    }
    switch (entry.op) {
      case 'save':
        saved.push({ fillStyle, strokeStyle });
        break;
      case 'restore': {
        const top = saved.pop();
        if (top !== undefined) ({ fillStyle, strokeStyle } = top);
        break;
      }
      case 'beginPath':
        flush();
        arc = null;
        break;
      case 'arc': {
        const [x = 0, y = 0, radius = 0] = entry.args.map(Number);
        arc = { x, y, radius };
        break;
      }
      case 'fill':
      case 'stroke': {
        // A circle filled then stroked (or the other way) is one circle with both inks.
        const prior = pending as DrawnCircle | null;
        if (arc === null) break;
        pending =
          entry.op === 'fill'
            ? { ...arc, fill: fillStyle, stroke: prior?.stroke ?? null }
            : { ...arc, fill: prior?.fill ?? null, stroke: strokeStyle };
        break;
      }
      default:
        break;
    }
  }
  flush();
  return circles;
}

/** How many points each of Demonstration's strokes has, as painted (`navigation_tests::strokes`). */
function demoStrokes(list: readonly DisplayOp[]): number[] {
  const strokes: number[] = [];
  let strokeStyle: DisplayValue = '#000000';
  let lineWidth = 1;
  const saved: { strokeStyle: DisplayValue; lineWidth: number }[] = [];
  let points = 0;
  for (const entry of list) {
    if (entry.op === 'set') {
      if (entry.prop === 'strokeStyle') strokeStyle = entry.value;
      if (entry.prop === 'lineWidth') lineWidth = Number(entry.value);
      continue;
    }
    switch (entry.op) {
      case 'save':
        saved.push({ strokeStyle, lineWidth });
        break;
      case 'restore': {
        const top = saved.pop();
        if (top !== undefined) ({ strokeStyle, lineWidth } = top);
        break;
      }
      case 'beginPath':
        points = 0;
        break;
      case 'moveTo':
      case 'lineTo':
        points += 1;
        break;
      case 'stroke':
        if (strokeStyle === DEMO_ORANGE && lineWidth === DEMO_STROKE_WIDTH) strokes.push(points);
        break;
      default:
        break;
    }
  }
  return strokes;
}

/** Where a text lies, from its anchor, alignment, baseline and the fixed advance it was measured in. */
function textRect(text: DrawnText): Rect {
  const metrics = fixedAdvanceMetrics(text.text, text.font);
  const height = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
  const x =
    text.align === 'center'
      ? text.x - metrics.width / 2
      : text.align === 'right' || text.align === 'end'
        ? text.x - metrics.width
        : text.x;
  const y =
    text.baseline === 'top'
      ? text.y
      : text.baseline === 'middle'
        ? text.y - height / 2
        : text.y - metrics.fontBoundingBoxAscent;
  return { x, y, width: metrics.width, height };
}

function expand(rect: Rect, by: number): Rect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + 2 * by,
    height: rect.height + 2 * by,
  };
}

function containsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

function containsPoint(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

const PLACEMENT: PinePlacement = {
  name: 'Script',
  visible: true,
  visualOrder: 'script',
  paneCollapsed: false,
  order: 0,
};

function pineOutput(
  overlay: boolean,
  bars: number,
  plots: readonly PinePlotItem[] = [],
  candles: readonly PineCandleItem[] = [],
): PineOutputView {
  return {
    revision: 1,
    overlay,
    barCount: bars,
    behindChart: false,
    plots,
    hlines: [],
    markers: [],
    arrows: [],
    backgrounds: [],
    barColors: [],
    fills: [],
    candles,
    lines: [],
    labels: [],
    boxes: [],
    linefills: [],
    polylines: [],
    tables: [],
    strategy: null,
  };
}

function plotOf(id: number, title: string, values: Float64Array): PinePlotItem {
  return {
    id,
    title,
    style: 'line',
    color: 0x2962ffff,
    lineWidth: 1,
    histBase: null,
    display: DISPLAY.all,
    forceOverlay: false,
    values,
    colors: new Float64Array(values.length).fill(0x2962ffff),
  };
}

/** `f` of each of `bars`' candles: a script's `plot(f(bar))`. */
function perBar(bars: Float64Array, f: (open: number, close: number) => number): Float64Array {
  const out = new Float64Array(barCount(bars));
  for (let index = 0; index < out.length; index += 1) {
    const candle = barAt(bars, index);
    out[index] = candle === null ? Number.NaN : f(candle.open, candle.close);
  }
  return out;
}

/** Adds a script to `rig`'s chart: on the chart (`overlay`) or in a pane of its own. */
function addScript(
  rig: Rig,
  id: string,
  overlay: boolean,
  plots: readonly PinePlotItem[],
  candles: readonly PineCandleItem[] = [],
  order = 0,
): void {
  const bars = barCount(rig.frame().bars);
  rig.engine.setPine(id as PineInstanceId, pineOutput(overlay, bars, plots, candles), {
    ...PLACEMENT,
    name: id,
    order,
  });
}

/**
 * A chart that takes pointer events, with the crosshair on it: Binance BTCUSDT 1h over `bars`
 * (DegenView's canvas `Harness` draws `series(300)`; its navigation `Rig` draws 400).
 */
function makeRig(options: RigOptions = {}): Rig {
  const rig = new Rig(options);
  rig.engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
  rig.engine.setBars(options.bars ?? series(400));
  attachCrosshair(rig.engine, rig.interaction, { now: () => rig.now });
  rig.paint();
  return rig;
}

/** DegenView's canvas `Harness`: 300 hourly bars on its 760 × 520 window. */
function harness(): Rig {
  return makeRig({ bars: series(300) });
}

/** The pointer on the plot at `fraction` of its width and at `price` (`CrosshairInfo`). */
function hoverAt(rig: Rig, fraction: number, price: number): Point {
  const { plot, projection } = rig.frame();
  const at = { x: plot.x + plot.width * fraction, y: projection.y(price) };
  rig.send('move', at);
  return at;
}

/**
 * The pointer at `fraction` of the plot's width, halfway down it (`overlay_tests::crosshair_at`,
 * whose price only sets the horizontal line).
 */
function hoverAcross(rig: Rig, fraction: number): void {
  const { plot } = rig.frame();
  rig.send('move', { x: plot.x + plot.width * fraction, y: plot.y + plot.height / 2 });
}

function crosshairLayer(engine: ChartEngine) {
  const layer = engine.layers.layersOf('overlay').find((entry) => entry.id === 'crosshair');
  if (layer === undefined) throw new Error('no crosshair layer');
  return layer;
}

function isCrosshairAnimating(engine: ChartEngine): boolean {
  return crosshairLayer(engine).animating?.(engine.frame()) === true;
}

function painted(engine: ChartEngine): {
  readonly scene: Drawn;
  readonly overlay: Drawn;
  readonly all: Drawn;
  readonly circles: DrawnCircle[];
  readonly strokes: number[];
} {
  const { scene, overlay } = paintAll(engine);
  const sceneOps = scene.displayList();
  const overlayOps = overlay.displayList();
  return {
    scene: gather(sceneOps),
    overlay: gather(overlayOps),
    all: gather([...sceneOps, ...overlayOps]),
    circles: gatherCircles(overlayOps),
    strokes: demoStrokes(overlayOps),
  };
}

const demoDots = (circles: readonly DrawnCircle[]): DrawnCircle[] =>
  circles.filter((circle) => circle.radius === DEMO_DOT_RADIUS && circle.fill === DEMO_ORANGE);

// MARK: demo.rs

describe('demonstration marks (demo.rs)', () => {
  // DegenView's clock is in seconds and its anchors carry `time_ms`; ours is in milliseconds.
  const at = (time: number): Anchor => ({ time, price: 100 });
  const strokeLen = (marks: Marks): number => {
    const shape = marks.marks()[0]?.shape;
    if (shape === undefined) throw new Error('no mark');
    return shape.kind === 'stroke' ? shape.points.length : 1;
  };

  it('a_stroke_is_whole_while_drawn_and_fades_from_when_it_ends', () => {
    const marks = new Marks();
    marks.begin(at(0), 10_000);
    marks.extend(at(1));
    marks.extend(at(2));
    expect(marks.isDrawing()).toBe(true);
    const live = marks.marks()[0] as Mark;
    expect(Marks.alpha(live, 500_000), 'held while the button is down').toBe(1);
    marks.end(20_000);
    expect(marks.isDrawing()).toBe(false);
    expect(Marks.alpha(live, 20_000 + HOLD_MS)).toBe(1);
    const half = Marks.alpha(live, 20_000 + HOLD_MS + FADE_MS / 2);
    expect(Math.abs(half - 0.5)).toBeLessThan(1e-6);
    expect(Marks.alpha(live, 20_000 + HOLD_MS + FADE_MS)).toBe(0);
  });

  it('faded_marks_are_dropped_and_the_rest_kept', () => {
    const marks = new Marks();
    marks.dot(at(0), 0);
    marks.dot(at(1), 2_000);
    marks.prune(HOLD_MS + FADE_MS - 100);
    expect(marks.marks().length).toBe(2);
    marks.prune(HOLD_MS + FADE_MS);
    expect(marks.marks().length, 'the first is gone').toBe(1);
    marks.prune(2_000 + HOLD_MS + FADE_MS);
    expect(marks.isEmpty()).toBe(true);
  });

  it('a_stroke_still_being_drawn_is_never_pruned', () => {
    const marks = new Marks();
    marks.begin(at(0), 0);
    marks.prune(1.0e9);
    expect(marks.marks().length).toBe(1);
  });

  it('a_new_stroke_finishes_one_left_open', () => {
    const marks = new Marks();
    marks.begin(at(0), 1_000);
    marks.begin(at(5), 2_000);
    expect(marks.marks().length).toBe(2);
    expect(marks.marks()[0]?.ended).toBe(2_000);
    expect(marks.isDrawing()).toBe(true);
  });

  it('extending_ignores_repeats_a_finished_stroke_and_the_point_cap', () => {
    const marks = new Marks();
    marks.extend(at(1));
    expect(marks.isEmpty(), 'nothing is being drawn').toBe(true);
    marks.begin(at(0), 0);
    marks.extend(at(0));
    expect(strokeLen(marks), 'the same point twice adds nothing').toBe(1);
    for (let time = 1; time < MAX_POINTS + 10; time += 1) marks.extend(at(time));
    expect(strokeLen(marks)).toBe(MAX_POINTS);
    marks.end(1_000);
    marks.extend(at(-5));
    expect(strokeLen(marks), 'a finished stroke is closed').toBe(MAX_POINTS);
  });

  it('the_oldest_marks_go_first_past_the_cap', () => {
    const marks = new Marks();
    for (let time = 0; time < MAX_MARKS + 5; time += 1) marks.dot(at(time), 0);
    expect(marks.marks().length).toBe(MAX_MARKS);
    expect(marks.marks()[0]?.shape).toEqual({ kind: 'dot', at: at(5) });
  });

  it('the_next_repaint_is_now_while_drawing_and_after_the_hold_when_idle', () => {
    const marks = new Marks();
    expect(marks.nextChange(0)).toBeNull();
    marks.dot(at(0), 10_000);
    const wait = marks.nextChange(10_500);
    expect(wait, 'a mark is on screen').not.toBeNull();
    expect(Math.abs((wait ?? 0) - (HOLD_MS - 500))).toBeLessThan(1e-9);
    expect(marks.nextChange(10_000 + HOLD_MS + 200), 'fading').toBe(0);
    marks.begin(at(1), 11_000);
    expect(marks.nextChange(11_000)).toBe(0);
  });
});

// MARK: values_tooltip_tests.rs

/** DegenView's `LONG`: a hold safely past the tooltip's 0.5 s. */
const LONG = 600;

interface DrawnTooltip {
  readonly rect: DrawnRect;
  readonly texts: string[];
  readonly positioned: DrawnText[];
}

/** The tooltip as painted: its box, and the texts inside it. `null` when there is none. */
function tooltip(rig: Rig): DrawnTooltip | null {
  const { overlay } = painted(rig.engine);
  const fill = withOpacity(rig.frame().theme.palette.surface, TOOLTIP_BOX_OPACITY);
  const boxes = overlay.rects.filter((rect) => rect.fill === fill);
  expect(boxes.length, 'one tooltip at most').toBeLessThanOrEqual(1);
  const box = boxes[0];
  if (box === undefined) return null;
  const positioned = overlay.texts
    .filter((text) => containsPoint(expand(box, 1), text.x, text.y))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  return { rect: box, texts: positioned.map((entry) => entry.text), positioned };
}

/** Every text the chart painted. */
function texts(rig: Rig): string[] {
  return painted(rig.engine).all.texts.map((text) => text.text);
}

/** DegenView's `plot_point`. */
const PLOT_POINT: Point = { x: SIZE.cssWidth * 0.5, y: SIZE.cssHeight * 0.4 };

/** A chart with the pointer on its plot, the button not yet down (`hovering`). */
function hovering(): Rig {
  const rig = harness();
  rig.send('move', PLOT_POINT);
  return rig;
}

/** Holds the button down without moving for `ms` (`wait`). */
function wait(rig: Rig, ms: number): void {
  rig.advance(ms);
}

function holding(rig: Rig): boolean {
  return rig.frame().pointer?.holding === true;
}

/**
 * The tooltip's texts with where they were drawn, the plot, and the tooltip's boxes, for a chart
 * with `plots` script plots under the pointer and two panes below the price chart (`crowded`).
 */
function crowded(
  plots: number,
  title: string,
): { texts: DrawnText[]; plot: Rect; boxes: DrawnRect[] } {
  const rig = hovering();
  const bars = rig.frame().bars;
  const crowd = Array.from({ length: plots }, (_, index) =>
    plotOf(
      index,
      `${title}${index}`,
      perBar(bars, (_open, close) => close + index),
    ),
  );
  addScript(rig, 'crowd', true, crowd);
  addScript(
    rig,
    'one',
    false,
    [
      plotOf(
        0,
        'One line',
        perBar(bars, (_open, close) => close),
      ),
    ],
    [],
    1,
  );
  addScript(
    rig,
    'two',
    false,
    [
      plotOf(
        0,
        'Two line',
        perBar(bars, (open) => open),
      ),
    ],
    [],
    2,
  );
  rig.press(PLOT_POINT);
  wait(rig, LONG);
  const drawn = painted(rig.engine);
  const fill = withOpacity(rig.frame().theme.palette.surface, TOOLTIP_BOX_OPACITY);
  return {
    texts: drawn.all.texts,
    plot: rig.frame().plot,
    boxes: drawn.overlay.rects.filter((rect) => rect.fill === fill),
  };
}

describe('values tooltip on long press (values_tooltip_tests.rs)', () => {
  it('holding_still_shows_the_tooltip_and_letting_go_drops_it', () => {
    const rig = hovering();
    rig.press(PLOT_POINT);
    wait(rig, 200);
    expect(tooltip(rig), 'not yet').toBeNull();
    wait(rig, LONG);
    expect(tooltip(rig)).not.toBeNull();
    expect(holding(rig), 'the press is the tooltip’s').toBe(true);
    // Ours: the tooltip follows the pointer, and the chart does not pan under it.
    const before = tooltip(rig)?.rect.x ?? 0;
    rig.send('move', plus(PLOT_POINT, 40, 0));
    expect(tooltip(rig)?.rect.x ?? 0).toBeGreaterThan(before);
    expect(rig.offset()).toBe(0);
    rig.release(plus(PLOT_POINT, 40, 0));
    expect(tooltip(rig)).toBeNull();
    expect(holding(rig)).toBe(false);
  });

  it('a_press_that_moves_is_a_drag_and_never_the_tooltip', () => {
    const rig = hovering();
    rig.press(PLOT_POINT);
    rig.send('move', plus(PLOT_POINT, 40, 0));
    wait(rig, LONG * 3);
    expect(tooltip(rig)).toBeNull();
    rig.release(plus(PLOT_POINT, 40, 0));
    expect(tooltip(rig)).toBeNull();
  });

  it('a_small_tremor_is_still_a_still_hand', () => {
    const rig = hovering();
    rig.press(PLOT_POINT);
    rig.send('move', plus(PLOT_POINT, 3, 2));
    wait(rig, LONG);
    expect(tooltip(rig)).not.toBeNull();
  });

  it('with_the_option_off_nothing_shows', () => {
    const rig = hovering();
    rig.engine.setDrawingPrefs({ ...rig.frame().drawings.prefs, valuesTooltip: false });
    rig.press(PLOT_POINT);
    wait(rig, LONG * 2);
    expect(holding(rig), 'never even waits').toBe(false);
    expect(tooltip(rig)).toBeNull();
  });

  it('the_modes_that_use_the_press_never_show_it', () => {
    for (const mode of ['demonstration', 'eraser'] satisfies CursorMode[]) {
      const rig = hovering();
      rig.engine.setCursor(mode);
      rig.press(PLOT_POINT);
      wait(rig, LONG * 2);
      expect(tooltip(rig), mode).toBeNull();
    }
    for (const mode of ['cross', 'dot', 'arrow'] satisfies CursorMode[]) {
      const rig = hovering();
      rig.engine.setCursor(mode);
      rig.press(PLOT_POINT);
      wait(rig, LONG);
      expect(tooltip(rig), mode).not.toBeNull();
    }
  });

  it('a_press_that_starts_off_the_plot_or_on_a_drawing_is_not_ours', () => {
    // Off the plot: on the price axis.
    const rig = hovering();
    const axis = { x: SIZE.cssWidth - 20, y: SIZE.cssHeight * 0.4 };
    rig.send('move', axis);
    rig.press(axis);
    wait(rig, LONG * 2);
    expect(tooltip(rig), 'the axis').toBeNull();
    rig.release(axis);

    // On a drawing: one over the whole plot, which the drawing layer claims.
    const port = new FakePort();
    port.claims = () => 'covering' as DrawingId;
    const covered = makeRig({ port, bars: series(300) });
    covered.send('move', PLOT_POINT);
    covered.press(PLOT_POINT);
    wait(covered, LONG * 2);
    expect(tooltip(covered), 'a drawing’s press is the drawing’s').toBeNull();
  });

  it('the_tooltip_names_the_bar_with_the_values_the_frame_holds', () => {
    // DegenView's built-in EMA, Bollinger Bands and RSI are scripts here: an overlay script's
    // plots on the chart and a pane script's plot.
    const rig = hovering();
    const bars = rig.frame().bars;
    addScript(rig, 'bands', true, [
      plotOf(
        0,
        'EMA 9',
        perBar(bars, (_open, close) => close + 1),
      ),
      plotOf(
        1,
        'BB upper',
        perBar(bars, (_open, close) => close + 5),
      ),
      plotOf(
        2,
        'BB basis',
        perBar(bars, (_open, close) => close + 2),
      ),
      plotOf(
        3,
        'BB lower',
        perBar(bars, (_open, close) => close - 3),
      ),
    ]);
    addScript(
      rig,
      'rsi',
      false,
      [
        plotOf(
          0,
          'RSI',
          perBar(bars, () => 55),
        ),
      ],
      [],
      1,
    );
    const quiet = texts(rig);
    expect(quiet.includes('Chg'), 'no tooltip before the hold').toBe(false);
    rig.press(PLOT_POINT);
    wait(rig, LONG);
    const shown = texts(rig);
    for (const label of ['O', 'H', 'L', 'C', 'Vol', 'Chg', 'RSI', 'BB upper', 'BB basis']) {
      expect(shown, `${label} is listed`).toContain(label);
    }
    expect(shown).toContain('BB lower');
    expect(shown.some((text) => text.startsWith('EMA '))).toBe(true);

    // Ours: the values are the frame's, as `valuesRows` builds them for that bar.
    const frame = rig.frame();
    const barIndex = Math.round(frame.projection.indexAt(PLOT_POINT.x));
    const candle = barAt(frame.bars, barIndex);
    if (candle === null) throw new Error('no bar under the pointer');
    const previous = barAt(frame.bars, barIndex - 1)?.close ?? null;
    for (const [, value] of valuesRows(frame, barIndex, candle, previous).rows) {
      expect(tooltip(rig)?.texts.join(''), value).toContain(value);
    }
    rig.release(PLOT_POINT);
    expect(texts(rig).includes('Chg'), 'gone with the button').toBe(false);
  });

  it('the_tooltip_stays_inside_the_chart_wherever_the_pointer_is', () => {
    const chart: Rect = { x: 0, y: 0, width: SIZE.cssWidth, height: SIZE.cssHeight };
    for (const at of [
      { x: SIZE.cssWidth * 0.5, y: SIZE.cssHeight * 0.4 },
      { x: SIZE.cssWidth - 90, y: SIZE.cssHeight - 90 },
      { x: 40, y: 120 },
    ]) {
      const rig = harness();
      // DegenView's crosshair stays at the middle of the plot while its pointer goes to each
      // spot; ours is the pointer's, so no right margin leaves the bars under every spot.
      rig.engine.setCanvas({ margins: { right: 0 } });
      const bars = rig.frame().bars;
      addScript(rig, 'ema', true, [
        plotOf(
          0,
          'EMA 9',
          perBar(bars, (_o, close) => close + 1),
        ),
      ]);
      rig.send('move', at);
      rig.press(at);
      wait(rig, LONG);
      const shown = painted(rig.engine).all.texts;
      for (const text of shown) {
        if (text.text === 'Chg') {
          expect(containsPoint(chart, text.x, text.y), `Chg at ${text.x},${text.y}`).toBe(true);
        }
      }
      expect(
        shown.some((text) => text.text === 'Chg'),
        `${at.x},${at.y}`,
      ).toBe(true);
      // Ours: the whole box stays in the plot under the header.
      const box = tooltip(rig)?.rect;
      expect(box !== undefined && containsRect(expand(rig.frame().plot, 0.5), box)).toBe(true);
    }
  });

  it('scripts_plots_on_the_chart_and_in_their_panes_are_listed', () => {
    const rig = hovering();
    const bars = rig.frame().bars;
    addScript(rig, 'overlay', true, [
      plotOf(
        0,
        'Close line',
        perBar(bars, (_open, close) => close),
      ),
    ]);
    addScript(
      rig,
      'pane',
      false,
      [
        plotOf(
          0,
          'Open pane',
          perBar(bars, (open) => open),
        ),
      ],
      [],
      1,
    );
    // Ours: a plot kept out of the data window (`display` without it) is not listed.
    addScript(
      rig,
      'quiet',
      true,
      [
        {
          ...plotOf(
            0,
            'Pane only',
            perBar(bars, () => 1),
          ),
          display: DISPLAY.pane,
        },
      ],
      [],
      2,
    );
    rig.press(PLOT_POINT);
    wait(rig, LONG);
    const shown = texts(rig);
    for (const name of ['Close line', 'Open pane']) expect(shown, name).toContain(name);
    expect(shown).not.toContain('Pane only');
  });

  it('a_tooltip_with_more_rows_than_the_plot_holds_stops_above_the_next_pane_and_counts_the_rest', () => {
    const { texts: drawn, plot, boxes } = crowded(24, 'Plot ');
    for (const box of boxes) {
      expect(containsRect(expand(plot, 0.5), box), 'the box is inside the plot').toBe(true);
    }
    const rows = drawn.filter((text) => text.text === 'Chg' || text.text.startsWith('Plot '));
    expect(rows.length, 'the tooltip is there').toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.y >= plot.y && row.y + 11 <= plot.y + plot.height + 0.5, row.text).toBe(true);
    }
    const more = drawn
      .map((text) => /^\+(\d+) more$/.exec(text.text)?.[1])
      .find((count) => count !== undefined);
    expect(more, 'the rows that did not fit are counted').toBeDefined();
    const shownPlots = rows.filter((row) => row.text.startsWith('Plot ')).length;
    expect(shownPlots, 'not every plot fits').toBeLessThan(24);
    expect(Number(more)).toBeGreaterThanOrEqual(24 - shownPlots);
  });

  it('a_tooltip_that_fits_has_no_counter_and_a_long_name_is_cut_to_the_plot', () => {
    const fits = crowded(1, 'Plot ');
    expect(
      fits.texts.some((text) => text.text.endsWith(' more')),
      'nothing was left out',
    ).toBe(false);
    const long =
      'a very long name of a script plot that goes on and on and on and on and on and on and on and on and on and on and on and on and on and on and on and on and on ';
    const { texts: drawn, plot, boxes } = crowded(2, long);
    expect(
      drawn.some((text) => text.text.startsWith('a very long')),
      'the plots are listed',
    ).toBe(true);
    expect(boxes.length, 'the tooltip is drawn').toBeGreaterThan(0);
    for (const box of boxes) {
      expect(containsRect(expand(plot, 0.5), box), 'a long name widened the box').toBe(true);
    }
  });

  it('long_values_wrap_inside_a_narrow_chart_and_stay_inside_the_box', () => {
    const rig = harness();
    rig.engine.resize({ cssWidth: 360, cssHeight: 520, dpr: 1 });
    rig.paint();
    const at = { x: 360 * 0.5, y: 520 * 0.4 };
    rig.send('move', at);
    // Eleven-digit prices to eight places: a four-price candle row is far wider than the chart.
    const bars = rig.frame().bars;
    const big = (f: (close: number) => number) => perBar(bars, (_open, close) => f(close));
    const candle: PineCandleItem = {
      id: 0,
      title: 'Candle',
      barStyle: false,
      opens: big((close) => close * 1e9),
      highs: big((close) => close * 1e9 + 1e8),
      lows: big((close) => close * 1e9 - 1e8),
      closes: big((close) => close * 1e9 + 12345678.12345678),
      colors: big(() => 0x2962ffff),
      wickColors: big(() => 0x2962ffff),
      borderColors: big(() => 0x2962ffff),
      editable: true,
      display: DISPLAY.all,
      forceOverlay: false,
    };
    addScript(
      rig,
      'wide',
      true,
      [
        plotOf(
          1,
          'Big',
          big((close) => close * 1e9 + 0.12345678),
        ),
      ],
      [candle],
    );
    rig.press(at);
    wait(rig, LONG);
    const drawn = painted(rig.engine);
    const { plot } = rig.frame();
    const fill = withOpacity(rig.frame().theme.palette.surface, TOOLTIP_BOX_OPACITY);
    const boxes = drawn.overlay.rects.filter((rect) => rect.fill === fill);
    expect(boxes.length, 'the tooltip is drawn').toBe(1);
    const box = boxes[0] as DrawnRect;
    expect(containsRect(expand(plot, 0.5), box), 'the box is inside the plot').toBe(true);
    // Everything the tooltip wrote lies inside its box: a long value neither runs off the box
    // nor lands on its name.
    const rows = drawn.all.texts
      .map((text) => ({ text: text.text, rect: textRect(text) }))
      .filter(
        ({ rect }) =>
          rect.y >= box.y - 0.5 && rect.y <= box.y + box.height && rect.x < plot.x + plot.width,
      );
    expect(rows.length, 'rows were drawn').toBeGreaterThan(8);
    for (const { text, rect } of rows) {
      expect(containsRect(expand(box, 0.5), rect), `${text} is outside the box`).toBe(true);
    }
  });
});

// MARK: canvas_tests.rs

/** DegenView's custom crosshair colour, `[255, 128, 0, 200]`. */
const ORANGE_LINE = 0xff8000c8;

function segmentsIn(drawn: Drawn, color: DisplayValue) {
  return drawn.segments.filter((segment) => segment.color === color);
}

const isVertical = (segment: Drawn['segments'][number]): boolean =>
  segment.from[0] === segment.to[0];

/**
 * A chart drawn with another chart's crosshair at `time` (`crosshair_time_on`): the time its
 * vertical line lies at, `null` when it draws none.
 */
function crosshairTimeOn(rig: Rig, time: number | null): number | null {
  rig.engine.setCanvas({ crosshair: { color: ORANGE_LINE, dash: 'solid' } });
  rig.engine.showLinkedCrosshair(time);
  const columns = segmentsIn(painted(rig.engine).all, packedCss(ORANGE_LINE)).filter(isVertical);
  expect(columns.length, 'one column at most').toBeLessThanOrEqual(1);
  const column = columns[0];
  if (column === undefined) return null;
  const { projection } = rig.frame();
  return projection.timeAt(projection.indexAt(column.from[0]));
}

function zoomed(visible: number, rightOffset: number): Rig {
  const rig = harness();
  rig.engine.moveViewport(
    { horizontal: { visible, rightOffset }, vertical: rig.engine.viewport.vertical },
    'api',
  );
  return rig;
}

/** The OHLC box's labels that were drawn (`["O ", "H ", "L ", "C "]`). */
function readoutLabels(drawn: Drawn): number {
  return ['O ', 'H ', 'L ', 'C '].filter((label) =>
    drawn.texts.some((text) => text.text.startsWith(label)),
  ).length;
}

describe('crosshair on the canvas (canvas_tests.rs)', () => {
  it('the_crosshair_takes_its_style_and_stays_above_the_series', () => {
    const rig = harness();
    rig.engine.setCanvas({ crosshair: { color: ORANGE_LINE, width: 3, dash: 'solid' } });
    const at = hoverAt(rig, 0.5, 230);
    const lines = segmentsIn(painted(rig.engine).all, packedCss(ORANGE_LINE));
    expect(lines.length, 'one vertical and one horizontal line').toBe(2);
    expect(lines.every((line) => line.width === 3)).toBe(true);
    // Only another chart's column carries just the vertical line.
    rig.send('leave', at, { button: null });
    rig.engine.showLinkedCrosshair(250 * HOUR);
    expect(segmentsIn(painted(rig.engine).all, packedCss(ORANGE_LINE)).length).toBe(1);
    // Ours: above the series, as the overlay canvas is over the scene.
    expect(LAYERS.crosshair.canvas).toBe('overlay');
  });

  it('charts_of_any_zoom_draw_the_shared_crosshair_at_the_same_time', () => {
    const wanted = 260 * HOUR + HOUR / 4;
    for (const rig of [zoomed(60, 0), zoomed(200, 30), zoomed(120, 45.5)]) {
      const drawn = crosshairTimeOn(rig, wanted);
      expect(drawn, 'a column').not.toBeNull();
      // The line is snapped to a pixel, up to a fifth of a bar at the widest zoom.
      expect(Math.abs((drawn ?? 0) - wanted)).toBeLessThan(HOUR / 5);
    }
  });

  it('a_crosshair_time_off_the_screen_or_unknown_draws_no_column', () => {
    expect(crosshairTimeOn(zoomed(60, 0), 100 * HOUR)).toBeNull();
    expect(crosshairTimeOn(zoomed(60, 0), null)).toBeNull();
  });

  it('a_dashed_crosshair_is_the_default_and_a_style_change_keeps_the_position', () => {
    const rig = harness();
    hoverAt(rig, 0.25, 230);
    const verticals = (): Drawn['segments'] =>
      segmentsIn(painted(rig.engine).all, PALETTE.crosshair).filter(isVertical);
    const dashed = verticals();
    // egui strokes each dash as its own segment (DegenView counts more than 5); a canvas strokes
    // one segment with a dash pattern.
    expect(dashed.length).toBe(1);
    expect(dashed[0]?.dash.length ?? 0, 'dashes').toBeGreaterThan(0);
    rig.engine.setCanvas({ crosshair: { dash: 'solid' } });
    const solid = verticals();
    expect(solid.length, 'a solid line is one segment').toBe(1);
    expect(solid[0]?.dash).toEqual([]);
    expect(
      dashed.every((line) => Math.abs(line.from[0] - (solid[0]?.from[0] ?? 0)) < 0.6),
      'same column either way',
    ).toBe(true);
  });

  it('the_ohlc_readout_hides_without_touching_the_crosshair', () => {
    const rig = harness();
    hoverAt(rig, 0.5, 230);
    const lines = (drawn: Drawn): number => segmentsIn(drawn, PALETTE.crosshair).length;
    const shown = painted(rig.engine).all;
    expect(readoutLabels(shown), 'open, high, low and close are drawn').toBe(4);
    rig.engine.setCanvas({ ohlcReadout: false });
    const hidden = painted(rig.engine).all;
    expect(readoutLabels(hidden), 'the values box is gone').toBe(0);
    expect(lines(hidden), 'the crosshair is unchanged').toBe(lines(shown));
    expect(
      hidden.texts.some((text) => text.text !== ''),
      'the axis tags still draw',
    ).toBe(true);
  });

  it('each_cursor_keeps_only_its_own_parts_of_the_crosshair', () => {
    for (const [mode, lines, tags] of [
      ['cross', true, true],
      ['dot', false, true],
      ['arrow', false, false],
    ] as const) {
      const rig = harness();
      rig.engine.setCursor(mode);
      hoverAt(rig, 0.5, 230);
      const drawn = painted(rig.engine).all;
      const drawnLines = segmentsIn(drawn, PALETTE.crosshair).length;
      const drawnTags = drawn.rects.filter((rect) => rect.fill === TAG_FILL).length;
      expect(drawnLines > 0, `${mode} lines: ${drawnLines}`).toBe(lines);
      expect(drawnTags, `${mode} tags`).toBe(tags ? 2 : 0);
      expect(readoutLabels(drawn), `${mode} still names the bar`).toBe(4);
    }
  });

  it('fills its tags with the palette’s own tag colour where the theme has one', () => {
    const rig = harness();
    rig.engine.setPalette({ ...PALETTE, crosshairTag: '#4d422a' });
    hoverAt(rig, 0.5, 230);
    const drawn = painted(rig.engine).all;
    expect(drawn.rects.filter((rect) => rect.fill === '#4d422a')).toHaveLength(2);
    expect(drawn.rects.filter((rect) => rect.fill === TAG_FILL)).toHaveLength(0);
  });

  it('the_demonstration_marks_are_painted_over_the_chart_and_its_background', () => {
    const rig = harness();
    rig.engine.setCursor('demonstration');
    // A dot at bar 250's close, put by Alt + click (DegenView sets `demo.dot` directly).
    const { projection } = rig.frame();
    const candle = barAt(rig.frame().bars, 250);
    if (candle === null) throw new Error('no bar 250');
    const at = { x: projection.x(250), y: projection.y(candle.close) };
    rig.press(at, { altKey: true });
    rig.release(at, { altKey: true });
    const { scene, circles } = painted(rig.engine);
    expect(demoDots(circles).length, 'the dot is painted').toBe(1);
    // The chart and its background are the scene canvas, under the overlay one.
    expect(scene.rects.length).toBeGreaterThan(0);
    expect(LAYERS.crosshair.canvas).toBe('overlay');
    // Nothing the crosshair paints goes over the mark: its fill is the layer's last paint. (The
    // navigation buttons, K-03's, have the slot after the crosshair's in `LAYERS`.)
    const ctx = new RecordingContext();
    crosshairLayer(rig.engine).paint(ctx, rig.frame());
    const ops = ctx.displayList();
    const paints = ops.filter((entry) =>
      ['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText'].includes(entry.op),
    );
    expect(paints.at(-1)?.op).toBe('fill');
    expect(gatherCircles(ops).at(-1)?.radius).toBe(DEMO_DOT_RADIUS);
    expect(gather(ops).texts.length, 'Demonstration has no readout').toBe(0);
  });

  // Ours: a price-based chart has no time scale to share.
  it('a_price_based_chart_draws_no_shared_column', () => {
    const rig = harness();
    rig.engine.setChartType('renko');
    expect(crosshairTimeOn(rig, 250 * HOUR)).toBeNull();
  });

  it('a_price_based_chart_still_draws_its_own_column_under_the_pointer', () => {
    const rig = harness();
    rig.engine.setChartType('renko');
    rig.engine.setCanvas({ crosshair: { color: ORANGE_LINE, dash: 'solid' } });
    rig.send('move', { x: 320, y: 200 });
    const drawn = painted(rig.engine).overlay;
    expect(segmentsIn(drawn, packedCss(ORANGE_LINE)).length).toBe(2);
    expect(drawn.texts.some((text) => text.text.startsWith('Brick '))).toBe(true);
    expect(drawn.texts.some((text) => text.text.startsWith('Mkt '))).toBe(true);
  });

  it('a pointer move repaints only the overlay canvas, through the crosshair layer itself', () => {
    const rig = harness();
    // Only the crosshair is left on the overlay canvas, so its own `reads` decide.
    for (const layer of rig.engine.layers.layersOf('overlay')) {
      if (layer.id !== 'crosshair') rig.engine.removeLayer(layer.id);
    }
    rig.paint();
    rig.send('move', { x: 300, y: 200 });
    rig.engine.layers.changed([]);
    const contexts = { scene: new RecordingContext(), overlay: new RecordingContext() };
    rig.interaction.pointer({
      phase: 'move',
      x: 340,
      y: 210,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      coarse: false,
      button: null,
      pressed: false,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      modKey: false,
      clickCount: 0,
      time: rig.now,
    });
    expect(rig.engine.paint(contexts)).toEqual(['overlay']);
    const lines = segmentsIn(gather(contexts.overlay.displayList()), PALETTE.crosshair);
    expect(lines.some((line) => isVertical(line) && Math.abs(line.from[0] - 340) <= 1)).toBe(true);
  });

  it('the dot shows only where the system pointer is hidden, never with a grabbing hand', () => {
    const rig = harness();
    rig.engine.setCursor('dot');
    const at = { x: 300, y: 200 };
    rig.send('move', at);
    const dots = (): DrawnCircle[] =>
      painted(rig.engine).circles.filter((circle) => circle.radius === DOT_RADIUS);
    expect(rig.cursor()).toBe('none');
    expect(dots().map(({ x, y }) => [x, y])).toEqual([[at.x, at.y]]);
    expect(dots()[0]?.fill).toBe(PALETTE.text);
    // A pan shows the grabbing hand, and the dot goes meanwhile.
    rig.press(at);
    rig.dragTo(at, plus(at, 80, 0));
    expect(rig.cursor()).not.toBe('none');
    expect(dots()).toEqual([]);
    rig.release(plus(at, 80, 0));
    expect(dots().length).toBe(1);
    // A pane has no dot either, nor does Zoom In's magnifier.
    rig.engine.armTool(ZOOM_IN);
    rig.send('move', at);
    expect(dots()).toEqual([]);
  });

  it('the values tooltip needs the hold, the cursor and the option all at once', () => {
    const rig = hovering();
    rig.press(PLOT_POINT);
    wait(rig, LONG);
    expect(tooltip(rig)).not.toBeNull();
    // The engine's frame says what the painter reads: each of the three alone hides it.
    rig.engine.setDrawingPrefs({ ...rig.frame().drawings.prefs, valuesTooltip: false });
    expect(holding(rig)).toBe(true);
    expect(tooltip(rig)).toBeNull();
    rig.engine.setDrawingPrefs({ ...rig.frame().drawings.prefs, valuesTooltip: true });
    expect(tooltip(rig)).not.toBeNull();
    const pointer = rig.frame().pointer;
    if (pointer === null) throw new Error('no pointer');
    rig.engine.setPointer({ ...pointer, holding: false });
    expect(tooltip(rig)).toBeNull();
  });

  it('detaching takes the layer and the marks off again', () => {
    const rig = new Rig();
    const detach = attachCrosshair(rig.engine, rig.interaction, { now: () => rig.now });
    rig.engine.setCursor('demonstration');
    rig.drag(rig.inPlot(), 90, 40);
    expect(painted(rig.engine).strokes.length).toBe(1);
    detach();
    expect(rig.engine.layers.layersOf('overlay').some((layer) => layer.id === 'crosshair')).toBe(
      false,
    );
    // Attached again, it starts empty and hears nothing for the old one.
    attachCrosshair(rig.engine, rig.interaction, { now: () => rig.now });
    expect(painted(rig.engine).strokes).toEqual([]);
  });
});

// MARK: navigation_tests.rs

/** DegenView's `demonstrating`: the navigation `Rig` under the Demonstration cursor. */
function demonstrating(): Rig {
  const rig = makeRig();
  rig.engine.setCursor('demonstration');
  rig.paint();
  return rig;
}

describe('demonstration cursor (navigation_tests.rs)', () => {
  it('a_drag_under_demonstration_draws_a_stroke_and_never_pans', () => {
    const rig = demonstrating();
    const from = rig.inPlot();
    const to = plus(from, 90, 40);
    rig.press(from);
    rig.dragTo(from, to);
    expect(isCrosshairAnimating(rig.engine), 'held while it is drawn').toBe(true);
    rig.release(to);
    expect(rig.offset(), 'the chart stayed').toBe(0);
    expect(isAutoscale(rig.engine.viewport.vertical)).toBe(true);
    const lengths = painted(rig.engine).strokes;
    expect(lengths.length).toBe(1);
    expect(lengths[0] ?? 0, 'a point for each move').toBeGreaterThanOrEqual(4);
    // Let go with the button: the stroke is finished, so it fades and goes.
    rig.advance(HOLD_MS + FADE_MS + 1_000);
    expect(painted(rig.engine).strokes).toEqual([]);
    expect(rig.cursor(), 'the plain arrow').toBe('default');
  });

  it('another_cursor_or_another_market_drops_the_marks_and_nothing_is_a_drawing', () => {
    const rig = demonstrating();
    const from = rig.inPlot();
    rig.drag(from, 60, 0);
    expect(rig.events('drawingCommands'), 'a mark is never a drawing command').toEqual([]);
    expect(painted(rig.engine).strokes.length).toBe(1);
    rig.engine.setMarket({ market: { source: 'binance', symbol: 'ETHUSDT' }, timeframe: '1h' });
    rig.engine.setBars(series(400));
    expect(painted(rig.engine).strokes, 'another market').toEqual([]);
    rig.drag(from, 60, 0);
    expect(painted(rig.engine).strokes.length).toBe(1);
    rig.engine.setCursor('cross');
    rig.paint();
    rig.engine.setCursor('demonstration');
    expect(painted(rig.engine).strokes, 'another cursor').toEqual([]);
  });

  it('a_range_picker_has_the_drag_to_itself_under_demonstration', () => {
    // v1 has no replay or Pine Logs range pick: Zoom In's rectangle is the range picker here.
    const rig = demonstrating();
    rig.engine.armTool(ZOOM_IN);
    const { window } = rig.frame();
    const first = window.start + 30;
    const from = { x: rig.xOf(first), y: rig.inPlot().y };
    const to = { x: rig.xOf(first + 20), y: rig.inPlot().y + 60 };
    rig.press(from);
    rig.dragTo(from, to);
    expect(painted(rig.engine).strokes, 'no stroke is drawn over the bars being picked').toEqual(
      [],
    );
    expect(isCrosshairAnimating(rig.engine)).toBe(false);
    rig.release(to);
    expect(rig.visible(), 'the picker still gets its range').toBeLessThan(DEFAULT_VISIBLE_BARS);
    expect(painted(rig.engine).strokes).toEqual([]);
  });

  it('a press that starts off the plot or stays within a click leaves no stroke', () => {
    // On the price axis: the axis has the drag (`press.filter(|point| plot.contains(*point))`).
    const rig = demonstrating();
    rig.drag(rig.onPriceAxis(), 0, -60);
    expect(painted(rig.engine).strokes).toEqual([]);
    // A tremor under egui's 6 px click distance is a click, not a stroke.
    rig.drag(rig.inPlot(), 3, 2);
    expect(painted(rig.engine).strokes).toEqual([]);
    expect(isCrosshairAnimating(rig.engine)).toBe(false);
  });

  it('a stroke dragged off the plot stops at its edge', () => {
    const rig = demonstrating();
    const { plot } = rig.frame();
    const from = rig.inPlot();
    rig.drag(from, plot.x + plot.width + 40 - from.x, 0);
    const ends = painted(rig.engine).overlay.segments.filter(
      (segment) => segment.color === DEMO_ORANGE && segment.width === DEMO_STROKE_WIDTH,
    );
    expect(ends.length).toBeGreaterThan(0);
    for (const segment of ends) expect(segment.to[0]).toBeLessThanOrEqual(plot.x + plot.width);
  });

  it('a button let go where the chart did not hear it finishes the stroke', () => {
    const rig = demonstrating();
    const from = rig.inPlot();
    rig.press(from);
    rig.dragTo(from, plus(from, 60, 0));
    // The next move comes with no button down: the stroke ends there and stops growing.
    rig.send('move', plus(from, 90, 20), { pressed: false });
    rig.send('move', plus(from, 120, 40), { pressed: false });
    const points = painted(rig.engine).strokes;
    expect(points.length).toBe(1);
    rig.advance(HOLD_MS + FADE_MS + 100);
    expect(painted(rig.engine).strokes, 'finished, so it faded away').toEqual([]);
  });

  it('a_quick_stroke_reaches_where_the_button_was_let_go', () => {
    const rig = demonstrating();
    const from = rig.inPlot();
    const far = plus(from, 150, 0);
    // The press, one move past the drag threshold, then the release far away.
    rig.press(from);
    rig.send('move', plus(from, 12, 0));
    rig.release(far);
    const ops = painted(rig.engine).overlay.segments.filter(
      (segment) => segment.color === DEMO_ORANGE && segment.width === DEMO_STROKE_WIDTH,
    );
    expect(Math.abs((ops.at(-1)?.to[0] ?? 0) - far.x)).toBeLessThanOrEqual(1);
  });

  it('alt_click_puts_a_dot_and_a_plain_click_leaves_nothing', () => {
    const rig = demonstrating();
    const at = rig.inPlot();
    rig.press(at);
    rig.release(at);
    expect(demoDots(painted(rig.engine).circles), 'a plain click marks nothing').toEqual([]);
    expect(isCrosshairAnimating(rig.engine)).toBe(false);
    rig.press(at, { altKey: true });
    rig.release(at, { altKey: true });
    const dots = demoDots(painted(rig.engine).circles);
    expect(dots.length).toBe(1);
    expect(Math.abs((dots[0]?.x ?? 0) - at.x)).toBeLessThanOrEqual(1);
    expect(isCrosshairAnimating(rig.engine)).toBe(true);
  });

  it('the_marks_fade_away_by_the_clock_not_by_the_frames', () => {
    const rig = demonstrating();
    rig.drag(rig.inPlot(), 60, 0);
    expect(painted(rig.engine).strokes.length).toBe(1);
    // Frames close together change nothing; one a while later finds it gone.
    for (let frame = 0; frame < 30; frame += 1) paintAll(rig.engine);
    expect(painted(rig.engine).strokes.length, 'still held').toBe(1);
    // Ours: half through the fade, half opaque; and the layer animates until it is gone.
    rig.advance(HOLD_MS + FADE_MS / 2);
    const half = painted(rig.engine).overlay.segments.filter(
      (segment) => segment.color === withOpacity(DEMO_ORANGE, 0.5),
    );
    expect(half.length).toBeGreaterThan(0);
    expect(isCrosshairAnimating(rig.engine)).toBe(true);
    rig.advance(FADE_MS / 2 + 1_000);
    expect(painted(rig.engine).overlay.segments.some((s) => s.width === DEMO_STROKE_WIDTH)).toBe(
      false,
    );
    expect(isCrosshairAnimating(rig.engine)).toBe(false);
  });
});

// MARK: overlay_tests.rs

/** An overlay market's candles on the chart's hours (`overlay_tests::market`). */
function market(count: number, value: (n: number) => number, keep = (_n: number) => true) {
  const kept = Array.from({ length: count }, (_, n) => n).filter(keep);
  const block = new Float64Array(kept.length * BAR_STRIDE);
  kept.forEach((n, index) => {
    const close = value(n);
    block.set([n * HOUR, (n + 1) * HOUR - 1, close, close, close, close, 1], index * BAR_STRIDE);
  });
  return block;
}

function compared(symbol: string, color: number, bars: Float64Array | null): OverlaySeries {
  const overlay: CompareOverlay = {
    id: symbol,
    market: { source: 'binance', symbol },
    color,
    visible: true,
    scale: { kind: 'main' },
    dash: 'solid',
    width: 2,
    source: 'close',
    showLabel: true,
  };
  return { overlay, bars };
}

const cardBoxes = (drawn: Drawn): DrawnRect[] =>
  drawn.rects
    .filter((rect) => rect.fill === withOpacity(PALETTE.surface, READOUT_BOX_OPACITY))
    .sort((a, b) => a.y - b.y);

describe('compared markets in the crosshair (overlay_tests.rs)', () => {
  it('the_crosshair_names_every_overlay_and_says_so_where_a_market_has_no_candle', () => {
    const rig = harness();
    rig.engine.setOverlays([
      compared(
        'ETHUSDT',
        0x2962ffff,
        market(300, (n) => 4_000 + n),
      ),
      compared(
        'SOLUSDT',
        0xff9800ff,
        market(
          300,
          (n) => 7 + n,
          (n) => n < 200,
        ),
      ),
    ]);
    // Over the newest bars: ETH has candles there, SOL does not.
    hoverAcross(rig, 0.85);
    const shown = painted(rig.engine).all.texts.map((text) => text.text);
    expect(shown).toContain('ETHUSDT');
    expect(shown).toContain('SOLUSDT');
    expect(shown, 'a bar without a candle says so').toContain('—');
    expect(shown.some((text) => text.startsWith('4,2') || text.startsWith('4,1'))).toBe(true);
    // Ours: a ring on ETH's line at that bar, none on SOL's.
    const rings = painted(rig.engine).circles.filter((circle) => circle.radius === 3.5);
    expect(rings.map((ring) => ring.stroke)).toEqual([packedCss(0x2962ffff)]);
  });

  it('the compared markets keep their card when the OHLC box is hidden', () => {
    for (const hide of ['setting', 'cursor'] as const) {
      const rig = harness();
      rig.engine.setOverlays([
        compared(
          'ETHUSDT',
          0x2962ffff,
          market(300, (n) => 4_000 + n),
        ),
      ]);
      if (hide === 'setting') rig.engine.setCanvas({ ohlcReadout: false });
      else rig.engine.setCursor('demonstration');
      hoverAcross(rig, 0.5);
      const drawn = painted(rig.engine).all;
      expect(readoutLabels(drawn), hide).toBe(0);
      expect(
        drawn.texts.map((text) => text.text),
        hide,
      ).toContain('ETHUSDT');
      const card = cardBoxes(drawn);
      expect(card.length, hide).toBe(1);
      // It takes the OHLC box's place under the header.
      expect(card[0]?.y).toBe(rig.frame().plot.y + rig.frame().topInset);
    }
  });

  it('many_overlays_draw_and_the_readout_counts_the_rows_it_cannot_fit', () => {
    const rig = harness();
    rig.engine.setOverlays(
      Array.from({ length: 60 }, (_, n) =>
        compared(
          `S${n}USDT`,
          0x2962ffff,
          market(300, (i) => 10 + n + i * 0.1),
        ),
      ),
    );
    hoverAcross(rig, 0.5);
    const drawn = painted(rig.engine).overlay;
    const card = cardBoxes(drawn)[1];
    expect(card).toBeDefined();
    const { plot } = rig.frame();
    expect((card?.y ?? 0) + (card?.height ?? 0)).toBeLessThanOrEqual(plot.y + plot.height);
    const more = Number(
      drawn.texts.map((text) => /^\+(\d+) more$/.exec(text.text)?.[1]).find(Boolean) ?? 0,
    );
    const names = drawn.texts.filter((text) => /^S\d+USDT$/.test(text.text)).length;
    expect(more).toBeGreaterThan(0);
    expect(names + more).toBe(60);
  });

  it('the_readout_has_the_same_padding_above_its_first_row_and_below_its_last', () => {
    const rig = harness();
    rig.engine.setOverlays([
      compared(
        'ETHUSDT',
        0x2962ffff,
        market(300, (n) => 4_000 + n),
      ),
      compared(
        'SOLUSDT',
        0xff9800ff,
        market(300, (n) => 150 + n),
      ),
    ]);
    hoverAcross(rig, 0.5);
    const drawn = painted(rig.engine).overlay;
    const card = cardBoxes(drawn)[1] as DrawnRect;
    const centres = ['ETHUSDT', 'SOLUSDT'].map(
      (name) => drawn.texts.find((text) => text.text === name)?.y ?? 0,
    );
    const rowHalf = textRect({ ...(drawn.texts[0] as DrawnText), text: '0' }).height / 2;
    const above = (centres[0] ?? 0) - rowHalf - card.y;
    const below = card.y + card.height - ((centres[1] ?? 0) + rowHalf);
    expect(above).toBeCloseTo(READOUT_PAD.y, 5);
    expect(below).toBeCloseTo(above, 5);
  });

  it('the_card_with_one_market_is_as_tall_as_the_ohlc_box_above_it', () => {
    const rig = harness();
    rig.engine.setOverlays([
      compared(
        'ETHUSDT',
        0x2962ffff,
        market(300, (n) => 4_000 + n),
      ),
    ]);
    hoverAcross(rig, 0.5);
    const boxes = cardBoxes(painted(rig.engine).overlay);
    expect(boxes.length, 'the OHLC box and the card').toBe(2);
    expect(boxes[1]?.height).toBeCloseTo(boxes[0]?.height ?? 0, 5);
  });

  it('the_crosshair_names_a_market_with_nothing_in_view_and_gives_it_a_dash', () => {
    const rig = harness();
    rig.engine.setOverlays([
      compared(
        'ETHUSDT',
        0x2962ffff,
        market(300, (n) => 4_000 + n),
      ),
      compared(
        'OLDUSDT',
        0xff9800ff,
        market(30, (n) => 5 + n),
      ),
    ]);
    hoverAcross(rig, 0.5);
    const shown = painted(rig.engine).all.texts.map((text) => text.text);
    expect(shown).toContain('OLDUSDT');
    expect(shown).toContain('—');
  });
});

// MARK: Rules the ported tests leave open

describe('what each part of the crosshair keeps to', () => {
  it('a cursor change while the tooltip holds puts it away', () => {
    const rig = hovering();
    rig.press(PLOT_POINT);
    wait(rig, LONG);
    expect(tooltip(rig)).not.toBeNull();
    // The press still holds, but the Eraser uses the press: `valuesOnHold` is off.
    rig.engine.setCursor('eraser');
    expect(holding(rig)).toBe(true);
    expect(tooltip(rig)).toBeNull();
  });

  it('the vertical line runs on through a script pane only where the cursor has lines', () => {
    const rig = harness();
    addScript(rig, 'pane', false, [
      plotOf(
        0,
        'Osc',
        perBar(rig.frame().bars, () => 50),
      ),
    ]);
    const pane = rig.frame().panes[0];
    if (pane === undefined) throw new Error('no pane');
    const inPane = (drawn: Drawn): number =>
      segmentsIn(drawn, PALETTE.crosshair).filter(
        (line) =>
          isVertical(line) &&
          line.from[1] === pane.rect.y &&
          line.to[1] === pane.rect.y + pane.rect.height,
      ).length;
    hoverAt(rig, 0.5, 230);
    expect(inPane(painted(rig.engine).all)).toBe(1);
    rig.engine.setCursor('dot');
    expect(inPane(painted(rig.engine).all)).toBe(0);
  });
});

describe('the values of an output that ends before the newest bar (the chart accuracy review R1)', () => {
  it('R1: the tooltip reads each bar where the script ran it', () => {
    const rig = makeRig({ bars: series(3) });
    const plot = plotOf(0, 'Ran', new Float64Array([11, 22]));
    rig.engine.setPine(
      's' as PineInstanceId,
      {
        ...pineOutput(
          true,
          2,
          [plot],
          [
            {
              id: 2,
              title: 'OHLC',
              display: DISPLAY.all,
              barStyle: false,
              editable: true,
              forceOverlay: false,
              opens: new Float64Array([1, 2]),
              highs: new Float64Array([3, 4]),
              lows: new Float64Array([0.5, 1.5]),
              closes: new Float64Array([2, 3]),
              colors: new Float64Array([0xffffffff, 0xffffffff]),
              wickColors: new Float64Array([0xffffffff, 0xffffffff]),
              borderColors: new Float64Array([0xffffffff, 0xffffffff]),
            },
          ],
        ),
        firstBarTime: 0,
      },
      { ...PLACEMENT, name: 's' },
    );
    const frame = rig.frame();
    const rowsAt = (index: number): string[] => {
      const bar = barAt(frame.bars, index);
      if (bar === null) throw new Error(`no bar ${index}`);
      return valuesRows(frame, index, bar, null).rows.map(([name, value]) => `${name} ${value}`);
    };
    const { price } = frame.format;
    const ran = (index: number) =>
      rowsAt(index).filter((row) => row.startsWith('Ran') || row.startsWith('OHLC'));
    expect(ran(1)).toEqual([
      `OHLC ${price(2)} ${price(4)} ${price(1.5)} ${price(3)}`,
      `Ran ${price(22)}`,
    ]);
    expect(ran(0)).toEqual([
      `OHLC ${price(1)} ${price(3)} ${price(0.5)} ${price(2)}`,
      `Ran ${price(11)}`,
    ]);
    // The forming bar did not run.
    expect(ran(2)).toEqual([]);
  });
});

describe('the crosshair in a time zone', () => {
  it('writes the hovered bar’s time in the chart’s zone', () => {
    for (const [zone, hours] of [
      ['UTC', 0],
      ['America/New_York', -5],
      ['Asia/Kolkata', 5.5],
    ] as const) {
      const rig = harness();
      rig.engine.setTimeZone(zone);
      rig.send('move', PLOT_POINT);
      const frame = rig.frame();
      const bar = barAt(frame.bars, Math.round(frame.projection.indexAt(PLOT_POINT.x)));
      if (bar === null) throw new Error('no bar under the pointer');
      const shifted = new Date(bar.openTime + hours * 3_600_000).toISOString();
      const expected = `${shifted.slice(0, 10)} ${shifted.slice(11, 16)}`;
      expect(texts(rig), zone).toContain(expected);
    }
  });
});

describe('custom chart text', () => {
  it('paints readout and values tooltip words from setText without recreating the engine', () => {
    const rig = hovering();
    rig.engine.setText({
      ...CHART_TEXT_EN,
      volume: 'Volumen',
      change: 'Cambio',
      more: (count) => `+${count} más`,
    });
    rig.press(PLOT_POINT);
    wait(rig, LONG);
    const shown = texts(rig);
    expect(shown).toContain('Volumen ');
    expect(shown).toContain('Cambio');
    rig.release(PLOT_POINT);
  });
});
