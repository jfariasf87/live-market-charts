// Ported from DegenView src/ui/pine/chart_render.rs (GPL-3.0-only).
// The drawing-object and tooltip tests of chart_render.rs, on DegenView's test layer (a 200 by
// 100 plot, 20 px slots, `y = 200 - price`), then what each kind puts on the canvas.
//
// Skipped from DegenView src/pine/outputs/drawings/tests.rs, all 11 (`line_new_plain_and_point_forms`,
// `line_setters_and_getters`, `label_style_defaults_and_keeps_existing_on_unknown`,
// `box_and_table_round_trip`, `table_cell_out_of_bounds_is_pine4013`, `chart_point_from_index_and_now`,
// `polyline_collects_known_points`, `handles_covers_namespaces`,
// `force_overlay_is_recorded_on_every_drawing_that_takes_it`,
// `force_overlay_binds_by_position_and_in_the_point_forms`, `copies_keep_force_overlay`): they call
// the Pine runtime's `line.*`, `label.*`, `box.*`, `table.*` and `polyline.*` functions on a
// `RuntimeState`, which runs inside the engine (the PineTS adapter); none paints, lays out or
// hovers. The chart reads only their outputs, as `@md/protocol/pine` carries them.
import type {
  BoxOutput,
  Decoded,
  LabelOutput,
  LabelStyle,
  LineOutput,
  PolylineOutput,
  TableCell,
  TableOutput,
} from '@md/protocol/pine';
import { LABEL_STYLES } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { RecordingContext } from '../../api/index.ts';
import { gather } from '../../engine/testing.ts';
import { contains } from '../../hit/index.ts';
import { drawMarkerShape } from '../series/paint.ts';
import { emptyPineOutput } from '../store-adapter/testing.ts';
import { cellRect, rectCenter } from './geometry.ts';
import {
  type HoverTarget,
  hasTooltips,
  hoverTargets,
  hoverTargetsInOrder,
  LABEL_PADDING,
  LABEL_POINTER,
  labelY,
  paintBoxes,
  paintLabels,
  paintLinefills,
  paintLines,
  paintPolylines,
  paintTables,
  tablePlacements,
  tableTargets,
  targetAt,
} from './paint.ts';
import {
  candles,
  empty,
  filledPaths,
  layer,
  record,
  shapesDrawn,
  tipCell,
  tipLabel,
  tipTable,
  xOf,
  yOf,
} from './testing.ts';

function lineOutput(overrides: Partial<LineOutput> = {}): Decoded<LineOutput> {
  return {
    id: 1,
    x1: 0,
    y1: 100,
    x2: 4,
    y2: 110,
    color: 0x00ff00ff,
    width: 2,
    style: 'arrow_both',
    extend: 'right',
    timeAnchored: false,
    forceOverlay: false,
    ...overrides,
  };
}

function boxOutput(overrides: Partial<BoxOutput> = {}): Decoded<BoxOutput> {
  return {
    id: 1,
    left: 1,
    top: 120,
    right: 3,
    bottom: 105,
    borderColor: 0xffff00ff,
    borderWidth: 1,
    backgroundColor: 0x0000ff40,
    borderStyle: 'dashed',
    extend: 'none',
    text: 'zone',
    textColor: 0xffffffff,
    textSize: 'small',
    textHorizontalAlign: 'left',
    textVerticalAlign: 'top',
    timeAnchored: false,
    forceOverlay: false,
    ...overrides,
  };
}

function labelOutput(overrides: Partial<LabelOutput> = {}): Decoded<LabelOutput> {
  return {
    id: 1,
    x: 2,
    y: 108,
    text: 'hi',
    color: 0xff0000ff,
    textColor: 0xffffffff,
    style: 'label_down',
    size: 'normal',
    tooltip: null,
    textAlign: 'center',
    yloc: 'price',
    timeAnchored: false,
    forceOverlay: false,
    ...overrides,
  };
}

function polylineOutput(overrides: Partial<PolylineOutput> = {}): Decoded<PolylineOutput> {
  return {
    id: 0,
    points: [
      { index: 0, price: 100 },
      { index: 2, price: 150 },
      { index: 4, price: 120 },
    ],
    closed: false,
    lineColor: 0x00ff00ff,
    fillColor: null,
    style: 'solid',
    width: 2,
    curved: false,
    forceOverlay: false,
    ...overrides,
  };
}

function cellOf(column: number, row: number, overrides: Partial<TableCell> = {}): TableCell {
  return { ...tipCell(column, `c${column}${row}`, null), row, ...overrides };
}

function tableOutput(overrides: Partial<TableOutput> = {}): Decoded<TableOutput> {
  return {
    id: 0,
    position: 'top_right',
    columns: 2,
    rows: 1,
    backgroundColor: 0x102030ff,
    borderColor: 0xffffffff,
    borderWidth: 1,
    frameColor: 0xffffffff,
    frameWidth: 1,
    cells: [],
    forceOverlay: false,
    ...overrides,
  };
}

