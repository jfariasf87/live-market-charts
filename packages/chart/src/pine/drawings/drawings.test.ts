// What a script's drawing objects and tooltips do on a whole chart, through `testEngine` with
// `attachPineSeries`: where they paint in the per-script pass (DegenView's `paint_frame` and
// `draw_script_pane`), and how their tooltips show under the pointer.
import type {
  BoxOutput,
  Decoded,
  LabelOutput,
  LineOutput,
  PlotOutput,
  TableOutput,
} from '@md/protocol/pine';
import { DISPLAY } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import type { DecodedPineOutput, DisplayOp, FramePointer, PinePlacement } from '../../api/index.ts';
import type { ChartEngine } from '../../engine/engine.ts';
import { gather, paintAll, testEngine } from '../../engine/testing.ts';
import { attachSeries } from '../../series/index.ts';
import { attachPineSeries } from '../series/index.ts';
import {
  decodeNumberChannel,
  emptyPineOutput,
  toPineOutputView,
} from '../store-adapter/testing.ts';
import { candles, filledPaths, tipCell, tipLabel, tipTable } from './testing.ts';
import { TOOLTIP_DELAY } from './tooltip.ts';

type Script = readonly [id: string, output: DecodedPineOutput, placement?: Partial<PinePlacement>];

interface Chart {
  readonly engine: ChartEngine;
  /** The frame clock the tooltip reads, in milliseconds. */
  now: number;
}

/**
 * `scripts` in order on a chart of `bars` minute bars, 20 px a slot from x = 0, with the price
 * chart's scale fixed at 100..200 (`y = 200 - price` while the plot is 100 px tall).
 */
function chartWith(
  scripts: readonly Script[],
  options: { bars?: number; height?: number; series?: boolean } = {},
): Chart {
  const count = options.bars ?? 10;
  const chart: { engine: ChartEngine | null; now: number } = { engine: null, now: 0 };
  const engine = testEngine({
    size: { cssWidth: count * 20 + 200, cssHeight: options.height ?? 124, dpr: 1 },
    now: () => chart.now,
  });
  if (options.series === true) attachSeries(engine);
  attachPineSeries(engine);
  engine.setCanvas({ margins: { top: 0, bottom: 0, right: 0 } });
  engine.setBars(candles(count));
  engine.moveViewport(
    {
      horizontal: { visible: count, rightOffset: 0 },
      vertical: { zoom: 1, manual: { minimum: 100, maximum: 200 } },
    },
    'api',
  );
  scripts.forEach(([id, output, placement], order) => {
    engine.setPine(id, toPineOutputView(output), {
      name: id,
      visible: true,
      visualOrder: 'script',
      paneCollapsed: false,
      order,
      ...placement,
    });
  });
  engine.resize({
    cssWidth: count * 20 + engine.frame().priceAxis.width,
    cssHeight: options.height ?? 124,
    dpr: 1,
  });
  chart.engine = engine;
  return chart as Chart;
}

function boxAt(color: number, overrides: Partial<BoxOutput> = {}): Decoded<BoxOutput> {
  return {
    id: 1,
    left: 1,
    top: 150,
    right: 3,
    bottom: 120,
    borderColor: null,
    borderWidth: 0,
    backgroundColor: color,
    borderStyle: 'solid',
    extend: 'none',
    text: '',
    textColor: 0xffffffff,
    textSize: 'normal',
    textHorizontalAlign: 'center',
    textVerticalAlign: 'center',
    timeAnchored: false,
    forceOverlay: false,
    ...overrides,
  };
}

function lineAt(color: number, overrides: Partial<LineOutput> = {}): Decoded<LineOutput> {
  return {
    id: 1,
    x1: 0,
    y1: 130,
    x2: 5,
    y2: 140,
    color,
    width: 1,
    style: 'solid',
    extend: 'none',
    timeAnchored: false,
    forceOverlay: false,
    ...overrides,
  };
}

