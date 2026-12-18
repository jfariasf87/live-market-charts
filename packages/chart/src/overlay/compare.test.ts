// The compared markets through the chart's handle: what each scale mode makes of them, their tags,
// the order they paint in, their bars' live updates and older pages, and the legend the app reads.
// DegenView's rules where it has them (chart-overlays.md); the rest is ours, and says so.
import {
  addOverlay,
  applyOverlayCommand,
  OVERLAY_PALETTE,
  setOverlayScale,
} from '@md/core/chart/overlay';
import { BAR_STRIDE } from '@md/protocol/base';
import { type CompareOverlay, PRICE_SCALE_MODES } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { BAR_OFFSET, barCount, LAYERS, type OlderHistoryNeededEvent } from '../api/index.ts';
import type { ChartEngine } from '../engine/engine.ts';
import { gather, HOUR, series, testEngine } from '../engine/testing.ts';
import { attachSeries } from '../series/index.ts';
import { dashPattern, packedCss, themeMetrics } from '../theme/index.ts';
import {
  attachOverlays,
  compareLinesLayer,
  compareTagsLayer,
  LONE_DOT_SCALE,
  onColor,
  spread,
} from './index.ts';
import { overlayFrameOf, overlayLineY } from './resolve.ts';
import {
  BTC,
  compareList,
  FIRST,
  harness,
  market,
  polylines,
  SECOND,
  scene,
  span,
} from './testing.ts';

