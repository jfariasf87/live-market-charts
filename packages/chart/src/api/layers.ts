// How a chart is painted: two stacked canvases, each a list of layers painted back to front, and
// repainted only when something a layer of it reads has changed. The scene canvas holds what moves
// with the data; the overlay canvas over it holds what moves with the pointer, so a pointer move
// repaints the crosshair and handles and never the bars.
import type { Ctx2D } from './ctx2d.ts';
import type { FrameState } from './frame.ts';

/** The two canvases, back to front. */
export const LAYER_CANVASES = ['scene', 'overlay'] as const;
export type LayerCanvas = (typeof LAYER_CANVASES)[number];

/**
 * The parts of a frame a change can touch, which a layer declares it reads.
 *
 * - `layout`: the size or pixel ratio, the header inset, an axis width, the panes' rectangles.
 * - `theme`: the palette or the canvas settings.
 * - `look`: the chart type, its style, the scale mode, the market.
 * - `bars`: the bars held.
 * - `view`: the viewport (bars in view, price range): the window, the scales and the projection.
 * - `pine`: a Pine output or placement.
 * - `overlays`: the compared markets or their bars.
 * - `drawings`: the drawing set, the selection, the hovered drawing, the drawing preferences.
 * - `tool`: the armed tool, and the drawing gesture in progress (the drawing layer's own state).
 * - `pointer`: the pointer's place, the long press, the cursor mode.
 * - `clock`: the wall clock, as far as the countdown to the forming candle's close reads it.
 */
export const FRAME_PARTS = [
  'layout',
  'theme',
  'look',
  'bars',
  'view',
  'pine',
  'overlays',
  'drawings',
  'tool',
  'pointer',
  'clock',
] as const;
export type FramePart = (typeof FRAME_PARTS)[number];

/**
 * One painter. `paint` draws from the frame alone (and, for the drawing layer, its own gesture
 * state), leaves the context as it found it and clips itself (bars are cut at the plot's edge:
 * chart-navigation.md, One viewport). Layers of one canvas paint in `order`, lowest first; equal
 * orders paint in the order they were added.
 */
export interface Layer {
  /** Unique within a chart. */
  readonly id: string;
  readonly canvas: LayerCanvas;
  /** A slot of `LAYERS`; a task with several layers in one slot uses its order plus 1 to 99. */
  readonly order: number;
  /** What it paints from: a change to one of these repaints its canvas. */
  readonly reads: readonly FramePart[];
  paint(ctx: Ctx2D, frame: FrameState): void;
  /**
   * Whether it changes with time alone right now (a fading mark): while it says so, its canvas
   * is painted again every animation frame. Absent is never.
   */
  animating?(frame: FrameState): boolean;
}

/** A place in the paint order. */
export type LayerSlot = { readonly canvas: LayerCanvas; readonly order: number };

/**
 * The paint order, back to front: chart-canvas.md's Layering ("backdrop → grid → watermark → Pine
 * behind-chart visuals → main series → indicators and Pine foreground → drawings → replay overlay →
 * last-price tag → time axis → script panes and their separators → crosshair → paper-trading
 * markers → navigation buttons"), with what that list leaves out placed where DegenView's
 * `paint_frame` (src/ui/chart/card/frame.rs) paints it: compared markets between the Pine visuals
 * behind the chart and the main series, Pine tables after the drawings, the drawings' axis tags
 * after the time axis. The replay overlay and the paper-trading markers have no slot: v1 has no
 * replay and draws no orders on the chart. Every overlay slot comes after every scene slot, as the
 * overlay canvas lies over the scene.
 */
