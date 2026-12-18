// A compared market at its own price on the chart's axis, which DegenView does not have: BTCUSDT on
// Kraken over BTCUSDT on Binance is drawn on the candles, wherever its history starts, its tag
// reads as the chart's own does, and it asks nothing of the axis mode.
import { OVERLAY_PRICE_SCALE, setOverlayScale } from '@md/core/chart/overlay';
import { BAR_STRIDE } from '@md/protocol/base';
import { type CompareOverlay, PRICE_SCALE_MODES } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { BAR_OFFSET } from '../api/index.ts';
import type { ChartEngine } from '../engine/engine.ts';
import { gather, series } from '../engine/testing.ts';
import { overlayScaleContributor } from './index.ts';
import { overlayFrameOf, overlayLineText } from './resolve.ts';
import { axisCannotCompare, modeAfterChange } from './rules.ts';
import { compareList, FIRST, harness, market, polylines, scene } from './testing.ts';

const BARS = series(300);
const close = (n: number): number => BARS[n * BAR_STRIDE + BAR_OFFSET.close] ?? 0;

/** `chart` with its first compared market moved onto its own price. */
function atOwnPrice(chart: ChartEngine, symbols: readonly string[] = ['ETHUSDT']): ChartEngine {
  const list = compareList(symbols);
  chart.setOverlayList(setOverlayScale(list, list[0]?.id ?? '', { kind: 'price' }).overlays);
  return chart;
}

/** The texts written on the tags filled in `color`. */
function tagTexts(chart: ChartEngine, color: string): string[] {
  const drawn = gather(scene(chart));
  return drawn.rects
    .filter((rect) => rect.fill === color)
    .map(
      (rect) =>
        drawn.texts.findLast(
          (text) =>
            (text.color === '#ffffff' || text.color === '#000000') &&
            text.x >= rect.x &&
            text.x <= rect.x + rect.width &&
            Math.abs(text.y - (rect.y + rect.height / 2)) < 0.01,
        )?.text ?? '',
    );
}

describe('a market at its own price', () => {
  it('is drawn where the chart draws its price, though its history starts inside the view', () => {
    // Kraken keeps 720 bars: the same market there begins after the chart's first bar in view.
    const start = harness([]).frame().window.start;
    const begins = start + 20;
    const kraken = market(
      300,
      (n) => close(n) + 0.5,
      (n) => n >= begins,
    );
    const chart = atOwnPrice(harness([['ETHUSDT', kraken]]));
    const { projection } = chart.frame();
    const [line = []] = polylines(scene(chart), FIRST);
    expect(line.length).toBeGreaterThan(10);
    line.forEach(([, y], index) => {
      expect(y, `point ${index}`).toBeCloseTo(projection.y(close(begins + index) + 0.5), 2);
    });
  });

  it('a rebased line starting there is drawn at the chart’s first close instead (the old way)', () => {
    const start = harness([]).frame().window.start;
    const begins = start + 20;
    const kraken = market(
      300,
      (n) => close(n) + 0.5,
      (n) => n >= begins,
    );
    const chart = harness([['ETHUSDT', kraken]]);
    const { projection, bars } = chart.frame();
    const [line = []] = polylines(scene(chart), FIRST);
    const firstClose = bars[start * BAR_STRIDE + BAR_OFFSET.close] ?? 0;
    expect(line[0]?.[1]).toBeCloseTo(projection.y(firstClose), 2);
    expect(Math.abs((line[0]?.[1] ?? 0) - projection.y(close(begins) + 0.5))).toBeGreaterThan(1);
  });

  it('its tag reads its price on a Regular axis, and the chart’s own reading on the others', () => {
    const chart = atOwnPrice(harness([['ETHUSDT', market(300, (n) => close(n) + 3)]]));
    const last = close(299) + 3;
    for (const mode of PRICE_SCALE_MODES) {
      chart.setScaleMode(mode);
      const { format } = chart.frame();
      expect(tagTexts(chart, FIRST), mode).toEqual([format.tag(last)]);
    }
    chart.setScaleMode('regular');
    expect(tagTexts(chart, FIRST)).toEqual([chart.frame().format.price(last)]);
    chart.setScaleMode('percent');
    expect(tagTexts(chart, FIRST)[0]).toMatch(/%$/);
  });

  it('its tag is on the price axis, as the chart’s own last price is', () => {
    const chart = atOwnPrice(harness([['ETHUSDT', market(300, (n) => close(n) + 3)]]));
    const { plot, priceAxis } = chart.frame();
    const tags = gather(scene(chart)).rects.filter((rect) => rect.fill === FIRST);
    expect(tags).toHaveLength(1);
    expect(tags[0]?.x ?? 0).toBeGreaterThanOrEqual(plot.x + plot.width);
    expect(tags[0]?.x ?? 0).toBeGreaterThanOrEqual(priceAxis.x);
  });

  it('the axis is made wide enough for its tag as the tag is written, in every mode', () => {
    const chart = atOwnPrice(harness([['ETHUSDT', market(300, (n) => close(n) * 40)]]));
    for (const mode of PRICE_SCALE_MODES) {
      chart.setScaleMode(mode);
      const frame = chart.frame();
      if (frame.scale === null) throw new Error('no scale');
      const view = {
        bars: frame.bars,
        candles: frame.candles,
        chartType: frame.chartType,
        market: frame.market,
        style: frame.style,
        pine: frame.pine,
        overlays: frame.overlays,
        start: frame.window.start,
        end: frame.window.end,
      };
      expect(overlayScaleContributor.axisTexts?.(view, frame.scale), mode).toEqual(
        tagTexts(chart, FIRST),
      );
    }
  });

  it('the price range grows to reach it, as it is', () => {
    const plain = harness([]).frame().scale;
    const chart = atOwnPrice(harness([['ETHUSDT', market(300, (n) => close(n) * 3)]]));
    const grown = chart.frame().scale;
    expect(grown?.maximum ?? 0).toBeGreaterThanOrEqual(close(299) * 3);
    expect(grown?.maximum ?? 0).toBeGreaterThan(plain?.maximum ?? 0);
  });

  it('the crosshair reads its price; a tag reads as the axis writes it', () => {
    const chart = atOwnPrice(harness([['ETHUSDT', market(300, (n) => close(n) + 3)]]));
    const [line] = overlayFrameOf(chart.frame()).lines;
    if (line === undefined) throw new Error('no compared line');
    expect(line.state).toBe('drawn');
    const price = (value: number): string => `p${value}`;
    const axis = (value: number): string => `a${value}`;
    for (const mode of PRICE_SCALE_MODES) {
      expect(overlayLineText(line, 7, mode, price), mode).toBe('p7');
      expect(overlayLineText(line, 7, mode, price, axis), mode).toBe('a7');
    }
  });
});