/** The close of the first bar in view: what the chart's relative modes measure from. */
function reference(engine: ChartEngine): number {
  const { bars, window } = engine.frame();
  return bars[window.start * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
}

/**
 * The tags painted in `color`'s fill: their rectangles and the text written on each, in black or
 * white over the fill (an axis label at the same height is under it, in the scale's colour).
 */
function tagsIn(engine: ChartEngine, color: string) {
  const drawn = gather(scene(engine));
  return drawn.rects
    .filter((rect) => rect.fill === color)
    .map((rect) => ({
      ...rect,
      text:
        drawn.texts.findLast(
          (text) =>
            (text.color === '#ffffff' || text.color === '#000000') &&
            text.x >= rect.x &&
            text.x <= rect.x + rect.width &&
            Math.abs(text.y - (rect.y + rect.height / 2)) < 0.01,
        )?.text ?? null,
    }));
}

/** `list` with the overlay at `index` edited by `edit`. */
function edit(
  list: readonly CompareOverlay[],
  index: number,
  change: Partial<CompareOverlay>,
): CompareOverlay[] {
  return list.map((overlay, at) => (at === index ? { ...overlay, ...change } : overlay));
}

/** What an overlay's handle asked for, in order. */
function asks(engine: ChartEngine, id: string): OlderHistoryNeededEvent[] {
  const heard: OlderHistoryNeededEvent[] = [];
  engine.overlayBars(id).on('olderHistoryNeeded', (event) => heard.push(event));
  return heard;
}

describe('the scale modes', () => {
  it("a line on the chart's scale starts at the chart's first close in view, in every mode", () => {
    for (const mode of PRICE_SCALE_MODES) {
      const chart = harness([['ETHUSDT', market(300, (n) => 4_000 + n * 3)]]);
      chart.setScaleMode(mode);
      const [line = []] = polylines(scene(chart), FIRST);
      const { projection, window } = chart.frame();
      expect(line[0]?.[0], mode).toBeCloseTo(projection.x(window.start), 2);
      expect(line[0]?.[1], mode).toBeCloseTo(projection.y(reference(chart)), 2);
    }
  });

  it('a ratio, not a difference: the same change draws the same height at any magnitude', () => {
    // DOGE at 0.2 and ETH at 4000, both up 10% over the view, end on one height.
    const chart = harness([
      ['ETHUSDT', market(300, (n) => 4_000 * (1 + (n / 299) * 0.1))],
      ['DOGEUSDT', market(300, (n) => 0.2 * (1 + (n / 299) * 0.1))],
    ]);
    const list = polylines(scene(chart), FIRST).concat(polylines(scene(chart), SECOND));
    const [eth = [], doge = []] = list;
    expect(eth.at(-1)?.[1]).toBeCloseTo(doge.at(-1)?.[1] ?? 0, 6);
    chart.setScaleMode('logarithmic');
    const [ethLog = []] = polylines(scene(chart), FIRST);
    const [dogeLog = []] = polylines(scene(chart), SECOND);
    expect(ethLog.at(-1)?.[1]).toBeCloseTo(dogeLog.at(-1)?.[1] ?? 0, 6);
  });

  it('Percent reads the market’s own change, Indexed to 100 its index, the others its price', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => (n === 299 ? 20 : 10))]]);
    const expected = {
      percent: '+100.00%',
      indexed_to_100: '200.00',
      regular: chart.frame().format.price(20),
      logarithmic: chart.frame().format.price(20),
    } as const;
    for (const mode of PRICE_SCALE_MODES) {
      chart.setScaleMode(mode);
      expect(
        tagsIn(chart, FIRST).map((tag) => tag.text),
        mode,
      ).toEqual([expected[mode]]);
    }
  });

  it('a line on its own scale keeps its price, in the plot’s right edge, in every mode', () => {
    const chart = harness([['DOGEUSDT', market(300, (n) => 0.2 + n * 0.001)]]);
    const list = compareList(['DOGEUSDT']);
    chart.setOverlayList(setOverlayScale(list, list[0]?.id ?? '', { kind: 'own' }).overlays);
    for (const mode of PRICE_SCALE_MODES) {
      chart.setScaleMode(mode);
      const { plot, format } = chart.frame();
      const [tag] = tagsIn(chart, FIRST);
      expect(tag?.text, mode).toBe(format.price(0.2 + 299 * 0.001));
      expect((tag?.x ?? 0) + (tag?.width ?? 0), mode).toBeLessThanOrEqual(plot.x + plot.width);
      // A rising market rises across its own fit: its newest value is the top of the margin.
      const [line = []] = polylines(scene(chart), FIRST);
      const { top, height } = chart.frame().scale ?? { top: 0, height: 0 };
      expect(line.at(-1)?.[1], mode).toBeCloseTo(top + height * 0.08, 1);
      expect(line[0]?.[1], mode).toBeCloseTo(top + height * 0.92, 1);
    }
  });

  it('a hidden market takes no part in the fit of the scale it shares', () => {
    const chart = harness([
      ['DOGEUSDT', market(300, (n) => 0.2 + n * 0.001)],
      ['SHIBUSDT', market(300, (n) => 5 + n)],
    ]);
    const list = compareList(['DOGEUSDT', 'SHIBUSDT']);
    const [doge = '', shib = ''] = list.map((overlay) => overlay.id);
    let shared = setOverlayScale(list, doge, { kind: 'own' }).overlays;
    shared = setOverlayScale(shared, shib, { kind: 'shared_with', target: doge }).overlays;
    chart.setOverlayList(shared);
    const together = span(polylines(scene(chart), FIRST)[0] ?? []);
    // Fitted with SHIB, DOGE is a flat line at the bottom; alone it fills the plot.
    chart.setOverlayList(edit(shared, 1, { visible: false }));
    const alone = span(polylines(scene(chart), FIRST)[0] ?? []);
    expect(together.bottom - together.top).toBeLessThan(10);
    expect(alone.bottom - alone.top).toBeGreaterThan(chart.frame().plot.height * 0.5);
  });

  it('the price each bar gives the line is the overlay’s own source', () => {
    // Highs a hundred above the closes: switched to the high, the line's start keeps its place
    // (it is the baseline) and its end moves by the ratio of the two.
    const candles = market(300, (n) => 1_000 + n);
    for (let n = 0; n < 300; n += 1) candles[n * BAR_STRIDE + BAR_OFFSET.high] = 1_100 + n * 2;
    const chart = harness([['ETHUSDT', candles]]);
    const [byClose = []] = polylines(scene(chart), FIRST);
    const list = compareList(['ETHUSDT']);
    chart.setOverlayList(
      applyOverlayCommand(list, { kind: 'set_source', id: list[0]?.id ?? '', source: 'high' })
        .overlays,
    );
    const [byHigh = []] = polylines(scene(chart), FIRST);
    expect(byHigh[0]?.[1]).toBeCloseTo(byClose[0]?.[1] ?? 0, 2);
    expect(byHigh.at(-1)?.[1]).toBeLessThan((byClose.at(-1)?.[1] ?? 0) - 1);
  });

  it('the price range grows to fit a line on the chart’s scale, never one on its own', () => {
    const plain = harness([]).frame().scale;
    const doubling = harness([['ETHUSDT', market(300, (n) => (n >= 290 ? 20 : 10))]]);
    const grown = doubling.frame().scale;
    expect(grown?.maximum ?? 0).toBeGreaterThan(plain?.maximum ?? 0);
    expect(grown?.maximum ?? 0).toBeGreaterThanOrEqual(2 * reference(doubling));
    const own = compareList(['ETHUSDT']);
    doubling.setOverlayList(setOverlayScale(own, own[0]?.id ?? '', { kind: 'own' }).overlays);
    expect(doubling.frame().scale?.maximum).toBe(plain?.maximum);
    expect(doubling.frame().scale?.minimum).toBe(plain?.minimum);
  });

  it('without a reference price a line on the chart’s scale is not drawn; one on its own is', () => {
    const candles = series(300);
    const start = harness([]).frame().window.start;
    candles[start * BAR_STRIDE + BAR_OFFSET.close] = 0;
    const chart = harness(
      [
        ['ETHUSDT', market(300, (n) => 4_000 + n)],
        ['SOLUSDT', market(300, (n) => 150 + n)],
      ],
      { candles },
    );
    const list = compareList(['ETHUSDT', 'SOLUSDT']);
    chart.setOverlayList(setOverlayScale(list, list[1]?.id ?? '', { kind: 'own' }).overlays);
    expect(chart.overlayLegend().map((entry) => entry.state)).toEqual(['no_baseline', 'drawn']);
    expect(polylines(scene(chart), FIRST)).toEqual([]);
    expect(polylines(scene(chart), SECOND).length).toBe(1);
  });
});

