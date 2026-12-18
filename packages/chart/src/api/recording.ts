// A Ctx2D that draws nothing and records every call, so a painter's output is a display list a
// Node test can compare. It keeps the context's state as a browser does (save and restore, the
// transform, the line dash, values a browser ignores), so a painter that reads state back sees
// what it would see in a browser.
import type { Ctx2D, Ctx2DMethod, Ctx2DProperty, Ctx2DTextMetrics } from './ctx2d.ts';

/** A value in a display list: JSON, so a list compares and prints the same everywhere. */
export type DisplayValue =
  | number
  | string
  | boolean
  | null
  | readonly DisplayValue[]
  | { readonly [key: string]: DisplayValue };

/**
 * One recorded call. A property assignment is a `set` with the value assigned; a method call is
 * its name and its arguments as passed (an optional argument left out is not listed). Numbers are
 * rounded to 1e-3 and `-0` reads `0`; a number that is not finite is the string `'NaN'`,
 * `'Infinity'` or `'-Infinity'`, so a painter's mistake shows instead of turning into `null`. A
 * gradient is `{ linearGradient: [x0, y0, x1, y1], stops: [[offset, colour], …] }`.
 */
export type DisplayOp =
  | { readonly op: 'set'; readonly prop: Ctx2DProperty; readonly value: DisplayValue }
  | { readonly op: Ctx2DMethod; readonly args: readonly DisplayValue[] };

/** A 2D transform as the canvas keeps it: `[a, b, c, d, e, f]`, identity `[1, 0, 0, 1, 0, 0]`. */
export type Transform2D = readonly [number, number, number, number, number, number];

/**
 * The text metric `RecordingContext` measures with, so layout tests never depend on a font: every
 * code point advances `advance` × the font size, and the ascent and descent are fixed shares of
 * it. The size is the first `<number>px` in the CSS font (`'bold 12px Inter'` is 12); a font
 * without a pixel size measures at `defaultSize`, the canvas default (`10px sans-serif`).
 */
export const FIXED_ADVANCE = { advance: 0.6, ascent: 0.8, descent: 0.2, defaultSize: 10 } as const;

/** `text` measured in `font` by the fixed-advance model, rounded as the display list is. */
export function fixedAdvanceMetrics(text: string, font: string): Ctx2DTextMetrics {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  const size = match?.[1] === undefined ? FIXED_ADVANCE.defaultSize : Number(match[1]);
  const ascent = round(FIXED_ADVANCE.ascent * size);
  const descent = round(FIXED_ADVANCE.descent * size);
  return {
    width: round([...text].length * FIXED_ADVANCE.advance * size),
    actualBoundingBoxAscent: ascent,
    actualBoundingBoxDescent: descent,
    fontBoundingBoxAscent: ascent,
    fontBoundingBoxDescent: descent,
  };
}

/** Above this a double has no fraction left to round. */
const ROUND_LIMIT = 1e15;

