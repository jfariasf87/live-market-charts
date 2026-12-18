// Ported from DegenView src/ui/chart/card/canvas_tests.rs and price_scale_tests.rs (what the
// engine's own layers paint) (GPL-3.0-only).
import { BAR_STRIDE } from '@md/protocol/base';
import {
  type CanvasSettings,
  type ChartStyle,
  PRICE_SCALE_MODES,
  type PriceScaleMode,
} from '@md/protocol/layout';
import { displayListText, normalizeDisplayList } from '@md/testkit/display';
import { describe, expect, it } from 'vitest';
import {
  BAR_OFFSET,
  fixedAdvanceMetrics,
  LAYERS,
  type Layer,
  type PineOutputView,
} from '../api/index.ts';
import type { ChartEngine } from '../engine/engine.ts';
import {
  type Drawn,
  gather,
  HOUR,
  PALETTE,
  paintAll,
  SIZE,
  series,
  testEngine,
} from '../engine/testing.ts';
import { attachSeries } from '../series/index.ts';
import { withOpacity } from '../theme/index.ts';
import { watermarkSize } from './index.ts';

const SUBSCRIPTS = /[₀-₉]/;

interface HarnessOptions {
  readonly canvas?: CanvasSettings;
  readonly style?: ChartStyle;
  readonly mode?: PriceScaleMode;
  readonly candles?: Float64Array;
  readonly panes?: boolean;
}

/** DegenView's `Harness`: BTCUSDT on Binance at 1h, 300 bars, in a 760 × 520 window. */
function harness(options: HarnessOptions = {}): ChartEngine {
  const engine = testEngine();
  engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
  engine.setBars(options.candles ?? series(300));
  engine.setCanvas(options.canvas ?? {});
  engine.setStyle(options.style ?? {});
  engine.setScaleMode(options.mode ?? 'regular');
  if (options.panes === true) withPanes(engine);
  return engine;
}

const paneOutput = { overlay: false, revision: 1 } as unknown as PineOutputView;

/** DegenView's `with_panes`: two script panes, an oscillator and a centred histogram. */
function withPanes(engine: ChartEngine): void {
  const ranges: Record<string, { low: number; high: number }> = {
    rsi: { low: 30, high: 70 },
    macd: { low: -2.2, high: 2.2 },
  };
  for (const [order, name] of ['rsi', 'macd'].entries()) {
    engine.setPine(name, paneOutput, {
      name: name.toUpperCase(),
      visible: true,
      visualOrder: 'script',
      paneCollapsed: false,
      order,
    });
  }
  engine.addContributor({ id: 'panes', pane: (instanceId) => ranges[instanceId] ?? null });
}

function draw(engine: ChartEngine): Drawn {
  return gather(paintAll(engine).scene.displayList());
}

/** The texts in the price axis column, top to bottom (`axis_texts`). */
function axisTexts(drawn: Drawn): string[] {
  // Ours: the time zone's name (UTC on the harness) ends the time axis, under the price axis' left.
  return drawn.texts
    .filter((text) => text.x > SIZE.cssWidth - 90 && text.text !== 'UTC')
    .sort((a, b) => a.y - b.y)
    .map((text) => text.text);
}

/** The price axis' labels that read as numbers, with their heights (`price_labels`). */
function priceLabels(drawn: Drawn): { y: number; text: string }[] {
  return drawn.texts
    .filter((text) => text.x > SIZE.cssWidth - 90 && Number.isFinite(Number(text.text)))
    .map((text) => ({ y: text.y, text: text.text }));
}

/** The heights of the long horizontal lines (`horizontal_lines`). */
function horizontalLines(drawn: Drawn): number[] {
  return drawn.segments
    .filter((segment) => segment.from[1] === segment.to[1] && segment.to[0] - segment.from[0] > 100)
    .map((segment) => segment.from[1]);
}

function scaled(factor: number): Float64Array {
  const bars = series(300);
  for (let index = 0; index < 300; index += 1) {
    for (const field of [BAR_OFFSET.open, BAR_OFFSET.high, BAR_OFFSET.low, BAR_OFFSET.close]) {
      const at = index * BAR_STRIDE + field;
      bars[at] = (bars[at] ?? 0) * factor;
    }
  }
  return bars;
}

