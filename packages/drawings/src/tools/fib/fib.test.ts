// Ported from DegenView src/ui/drawing/layer/fib_tests.rs and src/model/fib/{mod,style}.rs
// (GPL-3.0-only).
import {
  createProjection,
  fixedAdvanceMetrics,
  type Point,
  priceMap,
  RecordingContext,
  type Rect,
  timeIndex,
} from '@md/chart/api';
import { gather, HOUR, PALETTE } from '@md/chart/testing';
import { packedCss, resolveFrameTheme, withOpacity } from '@md/chart/theme';
import { resolveCanvas } from '@md/core/chart/canvas';
import { formatPrice, PRICE_FORMAT_AUTO } from '@md/core/chart/format';
import { DEFAULT_VIEWPORT } from '@md/core/chart/viewport';
import {
  activeFibLevels,
  defaultFibLevel,
  extensionPrice,
  FIB_KINDS,
  type FibLevelEntry,
  fibFeaturesOf,
  fibKindFeatures,
  fibKindOfTool,
  fibKindPoints,
  fibKindTool,
  fibLevelsFrom,
  fibStyleForTool,
  levelLabel,
  MAX_SMALL_FIB_LEVELS,
  nextFibLevel,
  pointDistance,
  pushFibLevel,
  removeFibLevel,
  restoreFibLevels,
  retracementLevels,
  retracementPrice,
  sanitizeFibLevelList,
  shiftFibLevel,
} from '@md/core/drawing/geometry';
import { buildDrawing } from '@md/core/drawing/model';
import { defaultStyle, packRgba, toolSpec } from '@md/core/drawing/style';
import { timestamp } from '@md/core/format';
import { BAR_STRIDE } from '@md/protocol/base';
import {
  type Anchor,
  type Drawing,
  type DrawingStyle,
  MAX_LEVEL_RATIO,
} from '@md/protocol/drawing';
import type { PriceScaleMode } from '@md/protocol/layout';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import { barAccess, type PaintState, type ToolContext, type ToolSpec } from '../../api/index.ts';
import { anchorAt, edited, pointOf } from '../../framework/index.ts';
import { DrawingRig } from '../../framework/testing.ts';
import { V1_TOOLS } from '../../registry/index.ts';
import { FIB_EXTENSION, FIB_RETRACEMENT, type FibGeometry } from './index.ts';

// A fixed seed: every run checks the same values, so a failure reproduces.
fc.configureGlobal({ seed: 0x54_30_34 });

// MARK: DegenView line_tests / fib_tests projection rig
// 100 px per bar (bar `i` is centred on x = 50 + 100 i), and prices 80 to 120 down a 400 px plot
// (y = (120 − price) × 10).

const PLOT: Rect = { x: 0, y: 0, width: 1000, height: 400 };
const GRAY = packRgba(120, 123, 134, 255);
const RED = packRgba(242, 54, 69, 255);
const ORANGE = packRgba(255, 152, 0, 255);
const BLUE = packRgba(41, 98, 255, 255);
const MINUTE = 60_000;

function bars(closes: readonly number[]): Float64Array {
  const block = new Float64Array(closes.length * BAR_STRIDE);
  closes.forEach((close, index) => {
    block.set(
      [index * MINUTE, index * MINUTE + 59_999, close, close + 1, close - 1, close, 1],
      index * BAR_STRIDE,
    );
  });
  return block;
}

const TEST_THEME = resolveFrameTheme({
  palette: PALETTE,
  canvas: resolveCanvas(undefined),
  up: 0x089981ff,
  down: 0xf23645ff,
});

function testContext(
  data: Float64Array,
  logarithmic: boolean,
  mode: PriceScaleMode = logarithmic ? 'logarithmic' : 'regular',
): ToolContext {
  const count = closesCount(data);
  const projection = createProjection({
    plot: PLOT,
    window: {
      start: 0,
      end: count,
      lead: 0,
      slots: 10,
      reserved: 0,
      slotWidth: 100,
    },
    times: timeIndex(data),
    main: priceMap({
      mode,
      minimum: 80,
      maximum: 120,
      top: 0,
      height: 400,
      low: 80,
    }),
    panes: [],
  });
  return {
    projection,
    plot: PLOT,
    bars: barAccess(data),
    magnet: 'off',
    coarse: false,
    format: {
      price: (price) => formatPrice(PRICE_FORMAT_AUTO, price),
      tag: (price) => formatPrice(PRICE_FORMAT_AUTO, price),
      time: (timeMs) => timestamp(timeMs),
    },
    theme: TEST_THEME,
    measure: fixedAdvanceMetrics,
  };
}

function closesCount(data: Float64Array): number {
  return Math.trunc(data.length / BAR_STRIDE);
}

/** An anchor at bar `bar` and `price`: x = 50 + 100 * bar, y = (120 - price) * 10. */
function at(bar: number, price: number): Anchor {
  return { time: bar * MINUTE, price };
}

function near(a: Point, b: Point): boolean {
  return pointDistance(a, b) < 0.05;
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.05;
}

type V1FibToolId = 'fib_retracement' | 'fib_extension';

const FIB_TOOLS: readonly ToolSpec[] = [FIB_RETRACEMENT, FIB_EXTENSION];

function specFor(tool: V1FibToolId) {
  return tool === 'fib_retracement' ? FIB_RETRACEMENT : FIB_EXTENSION;
}

function builtOn(
  tool: V1FibToolId,
  anchors: readonly Anchor[],
  style: DrawingStyle,
  logarithmic: boolean,
): FibGeometry {
  const drawing = buildDrawing(tool, '1', anchors, style);
  if (drawing === undefined) throw new Error('built');
  const data = bars(Array.from({ length: 10 }, () => 100));
  const ctx = testContext(data, logarithmic);
  const projected = specFor(tool).geometry(drawing, ctx);
  if (projected === null) throw new Error('projected');
  return projected;
}

function built(tool: V1FibToolId, anchors: readonly Anchor[]): FibGeometry {
  return builtOn(tool, anchors, defaultStyle(tool), false);
}

/** The y of every drawn horizontal level line, nearest the top first (`level_ys`). */
function levelYs(screen: FibGeometry): number[] {
  const ys = screen.styled
    .filter((line) => line.path.length === 2 && line.path[0].y === line.path[1].y)
    .map((line) => line.path[0].y);
  ys.sort((a, b) => a - b);
  return ys;
}

// MARK: Ported from DegenView src/ui/drawing/layer/fib_tests.rs

