import { PackedColor } from '@md/protocol/base';
import {
  BarCoordinate,
  DISPLAY,
  DisplayMask,
  HorizontalLine,
  LabelStyle,
  LineExtend,
  LineOutput,
  LineStyle,
  MarkerLocation,
  MarkerShape,
  NAMED_SIZES,
  OptionalColor,
  PineNumber,
  PlotStyle,
  Size,
  TABLE_POSITIONS,
  TablePosition,
  TEXT_ALIGNS,
  TextAlign,
  YLocation,
} from '@md/protocol/pine';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import {
  barIndex,
  CANDLE_DOWN,
  CANDLE_UP,
  DEFAULT_COLOR,
  DEFAULT_RED,
  displayMask,
  finiteOrNull,
  flooredInt,
  hlineStyle,
  labelStyle,
  lineExtend,
  lineStyle,
  markerLocation,
  markerShape,
  NAMED_COLORS,
  OPAQUE_BLACK,
  packColor,
  plotStyle,
  size,
  tablePosition,
  textAlign,
  timeAnchored,
  yLocation,
} from './convert.ts';

const EXPECTED_PALETTE: readonly (readonly [string, number])[] = [
  ['aqua', 0x00bc_d4ff],
  ['black', 0x363a_45ff],
  ['blue', 0x2962_ffff],
  ['fuchsia', 0xe040_fbff],
  ['gray', 0x787b_86ff],
  ['green', 0x4caf_50ff],
  ['lime', 0x00e6_76ff],
  ['maroon', 0x880e_4fff],
  ['navy', 0x311b_92ff],
  ['olive', 0x8080_00ff],
  ['orange', 0xff98_00ff],
  ['purple', 0x9c27_b0ff],
  ['red', 0xf236_45ff],
  ['silver', 0xb2b5_beff],
  ['teal', 0x0899_81ff],
  ['white', 0xffff_ffff],
  ['yellow', 0xfdd8_35ff],
];

const optionalColorArb = fc.option(fc.integer({ min: 0, max: 0xffff_ffff }), { nil: null });
const sizeFallbackArb: fc.Arbitrary<Size> = fc.oneof(
  fc.constantFrom(...NAMED_SIZES),
  fc.integer({ min: 1, max: 0xffff }).map((points) => ({ points })),
);
const textAlignArb: fc.Arbitrary<TextAlign> = fc.constantFrom(...TEXT_ALIGNS);
const nonNegativeSafeIntArb = fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER });

describe('colour constants', () => {
  it('exports the §4.d DegenView defaults', () => {
    expect(DEFAULT_COLOR).toBe(0x2196_f3ff);
    expect(OPAQUE_BLACK).toBe(0x0000_00ff);
    expect(DEFAULT_RED).toBe(0xf236_45ff);
    expect(CANDLE_UP).toBe(0x26a6_9aff);
    expect(CANDLE_DOWN).toBe(0xef53_50ff);
    for (const c of [DEFAULT_COLOR, OPAQUE_BLACK, DEFAULT_RED, CANDLE_UP, CANDLE_DOWN]) {
      expect(PackedColor.parse(c)).toBe(c);
    }
  });

  it('exports the 17-colour PineTS palette', () => {
    expect(Object.keys(NAMED_COLORS)).toHaveLength(17);
    for (const [name, expected] of EXPECTED_PALETTE) {
      expect(NAMED_COLORS[name]).toBe(expected);
      expect(PackedColor.parse(NAMED_COLORS[name])).toBe(expected);
    }
  });
});

