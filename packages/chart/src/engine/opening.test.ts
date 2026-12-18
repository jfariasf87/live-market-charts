// The bars a chart opens with: as many of the newest as fit at a floor on a bar's width, up to the
// default, while nobody chose a count; and what that count is not (saved, forced on a zoom).
import { DEFAULT_VISIBLE_BARS, MIN_VISIBLE_BARS } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import type { ChartEventName, ChartEvents } from '../api/index.ts';
import { candleHalfWidth } from '../series/geometry.ts';
import type { ChartEngine } from './engine.ts';
import { OPENING_SLOT_PX, openingBars } from './opening.ts';
import { series, testEngine } from './testing.ts';

const PHONE = { cssWidth: 320, cssHeight: 480, dpr: 2 } as const;
const DESKTOP = { cssWidth: 1_200, cssHeight: 600, dpr: 1 } as const;

function listen<Name extends ChartEventName>(engine: ChartEngine, name: Name): ChartEvents[Name][] {
  const events: ChartEvents[Name][] = [];
  engine.on(name, (event) => events.push(event));
  return events;
}

/** An app's chart: it opens with a floor on the bar's width. */
function appEngine(size: typeof PHONE | typeof DESKTOP | { cssWidth: 0; cssHeight: 0; dpr: 1 }) {
  return testEngine({ size, openingSlot: OPENING_SLOT_PX });
}

const visible = (engine: ChartEngine): number => engine.viewport.horizontal.visible;
const slotWidth = (engine: ChartEngine): number => engine.frame().window.slotWidth;

describe('the floor on a bar’s width', () => {
  it('gives a candle a body of three pixels or more, and a phone’s plot forty bars', () => {
    expect(2 * candleHalfWidth(OPENING_SLOT_PX)).toBeGreaterThanOrEqual(3);
    // The UX review's phone: 250 pixels of plot, the default ten free slots past the newest bar.
    expect(openingBars(250, 10, OPENING_SLOT_PX)).toBe(40);
  });
});

describe('openingBars', () => {
  it('is the default count where the plot gives each slot the floor or more', () => {
    expect(openingBars(1_000, 5, 5)).toBe(DEFAULT_VISIBLE_BARS);
    // 125 slots at 5 px: 120 bars and the 5 free slots, exactly.
    expect(openingBars(625, 5, 5)).toBe(DEFAULT_VISIBLE_BARS);
  });

  it('is fewer on a narrower plot: the slots that fit, less the free ones past the newest bar', () => {
    expect(openingBars(624, 5, 5)).toBe(119);
    expect(openingBars(250, 5, 5)).toBe(45);
    expect(openingBars(250, 0, 5)).toBe(50);
    expect(openingBars(250, 5, 6)).toBe(36);
    expect(openingBars(252.4, 5, 5)).toBe(45);
  });

  it('is never fewer than a chart may show, on the narrowest plot or beside a long future', () => {
    expect(openingBars(60, 5, 5)).toBe(MIN_VISIBLE_BARS);
    expect(openingBars(250, 40, 5)).toBe(MIN_VISIBLE_BARS);
    expect(openingBars(0, 5, 5)).toBe(MIN_VISIBLE_BARS);
  });

  it('takes a width, a margin or a floor that is no number for none', () => {
    expect(openingBars(Number.NaN, 5, 5)).toBe(MIN_VISIBLE_BARS);
    expect(openingBars(Number.POSITIVE_INFINITY, 5, 5)).toBe(MIN_VISIBLE_BARS);
    expect(openingBars(250, Number.NaN, 5)).toBe(50);
    expect(openingBars(250, -3, 5)).toBe(50);
    expect(openingBars(250, 5, 0)).toBe(MIN_VISIBLE_BARS);
  });
});