describe('fib_shapes (DegenView ui/drawing/layer/fib_tests.rs)', () => {
  it('a_retracement_has_zero_on_its_end_and_one_on_its_start', () => {
    // From 100 (bar 1) to 110 (bar 5): 0 is at 110 (y = 100), 1 at 100 (y = 200).
    const screen = built('fib_retracement', [at(1, 100), at(5, 110)]);
    const ys = levelYs(screen);
    // 0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618 are on the plot; 3.618 (y 461.8) and
    // 4.236 (y 523.6) are below it.
    const expected = [100, 123.6, 138.2, 150, 161.8, 178.6, 200, 261.8, 361.8];
    expect(ys).toHaveLength(expected.length);
    ys.forEach((y, index) => {
      const want = expected[index];
      expect(want !== undefined && close(y, want), `${y} against ${want}`).toBe(true);
    });
    // The lines run between the anchors: bar 1 is x = 150, bar 5 is x = 550.
    for (const line of screen.styled) {
      expect(close(line.path[0].x, 150) && close(line.path[1].x, 550)).toBe(true);
    }
    const [h0, h1] = screen.handles;
    expect(h0 !== undefined && near(h0, { x: 150, y: 200 })).toBe(true);
    expect(h1 !== undefined && near(h1, { x: 550, y: 100 })).toBe(true);
  });

  it('a_falling_retracement_mirrors_a_rising_one', () => {
    // From 110 down to 100: 0 at 100 (y 200), 1 at 110 (y 100); 0.5 stays at 105 (y 150).
    const screen = built('fib_retracement', [at(1, 110), at(5, 100)]);
    const ys = levelYs(screen);
    // 0.236 sits 2.36 above the end, at 102.36 (y 176.4).
    expect(ys.some((y) => close(y, 176.4))).toBe(true);
    expect(ys.some((y) => close(y, 150))).toBe(true);
    // 1.618 is 16.18 above the start, at 126.18: off the plot's top.
    expect(ys.every((y) => y >= 0)).toBe(true);
  });

  it('reverse_swaps_the_ends', () => {
    const style = defaultStyle('fib_retracement');
    style.fib.reverse = true;
    const screen = builtOn('fib_retracement', [at(1, 100), at(5, 110)], style, false);
    const ys = levelYs(screen);
    // 0 is now at the start (100, y 200) and 1 at the end (110, y 100); 0.236 is at 102.36.
    expect(ys.some((y) => close(y, 176.4))).toBe(true);
    expect(ys.some((y) => close(y, 123.6))).toBe(false);
  });

  it('extending_runs_the_levels_to_the_plots_edges', () => {
    const both = defaultStyle('fib_retracement');
    both.extendLeft = true;
    both.extendRight = true;
    const screen = builtOn('fib_retracement', [at(1, 100), at(5, 110)], both, false);
    for (const line of screen.styled) {
      expect(line.path[0].x).toBeLessThanOrEqual(PLOT.x);
      expect(line.path[1].x).toBeGreaterThanOrEqual(PLOT.x + PLOT.width);
      expect(line.path[0].x).toBeGreaterThanOrEqual(PLOT.x - 13);
      expect(line.path[1].x).toBeLessThanOrEqual(PLOT.x + PLOT.width + 13);
    }
    // Only one end.
    const rightOnly = defaultStyle('fib_retracement');
    rightOnly.extendRight = true;
    const rightScreen = builtOn('fib_retracement', [at(1, 100), at(5, 110)], rightOnly, false);
    const firstLine = rightScreen.styled[0];
    expect(firstLine !== undefined && close(firstLine.path[0].x, 150)).toBe(true);
    expect((firstLine?.path[1].x ?? 0) >= PLOT.x + PLOT.width).toBe(true);
  });

  it('the_log_flag_spaces_levels_by_the_ratio_of_the_prices_on_a_log_chart', () => {
    const anchors = [at(1, 100), at(5, 110)] as const;
    // The y of a price on the logarithmic axis 80 to 120 over 400 px.
    const yOf = (price: number): number => (400 * Math.log(120 / price)) / Math.log(120 / 80);

    const logStyle = defaultStyle('fib_retracement');
    logStyle.fib.logLevels = true;
    const logged = builtOn('fib_retracement', anchors, logStyle, true);
    // The 0.5 level is the geometric mean of 110 and 100.
    const middle = Math.sqrt(110 * 100);
    expect(levelYs(logged).some((y) => close(y, yOf(middle)))).toBe(true);

    // Without the flag the same chart takes the plain difference: 105.
    const plain = builtOn('fib_retracement', anchors, defaultStyle('fib_retracement'), true);
    expect(levelYs(plain).some((y) => close(y, yOf(105)))).toBe(true);

    // The flag does nothing on a linear chart.
    const linearStyle = defaultStyle('fib_retracement');
    linearStyle.fib.logLevels = true;
    const linear = builtOn('fib_retracement', anchors, linearStyle, false);
    expect(levelYs(linear).some((y) => close(y, 150))).toBe(true);
  });

  it('a_style_with_no_levels_of_its_own_draws_the_tools_defaults', () => {
    // A drawing made by code, or by a client that sends no levels, still has its levels.
    const anchors = [at(1, 100), at(5, 110)] as const;
    const bare = builtOn('fib_retracement', anchors, {}, false);
    const own = built('fib_retracement', anchors);
    expect(levelYs(bare)).toEqual(levelYs(own));
    expect(levelYs(bare).length).toBeGreaterThan(0);
  });

  it('each_level_is_labelled_with_its_ratio_and_price_in_its_own_colour', () => {
    const screen = built('fib_retracement', [at(1, 100), at(5, 110)]);
    const label = screen.labels.find((item) => item.text.startsWith('0.618 '));
    expect(label).toBeDefined();
    if (label === undefined) return;
    // 110 − 0.618 × 10 = 103.82, written as the chart writes prices.
    expect(label.text).toBe('0.618 (103.82)');
    // The teal of the 0.618 level, hung off the line's left end, above the line.
    expect(label.color).toBe(packRgba(8, 153, 129, 255));
    expect(close(label.at.x, 153) && close(label.at.y, 161.8 - 3)).toBe(true);
    expect([label.edge.x, label.edge.y]).toEqual([-1, 1]);
  });

  it('labels_follow_the_styles_switches', () => {
    const anchors = [at(1, 100), at(5, 110)] as const;
    const withFib = (change: (fib: ReturnType<typeof defaultStyle>['fib']) => void) => {
      const style = defaultStyle('fib_retracement');
      change(style.fib);
      return builtOn('fib_retracement', anchors, style, false);
    };
    const texts = (screen: FibGeometry): string[] => screen.labels.map((label) => label.text);

    const percent = withFib((fib) => {
      fib.asPercent = true;
    });
    expect(texts(percent)).toContain('61.8% (103.82)');

    const ratiosOnly = withFib((fib) => {
      fib.showPrices = false;
    });
    expect(texts(ratiosOnly)).toContain('0.618');

    const pricesOnly = withFib((fib) => {
      fib.showLabels = false;
    });
    expect(texts(pricesOnly)).toContain('103.82');

    const none = withFib((fib) => {
      fib.showLabels = false;
      fib.showPrices = false;
    });
    expect(none.labels).toHaveLength(0);

    // Centred, under the line.
    const placed = withFib((fib) => {
      fib.labelH = 'center';
      fib.labelV = 'top';
    });
    const label = placed.labels.find((item) => item.text.startsWith('0.5 '));
    expect(label).toBeDefined();
    if (label === undefined) return;
    expect(close(label.at.x, 350) && close(label.at.y, 150 + 3)).toBe(true);
    expect([label.edge.x, label.edge.y]).toEqual([0, -1]);
  });

  it('the_background_is_the_farther_levels_colour_at_the_fills_opacity', () => {
    const screen = built('fib_retracement', [at(1, 100), at(5, 110)]);
    // Between 0 (y 100) and 0.236 (y 123.6): the red of 0.236, at the 20 % the library draws.
    const first = screen.bands[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.color).toBe(packRgba(242, 54, 69, 51));
    expect(first.polygon.every((p) => p.y >= 100 - 0.05 && p.y <= 123.6 + 0.05)).toBe(true);
    // The last pair on the plot ends at the bottom edge.
    const last = screen.bands.at(-1);
    expect(last?.polygon.every((p) => p.y <= 400)).toBe(true);
    // Disabled levels are neither lines nor band edges.
    const style = defaultStyle('fib_retracement');
    style.fib.levels = style.fib.levels.map((level) => ({
      ...level,
      enabled: level.ratio === 0 || level.ratio === 1,
    }));
    const two = builtOn('fib_retracement', [at(1, 100), at(5, 110)], style, false);
    expect(levelYs(two)).toHaveLength(2);
    expect(two.bands).toHaveLength(1);
  });

  it('one_colour_overrides_every_levels', () => {
    const style = defaultStyle('fib_retracement');
    style.useOneColor = true;
    const screen = builtOn('fib_retracement', [at(1, 100), at(5, 110)], style, false);
    expect(screen.styled.every((line) => line.color === style.stroke.color)).toBe(true);
    expect(screen.labels.every((label) => label.color === style.stroke.color)).toBe(true);
  });

  it('a_level_can_be_picked_on_its_line_and_the_trend_line_hides', () => {
    const screen = built('fib_retracement', [at(1, 100), at(5, 110)]);
    expect(FIB_RETRACEMENT.hitTest(screen, { x: 350, y: 150 }, 6)).toBe(true);
    expect(FIB_RETRACEMENT.hitTest(screen, { x: 350, y: 144.1 }, 3)).toBe(false);
    expect(screen.lines).toHaveLength(1);
    const style = defaultStyle('fib_retracement');
    style.fib.trendLine = false;
    const hidden = builtOn('fib_retracement', [at(1, 100), at(5, 110)], style, false);
    expect(hidden.lines).toHaveLength(0);
  });

  it('a_retracement_off_the_plot_builds_nothing_visible_and_stays_finite', () => {
    // Both ends far above the plot: no line is on it, so none is built.
    const drawing = buildDrawing(
      'fib_retracement',
      '1',
      [at(1, 1.0e9), at(5, 1.1e9)],
      defaultStyle('fib_retracement'),
    );
    expect(drawing).toBeDefined();
    if (drawing === undefined) return;
    const data = bars(Array.from({ length: 10 }, () => 100));
    const screen = FIB_RETRACEMENT.geometry(drawing, testContext(data, false));
    if (screen !== null) {
      expect(screen.styled).toHaveLength(0);
      expect(screen.labels).toHaveLength(0);
    }
  });

  it('an_extension_projects_the_first_move_from_the_third_anchor', () => {
    // 100 (bar 1) up to 110 (bar 3), back to 104 (bar 5): level r is at 104 + 10 r.
    const anchors = [at(1, 100), at(3, 110), at(5, 104)] as const;
    const screen = built('fib_extension', anchors);
    const ys = levelYs(screen);
    // 0 at 104 (y 160), 0.236 at 106.36 (y 136.4), 0.5 at 109 (y 110), 1 at 114 (y 60), and
    // 1.618 at 120.18, a hair above the plot's top edge (y -1.8) where it is still built.
    for (const want of [160, 136.4, 110, 60, -1.8]) {
      expect(
        ys.some((y) => close(y, want)),
        `${want} in ${JSON.stringify(ys)}`,
      ).toBe(true);
    }
    // The lines span the three anchors: bars 1 to 5 are x = 150 to 550.
    for (const line of screen.styled) {
      expect(close(line.path[0].x, 150) && close(line.path[1].x, 550)).toBe(true);
    }
    // The trend line runs through all three.
    expect(screen.lines).toHaveLength(1);
    const trend = screen.lines[0];
    expect(trend?.[1] !== undefined && near(trend[1], { x: 350, y: 100 })).toBe(true);
    expect(trend?.[2] !== undefined && near(trend[2], { x: 550, y: 160 })).toBe(true);
    expect(screen.handles).toHaveLength(3);
  });

  it('a_reversed_extension_projects_the_move_the_other_way', () => {
    const anchors = [at(1, 100), at(3, 110), at(5, 104)] as const;
    const style = defaultStyle('fib_extension');
    style.fib.reverse = true;
    const screen = builtOn('fib_extension', anchors, style, false);
    // 104 - 10 x 0.5 = 99 (y 210); 104 - 10 x 1 = 94 (y 260).
    const ys = levelYs(screen);
    expect(ys.some((y) => close(y, 210))).toBe(true);
    expect(ys.some((y) => close(y, 260))).toBe(true);
  });

  it('a_falling_first_move_extends_downward', () => {
    const screen = built('fib_extension', [at(1, 110), at(3, 100), at(5, 106)]);
    // From 106, level 1 is another 10 down: 96 (y 240).
    expect(levelYs(screen).some((y) => close(y, 240))).toBe(true);
  });

  it('the_extension_log_flag_repeats_the_first_moves_percentage', () => {
    const anchors = [at(1, 100), at(3, 110), at(5, 104)] as const;
    const yOf = (price: number): number => (400 * Math.log(120 / price)) / Math.log(120 / 80);
    const style = defaultStyle('fib_extension');
    style.fib.logLevels = true;
    const screen = builtOn('fib_extension', anchors, style, true);
    // A 10 % rise from 104 is 114.4.
    expect(levelYs(screen).some((y) => close(y, yOf(114.4)))).toBe(true);
  });

  it('every_fib_tool_without_a_style_of_its_own_draws_its_default_levels', () => {
    const anchors = [at(1, 100), at(5, 110), at(3, 104)] as const;
    for (const tool of ['fib_retracement', 'fib_extension'] as const) {
      const placement = toolSpec(tool).placement;
      if (placement.kind !== 'points') throw new Error(tool);
      const slice = anchors.slice(0, placement.count);
      const bare = builtOn(tool, slice, {}, false);
      const own = built(tool, slice);
      const drawn = (screen: FibGeometry): number => screen.styled.length + screen.lines.length;
      expect(drawn(bare)).toBeGreaterThan(0);
      expect(drawn(bare)).toBe(drawn(own));
      expect(bare.labels).toHaveLength(own.labels.length);
    }
  });

  it('every_fib_and_gann_drawing_moves_as_one_with_its_anchors', () => {
    const data = bars(Array.from({ length: 10 }, () => 100));
    const ctx = testContext(data, false);
    const allAnchors = [at(1, 100), at(4, 110), at(3, 104)] as const;
    for (const tool of ['fib_retracement', 'fib_extension'] as const) {
      const placement = toolSpec(tool).placement;
      if (placement.kind !== 'points') throw new Error(tool);
      const anchors = allAnchors.slice(0, placement.count);
      const drawing = buildDrawing(tool, '1', anchors, defaultStyle(tool));
      expect(drawing).toBeDefined();
      if (drawing === undefined) continue;
      const spec = specFor(tool);
      const press: Point = { x: 300, y: 200 };
      const pointer: Point = { x: 400, y: 230 };
      const moved = edited(
        drawing,
        { kind: 'body' },
        press,
        pointer,
        anchorAt(press, ctx),
        ctx,
        spec as never,
        spec.geometry(drawing, ctx),
      );
      drawing.anchors.forEach((before, index) => {
        const after = moved.anchors[index];
        expect(after).toBeDefined();
        if (after === undefined) return;
        const a = pointOf(before, ctx);
        const b = pointOf(after, ctx);
        expect(Math.abs(b.x - a.x - 100)).toBeLessThan(0.2);
        expect(Math.abs(b.y - a.y - 30)).toBeLessThan(0.2);
      });
      expect(moved.style).toEqual(drawing.style);
    }
  });
});

