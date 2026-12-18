// The chart's host on a page (`createChart`), on a stand-in document: its two canvases, sized by
// the device pixel ratio; the animation frames it asks for, counted, and only while something
// changed (the second charts review's R10); the countdown's timer; and what it takes down when the
// chart goes. The tests run without a DOM, so the document, the window and the canvases are
// stand-ins recording what the host does to them.
import { BAR_STRIDE } from '@md/protocol/base';
import { DEFAULT_VISIBLE_BARS } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { barAt, type ChartPalette, type PineOutputView, RecordingContext } from '../api/index.ts';
import { toPineOutputView } from '../pine/store-adapter/testing.ts';
import { createChart } from './dom.ts';
import { ChartEngine } from './engine.ts';
import { OPENING_SLOT_PX } from './opening.ts';
import { gather, PALETTE, series } from './testing.ts';

const MINUTE = 60_000;

/** A canvas the host makes: its backing size, its style, and a recording context. */
class StandInCanvas {
  width = 300;
  height = 150;
  readonly style: Record<string, string> = {};
  readonly context: RecordingContext | null;
  removed = false;

  constructor(hasContext: boolean) {
    this.context = hasContext ? new RecordingContext() : null;
  }

  getContext(kind: string): RecordingContext | null {
    return kind === '2d' ? this.context : null;
  }

  remove(): void {
    this.removed = true;
  }
}

class StandInStyle {
  position = '';
  touchAction = '';
  userSelect = 'text';
  cursor = 'auto';
  readonly #properties = new Map<string, string>();
  getPropertyValue(name: string): string {
    return this.#properties.get(name) ?? '';
  }
  setProperty(name: string, value: string): void {
    this.#properties.set(name, value);
  }
}

interface PageOptions {
  readonly ratio?: number;
  readonly coarse?: boolean;
  readonly canvas?: boolean;
  readonly position?: string;
}

/**
 * A page: a window whose animation frames and timers run when the test says, a document making
 * stand-in canvases, and a host 640 by 400 CSS pixels.
 */
function standInPage(options: PageOptions = {}) {
  let clock = 0;
  let frameIds = 0;
  let timerIds = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, { readonly at: number; readonly run: () => void }>();
  const canvases: StandInCanvas[] = [];
  const stats = { framesAsked: 0, timersSet: 0 };
  const window = Object.assign(new EventTarget(), {
    devicePixelRatio: options.ratio ?? 1,
    navigator: { platform: 'Win32' },
    matchMedia: (query: string) => ({
      matches: query === '(pointer: coarse)' && options.coarse === true,
    }),
    getComputedStyle: () => ({ position: options.position ?? 'static' }),
    requestAnimationFrame: (run: FrameRequestCallback): number => {
      stats.framesAsked += 1;
      frameIds += 1;
      frames.set(frameIds, run);
      return frameIds;
    },
    cancelAnimationFrame: (id: number): void => {
      frames.delete(id);
    },
    setTimeout: (run: () => void, ms: number): number => {
      stats.timersSet += 1;
      timerIds += 1;
      timers.set(timerIds, { at: clock + Math.max(ms, 0), run });
      return timerIds;
    },
    clearTimeout: (id: number): void => {
      timers.delete(id);
    },
  });
  const document = {
    defaultView: window,
    createElement: () => {
      const canvas = new StandInCanvas(options.canvas !== false);
      canvases.push(canvas);
      return canvas;
    },
  };
  const host = Object.assign(new EventTarget(), {
    ownerDocument: document,
    style: new StandInStyle(),
    title: '',
    children: [] as StandInCanvas[],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 400 }),
    setPointerCapture: () => {},
    append(...nodes: StandInCanvas[]) {
      host.children.push(...nodes);
    },
  });
  return {
    host: host as unknown as HTMLElement,
    standIn: host,
    canvases,
    stats,
    /** The frames waiting, run once each; how many ran. */
    nextFrame(): number {
      const due = [...frames.entries()];
      frames.clear();
      for (const [, run] of due) run(clock);
      return due.length;
    },
    /** Frames run until none is asked for, or `limit` of them ran; how many ran. */
    settle(limit = 50): number {
      let ran = 0;
      while (frames.size > 0 && ran < limit) ran += this.nextFrame();
      return ran;
    },
    pendingFrames: () => frames.size,
    pendingTimers: () => timers.size,
    now: () => clock,
    /** Moves the clock on, running each timer when it is due. */
    advance(ms: number): void {
      const end = clock + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (next === undefined || next[1].at > end) break;
        timers.delete(next[0]);
        clock = next[1].at;
        next[1].run();
      }
      clock = end;
    },
  };
}

