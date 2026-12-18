// The part of CanvasRenderingContext2D that painters may use. A browser's 2D context satisfies it
// as it is (a test pins that), and `RecordingContext` implements it in Node, so every painter runs
// in a test without a DOM and its output is a display list.
//
// Left out on purpose: images, patterns, Path2D, shadows, filters and compositing (flat style:
// no shadows or glows), and `getTransform` (DOMMatrix does not exist in Node).

/** What `measureText` reports: the advance and the boxes a label is laid out with. */
export interface Ctx2DTextMetrics {
  /** The advance of the text, in CSS pixels. */
  readonly width: number;
  /** From the baseline up to the top of the drawn glyphs. */
  readonly actualBoundingBoxAscent: number;
  /** From the baseline down to the bottom of the drawn glyphs. */
  readonly actualBoundingBoxDescent: number;
  /** From the baseline up to the top of the font's box: the same for any text in one font. */
  readonly fontBoundingBoxAscent: number;
  /** From the baseline down to the bottom of the font's box. */
  readonly fontBoundingBoxDescent: number;
}

/**
 * The canvas subset painters draw with. Units are CSS pixels: the engine scales every canvas by the
 * device pixel ratio before a frame (`FrameState.size.dpr`), so a painter that snaps a hairline to
 * device pixels does it with that ratio. A painter leaves the context as it found it (every `save`
 * restored) and clips itself; the engine clears a canvas before its layers paint.
 *
 * Gradients: add every colour stop before the gradient is assigned to `fillStyle` or
 * `strokeStyle`.
 */
export interface Ctx2D {
  // State.
  save(): void;
  restore(): void;
  globalAlpha: number;
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  miterLimit: number;
  lineDashOffset: number;
  setLineDash(segments: readonly number[]): void;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;

  // Transforms.
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  rotate(angle: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  resetTransform(): void;

  // Paths.
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  rect(x: number, y: number, width: number, height: number): void;
  roundRect(x: number, y: number, width: number, height: number, radii?: number | number[]): void;

  // Painting the path, and clipping to it.
  fill(fillRule?: CanvasFillRule): void;
  stroke(): void;
  clip(fillRule?: CanvasFillRule): void;

  // Rectangles.
  fillRect(x: number, y: number, width: number, height: number): void;
  strokeRect(x: number, y: number, width: number, height: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;

  // Text.
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): Ctx2DTextMetrics;

  // Gradients.
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient;
}

/** The names of the `Ctx2D` methods. */
export type Ctx2DMethod = {
  [K in keyof Ctx2D]: Ctx2D[K] extends (...args: never[]) => unknown ? K : never;
}[keyof Ctx2D];

/** The names of the `Ctx2D` properties a painter assigns. */
export type Ctx2DProperty = Exclude<keyof Ctx2D, Ctx2DMethod>;

/** Every name of `union` once: the list a type checker holds to it, in both directions. */
type Every<Union extends string> = { readonly [Name in Union]: true };

const METHODS: Every<Ctx2DMethod> = {
  save: true,
  restore: true,
  setLineDash: true,
  translate: true,
  scale: true,
  rotate: true,
  transform: true,
  setTransform: true,
  resetTransform: true,
  beginPath: true,
  closePath: true,
  moveTo: true,
  lineTo: true,
  quadraticCurveTo: true,
  bezierCurveTo: true,
  arc: true,
  ellipse: true,
  rect: true,
  roundRect: true,
  fill: true,
  stroke: true,
  clip: true,
  fillRect: true,
  strokeRect: true,
  clearRect: true,
  fillText: true,
  measureText: true,
  createLinearGradient: true,
};

const PROPERTIES: Every<Ctx2DProperty> = {
  globalAlpha: true,
  fillStyle: true,
  strokeStyle: true,
  lineWidth: true,
  lineCap: true,
  lineJoin: true,
  miterLimit: true,
  lineDashOffset: true,
  font: true,
  textAlign: true,
  textBaseline: true,
};

/** Every `Ctx2D` method, in the order the interface lists them. */
export const CTX2D_METHODS = Object.keys(METHODS) as readonly Ctx2DMethod[];
/** Every `Ctx2D` property, in the order the interface lists them. */
export const CTX2D_PROPERTIES = Object.keys(PROPERTIES) as readonly Ctx2DProperty[];