// MARK: Ported from DegenView src/model/fib/{mod,style}.rs

describe('model/fib (DegenView model/fib/{mod,style}.rs)', () => {
  const GREEN = packRgba(76, 175, 80, 255);
  const level = (ratio: number, color: number, enabled: boolean): FibLevelEntry => ({
    ratio,
    enabled,
    color,
    width: 2,
    dash: 'solid',
  });

  it('every_kind_is_one_tool_with_its_anchors', () => {
    for (const kind of FIB_KINDS) {
      expect(fibKindOfTool(fibKindTool(kind))).toBe(kind);
      expect(fibKindPoints(kind)).toBeGreaterThanOrEqual(2);
    }
  });

  it('a_retracement_puts_zero_on_the_end_and_one_on_the_start', () => {
    expect(retracementPrice(100, 200, 0, false)).toBe(200);
    expect(retracementPrice(100, 200, 1, false)).toBe(100);
    expect(retracementPrice(100, 200, 0.5, false)).toBe(150);
    const p = retracementPrice(100, 200, 0.618, false);
    expect(p !== null && Math.abs(p - 138.2) < 1e-9).toBe(true);
    const q = retracementPrice(200, 100, 0.618, false);
    expect(q !== null && Math.abs(q - 161.8) < 1e-9).toBe(true);
    expect(retracementPrice(100, 200, -1, false)).toBe(300);
    expect(retracementPrice(100, 200, 2, false)).toBe(0);
  });

  it('a_log_retracement_is_the_geometric_mean_halfway', () => {
    const half = retracementPrice(100, 400, 0.5, true);
    expect(half !== null && Math.abs(half - 200) < 1e-9).toBe(true);
    expect(retracementPrice(100, 400, 0.5, false)).toBe(250);
    const at0 = retracementPrice(100, 400, 0, true);
    const at1 = retracementPrice(100, 400, 1, true);
    expect(at0 !== null && Math.abs(at0 - 400) < 1e-9).toBe(true);
    expect(at1 !== null && Math.abs(at1 - 100) < 1e-9).toBe(true);
  });

  it('a_log_level_needs_positive_prices_and_otherwise_uses_the_difference', () => {
    expect(retracementPrice(-100, 100, 0.5, true)).toBe(0);
    expect(retracementPrice(0, 100, 0.5, true)).toBe(50);
  });

  it('a_level_that_is_not_a_number_has_no_price', () => {
    expect(retracementPrice(Number.NaN, 1, 0.5, false)).toBeNull();
    expect(retracementPrice(1, 2, Number.POSITIVE_INFINITY, false)).toBeNull();
    expect(retracementPrice(Number.MAX_VALUE, -Number.MAX_VALUE, 1e300, false)).toBeNull();
  });

  it('an_extension_projects_the_first_move_from_the_third_anchor', () => {
    expect(extensionPrice(100, 150, 130, 0, false)).toBe(130);
    expect(extensionPrice(100, 150, 130, 1, false)).toBe(180);
    const p = extensionPrice(100, 150, 130, 0.618, false);
    expect(p !== null && Math.abs(p - 160.9) < 1e-9).toBe(true);
    expect(extensionPrice(150, 100, 120, 1, false)).toBe(70);
    expect(extensionPrice(100, 150, 130, -1, false)).toBe(80);
    expect(extensionPrice(150, 100, 130, 1, false)).toBe(80);
  });

  it('a_log_extension_repeats_the_first_moves_percentage', () => {
    const p = extensionPrice(100, 200, 150, 1, true);
    expect(p !== null && Math.abs(p - 300) < 1e-9).toBe(true);
    const half = extensionPrice(100, 200, 150, 0.5, true);
    expect(half !== null && Math.abs(half - 150 * Math.SQRT2) < 1e-9).toBe(true);
    expect(extensionPrice(-10, 10, 0, 1, true)).toBe(20);
    expect(extensionPrice(Number.NaN, 1, 1, 1, false)).toBeNull();
  });

  it('every_kind_has_the_levels_its_tool_draws_and_only_the_controls_it_honours', () => {
    for (const kind of FIB_KINDS) {
      const features = fibKindFeatures(kind);
      expect(features.lists[0] === '').toBe(kind === 'spiral');
      const onThePriceAxis = kind === 'retracement' || kind === 'extension' || kind === 'channel';
      expect(features.prices).toBe(onThePriceAxis);
      expect(features.extend).toBe(onThePriceAxis);
      expect(fibFeaturesOf(fibKindTool(kind))).toEqual(features);
    }
  });

  it('a_ratio_prints_as_a_value_or_a_percentage', () => {
    expect(levelLabel(0.618, false)).toBe('0.618');
    expect(levelLabel(1, false)).toBe('1');
    expect(levelLabel(0.5, true)).toBe('50%');
    expect(levelLabel(0.236, true)).toBe('23.6%');
    expect(levelLabel(4.236, true)).toBe('423.6%');
    expect(levelLabel(-0.5, false)).toBe('-0.5');
  });

  it('a_level_set_adds_removes_and_reorders', () => {
    let set: FibLevelEntry[] = [];
    for (const ratio of [1, 2, 3]) {
      const res = pushFibLevel(set, level(ratio, GRAY, true), MAX_SMALL_FIB_LEVELS);
      expect(res.added).toBe(true);
      set = res.levels;
    }
    set = shiftFibLevel(set, 0, 1);
    expect(set.map((l) => l.ratio)).toEqual([2, 1, 3]);
    set = removeFibLevel(set, 1);
    expect(set.map((l) => l.ratio)).toEqual([2, 3]);
    set = shiftFibLevel(set, 1, 1);
    set = shiftFibLevel(set, 0, -1);
    expect(set).toHaveLength(2);
  });

  it('a_new_level_continues_the_list', () => {
    let set: FibLevelEntry[] = [];
    expect(nextFibLevel(set)).toEqual(defaultFibLevel());
    set = pushFibLevel(set, level(0.5, GREEN, false), MAX_SMALL_FIB_LEVELS).levels;
    const next = nextFibLevel(set);
    expect(next.ratio).toBe(1.5);
    expect(next.color).toBe(GREEN);
    expect(next.enabled).toBe(false);
    set = pushFibLevel(set, level(MAX_LEVEL_RATIO, GREEN, true), MAX_SMALL_FIB_LEVELS).levels;
    expect(nextFibLevel(set).ratio).toBe(MAX_LEVEL_RATIO);
  });

  it('restoring_puts_every_list_back_and_leaves_the_switches', () => {
    const initial = fibStyleForTool('gann_square');
    expect(initial).not.toBeNull();
    if (!initial) return;
    const defaults = fibStyleForTool('gann_square');
    expect(defaults).not.toBeNull();
    if (!defaults) return;
    const editedStyle = {
      ...initial,
      levels: removeFibLevel(initial.levels, 0),
      second: pushFibLevel(initial.second, level(9, RED, true), MAX_SMALL_FIB_LEVELS).levels,
      third: removeFibLevel(initial.third, 3),
      reverse: true,
      showLabels: false,
    };
    const restored = restoreFibLevels(editedStyle, 'gann_square');
    expect(restored.levels).toEqual(defaults.levels);
    expect(restored.second).toEqual(defaults.second);
    expect(restored.third).toEqual(defaults.third);
    expect(restored.reverse && !restored.showLabels).toBe(true);
    // A tool with no levels of its own is left alone.
    expect(restoreFibLevels(restored, 'rectangle')).toEqual(restored);
  });

  it('a_full_set_refuses_another_level', () => {
    let set: FibLevelEntry[] = [];
    for (let index = 0; index < MAX_SMALL_FIB_LEVELS; index += 1) {
      const res = pushFibLevel(set, level(index, GRAY, true), MAX_SMALL_FIB_LEVELS);
      expect(res.added).toBe(true);
      set = res.levels;
    }
    expect(set).toHaveLength(MAX_SMALL_FIB_LEVELS);
    expect(pushFibLevel(set, level(99, GRAY, true), MAX_SMALL_FIB_LEVELS).added).toBe(false);
  });

  it('a_level_set_stores_as_a_plain_list', () => {
    const set = fibLevelsFrom(
      [level(0.5, GREEN, true), level(1, GRAY, false)],
      MAX_SMALL_FIB_LEVELS,
    );
    const json = JSON.parse(JSON.stringify(set)) as FibLevelEntry[];
    expect(json).toHaveLength(2);
    expect(fibLevelsFrom(json, MAX_SMALL_FIB_LEVELS)).toEqual(set);
  });

  it('a_stored_list_longer_than_the_set_is_cut_to_it', () => {
    const rows = Array.from({ length: 40 }, (_, i) => level(i, GRAY, true));
    const set = fibLevelsFrom(rows, MAX_SMALL_FIB_LEVELS);
    expect(set).toHaveLength(MAX_SMALL_FIB_LEVELS);
  });

  it('sanitizing_drops_bad_and_repeated_ratios_and_clamps_the_rest', () => {
    const bad: FibLevelEntry = { ...level(Number.NaN, GRAY, true), width: 5 };
    const set = sanitizeFibLevelList(
      [
        bad,
        level(0.5, GRAY, true),
        level(0.5, RED, true),
        level(1e9, GRAY, true),
        { ...defaultFibLevel(), width: Number.POSITIVE_INFINITY, ratio: 2 },
      ],
      MAX_SMALL_FIB_LEVELS,
    );
    expect(set.map((l) => l.ratio)).toEqual([0.5, MAX_LEVEL_RATIO, 2]);
    expect(set[0]?.color).toBe(GRAY);
    expect(set[2]?.width).toBe(2);
  });

  it('the_retracement_defaults_are_the_libraries_twenty_four_slots', () => {
    const levels = retracementLevels();
    expect(levels).toHaveLength(24);
    const active = activeFibLevels(levels);
    expect(active).toHaveLength(11);
    expect(active.map((l) => l.ratio)).toEqual([
      0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236,
    ]);
  });
});

