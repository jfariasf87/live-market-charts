// Ported from DegenView src/ui/drawing/layer/line_tests.rs, the channel and pitchfork tests
// (GPL-3.0-only). The geometry tests of src/ui/drawing/geometry/line/tests.rs are already ported in
// @md/core (drawing/geometry/line.test.ts, all seventeen, by their Rust names).
// Not ported: `a_flat_channel_has_a_level_edge_over_the_same_times`,
// `a_disjoint_channel_keeps_its_edges_parallel_with_their_own_times` and
// `a_flat_channels_level_edge_moves_in_price_only`, because the flat and the disjoint channel are
// not v1 tools (`flat_channel` and `disjoint_channel` are reserved ids, drawn by no row).
// Golden projection, hit-test, edit and paint tests for the parallel channel and the four
// pitchforks, then the tests that pin what line_shapes.rs, edit.rs and draw.rs do beyond them.
import {
  type BarWindow,
  createProjection,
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
import { dashPattern, opaque, packedCss, withOpacity } from '@md/chart/theme';
import { formatPrice, PRICE_FORMAT_AUTO } from '@md/core/chart/format';
import { channelOffset, pointDistance, rectContains, rectExpand } from '@md/core/drawing/geometry';
import { buildDrawing, withDrawingText } from '@md/core/drawing/model';
import {
  defaultStyle,
  PITCHFORK_VARIANTS,
  pitchforkVariantOfTool,
  resolveDrawingStyle,
  withAlpha,
} from '@md/core/drawing/style';
import type { Candle } from '@md/protocol/base';
import type { Anchor, Drawing, DrawingStyle, V1DrawingToolId } from '@md/protocol/drawing';
import type { LineDash } from '@md/protocol/layout';
import { fc, v1Drawing } from '@md/testkit/arbitrary';
import { toBarBlock } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import {
  barAccess,
  type DrawingPart,
  type PaintState,
  strokeTolerance,
  type ToolContext,
  type ToolSpec,
} from '../../api/index.ts';
import {
  anchorAt,
  edited,
  HALO_ALPHA,
  HALO_EXTRA_WIDTH,
  pointOf,
  strokeLook,
} from '../../framework/index.ts';
import { V1_TOOLS } from '../../registry/index.ts';
import { INVITATION } from '../lines/index.ts';
import { layoutLineText, textColor } from '../lines/text.ts';
import {
  CHANNEL_TOOL_SPECS,
  INSIDE_PITCHFORK,
  MODIFIED_SCHIFF_PITCHFORK,
  PARALLEL_CHANNEL,
  type ParallelChannelGeometry,
  PITCHFORK,
  type PitchforkGeometry,
  SCHIFF_PITCHFORK,
} from './index.ts';

// A fixed seed: every run checks the same values, so a failure reproduces.
fc.configureGlobal({ seed: 0x54_30_33 });

type ForkToolId = Extract<
  V1DrawingToolId,
  'pitchfork' | 'schiff_pitchfork' | 'modified_schiff_pitchfork' | 'inside_pitchfork'
>;

const FORK_SPECS: Readonly<Record<ForkToolId, ToolSpec<PitchforkGeometry>>> = {
  pitchfork: PITCHFORK,
  schiff_pitchfork: SCHIFF_PITCHFORK,
  modified_schiff_pitchfork: MODIFIED_SCHIFF_PITCHFORK,
  inside_pitchfork: INSIDE_PITCHFORK,
};
const FORK_TOOLS = Object.keys(FORK_SPECS) as ForkToolId[];

// The projection of DegenView's line_tests.rs: 100 px per bar (bar `i` is centred on
// x = 50 + 100 i), and prices 80 to 120 down a 400 px plot (y = (120 - price) * 10).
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

/** `scale` is the prices shown down the plot, `PriceScale::linear(low, high, 0, 400)`. */
function makeContext(
  scale: readonly [low: number, high: number] = [80, 120],
  measure: ToolContext['measure'] = fixedAdvanceMetrics,
): ToolContext {
  const block = makeBars(Array.from({ length: 10 }, () => 100));
  const window: BarWindow = { start: 0, end: 10, lead: 0, slots: 10, slotWidth: 100, reserved: 0 };
  return {
    projection: createProjection({
      plot: PLOT,
      window,
      times: timeIndex(block),
      main: priceMap({
        mode: 'regular',
        minimum: scale[0],
        maximum: scale[1],
        top: 0,
        height: 400,
        low: scale[0],
      }),
      panes: [],
    }),
    plot: PLOT,
    bars: barAccess(block),
    magnet: 'off',
    coarse: false,
    format: TEST_FORMAT,
    theme: TEST_THEME,
    measure,
  };
}

/** An anchor at bar `bar` and `price`: x = 50 + 100 * bar, y = (120 - price) * 10. */
function at(bar: number, price: number): Anchor {
  return { time: bar * 60_000, price };
}

function near(a: Point, b: Point): boolean {
  return pointDistance(a, b) < 0.05;
}

function vector(from: Point, to: Point): Point {
  return { x: to.x - from.x, y: to.y - from.y };
}

function cross(a: Point, b: Point): number {
  return a.x * b.y - a.y * b.x;
}

/** The area of a simple polygon, by the shoelace formula. */
function area(polygon: readonly Point[]): number {
  let twice = 0;
  polygon.forEach((from, index) => {
    const to = polygon[(index + 1) % polygon.length] as Point;
    twice += from.x * to.y - to.x * from.y;
  });
  return Math.abs(twice) / 2;
}

function allNear(actual: readonly Point[], expected: readonly Point[]): boolean {
  return actual.length === expected.length && actual.every((p, i) => near(p, expected[i] as Point));
}

// The three pivots of DegenView's `fork_points`: (150, 200), (350, 100), (550, 200).
const FORK_POINTS: readonly Anchor[] = [at(1, 100), at(3, 110), at(5, 100)];
// A channel's first edge (150, 200) to (350, 100), and a point on the second at (250, 250).
const CHANNEL_POINTS: readonly Anchor[] = [at(1, 100), at(3, 110), at(2, 95)];

function made(tool: V1DrawingToolId, anchors: readonly Anchor[], style: DrawingStyle): Drawing {
  const drawing = buildDrawing(tool, 'd1', anchors, style);
  if (drawing === undefined) throw new Error(`expected a ${tool}`);
  return drawing;
}

function channelOf(
  anchors: readonly Anchor[] = CHANNEL_POINTS,
  style: DrawingStyle = defaultStyle('parallel_channel'),
  ctx: ToolContext = makeContext(),
  text?: string,
): { drawing: Drawing; geometry: ParallelChannelGeometry; ctx: ToolContext } {
  const base = made('parallel_channel', anchors, style);
  const drawing = text === undefined ? base : withDrawingText(base, text);
  const geometry = PARALLEL_CHANNEL.geometry(drawing, ctx);
  if (geometry === null) throw new Error('expected a channel shape');
  return { drawing, geometry, ctx };
}

function forkOf(
  tool: ForkToolId,
  anchors: readonly Anchor[] = FORK_POINTS,
  style: DrawingStyle = defaultStyle(tool),
  ctx: ToolContext = makeContext(),
): { drawing: Drawing; geometry: PitchforkGeometry; ctx: ToolContext } {
  const drawing = made(tool, anchors, style);
  const geometry = FORK_SPECS[tool].geometry(drawing, ctx);
  if (geometry === null) throw new Error(`expected a ${tool} shape`);
  return { drawing, geometry, ctx };
}

function onlyLine(geometry: {
  readonly lines: readonly (readonly [Point, Point])[];
}): [Point, Point] {
  expect(geometry.lines).toHaveLength(1);
  const [line] = geometry.lines;
  if (line === undefined) throw new Error('expected a line');
  return [line[0], line[1]];
}

const IDLE: PaintState = { selected: false, hovered: false, preview: false };
const HOVERED: PaintState = { selected: false, hovered: true, preview: false };
const SELECTED: PaintState = { selected: true, hovered: false, preview: false };

function painted<G>(
  spec: ToolSpec<G>,
  shape: { geometry: G; drawing: Drawing; ctx: ToolContext },
  state: PaintState = IDLE,
): RecordingContext {
  const rec = new RecordingContext();
  spec.paint(rec, shape.geometry, shape.drawing, state, shape.ctx);
  expect(rec.saveDepth(), 'the context is left as it was').toBe(0);
  return rec;
}

/** One fill or stroke a painter made, in the colour, width and pattern it was made in. */
interface Mark {
  readonly op: 'fill' | 'stroke';
  readonly color: string;
  readonly width: number;
  readonly dash: readonly number[];
  readonly points: readonly Point[];
}

/** Every fill and stroke of a recording, in order. */
function marks(rec: RecordingContext): Mark[] {
  const out: Mark[] = [];
  let state = { fill: '', stroke: '', width: 1, dash: [] as number[] };
  const saved: (typeof state)[] = [];
  let points: Point[] = [];
  for (const entry of rec.displayList()) {
    if (entry.op === 'set') {
      if (entry.prop === 'fillStyle') state = { ...state, fill: String(entry.value) };
      if (entry.prop === 'strokeStyle') state = { ...state, stroke: String(entry.value) };
      if (entry.prop === 'lineWidth') state = { ...state, width: Number(entry.value) };
      continue;
    }
    if (entry.op === 'save') saved.push(state);
    else if (entry.op === 'restore') state = saved.pop() ?? state;
    else if (entry.op === 'setLineDash')
      state = { ...state, dash: (entry.args[0] as number[]) ?? [] };
    else if (entry.op === 'beginPath') points = [];
    else if (entry.op === 'moveTo' || entry.op === 'lineTo') {
      points.push({ x: Number(entry.args[0]), y: Number(entry.args[1]) });
    } else if (entry.op === 'fill' || entry.op === 'stroke') {
      out.push({
        op: entry.op,
        color: entry.op === 'fill' ? state.fill : state.stroke,
        width: state.width,
        dash: state.dash,
        points,
      });
    }
  }
  return out;
}

/** A number as the recording keeps it: to a thousandth. */
function shown(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

function shownPoints(points: readonly Point[]): Point[] {
  return points.map((p) => ({ x: shown(p.x), y: shown(p.y) }));
}

function edit(
  spec: ToolSpec,
  original: Drawing,
  part: DrawingPart,
  press: Point,
  pointer: Point,
  ctx: ToolContext,
): Drawing {
  return edited(
    original,
    part,
    press,
    pointer,
    anchorAt(pointer, ctx),
    ctx,
    spec,
    spec.geometry(original, ctx),
  );
}

/** `channel_width`: the vertical offset between a channel's edges, in pixels. */
function channelWidth(drawing: Drawing, ctx: ToolContext): number {
  const [pa, pb, pc] = drawing.anchors.map((anchor) => pointOf(anchor, ctx));
  return channelOffset(pa as Point, pb as Point, pc as Point).y;
}

// MARK: line_tests.rs, Channels

describe('DegenView line_tests.rs, channels', () => {
  it('a_parallel_channel_keeps_its_second_edge_parallel_at_a_price_offset', () => {
    // Edge one (150, 200) -> (350, 100). c at (250, 250) is 100 px below the edge at x = 250.
    const { geometry } = channelOf([at(1, 100), at(3, 110), at(2, 95)]);
    expect(geometry.lines).toHaveLength(2);
    expect(near(geometry.lines[1]?.[0] as Point, { x: 150, y: 300 })).toBe(true);
    expect(near(geometry.lines[1]?.[1] as Point, { x: 350, y: 200 })).toBe(true);
    const first = vector(geometry.lines[0]?.[0] as Point, geometry.lines[0]?.[1] as Point);
    const second = vector(geometry.lines[1]?.[0] as Point, geometry.lines[1]?.[1] as Point);
    expect(Math.abs(cross(first, second)), 'parallel').toBeLessThan(1e-3);
    // The middle line is halfway between them, and the fill is the region between.
    expect(geometry.styled).toHaveLength(1);
    expect(near(geometry.styled[0]?.path[0] as Point, { x: 150, y: 250 })).toBe(true);
    expect(geometry.fill).toHaveLength(4);
    // The handle on the second edge sits at its middle.
    expect(near(geometry.handles[2] as Point, { x: 250, y: 250 })).toBe(true);
  });

  it('a_parallel_channel_runs_on_with_its_extensions_and_stays_inside_the_plot', () => {
    const style: DrawingStyle = {
      ...defaultStyle('parallel_channel'),
      extendRight: true,
      extendLeft: true,
    };
    const { geometry } = channelOf([at(1, 100), at(3, 110), at(2, 95)], style);
    const padded = rectExpand(PLOT, 0.01);
    for (const line of geometry.lines) {
      expect(rectContains(padded, line[0]) && rectContains(padded, line[1])).toBe(true);
    }
    expect(geometry.fill.every((point) => rectContains(padded, point))).toBe(true);
    // Reversed and falling edges keep their offsets too.
    const falling = channelOf([at(3, 100), at(1, 110), at(2, 90)]).geometry;
    const first = vector(falling.lines[0]?.[0] as Point, falling.lines[0]?.[1] as Point);
    const second = vector(falling.lines[1]?.[0] as Point, falling.lines[1]?.[1] as Point);
    expect(Math.abs(cross(first, second))).toBeLessThan(1e-3);
  });

  it('dragging_a_channel_end_keeps_the_price_distance_between_its_edges', () => {
    const ctx = makeContext();
    const channel = made('parallel_channel', CHANNEL_POINTS, defaultStyle('parallel_channel'));
    const width = channelWidth(channel, ctx);
    expect(Math.abs(width - 100), `${width}`).toBeLessThan(0.1);
    // Drag the first end 50 px down: the edge swings, the distance stays.
    const moved = edit(
      PARALLEL_CHANNEL,
      channel,
      { kind: 'anchor', index: 0 },
      { x: 150, y: 200 },
      { x: 150, y: 250 },
      ctx,
    );
    expect(Math.abs(channelWidth(moved, ctx) - width)).toBeLessThan(0.1);
    expect(moved.anchors[2]?.time).toBe(channel.anchors[2]?.time);
    expect(moved.anchors[1]).toEqual(channel.anchors[1]);
    // So does dragging the other end, and moving the whole channel.
    const other = edit(
      PARALLEL_CHANNEL,
      channel,
      { kind: 'anchor', index: 1 },
      { x: 350, y: 100 },
      { x: 420, y: 40 },
      ctx,
    );
    expect(Math.abs(channelWidth(other, ctx) - width)).toBeLessThan(0.1);
    const whole = edit(
      PARALLEL_CHANNEL,
      channel,
      { kind: 'body' },
      { x: 250, y: 150 },
      { x: 300, y: 180 },
      ctx,
    );
    expect(Math.abs(channelWidth(whole, ctx) - width)).toBeLessThan(0.1);
  });

  it('the_handle_on_the_second_edge_changes_only_the_distance', () => {
    const ctx = makeContext();
    const channel = made('parallel_channel', CHANNEL_POINTS, defaultStyle('parallel_channel'));
    // Pull it 30 px up while the pointer wanders sideways: the distance shrinks by 30 and
    // the first edge, and where the second edge is anchored, do not move.
    const moved = edit(
      PARALLEL_CHANNEL,
      channel,
      { kind: 'anchor', index: 2 },
      { x: 250, y: 250 },
      { x: 400, y: 220 },
      ctx,
    );
    expect(Math.abs(channelWidth(moved, ctx) - 70)).toBeLessThan(0.1);
    expect(moved.anchors.slice(0, 2)).toEqual(channel.anchors.slice(0, 2));
    expect(moved.anchors[2]?.time).toBe(channel.anchors[2]?.time);
  });
});

// MARK: line_tests.rs, Pitchforks

describe('DegenView line_tests.rs, pitchforks', () => {
  it('a_pitchfork_draws_its_median_and_enabled_levels_on_both_sides', () => {
    const { geometry } = forkOf('pitchfork');
    // Origin P1; the handle runs to the middle of P2-P3, (450, 150), and on to two handles.
    const [from, to] = onlyLine(geometry);
    expect(near(from, { x: 150, y: 200 }), JSON.stringify(from)).toBe(true);
    expect(near(to, { x: 750, y: 100 }), JSON.stringify(to)).toBe(true);
    // Levels 0.5 and 1 on, each side: four lines, all parallel to the median.
    expect(geometry.styled).toHaveLength(4);
    const median = vector(from, to);
    for (const styled of geometry.styled) {
      const line = vector(styled.path[0], styled.path[1]);
      expect(Math.abs(cross(median, line)), 'parallel to the median').toBeLessThan(1e-2);
    }
    // Level 1 starts on P2 and P3.
    const starts = geometry.styled.map((styled) => styled.path[0]);
    expect(starts.some((start) => near(start, { x: 350, y: 100 }))).toBe(true);
    expect(starts.some((start) => near(start, { x: 550, y: 200 }))).toBe(true);
    // Five lines make four bands between them.
    expect(geometry.bands).toHaveLength(4);
    expect(geometry.bands.every((band) => band.polygon.length >= 3)).toBe(true);
    expect(geometry.handles).toHaveLength(3);
  });

  it('the_four_pitchforks_start_and_end_differently', () => {
    const medians = FORK_TOOLS.map((tool) => onlyLine(forkOf(tool).geometry));
    // Standard from P1; Schiff from P1's time at the price halfway to P2; Modified Schiff from
    // the middle of P1 and P2; Inside from there to P3.
    expect(near(medians[0]?.[0] as Point, { x: 150, y: 200 })).toBe(true);
    expect(near(medians[1]?.[0] as Point, { x: 150, y: 150 })).toBe(true);
    expect(near(medians[2]?.[0] as Point, { x: 250, y: 150 })).toBe(true);
    expect(near(medians[3]?.[0] as Point, { x: 250, y: 150 })).toBe(true);
    medians.forEach((one, index) => {
      for (const other of medians.slice(index + 1)) {
        expect(near(one[0], other[0]) && near(one[1], other[1]), `${one} ${other}`).toBe(false);
      }
    });
  });

  it('a_pitchfork_with_levels_off_is_just_its_median_and_extends_when_asked', () => {
    const base = defaultStyle('pitchfork');
    const off: DrawingStyle = {
      ...base,
      pitchforkLevels: base.pitchforkLevels.map((level) => ({
        ...level,
        line: { ...level.line, enabled: false },
      })),
    };
    const { geometry } = forkOf('pitchfork', FORK_POINTS, off);
    expect(geometry.lines).toHaveLength(1);
    expect(geometry.styled).toEqual([]);
    expect(geometry.bands).toEqual([]);
    const long = forkOf('pitchfork', FORK_POINTS, { ...off, extendRight: true }).geometry;
    const [, to] = onlyLine(long);
    expect(
      Math.abs(to.x - 1000) < 1e-6 || Math.abs(to.y) < 1e-6 || Math.abs(to.y - 400) < 1e-6,
      `runs to the plot's edge: ${JSON.stringify(to)}`,
    ).toBe(true);
  });

  it('a_pitchfork_is_unchanged_by_how_far_the_chart_is_zoomed', () => {
    // Squeeze the price axis to half: every construction keeps its ratios.
    const tall = forkOf(
      'pitchfork',
      FORK_POINTS,
      defaultStyle('pitchfork'),
      makeContext(),
    ).geometry;
    const squeezed = forkOf(
      'pitchfork',
      FORK_POINTS,
      defaultStyle('pitchfork'),
      makeContext([40, 160]),
    ).geometry;
    const fork = (geometry: PitchforkGeometry): number => {
      const handle = vector(geometry.lines[0]?.[0] as Point, geometry.lines[0]?.[1] as Point);
      const level = vector(
        geometry.styled[0]?.path[0] as Point,
        geometry.styled[0]?.path[1] as Point,
      );
      return cross(handle, level) / (handle.x * handle.x + handle.y * handle.y);
    };
    expect(
      Math.abs(fork(tall)) < 1e-3 && Math.abs(fork(squeezed)) < 1e-3,
      'levels stay parallel',
    ).toBe(true);
    // The pivots did move: the squeezed axis puts them at other heights.
    expect(near(tall.handles[1] as Point, squeezed.handles[1] as Point)).toBe(false);
  });
});

// MARK: The rows

describe('the channel rows', () => {
  it('are the five v1 channel and pitchfork tools, in V1_DRAWING_TOOL_IDS order, in V1_TOOLS', () => {
    expect(CHANNEL_TOOL_SPECS.map((spec) => spec.id)).toEqual([
      'parallel_channel',
      'pitchfork',
      'schiff_pitchfork',
      'modified_schiff_pitchfork',
      'inside_pitchfork',
    ]);
    for (const spec of CHANNEL_TOOL_SPECS) expect(V1_TOOLS.get(spec.id)).toBe(spec);
  });

  it('read the variant core maps each pitchfork id to', () => {
    // A row's construction is `fork(variant, ...)`: the same four as core's variants, by id.
    expect(FORK_TOOLS.map((tool) => pitchforkVariantOfTool(tool))).toEqual([...PITCHFORK_VARIANTS]);
  });

  it('give only the parallel channel text and its own edit, and no row grabs on hover or snaps', () => {
    for (const spec of CHANNEL_TOOL_SPECS) {
      expect(spec.handlesOnHover, spec.id).toBeUndefined();
      expect(spec.constrain, spec.id).toBeUndefined();
      expect(spec.tags, spec.id).toBeUndefined();
      expect(spec.anchorsFor, spec.id).toBeUndefined();
      expect(spec.textBox !== undefined, spec.id).toBe(spec.id === 'parallel_channel');
      expect(spec.edit !== undefined, spec.id).toBe(spec.id === 'parallel_channel');
    }
  });

  it('draw nothing for a drawing without its three anchors or with one off the end of the world', () => {
    const ctx = makeContext();
    for (const spec of CHANNEL_TOOL_SPECS) {
      for (const anchors of [[], [at(1, 100)], [at(1, 100), at(3, 110)]]) {
        expect(spec.geometry({ id: 'd1', tool: spec.id, anchors }, ctx), spec.id).toBeNull();
      }
      const far = { id: 'd1', tool: spec.id, anchors: [at(1, 100), at(3, 110), at(2, 1e300)] };
      expect(spec.geometry(far, ctx), spec.id).toBeNull();
      const ok = { ...far, anchors: [at(1, 100), at(3, 110), at(2, 95)] };
      expect(spec.geometry(ok, ctx), spec.id).not.toBeNull();
    }
  });
});

// MARK: What line_shapes.rs builds: the parallel channel

describe('a parallel channel as line_shapes.rs::parallel builds it', () => {
  it('has its handles on the first edge ends and the middle of the second edge', () => {
    const { geometry } = channelOf();
    expect(
      allNear(geometry.handles, [
        { x: 150, y: 200 },
        { x: 350, y: 100 },
        { x: 250, y: 250 },
      ]),
    ).toBe(true);
    expect(geometry.handles.map((h) => h.part)).toEqual([
      { kind: 'anchor', index: 0 },
      { kind: 'anchor', index: 1 },
      { kind: 'anchor', index: 2 },
    ]);
    expect(geometry.handles.every((h) => !h.control)).toBe(true);
  });

  it('puts the second edge a price offset from the first whichever side the third point is', () => {
    // c above the first edge: the offset is negative, and the second edge is above it.
    const above = channelOf([at(1, 100), at(3, 110), at(2, 115)]).geometry;
    expect(
      allNear(above.lines.flat(), [
        { x: 150, y: 200 },
        { x: 350, y: 100 },
        { x: 150, y: 100 },
        { x: 350, y: 0 },
      ]),
    ).toBe(true);
    // The middle line sits halfway between them, at ratio 0.5 of the offset.
    expect(near(above.styled[0]?.path[0] as Point, { x: 150, y: 150 })).toBe(true);
    expect(near(above.styled[0]?.path[1] as Point, { x: 350, y: 50 })).toBe(true);
  });

  it('draws the middle line and the extra levels that are on, each in its own look', () => {
    const base = defaultStyle('parallel_channel');
    const levels = base.channelLevels.map((level, index) => ({
      ratio: level.ratio,
      line: {
        enabled: index !== 1,
        color: 0x112233ff + index * 0x100,
        width: 3 + index,
        dash: index % 2 === 0 ? ('dotted' as const) : ('solid' as const),
      },
    }));
    const { geometry } = channelOf(CHANNEL_POINTS, {
      ...base,
      middleLine: { enabled: true, color: 0xaabbccff, width: 1.5, dash: 'dashed' },
      channelLevels: levels,
    });
    // The middle line first, then the levels in their list order; the 0.75 one is off.
    expect(geometry.styled.map((line) => [line.path[0].y, line.path[1].y])).toEqual([
      [250, 150],
      [225, 125],
      [175, 75],
      [325, 225],
    ]);
    expect(geometry.styled.map((line) => line.color)).toEqual([
      0xaabbccff, 0x112233ff, 0x112235ff, 0x112236ff,
    ]);
    expect(geometry.styled.map((line) => line.width)).toEqual([1.5, 3, 5, 6]);
    expect(geometry.styled.map((line) => line.dash)).toEqual([
      'dashed',
      'dotted',
      'dotted',
      'solid',
    ]);
    expect(geometry.styled.every((line) => line.path[0].x === 150 && line.path[1].x === 350)).toBe(
      true,
    );
  });

  it('draws no middle line when it is off, and none by default for the levels', () => {
    const base = defaultStyle('parallel_channel');
    expect(channelOf(CHANNEL_POINTS, base).geometry.styled).toHaveLength(1);
    const off: DrawingStyle = {
      ...base,
      middleLine: { ...base.middleLine, enabled: false },
    };
    expect(channelOf(CHANNEL_POINTS, off).geometry.styled).toEqual([]);
  });

  it('runs each edge on the way the style asks, to the plot edge, and cuts the fill to match', () => {
    const base = defaultStyle('parallel_channel');
    const right = channelOf(CHANNEL_POINTS, { ...base, extendRight: true }).geometry;
    expect(
      allNear(right.lines.flat(), [
        { x: 150, y: 200 },
        { x: 550, y: 0 },
        { x: 150, y: 300 },
        { x: 750, y: 0 },
      ]),
    ).toBe(true);
    expect(area(right.fill)).toBeCloseTo(50_000, 1);
    const left = channelOf(CHANNEL_POINTS, { ...base, extendLeft: true }).geometry;
    expect(
      allNear(left.lines.flat(), [
        { x: 0, y: 275 },
        { x: 350, y: 100 },
        { x: 0, y: 375 },
        { x: 350, y: 200 },
      ]),
    ).toBe(true);
    expect(area(left.fill)).toBeCloseTo(35_000, 1);
    const both = channelOf(CHANNEL_POINTS, {
      ...base,
      extendLeft: true,
      extendRight: true,
    }).geometry;
    expect(
      allNear(both.lines.flat(), [
        { x: 0, y: 275 },
        { x: 550, y: 0 },
        { x: 0, y: 375 },
        { x: 750, y: 0 },
      ]),
    ).toBe(true);
    expect(area(both.fill)).toBeCloseTo(65_000, 1);
    // Without extension the fill is the four corners the edges make.
    expect(area(channelOf().geometry.fill)).toBeCloseTo(20_000, 1);
  });

  it('runs the middle line and levels on as the edges, and no further', () => {
    const base = defaultStyle('parallel_channel');
    const { geometry } = channelOf(CHANNEL_POINTS, { ...base, extendRight: true });
    // The middle line (150, 250) -> slope -0.5 meets the top of the plot at x = 650.
    expect(
      allNear(geometry.styled[0]?.path ?? [], [
        { x: 150, y: 250 },
        { x: 650, y: 0 },
      ]),
    ).toBe(true);
  });

  it('builds no region, and still the handles, when the first edge has no length', () => {
    // Both ends on one point: no direction to run edges along, and no offset to the second.
    const dot: Drawing = {
      id: 'd1',
      tool: 'parallel_channel',
      anchors: [at(2, 100), at(2, 100), at(3, 95)],
    };
    const geometry = PARALLEL_CHANNEL.geometry(dot, makeContext());
    expect(geometry?.fill).toEqual([]);
    expect(geometry?.lines).toEqual([]);
    expect(geometry?.text).toBeNull();
    expect(geometry?.handles).toHaveLength(3);
    expect(near(geometry?.handles[2] as Point, { x: 250, y: 200 })).toBe(true);
  });

  it('offsets the second edge sideways by the perpendicular when the first is vertical', () => {
    // A vertical first edge has no price distance: the offset is the perpendicular one.
    const { geometry } = channelOf([at(2, 90), at(2, 110), at(4, 100)]);
    expect(
      allNear(geometry.lines.flat(), [
        { x: 250, y: 300 },
        { x: 250, y: 100 },
        { x: 450, y: 300 },
        { x: 450, y: 100 },
      ]),
    ).toBe(true);
  });

  it('is built when only the stretch beyond its anchors reaches the plot', () => {
    // Anchors far to the left and below, the edge passing the plot's top-left corner.
    const far = [at(-40, 80), at(-30, 90), at(-35, 70)];
    const none = channelOf(far, defaultStyle('parallel_channel')).geometry;
    expect(none.lines).toEqual([]);
    expect(none.fill).toEqual([]);
    expect(none.text).toBeNull();
    expect(none.textBox).toBeNull();
    // The anchors still have handles, and the bounds hold them.
    expect(none.handles).toHaveLength(3);
    expect(rectContains(none.bounds, none.handles[0] as Point)).toBe(true);
    const run = channelOf(far, { ...defaultStyle('parallel_channel'), extendRight: true }).geometry;
    expect(run.lines).toHaveLength(2);
    expect(
      allNear(run.lines[0] ?? [], [
        { x: 0, y: 5 },
        { x: 50, y: 0 },
      ]),
    ).toBe(true);
    // Its text follows the visible stretch of the first edge instead.
    expect(run.text?.kind).toBe('line');
    if (run.text?.kind !== 'line') return;
    expect(near(run.text.from, { x: 0, y: 5 }) && near(run.text.to, { x: 50, y: 0 })).toBe(true);
  });

  it('puts its text along the stretch between its anchors, left end first', () => {
    const { geometry } = channelOf(CHANNEL_POINTS, undefined, undefined, 'support');
    expect(geometry.text?.kind).toBe('line');
    if (geometry.text?.kind !== 'line') return;
    expect(near(geometry.text.from, { x: 150, y: 200 })).toBe(true);
    expect(near(geometry.text.to, { x: 350, y: 100 })).toBe(true);
    expect(geometry.textBox).not.toBeNull();
    expect(PARALLEL_CHANNEL.textBox?.(geometry)).toBe(geometry.textBox);
  });

  it('keeps its text between its anchors when the edges run on', () => {
    const style: DrawingStyle = {
      ...defaultStyle('parallel_channel'),
      extendLeft: true,
      extendRight: true,
    };
    const { geometry } = channelOf(CHANNEL_POINTS, style, undefined, 'support');
    expect(geometry.text?.kind).toBe('line');
    if (geometry.text?.kind !== 'line') return;
    expect(near(geometry.text.from, { x: 150, y: 200 })).toBe(true);
    expect(near(geometry.text.to, { x: 350, y: 100 })).toBe(true);
  });

  it('is not built when its second edge would lie off the end of the world', () => {
    // A first edge a millisecond wide and 200 px tall: the second edge is 36 million px away.
    const sliver: Drawing = {
      id: 'd1',
      tool: 'parallel_channel',
      anchors: [{ time: 120_000, price: 90 }, { time: 120_001, price: 110 }, at(5, 100)],
    };
    expect(PARALLEL_CHANNEL.geometry(sliver, makeContext())).toBeNull();
  });

  it('opens its editor over the text, laid out as it is painted', () => {
    const fonts = (text: string | undefined, style: DrawingStyle): string[] => {
      const seen: string[] = [];
      const ctx = makeContext([80, 120], (words, font) => {
        seen.push(font);
        return fixedAdvanceMetrics(words, font);
      });
      channelOf(CHANNEL_POINTS, style, ctx, text);
      return seen;
    };
    const base = defaultStyle('parallel_channel');
    // The invitation and hidden text are italic; shown text is as its style has it.
    expect(fonts(undefined, base).every((font) => font.startsWith('italic '))).toBe(true);
    expect(
      fonts('support', { ...base, hideText: true }).every((font) => font.startsWith('italic ')),
    ).toBe(true);
    const shownText = fonts('support', base);
    expect(shownText.length).toBeGreaterThan(0);
    expect(shownText.some((font) => font.startsWith('italic '))).toBe(false);
  });

  it('holds everything it draws in its bounds, grown by half the stroke and 8 px', () => {
    const { geometry, drawing } = channelOf();
    const margin = resolveDrawingStyle(drawing.style).stroke.width / 2 + 8;
    expect(geometry.bounds.x).toBeCloseTo(150 - margin, 6);
    expect(geometry.bounds.y).toBeCloseTo(100 - margin, 6);
    expect(geometry.bounds.width).toBeCloseTo(200 + 2 * margin, 6);
    expect(geometry.bounds.height).toBeCloseTo(200 + 2 * margin, 6);
    expect(PARALLEL_CHANNEL.bounds(geometry)).toBe(geometry.bounds);
    expect(PARALLEL_CHANNEL.handles(geometry)).toBe(geometry.handles);
    // A thicker stroke grows it.
    const wide = channelOf(CHANNEL_POINTS, {
      ...defaultStyle('parallel_channel'),
      stroke: { ...defaultStyle('parallel_channel').stroke, width: 10 },
    }).geometry;
    expect(wide.bounds.x).toBeCloseTo(150 - 13, 6);
  });
});

describe('picking a parallel channel as shape.rs::hits_body does', () => {
  /** A channel with level edges at y = 200 and y = 250, a middle line at y = 225. */
  const level = (style: DrawingStyle) =>
    channelOf([at(1, 100), at(3, 100), at(2, 95)], style).geometry;

  it('reaches a stroke to exactly the tolerance, on either edge and on the middle line', () => {
    const geometry = level({
      ...defaultStyle('parallel_channel'),
      fill: { ...defaultStyle('parallel_channel').fill, enabled: false },
    });
    const hit = (x: number, y: number, tolerance = 6): boolean =>
      PARALLEL_CHANNEL.hitTest(geometry, { x, y }, tolerance);
    expect(hit(250, 194), 'first edge, 6 px above').toBe(true);
    expect(hit(250, 193.99)).toBe(false);
    expect(hit(250, 256), 'second edge, 6 px below').toBe(true);
    expect(hit(250, 256.01)).toBe(false);
    // The middle line, clear of both edges, is a stroke to hit as well.
    expect(hit(250, 219), 'middle line, 6 px above').toBe(true);
    expect(hit(250, 218.99)).toBe(false);
    expect(hit(250, 231), 'middle line, 6 px below').toBe(true);
    expect(hit(250, 231.01)).toBe(false);
    // Past the end of an edge the stroke ends, round: 6 px from its end point.
    expect(hit(356, 200), 'past the end').toBe(true);
    expect(hit(356.01, 200)).toBe(false);
    // Between the lines, clear of all of them: nothing without a fill, but a finger reaches.
    expect(hit(250, 212)).toBe(false);
    expect(hit(250, 237)).toBe(false);
    expect(hit(250, 212, strokeTolerance(true, 2))).toBe(true);
  });

  it('picks inside the fill only while the fill is on', () => {
    const base = defaultStyle('parallel_channel');
    const filled = level(base);
    expect(filled.fillEnabled).toBe(true);
    expect(PARALLEL_CHANNEL.hitTest(filled, { x: 250, y: 212 }, 6)).toBe(true);
    expect(PARALLEL_CHANNEL.hitTest(filled, { x: 250, y: 237 }, 6)).toBe(true);
    // Outside the edges, beyond the tolerance, still nothing.
    expect(PARALLEL_CHANNEL.hitTest(filled, { x: 250, y: 280 }, 6)).toBe(false);
    expect(PARALLEL_CHANNEL.hitTest(filled, { x: 250, y: 170 }, 6)).toBe(false);
    const bare = level({ ...base, fill: { ...base.fill, enabled: false } });
    expect(bare.fillEnabled).toBe(false);
    expect(PARALLEL_CHANNEL.hitTest(bare, { x: 250, y: 212 }, 6)).toBe(false);
  });

  it('picks a sloped channel inside and not at its corners', () => {
    const { geometry } = channelOf();
    expect(PARALLEL_CHANNEL.hitTest(geometry, { x: 250, y: 225 }, 6)).toBe(true);
    // Two corners of the box that holds it are clear of both edges.
    expect(PARALLEL_CHANNEL.hitTest(geometry, { x: 340, y: 260 }, 6)).toBe(false);
    expect(PARALLEL_CHANNEL.hitTest(geometry, { x: 160, y: 120 }, 6)).toBe(false);
  });
});

// MARK: edit.rs::keep_channel_width

describe('a parallel channel edit as edit.rs::keep_channel_width keeps it', () => {
  const ctx = makeContext();
  const channel = made('parallel_channel', CHANNEL_POINTS, defaultStyle('parallel_channel'));

  it('swings the second edge with the first and keeps its own time', () => {
    const moved = edit(
      PARALLEL_CHANNEL,
      channel,
      { kind: 'anchor', index: 0 },
      { x: 150, y: 200 },
      { x: 150, y: 250 },
      ctx,
    );
    // The first end is now at (150, 250): the edge (150, 250) -> (350, 100) is 125 px lower at
    // x = 250, so c, 100 px below it, is at y = 175 + 100 = 275 at the same time.
    expect(moved.anchors[0]).toEqual(anchorAt({ x: 150, y: 250 }, ctx));
    expect(near(pointOf(moved.anchors[2] as Anchor, ctx), { x: 250, y: 275 })).toBe(true);
    expect(moved.anchors[2]?.time).toBe(120_000);
  });

  it('sets the distance from the vertical travel of the second edge handle alone', () => {
    // 40 px down while the pointer wanders 300 px sideways: 100 -> 140.
    const moved = edit(
      PARALLEL_CHANNEL,
      channel,
      { kind: 'anchor', index: 2 },
      { x: 250, y: 250 },
      { x: 550, y: 290 },
      ctx,
    );
    expect(channelWidth(moved, ctx)).toBeCloseTo(140, 3);
    expect(near(pointOf(moved.anchors[2] as Anchor, ctx), { x: 250, y: 290 })).toBe(true);
    // The same pull the other way round (the tool does not clamp: the edges may cross).
    const crossed = edit(
      PARALLEL_CHANNEL,
      channel,
      { kind: 'anchor', index: 2 },
      { x: 250, y: 250 },
      { x: 250, y: 100 },
      ctx,
    );
    expect(channelWidth(crossed, ctx)).toBeCloseTo(-50, 3);
  });

  it('moves the whole channel by the pointer travel, every anchor alike', () => {
    const moved = edit(
      PARALLEL_CHANNEL,
      channel,
      { kind: 'body' },
      { x: 250, y: 150 },
      { x: 350, y: 120 },
      ctx,
    );
    moved.anchors.forEach((anchor, index) => {
      const before = pointOf(channel.anchors[index] as Anchor, ctx);
      expect(near(pointOf(anchor, ctx), { x: before.x + 100, y: before.y - 30 })).toBe(true);
    });
  });

  it('leaves a vertical first edge to the generic edit', () => {
    const upright = made(
      'parallel_channel',
      [at(2, 90), at(2, 110), at(4, 100)],
      defaultStyle('parallel_channel'),
    );
    // The first end, dragged sideways, makes the edge slope; c has no price distance to keep, so
    // it stays where it was.
    const moved = edit(
      PARALLEL_CHANNEL,
      upright,
      { kind: 'anchor', index: 0 },
      { x: 250, y: 300 },
      { x: 150, y: 300 },
      ctx,
    );
    expect(moved.anchors[0]).toEqual(anchorAt({ x: 150, y: 300 }, ctx));
    expect(moved.anchors[2]).toEqual(upright.anchors[2]);
    // And the handle on the second edge lands where the pointer lets go.
    const pulled = edit(
      PARALLEL_CHANNEL,
      upright,
      { kind: 'anchor', index: 2 },
      { x: 350, y: 200 },
      { x: 520, y: 260 },
      ctx,
    );
    expect(pulled.anchors[2]).toEqual(anchorAt({ x: 520, y: 260 }, ctx));
  });

  it('keeps c where it is when a dragged end makes the edge vertical', () => {
    // The first end dragged to the time of the second: no price at c's time to keep a distance from.
    const moved = edit(
      PARALLEL_CHANNEL,
      channel,
      { kind: 'anchor', index: 0 },
      { x: 150, y: 200 },
      { x: 350, y: 250 },
      ctx,
    );
    expect(moved.anchors[0]).toEqual(anchorAt({ x: 350, y: 250 }, ctx));
    expect(moved.anchors[2]).toEqual(channel.anchors[2]);
  });

  it('hands back the framework anchors when there is no width to keep', () => {
    const drag = {
      part: { kind: 'anchor', index: 0 } as const,
      press: { x: 0, y: 0 },
      pointer: { x: 5, y: 5 },
    };
    // Fewer than three anchors have no second edge.
    const two: Drawing = { ...channel, anchors: [at(1, 100), at(3, 110)] };
    expect(PARALLEL_CHANNEL.edit?.(two, two.anchors, drag, ctx)).toBe(two.anchors);
    // Anchors the framework moved to fewer than two ends leave no edge to measure from.
    expect(PARALLEL_CHANNEL.edit?.(channel, [at(1, 100)], drag, ctx)).toEqual([at(1, 100)]);
    // Only the three anchors of a channel have a part with a width of its own.
    const fourth = { ...drag, part: { kind: 'anchor', index: 3 } as const };
    expect(PARALLEL_CHANNEL.edit?.(channel, channel.anchors, fourth, ctx)).toBe(channel.anchors);
  });
});

// MARK: What line_shapes.rs builds: the pitchforks

describe('a pitchfork as line_shapes.rs::pitchfork builds it', () => {
  it('runs every line of an Original fork along the handle, from the base on for the levels', () => {
    const { geometry } = forkOf('pitchfork');
    expect(
      allNear(geometry.lines.flat(), [
        { x: 150, y: 200 },
        { x: 750, y: 100 },
      ]),
    ).toBe(true);
    // By their key across the fork: -1, -0.5, 0.5, 1. Levels start on the base (the line P2-P3,
    // half-bases from its middle) and run one handle further.
    expect(geometry.styled.map((line) => line.path.map((p) => [p.x, p.y]))).toEqual([
      [
        [350, 100],
        [650, 50],
      ],
      [
        [400, 125],
        [700, 75],
      ],
      [
        [500, 175],
        [800, 125],
      ],
      [
        [550, 200],
        [850, 150],
      ],
    ]);
  });

  it('builds the other three forks as core constructs them', () => {
    // Schiff: from (150, 150), level through the middle of P2-P3 (450, 150) to (750, 150).
    const schiff = forkOf('schiff_pitchfork').geometry;
    expect(
      allNear(schiff.lines.flat(), [
        { x: 150, y: 150 },
        { x: 750, y: 150 },
      ]),
    ).toBe(true);
    // Modified Schiff: from the middle of P1-P2, (250, 150), to (650, 150).
    const modified = forkOf('modified_schiff_pitchfork').geometry;
    expect(
      allNear(modified.lines.flat(), [
        { x: 250, y: 150 },
        { x: 650, y: 150 },
      ]),
    ).toBe(true);
    // Inside: from (250, 150) to P3 and on, its levels across P1-P2: level 1 starts on P2 and P1.
    const inside = forkOf('inside_pitchfork').geometry;
    expect(
      allNear(inside.lines.flat(), [
        { x: 250, y: 150 },
        { x: 850, y: 250 },
      ]),
    ).toBe(true);
    const starts = inside.styled.map((line) => line.path[0]);
    expect(starts.some((s) => near(s, { x: 350, y: 100 }))).toBe(true);
    expect(starts.some((s) => near(s, { x: 150, y: 200 }))).toBe(true);
    // Its levels run twice the handle, from the middle: level 1 on P2 ends at P2 + 2 * (300, 50).
    expect(inside.styled.some((s) => near(s.path[1], { x: 950, y: 200 }))).toBe(true);
    // The median's band starts on the origin, where an Original fork's starts on the base.
    expect(
      allNear(inside.bands[2]?.polygon ?? [], [
        { x: 250, y: 150 },
        { x: 850, y: 250 },
        { x: 900, y: 225 },
        { x: 300, y: 125 },
      ]),
    ).toBe(true);
  });

  it('paints the bands between neighbours in the outer line colour at the fill alpha', () => {
    const { geometry, drawing } = forkOf('pitchfork');
    const alpha = resolveDrawingStyle(drawing.style).fill.color & 0xff;
    expect(alpha).toBe(51);
    expect(geometry.bands.map((band) => band.color)).toEqual([
      withAlpha(0x2962ffff, alpha),
      withAlpha(0x089981ff, alpha),
      withAlpha(0x089981ff, alpha),
      withAlpha(0x2962ffff, alpha),
    ]);
    // Each is four corners from the base on: the pairs of neighbouring lines, lowest key first.
    expect(
      allNear(geometry.bands[0]?.polygon ?? [], [
        { x: 350, y: 100 },
        { x: 650, y: 50 },
        { x: 700, y: 75 },
        { x: 400, y: 125 },
      ]),
    ).toBe(true);
    expect(
      allNear(geometry.bands[1]?.polygon ?? [], [
        { x: 400, y: 125 },
        { x: 700, y: 75 },
        { x: 750, y: 100 },
        { x: 450, y: 150 },
      ]),
    ).toBe(true);
    expect(
      allNear(geometry.bands[2]?.polygon ?? [], [
        { x: 450, y: 150 },
        { x: 750, y: 100 },
        { x: 800, y: 125 },
        { x: 500, y: 175 },
      ]),
    ).toBe(true);
    expect(
      allNear(geometry.bands[3]?.polygon ?? [], [
        { x: 500, y: 175 },
        { x: 800, y: 125 },
        { x: 850, y: 150 },
        { x: 550, y: 200 },
      ]),
    ).toBe(true);
    // A band takes its alpha from the fill, whatever the lines'.
    const faint = forkOf('pitchfork', FORK_POINTS, {
      ...defaultStyle('pitchfork'),
      fill: { ...defaultStyle('pitchfork').fill, color: 0x11223380 },
    }).geometry;
    expect(faint.bands.map((band) => band.color & 0xff)).toEqual([0x80, 0x80, 0x80, 0x80]);
  });

  it('draws the levels in their own look, or the median colour with use-one-color', () => {
    const base = defaultStyle('pitchfork');
    const own = forkOf('pitchfork').geometry;
    expect(own.styled.map((line) => [line.color, line.width, line.dash])).toEqual([
      [0x2962ffff, 2, 'solid'],
      [0x089981ff, 2, 'solid'],
      [0x089981ff, 2, 'solid'],
      [0x2962ffff, 2, 'solid'],
    ]);
    const one = forkOf('pitchfork', FORK_POINTS, { ...base, useOneColor: true }).geometry;
    expect(one.styled.map((line) => line.color)).toEqual(Array(4).fill(base.stroke.color));
    // The bands follow: the median's colour at the fill's alpha.
    expect(one.bands.map((band) => band.color)).toEqual(
      Array(4).fill(withAlpha(base.stroke.color, base.fill.color & 0xff)),
    );
    // A level's own width and pattern are its own.
    const custom = forkOf('pitchfork', FORK_POINTS, {
      ...base,
      pitchforkLevels: base.pitchforkLevels.map((level) => ({
        ...level,
        line: { ...level.line, width: 4, dash: 'dotted' as const },
      })),
    }).geometry;
    expect(custom.styled.map((line) => [line.width, line.dash])).toEqual(
      Array(4).fill([4, 'dotted']),
    );
  });

  it('puts the enabled levels, and only those, on both sides, lowest key first', () => {
    const base = defaultStyle('pitchfork');
    // Ratios 0.25, 0.5 and 2 on (the list is 0.25, 0.382, 0.5, 0.618, 0.75, 1, 1.5, 1.75, 2).
    const levels = base.pitchforkLevels.map((level, index) => ({
      ratio: level.ratio,
      line: { ...level.line, enabled: index === 0 || index === 2 || index === 8 },
    }));
    const { geometry } = forkOf('pitchfork', FORK_POINTS, { ...base, pitchforkLevels: levels });
    // The base middle is (450, 150), half the base (100, 50), the handle (300, -50): a level at
    // ratio r on side s starts at the middle + r * s * half and runs one handle on.
    expect(
      geometry.styled.map((line) => [
        line.path[0].x,
        line.path[0].y,
        line.path[1].x,
        line.path[1].y,
      ]),
    ).toEqual([
      [250, 50, 550, 0],
      [400, 125, 700, 75],
      [425, 137.5, 725, 87.5],
      [475, 162.5, 775, 112.5],
      [500, 175, 800, 125],
      [650, 250, 950, 200],
    ]);
    // Seven lines with the median: six bands, the outermost in ratio 2's colour.
    expect(geometry.bands).toHaveLength(6);
    expect(geometry.bands[0]?.color).toBe(withAlpha(0xf77c80ff, 51));
    expect(geometry.bands[5]?.color).toBe(withAlpha(0xf77c80ff, 51));
  });

  it('never draws a level at ratio 0, which is the median again', () => {
    const base = defaultStyle('pitchfork');
    const zero = forkOf('pitchfork', FORK_POINTS, {
      ...base,
      pitchforkLevels: base.pitchforkLevels.map((level, index) => ({
        ratio: index === 0 ? 0 : level.ratio,
        line: { ...level.line, enabled: index === 0 || level.line.enabled },
      })),
    }).geometry;
    const plain = forkOf('pitchfork').geometry;
    expect(zero.styled).toEqual(plain.styled);
    expect(zero.bands).toEqual(plain.bands);
  });

  it('runs the median and bands on when asked, from the base, to the plot edge', () => {
    const base = defaultStyle('pitchfork');
    const right = forkOf('pitchfork', FORK_POINTS, { ...base, extendRight: true }).geometry;
    expect(
      allNear(right.lines.flat(), [
        { x: 150, y: 200 },
        { x: 1000, y: 200 - 850 / 6 },
      ]),
    ).toBe(true);
    // Between the median and the 0.5 level on the right the band starts on the base and runs out.
    expect(
      allNear(right.bands[2]?.polygon ?? [], [
        { x: 450, y: 150 },
        { x: 1000, y: 150 - 550 / 6 },
        { x: 1000, y: 175 - 500 / 6 },
        { x: 500, y: 175 },
      ]),
    ).toBe(true);
    const left = forkOf('pitchfork', FORK_POINTS, { ...base, extendLeft: true }).geometry;
    expect(
      allNear(left.lines.flat(), [
        { x: 0, y: 200 + 150 / 6 },
        { x: 750, y: 100 },
      ]),
    ).toBe(true);
    // To the left the band runs from the base backwards to the plot's left edge.
    expect(
      allNear(left.bands[2]?.polygon ?? [], [
        { x: 0, y: 150 + 450 / 6 },
        { x: 750, y: 100 },
        { x: 800, y: 125 },
        { x: 0, y: 175 + 500 / 6 },
      ]),
    ).toBe(true);
  });

  it('stands for a fork with no handle by the segment between its first two pivots', () => {
    // P1 is the middle of P2 and P3: the Original median has no length.
    const { geometry } = forkOf('pitchfork', [at(4, 105), at(3, 110), at(5, 100)]);
    expect(
      allNear(geometry.lines.flat(), [
        { x: 450, y: 150 },
        { x: 350, y: 100 },
      ]),
    ).toBe(true);
    expect(geometry.styled).toEqual([]);
    expect(geometry.bands).toEqual([]);
    expect(geometry.handles).toHaveLength(3);
    expect(geometry.guides).toHaveLength(2);
  });

  it('shows the pivots and the segments between them, as handles and guides', () => {
    const { geometry } = forkOf('pitchfork');
    expect(
      allNear(geometry.handles, [
        { x: 150, y: 200 },
        { x: 350, y: 100 },
        { x: 550, y: 200 },
      ]),
    ).toBe(true);
    expect(geometry.handles.map((h) => h.part)).toEqual([
      { kind: 'anchor', index: 0 },
      { kind: 'anchor', index: 1 },
      { kind: 'anchor', index: 2 },
    ]);
    expect(geometry.handles.every((h) => !h.control)).toBe(true);
    expect(geometry.guides.flat().map((p) => [p.x, p.y])).toEqual([
      [150, 200],
      [350, 100],
      [350, 100],
      [550, 200],
    ]);
  });

  it('holds the whole fork, pivots too, in bounds grown by half the stroke and 8 px', () => {
    const { geometry, drawing } = forkOf('pitchfork');
    const margin = resolveDrawingStyle(drawing.style).stroke.width / 2 + 8;
    // Lines run 150 to 850 across and 50 to 200 down.
    expect(geometry.bounds.x).toBeCloseTo(150 - margin, 6);
    expect(geometry.bounds.y).toBeCloseTo(50 - margin, 6);
    expect(geometry.bounds.width).toBeCloseTo(700 + 2 * margin, 6);
    expect(geometry.bounds.height).toBeCloseTo(150 + 2 * margin, 6);
    // A pivot beyond the plot is still inside them.
    const wide = forkOf('pitchfork', [at(1, 100), at(3, 110), at(14, 100)]).geometry;
    expect(rectContains(wide.bounds, wide.handles[2] as Point)).toBe(true);
    expect(PITCHFORK.bounds(wide)).toBe(wide.bounds);
    expect(PITCHFORK.handles(wide)).toBe(wide.handles);
  });
});

describe('picking a pitchfork as shape.rs::hits_body does', () => {
  it('reaches the median and the levels to exactly the tolerance', () => {
    const base = defaultStyle('schiff_pitchfork');
    const bare: DrawingStyle = { ...base, fill: { ...base.fill, enabled: false } };
    // The Schiff median is level at y = 150 from x = 150 to 750; its 0.5 levels are level at
    // y = 125 (from x = 400) and y = 175 (from x = 500), each a handle (300 px) long.
    const { geometry } = forkOf('schiff_pitchfork', FORK_POINTS, bare);
    const hit = (x: number, y: number): boolean => SCHIFF_PITCHFORK.hitTest(geometry, { x, y }, 6);
    expect(hit(400, 156), 'median, 6 px below').toBe(true);
    expect(hit(400, 156.01)).toBe(false);
    expect(hit(400, 144), 'median, 6 px above').toBe(true);
    expect(hit(400, 143.99)).toBe(false);
    expect(hit(600, 119), 'a level, 6 px above').toBe(true);
    expect(hit(600, 118.99)).toBe(false);
    expect(hit(600, 181), 'a level, 6 px below').toBe(true);
    expect(hit(600, 181.01)).toBe(false);
    // Between the median and a level, clear of both: nothing without a fill.
    expect(hit(600, 137)).toBe(false);
  });

  it('does not pick the guides between the pivots, which are shown only while selected', () => {
    const base = defaultStyle('pitchfork');
    const bare = forkOf('pitchfork', FORK_POINTS, {
      ...base,
      fill: { ...base.fill, enabled: false },
    }).geometry;
    // The middle of P1-P2, (250, 150), is 33 px from the median and from every level.
    expect(PITCHFORK.hitTest(bare, { x: 250, y: 150 }, 6)).toBe(false);
    // The middle of P2-P3, (450, 150), is the base middle: the median passes through it.
    expect(PITCHFORK.hitTest(bare, { x: 450, y: 150 }, 6)).toBe(true);
  });

  it('picks inside a band only while the fill is on', () => {
    const base = defaultStyle('pitchfork');
    const filled = forkOf('pitchfork').geometry;
    // Between the median and the +0.5 level, clear of both.
    expect(PITCHFORK.hitTest(filled, { x: 625, y: 137.5 }, 6)).toBe(true);
    expect(PITCHFORK.hitTest(filled, { x: 725, y: 130 }, 6)).toBe(true);
    // Outside the outermost levels and left of the base, nothing.
    expect(PITCHFORK.hitTest(filled, { x: 300, y: 150 }, 6)).toBe(false);
    expect(PITCHFORK.hitTest(filled, { x: 700, y: 30 }, 6)).toBe(false);
    const bare = forkOf('pitchfork', FORK_POINTS, {
      ...base,
      fill: { ...base.fill, enabled: false },
    }).geometry;
    expect(bare.fillEnabled).toBe(false);
    expect(PITCHFORK.hitTest(bare, { x: 625, y: 137.5 }, 6)).toBe(false);
  });
});

// MARK: draw.rs

describe('a channel painted as draw.rs paints it', () => {
  it('fills first, then the middle line, then each edge with its halo under it', () => {
    const shape = channelOf();
    const style = resolveDrawingStyle(shape.drawing.style);
    const look = strokeLook(shape.drawing.style);
    const pattern = (dash: LineDash, width: number): number[] => [
      ...(dashPattern(dash, width) ?? []),
    ];
    const fill = ['fill', packedCss(style.fill.color), shownPoints(shape.geometry.fill)];
    const middle = [
      'stroke',
      packedCss(style.middleLine.color),
      style.middleLine.width,
      pattern(style.middleLine.dash, style.middleLine.width),
    ];
    const edge = ['stroke', look.color, look.width, pattern(look.dash, look.width)];
    const halo = ['stroke', withOpacity(look.color, HALO_ALPHA), look.width + HALO_EXTRA_WIDTH, []];
    const summary = (state: PaintState) =>
      marks(painted(PARALLEL_CHANNEL, shape, state)).map((mark) =>
        mark.op === 'fill'
          ? ['fill', mark.color, mark.points]
          : ['stroke', mark.color, mark.width, mark.dash],
      );
    expect(summary(IDLE)).toEqual([fill, middle, edge, edge]);
    // Hovered or selected, each edge, and not the middle line, has a halo under it.
    expect(summary(HOVERED)).toEqual([fill, middle, halo, halo, edge, edge]);
    expect(summary(SELECTED)).toEqual([fill, middle, halo, halo, edge, edge]);
    // A preview is not emphasised by being previewed.
    expect(summary({ selected: false, hovered: false, preview: true })).toEqual(summary(IDLE));
    // The edges are the lines the geometry holds.
    const edges = marks(painted(PARALLEL_CHANNEL, shape, IDLE)).slice(2);
    expect(edges.map((mark) => mark.points)).toEqual(
      shape.geometry.lines.map((line) => shownPoints(line)),
    );
  });

  it('paints the fill only when it is on, and the fill colour is its own', () => {
    const base = defaultStyle('parallel_channel');
    const colored = channelOf(CHANNEL_POINTS, {
      ...base,
      fill: { enabled: true, color: 0x33445566 },
    });
    const drawn = marks(painted(PARALLEL_CHANNEL, colored)).filter((mark) => mark.op === 'fill');
    expect(drawn.map((mark) => mark.color)).toEqual([packedCss(0x33445566)]);
    const bare = channelOf(CHANNEL_POINTS, { ...base, fill: { ...base.fill, enabled: false } });
    expect(marks(painted(PARALLEL_CHANNEL, bare)).filter((mark) => mark.op === 'fill')).toEqual([]);
  });

  it('strokes the edges in the pattern of the style and the levels in their own', () => {
    const base = defaultStyle('parallel_channel');
    const shape = channelOf(CHANNEL_POINTS, {
      ...base,
      stroke: { ...base.stroke, dash: 'dotted', width: 3 },
      middleLine: { ...base.middleLine, dash: 'solid', width: 1 },
    });
    const drawn = marks(painted(PARALLEL_CHANNEL, shape));
    const strokes = drawn.filter((mark) => mark.op === 'stroke');
    expect(strokes.map((mark) => mark.dash)).toEqual([[], [3, 5], [3, 5]]);
    expect(strokes.map((mark) => mark.width)).toEqual([1, 3, 3]);
  });

  it('paints the extra levels beneath the edges, in their order', () => {
    const base = defaultStyle('parallel_channel');
    const shape = channelOf(CHANNEL_POINTS, {
      ...base,
      channelLevels: base.channelLevels.map((level) => ({
        ...level,
        line: { ...level.line, enabled: true, color: 0xff0000ff },
      })),
    });
    const strokes = marks(painted(PARALLEL_CHANNEL, shape, HOVERED)).filter(
      (mark) => mark.op === 'stroke',
    );
    // The middle line and four levels, then the two halos, then the two edges.
    expect(strokes.map((mark) => mark.points[0]?.y)).toEqual([
      250, 225, 275, 175, 325, 200, 300, 200, 300,
    ]);
  });

  it('invites text on a selected, unlocked, placed channel, faintly', () => {
    const shape = channelOf();
    const style = resolveDrawingStyle(shape.drawing.style);
    const texts = (drawing: Drawing, state: PaintState) =>
      gather(painted(PARALLEL_CHANNEL, { ...shape, drawing }, state).displayList()).texts;
    expect(texts(shape.drawing, SELECTED).map((t) => [t.text, t.color])).toEqual([
      [INVITATION, textColor(style.text, true)],
    ]);
    expect(texts({ ...shape.drawing, locked: true }, SELECTED)).toEqual([]);
    expect(texts(shape.drawing, { ...SELECTED, preview: true })).toEqual([]);
    expect(texts(shape.drawing, IDLE)).toEqual([]);
    expect(texts(shape.drawing, HOVERED)).toEqual([]);
  });

  it('paints its text where the layout puts it, and hidden text only to invite', () => {
    const shape = channelOf(CHANNEL_POINTS, undefined, undefined, 'support');
    const style = resolveDrawingStyle(shape.drawing.style);
    const layout = layoutLineText(
      shape.geometry.text as NonNullable<ParallelChannelGeometry['text']>,
      'support',
      style.text,
      TEST_THEME.palette.fontFamily,
      fixedAdvanceMetrics,
    );
    const texts = gather(painted(PARALLEL_CHANNEL, shape).displayList()).texts;
    expect(texts.map((t) => [t.text, t.color, t.font])).toEqual([
      ['support', textColor(style.text, false), layout?.font],
    ]);
    // Its editor box is where that text is, and it is shown selected too, not the invitation.
    expect(shape.geometry.textBox).toEqual(layout?.box);
    expect(
      gather(painted(PARALLEL_CHANNEL, shape, SELECTED).displayList()).texts.map((t) => t.text),
    ).toEqual(['support']);
    // Hidden: shown faint and italic only to invite, never otherwise.
    const hidden = channelOf(
      CHANNEL_POINTS,
      { ...defaultStyle('parallel_channel'), hideText: true },
      undefined,
      'support',
    );
    expect(gather(painted(PARALLEL_CHANNEL, hidden).displayList()).texts).toEqual([]);
    expect(gather(painted(PARALLEL_CHANNEL, hidden, HOVERED).displayList()).texts).toEqual([]);
    const faint = gather(painted(PARALLEL_CHANNEL, hidden, SELECTED).displayList()).texts;
    expect(faint.map((t) => [t.text, t.color])).toEqual([
      ['support', textColor(resolveDrawingStyle(hidden.drawing.style).text, true)],
    ]);
    expect(faint[0]?.font.startsWith('italic ')).toBe(true);
    expect(
      gather(painted(PARALLEL_CHANNEL, hidden, { ...SELECTED, preview: true }).displayList()).texts,
    ).toEqual([]);
  });
});

describe('a pitchfork painted as draw.rs paints it', () => {
  it('fills the bands, then the levels, the median with its halo, and guides while selected', () => {
    const shape = forkOf('pitchfork');
    const style = resolveDrawingStyle(shape.drawing.style);
    const look = strokeLook(shape.drawing.style);
    const summary = (state: PaintState) =>
      marks(painted(PITCHFORK, shape, state)).map((mark) => [
        mark.op,
        mark.color,
        mark.op === 'fill' ? 0 : mark.width,
        mark.dash.length,
      ]);
    const fills = shape.geometry.bands.map((band) => ['fill', packedCss(band.color), 0, 0]);
    const levels = shape.geometry.styled.map((line) => ['stroke', packedCss(line.color), 2, 0]);
    const median = ['stroke', look.color, look.width, 0];
    const halo = ['stroke', withOpacity(look.color, HALO_ALPHA), look.width + HALO_EXTRA_WIDTH, 0];
    const guide = ['stroke', withOpacity(opaque(look.color), 160 / 255), 1, 2];
    expect(summary(IDLE)).toEqual([...fills, ...levels, median]);
    expect(summary(HOVERED)).toEqual([...fills, ...levels, halo, median]);
    expect(summary(SELECTED)).toEqual([...fills, ...levels, halo, median, guide, guide]);
    expect(style.fill.enabled).toBe(true);
    // The bands are the polygons the geometry holds, the levels its lines.
    const drawn = marks(painted(PITCHFORK, shape, IDLE));
    expect(drawn.slice(0, 4).map((mark) => mark.points)).toEqual(
      shape.geometry.bands.map((band) => shownPoints(band.polygon)),
    );
    expect(drawn.slice(4, 8).map((mark) => mark.points)).toEqual(
      shape.geometry.styled.map((line) => shownPoints(line.path)),
    );
  });

  it('draws its guides dashed 4 on and 3 off along the pivots in the faint stroke colour', () => {
    const base = defaultStyle('pitchfork');
    // A translucent stroke: the guide is at 160/255 whatever the stroke's own alpha.
    const shape = forkOf('pitchfork', FORK_POINTS, {
      ...base,
      stroke: { ...base.stroke, color: 0x11223380 },
    });
    const guides = marks(painted(PITCHFORK, shape, SELECTED)).slice(-2);
    expect(guides.map((mark) => mark.dash)).toEqual([
      [4, 3],
      [4, 3],
    ]);
    expect(guides.map((mark) => mark.color)).toEqual(
      Array(2).fill(withOpacity('rgb(17, 34, 51)', 160 / 255)),
    );
    expect(guides.map((mark) => mark.points)).toEqual([
      shownPoints(shape.geometry.guides[0] ?? []),
      shownPoints(shape.geometry.guides[1] ?? []),
    ]);
  });

  it('paints the bands only when the fill is on, and the median in the stroke pattern', () => {
    const base = defaultStyle('pitchfork');
    const bare = forkOf('pitchfork', FORK_POINTS, {
      ...base,
      fill: { ...base.fill, enabled: false },
      stroke: { ...base.stroke, dash: 'dashed', width: 3 },
    });
    const drawn = marks(painted(PITCHFORK, bare));
    expect(drawn.filter((mark) => mark.op === 'fill')).toEqual([]);
    expect(drawn.at(-1)?.dash).toEqual([...(dashPattern('dashed', 3) ?? [])]);
    expect(drawn.at(-1)?.width).toBe(3);
  });
});

// MARK: Properties

describe('channel and pitchfork properties', () => {
  const ctx = makeContext();
  const inRange = fc.record({
    time: fc.integer({ min: -300_000, max: 900_000 }),
    price: fc.double({ min: 60, max: 140, noNaN: true, noDefaultInfinity: true }),
  });

  it('a visible edge or median is hit at its midpoint, within the plot and the tolerance', () => {
    const toolId = fc.constantFrom<V1DrawingToolId>(...CHANNEL_TOOL_SPECS.map((spec) => spec.id));
    fc.assert(
      fc.property(toolId, inRange, inRange, inRange, (tool, a, b, c) => {
        const spec = V1_TOOLS.get(tool) as ToolSpec;
        const drawing: Drawing = { id: 'p', tool, anchors: [a, b, c], style: defaultStyle(tool) };
        const geometry = spec.geometry(drawing, ctx) as
          | ParallelChannelGeometry
          | PitchforkGeometry
          | null;
        if (geometry === null) return;
        const padded = rectExpand(PLOT, 1e-4);
        for (const [start, end] of geometry.lines) {
          expect(rectContains(padded, start) && rectContains(padded, end)).toBe(true);
          const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
          expect(spec.hitTest(geometry, mid, 0.5)).toBe(true);
          expect(spec.hitTest(geometry, { x: -10_000, y: -10_000 }, 6)).toBe(false);
        }
        for (const handle of spec.handles(geometry)) {
          expect(rectContains(geometry.bounds, handle)).toBe(true);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('arbitrary v1 channels and pitchforks never throw and leave the context as they found it', () => {
    const arbitrary = fc.oneof(...CHANNEL_TOOL_SPECS.map((spec) => v1Drawing({ tool: spec.id })));
    fc.assert(
      fc.property(arbitrary, fc.constantFrom(IDLE, HOVERED, SELECTED), (drawing, state) => {
        const spec = V1_TOOLS.get(drawing.tool as V1DrawingToolId) as ToolSpec;
        const geometry = spec.geometry(drawing, ctx);
        if (geometry === null) return;
        expect(typeof spec.hitTest(geometry, pointOf(drawing.anchors[0] as Anchor, ctx), 6)).toBe(
          'boolean',
        );
        const rec = new RecordingContext();
        spec.paint(rec, geometry, drawing, state, ctx);
        expect(rec.saveDepth()).toBe(0);
      }),
      { numRuns: 100 },
    );
  });

  it('every band of a fork lies inside the plot', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FORK_TOOLS),
        inRange,
        inRange,
        inRange,
        fc.boolean(),
        fc.boolean(),
        (tool, a, b, c, extendLeft, extendRight) => {
          const style = { ...defaultStyle(tool), extendLeft, extendRight };
          const drawing: Drawing = { id: 'p', tool, anchors: [a, b, c], style };
          const geometry = FORK_SPECS[tool].geometry(drawing, ctx);
          if (geometry === null) return;
          const padded = rectExpand(PLOT, 1e-3);
          for (const band of geometry.bands) {
            expect(band.polygon.every((point) => rectContains(padded, point))).toBe(true);
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});
