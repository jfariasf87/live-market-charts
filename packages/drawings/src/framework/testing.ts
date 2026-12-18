// Ported from DegenView src/ui/drawing/layer/tests/mod.rs (`Rig`) (GPL-3.0-only).
// Test support for the framework: small tool rows of every placement (a line, a box, a stroke, a
// path, a level, a fork, a text, a position), standing in for the tool tasks' real ones, and a rig
// that puts the drawing layer on a chart through the chart's own interaction, applies the commands
// it sends as the app does, and puts the tool down when it says. Only tests import this file.
import type { Point, Rect } from '@md/chart/api';
import { type ArmedTool, type ChartEvents, fixedAdvanceMetrics } from '@md/chart/api';
import { Rig, series } from '@md/chart/testing';
import {
  constrainedCorner,
  distanceToPolyline,
  distanceToSegment,
  polygonContains,
  snapAngle,
} from '@md/core/drawing/geometry';
import { applyBatch, defaultPositionAnchors } from '@md/core/drawing/model';
import type {
  Anchor,
  Drawing,
  DrawingCommandBatch,
  DrawingId,
  StoredDrawing,
  V1DrawingToolId,
} from '@md/protocol/drawing';
import {
  BOX_HANDLES,
  barAccess,
  type Handle,
  type ToolContext,
  type ToolSpec,
} from '../api/index.ts';
import { toolRegistry } from '../registry/index.ts';
import { pointOf } from './anchors.ts';
import { boxHandlePoint } from './edit.ts';
import { createDrawingLayer, type DrawingLayer } from './layer.ts';
import { emphasized, fillPath, paintHalo, strokeLook, strokePath } from './paint.ts';