describe('packColor', () => {
  // Worked examples from docs/pine-ts.md §4.d
  it('packs worked example #F23645 to 4063643135 (0xF23645FF)', () => {
    expect(packColor('#F23645', null)).toBe(4_063_643_135);
    expect(packColor('#F23645', null)).toBe(0xf236_45ff);
  });

  it('packs worked example #F236454D to 0xF236454D', () => {
    expect(packColor('#F236454D', null)).toBe(0xf236_454d);
  });

  it('packs worked example rgba(255, 0, 0, 0.3) to 0xFF00004D', () => {
    expect(packColor('rgba(255, 0, 0, 0.3)', null)).toBe(0xff00_004d);
  });

  it('packs worked example rgb(1, 2, 3) to 0x010203FF', () => {
    expect(packColor('rgb(1, 2, 3)', null)).toBe(0x0102_03ff);
  });

  it('parses lower-, upper-, and mixed-case 6- and 8-digit hex strings', () => {
    expect(packColor('#f23645', null)).toBe(0xf236_45ff);
    expect(packColor('#f236454d', null)).toBe(0xf236_454d);
    expect(packColor('#AbCdEf', null)).toBe(0xabcd_efff);
    expect(packColor('#aBcDeF01', null)).toBe(0xabcd_ef01);
    expect(packColor('#000000', null)).toBe(0x0000_00ff);
    expect(packColor('#00000000', null)).toBe(0x0000_0000);
    expect(packColor('#ffffff', null)).toBe(0xffff_ffff);
    expect(packColor('#ffffffff', null)).toBe(0xffff_ffff);
  });

  it('rejects malformed hex strings', () => {
    for (const bad of ['#fff', '#ffff', '#12345', '#1234567', '#123456789', '#GGGGGG', 'F23645']) {
      expect(packColor(bad, DEFAULT_COLOR)).toBeNull();
    }
  });

  it('resolves all 17 named colours without and with the color. prefix', () => {
    for (const [name, expected] of EXPECTED_PALETTE) {
      expect(packColor(name, null)).toBe(expected);
      expect(packColor(`color.${name}`, null)).toBe(expected);
    }
  });

  it('rejects unknown colour names and prototype property names', () => {
    for (const bad of [
      'unknown',
      'color.unknown',
      'color.',
      'color.color.red',
      'RED',
      'constructor',
      'toString',
      '__proto__',
      'color.constructor',
      'color.toString',
    ]) {
      expect(packColor(bad, DEFAULT_COLOR)).toBeNull();
    }
  });

  it('clamps and truncates rgb/rgba channels and clamps/rounds alpha', () => {
    expect(packColor('rgb( -10 , 300 , 12.9 )', null)).toBe(0x00ff_0cff);
    expect(packColor('rgb(-0.9, 255.9, 0.4)', null)).toBe(0x00ff_00ff);
    expect(packColor('rgba(10.8, 20.2, 30.9, 0)', null)).toBe(0x0a14_1e00);
    expect(packColor('rgba(10, 20, 30, 1)', null)).toBe(0x0a14_1eff);
    expect(packColor('rgba(10, 20, 30, -0.5)', null)).toBe(0x0a14_1e00);
    expect(packColor('rgba(10, 20, 30, 1.5)', null)).toBe(0x0a14_1eff);
    expect(packColor('rgba(10, 20, 30, 0.5)', null)).toBe(0x0a14_1e80);
    expect(packColor('rgba(255, 0, 0, .3)', null)).toBe(0xff00_004d);
    expect(packColor('RGB(1, 2, 3)', null)).toBe(0x0102_03ff);
    expect(packColor('RGBA(255, 0, 0, 0.3)', null)).toBe(0xff00_004d);
  });

  it('rejects malformed rgb/rgba strings', () => {
    for (const bad of [
      'rgb(1, 2)',
      'rgb(1, 2, 3, 1)',
      'rgba(1, 2, 3)',
      'rgba(1, 2, 3, 1, 1)',
      'rgb(1, , 3)',
      'rgb(NaN, 0, 0)',
      'rgb(Infinity, 0, 0)',
      'rgba(1, 2, 3, NaN)',
      'rgba(1, 2, 3, Infinity)',
      'rgb(1e999, 0, 0)',
      'rgb(0x10, 0, 0)',
      'rgb(1px, 2, 3)',
      'rgb(1, 2, 3) trailing',
    ]) {
      expect(packColor(bad, DEFAULT_COLOR)).toBeNull();
    }
  });

  it('returns fallback for empty string and undefined', () => {
    expect(packColor('', DEFAULT_COLOR)).toBe(DEFAULT_COLOR);
    expect(packColor('', null)).toBeNull();
    expect(packColor(undefined, DEFAULT_COLOR)).toBe(DEFAULT_COLOR);
    expect(packColor(undefined, null)).toBeNull();
  });

  it('returns null for whitespace-only, null, NaN, numbers, booleans, and objects', () => {
    const throwingObj = {
      toString() {
        throw new Error('must not coerce');
      },
    };
    for (const bad of [
      '   ',
      null,
      Number.NaN,
      0,
      42,
      0xff00_00ff,
      Number.POSITIVE_INFINITY,
      true,
      false,
      {},
      [],
      throwingObj,
      Symbol('c'),
    ]) {
      expect(packColor(bad, DEFAULT_COLOR)).toBeNull();
    }
  });

  it('property: never throws and always satisfies OptionalColor', () => {
    fc.assert(
      fc.property(fc.anything(), optionalColorArb, (value, fallback) => {
        const result = packColor(value, fallback);
        expect(OptionalColor.parse(result)).toBe(result);
      }),
    );
  });
});

