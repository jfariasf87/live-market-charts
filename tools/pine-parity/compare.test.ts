import type {
  DecodedOutputSnapshot,
  DecodedPlotOutput,
  DecodedStrategyReport,
} from '@md/pine-bridge/decode';
import type {
  LabelOutput,
  LinefillOutput,
  LineOutput,
  OpenTrade,
  PineAlertEvent,
  TableOutput,
  Trade,
} from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import {
  compareAlerts,
  compareDrawings,
  compareRecords,
  compareSeries,
  compareStrategy,
  type EngineRecord,
  type Finding,
  isColorName,
  numbersAgree,
  STEPS,
  type StepName,
  type StepRecord,
  toleranceOf,
} from './compare.ts';

const BLUE = 0x2196f3ff;

function snapshot(parts: Partial<DecodedOutputSnapshot> = {}): DecodedOutputSnapshot {
  return {
    overlay: true,
    barCount: 3,
    behindChart: false,
    plots: [],
    hlines: [],
    markers: [],
    arrows: [],
    backgrounds: [],
    barColors: [],
    fills: [],
    candles: [],
    lines: [],
    labels: [],
    boxes: [],
    linefills: [],
    polylines: [],
    tables: [],
    strategy: null,
    ...parts,
  };
}

function plot(
  id: number,
  title: string | null,
  values: readonly number[],
  parts: Partial<DecodedPlotOutput> = {},
): DecodedPlotOutput {
  return {
    id,
    title,
    color: BLUE,
    lineWidth: 1,
    style: 'line',
    display: 15,
    histBase: 0,
    forceOverlay: false,
    values: Float64Array.from(values),
    colors: new Float64Array(values.length).fill(BLUE),
    ...parts,
  };
}

function label(id: number, parts: Partial<LabelOutput> = {}): LabelOutput {
  return {
    id,
    x: 10,
    y: 100,
    text: 'hi',
    color: BLUE,
    textColor: 0xffffffff,
    style: 'label_down',
    size: 'normal',
    tooltip: null,
    textAlign: 'center',
    yloc: 'price',
    timeAnchored: false,
    forceOverlay: false,
    ...parts,
  };
}

function line(id: number, parts: Partial<LineOutput> = {}): LineOutput {
  return {
    id,
    x1: 1,
    y1: 100,
    x2: 5,
    y2: 110,
    color: BLUE,
    width: 1,
    style: 'solid',
    extend: 'none',
    timeAnchored: false,
    forceOverlay: false,
    ...parts,
  };
}

function table(id: number, width: number): TableOutput {
  return {
    id,
    position: 'top_right',
    columns: 1,
    rows: 1,
    backgroundColor: null,
    borderColor: null,
    borderWidth: 0,
    frameColor: null,
    frameWidth: 0,
    cells: [
      {
        column: 0,
        row: 0,
        text: 'x',
        textColor: 0xffffffff,
        backgroundColor: null,
        textSize: 'normal',
        columnSpan: 1,
        rowSpan: 1,
        textHorizontalAlign: 'center',
        textVerticalAlign: 'center',
        width,
        height: 0,
        tooltip: null,
      },
    ],
    forceOverlay: false,
  };
}

function alert(id: number, parts: Partial<PineAlertEvent> = {}): PineAlertEvent {
  return {
    id,
    site: id,
    bar: 150,
    time: 1_700_540_000_000,
    message: 'Close is 108.99',
    frequency: 'all',
    isRealtime: true,
    isConfirmed: false,
    ...parts,
  };
}

function trade(parts: Partial<Trade> = {}): Trade {
  return {
    id: 1,
    entryId: 'L',
    entryComment: '',
    exitComment: '',
    exitId: 'X',
    isLong: true,
    quantity: 1,
    entryBar: 10,
    entryTime: 0,
    entryPrice: 100,
    exitBar: 20,
    exitTime: 0,
    exitPrice: 110,
    commission: 0,
    profit: 10,
    maxRunup: 12,
    maxDrawdown: 3,
    ...parts,
  };
}

function openTrade(parts: Partial<OpenTrade> = {}): OpenTrade {
  return {
    entryId: 'L',
    entryComment: '',
    isLong: true,
    quantity: 1,
    entryBar: 30,
    entryTime: 0,
    entryPrice: 105,
    entryCommission: 0,
    highestPrice: 110,
    lowestPrice: 100,
    ...parts,
  };
}

function report(parts: Partial<DecodedStrategyReport> = {}): DecodedStrategyReport {
  return {
    settings: {
      initialCapital: 1000,
      quantityType: 'fixed',
      quantityValue: 1,
      commissionType: 'percent',
      commissionValue: 0,
      slippage: 0,
      pyramiding: 1,
      currency: null,
      processOrdersOnClose: false,
      calcOnEveryTick: false,
    },
    trades: [trade()],
    openTrades: [openTrade()],
    equity: Float64Array.from([1000, 1010]),
    openProfit: 0,
    chart: 'standard',
    ...parts,
  };
}

const HISTORY: StepName = 'history';