describe('what a market at its own price does to the axis mode', () => {
  const [eth, sol] = compareList(['ETHUSDT', 'SOLUSDT']) as [CompareOverlay, CompareOverlay];
  const ethPrice: CompareOverlay = { ...eth, scale: OVERLAY_PRICE_SCALE };
  const solPrice: CompareOverlay = { ...sol, scale: OVERLAY_PRICE_SCALE };

  it('adding one keeps the axis the chart has', () => {
    for (const mode of PRICE_SCALE_MODES) {
      expect(modeAfterChange([], [ethPrice], mode), mode).toBe(mode);
    }
  });

  it('the first rebased line, added or switched to, puts a Regular axis on Percent', () => {
    expect(modeAfterChange([ethPrice], [ethPrice, sol], 'regular')).toBe('percent');
    expect(modeAfterChange([ethPrice], [eth], 'regular')).toBe('percent');
    expect(modeAfterChange([], [eth], 'regular')).toBe('percent');
    expect(modeAfterChange([ethPrice], [eth], 'logarithmic')).toBe('logarithmic');
    expect(modeAfterChange([ethPrice], [eth], 'indexed_to_100')).toBe('indexed_to_100');
  });

  it('a second rebased line leaves the axis the user picked', () => {
    expect(modeAfterChange([eth], [eth, sol], 'regular')).toBe('regular');
    expect(modeAfterChange([eth], [eth, sol], 'percent')).toBe('percent');
  });

  it('taking the last rebased line off puts Percent or Indexed back to Regular', () => {
    expect(modeAfterChange([eth], [ethPrice], 'percent')).toBe('regular');
    expect(modeAfterChange([eth, solPrice], [solPrice], 'percent')).toBe('regular');
    expect(modeAfterChange([eth], [ethPrice], 'indexed_to_100')).toBe('regular');
    expect(modeAfterChange([eth], [ethPrice], 'logarithmic')).toBe('logarithmic');
    expect(modeAfterChange([eth], [ethPrice], 'regular')).toBe('regular');
  });

  it('one rebased line left keeps Percent', () => {
    expect(modeAfterChange([eth, sol], [eth, solPrice], 'percent')).toBe('percent');
  });

  it('taking the last market off puts Percent back to Regular, whatever its scale', () => {
    expect(modeAfterChange([ethPrice], [], 'percent')).toBe('regular');
    expect(modeAfterChange([ethPrice], [], 'logarithmic')).toBe('logarithmic');
    expect(modeAfterChange([ethPrice, solPrice], [solPrice], 'percent')).toBe('percent');
  });

  it('a Regular axis can show it with no notice to switch', () => {
    expect(axisCannotCompare([ethPrice], 'regular')).toBe(false);
    expect(axisCannotCompare([ethPrice], 'logarithmic')).toBe(false);
    expect(axisCannotCompare([ethPrice, sol], 'regular')).toBe(true);
  });
});
