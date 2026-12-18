// Ported from DegenView src/ui/chart/card/{tests,navigation_tests,canvas_tests}.rs (the handle's
// behaviour: what moves the view, what the chart says, what repaints) (GPL-3.0-only).
import { ConstructedBars } from '@md/core/chart/synthetic';
import { BAR_STRIDE } from '@md/protocol/base';
import type { StoredDrawing } from '@md/protocol/drawing';
import { DEFAULT_VISIBLE_BARS } from '@md/protocol/layout';
import { describe, expect, it, vi } from 'vitest';
import {
  BAR_OFFSET,
  barCount,
  type ChartEventName,
  type ChartEvents,
  LAYERS,
  type Layer,
  type PineOutputView,
  RecordingContext,
} from '../api/index.ts';
import type { ChartEngine } from './engine.ts';
import { HOUR, paintAll, series, testEngine } from './testing.ts';

function listen<Name extends ChartEventName>(engine: ChartEngine, name: Name): ChartEvents[Name][] {
  const events: ChartEvents[Name][] = [];
  engine.on(name, (event) => events.push(event));
  return events;
}

const placement = (order: number, paneCollapsed = false) => ({
  name: `Script ${order}`,
  visible: true,
  visualOrder: 'script' as const,
  paneCollapsed,
  order,
});

function view(revision: number, overlay = false): PineOutputView & { revision: number } {
  return { overlay, revision } as unknown as PineOutputView & { revision: number };
}

/** One more bar after `block`'s last, an hour on. */
function nextBar(block: Float64Array, index: number): Float64Array {
  const close = 150 + index;
  return new Float64Array([
    index * HOUR,
    (index + 1) * HOUR - 1,
    close,
    close + 1,
    close - 1,
    close,
    1,
  ]);
}

describe('bars and the view', () => {
  it('the first bars say where the view is and ask for older history at once', () => {
    const engine = testEngine();
    const moved = listen(engine, 'viewportChanged');
    const older = listen(engine, 'olderHistoryNeeded');
    engine.setBars(series(300));
    expect(moved).toEqual([
      {
        viewport: {},
        cause: 'data',
        visibleTimes: {
          // The newest bars at rest: the window ends at the newest and spans the visible bars.
          first: (300 - DEFAULT_VISIBLE_BARS) * HOUR,
          last: 299 * HOUR,
        },
      },
    ]);
    expect(older).toEqual([{ oldestTime: 0 }]);
  });

  it('a live update of the forming bar moves nothing and says nothing', () => {
    const engine = testEngine();
    const bars = series(300);
    engine.setBars(bars);
    const moved = listen(engine, 'viewportChanged');
    const forming = bars.slice(299 * BAR_STRIDE);
    forming[BAR_OFFSET.close] = 999;
    engine.spliceBars(299, forming);
    expect(moved).toEqual([]);
    expect(engine.frame().candles[299 * BAR_STRIDE + BAR_OFFSET.close]).toBe(999);
    // The block handed over first is never written to.
    expect(bars[299 * BAR_STRIDE + BAR_OFFSET.close]).not.toBe(999);
  });

  it('a new bar while the newest is in view slides the chart one slot', () => {
    const engine = testEngine();
    engine.setBars(series(300));
    const before = engine.frame().window;
    engine.spliceBars(300, nextBar(series(300), 300));
    const after = engine.frame().window;
    expect(engine.viewport.horizontal.rightOffset).toBe(0);
    expect([after.start, after.end]).toEqual([before.start + 1, before.end + 1]);
  });

  it('a new bar while the view is scrolled back keeps the same bars on screen', () => {
    const engine = testEngine();
    engine.setBars(series(300));
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: 120, rightOffset: 60 } },
      'user',
    );
    const before = engine.frame().window;
    const moved = listen(engine, 'viewportChanged');
    engine.spliceBars(300, nextBar(series(300), 300));
    const after = engine.frame().window;
    expect(engine.viewport.horizontal.rightOffset).toBe(61);
    expect([after.start, after.end]).toEqual([before.start, before.end]);
    // The view still shows what it showed; only its saved offset moved.
    expect(moved.map((event) => [event.cause, event.visibleTimes])).toEqual([
      ['data', { first: before.start * HOUR, last: (before.end - 1) * HOUR }],
    ]);
  });

  it('an older page goes in front without moving the view', () => {
    const engine = testEngine();
    const all = series(400);
    engine.setBars(all.slice(100 * BAR_STRIDE));
    const shown = engine.frame().window;
    const times = [shown.start, shown.end].map(
      (index) => engine.frame().bars[index * BAR_STRIDE] ?? 0,
    );
    engine.prependBars(all.slice(0, 100 * BAR_STRIDE));
    const after = engine.frame().window;
    expect(barCount(engine.frame().candles)).toBe(400);
    expect(
      [after.start, after.end].map((index) => engine.frame().bars[index * BAR_STRIDE] ?? 0),
    ).toEqual(times);
  });

  it('the view asks for older history while it is within two screens of the oldest bar', () => {
    const engine = testEngine();
    engine.setBars(series(1000));
    const older = listen(engine, 'olderHistoryNeeded');
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: 120, rightOffset: 100 } },
      'user',
    );
    expect(older).toEqual([]);
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: 120, rightOffset: 700 } },
      'user',
    );
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: 120, rightOffset: 720 } },
      'user',
    );
    expect(older).toEqual([{ oldestTime: 0 }, { oldestTime: 0 }]);
  });

  it('setting the same viewport again says nothing; a saved one comes back as it was saved', () => {
    const engine = testEngine();
    engine.setBars(series(300));
    const moved = listen(engine, 'viewportChanged');
    engine.setViewport({
      visibleBars: 80,
      rightOffset: 12.5,
      priceRange: { minimum: 90, maximum: 210 },
    });
    engine.setViewport({
      visibleBars: 80,
      rightOffset: 12.5,
      priceRange: { minimum: 90, maximum: 210 },
    });
    expect(moved.map((event) => event.cause)).toEqual(['api']);
    expect(engine.getViewport()).toEqual({
      visibleBars: 80,
      rightOffset: 12.5,
      priceRange: { minimum: 90, maximum: 210 },
    });
    const scale = engine.frame().scale;
    expect([scale?.minimum, scale?.maximum]).toEqual([90, 210]);
    engine.resetView();
    expect(engine.getViewport()).toEqual({});
  });
});

