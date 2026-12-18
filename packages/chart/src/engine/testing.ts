// Ported from DegenView src/ui/chart/card/canvas_tests.rs (`series`, `Drawn`, `gather`)
// (GPL-3.0-only).
// Test support for the chart's modules: DegenView's test candles, a palette, an engine painting
// into recording contexts, and a reader that replays a display list into what reached the canvas
// (texts, stroked segments, filled rectangles), as DegenView's tests gather egui's shapes. Only
// tests import this file; the package's surface is its `index.ts` files.
import { BAR_STRIDE } from '@md/protocol/base';
import {
  type ChartPalette,
  type DisplayOp,
  type DisplayValue,
  FRAME_PARTS,
  fixedAdvanceMetrics,
  RecordingContext,
} from '../api/index.ts';
import { ChartEngine, type EngineOptions } from './engine.ts';

export const HOUR = 3_600_000;
/** The window DegenView's canvas tests draw the chart in. */
export const SIZE = { cssWidth: 760, cssHeight: 520, dpr: 1 } as const;
/** A wall clock long after every test bar, so no constructed bar is still forming. */
const LATE = Date.UTC(2100, 0, 1);

/** DegenView's `canvas_tests::series`: `count` hourly bars swinging around a slow climb. */
export function series(count: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let index = 0; index < count; index += 1) {
    const close = 100 + Math.sin(index * 0.7) * 20 + index * 0.5;
    block.set(
      [index * HOUR, (index + 1) * HOUR - 1, close - 1, close + 2, close - 3, close, 10 + index],
      index * BAR_STRIDE,
    );
  }
  return block;
}

/** A dark palette, as the app hands over: hex and `rgba()` colours, Inter. */
export const PALETTE: ChartPalette = {
  surface: '#16181c',
  grid: '#2b2f36',
  text: '#e8eaed',
  textSecondary: '#9aa0a6',
  border: '#3c4048',
  watermark: 'rgba(255, 255, 255, 0.086)',
  crosshair: 'rgba(135, 135, 135, 0.6)',
  gradientBottom: '#191c22',
  fontFamily: 'Inter',
};

/** Text measured by the recording context's fixed advance, so no test depends on a font. */
export const fixedMeasure = (text: string, font: string): number =>
  fixedAdvanceMetrics(text, font).width;

/** An engine on DegenView's test window, its clocks still, measuring with the fixed advance. */
export function testEngine(options: Partial<EngineOptions> = {}): ChartEngine {
  return new ChartEngine({
    palette: PALETTE,
    size: SIZE,
    measure: fixedMeasure,
    now: () => 0,
    wallClock: () => LATE,
    ...options,
  });
}

/** Paints every canvas of `engine` afresh into new recording contexts. */
export function paintAll(engine: ChartEngine): {
  scene: RecordingContext;
  overlay: RecordingContext;
} {
  const scene = new RecordingContext();
  const overlay = new RecordingContext();
  engine.layers.changed([...FRAME_PARTS]);
  engine.paint({ scene, overlay });
  return { scene, overlay };
}

/** A text that reached the canvas, with the state it was set in. */
export interface DrawnText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly color: DisplayValue;
  readonly align: string;
  readonly baseline: string;
}

/** A stroked straight segment, with the line it was stroked in. */
export interface DrawnSegment {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  readonly color: DisplayValue;
  readonly width: number;
  readonly dash: readonly number[];
}

/** A filled rectangle, with its fill (a colour, or a gradient's description). */
export interface DrawnRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill: DisplayValue;
}

/** What a display list put on the canvas. */
export interface Drawn {
  readonly texts: DrawnText[];
  readonly segments: DrawnSegment[];
  readonly rects: DrawnRect[];
}

interface ReplayState {
  fillStyle: DisplayValue;
  strokeStyle: DisplayValue;
  lineWidth: number;
  dash: number[];
  font: string;
  textAlign: string;
  textBaseline: string;
}

const numbers = (args: readonly DisplayValue[]): number[] => args.map((arg) => Number(arg));

/**
 * Replays `list` (`gather`): every text, every straight segment of a stroked path and every filled
 * rectangle, each with the canvas state it was drawn in, `save` and `restore` followed.
 */
export function gather(list: readonly DisplayOp[]): Drawn {
  const drawn: Drawn = { texts: [], segments: [], rects: [] };
  let state: ReplayState = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    dash: [],
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
  };
  const saved: ReplayState[] = [];
  let path: [number, number][][] = [];
  for (const entry of list) {
    if (entry.op === 'set') {
      const { prop, value } = entry;
      if (prop === 'fillStyle' || prop === 'strokeStyle') state = { ...state, [prop]: value };
      if (prop === 'lineWidth') state = { ...state, lineWidth: Number(value) };
      if (prop === 'font' || prop === 'textAlign' || prop === 'textBaseline') {
        state = { ...state, [prop]: String(value) };
      }
      continue;
    }
    const args = entry.args;
    switch (entry.op) {
      case 'save':
        saved.push(state);
        break;
      case 'restore':
        state = saved.pop() ?? state;
        break;
      case 'setLineDash':
        state = { ...state, dash: numbers((args[0] as readonly DisplayValue[]) ?? []) };
        break;
      case 'beginPath':
        path = [];
        break;
      case 'moveTo': {
        const [x, y] = numbers(args);
        path.push([[x ?? 0, y ?? 0]]);
        break;
      }
      case 'lineTo': {
        const [x, y] = numbers(args);
        path.at(-1)?.push([x ?? 0, y ?? 0]);
        break;
      }
      case 'stroke':
        for (const points of path) {
          for (let index = 1; index < points.length; index += 1) {
            drawn.segments.push({
              from: points[index - 1] ?? [0, 0],
              to: points[index] ?? [0, 0],
              color: state.strokeStyle,
              width: state.lineWidth,
              dash: state.dash,
            });
          }
        }
        break;
      case 'fillText': {
        const [x, y] = numbers(args.slice(1, 3));
        drawn.texts.push({
          text: String(args[0]),
          x: x ?? 0,
          y: y ?? 0,
          font: state.font,
          color: state.fillStyle,
          align: state.textAlign,
          baseline: state.textBaseline,
        });
        break;
      }
      case 'fillRect': {
        const [x, y, width, height] = numbers(args);
        drawn.rects.push({
          x: x ?? 0,
          y: y ?? 0,
          width: width ?? 0,
          height: height ?? 0,
          fill: state.fillStyle,
        });
        break;
      }
      default:
        break;
    }
  }
  return drawn;
}
