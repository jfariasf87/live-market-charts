import { scan } from '@md/pine-lang/scan';
import {
  DISPLAY,
  type FillOutput,
  type LinefillOutput,
  PineOutputSnapshot,
} from '@md/protocol/pine';
import type { Context } from 'pinets';
import { describe, expect, it } from 'vitest';
import { CANDLE_DOWN, CANDLE_UP, DEFAULT_COLOR, DEFAULT_RED } from './convert.ts';
import { createDrawingIds } from './ids.ts';
import { buildSnapshot } from './series.ts';
import {
  colorsEquivalent,
  FIXTURE_SCRIPT_NAMES,
  type FixtureScriptName,
  numbersNear,
  readFixtureScript,
  readReferenceSnapshot,
  runFixtureSteps,
} from './test/runner.ts';

function fakeCtx(plots: Record<string, unknown>): Context {
  return { plots } as unknown as Context;
}

function emptyScan(source: string) {
  return scan(source);
}

describe('series mapping (series.ts)', () => {
  it('maps plot, pads short series, cuts long series, and computes color before offset', () => {
    const scanned = emptyScan(
      '//@version=6\nindicator("T", overlay = true, behind_chart = true)\nplot(close, "A")\nplot(open, "B")',
    );
    const ctx = fakeCtx({
      A: {
        title: 'A',
        _plotKey: 'A',
        _callsiteId: '#0',
        options: {
          linewidth: 2,
          style: 'style_histogram',
          display: 'panedata_window',
          histbase: 50,
          force_overlay: true,
          offset: 2,
        },
        data: [
          { value: 10, options: { color: '#2962ff' } },
          { value: Number.NaN, options: { color: undefined } },
          { value: 30, options: { color: '#F23645' } },
        ],
      },
      B: {
        title: 'B',
        _plotKey: 'B',
        _callsiteId: '#1',
        options: { show_last: 2 },
        data: [
          { value: 1, options: { color: '#4CAF50' } },
          { value: 2, options: { color: '#4CAF50' } },
          { value: 3, options: { color: '#4CAF50' } },
          { value: 4, options: { color: '#4CAF50' } },
          { value: 5, options: { color: '#4CAF50' } },
          { value: 6, options: { color: '#4CAF50' } },
        ],
      },
      Unknown: {
        title: 'Ignored',
        _callsiteId: '#99',
        options: {},
        data: [{ value: 99, options: { color: '#FFFFFF' } }],
      },
    });

    const snap = buildSnapshot({
      ctx,
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 5,
      barOpenTimes: [0, 1, 2, 3, 4],
      barMs: 1,
      strategy: null,
    });
    expect(PineOutputSnapshot.parse(snap)).toEqual(snap);
    expect(snap.overlay).toBe(true);
    expect(snap.behindChart).toBe(true);
    expect(snap.barCount).toBe(5);
    expect(snap.plots).toHaveLength(2);

    // Plot A: padded from 3 to 5, color taken from bar 0 BEFORE offset = 2. Bar 1 coloured `na`
    // is invisible, not left without a colour (the review's R3).
    expect(snap.plots[0]).toEqual({
      id: 0,
      title: 'A',
      color: 0x2962_ffff,
      lineWidth: 2,
      style: 'histogram',
      display: DISPLAY.pane | DISPLAY.dataWindow,
      histBase: 50,
      forceOverlay: true,
      values: [null, null, 10, null, 30],
      colors: [null, null, 0x2962_ffff, 0, 0xf236_45ff],
    });

    // Plot B: cut from 6 to 5, then show_last = 2 masks values[0..2] while keeping colors.
    expect(snap.plots[1]).toEqual({
      id: 1,
      title: 'B',
      color: 0x4caf_50ff,
      lineWidth: 1,
      style: 'line',
      display: DISPLAY.all,
      histBase: 0,
      forceOverlay: false,
      values: [null, null, null, 4, 5],
      colors: [0x4caf_50ff, 0x4caf_50ff, 0x4caf_50ff, 0x4caf_50ff, 0x4caf_50ff],
    });
  });

  it('R3: a bar coloured na is invisible, and a bar with no override has none', () => {
    const scanned = emptyScan(
      '//@version=6\nindicator("T")\nplot(close, "A")\nplotshape(true, "S")',
    );
    const ctx = fakeCtx({
      A: {
        title: 'A',
        _callsiteId: '#0',
        options: {},
        data: [
          { value: 1, options: { color: undefined } },
          { value: 2 },
          { value: 3, options: {} },
        ],
      },
      S: {
        title: 'S',
        _callsiteId: 'plotshape#0',
        options: {},
        data: [
          { value: true, options: { color: Number.NaN, textcolor: null } },
          { value: true, options: { color: undefined, textcolor: undefined } },
          { value: true },
        ],
      },
    });
    const snap = buildSnapshot({
      ctx,
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 3,
      barOpenTimes: [0, 1, 2],
      barMs: 1,
      strategy: null,
    });
    expect(snap.plots[0]?.colors).toEqual([0, null, null]);
    expect(snap.markers[0]?.colors).toEqual([0, DEFAULT_COLOR, DEFAULT_COLOR]);
    expect(snap.markers[0]?.textColors).toEqual([0, DEFAULT_COLOR, DEFAULT_COLOR]);
  });

  it('sets behindChart false when overlay is false even if behind_chart = true', () => {
    const scanned = emptyScan(
      '//@version=6\nindicator("Pane", overlay = false, behind_chart = true)',
    );
    const snap = buildSnapshot({
      ctx: fakeCtx({}),
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 0,
      barOpenTimes: [],
      barMs: 3_600_000,
      strategy: null,
    });
    expect(snap.overlay).toBe(false);
    expect(snap.behindChart).toBe(false);
    expect(PineOutputSnapshot.parse(snap)).toEqual(snap);
  });

  it('maps plotshape and plotchar with pick(), offset (negative), and show_last', () => {
    const scanned = emptyScan(
      '//@version=6\nindicator("M")\nplotshape(close, "S")\nplotchar(close, "C")',
    );
    const ctx = fakeCtx({
      S: {
        title: 'S',
        _callsiteId: 'plotshape#0',
        options: {
          shape: 'shape_diamond',
          location: 'Absolute',
          color: '#F23645',
          textcolor: '#FFFFFF',
          size: 'tiny',
          offset: -1,
        },
        data: [
          { value: false },
          { value: 101.5, options: { color: '#4CAF50', text: 'Hi' } },
          { value: Number.NaN },
          { value: true, options: { text: '' } },
        ],
      },
      C: {
        title: 'C',
        _callsiteId: 'plotchar#0',
        options: {
          char: '★',
          location: 'BelowBar',
          color: '#FF9800',
          text: 'x',
          show_last: 2,
        },
        data: [{ value: true }, { value: true }, { value: true }, { value: false }],
      },
    });

    const snap = buildSnapshot({
      ctx,
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 4,
      barOpenTimes: [0, 1, 2, 3],
      barMs: 1,
      strategy: null,
    });
    expect(PineOutputSnapshot.parse(snap)).toEqual(snap);

    // S: offset = -1 shifts bar 1 -> 0, 2 -> 1, 3 -> 2; bar 3 vacated.
    expect(snap.markers[0]).toEqual({
      id: 0,
      markerKind: 'shape',
      title: 'S',
      character: null,
      color: 0xf236_45ff,
      location: 'absolute',
      style: 'diamond',
      size: 'tiny',
      display: DISPLAY.all,
      forceOverlay: false,
      values: [true, false, true, false],
      prices: [101.5, null, null, null],
      colors: [0x4caf_50ff, 0xf236_45ff, 0xf236_45ff, null],
      texts: ['Hi', null, null, null],
      textColors: [0xffff_ffff, 0xffff_ffff, 0xffff_ffff, null],
    });

    // C: plotchar forces style = 'triangle_up', show_last = 2 clears values[0..1].
    expect(snap.markers[1]).toEqual({
      id: 1,
      markerKind: 'character',
      title: 'C',
      character: '★',
      color: 0xff98_00ff,
      location: 'below_bar',
      style: 'triangle_up',
      size: 'auto',
      display: DISPLAY.all,
      forceOverlay: false,
      values: [false, false, true, false],
      prices: [null, null, null, null],
      colors: [0xff98_00ff, 0xff98_00ff, 0xff98_00ff, 0xff98_00ff],
      texts: ['x', 'x', 'x', 'x'],
      textColors: [DEFAULT_COLOR, DEFAULT_COLOR, DEFAULT_COLOR, DEFAULT_COLOR],
    });
  });

  it('maps plotarrow with defaults, height clamping, offset, and show_last', () => {
    const scanned = emptyScan('//@version=6\nindicator("A")\nplotarrow(close, "Arr")');
    const ctx = fakeCtx({
      Arr: {
        title: 'Arr',
        _callsiteId: 'plotarrow#0',
        options: {
          minheight: 20,
          maxheight: 10, // clamped up to minHeight (20)
          offset: 1,
          show_last: 2,
        },
        data: [{ value: 1 }, { value: -2 }, { value: 3 }, { value: 4 }],
      },
    });
    const snap = buildSnapshot({
      ctx,
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 4,
      barOpenTimes: [0, 1, 2, 3],
      barMs: 1,
      strategy: null,
    });
    expect(PineOutputSnapshot.parse(snap)).toEqual(snap);
    expect(snap.arrows[0]).toEqual({
      id: 0,
      title: 'Arr',
      minHeight: 20,
      maxHeight: 20,
      display: DISPLAY.all,
      forceOverlay: false,
      // After offset +1: [null, 1, -2, 3]; after show_last 2: [null, null, -2, 3]
      values: [null, null, -2, 3],
      upColors: [null, DEFAULT_COLOR, DEFAULT_COLOR, DEFAULT_COLOR],
      downColors: [null, DEFAULT_RED, DEFAULT_RED, DEFAULT_RED],
    });
  });

  it('gives plotarrow its default heights and a plotshape no character', () => {
    const scanned = emptyScan(
      '//@version=6\nindicator("D")\nplotarrow(close, "Arr")\nplotshape(true, "S")',
    );
    const ctx = fakeCtx({
      Arr: { title: 'Arr', _callsiteId: 'plotarrow#0', options: {}, data: [{ value: 1 }] },
      S: {
        title: 'S',
        _callsiteId: 'plotshape#0',
        options: { char: 'x' },
        data: [{ value: true }],
      },
    });
    const snap = buildSnapshot({
      ctx,
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 1,
      barOpenTimes: [0],
      barMs: 1,
      strategy: null,
    });
    expect(snap.arrows[0]?.minHeight).toBe(5);
    expect(snap.arrows[0]?.maxHeight).toBe(100);
    expect(snap.markers[0]?.character).toBeNull();
  });

  it('maps bgcolor and barcolor with offset and show_last', () => {
    const scanned = emptyScan(
      '//@version=6\nindicator("C")\nbgcolor(color.green, title = "Bg")\nbarcolor(color.red, title = "Bc")',
    );
    const ctx = fakeCtx({
      Bg: {
        title: 'Bg',
        _callsiteId: 'bgcolor#0',
        options: { offset: 1 },
        data: [
          { value: true, options: { color: '#4CAF50' } },
          { value: Number.NaN, options: { color: Number.NaN } },
          { value: true, options: { color: '#F23645' } },
        ],
      },
      Bc: {
        title: 'Bc',
        _callsiteId: 'barcolor#0',
        options: { show_last: 1 },
        data: [
          { value: true, options: { color: '#880E4F' } },
          { value: true, options: { color: '#880E4F' } },
          { value: true, options: { color: '#880E4F' } },
        ],
      },
    });
    const snap = buildSnapshot({
      ctx,
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 3,
      barOpenTimes: [0, 1, 2],
      barMs: 1,
      strategy: null,
    });
    expect(PineOutputSnapshot.parse(snap)).toEqual(snap);
    expect(snap.backgrounds[0]).toEqual({
      id: 0,
      title: 'Bg',
      colors: [null, 0x4caf_50ff, null],
    });
    expect(snap.barColors[0]).toEqual({
      id: 1,
      title: 'Bc',
      colors: [null, null, 0x880e_4fff],
    });
  });

  it('maps flat and gradient fills and drops fills referencing non-plot endpoints', () => {
    const scanned = emptyScan(
      [
        '//@version=6',
        'indicator("F")',
        'a = plot(high, "A")',
        'b = plot(low, "B")',
        'h1 = hline(70, "H1")',
        'h2 = hline(30, "H2")',
        'fill(a, b, title = "Flat")',
        'fill(a, b, high, low, color.green, color.red, "Grad")',
        'fill(h1, h2, color.gray, "HFill")',
        'fill(a, h1, color.gray, "MixedFill")',
      ].join('\n'),
    );
    const ctx = fakeCtx({
      A: { title: 'A', _plotKey: 'A', _callsiteId: '#0', options: {}, data: [] },
      B: { title: 'B', _plotKey: 'B', _callsiteId: '#1', options: {}, data: [] },
      H1: {
        title: 'H1',
        _plotKey: 'H1',
        _callsiteId: '#2',
        options: { linestyle: 'solid' },
        data: [{ value: 70, options: { color: '#787B86' } }],
      },
      H2: {
        title: 'H2',
        _plotKey: 'H2',
        _callsiteId: '#3',
        options: { linestyle: 'dashed' },
        data: [{ value: 30, options: { color: '#787B86' } }],
      },
      Flat: {
        title: 'Flat',
        _callsiteId: '#4',
        options: { plot1: 'A', plot2: 'B' },
        data: [
          { value: null, options: {} }, // omitted color -> default 0x2196F31A
          { value: null, options: { color: null } }, // na -> null
          { value: null, options: { color: '#4CAF5033' } },
        ],
      },
      Grad: {
        title: 'Grad',
        _callsiteId: '#5',
        options: { plot1: 'A', plot2: 'B', gradient: true },
        data: [
          {
            value: null,
            options: {
              top_value: 105,
              bottom_value: 95,
              top_color: '#4CAF504D',
              bottom_color: '#F236454D',
            },
          },
          {
            value: null,
            options: {
              top_value: Number.NaN,
              bottom_value: 95,
              top_color: '#4CAF504D',
              bottom_color: '#F236454D',
            },
          },
          {
            value: null,
            options: {
              top_value: 105,
              bottom_value: 95,
              top_color: '#4CAF504D',
              bottom_color: null, // missing one gradient colour -> all 4 null
            },
          },
        ],
      },
      HFill: {
        title: 'HFill',
        _callsiteId: '#6',
        options: { plot1: 'H1', plot2: 'H2' },
        data: [{ value: null, options: { color: '#787B86' } }],
      },
      MixedFill: {
        title: 'MixedFill',
        _callsiteId: '#7',
        options: { plot1: 'A', plot2: 'H1' },
        data: [{ value: null, options: { color: '#787B86' } }],
      },
    });

    const snap = buildSnapshot({
      ctx,
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 3,
      barOpenTimes: [0, 1, 2],
      barMs: 1,
      strategy: null,
    });
    expect(PineOutputSnapshot.parse(snap)).toEqual(snap);
    expect(snap.fills).toHaveLength(2);
    expect(snap.fills[0]).toEqual({
      id: 4,
      plotA: 0,
      plotB: 1,
      title: 'Flat',
      colors: [0x2196_f31a, null, 0x4caf_5033],
      gradientTops: [null, null, null],
      gradientBottoms: [null, null, null],
      gradientTopColors: [null, null, null],
      gradientBottomColors: [null, null, null],
    });
    expect(snap.fills[1]).toEqual({
      id: 5,
      plotA: 0,
      plotB: 1,
      title: 'Grad',
      colors: [null, null, null],
      gradientTops: [105, null, null],
      gradientBottoms: [95, null, null],
      gradientTopColors: [0x4caf_504d, null, null],
      gradientBottomColors: [0xf236_454d, null, null],
    });
  });

  it('maps plotcandle and plotbar, nulls all 7 channels on non-finite OHLC, and applies show_last without offset', () => {
    const scanned = emptyScan(
      '//@version=6\nindicator("K")\nplotcandle(open, high, low, close, "C")\nplotbar(open, high, low, close, "B")',
    );
    const ctx = fakeCtx({
      C: {
        title: 'C',
        _callsiteId: 'plotcandle#0',
        options: { editable: false, offset: 5, show_last: 3 },
        data: [
          { value: [10, 12, 9, 11], options: {} }, // masked by show_last
          { value: [10, 12, 9, 11], options: {} }, // bullish default
          { value: [11, 12, 9, 10], options: { wickcolor: '#787B86', bordercolor: '#000000' } }, // bearish default
          { value: [10, Number.NaN, 9, 11], options: { color: '#FFFFFF' } }, // non-finite -> all 7 null
        ],
      },
      B: {
        title: 'B',
        _callsiteId: 'plotbar#0',
        options: {},
        data: [
          { value: [10, 12, 9, 11], options: { color: '#B2B5BE', wickcolor: '#000000' } },
          { value: [11, 12, 9, 10], options: {} },
          { value: [10, 12, 9, 11], options: {} },
          { value: [10, 12, 9, 10], options: {} }, // close equal to open: the up colour
        ],
      },
    });

    const snap = buildSnapshot({
      ctx,
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 4,
      barOpenTimes: [0, 1, 2, 3],
      barMs: 1,
      strategy: null,
    });
    expect(PineOutputSnapshot.parse(snap)).toEqual(snap);
    expect(snap.candles[0]).toEqual({
      id: 0,
      title: 'C',
      display: DISPLAY.all,
      barStyle: false,
      editable: false,
      forceOverlay: false,
      opens: [null, 10, 11, null],
      highs: [null, 12, 12, null],
      lows: [null, 9, 9, null],
      closes: [null, 11, 10, null],
      colors: [null, CANDLE_UP, CANDLE_DOWN, null],
      wickColors: [null, CANDLE_UP, 0x787b_86ff, null],
      borderColors: [null, CANDLE_UP, 0x0000_00ff, null],
    });
    expect(snap.candles[1]).toEqual({
      id: 1,
      title: 'B',
      display: DISPLAY.all,
      barStyle: true,
      editable: true,
      forceOverlay: false,
      opens: [10, 11, 10, 10],
      highs: [12, 12, 12, 12],
      lows: [9, 9, 9, 9],
      closes: [11, 10, 11, 10],
      colors: [0xb2b5_beff, CANDLE_DOWN, CANDLE_UP, CANDLE_UP],
      // plotbar always sets wickColors and borderColors equal to colors
      wickColors: [0xb2b5_beff, CANDLE_DOWN, CANDLE_UP, CANDLE_UP],
      borderColors: [0xb2b5_beff, CANDLE_DOWN, CANDLE_UP, CANDLE_UP],
    });
  });

  it('maps hline from its last finite value within barCount and drops all-NaN hlines', () => {
    const scanned = emptyScan('//@version=6\nindicator("H")\nhline(100, "L1")\nhline(na, "L2")');
    const ctx = fakeCtx({
      L1: {
        title: 'L1',
        _callsiteId: '#0',
        options: { linestyle: 'dotted' },
        data: [
          { value: 50, options: { color: '#FF9800' } },
          { value: 100, options: { color: '#4CAF50' } },
          { value: Number.NaN, options: { color: '#F23645' } },
          { value: 200, options: { color: '#FFFFFF' } }, // past barCount (3) -> ignored
        ],
      },
      L2: {
        title: 'L2',
        _callsiteId: '#1',
        options: { linestyle: 'solid' },
        data: [
          { value: Number.NaN, options: {} },
          { value: null, options: {} },
        ],
      },
    });
    const snap = buildSnapshot({
      ctx,
      scan: scanned,
      ids: createDrawingIds(),
      barCount: 3,
      barOpenTimes: [0, 1, 2],
      barMs: 1,
      strategy: null,
    });
    expect(PineOutputSnapshot.parse(snap)).toEqual(snap);
    expect(snap.hlines).toEqual([
      {
        id: 0,
        value: 100,
        color: 0x4caf_50ff,
        title: 'L1',
        style: 'dotted',
      },
    ]);
  });
});