describe('scrolling to a time', () => {
  it('scrollToTime puts the bar in the middle, goes to the oldest before history, and needs bars', () => {
    const engine = testEngine();
    expect(engine.scrollToTime(0)).toBe('no_bars');
    engine.setBars(series(1000));
    expect(engine.scrollToTime(500 * HOUR + 1)).toBe('scrolled');
    // DegenView centres the bar among the visible bars; the free slots past them are not counted.
    const { window } = engine.frame();
    const fromLeft = 500 + 0.5 - (window.start - window.lead);
    expect(Math.abs(fromLeft - DEFAULT_VISIBLE_BARS / 2)).toBeLessThanOrEqual(1);
    expect(engine.scrollToTime(-HOUR)).toBe('before_history');
    expect(engine.frame().window.start).toBe(0);
    expect(engine.scrollToTime(5_000 * HOUR)).toBe('scrolled');
    expect(engine.frame().window.end).toBe(1000);
  });
});

describe('the market and the chart type', () => {
  it('a new market drops the bars and the compared bars and puts the view back', () => {
    const engine = testEngine();
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
    engine.setBars(series(300));
    engine.setOverlays([{ overlay: { id: 'eth' } as never, bars: series(10) }]);
    engine.setViewport({ rightOffset: 30 });
    const moved = listen(engine, 'viewportChanged');
    engine.setMarket({ market: { source: 'binance', symbol: 'ETHUSDT' }, timeframe: '1h' });
    const frame = engine.frame();
    expect(barCount(frame.candles)).toBe(0);
    expect(frame.overlays.map((overlay) => overlay.bars)).toEqual([null]);
    expect(engine.getViewport()).toEqual({});
    expect(moved.at(-1)?.cause).toBe('api');
    expect(frame.scale).toBeNull();
  });

  it('the same market with another title keeps its bars', () => {
    const engine = testEngine();
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
    engine.setBars(series(300));
    engine.setMarket({
      market: { source: 'binance', symbol: 'BTCUSDT' },
      timeframe: '1h',
      title: 'Bitcoin',
    });
    expect(barCount(engine.frame().candles)).toBe(300);
    expect(engine.frame().market?.title).toBe('Bitcoin');
  });

  it('a price-based type draws its own bars and starts from its newest', () => {
    const engine = testEngine();
    engine.setBars(series(300));
    engine.setViewport({ rightOffset: 40 });
    engine.setChartType('renko');
    const frame = engine.frame();
    expect(engine.viewport.horizontal.rightOffset).toBe(0);
    expect(frame.bars).not.toBe(frame.candles);
    expect(barCount(frame.candles)).toBe(300);
    expect(barCount(frame.bars)).toBeGreaterThan(0);
    // Back to candles, the bars are the candles again.
    engine.setChartType('candles');
    expect(engine.frame().bars).toEqual(engine.frame().candles);
  });
});