// MARK: What a port of the Rust tests can still get wrong

const IDLE: PaintState = { selected: false, hovered: false, preview: false };
/** A label's halo is the chart surface at 210/255 (`draw_labels`). */
const LABEL_HALO_ALPHA = 210 / 255;
const RISING = [at(1, 100), at(5, 110)] as const;
const FALLING = [at(1, 110), at(5, 100)] as const;

/** A level list entry, two px solid. */
function entry(ratio: number, color: number, enabled = true): FibLevelEntry {
  return { ratio, enabled, color, width: 2, dash: 'solid' };
}

function drawingOf(tool: V1FibToolId, anchors: readonly Anchor[], style: DrawingStyle): Drawing {
  const drawing = buildDrawing(tool, '1', anchors, style);
  if (drawing === undefined) throw new Error('built');
  return drawing;
}

/** What `tool` paints for `drawing` in `state` on the test plot. */
function paintedOn(tool: V1FibToolId, drawing: Drawing, state: PaintState) {
  const context = testContext(bars(Array.from({ length: 10 }, () => 100)), false);
  const spec = specFor(tool);
  const geometry = spec.geometry(drawing, context);
  if (geometry === null) throw new Error('projected');
  const scene = new RecordingContext();
  spec.paint(scene, geometry, drawing, state, context);
  expect(scene.saveDepth()).toBe(0);
  return { ops: scene.displayList(), drawn: gather(scene.displayList()) };
}