describe('plotStyle', () => {
  const cases: readonly (readonly [string, PlotStyle])[] = [
    ['style_line', 'line'],
    ['style_linebr', 'line'],
    ['style_stepline', 'stepline'],
    ['style_steplinebr', 'stepline'],
    ['style_stepline_diamond', 'stepline_diamond'],
    ['style_histogram', 'histogram'],
    ['style_columns', 'columns'],
    ['style_area', 'area'],
    ['style_areabr', 'area'],
    ['style_circles', 'circles'],
    ['style_cross', 'cross'],
  ];

  it.each(cases)('maps %s to %s', (input, expected) => {
    expect(plotStyle(input)).toBe(expected);
  });

  it('falls back to line for anything else', () => {
    for (const other of ['', 'line', 'unknown', 'constructor', null, undefined, 0, {}]) {
      expect(plotStyle(other)).toBe('line');
    }
  });

  it('property: never throws and always satisfies PlotStyle', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = plotStyle(value);
        expect(PlotStyle.parse(result)).toBe(result);
      }),
    );
  });
});

describe('markerShape', () => {
  const cases: readonly (readonly [string, MarkerShape])[] = [
    ['shape_xcross', 'xcross'],
    ['shape_cross', 'cross'],
    ['shape_circle', 'circle'],
    ['shape_triangle_up', 'triangle_up'],
    ['shape_triangle_down', 'triangle_down'],
    ['shape_flag', 'flag'],
    ['shape_arrow_up', 'arrow_up'],
    ['shape_arrow_down', 'arrow_down'],
    ['shape_label_up', 'label_up'],
    ['shape_label_down', 'label_down'],
    ['shape_square', 'square'],
    ['shape_diamond', 'diamond'],
  ];

  it.each(cases)('maps %s to %s', (input, expected) => {
    expect(markerShape(input)).toBe(expected);
  });

  it('falls back to triangle_up for anything else', () => {
    for (const other of ['', 'circle', 'shape_unknown', 'toString', null, undefined, 1, {}]) {
      expect(markerShape(other)).toBe('triangle_up');
    }
  });

  it('property: never throws and always satisfies MarkerShape', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = markerShape(value);
        expect(MarkerShape.parse(result)).toBe(result);
      }),
    );
  });
});

describe('markerLocation', () => {
  const cases: readonly (readonly [string, MarkerLocation])[] = [
    ['AboveBar', 'above_bar'],
    ['BelowBar', 'below_bar'],
    ['Top', 'top'],
    ['Bottom', 'bottom'],
    ['Absolute', 'absolute'],
  ];

  it.each(cases)('maps %s to %s', (input, expected) => {
    expect(markerLocation(input)).toBe(expected);
  });

  it('falls back to above_bar for anything else', () => {
    for (const other of ['', 'above_bar', 'top', 'unknown', null, undefined, 0, {}]) {
      expect(markerLocation(other)).toBe('above_bar');
    }
  });

  it('property: never throws and always satisfies MarkerLocation', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = markerLocation(value);
        expect(MarkerLocation.parse(result)).toBe(result);
      }),
    );
  });
});

describe('size', () => {
  it.each(NAMED_SIZES)('maps named size %s to itself', (name) => {
    expect(size(name, 'auto')).toBe(name);
    expect(size(name, 'normal')).toBe(name);
  });

  it('maps finite numbers to clamped rounded points', () => {
    expect(size(14, 'normal')).toEqual({ points: 14 });
    expect(size(14.5, 'normal')).toEqual({ points: 15 });
    expect(size(14.4, 'normal')).toEqual({ points: 14 });
    expect(size(0, 'normal')).toEqual({ points: 1 });
    expect(size(-50, 'normal')).toEqual({ points: 1 });
    expect(size(0.4, 'normal')).toEqual({ points: 1 });
    expect(size(65_535, 'normal')).toEqual({ points: 65_535 });
    expect(size(65_536, 'normal')).toEqual({ points: 65_535 });
    expect(size(Number.MAX_VALUE, 'normal')).toEqual({ points: 65_535 });
  });

  it('returns fallback for anything else', () => {
    for (const other of [
      '',
      '14',
      'medium',
      'constructor',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      null,
      undefined,
      {},
    ]) {
      expect(size(other, 'auto')).toBe('auto');
      expect(size(other, { points: 12 })).toEqual({ points: 12 });
    }
  });

  it('property: never throws and always satisfies Size', () => {
    fc.assert(
      fc.property(fc.anything(), sizeFallbackArb, (value, fallback) => {
        const result = size(value, fallback);
        expect(Size.parse(result)).toEqual(result);
      }),
    );
  });
});

