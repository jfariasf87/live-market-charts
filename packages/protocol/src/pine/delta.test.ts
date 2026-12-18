import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type ChangeOutputDelta,
  type DecodedSeriesTail,
  type DecodedStrategyDelta,
  DISPLAY,
  type FullOutputDelta,
  OutputDelta,
  type PineOutputSnapshot,
  type SeriesTail,
  type Size,
} from './index.ts';

const BLUE = 0x2196f3ff;
const RED = 0xef5350ff;

const empty: PineOutputSnapshot = {
  overlay: false,
  barCount: 0,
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
};

/** A live tick on bar 100 of an RSI-style pane script with a strategy. */
const tick: ChangeOutputDelta = {
  rev: 42,
  base: 41,
  barCount: 101,
  series: [
    {
      kind: 'plot',
      from: 100,
      id: 4,
      title: 'RSI',
      color: BLUE,
      lineWidth: 1,
      style: 'line',
      display: DISPLAY.all,
      histBase: 0,
      forceOverlay: false,
      values: [61.25],
      colors: [BLUE],
    },
    {
      kind: 'marker',
      from: 99,
      id: 5,
      markerKind: 'shape',
      title: 'Cross',
      character: null,
      color: RED,
      location: 'top',
      style: 'xcross',
      size: { points: 10 },
      display: DISPLAY.pane,
      forceOverlay: false,
      values: [false, true],
      prices: [null, 61.25],
      colors: [RED, RED],
      texts: [null, 'x'],
      textColors: [RED, RED],
    },
    {
      kind: 'fill',
      from: 100,
      id: 9,
      plotA: 4,
      plotB: 6,
      title: null,
      colors: [null],
      gradientTops: [70],
      gradientBottoms: [30],
      gradientTopColors: [RED],
      gradientBottomColors: [BLUE],
    },
    {
      kind: 'candle',
      from: 100,
      id: 10,
      title: null,
      display: DISPLAY.all,
      barStyle: true,
      editable: false,
      forceOverlay: true,
      opens: [1],
      highs: [2],
      lows: [0.5],
      closes: [1.5],
      colors: [0x112233ff],
      wickColors: [0x112233ff],
      borderColors: [0x112233ff],
    },
    { kind: 'bar_color', from: 100, id: 11, title: null, colors: [null] },
    { kind: 'background', from: 100, id: 12, title: null, colors: [0xff000033] },
    {
      // A tail can shorten its series: a halted script's plot keeps the bars before the failure.
      kind: 'plot',
      from: 99,
      id: 6,
      title: 'Signal',
      color: RED,
      lineWidth: 1,
      style: 'histogram',
      display: DISPLAY.all,
      histBase: 50,
      forceOverlay: false,
      values: [],
      colors: [],
    },
  ],
  drawings: [
    { kind: 'hline', id: 2, value: 70, color: 0x787b86ff, title: null, style: 'dotted' },
    {
      kind: 'label',
      id: 120,
      x: 100,
      y: null,
      text: 'Overbought',
      color: RED,
      textColor: 0xffffffff,
      style: 'label_down',
      size: 'normal',
      tooltip: null,
      textAlign: 'center',
      yloc: 'above_bar',
      timeAnchored: false,
      forceOverlay: false,
    },
    {
      kind: 'line',
      id: 121,
      x1: 95,
      y1: 30,
      x2: 100,
      y2: 61.25,
      color: BLUE,
      width: 2,
      style: 'dashed',
      extend: 'both',
      timeAnchored: true,
      forceOverlay: false,
    },
    {
      kind: 'table',
      id: 130,
      position: 'bottom_left',
      columns: 1,
      rows: 1,
      backgroundColor: null,
      borderColor: null,
      borderWidth: 0,
      frameColor: null,
      frameWidth: 0,
      cells: [],
      forceOverlay: false,
    },
  ],
  removed: [
    { kind: 'box', id: 77 },
    { kind: 'polyline', id: 78 },
    // A plot site and a line handle may share a number: identity is kind and id.
    { kind: 'line', id: 4 },
  ],
  strategy: {
    tradesFrom: 3,
    trades: [],
    openTrades: [],
    equityFrom: 100,
    equity: [1_000_250.5],
    openProfit: 250.5,
  },
};

