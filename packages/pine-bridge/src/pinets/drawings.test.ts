import {
  BoxOutput,
  LabelOutput,
  LinefillOutput,
  LineOutput,
  PolylineOutput,
  TableOutput,
} from '@md/protocol/pine';
import type { Context } from 'pinets';
import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR, OPAQUE_BLACK } from './convert.ts';
import { indexOf, mapDrawings } from './drawings.ts';
import { createDrawingIds, type DrawingIdKind, type DrawingIdState } from './ids.ts';

function idsWith(entries: readonly (readonly [DrawingIdKind, number, number])[]): DrawingIdState {
  const state = createDrawingIds();
  for (const [kind, pinetsId, mappedId] of entries) {
    state.ids[kind].set(pinetsId, mappedId);
  }
  return state;
}

function fakePlotsContext(plots: Record<string, unknown>): Context {
  return { plots } as unknown as Context;
}

function bucket(items: readonly unknown[]): { data: [{ value: readonly unknown[] }] } {
  return { data: [{ value: items }] };
}

describe('indexOf (time to bar index)', () => {
  const open = [1_000, 2_000, 3_000, 4_000];
  const step = 1_000;

  it('maps timestamps inside the bar range to the largest index with open[i] <= t', () => {
    expect(indexOf(1_000, open, step)).toBe(0);
    expect(indexOf(1_500, open, step)).toBe(0);
    expect(indexOf(1_999, open, step)).toBe(0);
    expect(indexOf(2_000, open, step)).toBe(1);
    expect(indexOf(2_999, open, step)).toBe(1);
    expect(indexOf(3_000, open, step)).toBe(2);
    expect(indexOf(3_999, open, step)).toBe(2);
  });

  it('maps timestamps at or past the last bar using last + round((t - open[last]) / step)', () => {
    expect(indexOf(4_000, open, step)).toBe(3);
    expect(indexOf(4_499, open, step)).toBe(3);
    expect(indexOf(4_500, open, step)).toBe(4);
    expect(indexOf(5_000, open, step)).toBe(4);
    expect(indexOf(6_200, open, step)).toBe(5);
    expect(indexOf(6_800, open, step)).toBe(6);
  });

  it('maps timestamps before the first bar using -ceil((open[0] - t) / step)', () => {
    expect(indexOf(999, open, step)).toBe(-1);
    expect(indexOf(0, open, step)).toBe(-1);
    expect(indexOf(-1, open, step)).toBe(-2);
    expect(indexOf(-1_000, open, step)).toBe(-2);
    expect(indexOf(-1_001, open, step)).toBe(-3);
  });

  it('handles non-finite timestamps, empty bars, single bar, and non-positive step', () => {
    expect(indexOf(Number.NaN, open, step)).toBeNull();
    expect(indexOf(Number.POSITIVE_INFINITY, open, step)).toBeNull();
    expect(indexOf(null, open, step)).toBeNull();
    expect(indexOf(undefined, open, step)).toBeNull();
    expect(indexOf(1_000, [], step)).toBeNull();
    expect(indexOf(1_000, [1_000], step)).toBe(0);
    expect(indexOf(1_600, [1_000], step)).toBe(1);
    expect(indexOf(500, [1_000], step)).toBe(-1);
    expect(indexOf(5_000, open, 0)).toBeNull();
    expect(indexOf(500, open, -100)).toBeNull();
  });
});