describe('displayMask', () => {
  // Worked examples from docs/pine-ts.md §4.d
  it('maps worked example all to 15', () => {
    expect(displayMask('all')).toBe(DISPLAY.all);
    expect(displayMask('all')).toBe(15);
  });

  it('maps worked example none to 0', () => {
    expect(displayMask('none')).toBe(0);
  });

  it('maps worked example panedata_window to 3', () => {
    expect(displayMask('panedata_window')).toBe(3);
  });

  it('maps each individual token to its protocol bit', () => {
    expect(displayMask('pane')).toBe(DISPLAY.pane);
    expect(displayMask('data_window')).toBe(DISPLAY.dataWindow);
    expect(displayMask('price_scale')).toBe(DISPLAY.priceScale);
    expect(displayMask('status_line')).toBe(DISPLAY.statusLine);
  });

  it('combines concatenated tokens, short-circuits on all, and stops at unknown remainder', () => {
    expect(displayMask('paneprice_scalestatus_linedata_window')).toBe(15);
    expect(displayMask('price_scalestatus_line')).toBe(DISPLAY.priceScale | DISPLAY.statusLine);
    expect(displayMask('nonepane')).toBe(DISPLAY.pane);
    expect(displayMask('panenone')).toBe(DISPLAY.pane);
    expect(displayMask('paneall')).toBe(DISPLAY.all);
    expect(displayMask('allgarbage')).toBe(DISPLAY.all);
    expect(displayMask('pane+data_window')).toBe(DISPLAY.pane);
    expect(displayMask('paneunknownstatus_line')).toBe(DISPLAY.pane);
    expect(displayMask('')).toBe(0);
    expect(displayMask('unknown')).toBe(0);
  });

  it('returns 15 (DISPLAY.all) when value is not a string', () => {
    for (const nonString of [undefined, null, 0, 15, Number.NaN, true, {}, []]) {
      expect(displayMask(nonString)).toBe(DISPLAY.all);
    }
  });

  it('property: never throws and always satisfies DisplayMask', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = displayMask(value);
        expect(DisplayMask.parse(result)).toBe(result);
      }),
    );
  });
});

describe('timeAnchored', () => {
  it('returns true for bt and false for bi and anything else', () => {
    expect(timeAnchored('bt')).toBe(true);
    expect(timeAnchored('bi')).toBe(false);
    for (const other of ['', 'BT', 'bar_time', null, undefined, true, 1, {}]) {
      expect(timeAnchored(other)).toBe(false);
    }
  });

  it('property: never throws and always satisfies LineOutput.shape.timeAnchored', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = timeAnchored(value);
        expect(LineOutput.shape.timeAnchored.parse(result)).toBe(result);
      }),
    );
  });
});

describe('yLocation', () => {
  const cases: readonly (readonly [string, YLocation])[] = [
    ['pr', 'price'],
    ['ab', 'above_bar'],
    ['bl', 'below_bar'],
  ];

  it.each(cases)('maps %s to %s', (input, expected) => {
    expect(yLocation(input)).toBe(expected);
  });

  it('falls back to price for anything else', () => {
    for (const other of ['', 'above_bar', 'AB', 'unknown', null, undefined, 0, {}]) {
      expect(yLocation(other)).toBe('price');
    }
  });

  it('property: never throws and always satisfies YLocation', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = yLocation(value);
        expect(YLocation.parse(result)).toBe(result);
      }),
    );
  });
});