describe('the price axis', () => {
  it('a_tiny_price_counts_its_zeros_on_the_axis_by_default', () => {
    const labels = axisTexts(draw(harness({ candles: scaled(1e-7) })));
    expect(labels.length).toBeGreaterThanOrEqual(3);
    for (const label of labels) {
      expect(label.startsWith('0.0') && SUBSCRIPTS.test(label), `${label} counts its zeros`).toBe(
        true,
      );
      expect(label, `${label} writes no run of zeros`).not.toContain('0.00');
    }
  });

  it('writing_the_zeros_out_gives_plain_decimals', () => {
    const drawn = draw(harness({ candles: scaled(1e-7), style: { axisSmallPrices: 'decimals' } }));
    const labels = axisTexts(drawn);
    expect(labels.length).toBeGreaterThanOrEqual(3);
    for (const label of labels) {
      expect(
        label.startsWith('0.0000') && !SUBSCRIPTS.test(label),
        `${label} spells the zeros`,
      ).toBe(true);
    }
  });

  it('pinned_places_reach_every_price_the_chart_writes', () => {
    const labels = axisTexts(draw(harness({ style: { axisDecimals: 1 } })));
    for (const label of labels.filter((text) => text.includes('.'))) {
      expect(label.split('.')[1]?.length, label).toBe(1);
    }
  });

  it('the_horizontal_grid_stands_on_the_price_labels', () => {
    const drawn = draw(harness());
    const labels = priceLabels(drawn);
    const lines = horizontalLines(drawn);
    expect(labels.length).toBeGreaterThanOrEqual(3);
    for (const { y, text } of labels) {
      expect(
        lines.some((line) => Math.abs(line - y) <= 0.6),
        `no grid line at ${text} (y ${y})`,
      ).toBe(true);
    }
  });

  it('the_price_labels_are_round_numbers_in_order', () => {
    const labels = priceLabels(draw(harness())).sort((a, b) => a.y - b.y);
    const values = labels.map((label) => Number(label.text));
    expect(values.every((value, index) => index === 0 || (values[index - 1] ?? 0) > value)).toBe(
      true,
    );
    const steps = values.slice(1).map((value, index) => (values[index] ?? 0) - value);
    expect(
      steps.every((step) => Math.abs(step - (steps[0] ?? 0)) < 1e-6),
      values.join(' '),
    ).toBe(true);
  });

  it('a_chart_in_percent_prints_percentages_on_its_axis_and_prices_in_regular', () => {
    expect(axisTexts(draw(harness())).every((text) => !text.includes('%'))).toBe(true);
    const percent = axisTexts(draw(harness({ mode: 'percent' })));
    expect(percent.filter((text) => text.endsWith('%')).length).toBeGreaterThanOrEqual(4);
    expect(percent.some((text) => text === '0%' || text.startsWith('+'))).toBe(true);
    const indexed = axisTexts(draw(harness({ mode: 'indexed_to_100' })));
    expect(indexed.filter((text) => text.endsWith('%'))).toEqual([]);
    expect(indexed).toContain('100');
  });

  it('the_axis_is_wide_enough_for_the_widest_percentage', () => {
    // From a penny to a hundred thousand: +10,000,000% needs far more than a price's width.
    const candles = new Float64Array(300 * BAR_STRIDE);
    for (let index = 0; index < 300; index += 1) {
      const close = 0.01 * 1.06 ** index;
      candles.set(
        [index * HOUR, (index + 1) * HOUR - 1, close, close * 1.01, close * 0.99, close, 1],
        index * BAR_STRIDE,
      );
    }
    const engine = harness({ candles, mode: 'percent' });
    const drawn = draw(engine);
    const texts = axisTexts(drawn);
    expect(texts.every((text) => text !== '')).toBe(true);
    expect(texts.some((text) => text.endsWith('%'))).toBe(true);
    const frame = engine.frame();
    const widest = Math.max(
      ...texts.map((text) => fixedAdvanceMetrics(text, frame.theme.priceFont).width),
    );
    expect(frame.priceAxis.width).toBeGreaterThanOrEqual(widest + 7);
  });
});

