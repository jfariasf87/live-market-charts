import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  type ChannelType,
  DISPLAY,
  DrawingUpsert,
  type FillOutput,
  LabelOutput,
  LineOutput,
  PineOutputSnapshot,
  PlotOutput,
  SERIES_CHANNELS,
  SERIES_KINDS,
  type SeriesKind,
  SeriesTail,
  Size,
  type TableOutput,
} from './index.ts';

// DegenView's defaults (`drawings::DEFAULT_COLOR`, `visuals::CANDLE_UP`, the 90% fill).
const BLUE = 0x2196f3ff;
const RED = 0xef5350ff;
const FILL_BLUE = 0x2196f31a;
const BLACK = 0x000000ff;

function roundTrip<T>(schema: z.ZodType<T>, value: T): T {
  return schema.parse(JSON.parse(JSON.stringify(value)));
}

const fast: PlotOutput = {
  id: 4,
  title: 'Fast',
  color: BLUE,
  lineWidth: 2,
  style: 'line',
  display: DISPLAY.all,
  histBase: 0,
  forceOverlay: false,
  values: [null, 101.5, 102.25],
  colors: [BLUE, BLUE, BLUE],
};

const slow: PlotOutput = {
  ...fast,
  id: 7,
  title: 'Slow',
  color: RED,
  lineWidth: 1,
  style: 'stepline_diamond',
  // Hidden by the user: kept, pane bit cleared, so the fill still finds it.
  display: DISPLAY.all & ~DISPLAY.pane,
  values: [100, 100.5, null],
  colors: [RED, RED, null],
};

const band: FillOutput = {
  id: 9,
  plotA: 4,
  plotB: 7,
  title: 'Band',
  colors: [FILL_BLUE, FILL_BLUE, null],
  gradientTops: [null, null, null],
  gradientBottoms: [null, null, null],
  gradientTopColors: [null, null, null],
  gradientBottomColors: [null, null, null],
};

const table: TableOutput = {
  id: 31,
  position: 'top_right',
  columns: 2,
  rows: 2,
  backgroundColor: 0xffffffcc,
  borderColor: null,
  borderWidth: 0,
  frameColor: BLACK,
  frameWidth: 1,
  cells: [
    {
      column: 0,
      row: 0,
      text: 'Net profit',
      textColor: BLACK,
      backgroundColor: null,
      textSize: 'normal',
      columnSpan: 2,
      rowSpan: 1,
      textHorizontalAlign: 'left',
      textVerticalAlign: 'center',
      width: 0,
      height: 0,
      tooltip: null,
    },
    {
      column: 1,
      row: 1,
      text: '+12.5%',
      textColor: 0x26a69aff,
      backgroundColor: 0xf0f3faff,
      textSize: { points: 10 },
      columnSpan: 1,
      rowSpan: 1,
      textHorizontalAlign: 'right',
      textVerticalAlign: 'bottom',
      width: 12.5,
      height: 4,
      tooltip: 'Since the first trade',
    },
  ],
  forceOverlay: false,
};