describe('the last-value tags', () => {
  it('a tag on the chart’s scale steps off the chart’s own last-price tag', () => {
    // The market moves as the chart does, so rebased its last value is the chart's last close.
    const bars = series(300);
    const closes = (n: number): number => bars[n * BAR_STRIDE + BAR_OFFSET.close] ?? 0;
    const chart = harness([['ETHUSDT', market(300, closes)]]);
    const { projection, theme } = chart.frame();
    const half = themeMetrics(theme).tagHalfHeight;
    const mainY = projection.y(closes(299));
    const [tag] = tagsIn(chart, FIRST);
    const centre = (tag?.y ?? 0) + half;
    expect(Math.abs(centre - mainY)).toBeCloseTo(2 * half + 1, 2);
  });

  it('tags are pushed apart top to bottom and kept inside the plot (spread)', () => {
    const plot = { x: 0, y: 100, width: 200, height: 100 };
    const placed = spread(
      [
        { y: 150, fill: 1, text: 'b' },
        { y: 148, fill: 2, text: 'a' },
        { y: 90, fill: 3, text: 'top' },
        { y: 260, fill: 4, text: 'bottom' },
      ],
      8,
      plot,
      null,
    );
    expect(placed.map((tag) => [tag.text, tag.y])).toEqual([
      ['top', 108],
      ['a', 148],
      ['b', 165],
      ['bottom', 192],
    ]);
    // One on a fixed tag steps off it to its own side.
    expect(spread([{ y: 151, fill: 1, text: 'x' }], 8, plot, 150)[0]?.y).toBe(167);
    expect(spread([{ y: 149, fill: 1, text: 'x' }], 8, plot, 150)[0]?.y).toBe(133);
    expect(spread([{ y: 120, fill: 1, text: 'x' }], 8, plot, 150)[0]?.y).toBe(120);
  });

  it('a tag’s text is black on a light fill and white on a dark one (on_color)', () => {
    expect(onColor(0xffd60aff)).toBe('#000000');
    expect(onColor(0x2962ffff)).toBe('#ffffff');
    expect(onColor(0xaaaaaaff)).toBe('#ffffff');
    expect(onColor(0xababacff)).toBe('#000000');
  });

  it('a line without its tag, a hidden one and one whose value left the plot have none', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 4_000 + n)]]);
    const list = compareList(['ETHUSDT']);
    expect(tagsIn(chart, FIRST).length).toBe(1);
    chart.setOverlayList(edit(list, 0, { showLabel: false }));
    expect(tagsIn(chart, FIRST)).toEqual([]);
    expect(polylines(scene(chart), FIRST).length, 'the line stays').toBe(1);
    chart.setOverlayList(edit(list, 0, { visible: false }));
    expect(tagsIn(chart, FIRST)).toEqual([]);
    chart.setOverlayList(list);
    // A price range the user dragged below the line's end.
    chart.setViewport({ priceRange: { minimum: 1, maximum: 2 } });
    expect(tagsIn(chart, FIRST)).toEqual([]);
  });
});

