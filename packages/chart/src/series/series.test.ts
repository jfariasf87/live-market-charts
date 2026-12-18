// Ported from DegenView src/ui/chart/series.rs and src/ui/chart/card/canvas_tests.rs
// (`the_last_price_follows_the_charts_reference_for_up_and_down`) (GPL-3.0-only).
// Non-v1 tests skipped: `the_hlc_area_fills_above_and_below_the_close_line_in_their_own_colours`
// (HLC Area) and `a_dense_point_and_figure_falls_back_to_a_bar_instead_of_unreadable_symbols`
// (Point & Figure).
import { resolveChartStyle } from '@md/core/chart/kind';
import { BAR_STRIDE } from '@md/protocol/base';
import { type ChartStyle, type ChartType, V1_CHART_TYPES } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { BAR_OFFSET, type ChartSize, type DisplayOp, RecordingContext } from '../api/index.ts';
import type { ChartEngine } from '../engine/engine.ts';
import { gather, HOUR, PALETTE, paintAll, SIZE, series, testEngine } from '../engine/testing.ts';
import { decodeNumberChannel, toPineOutputView } from '../pine/store-adapter/testing.ts';
import { packedCss, withOpacity } from '../theme/index.ts';
import {
  attachSeries,
  candleHalfWidth,
  hollowLook,
  snapCandle,
  snapRows,
  UNCONFIRMED_ALPHA,
  WICK_WIDTH,
} from './index.ts';

interface BarInput {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume?: number;
}

function packBars(bars: readonly BarInput[]): Float64Array {
  const block = new Float64Array(bars.length * BAR_STRIDE);
  bars.forEach((bar, index) => {
    block.set(
      [
        index * HOUR,
        (index + 1) * HOUR - 1,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume ?? 1,
      ],
      index * BAR_STRIDE,
    );
  });
  return block;
}

/** DegenView's `series::tests::market`: 40 hourly bars swinging around 100. */
function market(): Float64Array {
  const bars: BarInput[] = [];
  for (let index = 0; index < 40; index += 1) {
    const base = 100 + Math.sin(index * 0.6) * 8;
    bars.push({
      open: base,
      high: base + 2,
      low: base - 2.5,
      close: base + 1,
      volume: 5 + index,
    });
  }
  return packBars(bars);
}

/**
 * Extracts the display-list ops painted inside the series layer's plot clip, reading only the
 * recorded canvas output of `testEngine` with `attachSeries`.
 */
function seriesOps(list: readonly DisplayOp[]): DisplayOp[] {
  const clipAt = list.findIndex((op) => op.op === 'clip');
  if (clipAt < 0) return [];
  let depth = 1;
  for (let index = clipAt + 1; index < list.length; index += 1) {
    const entry = list[index];
    if (entry?.op === 'save') depth += 1;
    if (entry?.op === 'restore') {
      depth -= 1;
      if (depth === 0) return list.slice(clipAt + 1, index);
    }
  }
  return list.slice(clipAt + 1);
}

const SHAPE_OPS: ReadonlySet<string> = new Set(['fillRect', 'strokeRect', 'fill', 'stroke']);

function shapeCount(ops: readonly DisplayOp[]): number {
  return ops.filter((op) => SHAPE_OPS.has(op.op)).length;
}

function hasNonFinite(ops: readonly DisplayOp[]): boolean {
  const bad = (value: unknown): boolean => {
    if (value === 'NaN' || value === 'Infinity' || value === '-Infinity') return true;
    if (Array.isArray(value)) return value.some(bad);
    if (value !== null && typeof value === 'object') {
      return Object.values(value).some(bad);
    }
    return false;
  };
  return ops.some((op) => (op.op === 'set' ? bad(op.value) : bad(op.args)));
}

function onGrid(value: number, ppp: number): boolean {
  return Math.abs(value * ppp - Math.round(value * ppp)) < 1e-3;
}

interface PaintSetup {
  readonly chartType?: ChartType;
  readonly style?: ChartStyle;
  readonly bars?: Float64Array;
  readonly size?: ChartSize;
  readonly visible?: number;
  readonly priceRange?: { readonly minimum: number; readonly maximum: number };
  readonly wallClock?: () => number;
}