describe('the tolerance', () => {
  it('allows max(1e-9 × |b|, 1e-8)', () => {
    expect(toleranceOf(0)).toBe(1e-8);
    expect(toleranceOf(-1e6)).toBe(1e-3);
  });

  it('takes a gap of exactly 1e-8 near zero, and not more', () => {
    expect(numbersAgree(1e-8, 0)).toBe(true);
    expect(numbersAgree(-1e-8, 0)).toBe(true);
    expect(numbersAgree(1.5e-8, 0)).toBe(false);
  });

  it('is relative to |b| above 10, absolute below', () => {
    // At 100 the relative part, 1e-7, is the larger: 5e-8 is in, 2e-7 out.
    expect(numbersAgree(100 + 5e-8, 100)).toBe(true);
    expect(numbersAgree(100 + 2e-7, 100)).toBe(false);
    expect(numbersAgree(-100 - 5e-8, -100)).toBe(true);
    // At 1 the absolute floor, 1e-8, is the larger: 5e-9 is in, 2e-8 out.
    expect(numbersAgree(1 + 5e-9, 1)).toBe(true);
    expect(numbersAgree(1 + 2e-8, 1)).toBe(false);
  });

  it('is relative to b, not to a', () => {
    // 1e-5 is within 1e-9 × 1e5 but not within 1e-9 × 1.
    expect(numbersAgree(1, 1 + 1e-5)).toBe(false);
    expect(numbersAgree(1e5 + 1e-5, 1e5)).toBe(true);
  });

  it('matches na only with na, and infinities only with themselves', () => {
    expect(numbersAgree(Number.NaN, Number.NaN)).toBe(true);
    expect(numbersAgree(Number.NaN, 1)).toBe(false);
    expect(numbersAgree(1, Number.NaN)).toBe(false);
    expect(numbersAgree(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(true);
    expect(numbersAgree(Number.POSITIVE_INFINITY, 1e308)).toBe(false);
  });

  it('names colours by their field or channel', () => {
    expect(isColorName('colors')).toBe(true);
    expect(isColorName('textColor')).toBe(true);
    expect(isColorName('cells[2].backgroundColor')).toBe(true);
    expect(isColorName('values')).toBe(false);
    expect(isColorName('colorful')).toBe(false);
  });
});

describe('compareSeries', () => {
  it('matches outputs by kind, title and order, never by id', () => {
    const a = snapshot({
      plots: [plot(0, 'Fast', [1, 2, 3]), plot(1, null, [4, 5, 6]), plot(2, null, [7, 8, 9])],
    });
    const b = snapshot({
      plots: [plot(4, null, [4, 5, 6]), plot(7, 'Fast', [1, 2, 3]), plot(9, null, [7, 8, 9])],
    });
    const result = compareSeries(a, b, HISTORY);
    expect(result.findings).toEqual([]);
    expect(result.keys).toHaveLength(3);
  });

  it('pairs untitled outputs in order, so a swap shows', () => {
    const a = snapshot({ plots: [plot(0, null, [1]), plot(1, null, [2])] });
    const b = snapshot({ plots: [plot(0, null, [2]), plot(1, null, [1])] });
    const findings = compareSeries(a, b, HISTORY).findings;
    expect(findings.map((f) => f.area === 'series' && f.output.ordinal)).toEqual([0, 1]);
  });

  it('lists outputs that only one side has', () => {
    const a = snapshot({ plots: [plot(0, 'Both', [1]), plot(1, 'Only A', [1])] });
    const b = snapshot({
      plots: [plot(5, 'Both', [1])],
      backgrounds: [{ id: 0, title: 'Only B', colors: Float64Array.from([BLUE]) }],
    });
    const result = compareSeries(a, b, HISTORY);
    expect(result.findings).toEqual([
      {
        area: 'series',
        output: { kind: 'plot', title: 'Only A', ordinal: 0 },
        problem: 'missing',
        missingOn: 'b',
        step: HISTORY,
        steps: [HISTORY],
      },
      {
        area: 'series',
        output: { kind: 'background', title: 'Only B', ordinal: 0 },
        problem: 'missing',
        missingOn: 'a',
        step: HISTORY,
        steps: [HISTORY],
      },
    ]);
    expect(result.keys).toHaveLength(3);
  });

  it('counts the bars outside the tolerance and keeps the furthest one', () => {
    const a = snapshot({ plots: [plot(0, 'P', [100, 100.5, 10, 7 + 5e-9, 1e6 + 1e-4])] });
    const b = snapshot({ plots: [plot(3, 'P', [100, 100, 10 + 1e-6, 7, 1e6])] });
    const [finding, ...rest] = compareSeries(a, b, HISTORY).findings;
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      problem: 'channel',
      channel: 'values',
      compared: 'tolerance',
      outside: 2,
      worst: { bar: 1, a: 100.5, b: 100, abs: 0.5, rel: 0.005 },
    });
  });

  it('picks the worst bar against the tolerance, not by the raw gap', () => {
    // 1e-3 at 1e7 is within 1e-2; 1e-6 at 1 is a hundred tolerances out.
    const a = snapshot({ plots: [plot(0, 'P', [1e7 + 0.5, 1 + 1e-6, 5 + 1e-7])] });
    const b = snapshot({ plots: [plot(0, 'P', [1e7, 1, 5])] });
    const [finding] = compareSeries(a, b, HISTORY).findings;
    expect(finding).toMatchObject({ outside: 3, worst: { bar: 1 } });
  });

  it('reports na against a number as outside, with no gap', () => {
    const a = snapshot({ plots: [plot(0, 'P', [1, Number.NaN, 3])] });
    const b = snapshot({ plots: [plot(0, 'P', [1, 2, 3.5])] });
    const [finding] = compareSeries(a, b, HISTORY).findings;
    expect(finding).toMatchObject({
      outside: 2,
      worst: { bar: 1, a: null, b: 2, abs: null, rel: null },
    });
  });

  it('gives no relative gap against a b of 0', () => {
    const a = snapshot({ plots: [plot(0, 'P', [1])] });
    const b = snapshot({ plots: [plot(0, 'P', [0])] });
    const [finding] = compareSeries(a, b, HISTORY).findings;
    expect(finding).toMatchObject({ worst: { abs: 1, rel: null } });
  });

  it('keeps the worst relative gap of bars within the tolerance', () => {
    const a = snapshot({ plots: [plot(0, 'P', [200 + 1e-7, 50, Number.NaN, 1e-9])] });
    const b = snapshot({ plots: [plot(0, 'P', [200, 50, Number.NaN, 0])] });
    const result = compareSeries(a, b, HISTORY);
    expect(result.findings).toEqual([]);
    expect(result.worstRel).toBeCloseTo(5e-10, 15);
  });

  it('compares colours exactly: one unit of alpha is a difference', () => {
    const a = snapshot({ plots: [plot(0, 'P', [1, 2])] });
    const b = snapshot({
      plots: [plot(0, 'P', [1, 2], { colors: Float64Array.from([BLUE, BLUE - 1]) })],
    });
    const [finding, ...rest] = compareSeries(a, b, HISTORY).findings;
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      channel: 'colors',
      compared: 'exact',
      outside: 1,
      worst: { bar: 1, a: BLUE, b: BLUE - 1, abs: null, rel: null },
    });
  });

  it('compares flags and text exactly', () => {
    const marker = (values: number[], texts: (string | null)[]) => ({
      id: 0,
      markerKind: 'character' as const,
      title: 'M',
      character: '•',
      color: BLUE,
      location: 'above_bar' as const,
      style: 'circle' as const,
      size: 'normal' as const,
      display: 15,
      forceOverlay: false,
      values: Uint8Array.from(values),
      prices: Float64Array.from([1, 2]),
      colors: Float64Array.from([BLUE, BLUE]),
      texts,
      textColors: Float64Array.from([BLUE, BLUE]),
    });
    const a = snapshot({ markers: [marker([1, 0], ['a', null])] });
    const b = snapshot({ markers: [marker([1, 1], ['a', 'b'])] });
    const findings = compareSeries(a, b, HISTORY).findings;
    expect(findings).toMatchObject([
      { channel: 'values', compared: 'exact', outside: 1, worst: { bar: 1, a: 0, b: 1 } },
      { channel: 'texts', compared: 'exact', outside: 1, worst: { bar: 1, a: null, b: 'b' } },
    ]);
  });

  it('reports a different number of bars, and compares the bars both have', () => {
    const a = snapshot({ plots: [plot(0, 'P', [1, 2, 3])] });
    const b = snapshot({ plots: [plot(0, 'P', [1, 2, 3, 4])] });
    expect(compareSeries(a, b, HISTORY).findings).toMatchObject([{ problem: 'bars', a: 3, b: 4 }]);
  });

  it('reports the first field that differs, without the id', () => {
    const a = snapshot({ plots: [plot(0, 'P', [1], { style: 'line', lineWidth: 2 })] });
    const b = snapshot({ plots: [plot(8, 'P', [1], { style: 'stepline', lineWidth: 3 })] });
    expect(compareSeries(a, b, HISTORY).findings).toMatchObject([
      { problem: 'field', field: 'lineWidth', a: 2, b: 3 },
    ]);
  });

  it('takes histBase within the tolerance and the colour exactly', () => {
    const near = compareSeries(
      snapshot({ plots: [plot(0, 'P', [1], { histBase: 5 + 1e-9 })] }),
      snapshot({ plots: [plot(0, 'P', [1], { histBase: 5 })] }),
      HISTORY,
    );
    expect(near.findings).toEqual([]);
    const far = compareSeries(
      snapshot({ plots: [plot(0, 'P', [1], { histBase: 5.1 })] }),
      snapshot({ plots: [plot(0, 'P', [1], { histBase: 5 })] }),
      HISTORY,
    );
    expect(far.findings).toMatchObject([{ problem: 'field', field: 'histBase' }]);
    const colour = compareSeries(
      snapshot({ plots: [plot(0, 'P', [1], { color: BLUE })] }),
      snapshot({ plots: [plot(0, 'P', [1], { color: BLUE + 1 })] }),
      HISTORY,
    );
    expect(colour.findings).toMatchObject([{ problem: 'field', field: 'color' }]);
  });

  it('follows a fill to its plots by key, not by id', () => {
    const fill = (id: number, plotA: number, plotB: number) => ({
      id,
      plotA,
      plotB,
      title: 'Band',
      colors: Float64Array.from([BLUE]),
      gradientTops: Float64Array.from([Number.NaN]),
      gradientBottoms: Float64Array.from([Number.NaN]),
      gradientTopColors: Float64Array.from([Number.NaN]),
      gradientBottomColors: Float64Array.from([Number.NaN]),
    });
    const plots = (first: number, second: number) => [
      plot(first, 'Upper', [2]),
      plot(second, 'Lower', [1]),
    ];
    const a = snapshot({ plots: plots(0, 1), fills: [fill(2, 0, 1)] });
    const same = snapshot({ plots: plots(5, 6), fills: [fill(0, 5, 6)] });
    expect(compareSeries(a, same, HISTORY).findings).toEqual([]);
    const swapped = snapshot({ plots: plots(5, 6), fills: [fill(0, 6, 5)] });
    expect(compareSeries(a, swapped, HISTORY).findings).toMatchObject([
      { problem: 'field', field: 'plotA', a: '["plot","Upper",0]', b: '["plot","Lower",0]' },
    ]);
  });
});