describe('drawings', () => {
  const drawing = (id: string) => ({ id }) as unknown as StoredDrawing;

  it('a selection keeps only drawings in the set, and says what it kept', () => {
    const engine = testEngine();
    engine.setDrawings([drawing('a'), drawing('b')]);
    const selected = listen(engine, 'drawingsSelected');
    engine.selectDrawings(['b', 'gone']);
    expect(selected).toEqual([{ ids: ['b'] }]);
    expect(engine.frame().drawings.selected).toEqual(['b']);
    engine.setDrawings([drawing('a')]);
    expect(engine.frame().drawings.selected).toEqual([]);
  });

  it('arming a tool drops the drawing gesture in progress', () => {
    const abandon = vi.fn();
    const engine = testEngine({
      drawings: { layers: [], pointer: vi.fn(), key: vi.fn(), hitTest: vi.fn(), abandon },
    });
    engine.armTool('trend_line');
    expect(abandon).toHaveBeenCalledOnce();
    expect(engine.frame().drawings.armed).toBe('trend_line');
  });
});

describe('Pine outputs and panes', () => {
  it('a script that is not an overlay gets a pane, in order; an overlay or a hidden one none', () => {
    const engine = testEngine();
    engine.setBars(series(300));
    engine.setPine('b', view(1), placement(1));
    engine.setPine('a', view(1), placement(0));
    engine.setPine('overlay', view(1, true), placement(2));
    engine.setPine('hidden', view(1), { ...placement(3), visible: false });
    expect(engine.frame().panes.map((pane) => pane.instanceId)).toEqual(['a', 'b']);
    engine.setMaximizedPane('b');
    expect(engine.frame().scale).toBeNull();
    expect(engine.frame().panes.find((pane) => pane.instanceId === 'b')?.maximized).toBe(true);
    engine.removePine('b');
    expect(engine.frame().panes.map((pane) => pane.instanceId)).toEqual(['a']);
    expect(engine.frame().scale).not.toBeNull();
  });

  it('an output whose revision moved repaints; one that did not, does not', () => {
    const requests = vi.fn();
    const engine = testEngine({ requestFrame: requests });
    const output = view(1);
    engine.setPine('a', output, placement(0));
    paintAll(engine);
    expect(engine.checkPine()).toBe(false);
    expect(engine.needsFrame()).toBe(false);
    output.revision = 2;
    expect(engine.checkPine()).toBe(true);
    expect(engine.needsFrame()).toBe(true);
  });
});

describe('what contributes to the scales', () => {
  it('what a contributor draws reaches the price scale, its tags the axis, its future the right margin', () => {
    const engine = testEngine();
    engine.setBars(series(300));
    const plain = engine.frame();
    const remove = engine.addContributor({
      id: 'script',
      main: () => ({ low: -500, high: 600 }),
      axisTexts: () => ['+1,234,567,890.12%'],
      futureBars: () => 25,
    });
    const frame = engine.frame();
    expect(frame.scale?.minimum).toBeLessThan(-500);
    expect(frame.scale?.maximum).toBeGreaterThan(600);
    expect(frame.priceAxis.width).toBeGreaterThan(plain.priceAxis.width);
    expect(frame.window.reserved).toBe(25);
    expect(frame.window.slots).toBe(DEFAULT_VISIBLE_BARS + 25);
    remove();
    expect(engine.frame().window.reserved).toBe(plain.window.reserved);
  });

  it('the_right_margin_keeps_free_slots_after_the_newest_bar_at_the_current_spacing', () => {
    const engine = testEngine();
    engine.setBars(series(300));
    engine.setCanvas({ margins: { right: 10 } });
    const { window, plot, projection } = engine.frame();
    expect(Math.abs(window.slotWidth - plot.width / 130)).toBeLessThan(1e-9);
    const newest = projection.x(299);
    expect(Math.abs(plot.x + plot.width - newest - 10.5 * window.slotWidth)).toBeLessThan(0.01);
    // No margin: the newest bar sits at the edge, and the spacing is wider.
    engine.setCanvas({ margins: { right: 0 } });
    expect(engine.frame().window.slotWidth).toBeGreaterThan(window.slotWidth);
  });
});

