// Ported from DegenView src/pine/outputs/style_overrides.rs (GPL-3.0-only).
import {
  type CandleOutput,
  type ColorOutput,
  DISPLAY,
  type FillOutput,
  type HorizontalLine,
  type MarkerOutput,
  PineOutputSnapshot,
  type PlotOutput,
  type StyleRow,
} from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import {
  applyStyle,
  clearedStyle,
  hasStyleChanges,
  isHidden,
  overrideColor,
  overrideWidth,
  prunedStyle,
  settingStyle,
  styleHex,
  styleKey,
  styleRowId,
  styleRows,
} from './style.ts';

const DISPLAY_PANE = DISPLAY.pane;
const DISPLAY_ALL = DISPLAY.all;

/** `VisualOutput::default()`. */
function emptyOutput(): PineOutputSnapshot {
  return {
    overlay: false,
    barCount: 1,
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
}

function plot(id: number, color: number): PlotOutput {
  return {
    id,
    title: `Plot ${id}`,
    values: [1.0],
    color,
    lineWidth: 2,
    style: 'line',
    colors: [color],
    display: DISPLAY_ALL,
    histBase: 0.0,
    forceOverlay: false,
  };
}

function candleOutput(barStyle: boolean, editable: boolean): CandleOutput {
  return {
    id: 3,
    title: 'Smoothed',
    opens: [1.0],
    highs: [2.0],
    lows: [0.5],
    closes: [1.5],
    colors: [0x0000_ffff],
    wickColors: [0x00ff_00ff],
    borderColors: [0xff00_00ff],
    display: DISPLAY_ALL,
    barStyle,
    editable,
    forceOverlay: false,
  };
}

describe('style_overrides.rs', () => {
  it('apply_hides_recolors_and_thickens', () => {
    const output = emptyOutput();
    output.plots.push(plot(0, 0xff0000ff));
    output.plots.push(plot(1, 0x00ff00ff));

    const raw = {
      [styleKey('plot', 0, 'visible')]: 'false',
      [styleKey('plot', 1, 'color')]: '0000FFFF',
      [styleKey('plot', 1, 'width')]: '6',
    };
    const applied = applyStyle(raw, output);

    expect((applied.plots[0]?.display ?? DISPLAY_PANE) & DISPLAY_PANE).toBe(0);
    expect(applied.plots[1]?.color).toBe(0x0000ffff);
    expect(applied.plots[1]?.lineWidth).toBe(6);
  });

  it('width_is_clamped', () => {
    const raw = { [styleKey('plot', 0, 'width')]: '99' };
    expect(overrideWidth(raw, 'plot', 0)).toBe(20);
  });

  it('style_rows_skip_hidden_plots', () => {
    const output = emptyOutput();
    output.plots.push({ ...plot(0, 0xff0000ff), display: 0 }); // display.none
    output.plots.push(plot(1, 0x00ff00ff));

    const rows = styleRows(output);
    expect(rows.length).toBe(1);
    expect(rows[0]?.outputId).toBe(1);
    expect(rows[0]?.defaultColor).toBe(0x00ff00ff);
  });

  it('a_candle_offers_its_body_wick_and_border_a_bar_only_its_colour', () => {
    const output = emptyOutput();
    output.candles.push(candleOutput(false, true));
    const rows = styleRows(output);
    expect(rows.map((row) => row.kind)).toEqual(['candle', 'candleborder', 'candlewick']);
    const body = rows.find((row) => row.kind === 'candle');
    expect(body?.defaultColor).toBe(0x0000_ffff);
    expect(rows.some((row) => row.title === 'Smoothed wick')).toBe(true);
    const bars = emptyOutput();
    bars.candles.push(candleOutput(true, true));
    const barRows = styleRows(bars);
    expect(barRows.length).toBe(1);
    expect(barRows[0]?.kind).toBe('candle');
  });

  it('editable_false_keeps_a_candle_out_of_the_style_settings', () => {
    const output = emptyOutput();
    output.candles.push(candleOutput(false, false));
    expect(styleRows(output)).toEqual([]);
  });

  it('candle_parts_are_restyled_apart_and_a_bar_as_one_colour', () => {
    const output = emptyOutput();
    output.candles.push(candleOutput(false, true));
    const raw = {
      [styleKey('candlewick', 3, 'color')]: '11223344',
      [styleKey('candleborder', 3, 'visible')]: 'false',
    };
    const styled = applyStyle(raw, output).candles[0];
    expect(styled?.colors[0], 'the body is untouched').toBe(0x0000_ffff);
    expect(styled?.wickColors[0]).toBe(0x1122_3344);
    expect(styled?.borderColors[0]).toBeNull();

    const bars = emptyOutput();
    bars.candles.push(candleOutput(true, true));
    const barRaw = { [styleKey('candle', 3, 'color')]: 'AABBCCDD' };
    const bar = applyStyle(barRaw, bars).candles[0];
    expect(bar?.colors[0]).toBe(0xaabb_ccdd);
    expect(bar?.wickColors[0]).toBe(0xaabb_ccdd);
  });
});

// MARK: Beyond the Rust tests

const RED = 0xff00_00ff;
const GREEN = 0x00ff_00ff;
const CLEAR = 0x1234_5600;
const PICK = 0x1122_33ff;

function hline(id: number, title: string | null): HorizontalLine {
  return { id, value: 1, color: RED, title, style: 'dashed' };
}

function fill(id: number, colors: (number | null)[]): FillOutput {
  return {
    id,
    plotA: 0,
    plotB: 1,
    title: null,
    colors,
    gradientTops: colors.map(() => null),
    gradientBottoms: colors.map(() => null),
    gradientTopColors: colors.map(() => null),
    gradientBottomColors: colors.map(() => null),
  };
}

function marker(id: number, markerKind: MarkerOutput['markerKind']): MarkerOutput {
  return {
    id,
    markerKind,
    title: null,
    character: markerKind === 'character' ? '▲' : null,
    color: RED,
    location: 'above_bar',
    style: 'circle',
    size: 'auto',
    display: DISPLAY_ALL,
    forceOverlay: false,
    values: [true, false, true],
    prices: [1, 2, 3],
    colors: [RED, null, CLEAR],
    texts: [null, null, null],
    textColors: [GREEN, GREEN, GREEN],
  };
}

function colorOutput(id: number, title: string | null): ColorOutput {
  return { id, title, colors: [RED, CLEAR, null] };
}

/** A snapshot with one output of each styled kind, as a script makes them. */
function everyKind(): PineOutputSnapshot {
  const output = emptyOutput();
  output.barCount = 3;
  output.plots.push(
    { ...plot(0, RED), values: [1, 2, 3], colors: [RED, null, CLEAR] },
    { ...plot(1, GREEN), title: null, values: [1, 2, 3], colors: [GREEN, GREEN, GREEN] },
  );
  output.fills.push(fill(2, [RED, null, CLEAR]));
  output.hlines.push(hline(3, 'Zero'));
  output.markers.push(marker(4, 'shape'));
  output.candles.push({
    ...candleOutput(false, true),
    id: 5,
    opens: [1, null, 1],
    highs: [2, null, 2],
    lows: [0.5, null, 0.5],
    closes: [1.5, null, 1.5],
    colors: [RED, null, CLEAR],
    wickColors: [GREEN, null, CLEAR],
    borderColors: [RED, null, RED],
  });
  output.backgrounds.push(colorOutput(6, 'Trend'));
  output.barColors.push(colorOutput(7, null));
  output.arrows.push({
    id: 8,
    title: null,
    minHeight: 5,
    maxHeight: 100,
    display: DISPLAY_ALL,
    forceOverlay: false,
    values: [1, -1, null],
    upColors: [GREEN, GREEN, GREEN],
    downColors: [RED, RED, RED],
  });
  return PineOutputSnapshot.parse(output);
}

describe('applyStyle', () => {
  it('returns the snapshot itself when there are no overrides', () => {
    const snapshot = everyKind();
    const copy = structuredClone(snapshot);
    expect(applyStyle({}, snapshot)).toBe(snapshot);
    expect(snapshot).toEqual(copy);
  });

  it('never changes the snapshot it is given', () => {
    const snapshot = everyKind();
    const copy = structuredClone(snapshot);
    const raw: Record<string, string> = {};
    for (const [kind, id] of [
      ['plot', 0],
      ['fill', 2],
      ['hline', 3],
      ['marker', 4],
      ['candle', 5],
      ['candlewick', 5],
      ['candleborder', 5],
      ['bgcolor', 6],
      ['barcolor', 7],
    ] as const) {
      raw[styleKey(kind, id, 'color')] = '112233FF';
      raw[styleKey(kind, id, 'visible')] = 'false';
    }
    raw[styleKey('plot', 0, 'width')] = '4';
    applyStyle(raw, snapshot);
    expect(snapshot).toEqual(copy);
  });

  it('ignores keys and values it cannot read', () => {
    const snapshot = everyKind();
    const styled = applyStyle(
      {
        [styleKey('plot', 0, 'visible')]: 'no',
        [styleKey('plot', 0, 'color')]: 'red',
        [styleKey('plot', 0, 'width')]: '2.5',
        [styleKey('plot', 9, 'visible')]: 'false',
        'plot.1.colour': '112233FF',
        [styleKey('hline', 0, 'visible')]: 'false',
      },
      snapshot,
    );
    expect(styled).toEqual(snapshot);
  });

  it('recolours the visible colours of a plot and leaves na and transparent ones', () => {
    const styled = applyStyle({ [styleKey('plot', 0, 'color')]: '112233FF' }, everyKind());
    expect(styled.plots[0]).toMatchObject({ color: PICK, colors: [PICK, null, CLEAR] });
    expect(styled.plots[1]).toMatchObject({ color: GREEN, colors: [GREEN, GREEN, GREEN] });
    const clear = everyKind();
    clear.plots[0] = { ...plot(0, CLEAR), values: [1, 2, 3], colors: [CLEAR, CLEAR, CLEAR] };
    const kept = applyStyle({ [styleKey('plot', 0, 'color')]: '112233FF' }, clear);
    expect(kept.plots[0]?.color).toBe(CLEAR);
  });

  it('hides a plot by clearing its pane bit only, kept unsigned', () => {
    const snapshot = everyKind();
    const wide = {
      ...snapshot,
      plots: snapshot.plots.map((p) => ({ ...p, display: 0xffff_ffff })),
    };
    const styled = applyStyle({ [styleKey('plot', 1, 'visible')]: 'false' }, wide);
    expect(styled.plots.map((p) => p.display)).toEqual([0xffff_ffff, 0xffff_fffe]);
    expect(
      applyStyle({ [styleKey('plot', 0, 'visible')]: 'false' }, snapshot).plots[0]?.display,
    ).toBe(DISPLAY_ALL - DISPLAY_PANE);
  });

  it('thickens a plot', () => {
    const styled = applyStyle({ [styleKey('plot', 1, 'width')]: '3' }, everyKind());
    expect(styled.plots.map((p) => p.lineWidth)).toEqual([2, 3]);
  });

  it('drops a hidden level and recolours a level whatever its alpha', () => {
    const snapshot = everyKind();
    snapshot.hlines.push({ ...hline(9, null), color: CLEAR });
    const hidden = applyStyle({ [styleKey('hline', 3, 'visible')]: 'false' }, snapshot);
    expect(hidden.hlines.map((line) => line.id)).toEqual([9]);
    const recoloured = applyStyle(
      { [styleKey('hline', 3, 'color')]: '112233FF', [styleKey('hline', 9, 'color')]: '000000FF' },
      snapshot,
    );
    expect(recoloured.hlines.map((line) => line.color)).toEqual([PICK, 0x0000_00ff]);
  });

  it('drops a hidden fill and recolours the visible bars of one', () => {
    expect(applyStyle({ [styleKey('fill', 2, 'visible')]: 'false' }, everyKind()).fills).toEqual(
      [],
    );
    const styled = applyStyle({ [styleKey('fill', 2, 'color')]: '112233FF' }, everyKind());
    expect(styled.fills[0]?.colors).toEqual([PICK, null, CLEAR]);
  });

  it('hides a marker by its pane bit and recolours its shape, not its text', () => {
    const styled = applyStyle(
      { [styleKey('marker', 4, 'visible')]: 'false', [styleKey('marker', 4, 'color')]: '112233FF' },
      everyKind(),
    );
    expect(styled.markers[0]).toMatchObject({
      display: DISPLAY_ALL - DISPLAY_PANE,
      color: PICK,
      colors: [PICK, null, CLEAR],
      textColors: [GREEN, GREEN, GREEN],
    });
    const clear = everyKind();
    clear.markers[0] = { ...marker(4, 'shape'), color: CLEAR };
    expect(
      applyStyle({ [styleKey('marker', 4, 'color')]: '112233FF' }, clear).markers[0]?.color,
    ).toBe(CLEAR);
  });

  it('hides a candle by its pane bit and restyles its parts bar by bar', () => {
    const styled = applyStyle(
      {
        [styleKey('candle', 5, 'visible')]: 'false',
        [styleKey('candle', 5, 'color')]: '112233FF',
        [styleKey('candlewick', 5, 'visible')]: 'false',
        [styleKey('candleborder', 5, 'color')]: 'AABBCCFF',
      },
      everyKind(),
    );
    expect(styled.candles[0]).toMatchObject({
      display: DISPLAY_ALL - DISPLAY_PANE,
      colors: [PICK, null, CLEAR],
      wickColors: [null, null, null],
      borderColors: [0xaabb_ccff, null, 0xaabb_ccff],
    });
  });

  it("restyles a plotbar's wick and border with its body only", () => {
    const snapshot = everyKind();
    snapshot.candles[0] = { ...(snapshot.candles[0] as CandleOutput), barStyle: true };
    const styled = applyStyle(
      {
        [styleKey('candlewick', 5, 'visible')]: 'false',
        [styleKey('candleborder', 5, 'visible')]: 'false',
        [styleKey('candlewick', 5, 'color')]: 'AABBCCFF',
      },
      snapshot,
    );
    expect(styled.candles[0]).toEqual(snapshot.candles[0]);
    const body = applyStyle({ [styleKey('candle', 5, 'color')]: '112233FF' }, snapshot).candles[0];
    expect(body).toMatchObject({
      colors: [PICK, null, CLEAR],
      wickColors: [PICK, null, CLEAR],
      borderColors: [PICK, null, PICK],
    });
  });

  it('drops hidden backgrounds and bar colours and recolours the visible bars of the others', () => {
    const hidden = applyStyle(
      {
        [styleKey('bgcolor', 6, 'visible')]: 'false',
        [styleKey('barcolor', 7, 'visible')]: 'false',
      },
      everyKind(),
    );
    expect([hidden.backgrounds, hidden.barColors]).toEqual([[], []]);
    const styled = applyStyle(
      {
        [styleKey('bgcolor', 6, 'color')]: '112233FF',
        [styleKey('barcolor', 7, 'color')]: '000000FF',
      },
      everyKind(),
    );
    expect(styled.backgrounds[0]?.colors).toEqual([PICK, CLEAR, null]);
    expect(styled.barColors[0]?.colors).toEqual([0x0000_00ff, CLEAR, null]);
  });

  it('keys each kind apart: a choice for one kind leaves the same id of another', () => {
    const snapshot = everyKind();
    const styled = applyStyle(
      {
        [styleKey('barcolor', 6, 'visible')]: 'false',
        [styleKey('bgcolor', 7, 'visible')]: 'false',
        [styleKey('candle', 4, 'visible')]: 'false',
        [styleKey('marker', 5, 'visible')]: 'false',
        [styleKey('fill', 3, 'visible')]: 'false',
        [styleKey('hline', 2, 'visible')]: 'false',
        [styleKey('plot', 2, 'visible')]: 'false',
      },
      snapshot,
    );
    expect(styled).toEqual(snapshot);
  });

  it('leaves arrows and drawings as the script made them', () => {
    const snapshot = everyKind();
    const styled = applyStyle({ [styleKey('plot', 8, 'color')]: '112233FF' }, snapshot);
    expect(styled.arrows).toBe(snapshot.arrows);
  });
});

describe('reading overrides', () => {
  it('reads visible only as "false"', () => {
    for (const [value, hidden] of [
      ['false', true],
      ['False', false],
      ['true', false],
      ['', false],
    ] as const) {
      expect(isHidden({ 'plot.0.visible': value }, 'plot', 0)).toBe(hidden);
    }
    expect(isHidden({}, 'plot', 0)).toBe(false);
  });

  it('reads a colour as u32::from_str_radix(value, 16) does', () => {
    const color = (value: string) => overrideColor({ 'fill.2.color': value }, 'fill', 2);
    expect(color('AABBCCDD')).toBe(0xaabb_ccdd);
    expect(color('aabbccdd')).toBe(0xaabb_ccdd);
    expect(color('ff')).toBe(0xff);
    expect(color('+FF')).toBe(0xff);
    expect(color('0000000FFFFFFFF')).toBe(0xffff_ffff);
    expect(color('FFFFFFFF')).toBe(0xffff_ffff);
    expect(color('100000000')).toBeNull();
    expect(color('')).toBeNull();
    expect(color('+')).toBeNull();
    expect(color('-FF')).toBeNull();
    expect(color('#FF0000FF')).toBeNull();
    expect(color('FF FF')).toBeNull();
    expect(overrideColor({}, 'fill', 2)).toBeNull();
  });

  it('reads a width as value.parse::<usize>() does, then clamps it to 1–20', () => {
    const width = (value: string) => overrideWidth({ 'plot.1.width': value }, 'plot', 1);
    expect(width('6')).toBe(6);
    expect(width('+6')).toBe(6);
    expect(width('0')).toBe(1);
    expect(width('1')).toBe(1);
    expect(width('20')).toBe(20);
    expect(width('21')).toBe(20);
    expect(width('-1')).toBeNull();
    expect(width('2.5')).toBeNull();
    expect(width(' 2')).toBeNull();
    expect(width('')).toBeNull();
    expect(width('0x10')).toBeNull();
    expect(overrideWidth({}, 'plot', 1)).toBeNull();
  });
});

describe('style keys', () => {
  const row: StyleRow = {
    kind: 'candlewick',
    outputId: 5,
    title: 'Smoothed wick',
    defaultColor: null,
    defaultWidth: null,
  };

  it('spells a key <kind>.<outputId>.<attribute>', () => {
    expect(styleKey('candleborder', 12, 'visible')).toBe('candleborder.12.visible');
    expect(styleRowId(row)).toBe('candlewick.5');
  });

  it('sets an attribute, or removes it, without changing the overrides given', () => {
    const raw = { 'plot.1.color': '112233FF', 'plot.1.width': '3' };
    expect(settingStyle(raw, 'plot', 1, 'color', 'AABBCCDD')).toEqual({
      'plot.1.color': 'AABBCCDD',
      'plot.1.width': '3',
    });
    expect(settingStyle(raw, 'plot', 1, 'visible', 'false')).toEqual({
      'plot.1.color': '112233FF',
      'plot.1.width': '3',
      'plot.1.visible': 'false',
    });
    expect(settingStyle(raw, 'plot', 1, 'color', null)).toEqual({ 'plot.1.width': '3' });
    expect(settingStyle(raw, 'plot', 2, 'color', null)).toEqual(raw);
    expect(raw).toEqual({ 'plot.1.color': '112233FF', 'plot.1.width': '3' });
  });

  it("tells and clears a row's changes by its prefix, not a longer id", () => {
    const raw = { 'candlewick.5.color': '112233FF', 'candlewick.55.color': 'AABBCCFF' };
    expect(hasStyleChanges(raw, row)).toBe(true);
    expect(
      hasStyleChanges({ 'candlewick.55.color': 'AABBCCFF', 'candle.5.color': 'FF' }, row),
    ).toBe(false);
    expect(clearedStyle(raw, row)).toEqual({ 'candlewick.55.color': 'AABBCCFF' });
    expect(raw).toEqual({ 'candlewick.5.color': '112233FF', 'candlewick.55.color': 'AABBCCFF' });
  });

  it('prunes the overrides that belong to no row', () => {
    const plotRow: StyleRow = { ...row, kind: 'plot', outputId: 0 };
    const raw = {
      'candlewick.5.color': '112233FF',
      'plot.0.width': '3',
      'plot.01.width': '3',
      'candle.5.color': 'AABBCCFF',
    };
    expect(prunedStyle(raw, [row, plotRow])).toEqual({
      'candlewick.5.color': '112233FF',
      'plot.0.width': '3',
    });
    expect(prunedStyle(raw, [])).toEqual({});
  });

  it('writes a colour as eight upper-case hex digits', () => {
    expect(styleHex(0x1122_33ff)).toBe('112233FF');
    expect(styleHex(0xabcdef)).toBe('00ABCDEF');
    expect(styleHex(0)).toBe('00000000');
    expect(styleHex(0xffff_ffff)).toBe('FFFFFFFF');
  });
});

describe('styleRows', () => {
  it('lists every styled kind, ordered by output id, titled or numbered', () => {
    expect(styleRows(everyKind())).toEqual([
      { kind: 'plot', outputId: 0, title: 'Plot 0', defaultColor: RED, defaultWidth: 2 },
      { kind: 'plot', outputId: 1, title: 'Plot 2', defaultColor: GREEN, defaultWidth: 2 },
      { kind: 'fill', outputId: 2, title: 'Fill 1', defaultColor: RED, defaultWidth: null },
      { kind: 'hline', outputId: 3, title: 'Zero', defaultColor: RED, defaultWidth: null },
      { kind: 'marker', outputId: 4, title: 'Shape 1', defaultColor: RED, defaultWidth: null },
      { kind: 'candle', outputId: 5, title: 'Smoothed', defaultColor: RED, defaultWidth: null },
      {
        kind: 'candleborder',
        outputId: 5,
        title: 'Smoothed border',
        defaultColor: RED,
        defaultWidth: null,
      },
      {
        kind: 'candlewick',
        outputId: 5,
        title: 'Smoothed wick',
        defaultColor: GREEN,
        defaultWidth: null,
      },
      { kind: 'bgcolor', outputId: 6, title: 'Trend', defaultColor: RED, defaultWidth: null },
      {
        kind: 'barcolor',
        outputId: 7,
        title: 'Bar Color 1',
        defaultColor: RED,
        defaultWidth: null,
      },
    ]);
  });

  it('keeps the colour every visible bar shares, ignoring na and transparent bars', () => {
    const output = emptyOutput();
    output.barCount = 4;
    output.backgrounds.push({ id: 0, title: null, colors: [RED, null, CLEAR, RED] });
    output.backgrounds.push({ id: 1, title: null, colors: [CLEAR, null, CLEAR, null] });
    output.barColors.push({ id: 2, title: null, colors: [RED, GREEN, RED, RED] });
    output.fills.push(fill(3, [GREEN, GREEN, null, CLEAR]));
    expect(styleRows(output).map((row) => [row.title, row.defaultColor])).toEqual([
      ['Background 1', RED],
      ['Background 2', null],
      ['Bar Color 1', null],
      ['Fill 1', GREEN],
    ]);
  });

  it('gives a gradient fill no default colour', () => {
    const output = emptyOutput();
    output.barCount = 2;
    output.fills.push({
      ...fill(0, [GREEN, null]),
      gradientTops: [null, 2],
      gradientBottoms: [null, 1],
      gradientTopColors: [null, RED],
      gradientBottomColors: [null, GREEN],
    });
    expect(styleRows(output)[0]?.defaultColor).toBeNull();
  });

  it('offers a width for the plot styles that draw a line', () => {
    const output = emptyOutput();
    const styles = [
      'line',
      'stepline',
      'histogram',
      'columns',
      'area',
      'circles',
      'cross',
      'stepline_diamond',
    ] as const;
    for (const [id, style] of styles.entries()) {
      output.plots.push({ ...plot(id, RED), style, lineWidth: 3 });
    }
    expect(styleRows(output).map((row) => [row.title, row.defaultWidth])).toEqual([
      ['Plot 0', 3],
      ['Plot 1', 3],
      ['Plot 2', null],
      ['Plot 3', null],
      ['Plot 4', null],
      ['Plot 5', 3],
      ['Plot 6', 3],
      ['Plot 7', 3],
    ]);
  });

  it('numbers untitled outputs per kind, counting the titled ones and in the order made', () => {
    const output = emptyOutput();
    output.plots.push({ ...plot(4, RED), title: 'Fast' }, { ...plot(6, RED), title: '' });
    output.hlines.push(hline(1, null), hline(2, ''), hline(3, 'Mid'), hline(5, null));
    output.markers.push(marker(0, 'character'), { ...marker(7, 'shape'), title: 'Cross' });
    expect(styleRows(output).map((row) => [row.outputId, row.title])).toEqual([
      [0, 'Character 1'],
      [1, 'Level 1'],
      [2, 'Level 2'],
      [3, 'Mid'],
      [4, 'Fast'],
      [5, 'Level 4'],
      [6, 'Plot 2'],
      [7, 'Cross'],
    ]);
  });

  it('leaves out markers and candles the script keeps off the pane', () => {
    const output = emptyOutput();
    output.markers.push({ ...marker(0, 'shape'), display: DISPLAY_ALL - DISPLAY_PANE });
    output.candles.push({ ...candleOutput(true, true), display: DISPLAY.dataWindow });
    output.plots.push({ ...plot(1, RED), display: DISPLAY.statusLine });
    expect(styleRows(output)).toEqual([]);
  });

  it("names an untitled candle's parts by number, a bar series 'Bars'", () => {
    const output = emptyOutput();
    output.candles.push(
      { ...candleOutput(false, true), id: 0, title: null },
      { ...candleOutput(false, true), id: 1, title: '' },
      { ...candleOutput(true, true), id: 2, title: null },
    );
    expect(styleRows(output).map((row) => [row.kind, row.title])).toEqual([
      ['candle', 'Candles 1'],
      ['candleborder', 'Candle Border 1'],
      ['candlewick', 'Candle Wick 1'],
      ['candle', 'Candles 2'],
      ['candleborder', 'Candle Border 2'],
      ['candlewick', 'Candle Wick 2'],
      ['candle', 'Bars 3'],
    ]);
  });

  it('is empty for a snapshot with nothing to style', () => {
    expect(styleRows(emptyOutput())).toEqual([]);
  });
});