describe('compareDrawings', () => {
  it('finds nothing when only the ids differ', () => {
    const a = snapshot({ labels: [label(0), label(1, { x: 20 })], lines: [line(3)] });
    const b = snapshot({ labels: [label(10), label(12, { x: 20 })], lines: [line(0)] });
    expect(compareDrawings(a, b, HISTORY)).toEqual([]);
  });

  it('reports the count of a kind on each side', () => {
    const a = snapshot({ labels: [label(0), label(1)] });
    const b = snapshot({ labels: [label(0)] });
    expect(compareDrawings(a, b, HISTORY)).toEqual([
      {
        area: 'drawing',
        kind: 'label',
        problem: 'count',
        a: 2,
        b: 1,
        step: HISTORY,
        steps: [HISTORY],
      },
    ]);
  });

  it('matches objects in order and reports the first differing field of each pair', () => {
    const a = snapshot({
      labels: [
        label(0, { text: 'a' }),
        label(1, { text: 'b', color: 1 }),
        label(2, { size: 'small' }),
      ],
    });
    const b = snapshot({
      labels: [
        label(0, { text: 'A' }),
        label(1, { text: 'B', color: 2 }),
        label(2, { size: { points: 9 } }),
      ],
    });
    expect(compareDrawings(a, b, HISTORY)).toEqual([
      {
        area: 'drawing',
        kind: 'label',
        problem: 'field',
        field: 'text',
        pairs: 2,
        index: 0,
        a: 'a',
        b: 'A',
        timeAnchored: false,
        step: HISTORY,
        steps: [HISTORY],
      },
      {
        area: 'drawing',
        kind: 'label',
        problem: 'field',
        field: 'size',
        pairs: 1,
        index: 2,
        a: 'small',
        b: { points: 9 },
        timeAnchored: false,
        step: HISTORY,
        steps: [HISTORY],
      },
    ]);
  });

  it('takes positions within the tolerance, on both sides of it', () => {
    const near = compareDrawings(
      snapshot({ lines: [line(0, { y1: 100 + 5e-8 })] }),
      snapshot({ lines: [line(0, { y1: 100 })] }),
      HISTORY,
    );
    expect(near).toEqual([]);
    const far = compareDrawings(
      snapshot({ lines: [line(0, { y2: 110 + 2e-6 })] }),
      snapshot({ lines: [line(0, { y2: 110 })] }),
      HISTORY,
    );
    expect(far).toMatchObject([{ field: 'y2', a: 110 + 2e-6, b: 110 }]);
  });

  it('compares numbers that are not positions exactly', () => {
    const found = compareDrawings(
      snapshot({ tables: [table(0, 50 + 1e-12)] }),
      snapshot({ tables: [table(0, 50)] }),
      HISTORY,
    );
    expect(found).toMatchObject([{ kind: 'table', field: 'cells[0].width' }]);
  });

  it('reports a list of a different length inside an object', () => {
    const polyline = (points: { index: number; price: number }[]) => ({
      id: 0,
      points,
      closed: false,
      lineColor: BLUE,
      fillColor: null,
      style: 'solid' as const,
      width: 1,
      curved: false,
      forceOverlay: false,
    });
    const a = snapshot({
      polylines: [
        polyline([
          { index: 1, price: 2 },
          { index: 2, price: 3 + 1e-9 },
        ]),
      ],
    });
    const b = snapshot({
      polylines: [
        polyline([
          { index: 1, price: 2 },
          { index: 2, price: 3 },
          { index: 3, price: 4 },
        ]),
      ],
    });
    expect(compareDrawings(a, b, HISTORY)).toMatchObject([
      { kind: 'polyline', field: 'points.length', a: 2, b: 3 },
    ]);
  });

  it('follows a linefill to its lines by their place, not by id', () => {
    const fill = (id: number, line1: number, line2: number): LinefillOutput => ({
      id,
      line1,
      line2,
      color: BLUE,
    });
    const a = snapshot({ lines: [line(0), line(1, { y1: 90 })], linefills: [fill(0, 0, 1)] });
    const same = snapshot({ lines: [line(4), line(9, { y1: 90 })], linefills: [fill(3, 4, 9)] });
    expect(compareDrawings(a, same, HISTORY)).toEqual([]);
    const swapped = snapshot({ lines: [line(4), line(9, { y1: 90 })], linefills: [fill(3, 9, 4)] });
    expect(compareDrawings(a, swapped, HISTORY)).toMatchObject([
      { kind: 'linefill', field: 'line1', a: 0, b: 1 },
    ]);
  });

  it('says when a differing object is time-anchored', () => {
    const found = compareDrawings(
      snapshot({ labels: [label(0, { x: 3 })] }),
      snapshot({ labels: [label(0, { x: 4, timeAnchored: true })] }),
      HISTORY,
    );
    expect(found).toMatchObject([{ field: 'x', timeAnchored: true }]);
  });
});