// MARK: Golden tests over all 13 fixture scripts

function compareNumberChannel(
  diffs: string[],
  label: string,
  actual: readonly (number | null)[],
  expected: readonly (number | null)[],
): void {
  if (actual.length !== expected.length) {
    diffs.push(`${label}.length: actual ${actual.length} !== expected ${expected.length}`);
    return;
  }
  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i] ?? null;
    const e = expected[i] ?? null;
    if (!numbersNear(a, e)) {
      diffs.push(`${label}[${i}]: actual ${String(a)} !== expected ${String(e)}`);
      return;
    }
  }
}

function compareColorChannel(
  diffs: string[],
  label: string,
  actual: readonly (number | null)[],
  expected: readonly (number | null)[],
): void {
  if (actual.length !== expected.length) {
    diffs.push(`${label}.length: actual ${actual.length} !== expected ${expected.length}`);
    return;
  }
  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i] ?? null;
    const e = expected[i] ?? null;
    if (!colorsEquivalent(a, e)) {
      diffs.push(`${label}[${i}]: actual ${String(a)} !== expected ${String(e)}`);
      return;
    }
  }
}

function compareExactChannel<T>(
  diffs: string[],
  label: string,
  actual: readonly T[],
  expected: readonly T[],
): void {
  if (actual.length !== expected.length) {
    diffs.push(`${label}.length: actual ${actual.length} !== expected ${expected.length}`);
    return;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (actual[i] !== expected[i]) {
      diffs.push(`${label}[${i}]: actual ${String(actual[i])} !== expected ${String(expected[i])}`);
      return;
    }
  }
}