describe('the order of painting and the limits', () => {
  it('lines paint over the scripts behind the chart and under the main series', () => {
    expect(compareLinesLayer.order).toBe(LAYERS.compare.order);
    expect(LAYERS.compare.order).toBeGreaterThan(LAYERS.pineBehind.order);
    expect(LAYERS.compare.order).toBeLessThan(LAYERS.series.order);
    // The tags come after the chart's own last-price tag, in its slot.
    expect(compareTagsLayer.order).toBe(LAYERS.lastPrice.order + 1);
    const chart = harness([['ETHUSDT', market(300, (n) => 4_000 + n)]]);
    const ops = scene(chart);
    const { up, down } = chart.frame().theme;
    const line = ops.findIndex((op) => op.op === 'set' && op.value === FIRST);
    const body = ops.findIndex((op) => op.op === 'set' && (op.value === up || op.value === down));
    expect(line).toBeGreaterThan(-1);
    expect(line).toBeLessThan(body);
  });

  it('later overlays paint on top, and a move in the visual order swaps them', () => {
    const chart = harness([
      ['ETHUSDT', market(300, (n) => 4_000 + n)],
      ['SOLUSDT', market(300, (n) => 150 + n)],
    ]);
    const firstStroke = (): string | undefined =>
      scene(chart)
        .filter((op) => op.op === 'set' && op.prop === 'strokeStyle')
        .map((op) => (op.op === 'set' ? String(op.value) : ''))
        .find((value) => value === FIRST || value === SECOND);
    expect(firstStroke()).toBe(FIRST);
    const list = compareList(['ETHUSDT', 'SOLUSDT']);
    chart.setOverlayList(
      applyOverlayCommand(list, { kind: 'move', id: list[0]?.id ?? '', to: 'to_front' }).overlays,
    );
    expect(firstStroke()).toBe(SECOND);
    expect(polylines(scene(chart), FIRST).length, 'its bars stayed').toBe(1);
  });

  it('a line takes its width and dash, clamped to the limits; a value alone is a dot', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 4_000 + n)]]);
    const list = compareList(['ETHUSDT']);
    chart.setOverlayList(edit(list, 0, { width: 3, dash: 'dashed' }));
    const [segment] = gather(scene(chart)).segments.filter((line) => line.color === FIRST);
    expect(segment?.width).toBe(3);
    expect(segment?.dash).toEqual(dashPattern('dashed', 3));
    chart.setOverlayList(edit(list, 0, { width: 12 }));
    expect(gather(scene(chart)).segments.find((line) => line.color === FIRST)?.width).toBe(6);
    // One candle in view, the rest of the market before it.
    chart.overlayBars(list[0]?.id ?? '').setBars(
      market(
        300,
        (n) => 10 + n,
        (n) => n === 250,
      ),
    );
    chart.setOverlayList(edit(list, 0, { width: 2 }));
    const ops = scene(chart);
    const arc = ops.find((op) => op.op === 'arc');
    expect(arc?.op === 'arc' ? arc.args[2] : null).toBe(2 * LONE_DOT_SCALE);
    expect(polylines(ops, FIRST)).toEqual([]);
  });

  describe('the Astra review, finding 11: zoomed out, a line is drawn by pixel columns', () => {
    /** `value` as the display list writes it. */
    const round = (value: number) => Math.round(value * 1_000) / 1_000;

    /** A chart of 2,000 bars all in view, a plot about 700 pixels wide: three bars a column. */
    function zoomedOut(candles: Float64Array) {
      const chart = harness([['ETHUSDT', candles]], { candles: series(2_000) });
      chart.moveViewport(
        { ...chart.viewport, horizontal: { visible: 2_000, rightOffset: 0 } },
        'user',
      );
      const { projection, window, scale, size } = chart.frame();
      const line = overlayFrameOf(chart.frame()).lines[0];
      if (line === undefined || scale === null) throw new Error('No line to compare.');
      /** Bar `index`'s point, and its pixel column; `null` without a value. */
      const pointOf = (index: number) => {
        const each = line.values[index - window.start] ?? null;
        const y = each === null ? null : overlayLineY(line, each, scale);
        if (y === null) return null;
        const x = projection.x(index);
        return { x, y, column: Math.floor(x * size.dpr) };
      };
      return { chart, window, pointOf };
    }

    it('keeps each column’s highest and lowest point in the order they came, gaps and a lone dot', () => {
      // The values jump about, with a gap at bar 1,200 and a value alone at bar 1,500.
      const value = (n: number) => 100 + ((n * 7_919) % 13);
      const kept = (n: number) => n !== 1_200 && n !== 1_499 && n !== 1_501;
      const { chart, window, pointOf } = zoomedOut(market(2_000, value, kept));
      // What folding the runs must draw: per run, each column's two ends in the order they came.
      const expected: [number, number][][] = [];
      let run: { x: number; y: number; column: number }[] = [];
      const close = () => {
        if (run.length > 1) {
          const path: [number, number][] = [];
          const columns = Map.groupBy(run, (point) => point.column);
          for (const points of columns.values()) {
            const top = points.reduce((best, each) => (each.y < best.y ? each : best));
            const bottom = points.reduce((best, each) => (each.y > best.y ? each : best));
            const ends = top === bottom ? [top] : top.x < bottom.x ? [top, bottom] : [bottom, top];
            for (const end of ends) path.push([round(end.x), round(end.y)]);
          }
          expected.push(path);
        }
        run = [];
      };
      for (let index = window.start; index < window.end; index += 1) {
        const point = pointOf(index);
        if (point === null) close();
        else run.push(point);
      }
      close();
      const ops = scene(chart);
      expect(expected).toHaveLength(3);
      expect(polylines(ops, FIRST)).toEqual(expected);
      const dots = ops.filter((op) => op.op === 'arc');
      expect(dots).toHaveLength(1);
      const alone = pointOf(1_500);
      const dot = dots[0];
      expect(dot?.op === 'arc' ? dot.args.slice(0, 2) : null).toEqual([
        round(alone?.x ?? 0),
        round(alone?.y ?? 0),
      ]);
      // Two points a pixel column at most, where every bar would be one without folding.
      const columns = new Set(expected.flat().map(([x]) => Math.floor(x)));
      expect(expected.flat().length).toBeLessThanOrEqual(2 * columns.size + 2);
      expect(expected.flat().length).toBeLessThan(0.7 * (window.end - window.start));
    });

    it('draws a flat run inside one pixel column to its last bar', () => {
      const probe = zoomedOut(market(2_000, () => 50));
      // The last two bars that share a column.
      let last = probe.window.end - 1;
      while ((probe.pointOf(last)?.column ?? -1) !== (probe.pointOf(last - 1)?.column ?? -2)) {
        last -= 1;
      }
      const { chart, pointOf } = zoomedOut(
        market(
          2_000,
          () => 50,
          (n) => n === last - 1 || n === last,
        ),
      );
      const ends = [pointOf(last - 1), pointOf(last)].map((point) => [
        round(point?.x ?? Number.NaN),
        round(point?.y ?? Number.NaN),
      ]);
      expect(polylines(scene(chart), FIRST)).toEqual([ends]);
    });
  });

  it('the Astra review, finding 11: a bar a pixel wide or more draws a point every bar', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 100 + ((n * 7_919) % 13))]]);
    const { window } = chart.frame();
    expect(window.slotWidth).toBeGreaterThanOrEqual(1);
    const [stroke = []] = polylines(scene(chart), FIRST);
    expect(stroke).toHaveLength(window.end - window.start);
  });

  it('nothing caps the markets compared: sixty draw', () => {
    const chart = harness(
      Array.from({ length: 60 }, (_, n) => [`S${n}USDT`, market(300, (i) => 10 + n + i * 0.1)]),
    );
    const colors = new Set(OVERLAY_PALETTE.map((color) => packedCss(color)));
    const ops = scene(chart);
    const drawn = [...colors].reduce((sum, color) => sum + polylines(ops, color).length, 0);
    expect(drawn).toBe(60);
    expect(chart.overlayLegend().length).toBe(60);
  });
});