describe('Pine drawing objects (DegenView src/ui/pine/chart_render.rs)', () => {
  it('drawings_paint_and_incomplete_ones_are_skipped', () => {
    const bars = candles(5);
    const output = emptyPineOutput({
      ...empty(),
      lines: [
        lineOutput(),
        lineOutput({ id: 2, x1: null, width: 1, style: 'solid', extend: 'none' }),
      ],
      boxes: [boxOutput()],
      labels: [labelOutput()],
    });
    const target = layer(output, bars);
    // The line and its heads.
    expect(shapesDrawn((ctx) => paintLines(ctx, target))).toBeGreaterThanOrEqual(2);
    // Fill, dashed border, text.
    expect(shapesDrawn((ctx) => paintBoxes(ctx, target))).toBeGreaterThanOrEqual(3);
    // Bubble, pointer, text.
    expect(shapesDrawn((ctx) => paintLabels(ctx, target))).toBeGreaterThanOrEqual(2);
    const incomplete = emptyPineOutput({ ...empty(), lines: [output.lines[1] ?? lineOutput()] });
    expect(shapesDrawn((ctx) => paintLines(ctx, layer(incomplete, bars)))).toBe(0);
  });

  it('a_label_above_or_below_its_bar_sits_at_the_bars_high_or_low', () => {
    const bars = candles(3);
    const label = (yloc: LabelOutput['yloc'], price: number | null) =>
      labelOutput({ x: 1, y: price, text: 'go', yloc });
    // The price is ignored (here it is `na`) once the label hangs off its bar.
    const labels = [label('above_bar', null), label('below_bar', null), label('price', 120)];
    const output = emptyPineOutput({ ...empty(3), labels });
    const target = layer(output, bars);
    const high = yOf(106);
    const low = yOf(96);
    const [above, below, priced] = labels as [
      Decoded<LabelOutput>,
      Decoded<LabelOutput>,
      Decoded<LabelOutput>,
    ];
    expect(labelY(target, above)).toBe(high - 8);
    expect(labelY(target, below)).toBe(low + 8);
    expect(labelY(target, priced)).toBe(yOf(120));
    // All three labels draw: bubble, pointer and text each.
    expect(shapesDrawn((ctx) => paintLabels(ctx, target))).toBeGreaterThanOrEqual(6);
    // A bar that is not on screen has no high to hang from.
    expect(labelY(target, { ...above, x: 40 })).toBeNull();
    // Nor has one after the bars in view when the chart is scrolled back, though it is held.
    const scrolled = layer(emptyPineOutput({ ...empty(5), labels }), candles(5), {
      end: 3,
      tail: 2,
    });
    expect(labelY(scrolled, { ...above, x: 3 })).toBeNull();
    expect(labelY(scrolled, { ...above, x: 2 })).toBe(yOf(107) - 8);
    // In a script pane the label pins to the edge of the pane.
    const pane = layer(output, bars, { inPane: true });
    expect(labelY(pane, above)).toBe(pane.plot.y + 8);
    expect(labelY(pane, below)).toBe(pane.plot.y + pane.plot.height - 8);
  });

  it('tables_pin_inside_the_plot_and_draw_cells', () => {
    const output = emptyPineOutput({
      ...empty(3),
      tables: [
        tableOutput({
          cells: [
            { ...tipCell(0, 'RSI', null) },
            { ...tipCell(1, '55', null), backgroundColor: 0x000000ff },
          ],
        }),
      ],
    });
    const target = layer(output, candles(3));
    // Background, a cell background, two texts, one separator, the frame.
    expect(shapesDrawn((ctx) => paintTables(ctx, target))).toBeGreaterThanOrEqual(5);
  });
});