function labelAt(color: number, overrides: Partial<LabelOutput> = {}): Decoded<LabelOutput> {
  return { ...tipLabel(4, 160, 'L', null), color, ...overrides };
}

function plotOf(color: number, count: number): Decoded<PlotOutput> {
  return {
    id: 0,
    title: null,
    color,
    lineWidth: 1,
    style: 'line',
    display: DISPLAY.all,
    histBase: 0,
    forceOverlay: false,
    values: decodeNumberChannel(Array.from({ length: count }, () => 135)),
    colors: decodeNumberChannel(Array.from({ length: count }, () => color)),
  };
}

function tableAt(color: number, overrides: Partial<TableOutput> = {}): Decoded<TableOutput> {
  return {
    ...tipTable([tipCell(0, 'T', null), tipCell(1, 'U', null)]),
    ...overrides,
    backgroundColor: color,
  };
}

/** Where `color` is first set as a fill or stroke in `list`. */
function firstUse(list: readonly DisplayOp[], color: string): number {
  return list.findIndex(
    (op) =>
      op.op === 'set' &&
      (op.prop === 'fillStyle' || op.prop === 'strokeStyle') &&
      op.value === color,
  );
}

describe('Pine drawings in the per-script pass', () => {
  it('a script paints its drawings among its own visuals, all before the next script paints', () => {
    const a = emptyPineOutput({
      overlay: true,
      barCount: 10,
      boxes: [boxAt(0xaa0000ff)],
      plots: [plotOf(0x00aa00ff, 10)],
      lines: [lineAt(0x0000aaff)],
      labels: [labelAt(0xaa00aaff)],
    });
    const b = emptyPineOutput({ overlay: true, barCount: 10, boxes: [boxAt(0xbb0000ff)] });
    const list = paintAll(
      chartWith([
        ['a', a],
        ['b', b],
      ]).engine,
    ).scene.displayList();
    const order = ['#aa0000', '#00aa00', '#0000aa', '#aa00aa', '#bb0000'].map((color) =>
      firstUse(list, color),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    // Box, plot, line, label: DegenView's order within the script; then the second script.
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  it('a script behind the chart draws under the candles, and every table over all the visuals', () => {
    const behind = emptyPineOutput({
      overlay: true,
      barCount: 10,
      boxes: [boxAt(0xaa0000ff)],
      tables: [tableAt(0x112233ff)],
    });
    const front = emptyPineOutput({ overlay: true, barCount: 10, labels: [labelAt(0x00aa00ff)] });
    const chart = chartWith(
      [
        ['behind', behind, { visualOrder: 'behind' }],
        ['front', front],
      ],
      { series: true },
    );
    chart.engine.setStyle({ bullish: 0x11aa11ff, bearish: 0xaa1111ff });
    const list = paintAll(chart.engine).scene.displayList();
    const box = firstUse(list, '#aa0000');
    const candle = Math.min(
      ...['#11aa11', '#aa1111'].map((color) => firstUse(list, color)).filter((at) => at >= 0),
    );
    const label = firstUse(list, '#00aa00');
    const table = firstUse(list, '#112233');
    expect(box).toBeGreaterThanOrEqual(0);
    expect(candle).toBeGreaterThan(box);
    expect(label).toBeGreaterThan(candle);
    expect(table).toBeGreaterThan(label);
  });

  it('a table pins inside the plot, 8 px in from the corner it names', () => {
    const chart = chartWith([
      [
        't',
        emptyPineOutput({
          overlay: true,
          barCount: 10,
          tables: [tableAt(0x112233ff, { position: 'bottom_left' })],
        }),
      ],
    ]);
    const { plot } = chart.engine.frame();
    const rects = gather(paintAll(chart.engine).scene.displayList()).rects;
    const frame = rects.find((rect) => rect.fill === '#112233');
    expect(frame).toMatchObject({ x: plot.x + 8 });
    expect((frame?.y ?? 0) + (frame?.height ?? 0)).toBeCloseTo(plot.y + plot.height - 8, 9);
  });

  it('a pane script draws its drawings in its pane, its tables pinned inside the pane', () => {
    const pane = emptyPineOutput({
      overlay: false,
      barCount: 10,
      plots: [
        {
          ...plotOf(0x00aa00ff, 10),
          values: decodeNumberChannel(Array.from({ length: 10 }, (_, i) => i)),
        },
      ],
      lines: [lineAt(0x0000aaff, { x1: 2, y1: 2, x2: 6, y2: 6 })],
      labels: [labelAt(0xaa00aaff, { yloc: 'below_bar', x: 3, y: null })],
      tables: [tableAt(0x112233ff, { position: 'top_left' })],
    });
    const chart = chartWith([['osc', pane]], { height: 400 });
    const frame = chart.engine.frame();
    const paneFrame = frame.panes[0];
    expect(paneFrame?.scale).not.toBeNull();
    if (paneFrame?.scale === undefined || paneFrame.scale === null) return;
    const paneScale = paneFrame.scale;
    const list = paintAll(chart.engine).scene.displayList();
    const drawn = gather(list);
    const line = drawn.segments.find((segment) => segment.color === '#0000aa');
    expect(line?.from[1]).toBeCloseTo(frame.projection.y(2, 'osc'), 2);
    expect(line?.to[1]).toBeCloseTo(frame.projection.y(6, 'osc'), 2);
    expect(line?.from[1] ?? 0).toBeGreaterThan(paneFrame.rect.y);
    // `yloc.belowbar` in a pane hangs from the pane's bottom edge: the pointer's tip is 8 px up.
    const bubble = filledPaths(list).filter((path) => path.fill === '#aa00aa');
    expect(bubble[1]?.points[1]?.[1]).toBeCloseTo(paneScale.top + paneScale.height - 8, 2);
    const table = drawn.rects.find((rect) => rect.fill === '#112233');
    expect(table).toMatchObject({ x: frame.plot.x + 8 });
    expect(table?.y).toBeCloseTo(paneScale.top + 8, 2);
  });

  it('a drawing a pane script forces onto the chart draws on the chart, not in the pane', () => {
    const pane = emptyPineOutput({
      overlay: false,
      barCount: 10,
      plots: [plotOf(0x00aa00ff, 10)],
      lines: [lineAt(0x0000aaff, { forceOverlay: true })],
    });
    const chart = chartWith([['osc', pane]], { height: 400 });
    const frame = chart.engine.frame();
    const line = gather(paintAll(chart.engine).scene.displayList()).segments.filter(
      (segment) => segment.color === '#0000aa',
    );
    expect(line).toHaveLength(1);
    expect(line[0]?.from[1]).toBeCloseTo(frame.projection.y(130), 2);
    expect(line[0]?.from[1] ?? Number.POSITIVE_INFINITY).toBeLessThan(
      frame.plot.y + frame.plot.height,
    );
  });

  it('scrolled back, a drawing stays on its own bar', () => {
    const output = emptyPineOutput({
      overlay: true,
      barCount: 30,
      lines: [lineAt(0x0000aaff, { x1: 18, x2: 20 })],
    });
    const chart = chartWith([['s', output]], { bars: 30 });
    chart.engine.moveViewport(
      {
        horizontal: { visible: 10, rightOffset: 5 },
        vertical: { zoom: 1, manual: { minimum: 100, maximum: 200 } },
      },
      'api',
    );
    const frame = chart.engine.frame();
    // Five bars lie after the ones in view.
    expect(frame.window.end).toBe(25);
    const line = gather(paintAll(chart.engine).scene.displayList()).segments.find(
      (segment) => segment.color === '#0000aa',
    );
    expect(line?.from[0]).toBeCloseTo(frame.projection.x(18), 2);
    expect(line?.to[0]).toBeCloseTo(frame.projection.x(20), 2);
  });
});

describe('Pine tooltips on the chart', () => {
  /** A script with a tooltip label at bar 4 and a table cell with one at the top right. */
  function tipChart(): Chart {
    return chartWith([
      [
        'tips',
        emptyPineOutput({
          overlay: true,
          barCount: 10,
          labels: [
            tipLabel(4, 160, 'L', 'label tip'),
            tipLabel(7, 160, 'M', 'other tip'),
            { ...tipLabel(1, 120, 'N', 'low tip'), style: 'label_center' },
          ],
          tables: [tipTable([tipCell(0, 'x', null), tipCell(1, 'y', 'cell tip')])],
        }),
      ],
    ]);
  }

  const over = (x: number, y: number, extra: Partial<FramePointer> = {}): FramePointer => ({
    x,
    y,
    coarse: false,
    region: 'plot',
    holding: false,
    ...extra,
  });

  /** The tooltip texts the overlay canvas shows at the chart's clock. */
  function shown(chart: Chart): string[] {
    return gather(paintAll(chart.engine).overlay.displayList()).texts.map((text) => text.text);
  }

  // Label 'L' at bar 4 (x 90), price 160 (y 40): a bubble above its anchor, its body 13..35.
  const ON_LABEL = { x: 90, y: 30 };
  const ON_OTHER = { x: 150, y: 30 };

  it("a label's tooltip shows once the pointer has rested on it half a second", () => {
    const chart = tipChart();
    chart.engine.setPointer(over(ON_LABEL.x, ON_LABEL.y));
    expect(shown(chart)).toEqual([]);
    // Waiting, it asks for the next frames.
    expect(chart.engine.needsFrame()).toBe(true);
    chart.now = TOOLTIP_DELAY - 1;
    expect(shown(chart)).toEqual([]);
    chart.now = TOOLTIP_DELAY;
    expect(shown(chart)).toEqual(['label tip']);
    expect(chart.engine.needsFrame()).toBe(false);
  });

  it('a move restarts the wait; once one shows, another shows at once and off every target none', () => {
    const chart = tipChart();
    chart.engine.setPointer(over(ON_LABEL.x, ON_LABEL.y));
    chart.now = 400;
    chart.engine.setPointer(over(ON_LABEL.x + 1, ON_LABEL.y));
    expect(shown(chart)).toEqual([]);
    chart.now = 899;
    expect(shown(chart)).toEqual([]);
    chart.now = 900;
    expect(shown(chart)).toEqual(['label tip']);
    chart.now = 901;
    chart.engine.setPointer(over(ON_OTHER.x, ON_OTHER.y));
    expect(shown(chart)).toEqual(['other tip']);
    chart.engine.setPointer(over(120, 90));
    expect(shown(chart)).toEqual([]);
    chart.engine.setPointer(over(ON_LABEL.x, ON_LABEL.y));
    expect(shown(chart)).toEqual([]);
  });

  it("a table cell's tooltip is hovered over a label under it, and the box sits beside the pointer", () => {
    const chart = tipChart();
    const { plot } = chart.engine.frame();
    // The table's right cell ends 8 px in from the plot's right edge, 8 px down.
    const x = plot.x + plot.width - 10;
    chart.engine.setPointer(over(x, 12));
    expect(shown(chart)).toEqual([]);
    chart.now = TOOLTIP_DELAY;
    const overlay = paintAll(chart.engine).overlay.displayList();
    expect(gather(overlay).texts.map((text) => text.text)).toEqual(['cell tip']);
    // No room right of the pointer: the box goes to its left, 16 px off, and below it.
    const box = gather(overlay).rects[0];
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeCloseTo(x - 16, 6);
    expect(box?.y).toBe(12 + 16);
  });

  it('a finger holding the values shows the tooltip at once, above it; a held mouse shows none', () => {
    const chart = tipChart();
    chart.engine.setPointer(over(ON_LABEL.x, ON_LABEL.y + 60, { holding: true }));
    chart.now = TOOLTIP_DELAY;
    expect(shown(chart)).toEqual([]);
    // The label's anchor, under a finger.
    chart.engine.setPointer(over(ON_LABEL.x, 38, { coarse: true, holding: true }));
    const overlay = paintAll(chart.engine).overlay.displayList();
    expect(gather(overlay).texts.map((text) => text.text)).toEqual(['label tip']);
    const box = gather(overlay).rects[0];
    // Too little room above, so it goes below the finger.
    expect(box?.y).toBe(38 + 16);
    chart.engine.setPointer(over(ON_LABEL.x, ON_LABEL.y, { holding: true }));
    expect(shown(chart)).toEqual([]);
    // With room above the finger the box goes there: 24 px tall, 16 px off.
    chart.engine.setPointer(over(30, 80, { coarse: true, holding: true }));
    const above = paintAll(chart.engine).overlay.displayList();
    expect(gather(above).texts.map((text) => text.text)).toEqual(['low tip']);
    expect(gather(above).rects[0]?.y).toBe(80 - 16 - 24);
  });

  it('over a button the chart drew, or off the plot, no tooltip shows', () => {
    const chart = tipChart();
    chart.engine.hits.set('buttons', 1600, [
      { id: 'zoom', rect: { x: 80, y: 20, width: 20, height: 20 }, value: null },
    ]);
    chart.engine.setPointer(over(ON_LABEL.x, ON_LABEL.y));
    expect(shown(chart)).toEqual([]);
    chart.now = TOOLTIP_DELAY;
    expect(shown(chart)).toEqual([]);
    // The button gone, the label's tooltip shows: the pointer has rested long enough.
    chart.engine.hits.clear('buttons');
    expect(shown(chart)).toEqual(['label tip']);
    chart.engine.setPointer(over(ON_LABEL.x, ON_LABEL.y, { region: 'price_axis' }));
    expect(shown(chart)).toEqual([]);
  });

  it("a pane script's tooltip shows over its pane", () => {
    const pane = emptyPineOutput({
      overlay: false,
      barCount: 10,
      plots: [plotOf(0x00aa00ff, 10)],
      labels: [{ ...tipLabel(4, 135, 'P', 'pane tip'), style: 'label_center' }],
    });
    const chart = chartWith([['osc', pane]], { height: 400 });
    const frame = chart.engine.frame();
    const y = frame.projection.y(135, 'osc');
    chart.engine.setPointer(over(90, y, { region: 'pane', pane: 'osc' }));
    expect(shown(chart)).toEqual([]);
    chart.now = TOOLTIP_DELAY;
    expect(shown(chart)).toEqual(['pane tip']);
    chart.engine.setPointer(over(90, y, { region: 'pane', pane: 'other' }));
    expect(shown(chart)).toEqual([]);
  });

  it('a long tooltip wraps at 320 px between words, each line it wrote on a row of its own', () => {
    const words = Array.from({ length: 12 }, (_, index) => `word${index}`).join(' ');
    const chart = chartWith([
      [
        'long',
        emptyPineOutput({
          overlay: true,
          barCount: 10,
          labels: [tipLabel(4, 160, 'L', `${words}\nlast line`)],
        }),
      ],
    ]);
    chart.engine.setPointer(over(ON_LABEL.x, ON_LABEL.y));
    expect(shown(chart)).toEqual([]);
    chart.now = TOOLTIP_DELAY;
    const drawn = gather(paintAll(chart.engine).overlay.displayList());
    // 7.2 px a character at 12 px: 'word0 … word6' is 41 characters (295.2 px) and fits, one
    // word more is 47 (338.4 px) and does not.
    expect(drawn.texts.map((text) => text.text)).toEqual([
      'word0 word1 word2 word3 word4 word5 word6',
      'word7 word8 word9 word10 word11',
      'last line',
    ]);
    expect(drawn.texts.map((text) => text.y - (drawn.texts[0]?.y ?? 0))).toEqual([
      0,
      expect.closeTo(12, 6),
      expect.closeTo(24, 6),
    ]);
    const box = drawn.rects[0];
    // Kept inside the chart.
    expect((box?.x ?? 0) >= 0 && (box?.y ?? 0) >= 0).toBe(true);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(124);
  });
});