export const LAYERS = {
  /** The background, solid or gradient, under the plot, the scales and the panes. */
  backdrop: { canvas: 'scene', order: 100 },
  /** Grid lines, the price axis' labels and the scale lines (they share one tick list). */
  grid: { canvas: 'scene', order: 200 },
  watermark: { canvas: 'scene', order: 300 },
  /** Pine `bgcolor()` and the visuals of scripts behind the chart. */
  pineBehind: { canvas: 'scene', order: 400 },
  /** Compared markets' lines: over the visuals behind the chart, under the main series. */
  compare: { canvas: 'scene', order: 500 },
  /** The chart's own bars, in its chart type. */
  series: { canvas: 'scene', order: 600 },
  /** Pine plots, shapes, drawing objects and strategy trades in front of the chart. */
  pineFront: { canvas: 'scene', order: 700 },
  /** The user's drawings. */
  drawings: { canvas: 'scene', order: 800 },
  /** Pine tables. */
  pineTables: { canvas: 'scene', order: 900 },
  timeAxis: { canvas: 'scene', order: 1000 },
  /** The drawings' price and time tags on the axes, which the plot's clip cannot reach. */
  drawingTags: { canvas: 'scene', order: 1100 },
  /**
   * The last-price line and tag, the countdown under it and the compared markets' last-value tags:
   * over the drawings' tags, so a horizontal line at the price never hides the live price or the
   * time left (DegenView paints them under the drawings' tags). The time
   * axis paints only its labels, so a tag at the plot's foot reaches it as before.
   */
  lastPrice: { canvas: 'scene', order: 1200 },
  /** Script panes: separators, contents, axes, title strips and their buttons. */
  panes: { canvas: 'scene', order: 1300 },
  /** The drawing being placed or edited, the selection's handles, the Eraser's marks. */
  drawingEdit: { canvas: 'overlay', order: 1400 },
  /** The crosshair, its tags, the readout, the values tooltip, the dot and demonstration marks. */
  crosshair: { canvas: 'overlay', order: 1500 },
  /** Zoom, scroll and reset at the foot of the plot. */
  navigation: { canvas: 'overlay', order: 1600 },
} as const satisfies Readonly<Record<string, LayerSlot>>;

/**
 * The layers of one chart and which canvases need painting: the engine's paint loop. The engine
 * reports every change with `changed`, asks `needsFrame` whether to request an animation frame, and
 * then calls `paint` with each canvas's context, already scaled by the device pixel ratio.
 */
export class LayerStack {
  #layers: Layer[] = [];
  readonly #dirty = new Set<LayerCanvas>();

  /** Adds a layer; its canvas is painted again. Ids are unique. */
  add(layer: Layer): void {
    if (this.#layers.some((held) => held.id === layer.id)) {
      throw new Error(`A layer ${layer.id} is already on this chart.`);
    }
    this.#layers.push(layer);
    this.#dirty.add(layer.canvas);
  }

  /** Removes the layer with `id`, if there is one; its canvas is painted again. */
  remove(id: string): void {
    const layer = this.#layers.find((held) => held.id === id);
    if (layer === undefined) return;
    this.#layers = this.#layers.filter((held) => held !== layer);
    this.#dirty.add(layer.canvas);
  }

  /** The layers of `canvas`, back to front. */
  layersOf(canvas: LayerCanvas): readonly Layer[] {
    return this.#layers
      .filter((layer) => layer.canvas === canvas)
      .map((layer, added) => ({ layer, added }))
      .sort((a, b) => a.layer.order - b.layer.order || a.added - b.added)
      .map(({ layer }) => layer);
  }

  /** Marks dirty every canvas holding a layer that reads one of `parts`. */
  changed(parts: readonly FramePart[]): void {
    for (const layer of this.#layers) {
      if (layer.reads.some((part) => parts.includes(part))) this.#dirty.add(layer.canvas);
    }
  }

  /** Whether a canvas waits to be painted. */
  needsFrame(): boolean {
    return this.#dirty.size > 0;
  }

  /**
   * Clears and paints every dirty canvas from `frame`, its layers back to front, and returns the
   * canvases painted. A canvas with a layer still animating stays dirty for the next frame.
   */
  paint(frame: FrameState, contexts: Readonly<Record<LayerCanvas, Ctx2D>>): LayerCanvas[] {
    const painted = LAYER_CANVASES.filter((canvas) => this.#dirty.has(canvas));
    this.#dirty.clear();
    for (const canvas of painted) {
      const ctx = contexts[canvas];
      ctx.clearRect(0, 0, frame.size.cssWidth, frame.size.cssHeight);
      for (const layer of this.layersOf(canvas)) layer.paint(ctx, frame);
    }
    for (const layer of this.#layers) {
      if (layer.animating?.(frame) === true) this.#dirty.add(layer.canvas);
    }
    return painted;
  }
}
