// Puts a chart engine on a page: two stacked canvases filling the host, backed at the device pixel
// ratio (at most twice the CSS pixels on a touch screen), painted on an animation frame when
// something they show changed, and the canvas measuring the text the layout needs. While the
// countdown to the forming candle's close shows, a timer wakes the chart when its text changes.
// Nothing else wakes it: a chart nothing changes on asks for no frame (a Pine output that moved
// says so through `pineChanged`).
import type { ChartSize, CreateChart, Ctx2D, LayerCanvas } from '../api/index.ts';
import { attachCrosshair } from '../crosshair/index.ts';
import { Interaction, listenForInput } from '../interaction/index.ts';
import { attachOverlays } from '../overlay/index.ts';
import { attachPineSeries } from '../pine/series/index.ts';
import { attachSeries } from '../series/index.ts';
import { ChartEngine } from './engine.ts';
import type { TextMeasure } from './frame.ts';
import { OPENING_SLOT_PX } from './opening.ts';

/** A touch screen is backed at no more than this many device pixels a CSS pixel: sharp enough. */
const TOUCH_DPR_CAP = 2;

/** The host's CSS box, and the ratio its canvases are backed at. */
function hostSize(host: HTMLElement, view: Window): ChartSize {
  const box = host.getBoundingClientRect();
  const coarse = view.matchMedia?.('(pointer: coarse)').matches === true;
  const ratio = view.devicePixelRatio > 0 ? view.devicePixelRatio : 1;
  return {
    cssWidth: box.width,
    cssHeight: box.height,
    dpr: coarse ? Math.min(ratio, TOUCH_DPR_CAP) : ratio,
  };
}

function layerCanvas(document: Document): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  Object.assign(canvas.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    display: 'block',
  });
  return canvas;
}

function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('This browser gives the chart no 2D canvas.');
  return ctx;
}

/** Text measured by a canvas in a font, its own font left as it was. */
function canvasMeasure(ctx: CanvasRenderingContext2D): TextMeasure {
  return (text, font) => {
    const previous = ctx.font;
    ctx.font = font;
    const width = ctx.measureText(text).width;
    ctx.font = previous;
    return width;
  };
}

/**
 * Makes a chart inside `host`, which it fills (`CreateChart`). The handle is the engine: every
 * setter marks what it touched, and one animation frame paints the canvases that changed. Input is
 * the interaction module's (`@md/chart/interaction`), which listens on the host; the overlay canvas
 * lets it through.
 */
export const createChart: CreateChart = (host, options) => {
  const document = host.ownerDocument;
  const view = document.defaultView ?? window;
  const scene = layerCanvas(document);
  const overlay = layerCanvas(document);
  overlay.style.pointerEvents = 'none';
  if (view.getComputedStyle(host).position === 'static') host.style.position = 'relative';
  host.append(scene, overlay);
  const contexts: Record<LayerCanvas, CanvasRenderingContext2D> = {
    scene: context(scene),
    overlay: context(overlay),
  };
  let size = hostSize(host, view);
  let request = 0;
  let clockTimer: number | null = null;
  let gone = false;

  const fit = (): void => {
    for (const canvas of [scene, overlay]) {
      canvas.width = Math.max(Math.round(size.cssWidth * size.dpr), 1);
      canvas.height = Math.max(Math.round(size.cssHeight * size.dpr), 1);
    }
  };
  const paintNow = (): void => {
    for (const ctx of Object.values(contexts)) ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    engine.paint(contexts satisfies Record<LayerCanvas, Ctx2D>);
  };
  /** Wakes the chart when the countdown's text changes, until none shows. */
  const watchClock = (): void => {
    if (clockTimer !== null) view.clearTimeout(clockTimer);
    clockTimer = null;
    const delay = gone ? null : engine.clockDelay();
    if (delay === null) return;
    clockTimer = view.setTimeout(() => {
      clockTimer = null;
      engine.checkClock();
      schedule();
      watchClock();
    }, delay);
  };
  const schedule = (): void => {
    if (request !== 0 || gone) return;
    request = view.requestAnimationFrame(() => {
      request = 0;
      if (engine.needsFrame()) {
        paintNow();
        watchClock();
      }
      // A layer still animating wants the next frame too.
      if (engine.needsFrame()) schedule();
    });
  };

  const now = options.now ?? (() => performance.now());
  const engine = new ChartEngine({
    palette: options.palette,
    ...(options.text === undefined ? {} : { text: options.text }),
    size,
    measure: canvasMeasure(contexts.overlay),
    requestFrame: schedule,
    now,
    ...(options.wallClock === undefined ? {} : { wallClock: options.wallClock }),
    ...(options.drawings === undefined ? {} : { drawings: options.drawings }),
    onResize: (next) => {
      size = next;
      fit();
      paintNow();
    },
    openingSlot: OPENING_SLOT_PX,
    createCanvas: (width, height) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      return canvas;
    },
    onDestroy: () => {
      gone = true;
      if (request !== 0) view.cancelAnimationFrame(request);
      if (clockTimer !== null) view.clearTimeout(clockTimer);
      stopListening();
      detachCrosshair();
      detachOverlays();
      detachPineSeries();
      detachSeries();
      interaction.dispose();
      scene.remove();
      overlay.remove();
    },
  });
  const look = options.look === true;
  const interaction = new Interaction(engine, { now, look });
  // The chart's bars (K-02), the compared markets (K-08) and the crosshair (K-04), which hears the
  // interaction's pointer.
  const detachSeries = attachSeries(engine);
  const detachPineSeries = attachPineSeries(engine);
  const detachOverlays = attachOverlays(engine);
  const detachCrosshair = attachCrosshair(engine, interaction, { now, legend: true });
  const stopListening = listenForInput(host, interaction, { now, look });
  fit();
  schedule();
  return engine;
};