function compareField<T>(diffs: string[], label: string, actual: T, expected: T): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    diffs.push(
      `${label}: actual ${JSON.stringify(actual)} !== expected ${JSON.stringify(expected)}`,
    );
  }
}

function compareColorField(
  diffs: string[],
  label: string,
  actual: number | null,
  expected: number | null,
): void {
  if (!colorsEquivalent(actual, expected)) {
    diffs.push(`${label}: actual ${String(actual)} !== expected ${String(expected)}`);
  }
}

function compareNumberField(
  diffs: string[],
  label: string,
  actual: number | null,
  expected: number | null,
): void {
  if (!numbersNear(actual, expected)) {
    diffs.push(`${label}: actual ${String(actual)} !== expected ${String(expected)}`);
  }
}

function compareSnapshots(actual: PineOutputSnapshot, expected: PineOutputSnapshot): string[] {
  const diffs: string[] = [];

  compareField(diffs, 'overlay', actual.overlay, expected.overlay);
  compareField(diffs, 'barCount', actual.barCount, expected.barCount);
  compareField(diffs, 'behindChart', actual.behindChart, expected.behindChart);

  // Plots
  compareField(diffs, 'plots.length', actual.plots.length, expected.plots.length);
  const actualPlotIndexById = new Map(actual.plots.map((p, idx) => [p.id, idx]));
  const expectedPlotIndexById = new Map(expected.plots.map((p, idx) => [p.id, idx]));
  for (let i = 0; i < Math.min(actual.plots.length, expected.plots.length); i += 1) {
    const a = actual.plots[i];
    const e = expected.plots[i];
    if (a === undefined || e === undefined) continue;
    const p = `plots[${i}](${e.title ?? ''})`;
    compareField(diffs, `${p}.title`, a.title, e.title);
    compareColorField(diffs, `${p}.color`, a.color, e.color);
    compareField(diffs, `${p}.lineWidth`, a.lineWidth, e.lineWidth);
    compareField(diffs, `${p}.style`, a.style, e.style);
    compareField(diffs, `${p}.display`, a.display, e.display);
    compareNumberField(diffs, `${p}.histBase`, a.histBase, e.histBase);
    compareField(diffs, `${p}.forceOverlay`, a.forceOverlay, e.forceOverlay);
    compareNumberChannel(diffs, `${p}.values`, a.values, e.values);
    compareColorChannel(diffs, `${p}.colors`, a.colors, e.colors);
  }

  // Hlines
  compareField(diffs, 'hlines.length', actual.hlines.length, expected.hlines.length);
  for (let i = 0; i < Math.min(actual.hlines.length, expected.hlines.length); i += 1) {
    const a = actual.hlines[i];
    const e = expected.hlines[i];
    if (a === undefined || e === undefined) continue;
    const p = `hlines[${i}]`;
    compareField(diffs, `${p}.title`, a.title, e.title);
    compareNumberField(diffs, `${p}.value`, a.value, e.value);
    compareColorField(diffs, `${p}.color`, a.color, e.color);
    compareField(diffs, `${p}.style`, a.style, e.style);
  }

  // Markers
  compareField(diffs, 'markers.length', actual.markers.length, expected.markers.length);
  for (let i = 0; i < Math.min(actual.markers.length, expected.markers.length); i += 1) {
    const a = actual.markers[i];
    const e = expected.markers[i];
    if (a === undefined || e === undefined) continue;
    const p = `markers[${i}]`;
    compareField(diffs, `${p}.markerKind`, a.markerKind, e.markerKind);
    compareField(diffs, `${p}.title`, a.title, e.title);
    compareField(diffs, `${p}.character`, a.character, e.character);
    compareColorField(diffs, `${p}.color`, a.color, e.color);
    compareField(diffs, `${p}.location`, a.location, e.location);
    compareField(diffs, `${p}.style`, a.style, e.style);
    compareField(diffs, `${p}.size`, a.size, e.size);
    compareField(diffs, `${p}.display`, a.display, e.display);
    compareField(diffs, `${p}.forceOverlay`, a.forceOverlay, e.forceOverlay);
    compareExactChannel(diffs, `${p}.values`, a.values, e.values);
    compareNumberChannel(diffs, `${p}.prices`, a.prices, e.prices);
    compareColorChannel(diffs, `${p}.colors`, a.colors, e.colors);
    compareExactChannel(diffs, `${p}.texts`, a.texts, e.texts);
    compareColorChannel(diffs, `${p}.textColors`, a.textColors, e.textColors);
  }

  // Arrows
  compareField(diffs, 'arrows.length', actual.arrows.length, expected.arrows.length);
  for (let i = 0; i < Math.min(actual.arrows.length, expected.arrows.length); i += 1) {
    const a = actual.arrows[i];
    const e = expected.arrows[i];
    if (a === undefined || e === undefined) continue;
    const p = `arrows[${i}]`;
    compareField(diffs, `${p}.title`, a.title, e.title);
    compareNumberField(diffs, `${p}.minHeight`, a.minHeight, e.minHeight);
    compareNumberField(diffs, `${p}.maxHeight`, a.maxHeight, e.maxHeight);
    compareField(diffs, `${p}.display`, a.display, e.display);
    compareField(diffs, `${p}.forceOverlay`, a.forceOverlay, e.forceOverlay);
    compareNumberChannel(diffs, `${p}.values`, a.values, e.values);
    compareColorChannel(diffs, `${p}.upColors`, a.upColors, e.upColors);
    compareColorChannel(diffs, `${p}.downColors`, a.downColors, e.downColors);
  }

  // Backgrounds & barColors
  for (const field of ['backgrounds', 'barColors'] as const) {
    const al = actual[field];
    const el = expected[field];
    compareField(diffs, `${field}.length`, al.length, el.length);
    for (let i = 0; i < Math.min(al.length, el.length); i += 1) {
      const a = al[i];
      const e = el[i];
      if (a === undefined || e === undefined) continue;
      compareField(diffs, `${field}[${i}].title`, a.title, e.title);
      compareColorChannel(diffs, `${field}[${i}].colors`, a.colors, e.colors);
    }
  }

  // Fills (compare plotA/plotB by matched plot index since output ids differ)
  compareField(diffs, 'fills.length', actual.fills.length, expected.fills.length);
  for (let i = 0; i < Math.min(actual.fills.length, expected.fills.length); i += 1) {
    const a = actual.fills[i] as FillOutput;
    const e = expected.fills[i] as FillOutput;
    const p = `fills[${i}]`;
    compareField(diffs, `${p}.title`, a.title, e.title);
    compareField(
      diffs,
      `${p}.plotAIndex`,
      actualPlotIndexById.get(a.plotA),
      expectedPlotIndexById.get(e.plotA),
    );
    compareField(
      diffs,
      `${p}.plotBIndex`,
      actualPlotIndexById.get(a.plotB),
      expectedPlotIndexById.get(e.plotB),
    );
    compareColorChannel(diffs, `${p}.colors`, a.colors, e.colors);
    compareNumberChannel(diffs, `${p}.gradientTops`, a.gradientTops, e.gradientTops);
    compareNumberChannel(diffs, `${p}.gradientBottoms`, a.gradientBottoms, e.gradientBottoms);
    compareColorChannel(diffs, `${p}.gradientTopColors`, a.gradientTopColors, e.gradientTopColors);
    compareColorChannel(
      diffs,
      `${p}.gradientBottomColors`,
      a.gradientBottomColors,
      e.gradientBottomColors,
    );
  }

  // Candles
  compareField(diffs, 'candles.length', actual.candles.length, expected.candles.length);
  for (let i = 0; i < Math.min(actual.candles.length, expected.candles.length); i += 1) {
    const a = actual.candles[i];
    const e = expected.candles[i];
    if (a === undefined || e === undefined) continue;
    const p = `candles[${i}]`;
    compareField(diffs, `${p}.title`, a.title, e.title);
    compareField(diffs, `${p}.display`, a.display, e.display);
    compareField(diffs, `${p}.barStyle`, a.barStyle, e.barStyle);
    compareField(diffs, `${p}.editable`, a.editable, e.editable);
    compareField(diffs, `${p}.forceOverlay`, a.forceOverlay, e.forceOverlay);
    compareNumberChannel(diffs, `${p}.opens`, a.opens, e.opens);
    compareNumberChannel(diffs, `${p}.highs`, a.highs, e.highs);
    compareNumberChannel(diffs, `${p}.lows`, a.lows, e.lows);
    compareNumberChannel(diffs, `${p}.closes`, a.closes, e.closes);
    compareColorChannel(diffs, `${p}.colors`, a.colors, e.colors);
    compareColorChannel(diffs, `${p}.wickColors`, a.wickColors, e.wickColors);
    compareColorChannel(diffs, `${p}.borderColors`, a.borderColors, e.borderColors);
  }

  // Lines
  compareField(diffs, 'lines.length', actual.lines.length, expected.lines.length);
  const actualLineIndexById = new Map(actual.lines.map((l, idx) => [l.id, idx]));
  const expectedLineIndexById = new Map(expected.lines.map((l, idx) => [l.id, idx]));
  for (let i = 0; i < Math.min(actual.lines.length, expected.lines.length); i += 1) {
    const a = actual.lines[i];
    const e = expected.lines[i];
    if (a === undefined || e === undefined) continue;
    const p = `lines[${i}]`;
    compareField(diffs, `${p}.x1`, a.x1, e.x1);
    compareNumberField(diffs, `${p}.y1`, a.y1, e.y1);
    compareField(diffs, `${p}.x2`, a.x2, e.x2);
    compareNumberField(diffs, `${p}.y2`, a.y2, e.y2);
    compareColorField(diffs, `${p}.color`, a.color, e.color);
    compareField(diffs, `${p}.width`, a.width, e.width);
    compareField(diffs, `${p}.style`, a.style, e.style);
    compareField(diffs, `${p}.extend`, a.extend, e.extend);
    compareField(diffs, `${p}.timeAnchored`, a.timeAnchored, e.timeAnchored);
    compareField(diffs, `${p}.forceOverlay`, a.forceOverlay, e.forceOverlay);
  }

  // Labels
  compareField(diffs, 'labels.length', actual.labels.length, expected.labels.length);
  for (let i = 0; i < Math.min(actual.labels.length, expected.labels.length); i += 1) {
    const a = actual.labels[i];
    const e = expected.labels[i];
    if (a === undefined || e === undefined) continue;
    const p = `labels[${i}]`;
    compareField(diffs, `${p}.x`, a.x, e.x);
    compareNumberField(diffs, `${p}.y`, a.y, e.y);
    compareField(diffs, `${p}.text`, a.text, e.text);
    compareColorField(diffs, `${p}.color`, a.color, e.color);
    compareColorField(diffs, `${p}.textColor`, a.textColor, e.textColor);
    compareField(diffs, `${p}.style`, a.style, e.style);
    compareField(diffs, `${p}.size`, a.size, e.size);
    compareField(diffs, `${p}.tooltip`, a.tooltip, e.tooltip);
    compareField(diffs, `${p}.textAlign`, a.textAlign, e.textAlign);
    compareField(diffs, `${p}.yloc`, a.yloc, e.yloc);
    compareField(diffs, `${p}.timeAnchored`, a.timeAnchored, e.timeAnchored);
    compareField(diffs, `${p}.forceOverlay`, a.forceOverlay, e.forceOverlay);
  }

  // Boxes
  compareField(diffs, 'boxes.length', actual.boxes.length, expected.boxes.length);
  for (let i = 0; i < Math.min(actual.boxes.length, expected.boxes.length); i += 1) {
    const a = actual.boxes[i];
    const e = expected.boxes[i];
    if (a === undefined || e === undefined) continue;
    const p = `boxes[${i}]`;
    compareField(diffs, `${p}.left`, a.left, e.left);
    compareNumberField(diffs, `${p}.top`, a.top, e.top);
    compareField(diffs, `${p}.right`, a.right, e.right);
    compareNumberField(diffs, `${p}.bottom`, a.bottom, e.bottom);
    compareColorField(diffs, `${p}.borderColor`, a.borderColor, e.borderColor);
    compareField(diffs, `${p}.borderWidth`, a.borderWidth, e.borderWidth);
    compareColorField(diffs, `${p}.backgroundColor`, a.backgroundColor, e.backgroundColor);
    compareField(diffs, `${p}.borderStyle`, a.borderStyle, e.borderStyle);
    compareField(diffs, `${p}.extend`, a.extend, e.extend);
    compareField(diffs, `${p}.text`, a.text, e.text);
    compareColorField(diffs, `${p}.textColor`, a.textColor, e.textColor);
    compareField(diffs, `${p}.textSize`, a.textSize, e.textSize);
    compareField(diffs, `${p}.textHorizontalAlign`, a.textHorizontalAlign, e.textHorizontalAlign);
    compareField(diffs, `${p}.textVerticalAlign`, a.textVerticalAlign, e.textVerticalAlign);
    compareField(diffs, `${p}.timeAnchored`, a.timeAnchored, e.timeAnchored);
    compareField(diffs, `${p}.forceOverlay`, a.forceOverlay, e.forceOverlay);
  }

  // Linefills
  compareField(diffs, 'linefills.length', actual.linefills.length, expected.linefills.length);
  for (let i = 0; i < Math.min(actual.linefills.length, expected.linefills.length); i += 1) {
    const a = actual.linefills[i] as LinefillOutput;
    const e = expected.linefills[i] as LinefillOutput;
    const p = `linefills[${i}]`;
    compareField(
      diffs,
      `${p}.line1Index`,
      actualLineIndexById.get(a.line1),
      expectedLineIndexById.get(e.line1),
    );
    compareField(
      diffs,
      `${p}.line2Index`,
      actualLineIndexById.get(a.line2),
      expectedLineIndexById.get(e.line2),
    );
    compareColorField(diffs, `${p}.color`, a.color, e.color);
  }

  // Polylines
  compareField(diffs, 'polylines.length', actual.polylines.length, expected.polylines.length);
  for (let i = 0; i < Math.min(actual.polylines.length, expected.polylines.length); i += 1) {
    const a = actual.polylines[i];
    const e = expected.polylines[i];
    if (a === undefined || e === undefined) continue;
    const p = `polylines[${i}]`;
    compareField(diffs, `${p}.points.length`, a.points.length, e.points.length);
    for (let j = 0; j < Math.min(a.points.length, e.points.length); j += 1) {
      compareField(diffs, `${p}.points[${j}].index`, a.points[j]?.index, e.points[j]?.index);
      compareNumberField(
        diffs,
        `${p}.points[${j}].price`,
        a.points[j]?.price ?? null,
        e.points[j]?.price ?? null,
      );
    }
    compareField(diffs, `${p}.closed`, a.closed, e.closed);
    compareColorField(diffs, `${p}.lineColor`, a.lineColor, e.lineColor);
    compareColorField(diffs, `${p}.fillColor`, a.fillColor, e.fillColor);
    compareField(diffs, `${p}.style`, a.style, e.style);
    compareField(diffs, `${p}.width`, a.width, e.width);
    compareField(diffs, `${p}.curved`, a.curved, e.curved);
    compareField(diffs, `${p}.forceOverlay`, a.forceOverlay, e.forceOverlay);
  }

  // Tables
  compareField(diffs, 'tables.length', actual.tables.length, expected.tables.length);
  for (let i = 0; i < Math.min(actual.tables.length, expected.tables.length); i += 1) {
    const a = actual.tables[i];
    const e = expected.tables[i];
    if (a === undefined || e === undefined) continue;
    const p = `tables[${i}]`;
    compareField(diffs, `${p}.position`, a.position, e.position);
    compareField(diffs, `${p}.columns`, a.columns, e.columns);
    compareField(diffs, `${p}.rows`, a.rows, e.rows);
    compareColorField(diffs, `${p}.backgroundColor`, a.backgroundColor, e.backgroundColor);
    compareColorField(diffs, `${p}.borderColor`, a.borderColor, e.borderColor);
    compareField(diffs, `${p}.borderWidth`, a.borderWidth, e.borderWidth);
    compareColorField(diffs, `${p}.frameColor`, a.frameColor, e.frameColor);
    compareField(diffs, `${p}.frameWidth`, a.frameWidth, e.frameWidth);
    compareField(diffs, `${p}.forceOverlay`, a.forceOverlay, e.forceOverlay);
    compareField(diffs, `${p}.cells.length`, a.cells.length, e.cells.length);
    for (let j = 0; j < Math.min(a.cells.length, e.cells.length); j += 1) {
      const ac = a.cells[j];
      const ec = e.cells[j];
      if (ac === undefined || ec === undefined) continue;
      const cp = `${p}.cells[${j}]`;
      compareField(diffs, `${cp}.column`, ac.column, ec.column);
      compareField(diffs, `${cp}.row`, ac.row, ec.row);
      compareField(diffs, `${cp}.text`, ac.text, ec.text);
      compareColorField(diffs, `${cp}.textColor`, ac.textColor, ec.textColor);
      compareColorField(diffs, `${cp}.backgroundColor`, ac.backgroundColor, ec.backgroundColor);
      compareField(diffs, `${cp}.textSize`, ac.textSize, ec.textSize);
      compareField(diffs, `${cp}.columnSpan`, ac.columnSpan, ec.columnSpan);
      compareField(diffs, `${cp}.rowSpan`, ac.rowSpan, ec.rowSpan);
      compareField(
        diffs,
        `${cp}.textHorizontalAlign`,
        ac.textHorizontalAlign,
        ec.textHorizontalAlign,
      );
      compareField(diffs, `${cp}.textVerticalAlign`, ac.textVerticalAlign, ec.textVerticalAlign);
      compareNumberField(diffs, `${cp}.width`, ac.width, ec.width);
      compareNumberField(diffs, `${cp}.height`, ac.height, ec.height);
      compareField(diffs, `${cp}.tooltip`, ac.tooltip, ec.tooltip);
    }
  }

  return diffs;
}