describe('bars, live updates and older pages', () => {
  it('a live tick moves the line’s end and its tag; a new bar adds a point', () => {
    const chart = harness([['ETHUSDT', market(299, (n) => 4_000 + n)]]);
    const id = compareList(['ETHUSDT'])[0]?.id ?? '';
    const bars = chart.overlayBars(id);
    const before = polylines(scene(chart), FIRST)[0]?.length ?? 0;
    bars.spliceBars(
      299,
      market(
        300,
        () => 4_400,
        (n) => n === 299,
      ),
    );
    const [line = []] = polylines(scene(chart), FIRST);
    expect(line.length).toBe(before + 1);
    const price = chart.frame().format.price(4_400);
    expect(tagsIn(chart, FIRST).map((tag) => tag.text)).toEqual([price]);
    bars.spliceBars(
      299,
      market(
        300,
        () => 4_500,
        (n) => n === 299,
      ),
    );
    expect(tagsIn(chart, FIRST).map((tag) => tag.text)).toEqual([
      chart.frame().format.price(4_500),
    ]);
    expect(polylines(scene(chart), FIRST)[0]?.length).toBe(before + 1);
  });

  it('an older page fills the start of the view; the view does not move', () => {
    const chart = harness([
      [
        'ETHUSDT',
        market(
          300,
          (n) => 4_000 + n,
          (n) => n >= 250,
        ),
      ],
    ]);
    const id = compareList(['ETHUSDT'])[0]?.id ?? '';
    const viewport = chart.getViewport();
    expect(polylines(scene(chart), FIRST)[0]?.length).toBe(50);
    chart.overlayBars(id).prependBars(
      market(
        250,
        (n) => 4_000 + n,
        (n) => n >= 100,
      ),
    );
    const { window } = chart.frame();
    expect(polylines(scene(chart), FIRST)[0]?.length).toBe(window.end - window.start);
    expect(chart.getViewport()).toEqual(viewport);
  });

  it('bars may come before the list; the list drops those it does not name', () => {
    const chart = harness([]);
    const list = compareList(['ETHUSDT']);
    const id = list[0]?.id ?? '';
    chart.overlayBars(id).setBars(market(300, (n) => 4_000 + n));
    chart.setOverlayList(list);
    expect(polylines(scene(chart), FIRST).length).toBe(1);
    chart.setOverlayList([]);
    chart.setOverlayList(list);
    expect(chart.overlayLegend().map((entry) => entry.state)).toEqual(['waiting']);
  });

  it('an edit keeps an overlay’s bars; the same id on another market drops them', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 4_000 + n)]]);
    const list = compareList(['ETHUSDT']);
    chart.setOverlayList(edit(list, 0, { color: 0x30d158ff }));
    expect(polylines(scene(chart), '#30d158').length).toBe(1);
    chart.setOverlayList(edit(list, 0, { market: { source: 'binance', symbol: 'SOLUSDT' } }));
    expect(chart.overlayLegend().map((entry) => entry.state)).toEqual(['waiting']);
  });

  it('a new chart market drops the bars; so does the overlay’s own feed naming another', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 4_000 + n)]]);
    const id = compareList(['ETHUSDT'])[0]?.id ?? '';
    const bars = chart.overlayBars(id);
    const eth = { market: { source: 'binance', symbol: 'ETHUSDT' }, timeframe: '1h' } as const;
    bars.setMarket(eth);
    bars.setBars(market(300, (n) => 4_000 + n));
    bars.setMarket(eth);
    expect(chart.overlayLegend()[0]?.state, 'the same feed keeps them').toBe('drawn');
    bars.setMarket({ ...eth, timeframe: '4h' });
    expect(chart.overlayLegend()[0]?.state).toBe('waiting');
    bars.setBars(market(300, (n) => 4_000 + n));
    chart.setMarket({ market: { source: 'binance', symbol: 'SOLUSDT' }, timeframe: '1h' });
    chart.setBars(series(300));
    expect(chart.overlayLegend()[0]?.state).toBe('waiting');
    expect(chart.frame().overlays.map((overlay) => overlay.bars)).toEqual([null]);
  });

  it('setOverlays still hands the list and every overlay’s bars at once', () => {
    const chart = harness([]);
    const [eth, sol] = compareList(['ETHUSDT', 'SOLUSDT']);
    if (eth === undefined || sol === undefined) throw new Error('two overlays');
    chart.setOverlays([
      { overlay: eth, bars: market(300, (n) => 4_000 + n) },
      { overlay: sol, bars: null },
    ]);
    expect(chart.overlayLegend().map((entry) => entry.state)).toEqual(['drawn', 'waiting']);
    expect(barCount(chart.frame().overlays[0]?.bars ?? new Float64Array())).toBe(300);
  });

  it('a market that begins after the chart’s oldest candle asks for an older page of it', () => {
    const chart = harness([]);
    const list = compareList(['ETHUSDT']);
    const id = list[0]?.id ?? '';
    const heard = asks(chart, id);
    chart.setOverlayList(list);
    expect(heard, 'nothing held, nothing to page').toEqual([]);
    chart.overlayBars(id).setBars(
      market(
        300,
        (n) => 4_000 + n,
        (n) => n >= 100,
      ),
    );
    expect(heard).toEqual([{ oldestTime: 100 * HOUR }]);
    // Asked again as the view moves, and after a page that still falls short.
    chart.setViewport({ rightOffset: 10 });
    expect(heard.length).toBe(2);
    chart.overlayBars(id).prependBars(
      market(
        100,
        (n) => 4_000 + n,
        (n) => n >= 40,
      ),
    );
    expect(heard.at(-1)).toEqual({ oldestTime: 40 * HOUR });
    const count = heard.length;
    chart.overlayBars(id).prependBars(market(40, (n) => 4_000 + n));
    chart.setViewport({ rightOffset: 20 });
    expect(heard.length, 'once it reaches the chart’s oldest it asks no more').toBe(count);
  });

  it('a hidden market, the chart’s own and any on a price-based chart ask nothing', () => {
    const chart = harness([]);
    const list = compareList(['ETHUSDT']);
    const id = list[0]?.id ?? '';
    const heard = asks(chart, id);
    chart.setOverlayList(edit(list, 0, { visible: false }));
    chart.overlayBars(id).setBars(
      market(
        300,
        (n) => 4_000 + n,
        (n) => n >= 100,
      ),
    );
    expect(heard).toEqual([]);
    chart.setOverlayList(edit(list, 0, { market: BTC }));
    chart.overlayBars(id).setBars(
      market(
        300,
        (n) => 4_000 + n,
        (n) => n >= 100,
      ),
    );
    expect(heard).toEqual([]);
    chart.setOverlayList(list);
    chart.overlayBars(id).setBars(
      market(
        300,
        (n) => 4_000 + n,
        (n) => n >= 100,
      ),
    );
    expect(heard.length, 'shown again, it asks').toBe(1);
    chart.setChartType('renko');
    chart.setViewport({ rightOffset: 5 });
    expect(heard.length).toBe(1);
  });

  it('the chart paging further back asks a market that reached its old start again', () => {
    const chart = harness([], { candles: series(300).subarray(100 * BAR_STRIDE) });
    const list = compareList(['ETHUSDT']);
    const id = list[0]?.id ?? '';
    const heard = asks(chart, id);
    chart.setOverlayList(list);
    chart.overlayBars(id).setBars(
      market(
        300,
        (n) => 4_000 + n,
        (n) => n >= 100,
      ),
    );
    expect(heard).toEqual([]);
    chart.prependBars(series(100));
    expect(heard).toEqual([{ oldestTime: 100 * HOUR }]);
  });
});