describe('a chart’s opening bar count', () => {
  it('fits a phone’s plot at the floor: fewer bars than the default, each at least the floor wide', () => {
    const engine = appEngine(PHONE);
    engine.setBars(series(300));
    const { plot, window } = engine.frame();
    expect(visible(engine)).toBe(openingBars(plot.width, window.reserved, OPENING_SLOT_PX));
    expect(visible(engine)).toBeLessThan(DEFAULT_VISIBLE_BARS);
    expect(visible(engine)).toBeGreaterThanOrEqual(MIN_VISIBLE_BARS);
    expect(slotWidth(engine)).toBeGreaterThanOrEqual(OPENING_SLOT_PX);
    // One bar more would not fit at the floor.
    expect(plot.width / (window.slots + 1)).toBeLessThan(OPENING_SLOT_PX);
  });

  it('is the default on a wide plot', () => {
    const engine = appEngine(DESKTOP);
    engine.setBars(series(300));
    expect(visible(engine)).toBe(DEFAULT_VISIBLE_BARS);
    expect(slotWidth(engine)).toBeGreaterThan(OPENING_SLOT_PX);
  });

  it('is the default at any width on a chart given no floor, as DegenView’s', () => {
    const engine = testEngine({ size: PHONE });
    engine.setBars(series(300));
    expect(visible(engine)).toBe(DEFAULT_VISIBLE_BARS);
    engine.resize({ cssWidth: 200, cssHeight: 300, dpr: 1 });
    expect(visible(engine)).toBe(DEFAULT_VISIBLE_BARS);
  });

  it('is not saved: the chart’s view is a fresh chart’s, in what it says and what it hands back', () => {
    const engine = appEngine(PHONE);
    const moved = listen(engine, 'viewportChanged');
    engine.setBars(series(300));
    expect(visible(engine)).toBeLessThan(DEFAULT_VISIBLE_BARS);
    expect(engine.getViewport()).toEqual({});
    expect(moved.at(-1)?.viewport).toEqual({});
  });

  it('follows the plot’s width while nobody chose a count, and says the view moved, as the app’s doing', () => {
    const engine = appEngine(PHONE);
    engine.setBars(series(300));
    const narrow = visible(engine);
    const moved = listen(engine, 'viewportChanged');
    engine.resize(DESKTOP);
    expect(visible(engine)).toBe(DEFAULT_VISIBLE_BARS);
    expect(moved.map((event) => event.cause)).toEqual(['api']);
    engine.resize(PHONE);
    expect(visible(engine)).toBe(narrow);
    expect(engine.getViewport()).toEqual({});
  });

  it('waits for a chart that is not laid out yet, and fits once it has a width', () => {
    const engine = appEngine({ cssWidth: 0, cssHeight: 0, dpr: 1 });
    engine.setBars(series(300));
    expect(visible(engine)).toBe(DEFAULT_VISIBLE_BARS);
    engine.resize(PHONE);
    expect(visible(engine)).toBeLessThan(DEFAULT_VISIBLE_BARS);
    expect(slotWidth(engine)).toBeGreaterThanOrEqual(OPENING_SLOT_PX);
  });

  it('stays through a pan: the offset is saved, the count is still the opening one', () => {
    const engine = appEngine(PHONE);
    engine.setBars(series(300));
    const opening = visible(engine);
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: opening, rightOffset: 40 } },
      'user',
    );
    expect(engine.getViewport()).toEqual({ rightOffset: 40 });
    engine.resize(DESKTOP);
    expect(visible(engine)).toBe(DEFAULT_VISIBLE_BARS);
    expect(engine.getViewport()).toEqual({ rightOffset: 40 });
  });

  it('ends with a zoom: the person’s count is kept at any width, and saved, past the floor too', () => {
    const engine = appEngine(PHONE);
    engine.setBars(series(300));
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: 200, rightOffset: 0 } },
      'user',
    );
    expect(visible(engine)).toBe(200);
    expect(slotWidth(engine)).toBeLessThan(OPENING_SLOT_PX);
    expect(engine.getViewport()).toEqual({ visibleBars: 200 });
    engine.resize(DESKTOP);
    engine.resize(PHONE);
    engine.setBars(series(310));
    expect(visible(engine)).toBe(200);
    expect(engine.getViewport()).toEqual({ visibleBars: 200 });
  });

  it('keeps a zoom back to the opening count as a choice', () => {
    const engine = appEngine(PHONE);
    engine.setBars(series(300));
    const opening = visible(engine);
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: 90, rightOffset: 0 } },
      'user',
    );
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: opening, rightOffset: 0 } },
      'user',
    );
    expect(engine.getViewport()).toEqual({ visibleBars: opening });
    engine.resize(DESKTOP);
    expect(visible(engine)).toBe(opening);
  });

  it('gives way to a saved count, and fits a saved view that has none', () => {
    const engine = appEngine(PHONE);
    engine.setBars(series(300));
    const opening = visible(engine);
    engine.setViewport({ visibleBars: 150, rightOffset: 12 });
    expect(visible(engine)).toBe(150);
    expect(engine.getViewport()).toEqual({ visibleBars: 150, rightOffset: 12 });
    engine.resize(DESKTOP);
    expect(visible(engine)).toBe(150);
    engine.resize(PHONE);
    // A view saved where the count was the default (a pan on a wide chart) says only its offset.
    engine.setViewport({ rightOffset: 30 });
    expect(visible(engine)).toBe(opening);
    expect(engine.viewport.horizontal.rightOffset).toBe(30);
    expect(engine.getViewport()).toEqual({ rightOffset: 30 });
  });

  it('comes back with Reset and with another market', () => {
    const engine = appEngine(PHONE);
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
    engine.setBars(series(300));
    const opening = visible(engine);
    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: 60, rightOffset: 9 } },
      'user',
    );
    engine.resetView();
    expect(visible(engine)).toBe(opening);
    expect(engine.getViewport()).toEqual({});

    engine.moveViewport(
      { ...engine.viewport, horizontal: { visible: 60, rightOffset: 9 } },
      'user',
    );
    engine.setMarket({ market: { source: 'binance', symbol: 'ETHUSDT' }, timeframe: '1h' });
    engine.setBars(series(300));
    expect(visible(engine)).toBe(opening);
    expect(engine.getViewport()).toEqual({});
    engine.resize(DESKTOP);
    expect(visible(engine)).toBe(DEFAULT_VISIBLE_BARS);
  });

  it('says the view moved once when the first bars arrive, with the fitted bars in view', () => {
    const engine = appEngine(PHONE);
    const moved = listen(engine, 'viewportChanged');
    engine.setBars(series(300));
    expect(moved).toHaveLength(1);
    const { window } = engine.frame();
    expect(window.end - window.start).toBe(visible(engine));
    expect(moved[0]?.cause).toBe('data');
  });
});
