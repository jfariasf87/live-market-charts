// Ported from DegenView src/ui/drawing/layer/line_tests.rs, src/ui/drawing/render.rs
// (`an_arrow_reads_out_only_the_statistics_that_are_on`) and the two trend-line tests of
// src/ui/drawing/layer/tests/mod.rs that need the real tool (GPL-3.0-only).
// Golden projection, hit-test, editing, readout, painting and property tests for the seven v1 line
// tools: trend line, ray, extended line, horizontal line, horizontal ray, vertical line, crossline.
import {
  type BarWindow,
  createProjection,
  type DisplayOp,
  type FrameFormat,
  type FrameTheme,
  fixedAdvanceMetrics,
  type Point,
  priceMap,
  RecordingContext,
  type Rect,
  timeIndex,
} from '@md/chart/api';
import { gather } from '@md/chart/testing';
import { dashPattern, packedCss, withOpacity } from '@md/chart/theme';
import { formatPrice, PRICE_FORMAT_AUTO } from '@md/core/chart/format';
import { pointDistance, rectContains, rectExpand } from '@md/core/drawing/geometry';
import { buildDrawing, withDrawingText } from '@md/core/drawing/model';
import { defaultStyle, packRgba, resolveDrawingStyle } from '@md/core/drawing/style';
import type { Candle } from '@md/protocol/base';
import type {
  Anchor,
  Drawing,
  DrawingStyle,
  LineStats,
  V1DrawingToolId,
} from '@md/protocol/drawing';
import { LINE_DASHES } from '@md/protocol/layout';
import { fc, v1Drawing } from '@md/testkit/arbitrary';
import { toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { barAccess, strokeTolerance, type ToolContext, type ToolSpec } from '../../api/index.ts';
import {
  anchorAt,
  edited,
  HALO_ALPHA,
  HALO_EXTRA_WIDTH,
  pointOf,
  strokeLook,
} from '../../framework/index.ts';
import { V1_TOOLS } from '../../registry/index.ts';
import {
  arrowReadout,
  arrowReadoutLines,
  CROSSLINE_TOOL,
  EXTENDED_LINE_TOOL,
  HORIZONTAL_LINE_TOOL,
  HORIZONTAL_RAY_TOOL,
  INVITATION,
  LINE_TOOL_SPECS,
  type LineGeometry,
  OFF_PLOT,
  RAY_TOOL,
  TREND_LINE_TOOL,
  VERTICAL_LINE_TOOL,
  withHeads,
} from './index.ts';
import { layoutLineText, TEXT_GAP, TEXT_PAD, textColor } from './text.ts';

type LineToolId = Extract<
  V1DrawingToolId,
  | 'trend_line'
  | 'ray'
  | 'extended_line'
  | 'horizontal_line'
  | 'horizontal_ray'
  | 'vertical_line'
  | 'crossline'
>;

const LINE_TOOLS_BY_ID: Readonly<Record<LineToolId, ToolSpec<LineGeometry>>> = {
  trend_line: TREND_LINE_TOOL,
  ray: RAY_TOOL,
  extended_line: EXTENDED_LINE_TOOL,
  horizontal_line: HORIZONTAL_LINE_TOOL,
  horizontal_ray: HORIZONTAL_RAY_TOOL,
  vertical_line: VERTICAL_LINE_TOOL,
  crossline: CROSSLINE_TOOL,
};

// Hand-checked fixture from DegenView `line_tests.rs`:
// 100 px per bar (bar i is centred on x = 50 + 100 i), prices 80..120 down a 400 px plot
// (y = (120 - price) * 10).
const PLOT: Rect = { x: 0, y: 0, width: 1000, height: 400 };

const TEST_THEME = {
  palette: {
    surface: '#111317',
    grid: '#22262f',
    text: '#f5f7fa',
    textSecondary: '#9aa3b2',
    border: '#2d333f',
    watermark: '#2d333f',
    crosshair: '#878787',
    gradientBottom: '#111317',
    fontFamily: 'Inter, sans-serif',
  },
  background: { top: '#111317', bottom: '#111317' },
  verticalGrid: null,
  horizontalGrid: null,
  paneSeparator: null,
  crosshair: { color: '#878787', width: 1, dash: 'dashed' },
  watermark: { mode: 'hidden', color: '#2d333f' },
  scaleText: '#9aa3b2',
  scaleLine: '#2d333f',
  priceFont: '11px Inter',
  timeFont: '10px Inter',
  up: '#30d158',
  down: '#ff453a',
  buttons: { navigation: 'always', pane: 'always' },
  ohlcReadout: true,
} as const satisfies FrameTheme;

const TEST_FORMAT: FrameFormat = {
  price: (value) => formatPrice(PRICE_FORMAT_AUTO, value),
  tag: (value) => formatPrice(PRICE_FORMAT_AUTO, value),
  time: (ms) => String(ms),
};

function makeBars(closes: readonly number[]): Float64Array {
  const candles: Candle[] = closes.map((close, index) => ({
    openTime: index * 60_000,
    closeTime: index * 60_000 + 59_999,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1,
  }));
  return toBarBlock(candles);
}

function makeContext(
  closes: readonly number[] = Array.from({ length: 10 }, () => 100),
  plot: Rect = PLOT,
): ToolContext {
  const block = makeBars(closes);
  const window: BarWindow = {
    start: 0,
    end: closes.length,
    lead: 0,
    slots: 10,
    slotWidth: 100,
    reserved: 0,
  };
  return {
    projection: createProjection({
      plot,
      window,
      times: timeIndex(block),
      main: priceMap({ mode: 'regular', minimum: 80, maximum: 120, top: 0, height: 400, low: 80 }),
      panes: [],
    }),
    plot,
    bars: barAccess(block),
    magnet: 'off',
    coarse: false,
    format: TEST_FORMAT,
    theme: TEST_THEME,
    measure: fixedAdvanceMetrics,
  };
}

/** An anchor at bar `bar` and `price`: x = 50 + 100 * bar, y = (120 - price) * 10. */
function at(bar: number, price: number): Anchor {
  return { time: bar * 60_000, price };
}

function near(a: Point, b: Point): boolean {
  return pointDistance(a, b) < 0.05;
}

function builtWith(
  tool: LineToolId,
  anchors: readonly Anchor[],
  style: DrawingStyle,
  ctx = makeContext(),
): LineGeometry {
  const drawing = buildDrawing(tool, 'd1', anchors, style);
  if (drawing === undefined) throw new Error(`expected drawing for ${tool}`);
  const geometry = LINE_TOOLS_BY_ID[tool].geometry(drawing, ctx);
  if (geometry === null) throw new Error(`expected geometry for ${tool}`);
  return geometry;
}

function built(tool: LineToolId, anchors: readonly Anchor[], ctx = makeContext()): LineGeometry {
  return builtWith(tool, anchors, defaultStyle(tool), ctx);
}

function notDrawn(tool: LineToolId, anchors: readonly Anchor[], ctx = makeContext()): boolean {
  const drawing = buildDrawing(tool, 'd1', anchors, defaultStyle(tool));
  if (drawing === undefined) throw new Error(`expected drawing for ${tool}`);
  return LINE_TOOLS_BY_ID[tool].geometry(drawing, ctx) === null;
}

function onlyLine(geometry: LineGeometry): readonly [Point, Point] {
  expect(geometry.lines).toHaveLength(1);
  const [line] = geometry.lines;
  const [from, to] = line ?? [];
  if (from === undefined || to === undefined) throw new Error('expected 2-point line');
  return [from, to];
}

describe('DegenView line_tests.rs golden ports (the 7 line tools)', () => {
  it('a_ray_runs_from_its_origin_through_its_second_point_to_the_edge', () => {
    // (150, 200) -> (350, 100): up and to the right, half a pixel up per pixel across.
    const screen = built('ray', [at(1, 100), at(3, 110)]);
    const [from, to] = onlyLine(screen);
    expect(near(from, { x: 150, y: 200 })).toBe(true);
    expect(near(to, { x: 550, y: 0 })).toBe(true);
    expect(near(screen.handles[0] as Point, { x: 150, y: 200 })).toBe(true);
    expect(near(screen.handles[1] as Point, { x: 350, y: 100 })).toBe(true);

    // Drawn the other way it runs the other way: the direction is origin to second point.
    const back = built('ray', [at(3, 110), at(1, 100)]);
    const [backFrom, backTo] = onlyLine(back);
    expect(near(backFrom, { x: 350, y: 100 })).toBe(true);
    expect(backTo.x === 0 || backTo.y === 400).toBe(true);
  });

  it('an_extended_line_runs_edge_to_edge_through_both_anchors', () => {
    const screen = built('extended_line', [at(1, 100), at(3, 110)]);
    const [from, to] = onlyLine(screen);
    expect(near(from, { x: 0, y: 275 })).toBe(true);
    expect(near(to, { x: 550, y: 0 })).toBe(true);
    // The handles stay on the anchors, not on the ends of the visible line.
    expect(near(screen.handles[0] as Point, { x: 150, y: 200 })).toBe(true);
    expect(near(screen.handles[1] as Point, { x: 350, y: 100 })).toBe(true);
  });

  it('an_extended_line_far_from_its_anchors_is_still_found_and_a_missing_one_is_not_drawn', () => {
    // Anchors far to the left and below, the line still crossing the plot.
    const screen = built('extended_line', [at(-40, 80), at(-30, 90)]);
    expect(screen.lines).toHaveLength(1);
    const [from, to] = onlyLine(screen);
    const padded = rectExpand(PLOT, 0.01);
    expect(rectContains(padded, from) && rectContains(padded, to)).toBe(true);
    // Hit-testing follows the visible line, not the far-off anchors.
    const mid: Point = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    expect(EXTENDED_LINE_TOOL.hitTest(screen, mid, 6)).toBe(true);
    // A line that passes beside the plot is not drawn at all.
    const beside = built('extended_line', [at(-40, 80), at(-40, 120)]);
    expect(beside.lines).toHaveLength(0);
    expect(EXTENDED_LINE_TOOL.hitTest(beside, { x: 500, y: 200 }, 6)).toBe(false);
  });

  it('a_horizontal_line_spans_the_plot_at_its_price_whatever_its_time', () => {
    const screen = built('horizontal_line', [at(5, 100)]);
    const [from, to] = onlyLine(screen);
    expect(near(from, { x: 0, y: 200 }) && near(to, { x: 1000, y: 200 })).toBe(true);
    expect(screen.tags).toHaveLength(1);
    expect(screen.tags[0]?.axis).toBe('price');
    expect(screen.tags[0]?.value).toBe(100);
    // Out of the price range there is nothing on the plot to build, or to tag on the axis.
    expect(notDrawn('horizontal_line', [at(5, 500)])).toBe(true);
  });

  it('a_horizontal_ray_starts_at_its_origin_and_never_runs_left', () => {
    const screen = built('horizontal_ray', [at(3, 100)]);
    const [from, to] = onlyLine(screen);
    expect(near(from, { x: 350, y: 200 }) && near(to, { x: 1000, y: 200 })).toBe(true);
    expect(near(screen.handles[0] as Point, { x: 350, y: 200 })).toBe(true);
    // An origin off to the left starts at the plot's edge.
    const left = built('horizontal_ray', [at(-5, 100)]);
    expect(near(onlyLine(left)[0], { x: 0, y: 200 })).toBe(true);
    expect(left.handles).toHaveLength(0);
    // An origin past the right edge draws nothing.
    expect(notDrawn('horizontal_ray', [at(30, 100)])).toBe(true);
  });

  it('a_vertical_line_spans_the_plot_at_its_time', () => {
    const screen = built('vertical_line', [at(2, 100)]);
    const [from, to] = onlyLine(screen);
    expect(near(from, { x: 250, y: 0 }) && near(to, { x: 250, y: 400 })).toBe(true);
    expect(screen.tags).toHaveLength(1);
    expect(screen.tags[0]?.axis).toBe('time');
    expect(screen.tags[0]?.value).toBe(120_000);
    expect(screen.text).toEqual({ kind: 'column', x: 250, top: 0, bottom: 400 });
  });

  it('a_crossline_is_two_lines_through_one_handle', () => {
    const screen = built('crossline', [at(2, 100)]);
    expect(screen.lines).toHaveLength(2);
    expect(
      near(screen.lines[0]?.[0] as Point, { x: 0, y: 200 }) &&
        near(screen.lines[0]?.[1] as Point, { x: 1000, y: 200 }),
    ).toBe(true);
    expect(
      near(screen.lines[1]?.[0] as Point, { x: 250, y: 0 }) &&
        near(screen.lines[1]?.[1] as Point, { x: 250, y: 400 }),
    ).toBe(true);
    expect(screen.handles).toHaveLength(1);
    expect(near(screen.handles[0] as Point, { x: 250, y: 200 })).toBe(true);
    expect(screen.tags).toHaveLength(2);
    // Both arms can be picked.
    expect(CROSSLINE_TOOL.hitTest(screen, { x: 700, y: 200 }, 6)).toBe(true);
    expect(CROSSLINE_TOOL.hitTest(screen, { x: 250, y: 30 }, 6)).toBe(true);
    expect(CROSSLINE_TOOL.hitTest(screen, { x: 700, y: 120 }, 6)).toBe(false);
  });

  it('a_texted_line_puts_its_text_along_the_visible_stretch', () => {
    const builtDrawing = buildDrawing(
      'trend_line',
      'd1',
      [at(1, 100), at(3, 110)],
      defaultStyle('trend_line'),
    );
    if (builtDrawing === undefined) throw new Error('expected drawing');
    const drawing = withDrawingText(builtDrawing, 'support');
    const screen = TREND_LINE_TOOL.geometry(drawing, makeContext());
    expect(screen?.text?.kind).toBe('line');
    if (screen?.text?.kind !== 'line') return;
    expect(near(screen.text.from, { x: 150, y: 200 })).toBe(true);
    expect(near(screen.text.to, { x: 350, y: 100 })).toBe(true);
  });

  it('a_horizontal_line_slides_along_its_price_and_a_vertical_one_along_its_time', () => {
    const ctx = makeContext();
    const horizontal = buildDrawing(
      'horizontal_line',
      'h1',
      [at(4, 100)],
      defaultStyle('horizontal_line'),
    );
    if (horizontal === undefined) throw new Error('expected horizontal');
    const movedH = edited(
      horizontal,
      { kind: 'anchor', index: 0 },
      { x: 500, y: 200 },
      { x: 800, y: 250 },
      anchorAt({ x: 800, y: 250 }, ctx),
      ctx,
      HORIZONTAL_LINE_TOOL,
      HORIZONTAL_LINE_TOOL.geometry(horizontal, ctx),
    );
    expect(movedH.anchors[0]?.time).toBe(horizontal.anchors[0]?.time);
    expect(Math.abs((movedH.anchors[0]?.price ?? 0) - 95)).toBeLessThan(1e-3);

    const vertical = buildDrawing(
      'vertical_line',
      'v1',
      [at(4, 100)],
      defaultStyle('vertical_line'),
    );
    if (vertical === undefined) throw new Error('expected vertical');
    const movedV = edited(
      vertical,
      { kind: 'anchor', index: 0 },
      { x: 450, y: 200 },
      { x: 650, y: 50 },
      anchorAt({ x: 650, y: 50 }, ctx),
      ctx,
      VERTICAL_LINE_TOOL,
      VERTICAL_LINE_TOOL.geometry(vertical, ctx),
    );
    expect(movedV.anchors[0]?.price).toBe(100);
    expect(movedV.anchors[0]?.time).toBe(360_000);
  });
});

describe('DegenView render.rs ArrowReadout golden port', () => {
  it('an_arrow_reads_out_only_the_statistics_that_are_on', () => {
    const formatAuto = (value: number): string => formatPrice(PRICE_FORMAT_AUTO, value);
    const up = arrowReadout(100, 110, 11, 10, 36_000, { x: 0, y: 100 }, { x: 100, y: 0 });
    expect(Math.abs(up.angleDeg - 45)).toBeLessThan(1e-3);
    expect(arrowReadoutLines(up, resolveDrawingStyle().stats, formatAuto)).toEqual([]);

    const all: LineStats = {
      priceRange: true,
      percent: true,
      bars: true,
      time: true,
      distance: true,
      angle: true,
    };
    expect(arrowReadoutLines(up, all, formatAuto)).toEqual([
      '+10.00 (+10.00%)',
      '11 bars · 10h',
      '+10 periods · 45°',
    ]);

    expect(arrowReadoutLines(up, { percent: true }, formatAuto)).toEqual(['+10.00%']);

    // Pointing back and down: negative periods, an angle in the third quadrant.
    const back = arrowReadout(110, 100, 3, -2, 30, { x: 100, y: 0 }, { x: 0, y: 100 });
    expect(Math.abs(back.angleDeg + 135)).toBeLessThan(1e-3);
    const lines = arrowReadoutLines(back, all, formatAuto);
    expect(lines[0]?.startsWith('-10')).toBe(true);
    expect(lines[1]).toBe('3 bars');
    expect(lines[2]?.startsWith('-2 periods')).toBe(true);

    // A zero-length arrow has a defined angle.
    const dot = arrowReadout(1, 1, 1, 0, 0, { x: 0, y: 0 }, { x: 0, y: 0 });
    expect(dot.angleDeg).toBe(0);
  });
});

describe('line painting, extras and edge cases', () => {
  it('registers all seven line tools in V1_TOOLS', () => {
    expect(LINE_TOOL_SPECS.map((spec) => spec.id)).toEqual([
      'trend_line',
      'ray',
      'extended_line',
      'horizontal_line',
      'horizontal_ray',
      'vertical_line',
      'crossline',
    ]);
    for (const spec of LINE_TOOL_SPECS) {
      expect(V1_TOOLS.get(spec.id)).toBe(spec);
    }
    expect(TREND_LINE_TOOL.handlesOnHover).toBe(true);
    expect(RAY_TOOL.handlesOnHover).toBeUndefined();
    expect(EXTENDED_LINE_TOOL.handlesOnHover).toBeUndefined();
  });

  it('draws arrowheads only on un-extended, un-clipped ends and hit-tests them', () => {
    const ctx = makeContext();
    const style: DrawingStyle = {
      ...defaultStyle('trend_line'),
      headStart: 'arrow',
      headEnd: 'arrow',
    };
    const drawing = buildDrawing('trend_line', 't1', [at(1, 100), at(3, 110)], style);
    if (drawing === undefined) throw new Error('expected drawing');
    const geom = TREND_LINE_TOOL.geometry(drawing, ctx);
    if (geom === null) throw new Error('expected geometry');
    expect(geom.solids).toHaveLength(2);
    // Arrowhead tip hits body even when pulled back from the shaft.
    expect(TREND_LINE_TOOL.hitTest(geom, { x: 350, y: 100 }, 1)).toBe(true);

    // Extending right suppresses the end arrowhead while keeping the start arrowhead.
    const rayDrawing = buildDrawing('ray', 'r1', [at(1, 100), at(3, 110)], {
      ...style,
      extendRight: true,
    });
    if (rayDrawing === undefined) throw new Error('expected ray');
    const rayGeom = RAY_TOOL.geometry(rayDrawing, ctx);
    expect(rayGeom?.solids).toHaveLength(1);

    // Paint with halo and confirm balanced save/restore and filled triangles.
    const rec = new RecordingContext();
    TREND_LINE_TOOL.paint(
      rec,
      geom,
      drawing,
      { selected: true, hovered: true, preview: false },
      ctx,
    );
    expect(rec.saveDepth()).toBe(0);
    expect(rec.displayList().filter((op) => op.op === 'fill').length).toBeGreaterThanOrEqual(2);
  });

  it('withHeads handles short segments without inverting or producing NaN', () => {
    const { path, heads } = withHeads(
      [
        { x: 10, y: 10 },
        { x: 15, y: 10 },
      ],
      'arrow',
      'arrow',
      4,
    );
    expect(heads).toHaveLength(2);
    expect(path.every((pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y))).toBe(true);
  });

  it('paints middle dot, end price labels and stats cards when enabled', () => {
    const ctx = makeContext();
    const style: DrawingStyle = {
      ...defaultStyle('trend_line'),
      middlePoint: true,
      priceLabels: true,
      stats: { priceRange: true, percent: true, bars: true, alwaysShow: false },
    };
    const drawing = buildDrawing('trend_line', 't2', [at(1, 100), at(3, 110)], style);
    if (drawing === undefined) throw new Error('expected drawing');
    const geom = TREND_LINE_TOOL.geometry(drawing, ctx);
    if (geom === null) throw new Error('expected geometry');
    expect(geom.middleDot).toEqual({ x: 250, y: 150 });

    // Unselected: price labels + middle dot show, stats card does not (alwaysShow = false).
    const unselected = new RecordingContext();
    TREND_LINE_TOOL.paint(
      unselected,
      geom,
      drawing,
      { selected: false, hovered: false, preview: false },
      ctx,
    );
    const unselectedTexts = gather(unselected.displayList()).texts.map((t) => t.text);
    expect(unselectedTexts).toEqual(['100.00', '110.00']);
    expect(unselected.displayList().filter((op) => op.op === 'arc')).toHaveLength(1);
    expect(unselected.saveDepth()).toBe(0);

    // Selected: stats card appears too.
    const selected = new RecordingContext();
    TREND_LINE_TOOL.paint(
      selected,
      geom,
      drawing,
      { selected: true, hovered: false, preview: false },
      ctx,
    );
    const selectedTexts = gather(selected.displayList()).texts.map((t) => t.text);
    expect(selectedTexts).toContain('+10.00 (+10.00%)');
    expect(selectedTexts).toContain('3 bars');
    expect(selected.saveDepth()).toBe(0);
  });

  it('paints inline text, wrapped long text, hidden text and the Add text invitation', () => {
    const ctx = makeContext();
    const base = buildDrawing(
      'horizontal_line',
      'h1',
      [at(2, 100)],
      defaultStyle('horizontal_line'),
    );
    if (base === undefined) throw new Error('expected drawing');

    // Empty text: selected paints the "Add text" invitation; unselected paints no text.
    const geomEmpty = HORIZONTAL_LINE_TOOL.geometry(base, ctx);
    if (geomEmpty === null) throw new Error('expected geometry');
    const recUnselected = new RecordingContext();
    HORIZONTAL_LINE_TOOL.paint(
      recUnselected,
      geomEmpty,
      base,
      { selected: false, hovered: false, preview: false },
      ctx,
    );
    expect(gather(recUnselected.displayList()).texts).toEqual([]);

    const recSelected = new RecordingContext();
    HORIZONTAL_LINE_TOOL.paint(
      recSelected,
      geomEmpty,
      base,
      { selected: true, hovered: false, preview: false },
      ctx,
    );
    expect(gather(recSelected.displayList()).texts.map((t) => t.text)).toEqual([INVITATION]);
    expect(geomEmpty.textBox).not.toBeNull();

    // Long multiline text wraps across multiple fillText calls without crashing.
    const longText = `${'support level '.repeat(12)}\nsecond line`;
    const withLong = withDrawingText(base, longText);
    const geomLong = HORIZONTAL_LINE_TOOL.geometry(withLong, ctx);
    if (geomLong === null) throw new Error('expected geometry');
    const recLong = new RecordingContext();
    HORIZONTAL_LINE_TOOL.paint(
      recLong,
      geomLong,
      withLong,
      { selected: false, hovered: false, preview: false },
      ctx,
    );
    expect(gather(recLong.displayList()).texts.length).toBeGreaterThanOrEqual(3);
    expect(recLong.saveDepth()).toBe(0);

    // hideText suppresses text unselected, shows faint when selected.
    const hidden: Drawing = { ...withLong, style: { ...withLong.style, hideText: true } };
    const geomHidden = HORIZONTAL_LINE_TOOL.geometry(hidden, ctx);
    if (geomHidden === null) throw new Error('expected geometry');
    const recHideOff = new RecordingContext();
    HORIZONTAL_LINE_TOOL.paint(
      recHideOff,
      geomHidden,
      hidden,
      { selected: false, hovered: false, preview: false },
      ctx,
    );
    expect(gather(recHideOff.displayList()).texts).toEqual([]);
    const recHideOn = new RecordingContext();
    HORIZONTAL_LINE_TOOL.paint(
      recHideOn,
      geomHidden,
      hidden,
      { selected: true, hovered: false, preview: false },
      ctx,
    );
    expect(gather(recHideOn.displayList()).texts.length).toBeGreaterThan(0);
  });

  it('paints vertical line column text in vertical and horizontal orientations', () => {
    const ctx = makeContext();
    const vertical = withDrawingText(
      buildDrawing('vertical_line', 'v1', [at(2, 100)], defaultStyle('vertical_line')) as Drawing,
      'FOMC',
    );
    const geomVert = VERTICAL_LINE_TOOL.geometry(vertical, ctx);
    if (geomVert === null) throw new Error('expected geometry');
    const recVert = new RecordingContext();
    VERTICAL_LINE_TOOL.paint(
      recVert,
      geomVert,
      vertical,
      { selected: false, hovered: false, preview: false },
      ctx,
    );
    expect(recVert.displayList().some((op) => op.op === 'rotate')).toBe(true);
    expect(gather(recVert.displayList()).texts.map((t) => t.text)).toEqual(['FOMC']);

    const horizText: Drawing = {
      ...vertical,
      style: { ...vertical.style, text: { ...vertical.style?.text, orientation: 'horizontal' } },
    };
    const geomHoriz = VERTICAL_LINE_TOOL.geometry(horizText, ctx);
    if (geomHoriz === null) throw new Error('expected geometry');
    const recHoriz = new RecordingContext();
    VERTICAL_LINE_TOOL.paint(
      recHoriz,
      geomHoriz,
      horizText,
      { selected: false, hovered: false, preview: false },
      ctx,
    );
    expect(recHoriz.displayList().some((op) => op.op === 'rotate')).toBe(false);
    expect(recHoriz.saveDepth()).toBe(0);
  });

  it('handles degenerate, coincident, non-finite and OFF_PLOT boundary states cleanly', () => {
    const ctx = makeContext();
    // Coincident two-point line: no segment drawn, handles remain.
    const same: Drawing = { id: 'z', tool: 'trend_line', anchors: [at(2, 100), at(2, 100)] };
    const geomSame = TREND_LINE_TOOL.geometry(same, ctx);
    expect(geomSame).not.toBeNull();
    expect(geomSame?.lines).toEqual([]);
    expect(geomSame?.handles).toHaveLength(2);
    expect(geomSame !== null && TREND_LINE_TOOL.hitTest(geomSame, { x: 250, y: 200 }, 6)).toBe(
      false,
    );

    // Non-finite anchor returns null for every tool.
    const badAnchor: Anchor = { time: 60_000, price: Number.NaN };
    expect(
      TREND_LINE_TOOL.geometry(
        { id: 'b', tool: 'trend_line', anchors: [badAnchor, at(2, 100)] },
        ctx,
      ),
    ).toBeNull();
    expect(
      HORIZONTAL_LINE_TOOL.geometry(
        { id: 'b', tool: 'horizontal_line', anchors: [badAnchor] },
        ctx,
      ),
    ).toBeNull();
    expect(
      VERTICAL_LINE_TOOL.geometry({ id: 'b', tool: 'vertical_line', anchors: [badAnchor] }, ctx),
    ).toBeNull();
    expect(
      CROSSLINE_TOOL.geometry({ id: 'b', tool: 'crossline', anchors: [badAnchor] }, ctx),
    ).toBeNull();

    // Horizontal line within OFF_PLOT (12 px) above top edge (y = -10 => price 121) is still built
    // without an axis tag; beyond OFF_PLOT (y = -20 => price 122) is null.
    const nearEdge = built('horizontal_line', [at(2, 121)]);
    expect(nearEdge.lines).toHaveLength(1);
    expect(nearEdge.tags).toEqual([]);
    expect(notDrawn('horizontal_line', [at(2, 122)])).toBe(true);
    expect(OFF_PLOT).toBe(12);
  });
});

describe('line tools properties', () => {
  const ctx = makeContext();
  const inRangeAnchor = fc.record({
    time: fc.integer({ min: -300_000, max: 900_000 }),
    price: fc.double({ min: 60, max: 140, noNaN: true, noDefaultInfinity: true }),
  });

  it('visible line segments always hit at their midpoints and stay monotonic with tolerance', () => {
    const twoPointId = fc.constantFrom<LineToolId>('trend_line', 'ray', 'extended_line');
    fc.assert(
      fc.property(twoPointId, inRangeAnchor, inRangeAnchor, (tool, a, b) => {
        const drawing: Drawing = { id: 'p', tool, anchors: [a, b], style: defaultStyle(tool) };
        const spec = LINE_TOOLS_BY_ID[tool];
        const geom = spec.geometry(drawing, ctx);
        if (geom === null) return;
        const paddedPlot = rectExpand(PLOT, 1e-4);
        for (const segment of geom.lines) {
          const [start, end] = segment;
          if (start === undefined || end === undefined) continue;
          expect(rectContains(paddedPlot, start)).toBe(true);
          expect(rectContains(paddedPlot, end)).toBe(true);
          const mid: Point = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
          expect(spec.hitTest(geom, mid, 0.5)).toBe(true);
          expect(spec.hitTest(geom, mid, 6)).toBe(true);
          // Far outside the plot and bounds never hits.
          expect(spec.hitTest(geom, { x: -10_000, y: -10_000 }, 6)).toBe(false);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('Shift angle constraint snaps to exact 45-degree multiples and preserves length', () => {
    const ptArb = fc.record({
      x: fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
      y: fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
    });
    fc.assert(
      fc.property(ptArb, ptArb, (first, pointer) => {
        const dist = pointDistance(first, pointer);
        if (dist < 1e-2) return;
        for (const spec of [TREND_LINE_TOOL, RAY_TOOL, EXTENDED_LINE_TOOL]) {
          const unconstrained = spec.constrain?.([first], pointer, false);
          expect(unconstrained).toEqual(pointer);
          const snapped = spec.constrain?.([first], pointer, true);
          expect(snapped).toBeDefined();
          if (snapped === undefined) continue;
          expect(Math.abs(pointDistance(first, snapped) - dist)).toBeLessThan(1e-6);
          const angle = Math.atan2(snapped.y - first.y, snapped.x - first.x);
          const steps = angle / (Math.PI / 4);
          expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('every single-point line keeps its projected handle inside bounds and paints cleanly', () => {
    const singleId = fc.constantFrom<LineToolId>(
      'horizontal_line',
      'horizontal_ray',
      'vertical_line',
      'crossline',
    );
    fc.assert(
      fc.property(singleId, inRangeAnchor, (tool, anchor) => {
        const drawing: Drawing = { id: 's', tool, anchors: [anchor], style: defaultStyle(tool) };
        const spec = LINE_TOOLS_BY_ID[tool];
        const geom = spec.geometry(drawing, ctx);
        if (geom === null) return;
        for (const handle of spec.handles(geom)) {
          expect(rectContains(geom.bounds, handle)).toBe(true);
        }
        const rec = new RecordingContext();
        spec.paint(rec, geom, drawing, { selected: true, hovered: true, preview: false }, ctx);
        expect(rec.saveDepth()).toBe(0);
        // Bounds stays finite and non-negative in width/height.
        expect(geom.bounds.width).toBeGreaterThanOrEqual(0);
        expect(geom.bounds.height).toBeGreaterThanOrEqual(0);
      }),
      { numRuns: 150 },
    );
  });

  it('arbitrary v1 line drawings never throw during geometry, hitTest or paint and balance saveDepth', () => {
    const lineArb = fc.oneof(...LINE_TOOL_SPECS.map((spec) => v1Drawing({ tool: spec.id })));
    fc.assert(
      fc.property(lineArb, (drawing) => {
        const spec = LINE_TOOLS_BY_ID[drawing.tool as LineToolId];
        const geom = spec.geometry(drawing, ctx);
        if (geom === null) return;
        const p = pointOf(drawing.anchors[0] as Anchor, ctx);
        expect(typeof spec.hitTest(geom, p, 6)).toBe('boolean');
        const rec = new RecordingContext();
        spec.paint(rec, geom, drawing, { selected: true, hovered: false, preview: false }, ctx);
        expect(rec.saveDepth()).toBe(0);
      }),
      { numRuns: 100 },
    );
  });
});

// MARK: layer/tests/mod.rs, with the real trend line

describe('DegenView layer/tests/mod.rs trend-line ports', () => {
  it('an_extended_trend_line_is_hit_beyond_its_anchors_and_a_plain_one_is_not', () => {
    const ctx = makeContext();
    // `scale.y(100.0)`: the line's height.
    const y = 200;
    const beyond: Point = { x: PLOT.x + PLOT.width - 40, y: y + 1 };
    for (const [extend, hit] of [
      [false, false],
      [true, true],
    ] as const) {
      const style = { ...defaultStyle('trend_line'), extendRight: extend };
      const geometry = builtWith('trend_line', [at(0, 100), at(3, 100)], style, ctx);
      const tolerance = strokeTolerance(false, style.stroke.width);
      expect(TREND_LINE_TOOL.hitTest(geometry, beyond, tolerance), `extend_right ${extend}`).toBe(
        hit,
      );
    }
  });

  it('styled_trend_lines_paint_in_every_dash_and_extension', () => {
    const ctx = makeContext();
    for (const dash of LINE_DASHES) {
      for (const [left, right] of [
        [false, false],
        [true, false],
        [false, true],
        [true, true],
      ] as const) {
        const base = defaultStyle('trend_line');
        const style: DrawingStyle = {
          ...base,
          stroke: { ...base.stroke, dash, color: packRgba(255, 193, 7, 200) },
          extendLeft: left,
          extendRight: right,
        };
        const drawing = buildDrawing('trend_line', 'd1', [at(1, 99), at(4, 101)], style);
        if (drawing === undefined) throw new Error('a trend line');
        const geometry = TREND_LINE_TOOL.geometry(drawing, ctx);
        if (geometry === null) throw new Error('projected');
        // (150, 210) to (450, 190), run on to the plot's edges where it is extended.
        const [from, to] = onlyLine(geometry);
        expect(near(from, left ? { x: 0, y: 220 } : { x: 150, y: 210 }), `${dash} ${left}`).toBe(
          true,
        );
        expect(
          near(to, right ? { x: 1000, y: 190 - 550 / 15 } : { x: 450, y: 190 }),
          `${dash} ${right}`,
        ).toBe(true);
        const look = strokeLook(style);
        for (const emphasized of [false, true]) {
          const rec = new RecordingContext();
          TREND_LINE_TOOL.paint(
            rec,
            geometry,
            drawing,
            { selected: emphasized, hovered: emphasized, preview: false },
            ctx,
          );
          expect(rec.saveDepth()).toBe(0);
          const { segments } = gather(rec.displayList());
          const strokes = segments.filter((s) => s.width === look.width && s.color === look.color);
          expect(strokes, dash).toHaveLength(1);
          expect(strokes[0]?.dash, dash).toEqual([...(dashPattern(dash, look.width) ?? [])]);
          const halo = segments.filter((s) => s.width === look.width + HALO_EXTRA_WIDTH);
          expect(halo, `halo ${emphasized}`).toHaveLength(emphasized ? 1 : 0);
          if (emphasized) {
            expect(halo[0]?.color).toBe(withOpacity(look.color, HALO_ALPHA));
            expect(halo[0]?.dash).toEqual([]);
          }
        }
      }
    }
  });
});

// MARK: What the golden ports leave open, pinned to DegenView's code

/** The `roundRect` calls of a display list, as `[x, y, width, height]`. */
function cards(list: readonly DisplayOp[]): number[][] {
  return list
    .filter((op) => op.op === 'roundRect')
    .map((op) => (op.op === 'set' ? [] : op.args.slice(0, 4).map(Number)));
}

function painted(
  spec: ToolSpec<LineGeometry>,
  drawing: Drawing,
  state: { selected: boolean; hovered: boolean; preview: boolean },
  ctx = makeContext(),
): RecordingContext {
  const geometry = spec.geometry(drawing, ctx);
  if (geometry === null) throw new Error(`no geometry for ${drawing.tool}`);
  const rec = new RecordingContext();
  spec.paint(rec, geometry, drawing, state, ctx);
  expect(rec.saveDepth()).toBe(0);
  return rec;
}

function drawn(tool: LineToolId, anchors: readonly Anchor[], style: DrawingStyle): Drawing {
  const drawing = buildDrawing(tool, 'd1', anchors, style);
  if (drawing === undefined) throw new Error(`expected ${tool}`);
  return drawing;
}

function nearAll(points: readonly Point[] | undefined, expected: readonly Point[]): boolean {
  return (
    points !== undefined &&
    points.length === expected.length &&
    points.every((point, index) => near(point, expected[index] as Point))
  );
}

const IDLE = { selected: false, hovered: false, preview: false };
const SELECTED = { selected: true, hovered: false, preview: false };

describe('line shapes as line_shapes.rs and shape.rs build them', () => {
  it('arrowheads sit only on an anchored end, and the line stops short under them', () => {
    const base = defaultStyle('trend_line');
    const style: DrawingStyle = {
      ...base,
      stroke: { ...base.stroke, width: 2 },
      headStart: 'arrow',
      headEnd: 'arrow',
    };
    // A head is 8 + 2 * 2.5 = 13 px long and 6.5 either side; the line stops 0.8 of it short.
    const both = builtWith('trend_line', [at(1, 100), at(3, 100)], style);
    expect(
      nearAll(both.lines[0], [
        { x: 160.4, y: 200 },
        { x: 339.6, y: 200 },
      ]),
    ).toBe(true);
    expect(
      nearAll(both.solids[0], [
        { x: 350, y: 200 },
        { x: 337, y: 206.5 },
        { x: 337, y: 193.5 },
      ]),
    ).toBe(true);
    expect(
      nearAll(both.solids[1], [
        { x: 150, y: 200 },
        { x: 163, y: 193.5 },
        { x: 163, y: 206.5 },
      ]),
    ).toBe(true);
    // An end cut by the plot's edge has no anchor to carry its head.
    const clipped = builtWith('trend_line', [at(1, 100), at(12, 100)], style);
    expect(clipped.solids).toHaveLength(1);
    expect(near(clipped.solids[0]?.[0] as Point, { x: 150, y: 200 })).toBe(true);
    // A short line takes a head of 0.9 of its length, narrowed to match.
    const short = withHeads(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      'plain',
      'arrow',
      2,
    );
    expect(
      nearAll(short.path, [
        { x: 0, y: 0 },
        { x: 2.8, y: 0 },
      ]),
    ).toBe(true);
    expect(
      nearAll(short.heads[0], [
        { x: 10, y: 0 },
        { x: 1, y: 4.5 },
        { x: 1, y: -4.5 },
      ]),
    ).toBe(true);
  });

  it('the bounds hold everything drawn, grown by half the stroke and 8 px', () => {
    const style = defaultStyle('horizontal_line');
    const margin = style.stroke.width / 2 + 8;
    const { bounds } = builtWith('horizontal_line', [at(5, 100)], style);
    expect(bounds.x).toBeCloseTo(-margin, 6);
    expect(bounds.y).toBeCloseTo(200 - margin, 6);
    expect(bounds.width).toBeCloseTo(1000 + margin * 2, 6);
    expect(bounds.height).toBeCloseTo(margin * 2, 6);
  });

  it('a ray carries its text between its anchors, or along what shows of it', () => {
    const text = (anchors: readonly Anchor[]) =>
      RAY_TOOL.geometry(
        withDrawingText(drawn('ray', anchors, defaultStyle('ray')), 'note'),
        makeContext(),
      )?.text;
    const between = text([at(1, 100), at(3, 110)]);
    if (between?.kind !== 'line') throw new Error('text along the ray');
    expect(near(between.from, { x: 150, y: 200 }) && near(between.to, { x: 350, y: 100 })).toBe(
      true,
    );
    // Anchors left of the plot, the ray crossing its bottom-left corner: (0, 325) to (150, 400).
    const shown = text([at(-5, 110), at(-3, 100)]);
    if (shown?.kind !== 'line') throw new Error('text along what shows');
    expect(near(shown.from, { x: 0, y: 325 }) && near(shown.to, { x: 150, y: 400 })).toBe(true);
  });

  it('a level line is held in the middle of the plot, a vertical one halfway down', () => {
    const level = built('horizontal_line', [at(2, 100)]);
    expect(level.handles.map((h) => [h.x, h.y])).toEqual([[500, 200]]);
    const vertical = built('vertical_line', [at(2, 100)]);
    expect(vertical.handles.map((h) => [h.x, h.y])).toEqual([[250, 200]]);
  });

  it('a vertical line just past the plot is still built, without its tag', () => {
    // The plot ends at 945: bar 9 (x = 950) is within OFF_PLOT, bar 10 (x = 1050) is not.
    const ctx = makeContext(undefined, { x: 0, y: 0, width: 945, height: 400 });
    const near9 = built('vertical_line', [at(9, 100)], ctx);
    expect(onlyLine(near9).map((p) => [p.x, p.y])).toEqual([
      [950, 0],
      [950, 400],
    ]);
    expect(near9.tags).toEqual([]);
    expect(notDrawn('vertical_line', [at(10, 100)], ctx)).toBe(true);
  });

  it('axis tags follow the price and time label settings', () => {
    const tags = (tool: LineToolId, change: Partial<DrawingStyle>) =>
      builtWith(tool, [at(2, 100)], { ...defaultStyle(tool), ...change }).tags.map((t) => t.axis);
    expect(tags('vertical_line', { timeLabel: false })).toEqual([]);
    expect(tags('horizontal_line', { priceLabels: false })).toEqual([]);
    expect(tags('horizontal_ray', { priceLabels: false })).toEqual([]);
    expect(tags('crossline', {})).toEqual(['price', 'time']);
    expect(tags('crossline', { timeLabel: false })).toEqual(['price']);
    expect(tags('crossline', { priceLabels: false })).toEqual(['time']);
  });
});

describe('line painting as draw.rs paints it', () => {
  it('the halo and the stroke pattern of a level line', () => {
    const base = defaultStyle('horizontal_line');
    const style: DrawingStyle = { ...base, stroke: { ...base.stroke, dash: 'dotted' } };
    const drawing = drawn('horizontal_line', [at(2, 100)], style);
    const look = strokeLook(style);
    const hovered = gather(
      painted(HORIZONTAL_LINE_TOOL, drawing, { ...IDLE, hovered: true }).displayList(),
    ).segments;
    expect(hovered.map((s) => [s.width, s.color, s.dash])).toEqual([
      [look.width + HALO_EXTRA_WIDTH, withOpacity(look.color, HALO_ALPHA), []],
      [look.width, look.color, [...(dashPattern('dotted', look.width) ?? [])]],
    ]);
    const idle = gather(painted(HORIZONTAL_LINE_TOOL, drawing, IDLE).displayList()).segments;
    expect(idle).toHaveLength(1);
  });

  it('only a selected, unlocked, placed line invites text, faintly', () => {
    const style = defaultStyle('trend_line');
    const line = drawn('trend_line', [at(1, 100), at(3, 110)], style);
    const texts = (drawing: Drawing, state: typeof IDLE) =>
      gather(painted(TREND_LINE_TOOL, drawing, state).displayList()).texts;
    const invited = texts(line, SELECTED);
    expect(invited.map((t) => [t.text, t.color])).toEqual([
      [INVITATION, textColor(resolveDrawingStyle(style).text, true)],
    ]);
    expect(texts({ ...line, locked: true }, SELECTED)).toEqual([]);
    expect(texts(line, { ...SELECTED, preview: true })).toEqual([]);
    expect(texts(line, IDLE)).toEqual([]);
  });

  it('an invitation keeps 45 % of the alpha byte of its text, rounded down', () => {
    const text = resolveDrawingStyle(defaultStyle('trend_line')).text;
    expect(textColor({ ...text, color: 0x112233c8 }, false)).toBe(packedCss(0x112233c8));
    // 200 * 45 / 100 = 90 (0x5a); 255 * 45 / 100 = 114 (0x72).
    expect(textColor({ ...text, color: 0x112233c8 }, true)).toBe('#1122335a');
    expect(textColor({ ...text, color: 0x112233ff }, true)).toBe('#11223372');
  });

  it('end prices sit 8 px out from each end, on the side away from the other end', () => {
    const style: DrawingStyle = { ...defaultStyle('trend_line'), priceLabels: true };
    const rec = painted(
      TREND_LINE_TOOL,
      drawn('trend_line', [at(1, 100), at(3, 110)], style),
      IDLE,
    );
    // "100.00" in 10 px monospace is 36 px, a card 48 x 21. The start (150, 200) points away
    // from (350, 100): its card ends at (142.845, 203.578); the end's starts at (357.155, 96.422).
    const [start, end] = cards(rec.displayList());
    expect(start?.[0]).toBeCloseTo(142.845 - 48, 2);
    expect(start?.[1]).toBeCloseTo(203.578 - 10.5, 2);
    expect(start?.[2]).toBeCloseTo(48, 3);
    expect(end?.[0]).toBeCloseTo(357.155, 2);
    expect(end?.[1]).toBeCloseTo(96.422 - 10.5, 2);
    expect(gather(rec.displayList()).texts.map((t) => t.text)).toEqual(['100.00', '110.00']);
  });

  it('statistics shown always count signed periods beside the chosen end, away from the text', () => {
    const style: DrawingStyle = {
      ...defaultStyle('trend_line'),
      stats: { distance: true, alwaysShow: true, position: 'right' },
    };
    const card = (anchors: readonly Anchor[], state = IDLE) => {
      const rec = painted(TREND_LINE_TOOL, drawn('trend_line', anchors, style), state);
      return {
        texts: gather(rec.displayList()).texts.map((t) => t.text),
        cards: cards(rec.displayList()),
      };
    };
    // Rising to (350, 100): "+2 periods" (60 px, a card 72 x 21) hangs below its end.
    const rising = card([at(1, 100), at(3, 110)]);
    expect(rising.texts).toEqual(['+2 periods']);
    expect(rising.cards).toEqual([[314, 114, 72, 21]]);
    // Drawn back and down to (150, 200): "-2 periods", standing above its end.
    const falling = card([at(3, 110), at(1, 100)]);
    expect(falling.texts).toEqual(['-2 periods']);
    expect(falling.cards).toEqual([[114, 165, 72, 21]]);
    // Not always shown: only while selected.
    const selectedOnly: DrawingStyle = { ...style, stats: { distance: true, alwaysShow: false } };
    const line = drawn('trend_line', [at(1, 100), at(3, 110)], selectedOnly);
    expect(gather(painted(TREND_LINE_TOOL, line, IDLE).displayList()).texts).toEqual([]);
    const selected = gather(painted(TREND_LINE_TOOL, line, SELECTED).displayList()).texts;
    expect(selected.map((t) => t.text)).toEqual(['+2 periods', INVITATION]);
  });

  it('a level line drawn leftwards reads -180°, rightwards 0°', () => {
    const angle: LineStats = { angle: true };
    const right = arrowReadout(1, 1, 1, 0, 0, { x: 0, y: 0 }, { x: 10, y: 0 });
    expect(right.angleDeg).toBe(0);
    expect(arrowReadoutLines(right, angle, String)).toEqual(['0°']);
    const left = arrowReadout(1, 1, 1, 0, 0, { x: 10, y: 0 }, { x: 0, y: 0 });
    expect(arrowReadoutLines(left, angle, String)).toEqual(['-180°']);
  });
});

describe('text placed as draw_text places it', () => {
  const style = (text: Partial<ReturnType<typeof resolveDrawingStyle>['text']>) =>
    resolveDrawingStyle({ text: { size: 10, ...text } }).text;

  it('along a line it is read from the left end, whichever end was drawn first', () => {
    const layout = layoutLineText(
      { kind: 'line', from: { x: 350, y: 100 }, to: { x: 150, y: 200 } },
      'abc',
      style({ align: 'left', valign: 'middle', orientation: 'horizontal' }),
      'Inter',
      fixedAdvanceMetrics,
    );
    // 18 px wide: its centre is 5 + 9 px along from (150, 200) towards (350, 100).
    const along = TEXT_PAD + 9;
    const unit = { x: 200 / Math.hypot(200, 100), y: -100 / Math.hypot(200, 100) };
    expect(layout?.width).toBe(18);
    expect(
      near(layout?.center as Point, { x: 150 + unit.x * along, y: 200 + unit.y * along }),
    ).toBe(true);
  });

  it('above, on or below a level line', () => {
    const placed = (valign: 'top' | 'middle' | 'bottom') =>
      layoutLineText(
        { kind: 'line', from: { x: 0, y: 200 }, to: { x: 1000, y: 200 } },
        'abc',
        style({ align: 'center', valign, orientation: 'horizontal' }),
        'Inter',
        fixedAdvanceMetrics,
      );
    const top = placed('top');
    const lift = (top?.height ?? 0) / 2 + TEXT_GAP;
    expect(top?.center).toEqual({ x: 500, y: 200 - lift });
    expect(placed('middle')?.center).toEqual({ x: 500, y: 200 });
    expect(placed('bottom')?.center).toEqual({ x: 500, y: 200 + lift });
  });

  it('beside a vertical line, turned up it from the top', () => {
    const beside = (align: 'left' | 'right') =>
      layoutLineText(
        { kind: 'column', x: 250, top: 0, bottom: 400 },
        'abc',
        style({ align, valign: 'top', orientation: 'vertical' }),
        'Inter',
        fixedAdvanceMetrics,
      );
    const left = beside('left');
    const across = (left?.height ?? 0) / 2 + TEXT_GAP;
    // Turned, its 18 px run down the line from 5 px below the top.
    expect(left?.center).toEqual({ x: 250 - across, y: TEXT_PAD + 9 });
    expect(left?.angle).toBe(-Math.PI / 2);
    expect(beside('right')?.center).toEqual({ x: 250 + across, y: TEXT_PAD + 9 });
  });
});