describe('compareAlerts', () => {
  it('ignores ids and sites', () => {
    expect(
      compareAlerts([alert(0), alert(1)], [alert(7, { site: 3 }), alert(8, { site: 0 })], 'tick 1'),
    ).toEqual([]);
  });

  it('matches events in order by bar, message, frequency and isConfirmed', () => {
    const a = [alert(0), alert(1), alert(2), alert(3)];
    const b = [
      alert(0, { bar: 151, message: 'other' }),
      alert(1, { message: 'other' }),
      alert(2, { frequency: 'once_per_bar' }),
      alert(3, { isConfirmed: true }),
    ];
    expect(compareAlerts(a, b, 'close')).toMatchObject([
      { problem: 'field', field: 'bar', pairs: 1, index: 0, a: 150, b: 151 },
      { problem: 'field', field: 'message', pairs: 1, index: 1, a: 'Close is 108.99', b: 'other' },
      { problem: 'field', field: 'frequency', pairs: 1, index: 2, a: 'all', b: 'once_per_bar' },
      { problem: 'field', field: 'isConfirmed', pairs: 1, index: 3, a: false, b: true },
    ]);
  });

  it('reports a different count, then the pairs it can match', () => {
    const found = compareAlerts([alert(0)], [alert(0, { message: 'x' }), alert(1)], 'tick 2');
    expect(found).toEqual([
      { area: 'alert', problem: 'count', a: 1, b: 2, step: 'tick 2', steps: ['tick 2'] },
      {
        area: 'alert',
        problem: 'field',
        field: 'message',
        pairs: 1,
        index: 0,
        a: 'Close is 108.99',
        b: 'x',
        step: 'tick 2',
        steps: ['tick 2'],
      },
    ]);
  });
});