const full: FullOutputDelta = { rev: 1, base: null, full: empty };

function roundTrip(delta: OutputDelta): OutputDelta {
  return OutputDelta.parse(JSON.parse(JSON.stringify(delta)));
}

describe('OutputDelta', () => {
  it('round-trips a full snapshot', () => {
    expect(roundTrip(full)).toEqual(full);
  });

  it('round-trips series tails, drawing upserts and removals, and strategy tails', () => {
    expect(roundTrip(tick)).toEqual(tick);
  });

  it('keeps the revision when nothing changed', () => {
    const idle: ChangeOutputDelta = {
      rev: 42,
      base: 42,
      barCount: 101,
      series: [],
      drawings: [],
      removed: [],
      strategy: null,
    };
    expect(roundTrip(idle)).toEqual(idle);
  });

  it('narrows on base', () => {
    const delta = OutputDelta.parse(full);
    if (delta.base === null) {
      expectTypeOf(delta.full).toEqualTypeOf<PineOutputSnapshot>();
      expect(delta.full.barCount).toBe(0);
    } else {
      expect.unreachable('a full delta has no base');
    }
  });

  it('refuses a full snapshot with a base, and changes without one', () => {
    expect(OutputDelta.safeParse({ ...full, base: 0 }).success).toBe(false);
    expect(OutputDelta.safeParse({ ...tick, base: null }).success).toBe(false);
  });

  it('refuses a delta that goes back in revisions', () => {
    expect(OutputDelta.safeParse({ ...tick, rev: 40 }).success).toBe(false);
  });

  it('refuses changes that keep the revision', () => {
    expect(OutputDelta.safeParse({ ...tick, rev: 41 }).success).toBe(false);
  });

  it('refuses one output changed twice in a delta', () => {
    const twice = { ...tick, removed: [...tick.removed, { kind: 'label', id: 120 }] };
    expect(OutputDelta.safeParse(twice).success).toBe(false);
  });

  it('refuses a tail whose channels differ in length', () => {
    const [plot, ...rest] = tick.series;
    const ragged = { ...tick, series: [{ ...plot, colors: [BLUE, BLUE] }, ...rest] };
    expect(OutputDelta.safeParse(ragged).success).toBe(false);
  });

  it('refuses unknown output kinds', () => {
    expect(OutputDelta.safeParse({ ...tick, removed: [{ kind: 'bgcolor', id: 1 }] }).success).toBe(
      false,
    );
  });
});

describe('decoded tails', () => {
  it('turns number and bool channels into typed arrays and keeps the rest', () => {
    type Marker = Extract<DecodedSeriesTail, { kind: 'marker' }>;
    expectTypeOf<Marker['values']>().toEqualTypeOf<Uint8Array>();
    expectTypeOf<Marker['prices']>().toEqualTypeOf<Float64Array>();
    expectTypeOf<Marker['textColors']>().toEqualTypeOf<Float64Array>();
    expectTypeOf<Marker['texts']>().toEqualTypeOf<(string | null)[]>();
    expectTypeOf<Marker['size']>().toEqualTypeOf<Size>();
    expectTypeOf<Marker['from']>().toEqualTypeOf<number>();
    type Candle = Extract<DecodedSeriesTail, { kind: 'candle' }>;
    expectTypeOf<Candle['opens']>().toEqualTypeOf<Float64Array>();
    expectTypeOf<Candle['title']>().toEqualTypeOf<string | null>();
    expectTypeOf<DecodedStrategyDelta['equity']>().toEqualTypeOf<Float64Array>();
    expectTypeOf<DecodedStrategyDelta['trades']>().toEqualTypeOf<
      NonNullable<ChangeOutputDelta['strategy']>['trades']
    >();
    expectTypeOf<DecodedSeriesTail['kind']>().toEqualTypeOf<SeriesTail['kind']>();
  });
});