describe('Fibonacci projection, picking and painting beyond the Rust tests', () => {
  it('picks the trend line away from every level, and not once it is hidden', () => {
    // The trend line (150, 200) to (550, 100) falls 1 px in 4: at x = 326.4 it is at y = 155.9,
    // 5.9 px from the 0.5 and 0.618 levels either side (150 and 161.8).
    const onTrend: Point = { x: 326.4, y: 155.9 };
    expect(FIB_RETRACEMENT.hitTest(built('fib_retracement', RISING), onTrend, 3)).toBe(true);
    const style = defaultStyle('fib_retracement');
    style.fib.trendLine = false;
    const hidden = builtOn('fib_retracement', RISING, style, false);
    expect(FIB_RETRACEMENT.hitTest(hidden, onTrend, 3)).toBe(false);
  });

  it('reaches exactly the tolerance from a level, also beyond the bounds of the drawing', () => {
    const screen = built('fib_retracement', RISING);
    // The 0 level (y 100) runs x 150 to 550: 6 px above it is within 6, and not within 5.9.
    expect(FIB_RETRACEMENT.hitTest(screen, { x: 200, y: 94 }, 6)).toBe(true);
    expect(FIB_RETRACEMENT.hitTest(screen, { x: 200, y: 94 }, 5.9)).toBe(false);
    // A finger 15 px left of the 0.5 level's end (y 150) is past the bounds (9 px margin) but
    // within its 20 px reach; 25 px is not.
    expect(FIB_RETRACEMENT.hitTest(screen, { x: 135, y: 150 }, 20)).toBe(true);
    expect(FIB_RETRACEMENT.hitTest(screen, { x: 125, y: 150 }, 20)).toBe(false);
    // The fill bands between levels are never a place to click.
    expect(FIB_RETRACEMENT.hitTest(screen, { x: 350, y: 111 }, 3)).toBe(false);
  });

  it('bounds everything it draws, grown by half the stroke and 8 px', () => {
    const style = defaultStyle('fib_retracement');
    const grow = style.stroke.width / 2 + 8;
    const screen = builtOn('fib_retracement', RISING, style, false);
    // Across: the anchors, x 150 to 550. Down: the 0 level's label (y 100 - 3) to the plot's
    // bottom edge, where the last band is cut.
    const bounds = FIB_RETRACEMENT.bounds(screen);
    expect(bounds).not.toBeNull();
    if (bounds === null) return;
    expect(bounds.x).toBeCloseTo(150 - grow, 6);
    expect(bounds.y).toBeCloseTo(97 - grow, 6);
    expect(bounds.width).toBeCloseTo(400 + 2 * grow, 6);
    expect(bounds.height).toBeCloseTo(303 + 2 * grow, 6);
  });

  it('builds nothing for the wrong number of anchors, or one that is not finite', () => {
    const ctx = testContext(bars(Array.from({ length: 10 }, () => 100)), false);
    const draw = (tool: V1FibToolId, anchors: readonly Anchor[]): Drawing => ({
      id: 'x',
      tool,
      anchors: [...anchors],
    });
    const third = at(3, 104);
    expect(FIB_RETRACEMENT.geometry(draw('fib_retracement', [...RISING, third]), ctx)).toBeNull();
    expect(FIB_RETRACEMENT.geometry(draw('fib_retracement', [at(1, 100)]), ctx)).toBeNull();
    expect(FIB_EXTENSION.geometry(draw('fib_extension', RISING), ctx)).toBeNull();
    const four = [...RISING, third, at(6, 105)];
    expect(FIB_EXTENSION.geometry(draw('fib_extension', four), ctx)).toBeNull();
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const broken = [at(1, 100), at(5, bad)];
      expect(FIB_RETRACEMENT.geometry(draw('fib_retracement', broken), ctx)).toBeNull();
      expect(FIB_EXTENSION.geometry(draw('fib_extension', [...broken, third]), ctx)).toBeNull();
    }
  });

  it('keeps every level within 12 px of the plot however far its anchors are', () => {
    const screen = built('fib_retracement', [at(-30, 100), at(60, 110)]);
    expect(screen.styled.length).toBeGreaterThan(0);
    for (const line of screen.styled) {
      expect(line.path[0].x).toBe(PLOT.x - 12);
      expect(line.path[1].x).toBe(PLOT.x + PLOT.width + 12);
    }
    // The fill is cut to the plot, and the handles stay on the anchors.
    for (const band of screen.bands) {
      expect(band.polygon.every((p) => p.x >= PLOT.x && p.x <= PLOT.x + PLOT.width)).toBe(true);
    }
    expect(screen.handles[0]?.x).toBe(50 + 100 * -30);
    expect(screen.handles[1]?.x).toBe(50 + 100 * 60);
  });

  it('labels every level it draws and no level it does not', () => {
    // Rising: 3.618 (y 461.8) and 4.236 are below the plot. Falling: 2.618 (y -61.8) and up are
    // above it. Either way the levels on the plot are the ones drawn and labelled.
    for (const [anchors, onThePlot] of [
      [RISING, 9],
      [FALLING, 8],
    ] as const) {
      const screen = built('fib_retracement', anchors);
      expect(screen.styled).toHaveLength(onThePlot);
      expect(screen.labels).toHaveLength(onThePlot);
    }
  });

  it('hands a crowded label on the way the ratios grow down the screen', () => {
    const rising = built('fib_retracement', RISING);
    expect(rising.labels.every((label) => label.push.x === 0 && label.push.y === 1)).toBe(true);
    const falling = built('fib_retracement', FALLING);
    expect(falling.labels.every((label) => label.push.x === 0 && label.push.y === -1)).toBe(true);
    // Every level on one line has no way to climb: up.
    const flat = built('fib_retracement', [at(1, 100), at(5, 100)]);
    expect(flat.labels.length).toBeGreaterThan(0);
    expect(flat.labels.every((label) => label.push.x === 0 && label.push.y === -1)).toBe(true);
  });

  it('draws the bands between neighbouring ratios whatever order the list keeps them in', () => {
    const style = defaultStyle('fib_retracement');
    style.fib.levels = [entry(1, BLUE), entry(0, GRAY), entry(0.5, ORANGE)];
    const screen = builtOn('fib_retracement', RISING, style, false);
    // 0 at y 100, 0.5 at 150, 1 at 200; each band takes the farther ratio's colour.
    expect(screen.bands).toHaveLength(2);
    expect(screen.bands.map((band) => band.color)).toEqual([
      packRgba(255, 152, 0, 51),
      packRgba(41, 98, 255, 51),
    ]);
    const between = (index: number, top: number, bottom: number): boolean =>
      screen.bands[index]?.polygon.every((p) => p.y >= top - 0.05 && p.y <= bottom + 0.05) ?? false;
    expect(between(0, 100, 150)).toBe(true);
    expect(between(1, 150, 200)).toBe(true);
  });

  it('aligns a label to the right or the middle of its line', () => {
    const style = defaultStyle('fib_retracement');
    style.fib.labelH = 'right';
    style.fib.labelV = 'middle';
    const screen = builtOn('fib_retracement', RISING, style, false);
    const label = screen.labels.find((item) => item.text.startsWith('0.5 '));
    expect(label).toBeDefined();
    if (label === undefined) return;
    // The line's right end is x = 550; the middle of the line is y = 150.
    expect(close(label.at.x, 550 - 3) && close(label.at.y, 150)).toBe(true);
    expect([label.edge.x, label.edge.y]).toEqual([1, 0]);
  });

  it('draws no level line for anchors on one bar, but keeps its handles', () => {
    const screen = built('fib_retracement', [at(2, 100), at(2, 110)]);
    expect(screen.styled).toHaveLength(0);
    expect(screen.handles).toHaveLength(2);
  });

  it('is not logarithmic on the Percent and Indexed to 100 axes, which are linear', () => {
    const style = defaultStyle('fib_retracement');
    style.fib.logLevels = true;
    const data = bars(Array.from({ length: 10 }, () => 100));
    for (const mode of ['percent', 'indexed_to_100'] as const) {
      const drawing = drawingOf('fib_retracement', RISING, style);
      const screen = FIB_RETRACEMENT.geometry(drawing, testContext(data, false, mode));
      expect(screen, mode).not.toBeNull();
      if (screen === null) continue;
      // 0.5 is 105 (y 150), not the geometric mean 104.88.
      expect(
        levelYs(screen).some((y) => close(y, 150)),
        mode,
      ).toBe(true);
    }
  });

  it('paints a fill band only while the drawing has a fill', () => {
    const filled = defaultStyle('fib_retracement');
    const bare = defaultStyle('fib_retracement');
    bare.fill.enabled = false;
    const fills = (style: DrawingStyle): number =>
      paintedOn('fib_retracement', drawingOf('fib_retracement', RISING, style), IDLE).ops.filter(
        (op) => op.op === 'fill',
      ).length;
    expect(fills(filled)).toBeGreaterThan(0);
    expect(fills(bare)).toBe(0);
  });

  it('wears its halo while hovered or selected, and not otherwise', () => {
    const style = defaultStyle('fib_retracement');
    const drawing = drawingOf('fib_retracement', RISING, style);
    // The halo is the trend line's stroke five px wider (`width + 5`).
    const halos = (state: PaintState): number =>
      paintedOn('fib_retracement', drawing, state).drawn.segments.filter(
        (segment) => segment.width === style.stroke.width + 5,
      ).length;
    expect(halos(IDLE)).toBe(0);
    expect(halos({ ...IDLE, hovered: true })).toBeGreaterThan(0);
    expect(halos({ ...IDLE, selected: true })).toBeGreaterThan(0);
  });

  it('draws a label in its level colour over a halo of the surface', () => {
    const drawing = drawingOf('fib_retracement', RISING, defaultStyle('fib_retracement'));
    const { drawn } = paintedOn('fib_retracement', drawing, IDLE);
    const same = drawn.texts.filter((text) => text.text === '0.618 (103.82)');
    // Four offset copies in the halo, then the ink on top.
    expect(same).toHaveLength(5);
    const ink = same[4];
    expect(ink?.color).toBe(packedCss(packRgba(8, 153, 129, 255)));
    const halo = withOpacity(TEST_THEME.palette.surface, LABEL_HALO_ALPHA);
    expect(same.slice(0, 4).every((text) => text.color === halo)).toBe(true);
    const offsets = same
      .slice(0, 4)
      .map((text) => [text.x - (ink?.x ?? 0), text.y - (ink?.y ?? 0)])
      .sort();
    expect(offsets).toEqual([
      [-1, 0],
      [0, -1],
      [0, 1],
      [1, 0],
    ]);
  });

  it('moves a label whose box only touches another, as egui does', () => {
    // Text 50 px high, and the 0 and 1 levels 5 prices (50 px, exactly) apart: the two boxes
    // meet along one edge, which counts as overlapping.
    const style = defaultStyle('fib_retracement');
    style.text.size = 50;
    style.fib.levels = [entry(0, GRAY), entry(1, RED)];
    const drawing = drawingOf('fib_retracement', [at(1, 100), at(5, 105)], style);
    const { drawn } = paintedOn('fib_retracement', drawing, IDLE);
    const halo = withOpacity(TEST_THEME.palette.surface, LABEL_HALO_ALPHA);
    const inks = drawn.texts.filter((text) => text.color !== halo);
    expect(inks).toHaveLength(2);
    // The 0 label (y 150) has its box at 97 to 147, centred on 122. The 1 label's box would be
    // 147 to 197, touching it; it steps down by 50 + 2 instead, to centre on 122 + 50 + 50 + 2.
    expect(inks[0]?.y).toBeCloseTo(122, 3);
    expect(inks[1]?.y).toBeCloseTo(122 + 50 + 50 + 2, 3);
  });
});