function engineOf(page: ReturnType<typeof standInPage>, palette: ChartPalette = PALETTE) {
  const chart = createChart(page.host, {
    palette,
    now: page.now,
    wallClock: page.now,
  });
  if (!(chart instanceof ChartEngine)) throw new TypeError('createChart made no engine.');
  return chart;
}

/** A view whose revision the test moves, as the output store does. */
function movingView(): PineOutputView & { revision: number } {
  return toPineOutputView({ barCount: 120 }) as PineOutputView & { revision: number };
}

const PLACEMENT = {
  name: 'Script',
  visible: true,
  visualOrder: 'script',
  paneCollapsed: false,
  order: 0,
} as const;

function painted(canvas: StandInCanvas | undefined): number {
  return canvas?.context?.displayList().length ?? 0;
}

describe('the chart on a page', () => {
  it('fills the host with two canvases backed at the pixel ratio, the overlay letting input by', () => {
    const page = standInPage({ ratio: 2 });
    engineOf(page);
    expect(page.standIn.children).toHaveLength(2);
    const [scene, overlay] = page.canvases;
    expect([scene?.width, scene?.height, overlay?.width, overlay?.height]).toEqual([
      1280, 800, 1280, 800,
    ]);
    expect(scene?.style).toMatchObject({ position: 'absolute', width: '100%', height: '100%' });
    expect(overlay?.style.pointerEvents).toBe('none');
    // A static host is made the canvases' containing block.
    expect(page.standIn.style.position).toBe('relative');
  });

  it('backs a touch screen at no more than twice its CSS pixels, and leaves a placed host alone', () => {
    const page = standInPage({ ratio: 3, coarse: true, position: 'absolute' });
    engineOf(page);
    expect([page.canvases[0]?.width, page.canvases[0]?.height]).toEqual([1280, 800]);
    expect(page.standIn.style.position).toBe('');
  });

  it('a new size resizes the canvases and paints them at once, without a frame', () => {
    const page = standInPage();
    const engine = engineOf(page);
    page.settle();
    const before = page.stats.framesAsked;
    engine.resize({ cssWidth: 300, cssHeight: 200, dpr: 1.5 });
    expect([page.canvases[0]?.width, page.canvases[0]?.height]).toEqual([450, 300]);
    expect(page.canvases[0]?.context?.currentTransform()).toEqual([1.5, 0, 0, 1.5, 0, 0]);
    expect(painted(page.canvases[0])).toBeGreaterThan(0);
    page.settle();
    expect(page.stats.framesAsked - before).toBeLessThanOrEqual(1);
  });

  it('says so when the browser gives it no 2D canvas', () => {
    expect(() => engineOf(standInPage({ canvas: false }))).toThrow(
      'This browser gives the chart no 2D canvas.',
    );
  });

  it('paints on a frame after a change, and asks for none while nothing changes', () => {
    const page = standInPage();
    const engine = engineOf(page);
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
    engine.setBars(series(120));
    expect(page.settle()).toBeGreaterThan(0);
    expect(painted(page.canvases[0])).toBeGreaterThan(0);
    for (let frame = 0; frame < 30; frame += 1) page.nextFrame();
    expect(page.pendingFrames()).toBe(0);
  });

  it('R10: a frame asked for before a resize painted the change paints nothing again', () => {
    const page = standInPage();
    const engine = engineOf(page);
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
    engine.setBars(series(120));
    page.settle();
    engine.setBars(series(121));
    // The new size paints the change at once; the frame the change asked for finds nothing to do.
    engine.resize({ cssWidth: 300, cssHeight: 200, dpr: 1 });
    const after = painted(page.canvases[0]);
    expect(page.pendingFrames()).toBe(1);
    page.settle();
    expect(painted(page.canvases[0])).toBe(after);
  });

  it('R10: a chart showing a script asks for no frame while no output moves', () => {
    const page = standInPage();
    const engine = engineOf(page);
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
    engine.setBars(series(120));
    const view = movingView();
    engine.setPine('script', view, PLACEMENT);
    page.settle();
    const asked = page.stats.framesAsked;
    // A display's frames go by: the chart sleeps through them.
    for (let frame = 0; frame < 180; frame += 1) page.nextFrame();
    expect(page.stats.framesAsked - asked).toBe(0);

    // The output moved and said so: one frame, which paints it, then sleep again.
    view.revision = 2;
    engine.pineChanged();
    expect(page.stats.framesAsked - asked).toBe(1);
    const scene = page.canvases[0]?.context?.displayList().length ?? 0;
    page.settle();
    expect(page.canvases[0]?.context?.displayList().length ?? 0).toBeGreaterThan(scene);
    expect(page.stats.framesAsked - asked).toBe(1);
    // Told again with nothing moved: nothing to paint, no frame.
    engine.pineChanged();
    expect(page.stats.framesAsked - asked).toBe(1);
  });

  it('R10: an idle chart with a script wakes once a second, for the countdown only', () => {
    const page = standInPage();
    const engine = engineOf(page);
    const block = series(3);
    // The newest candle opened at the page's clock: a minute to go.
    for (let bar = 0; bar < 3; bar += 1) {
      block[bar * BAR_STRIDE] = (bar - 2) * MINUTE;
      block[bar * BAR_STRIDE + 1] = (bar - 1) * MINUTE - 1;
    }
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1m' });
    engine.setBars(block);
    engine.setBarCountdown(true);
    engine.setPine('script', movingView(), PLACEMENT);
    page.settle();
    const asked = page.stats.framesAsked;
    for (let second = 0; second < 10; second += 1) {
      page.advance(1_000);
      page.settle();
    }
    expect(page.stats.framesAsked - asked).toBe(10);
  });

  it('takes its canvases down when it goes, the frame it asked for and the countdown’s timer too', () => {
    const page = standInPage();
    const engine = engineOf(page);
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1m' });
    const block = series(2);
    block[BAR_STRIDE] = 0;
    block[BAR_STRIDE + 1] = MINUTE - 1;
    block[0] = -MINUTE;
    block[1] = -1;
    engine.setBars(block);
    engine.setBarCountdown(true);
    page.settle();
    expect(page.pendingTimers()).toBe(1);
    engine.setTopInset(4);
    expect(page.pendingFrames()).toBe(1);
    engine.destroy();
    expect(page.pendingFrames()).toBe(0);
    expect(page.pendingTimers()).toBe(0);
    expect(page.canvases.every((canvas) => canvas.removed)).toBe(true);
    // A setter after the chart went asks for nothing.
    engine.setTopInset(8);
    expect(page.pendingFrames()).toBe(0);
  });

  it('shows its legend at rest and under a crosshair: the market, its exchange and its timeframe', () => {
    const page = standInPage();
    const engine = engineOf(page);
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
    const bars = series(300);
    engine.setBars(bars);
    page.settle();
    const texts = () =>
      gather(page.canvases[1]?.context?.displayList() ?? []).texts.map((text) => text.text);
    const close = (index: number) =>
      engine.frame().format.price(barAt(engine.frame().bars, index)?.close ?? Number.NaN);
    // At rest: the chart's name and a bar's values.
    expect(texts()).toContain('BTCUSDT · Binance · 1h');
    expect(texts()).toContain('C ');
    expect(texts()).not.toContain(close(250));
    // Another chart's crosshair on a bar of this one's (each bar's open time leads its stride).
    engine.showLinkedCrosshair(bars[250 * BAR_STRIDE] ?? 0);
    page.settle();
    expect(texts()).toContain('BTCUSDT · Binance · 1h');
    expect(texts()).toContain(close(250));
  });

  it('makes a chart only looked at: the page keeps its scroll, and the chart has no buttons', () => {
    const looked = standInPage();
    const chart = createChart(looked.host, { palette: PALETTE, now: looked.now, look: true });
    const full = standInPage();
    const engine = engineOf(full);
    expect(looked.host.style.touchAction).toBe('pan-y');
    expect(full.host.style.touchAction).toBe('none');
    if (!(chart instanceof ChartEngine)) throw new TypeError('createChart made no engine.');
    expect(chart.layers.layersOf('overlay').length).toBeLessThan(
      engine.layers.layersOf('overlay').length,
    );
  });

  it('opens with the bars that fit its width at the floor on a bar’s width, fewer on a phone', () => {
    const page = standInPage();
    const engine = engineOf(page);
    engine.setBars(series(300));
    engine.resize({ cssWidth: 320, cssHeight: 480, dpr: 2 });
    const phone = engine.frame();
    expect(phone.window.slotWidth).toBeGreaterThanOrEqual(OPENING_SLOT_PX);
    expect(phone.plot.width / (phone.window.slots + 1)).toBeLessThan(OPENING_SLOT_PX);
    expect(engine.viewport.horizontal.visible).toBeLessThan(DEFAULT_VISIBLE_BARS / 2);
    engine.resize({ cssWidth: 1_200, cssHeight: 600, dpr: 1 });
    expect(engine.viewport.horizontal.visible).toBe(DEFAULT_VISIBLE_BARS);
  });
});