describe('painting', () => {
  it('a change asks for a frame, and a paint paints only the canvases it touched', () => {
    const requests = vi.fn();
    const engine = testEngine({ requestFrame: requests });
    const pointerLayer: Layer = {
      id: 'pointer-stub',
      canvas: LAYERS.crosshair.canvas,
      order: LAYERS.crosshair.order,
      reads: ['pointer'],
      paint: vi.fn(),
    };
    engine.addLayer(pointerLayer);
    engine.setBars(series(300));
    expect(requests).toHaveBeenCalled();
    const scene = new RecordingContext();
    const overlay = new RecordingContext();
    engine.paint({ scene, overlay });
    engine.setPointer({ x: 10, y: 10, coarse: false, region: 'plot', holding: false });
    expect(
      engine.paint({ scene: new RecordingContext(), overlay: new RecordingContext() }),
    ).toEqual(['overlay']);
    engine.resize({ cssWidth: 400, cssHeight: 300, dpr: 2 });
    expect(
      engine.paint({ scene: new RecordingContext(), overlay: new RecordingContext() }),
    ).toEqual(['scene', 'overlay']);
    expect(engine.frame().size.dpr).toBe(2);
  });

  it('a destroyed chart says nothing more', () => {
    const engine = testEngine();
    const moved = listen(engine, 'viewportChanged');
    engine.destroy();
    engine.setBars(series(10));
    expect(moved).toEqual([]);
  });
});

describe('image painting', () => {
  const drawing = (id: string) => ({ id }) as unknown as StoredDrawing;

  it('paintImageTo paints scene layers in order without overlay, crosshair, hover or selection marks', () => {
    const requests = vi.fn();
    const engine = testEngine({ requestFrame: requests });
    engine.setBars(series(100));
    engine.setDrawings([drawing('d1'), drawing('d2')]);
    engine.selectDrawings(['d1']);
    engine.setHoveredDrawing('d2');
    engine.armTool('trend_line');
    engine.setPointer({ x: 120, y: 140, coarse: false, region: 'plot', holding: true });
    engine.showLinkedCrosshair(50 * HOUR);

    const seen: string[] = [];
    const observedDrawings: {
      selected: readonly string[];
      hovered: string | null;
      armed: string | null;
      pointer: unknown;
      dpr: number;
    }[] = [];

    const sceneStub: Layer = {
      id: 'scene-probe',
      canvas: 'scene',
      order: LAYERS.drawings.order,
      reads: ['drawings', 'bars'],
      paint(ctx, frame) {
        seen.push('scene-probe');
        observedDrawings.push({
          selected: frame.drawings.selected,
          hovered: frame.drawings.hovered,
          armed: frame.drawings.armed,
          pointer: frame.pointer,
          dpr: frame.size.dpr,
        });
        ctx.fillText('clean-scene', 10, 20);
      },
    };
    const overlayCrosshair: Layer = {
      id: 'crosshair-probe',
      canvas: 'overlay',
      order: LAYERS.crosshair.order,
      reads: ['pointer'],
      paint(ctx) {
        seen.push('crosshair-probe');
        ctx.fillText('crosshair', 10, 40);
      },
    };
    const overlayHandles: Layer = {
      id: 'handles-probe',
      canvas: 'overlay',
      order: LAYERS.drawingEdit.order,
      reads: ['drawings'],
      paint(ctx) {
        seen.push('handles-probe');
        ctx.fillText('handles', 10, 60);
      },
    };

    engine.addLayer(sceneStub);
    engine.addLayer(overlayCrosshair);
    engine.addLayer(overlayHandles);

    // Paint live canvases once so both live canvases are clean.
    const liveScene = new RecordingContext();
    const liveOverlay = new RecordingContext();
    engine.paint({ scene: liveScene, overlay: liveOverlay });
    const liveSceneOpsBefore = liveScene.displayList().length;
    const liveOverlayOpsBefore = liveOverlay.displayList().length;
    seen.length = 0;
    observedDrawings.length = 0;
    requests.mockClear();

    expect(engine.needsFrame()).toBe(false);

    const target = new RecordingContext();
    engine.paintImageTo(target, 2);

    // Only scene layers ran; no overlay layer (crosshair, selection handles) ran.
    expect(seen).toEqual(['scene-probe']);
    expect(observedDrawings).toEqual([
      {
        selected: [],
        hovered: null,
        armed: null,
        pointer: null,
        dpr: 2,
      },
    ]);

    const texts = target
      .displayList()
      .flatMap((entry) => (entry.op === 'fillText' ? [String(entry.args[0])] : []));
    expect(texts).toContain('clean-scene');
    expect(texts).not.toContain('crosshair');
    expect(texts).not.toContain('handles');
    expect(target.displayList()[0]).toEqual({ op: 'clearRect', args: [0, 0, 760, 520] });

    // Live canvases, dirty state, live selection/hover/pointer and frame DPR are completely untouched.
    expect(liveScene.displayList().length).toBe(liveSceneOpsBefore);
    expect(liveOverlay.displayList().length).toBe(liveOverlayOpsBefore);
    expect(engine.needsFrame()).toBe(false);
    expect(requests).not.toHaveBeenCalled();
    expect(engine.frame().size.dpr).toBe(1);
    expect(engine.frame().pointer).toEqual({
      x: 120,
      y: 140,
      coarse: false,
      region: 'plot',
      holding: true,
    });
    expect(engine.frame().drawings.selected).toEqual(['d1']);
    expect(engine.frame().drawings.hovered).toBe('d2');
    expect(engine.frame().drawings.armed).toBe('trend_line');
  });

  it('paintImageTo preserves dirty state when live canvases still wait to be painted', () => {
    const engine = testEngine();
    engine.setBars(series(40));
    expect(engine.needsFrame()).toBe(true);

    const target = new RecordingContext();
    engine.paintImageTo(target, 2);

    expect(engine.needsFrame()).toBe(true);
    expect(
      engine.paint({ scene: new RecordingContext(), overlay: new RecordingContext() }),
    ).toEqual(['scene']);
  });

  it('paintImage creates a new canvas scaled at pixelRatio and paints scene layers into it', () => {
    const recorded = new RecordingContext();
    const created: { width: number; height: number }[] = [];
    const fakeCanvas = {
      tagName: 'CANVAS',
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === '2d' ? recorded : null),
    };
    const engine = testEngine({
      createCanvas: (width, height) => {
        created.push({ width, height });
        fakeCanvas.width = width;
        fakeCanvas.height = height;
        return fakeCanvas as unknown as HTMLCanvasElement;
      },
    });
    engine.setBars(series(50));

    const out = engine.paintImage(2.5);
    expect(out).toBe(fakeCanvas);
    expect(created).toEqual([{ width: Math.round(760 * 2.5), height: Math.round(520 * 2.5) }]);
    expect(recorded.currentTransform()).toEqual([2.5, 0, 0, 2.5, 0, 0]);
    expect(recorded.displayList().some((op) => op.op === 'fillRect')).toBe(true);
  });
});