describe('Pine tooltips (DegenView src/ui/pine/chart_render.rs)', () => {
  it('hover_targets_are_the_labels_and_cells_that_have_a_tooltip', () => {
    const bars = candles(5);
    const output = emptyPineOutput({
      ...empty(),
      labels: [
        tipLabel(2, 150, 'a', 'first\nsecond'),
        tipLabel(3, 150, 'b', null),
        tipLabel(4, 150, 'c', ''),
        // Below the plot (y of 150 is 50; y of 50 is 150, past its bottom of 100).
        tipLabel(1, 50, 'd', 'off screen'),
      ],
      tables: [tipTable([tipCell(0, 'x', null), tipCell(1, 'y', 'cell tip')])],
    });
    const target = layer(output, bars);
    expect(hasTooltips(output)).toBe(true);
    const ctx = new RecordingContext();
    const placed = tablePlacements(ctx, target).map(({ table, layout, origin }) =>
      cellRect(layout, table.cells[1] ?? tipCell(1, '', null), origin),
    );
    const targets = hoverTargets(ctx, target);
    // In drawing order.
    expect(targets.map((tip) => tip.text)).toEqual(['first\nsecond', 'cell tip']);
    // A cell's target is the cell drawn.
    const cell = targets[1]?.rect;
    const drawn = placed[0];
    expect(cell).toBeDefined();
    expect(drawn).toBeDefined();
    if (cell === undefined || drawn === undefined) return;
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      expect(cell[key], key).toBeCloseTo(drawn[key], 9);
    }
    const label = targets[0]?.rect ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(contains(label, xOf(2), 50 - 12)).toBe(true);
    const plot = target.plot;
    expect(label.x >= plot.x && label.y >= plot.y).toBe(true);
    expect(label.x + label.width <= plot.x + plot.width).toBe(true);
    expect(label.y + label.height <= plot.y + plot.height).toBe(true);
  });

  it('nothing_without_a_tooltip_is_measured', () => {
    const output = emptyPineOutput({
      ...empty(),
      labels: [tipLabel(2, 150, 'a', null)],
      tables: [tipTable([tipCell(0, 'x', null)])],
    });
    const target = layer(output, candles(5));
    expect(hasTooltips(output)).toBe(false);
    const ctx = new RecordingContext();
    expect(hoverTargets(ctx, target)).toEqual([]);
    // Across scripts nothing is even measured.
    const measuring = new RecordingContext();
    expect(hoverTargetsInOrder([[target, false]], measuring)).toEqual([]);
    expect(measuring.displayList().filter((op) => op.op === 'measureText')).toEqual([]);
  });

  it('the_pointer_finds_the_target_drawn_on_top', () => {
    const tip = (min: [number, number], max: [number, number], text: string): HoverTarget => ({
      rect: { x: min[0], y: min[1], width: max[0] - min[0], height: max[1] - min[1] },
      text,
    });
    const targets = [tip([0, 0], [50, 50], 'label'), tip([40, 40], [90, 90], 'cell')];
    const at = (x: number, y: number) => targetAt(targets, { x, y })?.text ?? null;
    expect(at(10, 10)).toBe('label');
    // The later one is on top.
    expect(at(45, 45)).toBe('cell');
    expect(at(80, 80)).toBe('cell');
    expect(at(95, 95)).toBeNull();
  });

  it('a_table_of_an_earlier_script_is_hovered_over_a_label_of_a_later_one', () => {
    const bars = candles(5);
    const ctx = new RecordingContext();
    // Script A has the table, script B a label that sits on its cell.
    const a = emptyPineOutput({
      ...empty(),
      tables: [tipTable([tipCell(0, 'x', null), tipCell(1, 'y', 'cell of A')])],
    });
    const cell = tableTargets(ctx, layer(a, bars))[0]?.rect;
    expect(cell).toBeDefined();
    if (cell === undefined) return;
    const centreY = rectCenter(cell).y;
    const b = emptyPineOutput({
      ...empty(),
      labels: [{ ...tipLabel(9, 200 - centreY, 'L', 'label of B'), style: 'label_center' }],
    });
    const over = { x: xOf(9), y: centreY };
    // The label is over the cell.
    expect(contains(cell, over.x, over.y)).toBe(true);
    const hovered = (layers: readonly (readonly [typeof a, boolean])[]) =>
      targetAt(
        hoverTargetsInOrder(
          layers.map(([pine, behind]) => [layer(pine, bars), behind] as const),
          ctx,
        ),
        over,
      )?.text ?? null;
    // The frame paints every label, then every table: A's table is on top of B's label.
    expect(
      hovered([
        [a, false],
        [b, false],
      ]),
    ).toBe('cell of A');
    // Whichever order the scripts are in.
    expect(
      hovered([
        [b, false],
        [a, false],
      ]),
    ).toBe('cell of A');
    // A script behind the chart is painted first: its label is under another's label.
    const c = emptyPineOutput({
      ...empty(),
      labels: [{ ...tipLabel(9, 200 - centreY, 'U', 'label behind'), style: 'label_center' }],
    });
    expect(
      hovered([
        [b, false],
        [c, true],
      ]),
    ).toBe('label of B');
    // A label behind the chart is under the others whichever layer comes first.
    expect(
      hovered([
        [c, true],
        [b, false],
      ]),
    ).toBe('label of B');
  });

  it('the_pointer_of_a_filled_bubble_is_hovered_and_an_unfilled_one_has_none', () => {
    const bars = candles(5);
    const ctx = new RecordingContext();
    const filled = emptyPineOutput({ ...empty(), labels: [tipLabel(2, 150, 'a', 'tip')] });
    const anchor = { x: xOf(2), y: yOf(150) };
    const nearTheTip = { x: anchor.x, y: anchor.y - 1 };
    const onTheStem = (pine: typeof filled) =>
      targetAt(hoverTargets(ctx, layer(pine, bars)), nearTheTip) !== null;
    // The stem just above the anchor is part of the label.
    expect(onTheStem(filled)).toBe(true);
    // No fill: only the text is drawn, so only the text is hovered.
    const textOnly = emptyPineOutput({
      ...empty(),
      labels: [{ ...tipLabel(2, 150, 'a', 'tip'), color: null }],
    });
    expect(onTheStem(textOnly)).toBe(false);
    const body = hoverTargets(ctx, layer(textOnly, bars))[0]?.rect;
    expect(body).toBeDefined();
    // The body ends above the pointer.
    expect((body?.y ?? 0) + (body?.height ?? 0)).toBeLessThan(anchor.y - 1);
  });
});