describe('compareStrategy', () => {
  it('finds nothing between equal reports, whatever their equity', () => {
    const a = snapshot({ strategy: report() });
    const b = snapshot({ strategy: report({ equity: Float64Array.from([1]), openProfit: 99 }) });
    expect(compareStrategy(a, b, HISTORY)).toEqual([]);
    expect(compareStrategy(snapshot(), snapshot(), HISTORY)).toEqual([]);
  });

  it('reports a report on one side only', () => {
    expect(compareStrategy(snapshot(), snapshot({ strategy: report() }), HISTORY)).toEqual([
      { area: 'strategy', problem: 'report', a: false, b: true, step: HISTORY, steps: [HISTORY] },
    ]);
  });

  it('compares the trade count, the bars exactly and prices and profit within the tolerance', () => {
    const a = snapshot({
      strategy: report({
        trades: [trade(), trade(), trade(), trade({ profit: 10 + 5e-9 }), trade()],
      }),
    });
    const b = snapshot({
      strategy: report({
        trades: [
          trade({ entryBar: 11 }),
          trade({ exitBar: 21 }),
          trade({ entryPrice: 100.01, exitPrice: 120 }),
          trade(),
          trade({ profit: 10.5, quantity: 2, maxRunup: 1 }),
          trade(),
        ],
      }),
    });
    expect(compareStrategy(a, b, HISTORY)).toMatchObject([
      { problem: 'count', list: 'trades', a: 5, b: 6 },
      { problem: 'field', list: 'trades', field: 'entryBar', pairs: 1, index: 0, a: 10, b: 11 },
      { problem: 'field', list: 'trades', field: 'exitBar', pairs: 1, index: 1, a: 20, b: 21 },
      {
        problem: 'field',
        list: 'trades',
        field: 'entryPrice',
        pairs: 1,
        index: 2,
        a: 100,
        b: 100.01,
      },
      { problem: 'field', list: 'trades', field: 'profit', pairs: 1, index: 4, a: 10, b: 10.5 },
    ]);
  });

  it('compares the exit price of trades', () => {
    const a = snapshot({ strategy: report({ trades: [trade()] }) });
    const b = snapshot({ strategy: report({ trades: [trade({ exitPrice: 110.5 })] }) });
    expect(compareStrategy(a, b, HISTORY)).toMatchObject([{ field: 'exitPrice' }]);
  });

  it('compares open trades by entry bar and entry price', () => {
    const a = snapshot({
      strategy: report({ openTrades: [openTrade(), openTrade(), openTrade()] }),
    });
    const b = snapshot({
      strategy: report({
        openTrades: [
          openTrade({ entryBar: 31 }),
          openTrade({ entryPrice: 105 + 5e-8, highestPrice: 1 }),
          openTrade({ entryPrice: 106 }),
        ],
      }),
    });
    expect(compareStrategy(a, b, HISTORY)).toMatchObject([
      { problem: 'field', list: 'openTrades', field: 'entryBar', index: 0 },
      { problem: 'field', list: 'openTrades', field: 'entryPrice', index: 2, a: 105, b: 106 },
    ]);
    const fewer = snapshot({ strategy: report({ openTrades: [] }) });
    expect(compareStrategy(a, fewer, HISTORY)).toMatchObject([
      { problem: 'count', list: 'openTrades', a: 3, b: 0 },
    ]);
  });
});