function buildChart(setup: PaintSetup = {}): ChartEngine {
  const engine = testEngine({
    ...(setup.size === undefined ? {} : { size: setup.size }),
    ...(setup.wallClock === undefined ? {} : { wallClock: setup.wallClock }),
  });
  attachSeries(engine);
  engine.setCanvas({ margins: { top: 0, bottom: 0, right: 0 } });
  engine.setStyle({
    bullish: 0x00c800ff,
    bearish: 0xc80000ff,
    ...setup.style,
  });
  engine.setChartType(setup.chartType ?? 'candles');
  engine.setBars(setup.bars ?? market());
  if (setup.visible !== undefined || setup.priceRange !== undefined) {
    engine.moveViewport(
      {
        horizontal: {
          visible: setup.visible ?? engine.viewport.horizontal.visible,
          rightOffset: 0,
        },
        vertical: {
          zoom: 1,
          manual: setup.priceRange ?? null,
        },
      },
      'api',
    );
  }
  return engine;
}

describe('series painters (DegenView series.rs)', () => {
  it('every_type_paints_something_for_ordinary_data', () => {
    const candles = market();
    const types: readonly ChartType[] = [...V1_CHART_TYPES, 'hlc_area'];
    for (const kind of types) {
      const engine = buildChart({ chartType: kind, bars: candles });
      const { scene } = paintAll(engine);
      const ops = seriesOps(scene.displayList());
      expect(shapeCount(ops), `${kind} painted nothing`).toBeGreaterThan(0);
      expect(scene.saveDepth(), `${kind} unbalanced save/restore`).toBe(0);
    }

    // A non-v1 type falls back to Candles, painting identically to Candles.
    const asCandles = seriesOps(
      paintAll(buildChart({ chartType: 'candles', bars: candles })).scene.displayList(),
    );
    const asFallback = seriesOps(
      paintAll(buildChart({ chartType: 'hlc_area', bars: candles })).scene.displayList(),
    );
    expect(asFallback).toEqual(asCandles);
  });

  it('awkward_data_never_panics_and_gaps_are_not_bridged', () => {
    const doji = packBars([
      { open: 100, high: 100, low: 100, close: 100, volume: 0 },
      { open: 100, high: 100, low: 100, close: 100, volume: 0 },
      { open: 100, high: 100, low: 100, close: 100, volume: 0 },
    ]);
    const nothing = new Float64Array(0);
    const withGap = packBars([
      { open: 100, high: 101, low: 99, close: 100.5, volume: 1 },
      { open: Number.NaN, high: Number.NaN, low: Number.NaN, close: Number.NaN, volume: 0 },
      { open: 101, high: 102, low: 100, close: 101.5, volume: 1 },
    ]);
    for (const kind of V1_CHART_TYPES) {
      for (const data of [doji, nothing, withGap]) {
        const engine = buildChart({ chartType: kind, bars: data });
        const { scene } = paintAll(engine);
        const list = scene.displayList();
        expect(hasNonFinite(list), `${kind} emitted non-finite coords`).toBe(false);
        expect(scene.saveDepth()).toBe(0);
      }
    }

    // A missing value ends the line: two runs of one point each draw dots, not a bridge.
    const gapOps = seriesOps(
      paintAll(buildChart({ chartType: 'line', bars: withGap })).scene.displayList(),
    );
    const solidOps = seriesOps(
      paintAll(
        buildChart({ chartType: 'line', bars: market().subarray(0, 3 * BAR_STRIDE) }),
      ).scene.displayList(),
    );
    expect(gapOps.filter((op) => op.op === 'arc')).toHaveLength(2);
    expect(gather(gapOps).segments).toHaveLength(0);
    expect(shapeCount(gapOps)).toBeGreaterThanOrEqual(2);
    expect(shapeCount(solidOps)).toBeGreaterThanOrEqual(1);
    expect(gather(solidOps).segments).toHaveLength(2);
  });

  it('a_hollow_candle_leaves_its_body_unfilled_and_a_filled_one_does_not', () => {
    const rising = packBars([{ open: 100, high: 104, low: 98, close: 103, volume: 1 }]);
    const filled = shapeCount(
      seriesOps(
        paintAll(
          buildChart({
            chartType: 'candles',
            bars: rising,
            priceRange: { minimum: 80, maximum: 120 },
          }),
        ).scene.displayList(),
      ),
    );
    const hollow = shapeCount(
      seriesOps(
        paintAll(
          buildChart({
            chartType: 'hollow_candles',
            bars: rising,
            priceRange: { minimum: 80, maximum: 120 },
          }),
        ).scene.displayList(),
      ),
    );
    // Both draw two wick halves and the body's border; only the filled one paints the body.
    expect(filled).toBe(hollow + 1);

    const look = hollowLook(
      resolveChartStyle(undefined).candles,
      { up: '#00c800', down: '#c80000' },
      100,
      103,
      99,
      null,
    );
    expect(look.body).toEqual({ kind: 'hollow' });
  });

  it('snapped_candles_keep_one_width_and_a_centred_wick_at_every_phase', () => {
    for (const ppp of [1, 1.25, 1.5, 2, 3]) {
      for (let slot = 3; slot < 40; slot += 1) {
        const half = candleHalfWidth(slot * 0.7);
        let width: number | null = null;
        for (let step = 0; step < 200; step += 1) {
          const x = 100 + step * 0.137;
          const c = snapCandle(x, half, 1, slot, ppp);
          const px = (v: number) => v * ppp;
          for (const edge of [c.body[0], c.body[1], c.wick[0], c.wick[1]]) {
            expect(Math.abs(px(edge) - Math.round(px(edge))), 'off grid').toBeLessThan(1e-3);
          }
          const body = Math.round(px(c.body[1]) - px(c.body[0]));
          const wick = Math.round(px(c.wick[1]) - px(c.wick[0]));
          if (width === null) width = body;
          expect(body, `ppp ${ppp} slot ${slot}`).toBe(width);
          expect(wick >= 1 && body >= wick).toBe(true);
          expect(
            Math.abs(px(c.body[0]) + px(c.body[1]) - px(c.wick[0]) - px(c.wick[1])),
            `wick not centred (ppp ${ppp}, slot ${slot}, x ${x})`,
          ).toBeLessThan(1e-3);
          expect(Math.abs(px(c.wick[0] + c.wick[1]) / 2 - px(x))).toBeLessThanOrEqual(0.5 + 1e-3);
        }
      }
    }
  });

  it('rows_land_on_whole_pixels_and_a_doji_keeps_one', () => {
    for (const ppp of [1, 1.5, 2, 3]) {
      for (let step = 0; step < 60; step += 1) {
        const y = 40 + step * 0.137;
        const rows = snapRows(y, y + 0.2, y - 7.3, y + 9.1, ppp);
        for (const edge of [rows.body[0], rows.body[1], rows.wick[0], rows.wick[1]]) {
          expect(onGrid(edge, ppp), `ppp ${ppp} y ${y}: ${edge}`).toBe(true);
        }
        expect((rows.body[1] - rows.body[0]) * ppp).toBeGreaterThanOrEqual(1 - 1e-3);
        expect(rows.wick[0] <= rows.body[0] && rows.wick[1] >= rows.body[1]).toBe(true);
      }
    }
    const doji = snapRows(50.3, 50.3, 50.3, 50.3, 2);
    expect(doji.body).toEqual([50.5, 51]);
    expect(doji.wick).toEqual(doji.body);
  });

  it('a_wick_ends_on_the_bodys_rows_and_never_stops_short_of_it', () => {
    const short = snapRows(10, 30, 12, 28, 1);
    expect(short.wick).toEqual(short.body);
    const swapped = snapRows(30.4, 10.4, 40.2, 2.6, 2);
    expect(swapped).toEqual(snapRows(10.4, 30.4, 2.6, 40.2, 2));
  });

  it('a_painted_candle_shares_its_pixel_rows_between_wick_and_body', () => {
    const samples: readonly BarInput[] = [
      { open: 100.3, high: 104.7, low: 98.2, close: 103.1, volume: 1 },
      { open: 100, high: 101, low: 99, close: 100, volume: 1 },
    ];
    for (const ppp of [1, 2]) {
      for (const sample of samples) {
        const engine = buildChart({
          chartType: 'candles',
          bars: packBars([sample]),
          size: { cssWidth: 460, cssHeight: 240, dpr: ppp },
          visible: 33,
          priceRange: { minimum: 80, maximum: 120 },
        });
        const ops = seriesOps(paintAll(engine).scene.displayList());
        const filled = gather(ops).rects;
        expect(filled, `two wicks and a body (ppp ${ppp})`).toHaveLength(3);
        const [upper, lower, body] = filled;
        if (upper === undefined || lower === undefined || body === undefined) {
          throw new Error('expected two wicks and a body');
        }
        expect(upper.y + upper.height, `ppp ${ppp}`).toBe(body.y);
        expect(body.y + body.height, `ppp ${ppp}`).toBe(lower.y);
        for (const edge of [upper.y, body.y, body.y + body.height, lower.y + lower.height]) {
          expect(onGrid(edge, ppp), `ppp ${ppp}: ${edge}`).toBe(true);
        }
        expect(body.height * ppp).toBeGreaterThanOrEqual(1 - 1e-3);
        expect(upper.x + upper.x + upper.width).toBe(body.x + body.x + body.width);
      }
    }
  });

  it('neighbouring_bodies_keep_a_gap_at_every_slot_width', () => {
    for (const ppp of [1, 2]) {
      for (let step = 0; step <= 56; step += 1) {
        const slot = 2 + step * 0.5;
        const half = candleHalfWidth(slot);
        const slotPx = Math.floor(slot * ppp);
        for (let phase = 0; phase < 50; phase += 1) {
          const x = 100 + phase * 0.173;
          const here = snapCandle(x, half, WICK_WIDTH, slot, ppp);
          const next = snapCandle(x + slot, half, WICK_WIDTH, slot, ppp);
          const width = (edges: readonly [number, number]) =>
            Math.round((edges[1] - edges[0]) * ppp);
          const body = width(here.body);
          const wick = width(here.wick);
          const at = `ppp ${ppp} slot ${slot} x ${x}`;
          expect(body, `${at}: body ${body}`).toBeLessThanOrEqual(Math.max(slotPx - 1, wick));
          expect(body >= wick && (body - wick) % 2 === 0, `${at}: parity`).toBe(true);
          expect(
            Math.abs(here.body[0] + here.body[1] - here.wick[0] - here.wick[1]) * ppp,
            `${at}: wick off-centre`,
          ).toBeLessThan(1e-3);
          if (slotPx - 1 >= wick) {
            expect((next.body[0] - here.body[1]) * ppp, `${at}: touching`).toBeGreaterThanOrEqual(
              1 - 1e-3,
            );
          }
        }
      }
    }
  });

  it('bars_sharing_a_pixel_column_paint_once_as_their_combined_range', () => {
    const bars = packBars([
      { open: 100, high: 101, low: 99, close: 100.5, volume: 1 },
      { open: 100.5, high: 112, low: 100, close: 101, volume: 1 },
      { open: 101, high: 102, low: 88, close: 99, volume: 1 },
      { open: 99, high: 100, low: 97, close: 97.5, volume: 1 },
    ]);
    // Choose a visible count so all four bars land in the exact same physical pixel column.
    const engine = buildChart({
      chartType: 'candles',
      bars,
      size: { cssWidth: 460, cssHeight: 240, dpr: 1 },
      visible: 10_000,
      priceRange: { minimum: 80, maximum: 120 },
    });
    const frame = engine.frame();
    const ops = seriesOps(paintAll(engine).scene.displayList());
    const filled = gather(ops).rects;
    expect(filled).toHaveLength(3);
    const [upper, lower, body] = filled;
    if (upper === undefined || lower === undefined || body === undefined) {
      throw new Error('expected one candle');
    }
    expect(upper.y).toBe(Math.round(frame.projection.y(112)));
    expect(lower.y + lower.height).toBe(Math.round(frame.projection.y(88)));
    expect(body.fill, 'the later bar falls').toBe('#c80000');
    expect(shapeCount(ops)).toBe(4);
  });

  it('a_dense_chart_paints_no_more_than_a_candle_per_pixel_column', () => {
    const bars: BarInput[] = [];
    for (let index = 0; index < 1600; index += 1) {
      const base = 100 + (index % 9);
      bars.push({ open: base, high: base + 3, low: base - 3, close: base + 1, volume: 1 });
    }
    const packed = packBars(bars);
    for (const ppp of [1, 2]) {
      const engine = buildChart({
        chartType: 'candles',
        bars: packed,
        size: { cssWidth: 460, cssHeight: 240, dpr: ppp },
        visible: 1600,
        priceRange: { minimum: 80, maximum: 120 },
      });
      const frame = engine.frame();
      const ops = seriesOps(paintAll(engine).scene.displayList());
      const columns = Math.ceil(frame.plot.width * ppp) + 1;
      expect(shapeCount(ops), `ppp ${ppp}`).toBeLessThanOrEqual(4 * columns);
    }
  });

  it('colours_convert_with_their_alpha', () => {
    expect(packedCss(0x01020380)).toBe('#01020380');
    expect(packedCss(0x090807ff)).toBe('#090807');
    expect(packedCss(0x5a5046c8)).toBe('#5a5046c8');
    expect(withOpacity('#0a141e', 0.5)).toBe('rgba(10, 20, 30, 0.5)');
  });
});

