import { describe, expect, it } from 'vitest';
import {
  PRICE_SCALE_MODES,
  PriceRange,
  PriceScaleMode,
  SavedViewport,
  VIEWPORT_DEFAULTS,
} from './scale.ts';

describe('price scale', () => {
  it('stores the four modes by DegenView’s names, in menu order', () => {
    expect(PRICE_SCALE_MODES).toEqual(['regular', 'percent', 'indexed_to_100', 'logarithmic']);
    for (const mode of PRICE_SCALE_MODES) expect(PriceScaleMode.parse(mode)).toBe(mode);
  });

  it('refuses a mode it does not know', () => {
    for (const mode of ['inverted_percent', 'log', 'indexed', 'Regular']) {
      expect(PriceScaleMode.safeParse(mode).success, mode).toBe(false);
    }
  });

  it('keeps a manual range only when its minimum is below its maximum', () => {
    expect(PriceRange.parse({ minimum: 60_000, maximum: 70_000 })).toEqual({
      minimum: 60_000,
      maximum: 70_000,
    });
    expect(PriceRange.safeParse({ minimum: 1, maximum: 1 }).success).toBe(false);
    expect(PriceRange.safeParse({ minimum: 2, maximum: 1 }).success).toBe(false);
    // A negative range is a range: only a logarithmic scale cannot draw it.
    expect(PriceRange.safeParse({ minimum: -5, maximum: -1 }).success).toBe(true);
  });
});

describe('saved viewport', () => {
  it('accepts its defaults and an empty viewport, which is the newest bars at autoscale', () => {
    expect(SavedViewport.parse(VIEWPORT_DEFAULTS)).toEqual(VIEWPORT_DEFAULTS);
    expect(SavedViewport.parse({})).toEqual({});
  });

  it('round-trips a chart scrolled into the past with a range placed by hand', () => {
    const viewport = {
      visibleBars: 240,
      rightOffset: -12.5,
      autoscaleZoom: 1.6,
      priceRange: { minimum: 60_000, maximum: 70_000 },
    } satisfies SavedViewport;
    expect(SavedViewport.parse(JSON.parse(JSON.stringify(viewport)))).toEqual(viewport);
  });

  it('refuses a bar count or a stretch outside what a chart restores', () => {
    for (const viewport of [
      { visibleBars: 19 },
      { visibleBars: 2001 },
      { visibleBars: 120.5 },
      { autoscaleZoom: 0.2 },
      { autoscaleZoom: 21 },
      { priceRange: { minimum: 5, maximum: 4 } },
    ]) {
      expect(SavedViewport.safeParse(viewport).success, JSON.stringify(viewport)).toBe(false);
    }
  });
});