// MARK: DrawingRig integration (mouse and touch) & painting

describe('DrawingRig interaction and painting', () => {
  const P1: Point = { x: 180, y: 260 };
  const P2: Point = { x: 420, y: 140 };
  const P3: Point = { x: 540, y: 210 };

  function paintedScene(rig: DrawingRig): RecordingContext {
    const layer = rig.layer.layers.find((each) => each.id === 'drawings');
    if (layer === undefined) throw new Error('drawings layer');
    const ctx = new RecordingContext();
    layer.paint(ctx, rig.frame());
    return ctx;
  }

  it('registers both Fibonacci tools in V1_TOOLS', () => {
    expect(V1_TOOLS.get('fib_retracement')).toBe(FIB_RETRACEMENT);
    expect(V1_TOOLS.get('fib_extension')).toBe(FIB_EXTENSION);
  });

  it('places, hits, selects, reshapes and moves fib_retracement by mouse and by touch', () => {
    for (const kind of ['mouse', 'touch'] as const) {
      const rig = new DrawingRig({ tools: FIB_TOOLS });
      rig.arm('fib_retracement');
      rig.click(P1, { kind });
      rig.click(P2, { kind });
      expect(rig.drawings, `${kind} placed`).toHaveLength(1);
      const created = rig.drawing('d1');
      expect(created.tool).toBe('fib_retracement');
      expect(rig.selected()).toEqual(['d1']);

      // Clear selection by clicking empty plot away from the drawing.
      rig.arm(null);
      rig.click({ x: 60, y: 420 }, { kind });
      expect(rig.selected()).toEqual([]);

      // Clicking inside a fill band between levels does NOT select the retracement (backdrop).
      // Use the band between level 1.0 (y = 260) and level 1.618 (y = 334.16), whose midpoint
      // (y ≈ 297) is > 35 px from every level line and the trend line (exceeding the 21 px coarse
      // touch stroke tolerance).
      const geom = FIB_RETRACEMENT.geometry(created, rig.context());
      expect(geom).not.toBeNull();
      if (geom === null) continue;
      const y100 = geom.styled[6]?.path[0].y ?? 260;
      const y161 = geom.styled[7]?.path[0].y ?? 334;
      rig.click({ x: (P1.x + P2.x) / 2, y: (y100 + y161) / 2 }, { kind });
      expect(rig.selected(), `${kind} backdrop fill is not clickable`).toEqual([]);

      // Clicking on the 0.5 level line selects the drawing.
      const midLevel = geom.styled.find((line) => close(line.path[0].y, (P1.y + P2.y) / 2));
      expect(midLevel).toBeDefined();
      const onLevel: Point = { x: (P1.x + P2.x) / 2, y: midLevel?.path[0].y ?? 200 };
      rig.click(onLevel, { kind });
      expect(rig.selected(), `${kind} level line picked`).toEqual(['d1']);

      // Dragging handle 1 reshapes the end anchor only.
      const handle1 = geom.handles[1];
      expect(handle1).toBeDefined();
      if (handle1 === undefined) continue;
      const reachOffset = kind === 'touch' ? 12 : 0;
      rig.drag({ x: handle1.x + reachOffset, y: handle1.y }, 0, -20, { kind });
      const reshaped = rig.drawing('d1');
      expect(reshaped.anchors[0]).toEqual(created.anchors[0]);
      expect(reshaped.anchors[1]?.price).toBeGreaterThan(created.anchors[1]?.price ?? 0);

      // Dragging the body moves both anchors together without panning the chart.
      const reshapedGeom = FIB_RETRACEMENT.geometry(reshaped, rig.context());
      const bodyPoint: Point = {
        x: (P1.x + P2.x) / 2,
        y: reshapedGeom?.styled[0]?.path[0].y ?? P2.y,
      };
      rig.drag(bodyPoint, rig.slotWidth() * 4, 15, { kind });
      const moved = rig.drawing('d1');
      expect(moved.anchors[0]?.time).toBe((reshaped.anchors[0]?.time ?? 0) + 4 * HOUR);
      expect(moved.anchors[1]?.time).toBe((reshaped.anchors[1]?.time ?? 0) + 4 * HOUR);
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    }
  });

  it('places, hits, selects, reshapes and moves fib_extension by mouse and by touch', () => {
    for (const kind of ['mouse', 'touch'] as const) {
      const rig = new DrawingRig({ tools: FIB_TOOLS });
      rig.arm('fib_extension');
      rig.click(P1, { kind });
      rig.click(P2, { kind });
      rig.click(P3, { kind });
      expect(rig.drawings, `${kind} placed`).toHaveLength(1);
      const created = rig.drawing('d1');
      expect(created.tool).toBe('fib_extension');
      expect(created.anchors).toHaveLength(3);
      expect(rig.selected()).toEqual(['d1']);

      // Deselect.
      rig.arm(null);
      rig.click({ x: 60, y: 420 }, { kind });
      expect(rig.selected()).toEqual([]);

      // Pick on the level 0 line (at P3's price).
      const geom = FIB_EXTENSION.geometry(created, rig.context());
      expect(geom).not.toBeNull();
      if (geom === null) continue;
      const level0Y = rig.at(created.anchors[2] as Anchor).y;
      rig.click({ x: (P1.x + P3.x) / 2, y: level0Y }, { kind });
      expect(rig.selected(), `${kind} picked on level 0`).toEqual(['d1']);

      // Drag handle 2 (the third anchor) to shift the extension origin.
      const handle2 = geom.handles[2];
      expect(handle2).toBeDefined();
      if (handle2 === undefined) continue;
      const reachOffset = kind === 'touch' ? 12 : 0;
      rig.drag({ x: handle2.x + reachOffset, y: handle2.y }, 0, 25, { kind });
      const reshaped = rig.drawing('d1');
      expect(reshaped.anchors[0]).toEqual(created.anchors[0]);
      expect(reshaped.anchors[1]).toEqual(created.anchors[1]);
      expect(reshaped.anchors[2]?.price).toBeLessThan(created.anchors[2]?.price ?? 0);

      // Drag body to move all three anchors.
      const newLevel0Y = rig.at(reshaped.anchors[2] as Anchor).y;
      rig.drag({ x: (P1.x + P3.x) / 2, y: newLevel0Y }, rig.slotWidth() * 3, -10, { kind });
      const moved = rig.drawing('d1');
      expect(moved.anchors.map((a) => a.time)).toEqual(
        reshaped.anchors.map((a) => a.time + 3 * HOUR),
      );
      expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
    }
  });

  it('paints bands, level lines, halo, trend line and non-overlapping labels on the canvas', () => {
    const rig = new DrawingRig({ tools: FIB_TOOLS });
    rig.arm('fib_retracement');
    rig.click(P1);
    rig.click(P2);
    const scene = paintedScene(rig);
    expect(scene.saveDepth()).toBe(0);
    const drawn = gather(scene.displayList());
    expect(drawn.segments.length).toBeGreaterThan(5);
    expect(drawn.texts.some((t) => t.text.startsWith('0.618 ('))).toBe(true);
    expect(
      scene.displayList().some((op) => op.op === 'fill' && op.args[0] === 'evenodd'),
      'backdrop bands filled even-odd',
    ).toBe(true);
  });

  it('gives way when two level labels would overlap, down the way the ratios grow', () => {
    // Levels a few px apart: each label shifts along `push` (down, for a rise) so they do not
    // overlap, and a higher ratio never lands above a lower one.
    const rig = new DrawingRig({ tools: FIB_TOOLS });
    const drawing: Drawing = {
      id: 'tight',
      tool: 'fib_retracement',
      anchors: [
        { time: 300 * HOUR, price: 260 },
        { time: 340 * HOUR, price: 261 },
      ],
    };
    rig.set([drawing]);
    const halo = withOpacity(rig.frame().theme.palette.surface, LABEL_HALO_ALPHA);
    const drawn = gather(paintedScene(rig).displayList());
    const inks = drawn.texts.filter((text) => text.color !== halo);
    expect(inks.length).toBeGreaterThanOrEqual(2);
    const [first, second] = inks;
    expect(first !== undefined && second !== undefined).toBe(true);
    if (first !== undefined && second !== undefined) {
      expect(second.y - first.y).toBeGreaterThanOrEqual(12);
    }
    inks.forEach((ink, index) => {
      const before = inks[index - 1];
      if (before !== undefined) expect(ink.y).toBeGreaterThanOrEqual(before.y);
    });
  });
});

