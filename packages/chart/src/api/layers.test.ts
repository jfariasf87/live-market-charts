import { describe, expect, it } from 'vitest';
import type { Ctx2D } from './ctx2d.ts';
import type { FrameState } from './frame.ts';
import { type FramePart, LAYERS, type Layer, type LayerCanvas, LayerStack } from './layers.ts';
import { RecordingContext } from './recording.ts';

/** Only what `LayerStack` reads of a frame: its size. */
const frame = { size: { cssWidth: 300, cssHeight: 150, dpr: 2 } } as FrameState;

/** A layer that records its paints by filling a rect named after it. */
function layer(
  id: string,
  canvas: LayerCanvas,
  order: number,
  reads: readonly FramePart[],
  animating?: () => boolean,
): Layer {
  return {
    id,
    canvas,
    order,
    reads,
    paint(ctx: Ctx2D) {
      ctx.fillText(id, 0, 0);
    },
    ...(animating === undefined ? {} : { animating }),
  };
}

/** The ids each canvas painted, in order, and which canvases were painted. */
function paint(stack: LayerStack): { painted: LayerCanvas[]; scene: string[]; overlay: string[] } {
  const scene = new RecordingContext();
  const overlay = new RecordingContext();
  const painted = stack.paint(frame, { scene, overlay });
  const ids = (ctx: RecordingContext): string[] =>
    ctx.displayList().flatMap((entry) => (entry.op === 'fillText' ? [String(entry.args[0])] : []));
  return { painted, scene: ids(scene), overlay: ids(overlay) };
}

describe('LAYERS', () => {
  it("follows chart-canvas.md's Layering, back to front, the last price over the drawings' tags", () => {
    const back = Object.entries(LAYERS)
      .sort(([, a], [, b]) => a.order - b.order)
      .map(([name]) => name);
    expect(back).toEqual([
      'backdrop',
      'grid',
      'watermark',
      'pineBehind',
      'compare',
      'series',
      'pineFront',
      'drawings',
      'pineTables',
      'timeAxis',
      'drawingTags',
      'lastPrice',
      'panes',
      'drawingEdit',
      'crosshair',
      'navigation',
    ]);
  });

  it('puts every overlay slot over every scene slot, a hundred apart', () => {
    const slots = Object.values(LAYERS);
    const scene = slots.filter((slot) => slot.canvas === 'scene').map((slot) => slot.order);
    const overlay = slots.filter((slot) => slot.canvas === 'overlay').map((slot) => slot.order);
    expect(Math.max(...scene)).toBeLessThan(Math.min(...overlay));
    expect(new Set(slots.map((slot) => slot.order)).size).toBe(slots.length);
    expect(slots.every((slot) => slot.order % 100 === 0)).toBe(true);
  });
});

describe('LayerStack', () => {
  it('paints each canvas back to front, equal orders in the order they were added', () => {
    const stack = new LayerStack();
    stack.add(layer('crosshair', 'overlay', LAYERS.crosshair.order, ['pointer']));
    stack.add(layer('series', 'scene', LAYERS.series.order, ['bars']));
    stack.add(layer('grid', 'scene', LAYERS.grid.order, ['view']));
    stack.add(layer('volume', 'scene', LAYERS.series.order + 1, ['bars']));
    stack.add(layer('series-2', 'scene', LAYERS.series.order, ['bars']));
    expect(stack.layersOf('scene').map((held) => held.id)).toEqual([
      'grid',
      'series',
      'series-2',
      'volume',
    ]);
    expect(paint(stack)).toEqual({
      painted: ['scene', 'overlay'],
      scene: ['grid', 'series', 'series-2', 'volume'],
      overlay: ['crosshair'],
    });
  });

  it('clears a canvas before painting it, in CSS pixels', () => {
    const stack = new LayerStack();
    stack.add(layer('grid', 'scene', LAYERS.grid.order, ['view']));
    const scene = new RecordingContext();
    stack.paint(frame, { scene, overlay: new RecordingContext() });
    expect(scene.displayList()[0]).toEqual({ op: 'clearRect', args: [0, 0, 300, 150] });
  });

  it('repaints only the canvases holding a layer that reads what changed', () => {
    const stack = new LayerStack();
    stack.add(layer('series', 'scene', LAYERS.series.order, ['bars', 'view']));
    stack.add(layer('crosshair', 'overlay', LAYERS.crosshair.order, ['pointer', 'view']));
    paint(stack);
    expect(stack.needsFrame()).toBe(false);
    expect(paint(stack).painted).toEqual([]);

    stack.changed(['pointer']);
    expect(stack.needsFrame()).toBe(true);
    expect(paint(stack)).toEqual({ painted: ['overlay'], scene: [], overlay: ['crosshair'] });

    stack.changed(['bars']);
    expect(paint(stack).painted).toEqual(['scene']);

    stack.changed(['view']);
    expect(paint(stack).painted).toEqual(['scene', 'overlay']);

    stack.changed(['pine', 'theme']);
    expect(stack.needsFrame()).toBe(false);
  });

  it('keeps a canvas dirty while one of its layers animates', () => {
    let fading = true;
    const stack = new LayerStack();
    stack.add(layer('marks', 'overlay', LAYERS.crosshair.order, ['pointer'], () => fading));
    stack.add(layer('series', 'scene', LAYERS.series.order, ['bars']));
    expect(paint(stack).painted).toEqual(['scene', 'overlay']);
    expect(stack.needsFrame()).toBe(true);
    expect(paint(stack).painted).toEqual(['overlay']);
    fading = false;
    expect(paint(stack).painted).toEqual(['overlay']);
    expect(stack.needsFrame()).toBe(false);
  });

  it('repaints the canvas a layer joins or leaves, and refuses a second layer with one id', () => {
    const stack = new LayerStack();
    stack.add(layer('series', 'scene', LAYERS.series.order, ['bars']));
    paint(stack);
    stack.add(layer('crosshair', 'overlay', LAYERS.crosshair.order, ['pointer']));
    expect(paint(stack).painted).toEqual(['overlay']);
    expect(() => stack.add(layer('series', 'scene', 1, []))).toThrow(/already on this chart/);
    stack.remove('series');
    expect(paint(stack)).toEqual({ painted: ['scene'], scene: [], overlay: [] });
    stack.remove('missing');
    expect(stack.needsFrame()).toBe(false);
  });
});