/**
 * The PineTS against DegenView differences PT-07 found, listed in `docs/pine-ts.md` §5 since (its
 * "Box text size" and "`color.new` alpha" rows). Tolerances and expected fixtures are not loosened
 * or edited: every other field in these 3 scripts must still match `runs/<name>.json` exactly, and
 * any change to even one of these values fails the test.
 *
 * 1. `box.new()` omitted `text_size`: PineTS defaults to `"auto"` (TradingView's default, §4.e
 *    line 845); DegenView defaulted to `"normal"` (`breakouts` boxes 0..6, `timed` box 0).
 * 2. `color.new(color, transp)` alpha rounding: PineTS rounds `0.5` up (`transp = 50` -> `0x80`
 *    vs DegenView's `0x7F` in `table`). PineTS 0.13.1 also truncated a fractional `transp` computed
 *    at run time (alpha off by 1..2 in 22 of 25 cells of `heatmap`); 0.14.0 keeps it ("Colors.
 *    `color.new` keeps a runtime transparency fractional" in its changelog), and `heatmap` matches.
 */
const EXPECTED_UNLISTED_UPSTREAM_DIFFS: Readonly<
  Partial<Record<FixtureScriptName, readonly string[]>>
> = {
  breakouts: [
    'boxes[0].textSize: actual "auto" !== expected "normal"',
    'boxes[1].textSize: actual "auto" !== expected "normal"',
    'boxes[2].textSize: actual "auto" !== expected "normal"',
    'boxes[3].textSize: actual "auto" !== expected "normal"',
    'boxes[4].textSize: actual "auto" !== expected "normal"',
    'boxes[5].textSize: actual "auto" !== expected "normal"',
    'boxes[6].textSize: actual "auto" !== expected "normal"',
  ],
  table: ['tables[0].borderColor: actual 2021361280 !== expected 2021361279'],
  timed: ['boxes[0].textSize: actual "auto" !== expected "normal"'],
};