function round(value: number): number {
  if (Math.abs(value) >= ROUND_LIMIT) return value;
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

function shown(value: number): number | string {
  return Number.isFinite(value) ? round(value) : String(value);
}

const IDENTITY: Transform2D = [1, 0, 0, 1, 0, 0];

/** `left` × `right`: `right` applied first, as `ctx.transform` composes. */
function multiply(left: Transform2D, right: Transform2D): Transform2D {
  const [a, b, c, d, e, f] = left;
  const [ra, rb, rc, rd, re, rf] = right;
  return [
    a * ra + c * rb,
    b * ra + d * rb,
    a * rc + c * rd,
    b * rc + d * rd,
    a * re + c * rf + e,
    b * re + d * rf + f,
  ];
}

/** A gradient `RecordingContext` made: it describes itself in the display list. */
class RecordedGradient implements CanvasGradient {
  readonly #line: readonly [number, number, number, number];
  readonly #stops: [number, string][] = [];
  #assigned = false;

  constructor(line: readonly [number, number, number, number]) {
    this.#line = line;
  }

  addColorStop(offset: number, color: string): void {
    if (this.#assigned) {
      throw new Error(
        'Add every colour stop before assigning the gradient: the display list describes it ' +
          'as it was when assigned.',
      );
    }
    this.#stops.push([offset, color]);
  }

  /** Its description, from now on fixed. */
  assign(): DisplayValue {
    this.#assigned = true;
    return {
      linearGradient: this.#line.map(shown),
      stops: this.#stops.map(([offset, color]) => [shown(offset), color]),
    };
  }
}

type Paint = string | RecordedGradient;

type State = {
  globalAlpha: number;
  fillStyle: Paint;
  strokeStyle: Paint;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  miterLimit: number;
  lineDashOffset: number;
  lineDash: readonly number[];
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  transform: Transform2D;
};

/** A fresh canvas's state (HTML's defaults). */
const INITIAL: State = {
  globalAlpha: 1,
  fillStyle: '#000000',
  strokeStyle: '#000000',
  lineWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  miterLimit: 10,
  lineDashOffset: 0,
  lineDash: [],
  font: '10px sans-serif',
  textAlign: 'start',
  textBaseline: 'alphabetic',
  transform: IDENTITY,
};

/**
 * A `Ctx2D` that records. Values a browser ignores (a line width that is not positive, an alpha
 * outside 0..1, a dash with a negative length, a transform with a value that is not finite) are
 * recorded and leave the state alone, as a browser leaves it. `measureText` measures with
 * `fixedAdvanceMetrics`. Colours are kept as written. Anything but a colour string or a gradient
 * this context made is refused when assigned as a style.
 */
export class RecordingContext implements Ctx2D {
  readonly #ops: DisplayOp[] = [];
  readonly #saved: State[] = [];
  #state: State = INITIAL;

  /** Every call so far, oldest first. */
  displayList(): DisplayOp[] {
    return [...this.#ops];
  }

  /** The transform in force. */
  currentTransform(): Transform2D {
    return this.#state.transform;
  }

  /** How many `save`s are waiting for their `restore`: 0 once a painter is done. */
  saveDepth(): number {
    return this.#saved.length;
  }

  #call(op: Ctx2DMethod, args: readonly DisplayValue[]): void {
    this.#ops.push({
      op,
      args: args.map((arg) => (typeof arg === 'number' ? shown(arg) : arg)),
    });
  }

  #set(prop: Ctx2DProperty, value: DisplayValue): void {
    this.#ops.push({
      op: 'set',
      prop,
      value: typeof value === 'number' ? shown(value) : value,
    });
  }

  #update(change: Partial<State>): void {
    this.#state = { ...this.#state, ...change };
  }

  /** The paint a style assignment takes, recorded; anything else is refused before recording. */
  #paint(prop: 'fillStyle' | 'strokeStyle', value: string | CanvasGradient | CanvasPattern): Paint {
    if (typeof value === 'string') {
      this.#set(prop, value);
      return value;
    }
    if (value instanceof RecordedGradient) {
      this.#set(prop, value.assign());
      return value;
    }
    throw new TypeError(
      `${prop} takes a colour or a gradient this context made; patterns are not part of Ctx2D.`,
    );
  }

  #transform(values: readonly number[], next: () => Transform2D): void {
    if (values.every(Number.isFinite)) this.#update({ transform: next() });
  }

  // State.

  save(): void {
    this.#call('save', []);
    this.#saved.push(this.#state);
  }

  restore(): void {
    this.#call('restore', []);
    this.#state = this.#saved.pop() ?? this.#state;
  }

  get globalAlpha(): number {
    return this.#state.globalAlpha;
  }
  set globalAlpha(value: number) {
    this.#set('globalAlpha', value);
    if (value >= 0 && value <= 1) this.#update({ globalAlpha: value });
  }

  get fillStyle(): string | CanvasGradient {
    return this.#state.fillStyle;
  }
  set fillStyle(value: string | CanvasGradient | CanvasPattern) {
    this.#update({ fillStyle: this.#paint('fillStyle', value) });
  }

  get strokeStyle(): string | CanvasGradient {
    return this.#state.strokeStyle;
  }
  set strokeStyle(value: string | CanvasGradient | CanvasPattern) {
    this.#update({ strokeStyle: this.#paint('strokeStyle', value) });
  }

  get lineWidth(): number {
    return this.#state.lineWidth;
  }
  set lineWidth(value: number) {
    this.#set('lineWidth', value);
    if (Number.isFinite(value) && value > 0) this.#update({ lineWidth: value });
  }

  get lineCap(): CanvasLineCap {
    return this.#state.lineCap;
  }
  set lineCap(value: CanvasLineCap) {
    this.#set('lineCap', value);
    this.#update({ lineCap: value });
  }

  get lineJoin(): CanvasLineJoin {
    return this.#state.lineJoin;
  }
  set lineJoin(value: CanvasLineJoin) {
    this.#set('lineJoin', value);
    this.#update({ lineJoin: value });
  }

  get miterLimit(): number {
    return this.#state.miterLimit;
  }
  set miterLimit(value: number) {
    this.#set('miterLimit', value);
    if (Number.isFinite(value) && value > 0) this.#update({ miterLimit: value });
  }

  get lineDashOffset(): number {
    return this.#state.lineDashOffset;
  }
  set lineDashOffset(value: number) {
    this.#set('lineDashOffset', value);
    if (Number.isFinite(value)) this.#update({ lineDashOffset: value });
  }

  setLineDash(segments: readonly number[]): void {
    this.#call('setLineDash', [segments.map(shown)]);
    if (segments.every((length) => Number.isFinite(length) && length >= 0)) {
      // An odd list repeats, as the canvas specifies.
      const lineDash = segments.length % 2 === 0 ? [...segments] : [...segments, ...segments];
      this.#update({ lineDash });
    }
  }

  /** The dash in force, as `getLineDash` would report it (not part of `Ctx2D`). */
  lineDash(): readonly number[] {
    return this.#state.lineDash;
  }

  get font(): string {
    return this.#state.font;
  }
  set font(value: string) {
    this.#set('font', value);
    this.#update({ font: value });
  }

  get textAlign(): CanvasTextAlign {
    return this.#state.textAlign;
  }
  set textAlign(value: CanvasTextAlign) {
    this.#set('textAlign', value);
    this.#update({ textAlign: value });
  }

  get textBaseline(): CanvasTextBaseline {
    return this.#state.textBaseline;
  }
  set textBaseline(value: CanvasTextBaseline) {
    this.#set('textBaseline', value);
    this.#update({ textBaseline: value });
  }

  // Transforms.

  translate(x: number, y: number): void {
    this.#call('translate', [x, y]);
    this.#transform([x, y], () => multiply(this.#state.transform, [1, 0, 0, 1, x, y]));
  }

  scale(x: number, y: number): void {
    this.#call('scale', [x, y]);
    this.#transform([x, y], () => multiply(this.#state.transform, [x, 0, 0, y, 0, 0]));
  }

  rotate(angle: number): void {
    this.#call('rotate', [angle]);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    this.#transform([angle], () => multiply(this.#state.transform, [cos, sin, -sin, cos, 0, 0]));
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.#call('transform', [a, b, c, d, e, f]);
    this.#transform([a, b, c, d, e, f], () => multiply(this.#state.transform, [a, b, c, d, e, f]));
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.#call('setTransform', [a, b, c, d, e, f]);
    this.#transform([a, b, c, d, e, f], () => [a, b, c, d, e, f]);
  }

  resetTransform(): void {
    this.#call('resetTransform', []);
    this.#update({ transform: IDENTITY });
  }

  // Paths.

  beginPath(): void {
    this.#call('beginPath', []);
  }

  closePath(): void {
    this.#call('closePath', []);
  }

  moveTo(x: number, y: number): void {
    this.#call('moveTo', [x, y]);
  }

  lineTo(x: number, y: number): void {
    this.#call('lineTo', [x, y]);
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.#call('quadraticCurveTo', [cpx, cpy, x, y]);
  }

  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void {
    this.#call('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
  }

  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void {
    const args = [x, y, radius, startAngle, endAngle];
    this.#call('arc', counterclockwise === undefined ? args : [...args, counterclockwise]);
  }

  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void {
    const args = [x, y, radiusX, radiusY, rotation, startAngle, endAngle];
    this.#call('ellipse', counterclockwise === undefined ? args : [...args, counterclockwise]);
  }

  rect(x: number, y: number, width: number, height: number): void {
    this.#call('rect', [x, y, width, height]);
  }

  roundRect(x: number, y: number, width: number, height: number, radii?: number | number[]): void {
    const args = [x, y, width, height];
    if (radii === undefined) this.#call('roundRect', args);
    else this.#call('roundRect', [...args, Array.isArray(radii) ? radii.map(shown) : radii]);
  }

  // Painting the path, and clipping to it.

  fill(fillRule?: CanvasFillRule): void {
    this.#call('fill', fillRule === undefined ? [] : [fillRule]);
  }

  stroke(): void {
    this.#call('stroke', []);
  }

  clip(fillRule?: CanvasFillRule): void {
    this.#call('clip', fillRule === undefined ? [] : [fillRule]);
  }

  // Rectangles.

  fillRect(x: number, y: number, width: number, height: number): void {
    this.#call('fillRect', [x, y, width, height]);
  }

  strokeRect(x: number, y: number, width: number, height: number): void {
    this.#call('strokeRect', [x, y, width, height]);
  }

  clearRect(x: number, y: number, width: number, height: number): void {
    this.#call('clearRect', [x, y, width, height]);
  }

  // Text.

  fillText(text: string, x: number, y: number, maxWidth?: number): void {
    this.#call('fillText', maxWidth === undefined ? [text, x, y] : [text, x, y, maxWidth]);
  }

  measureText(text: string): Ctx2DTextMetrics {
    this.#call('measureText', [text]);
    return fixedAdvanceMetrics(text, this.#state.font);
  }

  // Gradients.

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
    this.#call('createLinearGradient', [x0, y0, x1, y1]);
    return new RecordedGradient([x0, y0, x1, y1]);
  }
}