describe('the second charts review', () => {
  /** `bars` with the last one's close moved by `by`, as a live tick moves the forming bar. */
  function ticked(bars: Float64Array, by: number): Float64Array {
    const last = bars.slice(bars.length - BAR_STRIDE);
    last[BAR_OFFSET.close] = (last[BAR_OFFSET.close] ?? 0) + by;
    last[BAR_OFFSET.high] = Math.max(last[BAR_OFFSET.high] ?? 0, last[BAR_OFFSET.close] ?? 0);
    return last;
  }

  it('R14: a tick of the forming candle rebuilds a Heikin Ashi chart’s forming bar alone, in place', () => {
    const engine = testEngine();
    engine.setChartType('heikin_ashi');
    const bars = series(20_000);
    engine.setBars(bars);
    const block = engine.frame().bars;
    const changes: { count: number; from: number }[] = [];
    engine.on('barsChanged', (event) => changes.push(event));
    const update = vi.spyOn(ConstructedBars.prototype, 'update');
    engine.spliceBars(19_999, ticked(bars, 0.5));
    // The series is handed the candle the tick changed, not the whole series again.
    expect(update.mock.calls.map((call) => call[1])).toEqual([19_999]);
    update.mockRestore();
    expect(engine.frame().bars.buffer).toBe(block.buffer);
    expect(changes).toEqual([{ count: 20_000, from: 19_999 }]);
  });

  it('R14: a tick that forms no Renko brick changes no brick', () => {
    const engine = testEngine();
    engine.setChartType('renko');
    engine.setStyle({ renko: { size: { method: 'traditional', amount: 5 } } });
    const bars = series(20_000);
    engine.setBars(bars);
    const drawn = engine.frame().bars;
    const changes: { count: number; from: number }[] = [];
    engine.on('barsChanged', (event) => changes.push(event));
    engine.spliceBars(19_999, ticked(bars, 0.01));
    const count = barCount(drawn);
    expect(engine.frame().bars).toBe(drawn);
    expect(changes).toEqual([{ count, from: count }]);
  });
});