describe('mapDrawings', () => {
  const open = [10_000, 20_000, 30_000];
  const barMs = 10_000;

  it('maps labels including defaults, na colors, numeric sizes, overlay bucket, time-anchoring, and deletion', () => {
    const ids = idsWith([
      ['label', 1, 20],
      ['label', 2, 10],
      ['label', 3, 30],
    ]);
    const ctx = fakePlotsContext({
      __labels__: bucket([
        {
          id: 1,
          x: null,
          y: Number.NaN,
          text: undefined,
          xloc: 'bi',
          yloc: 'ab',
          color: '',
          textcolor: '',
          style: 'style_arrowdown',
          size: undefined,
          textalign: 'left',
          tooltip: '',
          force_overlay: false,
          _deleted: false,
        },
        {
          id: 3,
          x: 1,
          y: 100,
          text: 'Deleted',
          _deleted: true,
        },
      ]),
      __labels_overlay__: bucket([
        {
          id: 2,
          x: 25_000,
          y: 105.5,
          text: 'Timed',
          xloc: 'bt',
          yloc: 'pr',
          color: null,
          textcolor: '#FFFFFF',
          style: 'style_circle',
          size: 12,
          textalign: 'right',
          tooltip: 'Hint',
          force_overlay: true,
          _deleted: false,
        },
      ]),
    });

    const mapped = mapDrawings({ ctx, ids, barOpenTimes: open, barMs });
    expect(mapped.labels).toEqual([
      {
        id: 10,
        x: 1,
        y: 105.5,
        text: 'Timed',
        color: null,
        textColor: 0xffff_ffff,
        style: 'circle',
        size: { points: 12 },
        tooltip: 'Hint',
        textAlign: 'right',
        yloc: 'price',
        timeAnchored: true,
        forceOverlay: true,
      },
      {
        id: 20,
        x: null,
        y: null,
        text: '',
        color: DEFAULT_COLOR,
        textColor: OPAQUE_BLACK,
        style: 'arrow_down',
        size: 'normal',
        tooltip: null,
        textAlign: 'left',
        yloc: 'above_bar',
        timeAnchored: false,
        forceOverlay: false,
      },
    ]);
    for (const label of mapped.labels) expect(LabelOutput.parse(label)).toEqual(label);
  });

  it('maps lines and drops linefills whose line1 or line2 is missing or deleted', () => {
    const ids = idsWith([
      ['line', 10, 100],
      ['line', 11, 101],
      ['line', 12, 102],
      ['linefill', 20, 200],
      ['linefill', 21, 201],
      ['linefill', 22, 202],
    ]);
    const ctx = fakePlotsContext({
      __lines__: bucket([
        {
          id: 10,
          x1: 10_000,
          y1: 99,
          x2: 40_000,
          y2: 101,
          xloc: 'bt',
          color: '',
          width: undefined,
          style: 'style_dashed',
          extend: 'r',
          force_overlay: false,
          _deleted: false,
        },
        {
          id: 11,
          x1: 0,
          y1: 90,
          x2: 2,
          y2: 95,
          xloc: 'bi',
          color: '#089981',
          width: 3,
          style: 'style_arrow_both',
          extend: 'none',
          force_overlay: false,
          _deleted: false,
        },
        {
          id: 12,
          x1: 0,
          y1: 80,
          x2: 2,
          y2: 80,
          _deleted: true,
        },
      ]),
      __linefills__: bucket([
        { id: 20, line1: { id: 10 }, line2: { id: 11 }, color: '#4CAF5026', _deleted: false },
        // line 12 was deleted -> dropped
        { id: 21, line1: { id: 10 }, line2: { id: 12 }, color: '#4CAF5026', _deleted: false },
        // line 999 does not exist -> dropped
        { id: 22, line1: { id: 999 }, line2: { id: 11 }, color: '', _deleted: false },
      ]),
    });

    const mapped = mapDrawings({ ctx, ids, barOpenTimes: open, barMs });
    expect(mapped.lines).toEqual([
      {
        id: 100,
        x1: 0,
        y1: 99,
        x2: 3,
        y2: 101,
        color: DEFAULT_COLOR,
        width: 1,
        style: 'dashed',
        extend: 'right',
        timeAnchored: true,
        forceOverlay: false,
      },
      {
        id: 101,
        x1: 0,
        y1: 90,
        x2: 2,
        y2: 95,
        color: 0x0899_81ff,
        width: 3,
        style: 'arrow_both',
        extend: 'none',
        timeAnchored: false,
        forceOverlay: false,
      },
    ]);
    expect(mapped.linefills).toEqual([
      {
        id: 200,
        line1: 100,
        line2: 101,
        color: 0x4caf_5026,
      },
    ]);
    for (const line of mapped.lines) expect(LineOutput.parse(line)).toEqual(line);
    for (const fill of mapped.linefills) expect(LinefillOutput.parse(fill)).toEqual(fill);
  });

  it('maps boxes with default colors, na background, alignment, and textSize defaulting to auto', () => {
    const ids = idsWith([['box', 5, 50]]);
    const ctx = fakePlotsContext({
      __boxes__: bucket([
        {
          id: 5,
          left: 10_000,
          top: 110,
          right: 30_000,
          bottom: 100,
          xloc: 'bt',
          border_color: '',
          border_width: undefined,
          bgcolor: null,
          border_style: 'style_dotted',
          extend: 'b',
          text: 'Zone',
          text_color: '',
          text_size: undefined,
          text_halign: 'right',
          text_valign: 'top',
          force_overlay: true,
          _deleted: false,
        },
      ]),
    });

    const mapped = mapDrawings({ ctx, ids, barOpenTimes: open, barMs });
    expect(mapped.boxes).toEqual([
      {
        id: 50,
        left: 0,
        top: 110,
        right: 2,
        bottom: 100,
        borderColor: DEFAULT_COLOR,
        borderWidth: 1,
        backgroundColor: null,
        borderStyle: 'dotted',
        extend: 'both',
        text: 'Zone',
        textColor: OPAQUE_BLACK,
        textSize: 'auto',
        textHorizontalAlign: 'right',
        textVerticalAlign: 'top',
        timeAnchored: true,
        forceOverlay: true,
      },
    ]);
    expect(BoxOutput.parse(mapped.boxes[0])).toEqual(mapped.boxes[0]);
  });

  it('maps tables row-first, skips null and _merged cells, and applies merges spans', () => {
    const ids = idsWith([['table', 6, 60]]);
    const ctx = fakePlotsContext({
      __tables__: bucket([
        {
          id: 6,
          position: 'bottom_left',
          columns: 3,
          rows: 2,
          bgcolor: '',
          border_color: '#787B8680',
          border_width: 1,
          frame_color: '',
          frame_width: undefined,
          force_overlay: false,
          _deleted: false,
          cells: [
            [
              {
                text: 'Header',
                text_color: '#FFFFFF',
                bgcolor: '',
                text_size: undefined,
                text_halign: 'center',
                text_valign: 'center',
                width: 0,
                height: 0,
                tooltip: '',
                _merged: false,
              },
              { text: '', _merged: true },
              { text: '', _merged: true },
            ],
            [
              {
                text: 'Val',
                text_color: '',
                bgcolor: '#F2364566',
                text_size: 10,
                text_halign: 'left',
                text_valign: 'bottom',
                width: 8,
                height: 4,
                tooltip: 'Cell tip',
                _merged: false,
              },
              null,
              {
                text: 'Span',
                text_color: '#FFFFFF',
                bgcolor: null,
                text_size: 'tiny',
                text_halign: 'right',
                text_valign: 'top',
                width: Number.NaN,
                height: undefined,
                tooltip: '',
                _merged: false,
              },
            ],
          ],
          merges: [
            { startCol: 0, startRow: 0, endCol: 2, endRow: 0 },
            { startCol: 2, startRow: 1, endCol: 2, endRow: 2 },
          ],
        },
      ]),
    });

    const mapped = mapDrawings({ ctx, ids, barOpenTimes: open, barMs });
    expect(mapped.tables).toEqual([
      {
        id: 60,
        position: 'bottom_left',
        columns: 3,
        rows: 2,
        backgroundColor: null,
        borderColor: 0x787b_8680,
        borderWidth: 1,
        frameColor: null,
        frameWidth: 0,
        forceOverlay: false,
        cells: [
          {
            column: 0,
            row: 0,
            text: 'Header',
            textColor: 0xffff_ffff,
            backgroundColor: null,
            textSize: 'normal',
            columnSpan: 3,
            rowSpan: 1,
            textHorizontalAlign: 'center',
            textVerticalAlign: 'center',
            width: 0,
            height: 0,
            tooltip: null,
          },
          {
            column: 0,
            row: 1,
            text: 'Val',
            textColor: OPAQUE_BLACK,
            backgroundColor: 0xf236_4566,
            textSize: { points: 10 },
            columnSpan: 1,
            rowSpan: 1,
            textHorizontalAlign: 'left',
            textVerticalAlign: 'bottom',
            width: 8,
            height: 4,
            tooltip: 'Cell tip',
          },
          {
            column: 2,
            row: 1,
            text: 'Span',
            textColor: 0xffff_ffff,
            backgroundColor: null,
            textSize: 'tiny',
            columnSpan: 1,
            rowSpan: 2,
            textHorizontalAlign: 'right',
            textVerticalAlign: 'top',
            width: 0,
            height: 0,
            tooltip: null,
          },
        ],
      },
    ]);
    expect(TableOutput.parse(mapped.tables[0])).toEqual(mapped.tables[0]);
  });

  it('maps polylines for bi/bt xloc, falls back to indexOf(time) when index is absent, and drops incomplete points', () => {
    const ids = idsWith([
      ['polyline', 1, 70],
      ['polyline', 2, 71],
    ]);
    const ctx = fakePlotsContext({
      __polylines__: bucket([
        {
          id: 1,
          xloc: 'bi',
          closed: false,
          curved: true,
          line_color: '',
          fill_color: '',
          line_style: 'style_dashed',
          line_width: undefined,
          force_overlay: false,
          _deleted: false,
          points: [
            { index: 1, price: 100 },
            { index: null, time: 30_000, price: 105 },
            { index: Number.NaN, price: 102 },
            { index: 2, price: Number.NaN },
          ],
        },
        {
          id: 2,
          xloc: 'bt',
          closed: true,
          curved: false,
          line_color: '#FF9800',
          fill_color: '#FF980033',
          line_style: 'style_dotted',
          line_width: 2,
          force_overlay: true,
          _deleted: false,
          points: [
            { index: 99, time: 10_000, price: 90 },
            { index: 99, time: 20_000, price: 95 },
            { index: 99, time: null, price: 98 },
          ],
        },
      ]),
    });

    const mapped = mapDrawings({ ctx, ids, barOpenTimes: open, barMs });
    expect(mapped.polylines).toEqual([
      {
        id: 70,
        points: [
          { index: 1, price: 100 },
          { index: 2, price: 105 },
        ],
        closed: false,
        lineColor: DEFAULT_COLOR,
        fillColor: null,
        style: 'dashed',
        width: 1,
        curved: true,
        forceOverlay: false,
      },
      {
        id: 71,
        points: [
          { index: 0, price: 90 },
          { index: 1, price: 95 },
        ],
        closed: true,
        lineColor: 0xff98_00ff,
        fillColor: 0xff98_0033,
        style: 'dotted',
        width: 2,
        curved: false,
        forceOverlay: true,
      },
    ]);
    for (const poly of mapped.polylines) expect(PolylineOutput.parse(poly)).toEqual(poly);
  });
});