function step(
  name: StepName,
  output: DecodedOutputSnapshot | null,
  parts: Partial<StepRecord> = {},
): StepRecord {
  return {
    step: name,
    result: { kind: 'output', error: null, rebuilt: name === 'history', inSync: true },
    output,
    alerts: [],
    ...parts,
  };
}

function record(steps: StepRecord[], parts: Partial<EngineRecord> = {}): EngineRecord {
  return {
    compile: { kind: 'compiled', ok: true, codes: [] },
    outcome: { kind: 'ran' },
    steps,
    compileMs: 1,
    runMs: 2,
    ...parts,
  };
}

const everyStep = (output: (name: StepName) => DecodedOutputSnapshot): StepRecord[] =>
  STEPS.map((name) => step(name, output(name)));

describe('compareRecords', () => {
  it('finds nothing between equal records', () => {
    const output = () => snapshot({ plots: [plot(0, 'P', [1, 2])], labels: [label(0)] });
    const result = compareRecords(record(everyStep(output)), record(everyStep(output)));
    expect(result).toEqual({ findings: [], series: { outputs: 1, same: 1, worstRel: 0 } });
  });

  it('folds a finding seen at several steps into one, with the worst step and every step', () => {
    const a = record(everyStep(() => snapshot({ plots: [plot(0, 'P', [1, 2])] })));
    const b = record(
      everyStep((name) =>
        snapshot({
          plots: [plot(4, 'P', name === 'close' ? [1, 3] : name === 'tick 1' ? [1, 2.5] : [1, 2])],
        }),
      ),
    );
    const result = compareRecords(a, b);
    expect(result.findings).toMatchObject([
      {
        area: 'series',
        problem: 'channel',
        channel: 'values',
        worst: { bar: 1, a: 2, b: 3 },
        step: 'close',
        steps: ['tick 1', 'close'],
      },
    ]);
    expect(result.series).toEqual({ outputs: 1, same: 0, worstRel: 1 / 3 });
  });

  it('keeps the step with the most differing pairs for a drawing field', () => {
    const labels = (n: number) =>
      Array.from({ length: 3 }, (_, i) => label(i, { text: i < n ? 'x' : 'hi' }));
    const a = record([
      step('history', snapshot({ labels: labels(0) })),
      step('tick 1', snapshot({ labels: labels(0) })),
    ]);
    const b = record([
      step('history', snapshot({ labels: labels(1) })),
      step('tick 1', snapshot({ labels: labels(3) })),
    ]);
    expect(compareRecords(a, b).findings).toMatchObject([
      { kind: 'label', field: 'text', pairs: 3, step: 'tick 1', steps: ['history', 'tick 1'] },
    ]);
  });

  it('keeps the step with the largest count gap', () => {
    const a = record([
      step('history', snapshot({ labels: [label(0)] })),
      step('tick 1', snapshot({ labels: [label(0)] })),
    ]);
    const b = record([
      step('history', snapshot({ labels: [label(0), label(1)] })),
      step('tick 1', snapshot({ labels: [label(0), label(1), label(2)] })),
    ]);
    expect(compareRecords(a, b).findings).toMatchObject([
      { problem: 'count', a: 1, b: 3, step: 'tick 1', steps: ['history', 'tick 1'] },
    ]);
  });

  it('keeps the step with the most colour bars differing', () => {
    const colors = (n: number) => Float64Array.from([0, 1, 2], (i) => (i < n ? 1 : BLUE));
    const a = record([
      step('history', snapshot({ plots: [plot(0, 'P', [1, 1, 1])] })),
      step('tick 1', snapshot({ plots: [plot(0, 'P', [1, 1, 1])] })),
      step('tick 2', snapshot({ plots: [plot(0, 'P', [1, 1, 1])] })),
    ]);
    const b = record([
      step('history', snapshot({ plots: [plot(0, 'P', [1, 1, 1], { colors: colors(1) })] })),
      step('tick 1', snapshot({ plots: [plot(0, 'P', [1, 1, 1], { colors: colors(3) })] })),
      step('tick 2', snapshot({ plots: [plot(0, 'P', [1, 1, 1], { colors: colors(2) })] })),
    ]);
    expect(compareRecords(a, b).findings).toMatchObject([
      { channel: 'colors', outside: 3, step: 'tick 1', steps: ['history', 'tick 1', 'tick 2'] },
    ]);
  });

  it('keeps an na gap over any number gap', () => {
    const a = record([
      step('history', snapshot({ plots: [plot(0, 'P', [1])] })),
      step('tick 1', snapshot({ plots: [plot(0, 'P', [1])] })),
      step('tick 2', snapshot({ plots: [plot(0, 'P', [1])] })),
    ]);
    const b = record([
      step('history', snapshot({ plots: [plot(0, 'P', [5])] })),
      step('tick 1', snapshot({ plots: [plot(0, 'P', [Number.NaN])] })),
      step('tick 2', snapshot({ plots: [plot(0, 'P', [9])] })),
    ]);
    expect(compareRecords(a, b).findings).toMatchObject([{ worst: { b: null }, step: 'tick 1' }]);
  });

  it('folds an alert count seen at two steps', () => {
    const a = record([
      step('tick 1', snapshot(), { alerts: [alert(0)] }),
      step('tick 2', snapshot(), { alerts: [] }),
    ]);
    const b = record([
      step('tick 1', snapshot(), { alerts: [] }),
      step('tick 2', snapshot(), { alerts: [alert(1)] }),
    ]);
    expect(compareRecords(a, b).findings).toMatchObject([
      { area: 'alert', problem: 'count', a: 1, b: 0, step: 'tick 1', steps: ['tick 1', 'tick 2'] },
    ]);
  });

  it('keeps findings of another problem, kind, field, list or output apart', () => {
    const a = record([
      step(
        'tick 1',
        snapshot({
          plots: [plot(0, 'P', [1]), plot(1, 'Q', [1])],
          labels: [label(0)],
          lines: [line(0)],
          strategy: report(),
        }),
        { alerts: [alert(0)] },
      ),
      step(
        'tick 2',
        snapshot({
          plots: [plot(0, 'P', [1]), plot(1, 'Q', [1])],
          labels: [label(0)],
          lines: [line(0)],
          strategy: report(),
        }),
        { alerts: [alert(0)] },
      ),
    ]);
    const b = record([
      step(
        'tick 1',
        snapshot({
          plots: [plot(0, 'P', [2]), plot(1, 'Q', [1], { lineWidth: 4 })],
          labels: [label(0, { color: 1 })],
          lines: [line(0, { color: 1 })],
          strategy: report({ trades: [] }),
        }),
        { alerts: [] },
      ),
      step(
        'tick 2',
        snapshot({
          plots: [plot(0, 'P', [1], { lineWidth: 4 }), plot(1, 'Q', [2])],
          labels: [label(0), label(1)],
          lines: [line(0, { width: 3 })],
          strategy: report({ openTrades: [] }),
        }),
        { alerts: [alert(0, { message: 'other' })] },
      ),
    ]);
    const found = compareRecords(a, b).findings.map((f) => {
      switch (f.area) {
        case 'series':
          return `${f.output.title} ${f.problem === 'channel' ? f.channel : f.problem === 'field' ? f.field : f.problem}`;
        case 'drawing':
          return `${f.kind} ${f.problem === 'field' ? f.field : f.problem}`;
        case 'alert':
          return `alert ${f.problem === 'field' ? f.field : f.problem}`;
        case 'strategy':
          return `strategy ${f.problem === 'report' ? '' : f.list} ${f.problem}`;
        default:
          return f.area;
      }
    });
    expect(found).toEqual([
      'P values',
      'Q lineWidth',
      'line color',
      'label color',
      'strategy trades count',
      'alert count',
      'P lineWidth',
      'Q values',
      'line width',
      'label count',
      'strategy openTrades count',
      'alert message',
    ]);
  });

  it('reports a script that compiles on one side only', () => {
    const a = record([], { compile: { kind: 'compiled', ok: false, codes: ['PINE2001'] } });
    const b = record([], { compile: { kind: 'compiled', ok: true, codes: [] } });
    expect(compareRecords(a, b).findings).toEqual([
      { area: 'compile', problem: 'outcome', a: a.compile, b: b.compile, step: null, steps: [] },
    ]);
    const threw = record([], { compile: { kind: 'threw', message: 'boom' } });
    const failed = record([], { compile: { kind: 'compiled', ok: false, codes: ['PINE2001'] } });
    expect(compareRecords(threw, failed).findings).toMatchObject([
      { area: 'compile', problem: 'outcome' },
    ]);
    expect(compareRecords(threw, threw).findings).toEqual([]);
  });

  it('compares diagnostic codes in any order', () => {
    const codes = (list: string[]) =>
      record([], { compile: { kind: 'compiled', ok: true, codes: list } });
    expect(
      compareRecords(codes(['PINE7001', 'PINE7002']), codes(['PINE7002', 'PINE7001'])).findings,
    ).toEqual([]);
    expect(compareRecords(codes(['PINE7001']), codes([])).findings).toMatchObject([
      { area: 'compile', problem: 'codes' },
    ]);
  });

  it('reports runs that ended differently, and compares the steps both reached', () => {
    const output = () => snapshot({ plots: [plot(0, 'P', [1])] });
    const a = record(everyStep(output));
    const b = record([step('history', snapshot({ plots: [plot(0, 'P', [2])] }))], {
      outcome: { kind: 'timeout', at: 'tick 1', message: 'no answer' },
    });
    expect(compareRecords(a, b).findings).toMatchObject([
      { area: 'outcome', a: { kind: 'ran' }, b: { kind: 'timeout', at: 'tick 1' } },
      { area: 'series', problem: 'channel', steps: ['history'] },
    ]);
  });

  it('reports runs that stopped at different points', () => {
    const at = (point: 'feed' | 'create') =>
      record([], { outcome: { kind: 'threw', at: point, message: 'x' } });
    expect(compareRecords(at('feed'), at('create')).findings).toMatchObject([{ area: 'outcome' }]);
    expect(compareRecords(at('feed'), at('feed')).findings).toEqual([]);
    const invalid = (code: string) => record([], { outcome: { kind: 'invalid', code } });
    expect(compareRecords(invalid('PINE3001'), invalid('PINE5001')).findings).toEqual([]);
  });

  it('reports a failed step, and does not compare its output', () => {
    const a = record([step('history', snapshot({ plots: [plot(0, 'P', [1])] }))]);
    const b = record([
      step('history', snapshot({ plots: [plot(0, 'P', [2])] }), {
        result: { kind: 'failed', code: 'trap', message: 'unreachable' },
      }),
    ]);
    expect(compareRecords(a, b).findings).toEqual([
      {
        area: 'run',
        problem: 'result',
        a: 'output',
        b: 'failed: trap',
        step: 'history',
        steps: ['history'],
      },
    ]);
    const failed = (code: 'trap' | 'deadline') =>
      record([step('history', null, { result: { kind: 'failed', code, message: '' } })]);
    expect(compareRecords(failed('trap'), failed('trap')).findings).toEqual([]);
    expect(compareRecords(failed('trap'), failed('deadline')).findings).toMatchObject([
      { problem: 'result', a: 'failed: trap', b: 'failed: deadline' },
    ]);
  });

  it('reports a script error on one side only, whatever the codes', () => {
    const error = (code: string | null) =>
      record([
        step('history', snapshot(), {
          result: {
            kind: 'output',
            error: code === null ? null : { code, message: 'stopped' },
            rebuilt: true,
            inSync: true,
          },
        }),
      ]);
    expect(compareRecords(error('PINE4001'), error('PINE5004')).findings).toEqual([]);
    expect(compareRecords(error('PINE4001'), error(null)).findings).toEqual([
      {
        area: 'run',
        problem: 'error',
        a: 'PINE4001',
        b: null,
        step: 'history',
        steps: ['history'],
      },
    ]);
  });

  it('reports rebuilt and the output store going out of sync', () => {
    const result = (rebuilt: boolean, inSync: boolean) =>
      record([
        step('tick 1', snapshot(), { result: { kind: 'output', error: null, rebuilt, inSync } }),
      ]);
    expect(compareRecords(result(false, true), result(true, true)).findings).toMatchObject([
      { problem: 'rebuilt', a: false, b: true },
    ]);
    expect(compareRecords(result(false, true), result(false, false)).findings).toMatchObject([
      { problem: 'sync', a: true, b: false },
    ]);
  });

  it('reports a step with output on one side only', () => {
    const a = record([step('history', snapshot())]);
    const b = record([step('history', null)]);
    expect(compareRecords(a, b).findings).toMatchObject([
      { area: 'run', problem: 'result', a: 'output', b: 'no output' },
    ]);
    expect(compareRecords(b, b).findings).toEqual([]);
  });

  it('counts series outputs over every step', () => {
    const a = record([
      step('history', snapshot({ plots: [plot(0, 'P', [1])] })),
      step('tick 1', snapshot({ plots: [plot(0, 'P', [1]), plot(1, 'Q', [1])] })),
    ]);
    const b = record([
      step('history', snapshot({ plots: [plot(0, 'P', [1])] })),
      step('tick 1', snapshot({ plots: [plot(0, 'P', [1])] })),
    ]);
    const result = compareRecords(a, b);
    expect(result.series).toEqual({ outputs: 2, same: 1, worstRel: 0 });
    expect(result.findings.map((f: Finding) => f.area === 'series' && f.problem)).toEqual([
      'missing',
    ]);
  });
});