describe('last-price tag (DegenView canvas_tests.rs)', () => {
  it('the_last_price_follows_the_charts_reference_for_up_and_down', () => {
    // The last bar closes above its open but below the bar before it.
    const candles = series(40);
    const before = candles[38 * BAR_STRIDE + BAR_OFFSET.close] ?? 0;
    const lastAt = 39 * BAR_STRIDE;
    candles[lastAt + BAR_OFFSET.close] = before - 1;
    candles[lastAt + BAR_OFFSET.open] = before - 3;

    for (const [byPreviousClose, rising] of [
      [true, false],
      [false, true],
    ] as const) {
      const engine = testEngine();
      attachSeries(engine);
      engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
      engine.setBars(candles);
      engine.setStyle({ candles: { colorByPreviousClose: byPreviousClose } });
      const frame = engine.frame();
      const { up, down } = frame.theme;
      const drawn = gather(paintAll(engine).scene.displayList());
      const tag = (color: string) =>
        drawn.rects.some((rect) => rect.x > SIZE.cssWidth - 90 && rect.fill === color);
      expect(tag(up), `by previous close: ${byPreviousClose}`).toBe(rising);
      expect(tag(down), `by previous close: ${byPreviousClose}`).toBe(!rising);
    }
  });

  it('price-based charts draw an outlined constructed last-close tag alongside the market tag', () => {
    const engine = testEngine();
    attachSeries(engine);
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
    engine.setChartType('heikin_ashi');
    engine.setBars(market());
    const frame = engine.frame();
    const list = paintAll(engine).scene.displayList();
    const drawn = gather(list);

    const lastCandleClose = frame.candles[39 * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
    const lastBuiltClose = frame.bars[39 * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
    expect(lastBuiltClose).not.toBe(lastCandleClose);

    // Solid market tag and its white label on the price axis.
    expect(
      drawn.rects.some((rect) => rect.x >= frame.priceAxis.x && rect.fill === frame.theme.up),
    ).toBe(true);
    expect(
      drawn.texts.some(
        (text) =>
          text.x >= frame.priceAxis.x &&
          text.text === frame.format.tag(lastCandleClose) &&
          text.color === '#ffffff',
      ),
    ).toBe(true);

    // Outlined constructed-last tag (`strokeRect` in the axis column) and its secondary-ink label.
    const axisStrokeRects = list.filter(
      (op) => op.op === 'strokeRect' && Number(op.args[0]) >= frame.priceAxis.x,
    );
    expect(axisStrokeRects).toHaveLength(1);
    expect(
      drawn.texts.some(
        (text) =>
          text.x >= frame.priceAxis.x &&
          text.text === frame.format.tag(lastBuiltClose) &&
          text.color === frame.theme.palette.textSecondary,
      ),
    ).toBe(true);
  });

  it('formats the last-price tag with frame.format in relative scale modes', () => {
    const engine = testEngine();
    attachSeries(engine);
    engine.setBars(series(40));
    engine.setScaleMode('percent');
    const frame = engine.frame();
    const lastClose = frame.candles[39 * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
    const expected = frame.format.tag(lastClose);
    expect(expected.endsWith('%')).toBe(true);
    const drawn = gather(paintAll(engine).scene.displayList());
    expect(drawn.texts.some((text) => text.x >= frame.priceAxis.x && text.text === expected)).toBe(
      true,
    );
  });
});

describe('K-02 contract & acceptance', () => {
  it('zooming out to 100,000 candles paints at most one bar per pixel column', () => {
    const count = 100_000;
    const block = new Float64Array(count * BAR_STRIDE);
    for (let index = 0; index < count; index += 1) {
      const base = 100 + Math.sin(index * 0.01) * 15;
      block.set(
        [index * HOUR, (index + 1) * HOUR - 1, base, base + 2, base - 2, base + 0.5, 10],
        index * BAR_STRIDE,
      );
    }
    const engine = buildChart({
      chartType: 'candles',
      bars: block,
      size: SIZE,
      visible: count,
    });
    const frame = engine.frame();
    const ops = seriesOps(paintAll(engine).scene.displayList());
    const columns = Math.ceil(frame.plot.width * SIZE.dpr) + 1;

    // Each candle has one border strokeRect, so strokeRect count equals candles painted.
    const candlesPainted = ops.filter((op) => op.op === 'strokeRect').length;
    expect(candlesPainted).toBeGreaterThan(0);
    expect(candlesPainted).toBeLessThanOrEqual(columns);
    // And total recorded shapes stay bounded to one candle (<= 4 shapes) per pixel column.
    expect(shapeCount(ops)).toBeLessThanOrEqual(4 * columns);
  });

  it('fades an unconfirmed forming bar of a price-based type at UNCONFIRMED_ALPHA (0.55)', () => {
    const bars = market();
    const lastCloseTime = bars[39 * BAR_STRIDE + BAR_OFFSET.closeTime] ?? 0;
    // Wall clock before the last candle closes: the forming Heikin Ashi bar gets UNCONFIRMED_CLOSE_TIME.
    const engine = buildChart({
      chartType: 'heikin_ashi',
      bars,
      wallClock: () => lastCloseTime - 1000,
    });
    const ops = seriesOps(paintAll(engine).scene.displayList());
    const rects = gather(ops).rects;
    const fadedUp = withOpacity('#00c800', UNCONFIRMED_ALPHA);
    const fadedDown = withOpacity('#c80000', UNCONFIRMED_ALPHA);
    expect(UNCONFIRMED_ALPHA).toBe(0.55);
    expect(rects.some((rect) => rect.fill === fadedUp || rect.fill === fadedDown)).toBe(true);
    // Earlier confirmed bars remain unfaded.
    expect(rects.some((rect) => rect.fill === '#00c800' || rect.fill === '#c80000')).toBe(true);
  });

  it('a pointer move never repaints the series or last-price layers', () => {
    const engine = buildChart({ chartType: 'candles' });
    paintAll(engine);

    const scene = new RecordingContext();
    const overlay = new RecordingContext();
    engine.setPointer({ x: 200, y: 150, coarse: false, region: 'plot', holding: false });
    const painted = engine.paint({ scene, overlay });
    expect(painted).not.toContain('scene');
    expect(scene.displayList()).toHaveLength(0);
  });

  it('detach removes both series and last-price layers', () => {
    const engine = testEngine();
    const detach = attachSeries(engine);
    engine.setBars(market());
    const before = paintAll(engine).scene.displayList();
    expect(seriesOps(before).length).toBeGreaterThan(0);

    detach();
    const after = paintAll(engine).scene.displayList();
    expect(seriesOps(after)).toHaveLength(0);
    const frame = engine.frame();
    const axisTagRects = gather(after).rects.filter((rect) => rect.x >= frame.priceAxis.x);
    expect(axisTagRects).toHaveLength(0);
  });

  it('paints bars, baseline, area and columns with their own settings', () => {
    const candles = market();

    // Bars with ticks disabled draws only vertical stems (no horizontal tick segments).
    const noTicks = seriesOps(
      paintAll(
        buildChart({
          chartType: 'bars',
          bars: candles,
          style: { bars: { ticks: false, thin: true, up: 0x112233ff, down: 0x445566ff } },
        }),
      ).scene.displayList(),
    );
    const barSegments = gather(noTicks).segments;
    expect(barSegments.length).toBeGreaterThan(0);
    expect(barSegments.every((seg) => seg.from[0] === seg.to[0] && seg.width === 1)).toBe(true);

    // Baseline draws both above/below fills, the dashed baseline divider, and above/below strokes.
    const baseOps = seriesOps(
      paintAll(
        buildChart({
          chartType: 'baseline',
          bars: candles,
          style: { baseline: { levelPercent: 50, topLine: 0x00ff00ff, bottomLine: 0xff0000ff } },
        }),
      ).scene.displayList(),
    );
    const baseSegments = gather(baseOps).segments;
    expect(baseSegments.some((seg) => seg.dash.join(',') === '4,4')).toBe(true);
    expect(baseSegments.some((seg) => seg.color === '#00ff00')).toBe(true);
    expect(baseSegments.some((seg) => seg.color === '#ff0000')).toBe(true);
    expect(baseOps.some((op) => op.op === 'fill')).toBe(true);

    // Area draws a gradient fill and a solid stroke.
    const areaOps = seriesOps(
      paintAll(
        buildChart({
          chartType: 'area',
          bars: candles,
          style: { area: { line: 0x123456ff, width: 3 } },
        }),
      ).scene.displayList(),
    );
    expect(areaOps.some((op) => op.op === 'createLinearGradient')).toBe(true);
    expect(
      gather(areaOps).segments.every((seg) => seg.color === '#123456' && seg.width === 3),
    ).toBe(true);

    // Columns draws filled rectangles down to the plot foot.
    const colEngine = buildChart({
      chartType: 'columns',
      bars: candles,
      style: { columns: { up: 0x00aa00ff, down: 0xaa0000ff, colorByPreviousClose: true } },
    });
    const colFrame = colEngine.frame();
    const colRects = gather(seriesOps(paintAll(colEngine).scene.displayList())).rects;
    expect(colRects.length).toBeGreaterThan(0);
    const foot = colFrame.plot.y + colFrame.plot.height;
    expect(colRects.every((rect) => Math.abs(rect.y + rect.height - foot) < 0.01)).toBe(true);
  });
});

// From the K-02 review: rules the ported tests did not reach, each shown to fail without its code.
describe('series painters, further rules', () => {
  /** Four bars a dense view lays in one pixel column; the second reaches highest, the third lowest. */
  const sharing = (): Float64Array =>
    packBars([
      { open: 100, high: 101, low: 99, close: 100.5 },
      { open: 100.5, high: 112, low: 100, close: 101 },
      { open: 101, high: 102, low: 88, close: 99 },
      { open: 99, high: 100, low: 97, close: 97.5 },
    ]);
  const dense = { size: { cssWidth: 460, cssHeight: 240, dpr: 1 }, visible: 10_000 } as const;
  const range = { minimum: 80, maximum: 120 } as const;

  it('OHLC bars sharing a pixel column paint once as their combined range', () => {
    const engine = buildChart({ chartType: 'bars', bars: sharing(), ...dense, priceRange: range });
    const frame = engine.frame();
    const ops = seriesOps(paintAll(engine).scene.displayList());
    expect(ops.filter((op) => op.op === 'stroke')).toHaveLength(1);
    const ys = gather(ops).segments.flatMap((segment) => [segment.from[1], segment.to[1]]);
    expect(Math.min(...ys)).toBeCloseTo(frame.projection.y(112));
    expect(Math.max(...ys)).toBeCloseTo(frame.projection.y(88));
  });

  it('a folded column reaches a bar whose body runs past its own high', () => {
    // The first bar's high (101) is under its close (105): drawn, it reaches 105, so the folded
    // column must too, though the bar painted with its body is the second, which tops out at 103.
    const bars = packBars([
      { open: 100, high: 101, low: 99, close: 105 },
      { open: 101, high: 103, low: 100, close: 102 },
    ]);
    const engine = buildChart({ chartType: 'candles', bars, ...dense, priceRange: range });
    const frame = engine.frame();
    const rects = gather(seriesOps(paintAll(engine).scene.displayList())).rects;
    expect(Math.min(...rects.map((rect) => rect.y))).toBe(Math.round(frame.projection.y(105)));
  });

  it('Renko and Line Break bricks fill more of their slot than candles', () => {
    const widest = (chartType: ChartType): number => {
      const engine = buildChart({ chartType, visible: 10 });
      const rects = gather(seriesOps(paintAll(engine).scene.displayList())).rects;
      return Math.max(...rects.map((rect) => rect.width));
    };
    const candle = widest('candles');
    expect(widest('renko')).toBeGreaterThan(candle);
    expect(widest('line_break')).toBeGreaterThan(candle);
  });

  it('columns take their colour from the bar before when asked, else from their own open', () => {
    // The last bar closes over its open but under the close before it.
    const bars = packBars([
      { open: 100, high: 111, low: 99, close: 110 },
      { open: 100, high: 106, low: 99, close: 105 },
    ]);
    const lastFill = (colorByPreviousClose: boolean) => {
      const engine = buildChart({
        chartType: 'columns',
        bars,
        style: { columns: { up: 0x00aa00ff, down: 0xaa0000ff, colorByPreviousClose } },
      });
      const rects = gather(seriesOps(paintAll(engine).scene.displayList())).rects;
      return rects.reduce((right, rect) => (rect.x > right.x ? rect : right)).fill;
    };
    expect(lastFill(true)).toBe('#aa0000');
    expect(lastFill(false)).toBe('#00aa00');
  });

  it('the last price paints no line or tag while it is off the plot', () => {
    const engine = buildChart({ priceRange: { minimum: 200, maximum: 300 } });
    const frame = engine.frame();
    const drawn = gather(paintAll(engine).scene.displayList());
    const { up, down } = frame.theme;
    expect(
      drawn.rects.filter(
        (rect) => rect.x >= frame.priceAxis.x && (rect.fill === up || rect.fill === down),
      ),
    ).toEqual([]);
    expect(
      drawn.texts.filter((text) => text.x >= frame.priceAxis.x && text.color === '#ffffff'),
    ).toEqual([]);
  });

  it('prints the last price’s tag in the palette’s ink where that reads better than white', () => {
    // The last bar of `market` closes above its open: its tag is filled with the up colour.
    const printOn = (bullish: number): string[] => {
      const engine = buildChart({ style: { bullish } });
      engine.setPalette({ ...PALETTE, tagInk: '#16130b' });
      const frame = engine.frame();
      return gather(paintAll(engine).scene.displayList())
        .texts.filter((text) => text.x >= frame.priceAxis.x)
        .map((text) => String(text.color));
    };
    expect(printOn(0xf2c94cff)).toContain('#16130b');
    expect(printOn(0xf2c94cff)).not.toContain('#ffffff');
    expect(printOn(0x3a1e08ff)).toContain('#ffffff');
    expect(printOn(0x3a1e08ff)).not.toContain('#16130b');
  });
});

describe("a script's barcolor() on the main series (K-05 review)", () => {
  const bars = packBars([
    { open: 100, high: 104, low: 98, close: 103 },
    { open: 103, high: 106, low: 101, close: 102 },
    { open: 102, high: 105, low: 100, close: 104 },
  ]);

  /** What the series layer paints of `bars` as `chartType` under a script colouring them. */
  function recoloured(
    chartType: ChartType,
    colors: readonly (number | null)[],
    overlay = true,
  ): { drawn: ReturnType<typeof gather>; slot: (index: number) => [number, number] } {
    const engine = buildChart({ chartType, bars });
    engine.setPine(
      'colours',
      toPineOutputView({
        overlay,
        barCount: 3,
        barColors: [{ id: 0, title: null, colors: decodeNumberChannel(colors) }],
      }),
      { name: 'Colours', visible: true, visualOrder: 'script', paneCollapsed: false, order: 0 },
    );
    const frame = engine.frame();
    const drawn = gather(seriesOps(paintAll(engine).scene.displayList()));
    const half = frame.window.slotWidth / 2;
    return {
      drawn,
      slot: (index) => [frame.projection.x(index) - half, frame.projection.x(index) + half],
    };
  }

  const inSlot = ([left, right]: [number, number], x: number) => x >= left && x <= right;

  it('recolours the body and the wick of the candle it colours, and only that one', () => {
    const { drawn, slot } = recoloured('candles', [null, 0x123456ff, null]);
    const tinted = drawn.rects.filter((rect) => rect.fill === '#123456');
    // The body and the wick above and below it.
    expect(tinted.length).toBeGreaterThanOrEqual(2);
    expect(tinted.every((rect) => inSlot(slot(1), rect.x))).toBe(true);
    expect(drawn.rects.some((rect) => rect.fill === '#c80000' && inSlot(slot(1), rect.x))).toBe(
      false,
    );
    expect(drawn.rects.filter((rect) => rect.fill === '#00c800').length).toBeGreaterThanOrEqual(2);
  });

  it('recolours hollow candles and OHLC bars, but not the line family', () => {
    const hollow = recoloured('hollow_candles', [0x123456ff, 0x123456ff, null]);
    // The filled (falling) candle's body, and the hollow one's outline.
    expect(hollow.drawn.rects.some((rect) => rect.fill === '#123456')).toBe(true);
    expect(
      hollow.drawn.rects
        .filter((rect) => rect.fill === '#123456')
        .every((rect) => !inSlot(hollow.slot(2), rect.x)),
    ).toBe(true);
    const bars = recoloured('bars', [null, null, 0x654321ff]);
    const stems = bars.drawn.segments.filter((segment) => segment.color === '#654321');
    expect(stems.length).toBeGreaterThan(0);
    expect(stems.every((segment) => inSlot(bars.slot(2), segment.from[0]))).toBe(true);
    const line = recoloured('line', [0x123456ff, 0x123456ff, 0x123456ff]);
    expect(line.drawn.segments.some((segment) => segment.color === '#123456')).toBe(false);
  });

  it('a script handed over, or its output moving, repaints the series', () => {
    const engine = buildChart({ chartType: 'candles', bars });
    paintAll(engine);
    engine.setPine(
      'colours',
      toPineOutputView({
        overlay: true,
        barCount: 3,
        barColors: [{ id: 0, title: null, colors: decodeNumberChannel([0x123456ff, null, null]) }],
      }),
      { name: 'Colours', visible: true, visualOrder: 'script', paneCollapsed: false, order: 0 },
    );
    const scene = new RecordingContext();
    expect(engine.paint({ scene, overlay: new RecordingContext() })).toContain('scene');
    expect(gather(seriesOps(scene.displayList())).rects.some((r) => r.fill === '#123456')).toBe(
      true,
    );
  });

  it('a script in its own pane recolours the main series too', () => {
    const { drawn, slot } = recoloured('candles', [0x123456ff, null, null], false);
    const tinted = drawn.rects.filter((rect) => rect.fill === '#123456');
    expect(tinted.length).toBeGreaterThan(0);
    expect(tinted.every((rect) => inSlot(slot(0), rect.x))).toBe(true);
  });
});