const snapshot: PineOutputSnapshot = {
  overlay: true,
  barCount: 3,
  behindChart: false,
  plots: [fast, slow],
  hlines: [{ id: 2, value: 70, color: 0x787b86ff, title: 'Upper', style: 'dashed' }],
  markers: [],
  arrows: [],
  backgrounds: [],
  barColors: [],
  fills: [band],
  candles: [],
  lines: [],
  labels: [
    {
      id: 21,
      x: 2,
      y: 102.25,
      text: 'Buy',
      color: BLUE,
      textColor: 0xffffffff,
      style: 'label_up',
      size: 'small',
      tooltip: 'Fast crossed over Slow',
      textAlign: 'center',
      yloc: 'below_bar',
      timeAnchored: false,
      forceOverlay: false,
    },
    {
      // Made with `na` coordinates, waiting for a `set_xy`.
      id: 22,
      x: null,
      y: null,
      text: '',
      color: null,
      textColor: BLACK,
      style: 'none',
      size: 'auto',
      tooltip: null,
      textAlign: 'center',
      yloc: 'price',
      timeAnchored: true,
      forceOverlay: false,
    },
  ],
  boxes: [],
  linefills: [],
  polylines: [],
  tables: [table],
  strategy: {
    settings: {
      initialCapital: 1_000_000,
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
    trades: [
      {
        id: 1,
        entryId: 'L',
        entryComment: '',
        exitComment: 'take profit',
        exitId: 'TP',
        isLong: true,
        quantity: 1,
        entryBar: 0,
        entryTime: 1_700_000_000_000,
        entryPrice: 100,
        exitBar: 1,
        exitTime: 1_700_000_060_000,
        exitPrice: 101,
        commission: 0,
        profit: 1,
        maxRunup: 1.5,
        maxDrawdown: 0.25,
      },
    ],
    openTrades: [
      {
        entryId: 'L',
        entryComment: 'again',
        isLong: true,
        quantity: 2,
        entryBar: 2,
        entryTime: 1_700_000_120_000,
        entryPrice: 102,
        entryCommission: 0,
        highestPrice: 102.5,
        lowestPrice: 101.75,
      },
    ],
    equity: [1_000_000, 1_000_001, 1_000_001.5],
    openProfit: 0.5,
    chart: 'standard',
  },
};

describe('PineOutputSnapshot', () => {
  it('round-trips plots, a level, a fill, labels, a table and a strategy report', () => {
    expect(roundTrip(PineOutputSnapshot, snapshot)).toEqual(snapshot);
  });

  it('carries an indicator with every per-bar series and no report', () => {
    const indicator: PineOutputSnapshot = {
      ...snapshot,
      overlay: false,
      barCount: 2,
      plots: [{ ...fast, values: [1, 2], colors: [BLUE, BLUE] }],
      fills: [],
      markers: [
        {
          id: 11,
          markerKind: 'character',
          title: null,
          character: '▲',
          color: BLUE,
          location: 'absolute',
          style: 'triangle_up',
          size: 'auto',
          display: DISPLAY.all,
          forceOverlay: true,
          values: [false, true],
          prices: [null, 2],
          colors: [BLUE, BLUE],
          texts: [null, 'up'],
          textColors: [BLUE, BLUE],
        },
      ],
      arrows: [
        {
          id: 12,
          title: null,
          minHeight: 5,
          maxHeight: 100,
          display: DISPLAY.all,
          forceOverlay: false,
          values: [-8, 2],
          upColors: [BLUE, BLUE],
          downColors: [RED, RED],
        },
      ],
      backgrounds: [{ id: 13, title: null, colors: [0xff000033, null] }],
      barColors: [{ id: 14, title: 'Trend', colors: [null, 0x00ff00ff] }],
      candles: [
        {
          id: 15,
          title: 'Smoothed',
          display: DISPLAY.all,
          barStyle: false,
          editable: true,
          forceOverlay: false,
          opens: [1, null],
          highs: [0.2, null],
          lows: [3, null],
          closes: [2, null],
          colors: [0x00ff00ff, null],
          wickColors: [0x0000ffff, null],
          borderColors: [0x00ff00ff, null],
        },
      ],
      lines: [
        {
          id: 40,
          x1: -3,
          y1: 1,
          x2: 1_000,
          y2: 2,
          color: BLUE,
          width: 1,
          style: 'arrow_right',
          extend: 'right',
          timeAnchored: false,
          forceOverlay: false,
        },
        { ...lineWithoutEnd(), id: 41 },
      ],
      boxes: [
        {
          id: 42,
          left: 0,
          top: 2,
          right: 1,
          bottom: 1,
          borderColor: null,
          borderWidth: 1,
          backgroundColor: 0x2196f333,
          borderStyle: 'dotted',
          extend: 'none',
          text: 'Range',
          textColor: BLACK,
          textSize: { points: 14 },
          textHorizontalAlign: 'center',
          textVerticalAlign: 'top',
          timeAnchored: false,
          forceOverlay: false,
        },
      ],
      linefills: [{ id: 43, line1: 40, line2: 41, color: FILL_BLUE }],
      polylines: [
        {
          id: 44,
          points: [
            { index: 0, price: 1 },
            { index: 1, price: 2.5 },
          ],
          closed: true,
          lineColor: BLUE,
          fillColor: null,
          style: 'solid',
          width: 2,
          curved: true,
          forceOverlay: false,
        },
      ],
      strategy: null,
    };
    expect(roundTrip(PineOutputSnapshot, indicator)).toEqual(indicator);
  });

  it('refuses a series whose channels differ in length', () => {
    const short = { ...fast, colors: [BLUE, BLUE] };
    const result = PlotOutput.safeParse(short);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['colors']);
    expect(PineOutputSnapshot.safeParse({ ...snapshot, plots: [short, slow] }).success).toBe(false);
  });

  it('refuses a gradient bar with one colour', () => {
    const gradient = {
      ...band,
      colors: [null, null, null],
      gradientTops: [1, 1, 1],
      gradientBottoms: [0, 0, 0],
      gradientTopColors: [RED, RED, RED],
      gradientBottomColors: [BLACK, null, BLACK],
    };
    const result = PineOutputSnapshot.safeParse({ ...snapshot, fills: [gradient] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['fills', 0, 'gradientBottomColors', 1]);
    const whole = { ...gradient, gradientBottomColors: [BLACK, BLACK, BLACK] };
    expect(PineOutputSnapshot.safeParse({ ...snapshot, fills: [whole] }).success).toBe(true);
  });

  it('refuses two outputs of one kind with one id', () => {
    const result = PineOutputSnapshot.safeParse({ ...snapshot, plots: [fast, { ...slow, id: 4 }] });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain('id 4 appears twice');
  });

  it('refuses a fill whose plot is not in the output', () => {
    const result = PineOutputSnapshot.safeParse({ ...snapshot, fills: [{ ...band, plotB: 99 }] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['fills', 0]);
  });

  it('refuses a linefill whose line is not in the output', () => {
    const result = PineOutputSnapshot.safeParse({
      ...snapshot,
      lines: [{ ...lineWithoutEnd(), id: 40 }],
      linefills: [{ id: 43, line1: 40, line2: 41, color: FILL_BLUE }],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['linefills', 0]);
  });

  it('carries a missing bar index as null, never as MISSING_INDEX', () => {
    expect(LineOutput.safeParse(lineWithoutEnd()).success).toBe(true);
    // `i64::MIN` is no safe integer, so it cannot stand in for "missing" on the wire.
    const sentinel = { ...lineWithoutEnd(), x2: -(2 ** 63) };
    expect(LineOutput.safeParse(sentinel).success).toBe(false);
  });

  it('refuses NaN and infinities where JSON has null', () => {
    expect(PlotOutput.safeParse({ ...fast, values: [Number.NaN, 1, 2] }).success).toBe(false);
    expect(PlotOutput.safeParse({ ...fast, histBase: Number.POSITIVE_INFINITY }).success).toBe(
      false,
    );
  });

  it('refuses colours outside 0xRRGGBBAA and unknown enum names', () => {
    expect(PlotOutput.safeParse({ ...fast, color: 0x1_0000_0000 }).success).toBe(false);
    expect(PlotOutput.safeParse({ ...fast, style: 'steplinebr' }).success).toBe(false);
    expect(LabelOutput.safeParse({ ...snapshot.labels[0], style: 'label_upper' }).success).toBe(
      false,
    );
  });

  it('reads sizes as a named constant or a point size', () => {
    for (const size of ['auto', 'tiny', 'small', 'normal', 'large', 'huge', { points: 65_535 }]) {
      expect(Size.parse(size)).toEqual(size);
    }
    for (const size of ['medium', { points: 0 }, { points: 65_536 }, { points: 1.5 }]) {
      expect(Size.safeParse(size).success, JSON.stringify(size)).toBe(false);
    }
  });
});

function lineWithoutEnd(): LineOutput {
  return {
    id: 41,
    x1: 1,
    y1: 10,
    x2: null,
    y2: null,
    color: BLUE,
    width: 1,
    style: 'solid',
    extend: 'none',
    timeAnchored: false,
    forceOverlay: false,
  };
}

const SAMPLES: Readonly<Record<ChannelType, { good: unknown[]; bad: unknown[] }>> = {
  // Integers, so that colour channels take them too.
  number: { good: [0, null, 0xffffffff], bad: ['1', true, Number.POSITIVE_INFINITY] },
  bool: { good: [true, false], bad: [null, 1] },
  text: { good: ['a', null], bad: [1, false] },
};

describe('series channels', () => {
  it('lists exactly the array fields of every series, with their element types', () => {
    const kinds: string[] = [];
    for (const option of SeriesTail.options) {
      const kind = option.shape.kind.value;
      kinds.push(kind);
      const channels: Readonly<Record<string, ChannelType>> = SERIES_CHANNELS[kind];
      const arrays = Object.entries(option.shape)
        .filter(([, field]) => field instanceof z.ZodArray)
        .map(([name]) => name);
      expect(arrays.sort(), kind).toEqual(Object.keys(channels).sort());
      for (const [name, type] of Object.entries(channels)) {
        const field = (option.shape as Readonly<Record<string, z.ZodType>>)[name];
        if (field === undefined) throw new Error(`${kind} has no ${name}`);
        expect(field.safeParse(SAMPLES[type].good).success, `${kind}.${name}`).toBe(true);
        for (const bad of SAMPLES[type].bad) {
          expect(field.safeParse([bad]).success, `${kind}.${name} ${String(bad)}`).toBe(false);
        }
      }
    }
    expect(kinds).toEqual([...SERIES_KINDS]);
  });

  it('names the same channels in the types as at run time', () => {
    type ArrayKeys<T> = {
      [P in keyof T]-?: T[P] extends readonly unknown[] ? P : never;
    }[keyof T];
    type Channels<K extends SeriesKind> = keyof (typeof SERIES_CHANNELS)[K];
    type TailOf<K extends SeriesKind> = Extract<SeriesTail, { kind: K }>;
    expectTypeOf<ArrayKeys<TailOf<'plot'>>>().toEqualTypeOf<Channels<'plot'>>();
    expectTypeOf<ArrayKeys<TailOf<'marker'>>>().toEqualTypeOf<Channels<'marker'>>();
    expectTypeOf<ArrayKeys<TailOf<'arrow'>>>().toEqualTypeOf<Channels<'arrow'>>();
    expectTypeOf<ArrayKeys<TailOf<'background'>>>().toEqualTypeOf<Channels<'background'>>();
    expectTypeOf<ArrayKeys<TailOf<'bar_color'>>>().toEqualTypeOf<Channels<'bar_color'>>();
    expectTypeOf<ArrayKeys<TailOf<'fill'>>>().toEqualTypeOf<Channels<'fill'>>();
    expectTypeOf<ArrayKeys<TailOf<'candle'>>>().toEqualTypeOf<Channels<'candle'>>();
  });

  it('switches over every series and drawing kind', () => {
    const tailKind = (tail: SeriesTail): SeriesKind => {
      switch (tail.kind) {
        case 'plot':
        case 'marker':
        case 'arrow':
        case 'background':
        case 'bar_color':
        case 'fill':
        case 'candle':
          return tail.kind;
        default:
          return tail satisfies never;
      }
    };
    const drawingKind = (drawing: DrawingUpsert): string => {
      switch (drawing.kind) {
        case 'hline':
        case 'line':
        case 'label':
        case 'box':
        case 'table':
        case 'linefill':
        case 'polyline':
          return drawing.kind;
        default:
          return drawing satisfies never;
      }
    };
    expect(tailKind(SeriesTail.parse({ ...fast, kind: 'plot', from: 0 }))).toBe('plot');
    expect(drawingKind(DrawingUpsert.parse({ ...table, kind: 'table' }))).toBe('table');
  });
});