// MARK: Property tests

describe('Fibonacci geometry properties', () => {
  it('active level lines sort monotonically in y and hitTest hits every level midpoint', () => {
    const data = bars(Array.from({ length: 10 }, () => 100));
    const ctx = testContext(data, false);
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 5, max: 9 }),
        fc.double({ min: 85, max: 115, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 85, max: 115, noNaN: true, noDefaultInfinity: true }),
        fc.boolean(),
        (b1, b2, p1, p2, reverse) => {
          if (Math.abs(p1 - p2) < 1) return;
          const style = defaultStyle('fib_retracement');
          style.fib.reverse = reverse;
          const drawing = buildDrawing('fib_retracement', 'p', [at(b1, p1), at(b2, p2)], style);
          expect(drawing).toBeDefined();
          if (drawing === undefined) return;
          const geom = FIB_RETRACEMENT.geometry(drawing, ctx);
          expect(geom).not.toBeNull();
          if (geom === null) return;

          // Every drawn level line spans [x(b1), x(b2)] and hits at its midpoint.
          const x1 = 50 + 100 * b1;
          const x2 = 50 + 100 * b2;
          for (const line of geom.styled) {
            expect(close(line.path[0].x, x1)).toBe(true);
            expect(close(line.path[1].x, x2)).toBe(true);
            const mid: Point = {
              x: (line.path[0].x + line.path[1].x) / 2,
              y: line.path[0].y,
            };
            expect(FIB_RETRACEMENT.hitTest(geom, mid, 1)).toBe(true);
          }

          // Reversing swaps level 0 and level 1 prices, moving asymmetric levels (0.236, 0.618).
          const start = reverse ? p2 : p1;
          const end = reverse ? p1 : p2;
          const y0236 = (120 - (end + (start - end) * 0.236)) * 10;
          const y0618 = (120 - (end + (start - end) * 0.618)) * 10;
          expect(geom.styled.some((line) => close(line.path[0].y, y0236))).toBe(true);
          expect(geom.styled.some((line) => close(line.path[0].y, y0618))).toBe(true);

          // Level y coordinates move monotonically with ratio in the direction of (end - start).
          for (let i = 1; i < geom.styled.length; i += 1) {
            const prevY = geom.styled[i - 1]?.path[0].y ?? 0;
            const currY = geom.styled[i]?.path[0].y ?? 0;
            if (start < end) {
              expect(currY).toBeGreaterThan(prevY);
            } else {
              expect(currY).toBeLessThan(prevY);
            }
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});