describe('golden tests (13 fixture scripts on real PineTS)', () => {
  it.each(FIXTURE_SCRIPT_NAMES)(
    'matches DegenView reference snapshot for %s',
    async (name: FixtureScriptName) => {
      const source = readFixtureScript(name);
      const scanned = scan(source);
      const { ctx, ids, barOpenTimes, barMs } = await runFixtureSteps(source);
      const actual = buildSnapshot({
        ctx,
        scan: scanned,
        ids,
        barCount: ctx.length,
        barOpenTimes,
        barMs,
        strategy: null,
      });

      expect(PineOutputSnapshot.parse(actual)).toEqual(actual);

      const expected = readReferenceSnapshot(name);
      const diffs = compareSnapshots(actual, expected);
      expect(diffs).toEqual(EXPECTED_UNLISTED_UPSTREAM_DIFFS[name] ?? []);
    },
  );

  it('reproduces §4.e Slow example from series-kinds.pine (offset = 2, 152 bars)', async () => {
    const source = readFixtureScript('series-kinds');
    const scanned = scan(source);
    const { ctx, ids, barOpenTimes, barMs } = await runFixtureSteps(source);
    const actual = buildSnapshot({
      ctx,
      scan: scanned,
      ids,
      barCount: ctx.length,
      barOpenTimes,
      barMs,
      strategy: null,
    });
    const slow = actual.plots.find((p) => p.title === 'Slow');
    expect(slow).toBeDefined();
    expect(slow?.values).toHaveLength(152);
    expect(slow?.values[0]).toBeNull();
    expect(slow?.values[1]).toBeNull();
    expect(slow?.colors[0]).toBeNull();
    expect(slow?.colors[1]).toBeNull();
    expect(slow?.color).toBe(0x2962_ffff);
    expect(numbersNear(slow?.values[151] ?? null, 104.4336334443)).toBe(true);
  });
});