describe('the background, the grids and the scale lines', () => {
  it('a_solid_background_fills_the_chart_with_the_chosen_colour', () => {
    const drawn = draw(harness({ canvas: { background: { solid: 0x0a141eff } } }));
    expect(
      drawn.rects.some((rect) => rect.fill === '#0a141e' && rect.width >= SIZE.cssWidth - 1),
    ).toBe(true);
  });

  it('a_gradient_background_is_one_mesh_over_the_whole_chart', () => {
    const drawn = draw(
      harness({
        canvas: { background: { mode: 'gradient', top: 0x010203ff, bottom: 0xc86432ff } },
      }),
    );
    const gradients = drawn.rects.filter((rect) => typeof rect.fill === 'object');
    expect(gradients).toEqual([
      {
        x: 0,
        y: 0,
        width: SIZE.cssWidth,
        height: SIZE.cssHeight,
        fill: {
          linearGradient: [0, 0, 0, SIZE.cssHeight],
          stops: [
            [0, '#010203'],
            [1, '#c86432'],
          ],
        },
      },
    ]);
  });

  it('the_vertical_grid_stands_on_the_time_labels', () => {
    const engine = harness();
    const drawn = draw(engine);
    const { timeAxis } = engine.frame();
    // Ours: a label says the time unit that starts at its bar (`11-24`, `06:00`), so the time
    // axis' labels are the texts drawn in it, but for the zone's name.
    const { timeZone } = engine.frame();
    const labels = drawn.texts.filter((text) => text.y > timeAxis.y && text.text !== timeZone.name);
    expect(labels.length).toBeGreaterThanOrEqual(3);
    const verticals = drawn.segments
      .filter(
        (segment) => segment.from[0] === segment.to[0] && segment.to[1] - segment.from[1] > 100,
      )
      .map((segment) => segment.from[0]);
    for (const label of labels) {
      expect(
        verticals.some((x) => Math.abs(x - label.x) < 6),
        `no grid line near ${label.x}`,
      ).toBe(true);
    }
  });

  it('switched_off_grids_draw_no_lines', () => {
    const engine = harness({
      canvas: { verticalGrid: { visible: false }, horizontalGrid: { visible: false } },
    });
    const drawn = draw(engine);
    const faint = [PALETTE.grid, withOpacity(PALETTE.grid, 0.65)];
    expect(drawn.segments.filter((segment) => faint.includes(String(segment.color)))).toEqual([]);
    // The labels are still there, and the scale lines.
    expect(priceLabels(drawn).length).toBeGreaterThanOrEqual(3);
    const { plot } = engine.frame();
    expect(
      drawn.segments.some(
        (segment) => segment.from[0] === segment.to[0] && segment.from[0] > plot.width - 1,
      ),
    ).toBe(true);
  });

  it('a_dashed_grid_breaks_into_pieces', () => {
    const solid = draw(harness());
    const dashed = draw(harness({ canvas: { horizontalGrid: { dash: 'dashed' } } }));
    const grid = (drawn: Drawn) =>
      drawn.segments.filter((segment) => segment.color === PALETTE.grid);
    expect(grid(solid).every((segment) => segment.dash.length === 0)).toBe(true);
    // A canvas breaks a dashed stroke itself: the grid carries the dash, six plus its width, gaps of four.
    expect(grid(dashed).length).toBeGreaterThanOrEqual(3);
    expect(grid(dashed).every((segment) => segment.dash.join() === '7,4')).toBe(true);
  });

  it('a_custom_grid_colour_is_used_as_picked_including_its_opacity', () => {
    const drawn = draw(harness({ canvas: { horizontalGrid: { color: 0xff000064 } } }));
    expect(
      drawn.segments.filter((segment) => segment.color === '#ff000064').length,
    ).toBeGreaterThanOrEqual(3);
  });

  it('scale_lines_use_their_own_colour', () => {
    const drawn = draw(harness({ canvas: { scales: { lineColor: 0x01c803ff } } }));
    expect(
      drawn.segments.filter((segment) => segment.color === '#01c803').length,
      'both axes’ edges',
    ).toBeGreaterThanOrEqual(2);
  });

  it('the_scale_text_size_reaches_both_axes_and_widens_the_axis', () => {
    // Ours: a time label says the unit that starts at its bar, `01-05` as well as `06:00`.
    const sizeOf = (drawn: Drawn, price: boolean) =>
      drawn.texts.find((text) =>
        price
          ? text.x > SIZE.cssWidth - 90 && Number.isFinite(Number(text.text))
          : /^\d\d[-:]\d\d$/.test(text.text),
      )?.font;
    const small = draw(harness());
    const largeEngine = harness({ canvas: { scales: { textSize: 16, textColor: 0x090807ff } } });
    const large = draw(largeEngine);
    expect([sizeOf(small, true), sizeOf(small, false)]).toEqual(['10px Inter', '9px Inter']);
    expect([sizeOf(large, true), sizeOf(large, false)]).toEqual(['16px Inter', '15px Inter']);
    // The labels are in the colour picked.
    expect(
      large.texts.filter((text) => Number.isFinite(Number(text.text)) && text.color === '#090807')
        .length,
    ).toBeGreaterThanOrEqual(3);
    expect(largeEngine.frame().priceAxis.width).toBeGreaterThan(harness().frame().priceAxis.width);
  });

  it('a_larger_scale_text_makes_the_time_axis_taller_and_the_plot_shorter', () => {
    const plotBottom = (textSize: 10 | 18) =>
      Math.max(...horizontalLines(draw(harness({ canvas: { scales: { textSize } } }))));
    expect(plotBottom(18)).toBeLessThan(plotBottom(10));
  });

  it('a_margin_with_few_candles_and_a_flat_series_still_draws', () => {
    const finite = (drawn: Drawn) =>
      drawn.segments.every((segment) => [...segment.from, ...segment.to].every(Number.isFinite)) &&
      drawn.texts.every((text) => Number.isFinite(text.x) && Number.isFinite(text.y));
    for (const count of [0, 1, 2, 5]) {
      expect(finite(draw(harness({ candles: series(count) }))), `${count} candles`).toBe(true);
    }
    const flat = new Float64Array(50 * BAR_STRIDE);
    for (let index = 0; index < 50; index += 1) {
      flat.set([index * HOUR, (index + 1) * HOUR - 1, 5, 5, 5, 5, 1], index * BAR_STRIDE);
    }
    expect(finite(draw(harness({ candles: flat })))).toBe(true);
  });
});

