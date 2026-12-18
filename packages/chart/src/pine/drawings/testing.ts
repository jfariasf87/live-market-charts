// Ported from DegenView src/ui/pine/chart_render.rs (`tests::candles`, `layer`, `x_of`, `y_of`,
// `shapes_drawn`) (GPL-3.0-only).
// Test support for the Pine drawing and strategy painters: DegenView's test layer (a 200 by 100
// plot, 20 px slots, `y = 200 - price`) as a render target, and readers of what a display list
// filled. Only tests import this file.
import { BAR_STRIDE } from '@md/protocol/base';
import type { Decoded, LabelOutput, TableCell, TableOutput } from '@md/protocol/pine';
import {
  type DecodedPineOutput,
  type DisplayOp,
  type DisplayValue,
  RecordingContext,
} from '../../api/index.ts';
import type { PineRenderTarget } from '../series/paint.ts';
import { emptyPineOutput } from '../store-adapter/testing.ts';

/** `tests::candles`: `count` minute bars with open 100+i, high 105+i, low 95+i, close 102+i. */
export function candles(count: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let i = 0; i < count; i += 1) {
    block.set(
      [i * 60_000, i * 60_000 + 59_999, 100 + i, 105 + i, 95 + i, 102 + i, 1],
      i * BAR_STRIDE,
    );
  }
  return block;
}

/** `tests::x_of`: the centre of slot `index`. */
export const xOf = (index: number): number => index * 20 + 10;
/** `tests::y_of`. */
export const yOf = (price: number): number => 200 - price;

/** `tests::empty`: an overlay output over 5 bars. */
export function empty(barCount = 5): DecodedPineOutput {
  return emptyPineOutput({ overlay: true, barCount });
}

/** `tests::layer`: `pine` over `bars` (all in view), on a 200 by 100 plot with 20 px slots. */
export function layer(
  pine: DecodedPineOutput,
  bars: Float64Array,
  overrides: Partial<PineRenderTarget> = {},
): PineRenderTarget {
  const count = bars.length / BAR_STRIDE;
  return {
    pine,
    bars,
    start: 0,
    end: count,
    tail: 0,
    inPane: false,
    plot: { x: 0, y: 0, width: 200, height: 100 },
    slotWidth: 20,
    dpr: 1,
    fontFamily: 'Inter',
    xForIndex: xOf,
    yFor: yOf,
    ...overrides,
  };
}

const SHAPES: ReadonlySet<string> = new Set([
  'fill',
  'stroke',
  'fillRect',
  'strokeRect',
  'fillText',
]);

/** Runs `paint` on a recording context and returns its display list. */
export function record(paint: (ctx: RecordingContext) => void): DisplayOp[] {
  const ctx = new RecordingContext();
  paint(ctx);
  return ctx.displayList();
}

/** `tests::shapes_drawn`: how many fills, strokes and texts `paint` put on the canvas. */
export function shapesDrawn(paint: (ctx: RecordingContext) => void): number {
  return record(paint).filter((op) => SHAPES.has(op.op)).length;
}

/** A filled path: the points it went through, its rounded rectangles and arcs, and its fill. */
export interface FilledPath {
  readonly points: readonly (readonly [number, number])[];
  readonly roundRects: readonly (readonly number[])[];
  readonly arcs: readonly (readonly number[])[];
  readonly fill: DisplayValue;
}

/** Every path `list` filled (`fill()`, not `fillRect`), with the fill style in force. */
export function filledPaths(list: readonly DisplayOp[]): FilledPath[] {
  const paths: FilledPath[] = [];
  let fill: DisplayValue = '#000000';
  const saved: DisplayValue[] = [];
  let points: [number, number][] = [];
  let roundRects: number[][] = [];
  let arcs: number[][] = [];
  for (const op of list) {
    if (op.op === 'set') {
      if (op.prop === 'fillStyle') fill = op.value;
      continue;
    }
    const numbers = op.args.map(Number);
    switch (op.op) {
      case 'save':
        saved.push(fill);
        break;
      case 'restore':
        fill = saved.pop() ?? fill;
        break;
      case 'beginPath':
        points = [];
        roundRects = [];
        arcs = [];
        break;
      case 'moveTo':
      case 'lineTo':
        points.push([numbers[0] ?? 0, numbers[1] ?? 0]);
        break;
      case 'roundRect':
        roundRects.push(numbers);
        break;
      case 'arc':
        arcs.push(numbers);
        break;
      case 'fill':
        paths.push({ points, roundRects, arcs, fill });
        break;
      default:
        break;
    }
  }
  return paths;
}

/** `tests::tip_label`: a red `label_down` at `x`, `price`, measured in the normal size. */
export function tipLabel(
  x: number,
  price: number,
  text: string,
  tooltip: string | null,
): Decoded<LabelOutput> {
  return {
    id: x,
    x,
    y: price,
    text,
    color: 0xff0000ff,
    textColor: 0xffffffff,
    style: 'label_down',
    size: 'normal',
    tooltip,
    textAlign: 'center',
    yloc: 'price',
    timeAnchored: false,
    forceOverlay: false,
  };
}

/** `tests::tip_cell`: a cell of row 0. */
export function tipCell(column: number, text: string, tooltip: string | null): TableCell {
  return {
    column,
    row: 0,
    text,
    textColor: 0xffffffff,
    backgroundColor: null,
    textSize: 'normal',
    columnSpan: 1,
    rowSpan: 1,
    textHorizontalAlign: 'center',
    textVerticalAlign: 'center',
    width: 0,
    height: 0,
    tooltip,
  };
}

/** `tests::tip_table`: a borderless 2 by 1 table at the top right. */
export function tipTable(cells: TableCell[]): Decoded<TableOutput> {
  return {
    id: 0,
    position: 'top_right',
    columns: 2,
    rows: 1,
    backgroundColor: null,
    borderColor: null,
    borderWidth: 0,
    frameColor: null,
    frameWidth: 0,
    cells,
    forceOverlay: false,
  };
}