/** The smallest rectangle holding `points`. */
export function boundsOf(points: readonly Point[]): Rect | null {
  if (points.length === 0) return null;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function anchorHandles(points: readonly Point[]): Handle[] {
  return points.map((point, index) => ({
    part: { kind: 'anchor', index },
    ...point,
    control: false,
  }));
}

/** A stroked polyline tool: what most rows look like. */
function polylineTool(
  id: V1DrawingToolId,
  extra: Partial<ToolSpec<Point[]>> = {},
): ToolSpec<Point[]> {
  return {
    id,
    geometry: (drawing, ctx) => drawing.anchors.map((anchor) => pointOf(anchor, ctx)),
    hitTest: (points, point, tolerance) =>
      points.length === 1
        ? Math.hypot(point.x - (points[0]?.x ?? 0), point.y - (points[0]?.y ?? 0)) <= tolerance
        : distanceToPolyline(point, points, false) <= tolerance,
    handles: anchorHandles,
    bounds: boundsOf,
    paint(ctx, points, drawing, state) {
      const look = strokeLook(drawing.style);
      if (emphasized(state)) paintHalo(ctx, points, look);
      strokePath(ctx, points, look);
    },
    ...extra,
  };
}

/** A trend line: two anchors, Shift at multiples of 45°, ends that take a press while hovered. */
export const LINE = polylineTool('trend_line', {
  handlesOnHover: true,
  constrain: (placed, pointer, shift) => {
    const first = placed[0];
    return shift && first !== undefined ? snapAngle(first, pointer) : pointer;
  },
  textBox: ([a, b]) =>
    a === undefined || b === undefined
      ? null
      : { x: (a.x + b.x) / 2 - 30, y: (a.y + b.y) / 2 - 22, width: 60, height: 16 },
});

/** A rectangle: two corners, eight box handles, Shift square, filled so its inside picks it. */
export const BOX: ToolSpec<Rect> = {
  id: 'rectangle',
  constrain: (placed, pointer, shift) => {
    const first = placed[0];
    return first === undefined ? pointer : constrainedCorner(first, pointer, shift);
  },
  geometry(drawing, ctx) {
    const [a, b] = drawing.anchors;
    if (a === undefined || b === undefined) return null;
    return boundsOf([pointOf(a, ctx), pointOf(b, ctx)]);
  },
  hitTest: (box, point, tolerance) =>
    polygonContains(corners(box), point) ||
    distanceToPolyline(point, corners(box), true) <= tolerance,
  handles: (box) =>
    BOX_HANDLES.map((handle) => ({
      part: { kind: 'box', handle },
      ...boxHandlePoint(handle, box),
      control: false,
    })),
  bounds: (box) => box,
  paint(ctx, box, drawing, state) {
    const look = strokeLook(drawing.style);
    fillPath(ctx, corners(box), 'rgba(156, 39, 176, 0.2)');
    if (emphasized(state)) paintHalo(ctx, corners(box), look, true);
    strokePath(ctx, corners(box), look, true);
  },
};

function corners(box: Rect): Point[] {
  return [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ];
}

/** A brush stroke: freehand, no handles. */
export const STROKE = polylineTool('brush', { handles: () => [] });

/** A path: any number of vertices. */
export const PATH = polylineTool('path');

/** A three-point fork. */
export const FORK = polylineTool('pitchfork');

/** A horizontal line: one click, the whole width of the plot, a price tag. */
export const LEVEL: ToolSpec<{
  readonly y: number;
  readonly left: number;
  readonly right: number;
  readonly at: Point;
}> = {
  id: 'horizontal_line',
  geometry(drawing, ctx) {
    const [anchor] = drawing.anchors;
    if (anchor === undefined) return null;
    const at = pointOf(anchor, ctx);
    return { y: at.y, left: ctx.plot.x, right: ctx.plot.x + ctx.plot.width, at };
  },
  hitTest: (line, point, tolerance) => Math.abs(point.y - line.y) <= tolerance,
  handles: (line) => [{ part: { kind: 'anchor', index: 0 }, ...line.at, control: false }],
  bounds: (line) => ({ x: line.left, y: line.y, width: line.right - line.left, height: 0 }),
  paint(ctx, line, drawing, state) {
    const points = [
      { x: line.left, y: line.y },
      { x: line.right, y: line.y },
    ];
    const look = strokeLook(drawing.style);
    if (emphasized(state)) paintHalo(ctx, points, look);
    strokePath(ctx, points, look);
  },
  tags: (_line, drawing) => {
    const [anchor] = drawing.anchors;
    return anchor === undefined
      ? []
      : [{ axis: 'price', value: anchor.price, color: strokeLook(drawing.style).color }];
  },
};

/** A text: a box at its anchor, made only once it has text. */
export const TEXT: ToolSpec<Rect> = {
  id: 'text',
  geometry(drawing, ctx) {
    const [anchor] = drawing.anchors;
    if (anchor === undefined) return null;
    const at = pointOf(anchor, ctx);
    return { x: at.x, y: at.y - 20, width: 80, height: 20 };
  },
  hitTest: (box, point) => polygonContains(corners(box), point),
  handles: () => [],
  bounds: (box) => box,
  textBox: (box) => box,
  paint(ctx, box, drawing) {
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(drawing.text ?? '', box.x, box.y + box.height);
    ctx.restore();
  },
};

/** A long position: a click at the entry, its target and stop sized from it. */
export const POSITION = polylineTool('long_position', {
  anchorsFor: (placed) => {
    const [entry] = placed;
    return entry === undefined ? null : defaultPositionAnchors('long', entry);
  },
});

/** Every row of the rig, one of each placement. */
export const RIG_TOOLS: readonly ToolSpec[] = [
  LINE,
  BOX,
  STROKE,
  PATH,
  FORK,
  LEVEL,
  TEXT,
  POSITION,
];

/** The market the rig's chart shows. */
export const RIG_MARKET = {
  market: { source: 'binance', symbol: 'BTCUSDT' },
  timeframe: '1h',
} as const;

/** What a drawing rig is made with. */
export interface DrawingRigOptions {
  readonly tools?: readonly ToolSpec[];
  readonly keepDrawing?: boolean;
  readonly drawings?: readonly StoredDrawing[];
}

/**
 * A chart with the drawing layer on it (`Rig`): the chart's pointer rig (400 hourly bars on
 * DegenView's 760 × 520 window), drawings applied as the app applies them, and the tool put down
 * when the layer says so.
 */
export class DrawingRig extends Rig {
  readonly layer: DrawingLayer;
  drawings: StoredDrawing[];
  /** Every batch the layer sent, applied or not. */
  readonly batches: DrawingCommandBatch[] = [];

  constructor(options: DrawingRigOptions = {}) {
    let next = 0;
    const layer = createDrawingLayer({
      tools: toolRegistry(options.tools ?? RIG_TOOLS),
      newId: () => {
        next += 1;
        return `d${next}`;
      },
    });
    super({ port: layer });
    this.layer = layer;
    this.drawings = [...(options.drawings ?? [])];
    // A market change drops the bars: they are handed over again for it.
    this.engine.setMarket(RIG_MARKET);
    this.engine.setBars(series(400));
    this.engine.setDrawingPrefs({
      ...this.frame().drawings.prefs,
      keepDrawing: options.keepDrawing ?? true,
    });
    this.engine.setDrawings(this.drawings);
    this.engine.on('drawingCommands', (batch) => {
      this.batches.push(batch);
      this.drawings = applyBatch(this.drawings, batch).drawings;
      this.engine.setDrawings(this.drawings);
    });
    this.engine.on('toolFinished', () => this.engine.armTool(null));
    this.paint();
  }

  /** Puts `drawings` on the chart, as a market's set. */
  set(drawings: readonly StoredDrawing[]): void {
    this.drawings = [...drawings];
    this.engine.setDrawings(this.drawings);
    this.paint();
  }

  /** Arms a tool (or puts it down with `null`). */
  arm(tool: ArmedTool | null): void {
    this.engine.armTool(tool);
    this.paint();
  }

  select(ids: readonly DrawingId[]): void {
    this.engine.selectDrawings(ids);
    this.paint();
  }

  selected(): readonly DrawingId[] {
    return this.frame().drawings.selected;
  }

  /** The drawing with `id` as the set holds it now. */
  drawing(id: DrawingId): Drawing {
    const found = this.drawings.find((row) => row.id === id);
    if (found === undefined) throw new Error(`no drawing ${id}`);
    return found as Drawing;
  }

  /** Where an anchor is on screen now. */
  at(anchor: Anchor): Point {
    return pointOf(anchor, this.context());
  }

  /** The frame as a tool reads it. */
  context(): ToolContext {
    const frame = this.frame();
    return {
      projection: frame.projection,
      plot: frame.plot,
      bars: barAccess(frame.bars),
      magnet: frame.drawings.prefs.magnet,
      coarse: false,
      format: frame.format,
      theme: frame.theme,
      measure: fixedAdvanceMetrics,
    };
  }

  /** The anchor at a point on screen now. */
  anchorAt(point: Point): Anchor {
    const { projection } = this.frame();
    return {
      time: projection.timeAt(projection.indexAt(point.x)),
      price: projection.priceAt(point.y),
    };
  }

  /** A click at `point`: a press and a release. */
  click(point: Point, options: Parameters<Rig['send']>[2] = {}): void {
    this.press(point, options);
    this.release(point, options);
  }

  /** The events of one kind the chart sent, typed. */
  sentOf<Name extends keyof ChartEvents>(name: Name): ChartEvents[Name][] {
    return this.events(name);
  }
}

/** A trend line drawing between two anchors. */
export function line(id: DrawingId, a: Anchor, b: Anchor, extra: Partial<Drawing> = {}): Drawing {
  return { id, tool: 'trend_line', anchors: [a, b], ...extra };
}

/** A rectangle drawing between two corners. */
export function box(id: DrawingId, a: Anchor, b: Anchor, extra: Partial<Drawing> = {}): Drawing {
  return { id, tool: 'rectangle', anchors: [a, b], ...extra };
}

/** DegenView's `distanceToSegment`, for tests that check a stroke was hit. */
export { distanceToSegment };
