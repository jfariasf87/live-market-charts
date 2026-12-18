import {
  type BarWindow,
  type Ctx2D,
  createProjection,
  type DrawingResponse,
  type FrameFormat,
  type FrameTheme,
  fixedAdvanceMetrics,
  type Point,
  priceMap,
  RecordingContext,
  timeIndex,
} from '@md/chart/api';
import {
  type Placement as CorePlacement,
  toolCaps,
  toolLabel,
  toolSpec,
} from '@md/core/drawing/style';
import type { Drawing } from '@md/protocol/drawing';
import { syntheticBars, toBarBlock } from '@md/testkit/candles';
import { displayListText } from '@md/testkit/display';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { barAccess, type ToolContext } from './context.ts';
import type { ControllerStep } from './controller.ts';
import { handleAt, handleReach, strokeTolerance } from './hit.ts';
import type { Placement, ToolRegistry, ToolSpec } from './spec.ts';

const bars = toBarBlock(syntheticBars(100));
const plot = { x: 0, y: 0, width: 500, height: 300 };
const window: BarWindow = { start: 40, end: 100, lead: 0, slots: 50, slotWidth: 10, reserved: 0 };
const theme = { up: '#30d158', down: '#ff453a' } as FrameTheme;
const format: FrameFormat = {
  price: (price) => price.toFixed(2),
  tag: (price) => price.toFixed(2),
  time: (time) => new Date(time).toISOString(),
};

function context(coarse: boolean): ToolContext {
  return {
    projection: createProjection({
      plot,
      window,
      times: timeIndex(bars),
      main: priceMap({ mode: 'regular', minimum: 90, maximum: 110, top: 0, height: 300, low: 90 }),
      panes: [],
    }),
    plot,
    bars: barAccess(bars),
    magnet: 'off',
    coarse,
    format,
    theme,
    measure: fixedAdvanceMetrics,
  };
}

/** A two-point segment, the smallest tool there is: what a row of T-02 looks like. */
type Segment = { readonly a: Point; readonly b: Point };

function distanceToSegment(point: Point, { a, b }: Segment): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const along = Math.max(
    0,
    Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx ** 2 + dy ** 2)),
  );
  return Math.hypot(point.x - (a.x + along * dx), point.y - (a.y + along * dy));
}

const segment: ToolSpec<Segment> = {
  id: 'trend_line',
  geometry(drawing, ctx) {
    const [first, second] = drawing.anchors;
    if (first === undefined || second === undefined) return null;
    const point = ({ time, price }: { time: number; price: number }): Point => ({
      x: ctx.projection.x(ctx.projection.indexOfTime(time)),
      y: ctx.projection.y(price),
    });
    return { a: point(first), b: point(second) };
  },
  hitTest: (geometry, point, tolerance) => distanceToSegment(point, geometry) <= tolerance,
  bounds: ({ a, b }) => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  }),
  handles: ({ a, b }) => [
    { part: { kind: 'anchor', index: 0 }, ...a, control: false },
    { part: { kind: 'anchor', index: 1 }, ...b, control: false },
  ],
  paint(ctx: Ctx2D, { a, b }, _drawing, state) {
    ctx.save();
    ctx.strokeStyle = state.selected ? '#ffffff' : '#2962ff';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  },
};

const line: Drawing = {
  id: 'line-1',
  tool: 'trend_line',
  anchors: [
    { time: syntheticBars(100)[50]?.openTime ?? 0, price: 95 },
    { time: syntheticBars(100)[60]?.openTime ?? 0, price: 105 },
  ],
};

describe('ToolSpec', () => {
  it('projects a drawing through the frame, picks it and paints it into a display list', () => {
    const ctx = context(false);
    const geometry = segment.geometry(line, ctx);
    expect(geometry).toEqual({ a: { x: 105, y: 225 }, b: { x: 205, y: 75 } });
    if (geometry === null) return;
    expect(segment.hitTest(geometry, { x: 155, y: 152 }, strokeTolerance(false, 2))).toBe(true);
    expect(segment.hitTest(geometry, { x: 155, y: 170 }, strokeTolerance(false, 2))).toBe(false);
    // 9.9 px from the first anchor: out of a mouse's reach, within a finger's.
    expect(handleAt(segment.handles(geometry), { x: 112, y: 232 }, handleReach(false))).toBeNull();
    expect(
      handleAt(segment.handles(geometry), { x: 112, y: 232 }, handleReach(true))?.part,
    ).toEqual({ kind: 'anchor', index: 0 });
    const recording = new RecordingContext();
    segment.paint(
      recording,
      geometry,
      line,
      { selected: true, hovered: false, preview: false },
      ctx,
    );
    expect(displayListText(recording.displayList())).toBe(
      [
        'save()',
        'strokeStyle = "#ffffff"',
        'beginPath()',
        'moveTo(105, 225)',
        'lineTo(205, 75)',
        'stroke()',
        'restore()',
      ].join('\n'),
    );
    expect(recording.saveDepth()).toBe(0);
  });

  it('sits in a registry of rows of any geometry', () => {
    const registry: ToolRegistry = new Map([[segment.id, segment]]);
    const row = registry.get('trend_line');
    expect(row === undefined ? null : toolLabel(row.id)).toBe('Trend line');
    expect(registry.get('rectangle')).toBeUndefined();
    expectTypeOf<ToolSpec<Segment>>().toExtend<ToolSpec>();
  });

  it("takes what a tool is from core's table, its one definition", () => {
    // A row holds hooks only: its label, placement, capabilities and default style are core's.
    expectTypeOf<Placement>().toEqualTypeOf<CorePlacement>();
    expect(toolSpec(segment.id).placement).toEqual({ kind: 'points', count: 2 });
    expect(toolCaps(segment.id)).toBe(toolSpec('trend_line').caps);
    expect(Object.keys(segment)).not.toContain('label');
    expect(Object.keys(segment)).not.toContain('placement');
  });
});

describe('ToolContext', () => {
  it('reads the bars the chart draws by index, and nothing off them', () => {
    const access = barAccess(bars);
    expect(access.count).toBe(100);
    expect(access.at(0)).toEqual(syntheticBars(1)[0]);
    expect(access.at(100)).toBeNull();
    expect(access.at(-1)).toBeNull();
    expect(barAccess(new Float64Array(0)).count).toBe(0);
  });
});

describe('ControllerStep', () => {
  it('is the drawing port’s response with a preview and a state', () => {
    expectTypeOf<ControllerStep>().toExtend<DrawingResponse>();
    expectTypeOf<ControllerStep['preview']>().toEqualTypeOf<Drawing | null>();
  });
});