describe('the time axis', () => {
  it('no_time_label_reaches_over_the_plots_right_edge_into_the_corner_button', () => {
    for (const rightOffset of [0, 0.4, 17.5, -3]) {
      const engine = harness();
      engine.moveViewport(
        { ...engine.viewport, horizontal: { visible: 120, rightOffset } },
        'user',
      );
      const frame = engine.frame();
      const right = frame.plot.x + frame.plot.width;
      const labels = draw(engine).texts.filter((text) => text.y > frame.timeAxis.y);
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) {
        const half = fixedAdvanceMetrics(label.text, frame.theme.timeFont).width / 2;
        expect(label.x + half, `${label.text} at offset ${rightOffset}`).toBeLessThanOrEqual(right);
        expect(label.x - half).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('a label reads the month, day, hours and minutes of its bar', () => {
    const texts = draw(harness()).texts.filter((text) => text.text.includes(':'));
    expect(texts.every((text) => /^\d\d-\d\d \d\d:\d\d$/.test(text.text))).toBe(true);
  });
});

describe('the watermark', () => {
  const watermarks = (drawn: Drawn) => drawn.texts.filter((text) => text.text.includes('BTC'));

  it('the_watermark_follows_its_mode_and_the_replay', () => {
    // v1 has no replay: the rows with a replay running have nothing to run here.
    for (const [mode, shown] of [
      ['hidden', false],
      ['symbol', true],
      ['replay', false],
    ] as const) {
      const drawn = draw(harness({ canvas: { watermark: { mode, color: 0xffffff28 } } }));
      expect(watermarks(drawn).length > 0, mode).toBe(shown);
    }
  });

  it('the_watermark_names_the_market_timeframe_and_source_and_sits_behind_the_candles', () => {
    const engine = harness({ canvas: { watermark: { mode: 'symbol' } } });
    const candle: Layer = {
      id: 'series-stub',
      canvas: LAYERS.series.canvas,
      order: LAYERS.series.order,
      reads: ['bars'],
      paint(ctx) {
        ctx.fillStyle = '#30d158';
        ctx.fillRect(10, 10, 4, 20);
      },
    };
    engine.addLayer(candle);
    const list = paintAll(engine).scene.displayList();
    const drawn = gather(list);
    expect(watermarks(drawn)).toHaveLength(1);
    expect(
      drawn.texts.some((text) => text.text.includes('1h') && text.text.includes('Binance')),
    ).toBe(true);
    // It is painted before the first candle, i.e. behind the series.
    const watermarkAt = list.findIndex(
      (op) => op.op === 'fillText' && String(op.args[0]).includes('BTC'),
    );
    const candleAt = list.findIndex((op) => op.op === 'fillRect' && op.args[2] === 4);
    expect(watermarkAt).toBeGreaterThanOrEqual(0);
    expect(watermarkAt).toBeLessThan(candleAt);
  });

  it('a title too large for a small plot shrinks, and one that would be illegible is left out', () => {
    expect(watermarkSize(1000, 1000, 400, 80)).toBe(72);
    expect(watermarkSize(400, 1000, 400, 80)).toBeCloseTo(72 * 0.7);
    expect(watermarkSize(100, 100, 400, 80)).toBeNull();
    expect(watermarkSize(Number.NaN, 100, 400, 80)).toBeNull();
  });
});

describe('script panes', () => {
  it('panes_get_their_separators_and_the_canvas_grid', () => {
    const engine = harness({ panes: true });
    const drawn = draw(engine);
    const separators = drawn.segments.filter(
      (segment) =>
        segment.from[1] === segment.to[1] &&
        segment.to[0] - segment.from[0] > 400 &&
        segment.color === PALETTE.grid,
    );
    expect(separators.length, 'one above each pane plus the main grid').toBeGreaterThanOrEqual(2);
    const tops = (each: Drawn) =>
      each.segments.filter(
        (segment) =>
          segment.from[1] === segment.to[1] &&
          segment.to[0] - segment.from[0] > 400 &&
          segment.from[1] > SIZE.cssHeight * 0.65,
      ).length;
    engine.setCanvas({ paneSeparator: { visible: false } });
    const without = draw(engine);
    expect(tops(without)).toBeLessThan(tops(drawn));
    // Each pane's labels are its own scale's, in the axis column, at automatic places; a tick at
    // nothing reads 0.
    const labels = axisTexts(drawn);
    expect(labels).toEqual(
      expect.arrayContaining(['37.50', '50.00', '62.50', '-2.50', '0', '2.50']),
    );
  });

  it('a collapsed pane is its title strip, and the pane title shows while its buttons are wanted', () => {
    const engine = harness({ panes: true, canvas: { buttons: { pane: 'never' } } });
    expect(draw(engine).texts.some((text) => text.text === 'RSI')).toBe(false);
    engine.setPine('rsi', paneOutput, {
      name: 'RSI',
      visible: true,
      visualOrder: 'script',
      paneCollapsed: true,
      order: 0,
    });
    const frame = engine.frame();
    expect(frame.panes[0]?.rect.height).toBe(24);
    expect(frame.panes[0]?.scale).toBeNull();
    const title = draw(engine).texts.find((text) => text.text === 'RSI');
    expect(title).toMatchObject({
      x: 8,
      y: (frame.panes[0]?.rect.y ?? 0) + 6,
      align: 'left',
      baseline: 'top',
    });
  });
});

describe('display-list snapshots', () => {
  for (const dpr of [1, 2]) {
    it(`the countdown under the last-price tag, at a pixel ratio of ${dpr}`, () => {
      const monday = Date.parse('2026-11-23T00:00:00Z');
      const fiveMinutes = 300_000;
      // The series' prices, five minutes apart, the newest opening on Monday at midnight.
      const bars = series(300);
      for (let index = 0; index < 300; index += 1) {
        const open = monday - (299 - index) * fiveMinutes;
        bars[index * BAR_STRIDE + BAR_OFFSET.openTime] = open;
        bars[index * BAR_STRIDE + BAR_OFFSET.closeTime] = open + fiveMinutes - 1;
      }
      const engine = testEngine({ size: { ...SIZE, dpr }, wallClock: () => monday + 75_000 });
      attachSeries(engine);
      engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '5m' });
      engine.setBars(bars);
      engine.setBarCountdown(true);
      const list = paintAll(engine).scene.displayList();
      expect(displayListText(normalizeDisplayList(list, { decimals: 2 }))).toMatchSnapshot();
    });
  }

  for (const mode of PRICE_SCALE_MODES) {
    for (const panes of [false, true]) {
      it(`the engine's layers in ${mode}${panes ? ', with two panes' : ''}`, () => {
        const list = paintAll(harness({ mode, panes })).scene.displayList();
        expect(displayListText(normalizeDisplayList(list, { decimals: 2 }))).toMatchSnapshot();
      });
    }
  }
});