describe('textAlign', () => {
  it.each(TEXT_ALIGNS)('maps %s to itself', (align) => {
    expect(textAlign(align, 'center')).toBe(align);
    expect(textAlign(align, 'left')).toBe(align);
  });

  it('returns fallback for anything else', () => {
    for (const other of ['', 'LEFT', 'middle', 'toString', null, undefined, 0, {}]) {
      expect(textAlign(other, 'center')).toBe('center');
      expect(textAlign(other, 'right')).toBe('right');
    }
  });

  it('property: never throws and always satisfies TextAlign', () => {
    fc.assert(
      fc.property(fc.anything(), textAlignArb, (value, fallback) => {
        const result = textAlign(value, fallback);
        expect(TextAlign.parse(result)).toBe(result);
      }),
    );
  });
});

describe('lineExtend', () => {
  const cases: readonly (readonly [string, LineExtend])[] = [
    ['n', 'none'],
    ['none', 'none'],
    ['l', 'left'],
    ['r', 'right'],
    ['b', 'both'],
  ];

  it.each(cases)('maps %s to %s', (input, expected) => {
    expect(lineExtend(input)).toBe(expected);
  });

  it('falls back to none for anything else', () => {
    for (const other of ['', 'left', 'right', 'both', 'L', null, undefined, 0, {}]) {
      expect(lineExtend(other)).toBe('none');
    }
  });

  it('property: never throws and always satisfies LineExtend', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = lineExtend(value);
        expect(LineExtend.parse(result)).toBe(result);
      }),
    );
  });
});

describe('lineStyle', () => {
  const cases: readonly (readonly [string, LineStyle])[] = [
    ['style_solid', 'solid'],
    ['style_dotted', 'dotted'],
    ['style_dashed', 'dashed'],
    ['style_arrow_left', 'arrow_left'],
    ['style_arrow_right', 'arrow_right'],
    ['style_arrow_both', 'arrow_both'],
  ];

  it.each(cases)('maps %s to %s', (input, expected) => {
    expect(lineStyle(input)).toBe(expected);
  });

  it('falls back to solid for anything else', () => {
    for (const other of ['', 'solid', 'dashed', 'unknown', null, undefined, 0, {}]) {
      expect(lineStyle(other)).toBe('solid');
    }
  });

  it('property: never throws and always satisfies LineStyle', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = lineStyle(value);
        expect(LineStyle.parse(result)).toBe(result);
      }),
    );
  });
});

describe('hlineStyle', () => {
  const cases: readonly (readonly [string, LineStyle])[] = [
    ['solid', 'solid'],
    ['dotted', 'dotted'],
    ['dashed', 'dashed'],
  ];

  it.each(cases)('maps %s to %s', (input, expected) => {
    expect(hlineStyle(input)).toBe(expected);
  });

  it('falls back to dashed for arrow styles, style_ prefixed names, and anything else', () => {
    for (const other of [
      '',
      'style_solid',
      'style_dotted',
      'arrow_left',
      'arrow_right',
      'arrow_both',
      'unknown',
      null,
      undefined,
      0,
      {},
    ]) {
      expect(hlineStyle(other)).toBe('dashed');
    }
  });

  it('property: never throws and always satisfies HorizontalLine style (solid, dotted or dashed)', () => {
    const allowed = new Set<LineStyle>(['solid', 'dotted', 'dashed']);
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = hlineStyle(value);
        expect(HorizontalLine.shape.style.parse(result)).toBe(result);
        expect(allowed.has(result)).toBe(true);
      }),
    );
  });
});

describe('labelStyle', () => {
  const cases: readonly (readonly [string, LabelStyle])[] = [
    ['style_none', 'none'],
    ['style_label_down', 'label_down'],
    ['style_label_up', 'label_up'],
    ['style_label_left', 'label_left'],
    ['style_label_right', 'label_right'],
    ['style_label_center', 'label_center'],
    ['style_label_lower_left', 'label_lower_left'],
    ['style_label_lower_right', 'label_lower_right'],
    ['style_label_upper_left', 'label_upper_left'],
    ['style_label_upper_right', 'label_upper_right'],
    ['style_circle', 'circle'],
    ['style_square', 'square'],
    ['style_diamond', 'diamond'],
    ['style_cross', 'cross'],
    ['style_xcross', 'xcross'],
    ['style_flag', 'flag'],
    ['style_triangleup', 'triangle_up'],
    ['style_triangledown', 'triangle_down'],
    ['style_arrowup', 'arrow_up'],
    ['style_arrowdown', 'arrow_down'],
    ['style_text_outline', 'text_outline'],
  ];

  it.each(cases)('maps %s to %s', (input, expected) => {
    expect(labelStyle(input)).toBe(expected);
  });

  it('falls back to label_down for anything else', () => {
    for (const other of [
      '',
      'label_up',
      'style_triangle_up',
      'style_arrow_down',
      'unknown',
      null,
      undefined,
      0,
      {},
    ]) {
      expect(labelStyle(other)).toBe('label_down');
    }
  });

  it('property: never throws and always satisfies LabelStyle', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = labelStyle(value);
        expect(LabelStyle.parse(result)).toBe(result);
      }),
    );
  });
});