describe('What each drawing object puts on the canvas', () => {
  const bars = candles(5);
  const draw = (paint: (ctx: RecordingContext) => void) => {
    const list = record(paint);
    return { list, drawn: gather(list), fills: filledPaths(list) };
  };

  it('a line extended right runs on along its slope to the plot edge, its heads at its own ends', () => {
    const target = layer(emptyPineOutput({ ...empty(), lines: [lineOutput()] }), bars);
    const { drawn, fills } = draw((ctx) => paintLines(ctx, target));
    // From (10, 100) to (90, 90): a slope of -1/8, so at x = 200 it is at 90 - 110/8.
    expect(drawn.segments).toEqual([
      { from: [10, 100], to: [200, 76.25], color: '#00ff00', width: 2, dash: [] },
    ]);
    // Arrowheads 10 px long (2 × width + 6), 4 px either side, at both ends of the line itself.
    expect(fills).toHaveLength(2);
    expect(fills[0]?.points[0]).toEqual([10, 100]);
    expect(fills[1]?.points[0]).toEqual([90, 90]);
    const [, left, right] = fills[1]?.points ?? [];
    const length = Math.hypot(80, 10);
    const baseX = 90 - (80 / length) * 10;
    expect(((left?.[0] ?? 0) + (right?.[0] ?? 0)) / 2).toBeCloseTo(baseX, 3);
    expect(
      Math.hypot((left?.[0] ?? 0) - (right?.[0] ?? 0), (left?.[1] ?? 0) - (right?.[1] ?? 0)),
    ).toBeCloseTo(8, 3);
  });

  it('a line extended left reaches the plot left edge, and both ways both edges', () => {
    const left = layer(
      emptyPineOutput({ ...empty(), lines: [lineOutput({ style: 'solid', extend: 'left' })] }),
      bars,
    );
    expect(gather(record((ctx) => paintLines(ctx, left))).segments[0]).toMatchObject({
      from: [0, 101.25],
      to: [90, 90],
    });
    const both = layer(
      emptyPineOutput({ ...empty(), lines: [lineOutput({ style: 'solid', extend: 'both' })] }),
      bars,
    );
    expect(gather(record((ctx) => paintLines(ctx, both))).segments[0]).toMatchObject({
      from: [0, 101.25],
      to: [200, 76.25],
    });
  });

  it('each line style picks its dashes and its heads; a zero width draws one pixel', () => {
    const styled = (style: LineOutput['style'], width = 1) => {
      const target = layer(
        emptyPineOutput({ ...empty(), lines: [lineOutput({ style, width, extend: 'none' })] }),
        bars,
      );
      const list = record((ctx) => paintLines(ctx, target));
      return { segment: gather(list).segments[0], heads: filledPaths(list) };
    };
    expect(styled('dashed').segment?.dash).toEqual([6, 4]);
    expect(styled('dotted').segment?.dash).toEqual([1, 3]);
    expect(styled('solid').heads).toEqual([]);
    expect(styled('arrow_left').heads.map((head) => head.points[0])).toEqual([[10, 100]]);
    expect(styled('arrow_right').heads.map((head) => head.points[0])).toEqual([[90, 90]]);
    expect(styled('solid', 0).segment?.width).toBe(1);
    // A zero width draws as one, its heads too.
    expect(styled('arrow_right', 0).heads).toEqual(styled('arrow_right', 1).heads);
    expect(styled('solid', 4).segment?.width).toBe(4);
  });

  it('a transparent line draws nothing', () => {
    const target = layer(
      emptyPineOutput({ ...empty(), lines: [lineOutput({ color: 0x00ff0000 })] }),
      bars,
    );
    expect(shapesDrawn((ctx) => paintLines(ctx, target))).toBe(0);
  });

  it('a box fills its rectangle, strokes its border in its style and writes its text at its corner', () => {
    const target = layer(emptyPineOutput({ ...empty(), boxes: [boxOutput()] }), bars);
    const { drawn, list } = draw((ctx) => paintBoxes(ctx, target));
    // Bars 1 to 3 (x 30 to 70), prices 120 to 105 (y 80 to 95).
    expect(drawn.rects).toEqual([{ x: 30, y: 80, width: 40, height: 15, fill: '#0000ff40' }]);
    expect(drawn.segments.map((s) => [s.from, s.to])).toEqual([
      [
        [30, 80],
        [70, 80],
      ],
      [
        [70, 80],
        [70, 95],
      ],
      [
        [70, 95],
        [30, 95],
      ],
      [
        [30, 95],
        [30, 80],
      ],
    ]);
    expect(drawn.segments.every((s) => s.dash.join() === '6,4' && s.color === '#ffff00')).toBe(
      true,
    );
    // `size.small` is 10 px: the text's top-left sits 4 px in from the box's, clipped to the box.
    expect(drawn.texts).toEqual([
      expect.objectContaining({ text: 'zone', x: 34, y: 92, font: '10px Inter', align: 'left' }),
    ]);
    const clip = list.findIndex((op) => op.op === 'clip');
    const rect = list[clip - 1];
    expect(rect).toEqual({ op: 'rect', args: [30, 80, 40, 15] });
  });

  it('box text aligns right and bottom, or centre, with its lines lined up the same way', () => {
    const placed = (box: Partial<BoxOutput>) =>
      gather(
        record((ctx) =>
          paintBoxes(ctx, layer(emptyPineOutput({ ...empty(), boxes: [boxOutput(box)] }), bars)),
        ),
      ).texts;
    const bottomRight = placed({
      text: 'ab\nc',
      textHorizontalAlign: 'right',
      textVerticalAlign: 'bottom',
    });
    // Two rows of 10 px end 4 px above the bottom (95): rows at 71 and 81, baselines 8 below.
    expect(bottomRight.map((t) => [t.text, t.x, t.y, t.align])).toEqual([
      ['ab', 66, 79, 'right'],
      ['c', 66, 89, 'right'],
    ]);
    const centred = placed({ textHorizontalAlign: 'center', textVerticalAlign: 'center' });
    expect(centred.map((t) => [t.x, t.y, t.align])).toEqual([[50, 87.5 - 5 + 8, 'center']]);
    expect(placed({ textColor: 0xffffff00 })).toEqual([]);
    expect(placed({ text: '' })).toEqual([]);
  });

  it('a box extended runs two plot widths past the plot, and one with no border or fill draws only text', () => {
    const extended = gather(
      record((ctx) =>
        paintBoxes(
          ctx,
          layer(emptyPineOutput({ ...empty(), boxes: [boxOutput({ extend: 'both' })] }), bars),
        ),
      ),
    );
    expect(extended.rects[0]).toMatchObject({ x: 30 - 400, width: 40 + 800 });
    const bare = gather(
      record((ctx) =>
        paintBoxes(
          ctx,
          layer(
            emptyPineOutput({
              ...empty(),
              boxes: [boxOutput({ borderColor: null, backgroundColor: null })],
            }),
            bars,
          ),
        ),
      ),
    );
    expect([bare.rects, bare.segments, bare.texts.length]).toEqual([[], [], 1]);
  });

  it('a polyline strokes through its points; closed, it returns to its first and fills inside', () => {
    const open = draw((ctx) =>
      paintPolylines(
        ctx,
        layer(emptyPineOutput({ ...empty(), polylines: [polylineOutput()] }), bars),
      ),
    );
    expect(open.drawn.segments.map((s) => [s.from, s.to])).toEqual([
      [
        [10, 100],
        [50, 50],
      ],
      [
        [50, 50],
        [90, 80],
      ],
    ]);
    expect(open.fills).toEqual([]);
    // Only a closed polyline is filled.
    const openWithFill = draw((ctx) =>
      paintPolylines(
        ctx,
        layer(
          emptyPineOutput({ ...empty(), polylines: [polylineOutput({ fillColor: 0x0000ffff })] }),
          bars,
        ),
      ),
    );
    expect([openWithFill.fills, openWithFill.drawn.segments.length]).toEqual([[], 2]);
    const closed = draw((ctx) =>
      paintPolylines(
        ctx,
        layer(
          emptyPineOutput({
            ...empty(),
            polylines: [polylineOutput({ closed: true, fillColor: 0x0000ff80, style: 'dotted' })],
          }),
          bars,
        ),
      ),
    );
    expect(closed.fills).toEqual([
      expect.objectContaining({
        points: [
          [10, 100],
          [50, 50],
          [90, 80],
        ],
        fill: '#0000ff80',
      }),
    ]);
    expect(closed.drawn.segments.map((s) => s.to)).toEqual([
      [50, 50],
      [90, 80],
      [10, 100],
    ]);
    expect(closed.drawn.segments[0]?.dash).toEqual([1, 3]);
  });

  it('a curved polyline passes through its points in 12 steps a span', () => {
    const { drawn } = draw((ctx) =>
      paintPolylines(
        ctx,
        layer(emptyPineOutput({ ...empty(), polylines: [polylineOutput({ curved: true })] }), bars),
      ),
    );
    expect(drawn.segments).toHaveLength(24);
    expect(drawn.segments[11]?.to).toEqual([50, 50]);
    expect(drawn.segments[23]?.to).toEqual([90, 80]);
  });

  it('a polyline with no line colour or no width is only filled, and one point draws nothing', () => {
    const fillOnly = (overrides: Partial<PolylineOutput>) =>
      draw((ctx) =>
        paintPolylines(
          ctx,
          layer(
            emptyPineOutput({
              ...empty(),
              polylines: [polylineOutput({ closed: true, fillColor: 0x0000ffff, ...overrides })],
            }),
            bars,
          ),
        ),
      );
    for (const overrides of [{ lineColor: null }, { width: 0 }]) {
      const { drawn, fills } = fillOnly(overrides);
      expect([drawn.segments.length, fills.length]).toEqual([0, 1]);
    }
    const single = polylineOutput({ points: [{ index: 1, price: 110 }] });
    expect(
      shapesDrawn((ctx) =>
        paintPolylines(ctx, layer(emptyPineOutput({ ...empty(), polylines: [single] }), bars)),
      ),
    ).toBe(0);
  });

  it('a linefill fills between its two lines, and nothing once a line is gone or incomplete', () => {
    const lines = [
      lineOutput({ id: 1, x1: 0, y1: 100, x2: 4, y2: 110 }),
      lineOutput({ id: 2, x1: 0, y1: 120, x2: 4, y2: 140 }),
    ];
    const filled = (pineLines: Decoded<LineOutput>[]) =>
      filledPaths(
        record((ctx) =>
          paintLinefills(
            ctx,
            layer(
              emptyPineOutput({
                ...empty(),
                lines: pineLines,
                linefills: [{ id: 0, line1: 1, line2: 2, color: 0x00ff0033 }],
              }),
              bars,
            ),
          ),
        ),
      );
    expect(filled(lines)).toEqual([
      expect.objectContaining({
        points: [
          [10, 100],
          [90, 90],
          [90, 60],
          [10, 80],
        ],
        fill: '#00ff0033',
      }),
    ]);
    expect(filled(lines.slice(0, 1))).toEqual([]);
    expect(filled([lines[0] ?? lineOutput(), lineOutput({ id: 2, y2: null })])).toEqual([]);
  });

  /** Each label style's shape, as the painter fills or strokes it. */
  function labelShape(style: LabelStyle) {
    const target = layer(
      emptyPineOutput({ ...empty(), labels: [labelOutput({ style, text: 'hi' })] }),
      bars,
    );
    const list = record((ctx) => paintLabels(ctx, target));
    return { list, fills: filledPaths(list), drawn: gather(list) };
  }

  it('every one of the 21 label styles draws its own shape and the text', () => {
    // 'hi' at 12 px is 14.4 by 12; with the padding the bubble is 24.4 by 18. Anchor (50, 92).
    const anchor = { x: 50, y: 92 };
    const width = 14.4 + 10;
    const height = 12 + 6;
    expect([LABEL_PADDING, LABEL_POINTER]).toEqual([{ x: 10, y: 6 }, 5]);
    const bubbles: Partial<Record<LabelStyle, [number, number]>> = {
      label_down: [anchor.x - width / 2, anchor.y - LABEL_POINTER - height],
      label_up: [anchor.x - width / 2, anchor.y + LABEL_POINTER],
      label_left: [anchor.x + LABEL_POINTER, anchor.y - height / 2],
      label_right: [anchor.x - LABEL_POINTER - width, anchor.y - height / 2],
      label_lower_left: [anchor.x, anchor.y - height],
      label_lower_right: [anchor.x - width, anchor.y - height],
      label_upper_left: [anchor.x, anchor.y],
      label_upper_right: [anchor.x - width, anchor.y],
    };
    for (const style of LABEL_STYLES) {
      const { fills, drawn } = labelShape(style);
      expect(
        drawn.texts.map((t) => t.text),
        style,
      ).toEqual(['hi']);
      const bubble = bubbles[style];
      if (bubble !== undefined) {
        // A rounded body and a three-point pointer ending at the anchor.
        expect(
          fills.map((f) => f.roundRects.length + f.points.length),
          style,
        ).toEqual([1, 3]);
        expect(fills[0]?.roundRects[0], style).toEqual([...bubble, width, height, 3]);
        expect(fills[1]?.points, style).toContainEqual([anchor.x, anchor.y]);
        continue;
      }
      switch (style) {
        case 'label_center':
          expect(
            fills.map((f) => f.roundRects[0]),
            style,
          ).toEqual([[anchor.x - width / 2, anchor.y - height / 2, width, height, 3]]);
          break;
        case 'square':
          expect(
            fills.map((f) => f.roundRects[0]?.[4]),
            style,
          ).toEqual([2]);
          break;
        case 'circle':
          expect(
            fills.map((f) => f.arcs[0]?.slice(0, 3)),
            style,
          ).toEqual([[anchor.x, anchor.y, expect.closeTo(Math.hypot(width, height) / 2, 3)]]);
          break;
        case 'diamond':
          expect(
            fills.map((f) => f.points),
            style,
          ).toEqual([
            [
              [anchor.x, anchor.y - height],
              [anchor.x + width, anchor.y],
              [anchor.x, anchor.y + height],
              [anchor.x - width, anchor.y],
            ],
          ]);
          break;
        case 'none':
        case 'text_outline':
          expect([fills, drawn.segments], style).toEqual([[], []]);
          break;
        case 'triangle_up':
        case 'arrow_up':
        case 'triangle_down':
        case 'arrow_down': {
          // An 18 px triangle on the anchor, pointing the way its name says.
          const tipY = style.endsWith('up') ? anchor.y - 9 : anchor.y + 9;
          expect(
            fills.map((f) => f.points[0]),
            style,
          ).toEqual([[anchor.x, tipY]]);
          break;
        }
        case 'cross':
        case 'xcross':
          expect([fills.length, drawn.segments.length], style).toEqual([0, 2]);
          expect(
            drawn.segments.every((s) => s.width === 2 && s.color === '#ff0000'),
            style,
          ).toBe(true);
          break;
        case 'flag':
          expect([fills.length, drawn.segments.length], style).toEqual([0, 3]);
          break;
      }
    }
  });

  it('a marker label writes its text past the glyph: above one that points down, below one that points up', () => {
    const textY = (style: LabelStyle) => labelShape(style).drawn.texts[0]?.y ?? Number.NaN;
    // The glyph is 18 px tall on the anchor (92): the text's row ends at 83 or starts at 101.
    // A 12 px row's baseline is 9.6 below its top.
    expect(textY('triangle_down')).toBeCloseTo(92 - 9 - 18 + 3 + 9.6, 6);
    expect(textY('arrow_up')).toBeCloseTo(92 + 9 + 3 + 9.6, 6);
  });

  it('a label writes its lines in its size and colour, lined up by its text alignment', () => {
    const texts = (overrides: Partial<LabelOutput>) =>
      gather(
        record((ctx) =>
          paintLabels(
            ctx,
            layer(
              emptyPineOutput({
                ...empty(),
                labels: [labelOutput({ text: 'abc\nd', ...overrides })],
              }),
              bars,
            ),
          ),
        ),
      ).texts.map((t) => [t.text, t.x, t.y, t.align, t.font, t.color]);
    // 'abc' at 15 px is 27 wide; the body is 37 wide and centred on x = 50.
    expect(texts({ size: 'large', textAlign: 'left' })).toEqual([
      ['abc', 50 - 13.5, expect.closeTo(92 - 5 - 3 - 30 + 12, 6), 'left', '15px Inter', '#ffffff'],
      ['d', 50 - 13.5, expect.closeTo(92 - 5 - 3 - 15 + 12, 6), 'left', '15px Inter', '#ffffff'],
    ]);
    expect(texts({ size: 'large', textAlign: 'right' }).map((t) => [t[1], t[3]])).toEqual([
      [63.5, 'right'],
      [63.5, 'right'],
    ]);
    expect(
      texts({ textAlign: 'center', textColor: 0x123456ff }).map((t) => [t[1], t[3], t[5]]),
    ).toEqual([
      [50, 'center', '#123456'],
      [50, 'center', '#123456'],
    ]);
    // `size.tiny` is 8 px; a size in points is 12/14 of it.
    expect(texts({ size: 'tiny' })[0]?.[4]).toBe('8px Inter');
    expect(texts({ size: { points: 28 } })[0]?.[4]).toBe('24px Inter');
    expect(texts({ textColor: 0xffffff00 })).toEqual([]);
  });

  it('a label with no colour draws only its text, and an incomplete one nothing', () => {
    const shapes = (overrides: Partial<LabelOutput>) =>
      record((ctx) =>
        paintLabels(
          ctx,
          layer(emptyPineOutput({ ...empty(), labels: [labelOutput(overrides)] }), bars),
        ),
      )
        .filter((op) => op.op === 'fill' || op.op === 'fillText')
        .map((op) => op.op);
    expect(shapes({ color: null })).toEqual(['fillText']);
    expect(shapes({ color: 0xff000000 })).toEqual(['fillText']);
    expect(shapes({ x: null })).toEqual([]);
    expect(shapes({ y: null })).toEqual([]);
  });

  it('a table writes each cell in its size, colour and alignment, inside its cell', () => {
    const table = tableOutput({
      columns: 2,
      rows: 2,
      cells: [
        cellOf(0, 0, { text: 'L', textHorizontalAlign: 'left', textVerticalAlign: 'top' }),
        cellOf(1, 0, {
          text: 'R',
          textHorizontalAlign: 'right',
          textVerticalAlign: 'bottom',
          textSize: 'large',
          textColor: 0xff0000ff,
        }),
        cellOf(0, 1, { text: 'wide cell', backgroundColor: 0x00ff00ff }),
        cellOf(1, 1, { text: 'x' }),
      ],
    });
    const target = layer(emptyPineOutput({ ...empty(), tables: [table] }), bars);
    const { drawn, list } = draw((ctx) => paintTables(ctx, target));
    const [placement] = tablePlacements(new RecordingContext(), target);
    expect(placement).toBeDefined();
    if (placement === undefined) return;
    const { layout, origin } = placement;
    // Column 0 fits 'wide cell' (9 × 7.2 + 12), column 1 'R' at 15 px (9 + 12); rows 18 and 21.
    expect(layout).toEqual({ widths: [76.8, 21], heights: [21, 18] });
    expect(origin).toEqual({ x: 192 - 97.8, y: 8 });
    const at = (row: number, column: number) =>
      cellRect(layout, { column, row, columnSpan: 1, rowSpan: 1 }, origin);
    const texts = Object.fromEntries(drawn.texts.map((t) => [t.text, t]));
    expect(texts.L).toMatchObject({ x: at(0, 0).x + 6, y: at(0, 0).y + 6 + 9.6, align: 'left' });
    expect(texts.R).toMatchObject({
      x: at(0, 1).x + at(0, 1).width - 6,
      y: expect.closeTo(at(0, 1).y + at(0, 1).height - 6 - 15 + 12, 6),
      align: 'right',
      font: '15px Inter',
      color: '#ff0000',
    });
    // The table's background, then the green cell's.
    expect(drawn.rects.map((r) => r.fill)).toEqual(['#102030', '#00ff00']);
    expect(drawn.rects[1]).toMatchObject(at(1, 0));
    // Separators: one column boundary in each row, one row boundary in each column.
    expect(drawn.segments).toHaveLength(4);
    expect(list.filter((op) => op.op === 'strokeRect')).toEqual([
      { op: 'strokeRect', args: [origin.x, origin.y, 97.8, 39] },
    ]);
  });

  it('a merged cell spans its columns and no separator runs through it', () => {
    const table = tableOutput({
      columns: 2,
      rows: 2,
      cells: [
        cellOf(0, 0, { text: 'head', columnSpan: 2, backgroundColor: 0x0000ffff }),
        cellOf(0, 1, { text: 'a' }),
        cellOf(1, 1, { text: 'b' }),
      ],
    });
    const target = layer(emptyPineOutput({ ...empty(), tables: [table] }), bars);
    const { drawn } = draw((ctx) => paintTables(ctx, target));
    const [placement] = tablePlacements(new RecordingContext(), target);
    if (placement === undefined) throw new Error('the table is placed');
    const head = cellRect(
      placement.layout,
      { column: 0, row: 0, columnSpan: 2, rowSpan: 1 },
      placement.origin,
    );
    expect(head.width).toBeCloseTo(
      placement.layout.widths.reduce((a, b) => a + b, 0),
      9,
    );
    expect(drawn.rects.find((r) => r.fill === '#0000ff')).toMatchObject(head);
    // The column boundary runs only through the second row, and the row boundary all the way.
    const columnX = placement.origin.x + (placement.layout.widths[0] ?? 0);
    const vertical = drawn.segments.filter((s) => s.from[0] === s.to[0]);
    expect(vertical.map((s) => [s.from[0], s.from[1]])).toEqual([
      [expect.closeTo(columnX, 9), expect.closeTo(head.y + head.height, 9)],
    ]);
    expect(drawn.segments.filter((s) => s.from[1] === s.to[1])).toHaveLength(2);
  });

  it('a table with no rows, columns or cells draws nothing; a cell outside its grid is left out', () => {
    for (const table of [
      tableOutput({ columns: 0, cells: [cellOf(0, 0)] }),
      tableOutput({ rows: 0, cells: [cellOf(0, 0)] }),
      tableOutput({ cells: [] }),
    ]) {
      const target = layer(emptyPineOutput({ ...empty(), tables: [table] }), bars);
      expect(shapesDrawn((ctx) => paintTables(ctx, target))).toBe(0);
    }
    const outside = tableOutput({
      backgroundColor: null,
      borderColor: null,
      frameColor: null,
      cells: [cellOf(0, 0, { text: 'in' }), cellOf(0, 3, { text: 'out', tooltip: 'gone' })],
    });
    const target = layer(emptyPineOutput({ ...empty(), tables: [outside] }), bars);
    expect(gather(record((ctx) => paintTables(ctx, target))).texts.map((t) => t.text)).toEqual([
      'in',
    ]);
    expect(tableTargets(new RecordingContext(), target)).toEqual([]);
  });
});

describe('Marker bubbles share the label layout (draw_marker_shape)', () => {
  it('a label marker is a small bubble whose body and pointer together centre on the point', () => {
    // Radius 5: a 10 by 8 body and a pointer 2.5 long, 10.5 in all, so the anchor is 5.25 away.
    const down = filledPaths(
      record((ctx) => drawMarkerShape(ctx, 'label_down', { x: 50, y: 50 }, 5, '#ff0000')),
    );
    expect(down.map((path) => [path.roundRects, path.points])).toEqual([
      [[[45, 44.75, 10, 8, 3]], []],
      [
        [],
        [
          [47.5, 52.75],
          [50, 55.25],
          [52.5, 52.75],
        ],
      ],
    ]);
    const up = filledPaths(
      record((ctx) => drawMarkerShape(ctx, 'label_up', { x: 50, y: 50 }, 5, '#ff0000')),
    );
    expect(up[0]?.roundRects).toEqual([[45, 47.25, 10, 8, 3]]);
    expect(up[1]?.points[1]).toEqual([50, 44.75]);
  });
});