describe('the Astra review, finding 6: a saved view further back than the first page', () => {
  /** Hourly bars `from` up to `to` (not included), negative hours before the first page. */
  function hours(from: number, to: number): Float64Array {
    const block = new Float64Array((to - from) * BAR_STRIDE);
    for (let n = from; n < to; n += 1) {
      block.set([n * HOUR, (n + 1) * HOUR - 1, 100, 101, 99, 100, 1], (n - from) * BAR_STRIDE);
    }
    return block;
  }

  /** A chart of 500 bars told to look 1,500 bars back, as a layout saved it. */
  function restored(): ChartEngine {
    const engine = testEngine();
    engine.setBars(hours(0, 500));
    engine.setViewport({ visibleBars: 60, rightOffset: 1_500 });
    return engine;
  }

  it('goes as far back as the bars held, and on to the saved place as older pages come', () => {
    const engine = restored();
    const older = listen(engine, 'olderHistoryNeeded');
    // As far back as 500 bars let it: 20 bars of history left on screen.
    expect(engine.getViewport().rightOffset).toBe(480);
    engine.prependBars(hours(-500, 0));
    expect(engine.getViewport().rightOffset).toBe(980);
    // Still at the oldest bars: the chart asks for the page before them.
    expect(older.at(-1)).toEqual({ oldestTime: -500 * HOUR });
    engine.prependBars(hours(-1_000, -500));
    expect(engine.getViewport().rightOffset).toBe(1_480);
    engine.prependBars(hours(-2_000, -1_000));
    expect(engine.getViewport()).toEqual({ visibleBars: 60, rightOffset: 1_500 });
    // There, it is done: another page leaves the view alone.
    engine.prependBars(hours(-2_500, -2_000));
    expect(engine.getViewport().rightOffset).toBe(1_500);
  });

  it('keeps the saved place as new bars arrive while it waits for older ones', () => {
    const engine = restored();
    engine.spliceBars(500, hours(500, 502));
    // The bars on screen stay put: two newer bars put them two further back.
    expect(engine.getViewport().rightOffset).toBe(482);
    engine.prependBars(hours(-2_000, 0));
    expect(engine.getViewport().rightOffset).toBe(1_502);
  });

  it('gives the saved place up when the person moves the chart, or another market opens', () => {
    const moved = restored();
    moved.moveViewport(
      { ...moved.viewport, horizontal: { visible: 60, rightOffset: 300 } },
      'user',
    );
    moved.prependBars(hours(-2_000, 0));
    expect(moved.getViewport().rightOffset).toBe(300);

    const reset = restored();
    reset.resetView();
    reset.prependBars(hours(-2_000, 0));
    expect(reset.getViewport()).toEqual({});

    const other = restored();
    other.setMarket({ market: { source: 'binance', symbol: 'ETHUSDT' }, timeframe: '1h' });
    other.setBars(hours(0, 500));
    other.prependBars(hours(-2_000, 0));
    expect(other.getViewport()).toEqual({});
  });

  it('is taken on by a reload that holds more bars, and once there is the chart’s own view', () => {
    const engine = restored();
    engine.setBars(hours(-1_500, 500));
    expect(engine.getViewport().rightOffset).toBe(1_500);
    // A reload that holds fewer bars clamps it as it clamps any view; older pages leave it there.
    engine.setBars(hours(0, 500));
    expect(engine.getViewport().rightOffset).toBe(480);
    engine.prependBars(hours(-2_000, 0));
    expect(engine.getViewport().rightOffset).toBe(480);
  });

  it('is reached at once when the bars held reach it', () => {
    const engine = testEngine();
    engine.setBars(hours(0, 2_000));
    engine.setViewport({ visibleBars: 60, rightOffset: 1_500 });
    expect(engine.getViewport().rightOffset).toBe(1_500);
    // Nothing waits: a reload that clamps it, and older pages after, are the data's own moves.
    engine.setBars(hours(0, 500));
    expect(engine.getViewport().rightOffset).toBe(480);
    engine.prependBars(hours(-2_000, 0));
    expect(engine.getViewport().rightOffset).toBe(480);
  });
});