describe('tablePosition', () => {
  it.each(TABLE_POSITIONS)('maps %s to itself', (pos) => {
    expect(tablePosition(pos)).toBe(pos);
  });

  it('falls back to top_right for anything else', () => {
    for (const other of ['', 'TOP_LEFT', 'center', 'constructor', null, undefined, 0, {}]) {
      expect(tablePosition(other)).toBe('top_right');
    }
  });

  it('property: never throws and always satisfies TablePosition', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = tablePosition(value);
        expect(TablePosition.parse(result)).toBe(result);
      }),
    );
  });
});

describe('finiteOrNull', () => {
  it('returns finite numbers as-is', () => {
    expect(finiteOrNull(0)).toBe(0);
    expect(finiteOrNull(-0)).toBe(-0);
    expect(finiteOrNull(42.5)).toBe(42.5);
    expect(finiteOrNull(-123.456)).toBe(-123.456);
    expect(finiteOrNull(Number.MAX_VALUE)).toBe(Number.MAX_VALUE);
  });

  it('returns null for NaN, infinities, null, undefined, and non-numbers', () => {
    for (const other of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      null,
      undefined,
      '42',
      '',
      true,
      {},
      [],
    ]) {
      expect(finiteOrNull(other)).toBeNull();
    }
  });

  it('property: never throws and always satisfies PineNumber', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = finiteOrNull(value);
        expect(PineNumber.parse(result)).toBe(result);
      }),
    );
  });
});

describe('barIndex', () => {
  it('truncates finite numbers toward zero and saturates to safe-integer bounds', () => {
    expect(barIndex(0)).toBe(0);
    expect(barIndex(-0.5)).toBe(0);
    expect(barIndex(0.9)).toBe(0);
    expect(barIndex(151.9)).toBe(151);
    expect(barIndex(-12.7)).toBe(-12);
    expect(barIndex(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    expect(barIndex(Number.MIN_SAFE_INTEGER)).toBe(Number.MIN_SAFE_INTEGER);
    expect(barIndex(Number.MAX_VALUE)).toBe(Number.MAX_SAFE_INTEGER);
    expect(barIndex(-Number.MAX_VALUE)).toBe(Number.MIN_SAFE_INTEGER);
  });

  it('returns null for NaN, infinities, null, undefined, and non-numbers', () => {
    for (const other of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      null,
      undefined,
      '10',
      '',
      false,
      {},
    ]) {
      expect(barIndex(other)).toBeNull();
    }
  });

  it('property: never throws and always satisfies BarCoordinate', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = barIndex(value);
        expect(BarCoordinate.parse(result)).toBe(result);
      }),
    );
  });
});

describe('flooredInt', () => {
  it('truncates finite numbers, floors at 0, and saturates at MAX_SAFE_INTEGER', () => {
    expect(flooredInt(3.9, 1)).toBe(3);
    expect(flooredInt(0, 1)).toBe(0);
    expect(flooredInt(-0.5, 1)).toBe(0);
    expect(flooredInt(-10, 1)).toBe(0);
    expect(flooredInt(Number.MAX_SAFE_INTEGER, 1)).toBe(Number.MAX_SAFE_INTEGER);
    expect(flooredInt(Number.MAX_VALUE, 1)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('returns fallback for NaN, infinities, null, undefined, and non-numbers', () => {
    for (const other of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      null,
      undefined,
      '2',
      '',
      true,
      {},
    ]) {
      expect(flooredInt(other, 1)).toBe(1);
      expect(flooredInt(other, 0)).toBe(0);
    }
  });

  it('property: never throws and always satisfies non-negative safe int schema', () => {
    fc.assert(
      fc.property(fc.anything(), nonNegativeSafeIntArb, (value, fallback) => {
        const result = flooredInt(value, fallback);
        expect(LineOutput.shape.width.parse(result)).toBe(result);
      }),
    );
  });
});