describe('the legend the app reads', () => {
  it('says why each market is or is not drawn, with its newest price', () => {
    const chart = harness([
      ['ETHUSDT', market(300, (n) => 4_000 + n)],
      ['OLDUSDT', market(30, (n) => 5 + n)],
      ['SOLUSDT', market(300, (n) => 150 + n)],
    ]);
    const list = compareList(['ETHUSDT', 'OLDUSDT', 'SOLUSDT', 'NEWUSDT']);
    chart.setOverlayList(edit(list, 2, { visible: false }));
    expect(chart.overlayLegend()).toEqual([
      { id: list[0]?.id, state: 'drawn', lastPrice: 4_299 },
      // Off the view, its newest price is still known.
      { id: list[1]?.id, state: 'no_overlap', lastPrice: 34 },
      { id: list[2]?.id, state: 'hidden', lastPrice: 449 },
      { id: list[3]?.id, state: 'waiting', lastPrice: null },
    ]);
    expect(span(polylines(scene(chart), FIRST)[0] ?? []).top).toBeGreaterThan(0);
  });
});

describe('R17: what a chart draws belongs to the market it shows', () => {
  const RATE = { source: 'frankfurter', symbol: 'USD/COP' } as const;

  /** The texts painted on the price axis. */
  function axisTexts(engine: ChartEngine): string[] {
    const { priceAxis } = engine.frame();
    return gather(scene(engine))
      .texts.filter((text) => text.x >= priceAxis.x)
      .map((text) => text.text);
  }

  it('R17: a market whose bars fail to load shows no compared line, last price or countdown', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 4_000 + n)]]);
    chart.setBarCountdown(true);
    expect(chart.overlayLegend()[0]?.state).toBe('drawn');
    expect(axisTexts(chart).length).toBeGreaterThan(0);
    chart.setMarket({ market: RATE, timeframe: '1m' });
    expect(chart.frame().scale).toBeNull();
    expect(chart.overlayLegend()[0]?.state).not.toBe('drawn');
    expect(axisTexts(chart)).toEqual([]);
  });

  it('R17: a day’s rate of three points labels its axis from its own prices', () => {
    const chart = testEngine();
    attachSeries(chart);
    chart.setMarket({ market: RATE, timeframe: '1D' });
    chart.setChartType('line');
    const days = new Float64Array(3 * BAR_STRIDE);
    for (let day = 0; day < 3; day += 1) {
      const rate = 3_612.1234 + day * 3.7;
      days.set(
        [day * 24 * HOUR, (day + 1) * 24 * HOUR - 1, rate, rate, rate, rate, 0],
        day * BAR_STRIDE,
      );
    }
    chart.setBars(days);
    // Five grid levels, bare, and the last rate's tag with its cents (3,619.5234).
    expect(axisTexts(chart)).toEqual(['3,612', '3,614', '3,616', '3,618', '3,620', '3,619.52']);
  });

  it('R17: a day’s rate takes no compared market, though its bars came', () => {
    const chart = harness([['ETHUSDT', market(300, (n) => 4_000 + n)]]);
    chart.setMarket({ market: RATE, timeframe: '1h' });
    chart.setBars(market(300, (n) => 3_600 + n / 100));
    const id = compareList(['ETHUSDT'])[0]?.id ?? '';
    chart.overlayBars(id).setBars(market(300, (n) => 4_000 + n));
    // A line of rates has no candles to rebase another market against (takesOverlays).
    expect(chart.overlayLegend()[0]?.state).toBe('unsupported');
    const scale = chart.frame().scale;
    expect(scale?.maximum).toBeLessThan(3_700);
  });
});

describe('the second charts review', () => {
  /** 2026-11-20 06:00 UTC, where the chart's six hourly candles start. */
  const SIX = Date.UTC(2026, 10, 20, 6);

  /** A chart of six hourly candles from 06:00 comparing `market`'s points. */
  function comparing(source: 'kalshi' | 'polymarket', points: readonly [number, number][]) {
    const engine = testEngine();
    attachSeries(engine);
    attachOverlays(engine);
    engine.setMarket({ market: BTC, timeframe: '1h' });
    const candles = new Float64Array(6 * BAR_STRIDE);
    for (let n = 0; n < 6; n += 1) {
      const close = 106 + n;
      candles.set(
        [SIX + n * HOUR, SIX + (n + 1) * HOUR - 1, close, close, close, close, 1],
        n * BAR_STRIDE,
      );
    }
    engine.setBars(candles);
    const symbol = source === 'kalshi' ? 'KXBTCD-26NOV20-T100000' : '1234567890';
    const list = addOverlay([], BTC, { source, symbol }).overlays;
    engine.setOverlayList(list);
    // A point opens and closes at its instant, as the providers' parsers make them.
    const block = new Float64Array(points.length * BAR_STRIDE);
    points.forEach(([at, price], index) => {
      block.set([at, at, price, price, price, price, 0], index * BAR_STRIDE);
    });
    engine.overlayBars(list[0]?.id ?? '').setBars(block);
    return overlayFrameOf(engine.frame()).lines[0]?.values ?? [];
  }

  it('R8: a compared Kalshi line puts each hour’s price on the hour it closes', () => {
    // Kalshi stamps an hour's price at its end (`end_period_ts`): 0.06 for the hour from 06:00.
    const points = Array.from({ length: 6 }, (_, n): [number, number] => [
      SIX + (n + 1) * HOUR,
      (6 + n) / 100,
    ]);
    expect(comparing('kalshi', points)).toEqual([0.06, 0.07, 0.08, 0.09, 0.1, 0.11]);
  });

  it('the Astra review, finding 4: a price that is not a number is passed over, a zero is not', () => {
    const chart = harness([
      ['ETHUSDT', market(300, (n) => (n === 299 ? Infinity : n === 298 ? 0 : 7))],
    ]);
    expect(chart.overlayLegend()[0]?.lastPrice).toBe(0);
    const later = harness([['ETHUSDT', market(300, (n) => (n === 299 ? Number.NaN : 7))]]);
    expect(later.overlayLegend()[0]?.lastPrice).toBe(7);
  });

  it('the Astra review, finding 4: a market that falls to zero reads zero, its line and tag there', () => {
    // The Polymarket parser's points for a market that resolved to no: 0.5, then 0 and 0.
    const engine = testEngine();
    attachSeries(engine);
    attachOverlays(engine);
    engine.setMarket({ market: BTC, timeframe: '1h' });
    const candles = new Float64Array(3 * BAR_STRIDE);
    for (let n = 0; n < 3; n += 1) {
      candles.set(
        [SIX + n * HOUR, SIX + (n + 1) * HOUR - 1, 100, 100, 100, 100, 1],
        n * BAR_STRIDE,
      );
    }
    engine.setBars(candles);
    const added = addOverlay([], BTC, { source: 'polymarket', symbol: '1234567890' }).overlays;
    const id = added[0]?.id ?? '';
    const list = setOverlayScale(added, id, { kind: 'own' }).overlays;
    engine.setOverlayList(list);
    const block = new Float64Array(3 * BAR_STRIDE);
    [0.5, 0, 0].forEach((price, n) => {
      const at = SIX + n * HOUR + 30 * 60_000;
      block.set([at, at, price, price, price, price, 0], n * BAR_STRIDE);
    });
    engine.overlayBars(id).setBars(block);
    const line = overlayFrameOf(engine.frame()).lines[0];
    expect(line?.values).toEqual([0.5, 0, 0]);
    expect(line?.state).toBe('drawn');
    expect(engine.overlayLegend()).toEqual([{ id, state: 'drawn', lastPrice: 0 }]);
    // The tag sits at the line's end, where zero is: the bottom of its own fit.
    const [stroke = []] = polylines(scene(engine), FIRST);
    expect(stroke).toHaveLength(3);
    const [tag] = tagsIn(engine, FIRST);
    expect(tag?.text).toBe(engine.frame().format.price(0));
    expect((tag?.y ?? 0) + (tag?.height ?? 0) / 2).toBeCloseTo(stroke.at(-1)?.[1] ?? Number.NaN, 0);

    // On the chart's scale its ratio is from its first price above zero, and its zeros are a fall
    // of all of it: on the chart's price of zero, which a logarithmic axis cannot show, so the
    // view is drawn linear (the mode kept) rather than the zeros left out.
    engine.setOverlayList(setOverlayScale(list, id, { kind: 'main' }).overlays);
    engine.setScaleMode('logarithmic');
    const main = overlayFrameOf(engine.frame()).lines[0];
    expect(main?.mapping).toEqual({ kind: 'main', baseline: 0.5, reference: 100 });
    expect(engine.frame().scale?.logarithmic).toBe(false);
    expect(engine.frame().scale?.minimum).toBeLessThanOrEqual(0);
    const [rebased = []] = polylines(scene(engine), FIRST);
    const { projection } = engine.frame();
    const ys = rebased.map(([, y]) => y);
    expect(ys).toHaveLength(3);
    for (const [n, price] of [100, 0, 0].entries()) {
      expect(ys[n]).toBeCloseTo(projection.y(price), 6);
    }
  });

  it('R8: a compared Polymarket line puts a point on the bar that holds it, wherever in the hour', () => {
    const MINUTE = 60_000;
    const points: [number, number][] = [
      [SIX + 10 * MINUTE, 0.1],
      [SIX + HOUR + 29 * MINUTE, 0.2],
      [SIX + 2 * HOUR + 30 * MINUTE, 0.3],
      [SIX + 3 * HOUR + 40 * MINUTE, 0.4],
      [SIX + 4 * HOUR + 59 * MINUTE, 0.5],
      // On the hour: the price the hour from 11:00 closed at.
      [SIX + 6 * HOUR, 0.6],
    ];
    expect(comparing('polymarket', points)).toEqual([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
  });
});
