// Ported from DegenView src/ui/pine/chart_render.rs, src/ui/pine/geometry.rs and
// src/pine/outputs/mod.rs (GPL-3.0-only).
//
// Skipped tests (with reasons):
// - From src/ui/pine/chart_render.rs:
//   - `drawings_paint_and_incomplete_ones_are_skipped`: drawing outputs (lines, boxes, labels) are K-06's.
//   - `a_label_above_or_below_its_bar_sits_at_the_bars_high_or_low`: label drawing outputs are K-06's.
//   - `gallery_of_the_marker_shapes`: `#[ignore]` test in DegenView that writes gallery PNGs to disk.
//   - `tables_pin_inside_the_plot_and_draw_cells`: table drawing outputs are K-06's.
//   - `strategy_trades_draw_connectors_arrows_and_dots`: strategy trade markers are K-07's.
//   - `hover_targets_are_the_labels_and_cells_that_have_a_tooltip`,
//     `nothing_without_a_tooltip_is_measured`,
//     `the_pointer_finds_the_target_drawn_on_top`,
//     `a_table_of_an_earlier_script_is_hovered_over_a_label_of_a_later_one`,
//     `the_pointer_of_a_filled_bubble_is_hovered_and_an_unfilled_one_has_none`:
//     label and table hover tooltips are K-06's.
// - From src/ui/pine/geometry.rs:
//   - `an_arrowhead_points_along_the_line`,
//     `extended_lines_follow_their_slope_to_the_plots_edges`,
//     `straight_polylines_keep_their_points_and_curves_pass_through_them`,
//     `box_text_anchors_to_the_aligned_edge`,
//     `label_down_sits_above_its_anchor_with_a_pointer`,
//     `corner_labels_anchor_a_corner_of_the_bubble`,
//     `plain_shapes_centre_on_the_anchor`,
//     `marker_labels_put_a_glyph_on_the_anchor_and_the_text_beside_it`,
//     `a_table_grid_is_as_wide_as_its_widest_cell_in_each_column`,
//     `a_merged_cell_widens_only_the_last_column_it_spans_and_only_when_needed`,
//     `tables_pin_to_the_corner_or_edge_they_name`,
//     `grid_separators_skip_the_stretches_through_merged_cells`:
//     pure drawing-output and table layout geometry belonging to K-06.
// - From src/pine/outputs/mod.rs:
//   - `table_position_parts`: `TablePosition` helpers belong to K-06.
//   - `arrows_are_shifted_by_their_offset_and_trimmed_to_the_last_bars`,
//     `markers_are_shifted_with_their_text_and_trimmed_to_the_last_bars`:
//     `ArrowOutput::finished()` and `MarkerOutput::finished()` run inside the engine before
//     serialization (`@md/protocol/pine` outputs carry neither `offset` nor `show_last`).
// - From src/pine/outputs/visuals.rs:
//   - All 15 tests (`plot_accumulates_and_returns_its_site`, `plot_style_names_map_to_styles`,
//     `hline_stores_only_a_numeric_price`, `hline_styles_default_to_dashed`,
//     `plotshape_and_plotchar_read_text_textcolor_offset_and_show_last`,
//     `plotshape_records_values_and_prices`, `fill_flat_and_gradient_forms`,
//     `plotcandle_appends_bars_or_none`, `bgcolor_and_barcolor_append_optional_colors`,
//     `plotbar_is_its_own_output_kind_with_no_wick_or_border_of_its_own`,
//     `plotbar_with_a_missing_value_draws_nothing_and_keeps_its_slot`,
//     `dynamic_candle_colours_are_kept_per_bar_and_the_values_are_not_normalised`,
//     `show_last_keeps_only_the_newest_bars_of_candles_and_colours`,
//     `barcolor_offset_shifts_colours_to_later_bars`, `force_overlay_and_editable_are_recorded`)
//     test the Pine runtime's evaluator (`visuals::call` on `RuntimeState`), inside the engine;
//     their rendering counterparts (gradient fills, `plotbar` vs `plotcandle`, missing values,
//     contradictory high/low widening) are tested below on `testEngine`.
import { BAR_STRIDE, type PackedColor } from '@md/protocol/base';
import {
  type ArrowOutput,
  type CandleOutput,
  type Decoded,
  DISPLAY,
  type LineOutput,
  type MarkerLocation,
  type MarkerOutput,
  type MarkerShape,
  PLOT_STYLES,
  type PlotOutput,
  type PlotStyle,
} from '@md/protocol/pine';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import {
  type DecodedPineOutput,
  type DisplayOp,
  type DisplayValue,
  fixedAdvanceMetrics,
  type Rect,
} from '../../api/index.ts';
import type { ChartEngine } from '../../engine/engine.ts';
import { gather, HOUR, paintAll, testEngine } from '../../engine/testing.ts';
import { packedCss } from '../../theme/index.ts';
import {
  decodeBoolChannel,
  decodeNumberChannel,
  emptyPineOutput,
  toPineOutputView,
} from '../store-adapter/testing.ts';
import { barColorAt } from './bar-colors.ts';
import {
  arrowHeight,
  arrowheads,
  arrowLargest,
  arrowShape,
  candleIndexForBar,
  diamondPoints,
  drawingValues,
  extendsLeft,
  extendsRight,
  faded,
  fontSize,
  futureBars,
  isLineComplete,
  isLocationBelow,
  isVisible,
  markerRadius,
  outputStart,
  outputTail,
  overlayExtent,
  paneExtent,
  paneValueRange,
  pineDashPattern,
  pointsDown,
  rgba,
  seriesIndex,
  shapeRadius,
  trianglePoints,
  triangleRadius,
} from './geometry.ts';
import { attachPineSeries, frameBarColors } from './index.ts';
import { markerY, type PineRenderTarget, targetForMain, targetForPane } from './paint.ts';

/** DegenView's `chart_render::tests::candles`: `count` bars with open=100+i, high=105+i, low=95+i, close=102+i. */
function candles(count: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let i = 0; i < count; i += 1) {
    block.set(
      [i * 60_000, i * 60_000 + 59_999, 100 + i, 105 + i, 95 + i, 102 + i, 1],
      i * BAR_STRIDE,
    );
  }
  return block;
}

/** DegenView's `chart_render::tests::y_of`: `(200.0 - price)`. */
const yOf = (price: number): number => 200 - price;

function plotOutput(values: readonly (number | null)[], style: PlotStyle): Decoded<PlotOutput> {
  return {
    id: 0,
    title: null,
    values: decodeNumberChannel(values),
    color: 0xff0000ff,
    lineWidth: 2,
    style,
    colors: new Float64Array(0),
    display: DISPLAY.pane,
    histBase: 100,
    forceOverlay: false,
  };
}

function empty(barCount = 5): DecodedPineOutput {
  return emptyPineOutput({
    overlay: true,
    barCount,
  });
}

/**
 * Extracts all display-list ops painted inside clipped layer blocks (`save -> rect -> clip ... restore`).
 * Because `ENGINE_LAYERS` never clip, these are exclusively the ops painted by `attachPineSeries`.
 */
function pineOps(list: readonly DisplayOp[]): DisplayOp[] {
  const result: DisplayOp[] = [];
  let index = 0;
  while (index < list.length) {
    if (list[index]?.op === 'clip') {
      let depth = 1;
      let cursor = index + 1;
      while (cursor < list.length && depth > 0) {
        const entry = list[cursor];
        if (entry?.op === 'save') depth += 1;
        else if (entry?.op === 'restore') depth -= 1;
        if (depth > 0 && entry !== undefined) result.push(entry);
        cursor += 1;
      }
      index = cursor;
    } else {
      index += 1;
    }
  }
  return result;
}

const SHAPE_OP_NAMES: ReadonlySet<string> = new Set([
  'stroke',
  'fill',
  'fillRect',
  'strokeRect',
  'fillText',
]);

/**
 * Paints `output` through `testEngine` with `attachPineSeries`, configured with DegenView's test
 * geometry (`plot` height 100, price range 100..200 so `projection.y(price) === 200 - price`, and
 * `slotWidth === 20`), returning the engine, the Pine display ops and the shape count.
 */
function paintPine(
  output: DecodedPineOutput,
  barCount = Math.max(output.barCount, 1),
  options: { rightOffset?: number; visibleBars?: number } = {},
): { engine: ChartEngine; ops: DisplayOp[]; shapes: number } {
  const visible = options.visibleBars ?? Math.max(barCount, 1);
  // The time axis is 24 px tall, so the plot is 100 px high; the host is as wide as the plot's
  // 20 px slots plus the price axis, which is as wide as its labels ask (they depend on the scale,
  // not on the width).
  const engine = testEngine({ size: { cssWidth: visible * 20 + 200, cssHeight: 124, dpr: 1 } });
  attachPineSeries(engine);
  engine.setCanvas({ margins: { top: 0, bottom: 0, right: 0 } });
  engine.setBars(candles(barCount));
  engine.moveViewport(
    {
      horizontal: { visible, rightOffset: options.rightOffset ?? 0 },
      vertical: { zoom: 1, manual: { minimum: 100, maximum: 200 } },
    },
    'api',
  );
  engine.setPine('script', toPineOutputView(output, 1), {
    name: 'Script',
    visible: true,
    visualOrder: 'script',
    paneCollapsed: false,
    order: 0,
  });
  engine.resize({
    cssWidth: visible * 20 + engine.frame().priceAxis.width,
    cssHeight: 124,
    dpr: 1,
  });
  const { plot, window } = engine.frame();
  expect([plot.x, plot.y, plot.height, window.slotWidth]).toEqual([0, 0, 100, 20]);
  const { scene } = paintAll(engine);
  const ops = pineOps(scene.displayList());
  const shapes = ops.filter((op) => SHAPE_OP_NAMES.has(op.op)).length;
  return { engine, ops, shapes };
}

function oneCandleOutput(
  barStyle: boolean,
  color: PackedColor | null,
  border: PackedColor | null,
  open = 101,
  close = 103,
): DecodedPineOutput {
  const candle: Decoded<CandleOutput> = {
    id: 0,
    title: null,
    display: DISPLAY.all,
    barStyle,
    editable: true,
    forceOverlay: false,
    opens: decodeNumberChannel([open]),
    highs: decodeNumberChannel([98]),
    lows: decodeNumberChannel([104]),
    closes: decodeNumberChannel([close]),
    colors: decodeNumberChannel([color]),
    wickColors: decodeNumberChannel([color]),
    borderColors: decodeNumberChannel([border]),
  };
  return emptyPineOutput({
    overlay: true,
    barCount: 1,
    candles: [candle],
  });
}

describe('Pine series rendering (DegenView src/ui/pine/chart_render.rs)', () => {
  it('nothing_to_draw_draws_nothing', () => {
    const output = empty();
    const { engine, shapes } = paintPine(output, 5);
    expect(shapes).toBe(0);
    expect(barColorAt(output, 5, 0, 0)).toBeNull();
    expect(frameBarColors(engine.frame())).toBeNull();
  });

  it('a_gap_splits_a_line_plot_into_two_segments', () => {
    const output = emptyPineOutput({
      ...empty(),
      plots: [plotOutput([100, 101, null, 103, 104], 'line')],
    });
    expect(paintPine(output, 5).shapes).toBe(2);

    const single = emptyPineOutput({
      ...empty(),
      plots: [plotOutput([1, 1, 1, 1, 1], 'line')],
    });
    expect(paintPine(single, 5).shapes).toBe(1);

    const hidden = emptyPineOutput({
      ...empty(),
      plots: [{ ...plotOutput([1, 1, 1, 1, 1], 'line'), display: 0 }],
    });
    expect(paintPine(hidden, 5).shapes).toBe(0);
  });

  it('every_plot_style_paints_something', () => {
    for (const style of PLOT_STYLES) {
      const output = emptyPineOutput({
        ...empty(),
        plots: [plotOutput([110, 110, 110, 110, 110], style)],
      });
      expect(paintPine(output, 5).shapes, style).toBeGreaterThan(0);
    }
  });

  it('a_colour_change_ends_a_line_run_and_a_clear_colour_hides_it', () => {
    const plot: Decoded<PlotOutput> = {
      ...plotOutput([100, 100, 100, 100], 'line'),
      colors: decodeNumberChannel([0xff0000ff, 0xff0000ff, 0x00ff00ff, 0x00ff00ff]),
    };
    const output = emptyPineOutput({
      overlay: true,
      barCount: 4,
      plots: [plot],
    });
    expect(paintPine(output, 4).shapes).toBe(2);

    const clear = emptyPineOutput({
      overlay: true,
      barCount: 4,
      plots: [{ ...plot, colors: decodeNumberChannel([0, 0, 0, 0]) }],
    });
    expect(paintPine(clear, 4).shapes).toBe(0);
  });

  it('arrows_draw_for_non_zero_values_with_a_visible_color', () => {
    const arrow = (values: readonly (number | null)[], up: PackedColor): Decoded<ArrowOutput> => ({
      id: 0,
      title: null,
      upColors: decodeNumberChannel(Array.from({ length: values.length }, () => up)),
      downColors: decodeNumberChannel(Array.from({ length: values.length }, () => 0xff0000ff)),
      values: decodeNumberChannel(values),
      minHeight: 5,
      maxHeight: 100,
      display: DISPLAY.all,
      forceOverlay: false,
    });

    // A long up arrow (head and shaft), a short down arrow (head only), `na` and zero (nothing).
    const output = emptyPineOutput({
      overlay: true,
      barCount: 4,
      arrows: [arrow([50, -1, null, 0], 0x2196f3ff)],
    });
    expect(paintPine(output, 4).shapes).toBe(3);

    // A fully transparent colour draws nothing.
    const clear = emptyPineOutput({
      overlay: true,
      barCount: 4,
      arrows: [arrow([50, null, null, null], 0x2196f300)],
    });
    expect(paintPine(clear, 4).shapes).toBe(0);
  });

  it('the_diamond_step_line_marks_each_change_of_value', () => {
    const values = [100, 100, 110, 110];
    const drawn = (style: PlotStyle): number =>
      paintPine(
        emptyPineOutput({
          overlay: true,
          barCount: 4,
          plots: [plotOutput(values, style)],
        }),
        4,
      ).shapes;

    const plain = drawn('stepline');
    // The first bar and the one where the value moves to 110: two diamonds more.
    expect(drawn('stepline_diamond')).toBe(plain + 2);
  });

  it('triangle_markers_are_polygons_not_text', () => {
    const markers: Decoded<MarkerOutput>[] = (['triangle_up', 'triangle_down'] as const).map(
      (style, id) => ({
        id,
        markerKind: 'shape',
        title: null,
        values: decodeBoolChannel([true, false, true]),
        character: null,
        color: 0xff0000ff,
        location: 'below_bar',
        style,
        prices: new Float64Array(0),
        colors: new Float64Array(0),
        size: 'small',
        texts: [],
        textColors: new Float64Array(0),
        display: DISPLAY.pane,
        forceOverlay: false,
      }),
    );
    const { ops, shapes } = paintPine(
      emptyPineOutput({
        overlay: true,
        barCount: 3,
        markers,
      }),
      3,
    );
    expect(shapes).toBe(4);
    expect(gather(ops).texts).toHaveLength(0);
    expect(ops.filter((op) => op.op === 'fill')).toHaveLength(4);
  });

  /** Classify each shape op in `ops` into DegenView's `kinds` (`circle`, `rect`, `segment`, `triangle`, `quad`, `path`). */
  function classifyMarkerShapes(style: MarkerShape): { ops: DisplayOp[]; kinds: string[] } {
    const marker: Decoded<MarkerOutput> = {
      id: 0,
      markerKind: 'shape',
      title: null,
      values: decodeBoolChannel([true, false, true]),
      character: null,
      color: 0xff0000ff,
      location: 'below_bar',
      style,
      prices: new Float64Array(0),
      colors: new Float64Array(0),
      size: 'small',
      texts: [],
      textColors: new Float64Array(0),
      display: DISPLAY.pane,
      forceOverlay: false,
    };
    const { ops } = paintPine(
      emptyPineOutput({
        overlay: true,
        barCount: 3,
        markers: [marker],
      }),
      3,
    );
    const kinds: string[] = [];
    let vertices = 0;
    let hasArc = false;
    // A rounded rectangle is still egui's `Shape::Rect`.
    let hasRect = false;
    for (const op of ops) {
      if (op.op === 'beginPath') {
        vertices = 0;
        hasArc = false;
        hasRect = false;
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        vertices += 1;
      } else if (op.op === 'arc') {
        hasArc = true;
      } else if (op.op === 'roundRect') {
        hasRect = true;
      } else if (op.op === 'fillRect') {
        kinds.push('rect');
      } else if (op.op === 'fill') {
        if (hasRect) kinds.push('rect');
        else if (hasArc) kinds.push('circle');
        else if (vertices === 3) kinds.push('triangle');
        else if (vertices === 4) kinds.push('quad');
        else kinds.push('path');
      } else if (op.op === 'stroke') {
        if (vertices === 2) kinds.push('segment');
        else kinds.push('path');
      }
    }
    return { ops, kinds };
  }

  it('every_marker_shape_is_drawn_as_itself_and_none_as_text', () => {
    const expectedPerBar: readonly [MarkerShape, number][] = [
      ['xcross', 2],
      ['cross', 2],
      ['circle', 1],
      ['triangle_up', 1],
      ['triangle_down', 1],
      ['flag', 1],
      ['arrow_up', 2],
      ['arrow_down', 2],
      ['label_up', 2],
      ['label_down', 2],
      ['square', 1],
      ['diamond', 1],
    ];
    for (const [style, perBar] of expectedPerBar) {
      const { ops, kinds } = classifyMarkerShapes(style);
      expect(kinds.length, style).toBe(perBar * 2);
      expect(
        ops.some((op) => op.op === 'fillText'),
        `${style} was typeset`,
      ).toBe(false);
    }

    const kinds = (style: MarkerShape): string[] => classifyMarkerShapes(style).kinds.slice(0, 2);
    expect(kinds('square')).toEqual(['rect', 'rect']);
    expect(kinds('diamond')[0]).toBe('quad');
    expect(kinds('circle')[0]).toBe('circle');
    expect(kinds('cross')).toEqual(['segment', 'segment']);
    expect(kinds('xcross')).toEqual(['segment', 'segment']);
    expect(kinds('arrow_up')).toEqual(['triangle', 'rect']);
    expect(kinds('label_up')).toEqual(['rect', 'triangle']);
    expect(classifyMarkerShapes('arrow_up').ops).not.toEqual(
      classifyMarkerShapes('arrow_down').ops,
    );
    expect(classifyMarkerShapes('label_up').ops).not.toEqual(
      classifyMarkerShapes('label_down').ops,
    );
    expect(classifyMarkerShapes('square').ops).not.toEqual(classifyMarkerShapes('triangle_up').ops);
  });

  function markerWithText(location: MarkerLocation): {
    textRect: Rect;
    textColor: string;
    markerRect: Rect;
  } {
    const marker: Decoded<MarkerOutput> = {
      id: 0,
      markerKind: 'shape',
      title: null,
      values: decodeBoolChannel([true, true, false]),
      character: null,
      color: 0xff0000ff,
      location,
      style: 'triangle_up',
      prices: new Float64Array(0),
      colors: new Float64Array(0),
      size: 'small',
      texts: ['buy', null, null],
      textColors: decodeNumberChannel([0x00ff00ff, 0x00ff00ff, 0x00ff00ff]),
      display: DISPLAY.pane,
      forceOverlay: false,
    };
    const { ops } = paintPine(
      emptyPineOutput({
        overlay: true,
        barCount: 3,
        markers: [marker],
      }),
      3,
    );
    const drawn = gather(ops);
    expect(drawn.texts).toHaveLength(1);
    expect(ops.filter((op) => op.op === 'fill')).toHaveLength(2);

    // Measure first triangle's bounding box from the recorded path ops.
    const xs: number[] = [];
    const ys: number[] = [];
    for (const op of ops) {
      if (op.op === 'moveTo' || op.op === 'lineTo') {
        xs.push(Number(op.args[0]));
        ys.push(Number(op.args[1]));
      } else if (op.op === 'fill') {
        break;
      }
    }
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const markerRect: Rect = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };

    const drawnText = drawn.texts[0];
    if (drawnText === undefined) throw new Error('expected marker text');
    const metrics = fixedAdvanceMetrics(drawnText.text, drawnText.font);
    const textHeight = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
    const textY =
      drawnText.baseline === 'top'
        ? drawnText.y
        : drawnText.baseline === 'bottom'
          ? drawnText.y - textHeight
          : drawnText.y - textHeight / 2;
    const textRect: Rect = {
      x: drawnText.x - metrics.width / 2,
      y: textY,
      width: metrics.width,
      height: textHeight,
    };

    return { textRect, textColor: String(drawnText.color), markerRect };
  }

  it('marker_text_sits_past_the_marker_away_from_the_bar_in_its_own_colour', () => {
    const below = markerWithText('below_bar');
    expect(below.textRect.y).toBeGreaterThanOrEqual(below.markerRect.y + below.markerRect.height);
    expect(below.textColor).toBe(packedCss(0x00ff00ff));
    expect(
      Math.abs(
        below.textRect.x +
          below.textRect.width / 2 -
          (below.markerRect.x + below.markerRect.width / 2),
      ),
    ).toBeLessThan(0.5);

    const above = markerWithText('above_bar');
    expect(above.textRect.y + above.textRect.height).toBeLessThanOrEqual(above.markerRect.y);
  });

  it('an_hline_is_drawn_in_the_colour_the_script_gave_it', () => {
    const given = 0xffeb3b4d;
    const output = emptyPineOutput({
      overlay: true,
      barCount: 3,
      hlines: [{ id: 0, value: 100, color: given, title: null, style: 'dashed' }],
    });
    const { ops } = paintPine(output, 3);
    const segments = gather(ops).segments;
    expect(segments.length).toBeGreaterThan(0);
    for (const segment of segments) {
      expect(segment.color).toBe(packedCss(given));
    }
  });

  it('markers_hlines_backgrounds_and_barcolors', () => {
    const output = emptyPineOutput({
      overlay: true,
      barCount: 3,
      markers: [
        {
          id: 0,
          markerKind: 'shape',
          title: null,
          values: decodeBoolChannel([false, true, true]),
          character: null,
          color: 0xff0000ff,
          location: 'below_bar',
          style: 'circle',
          prices: new Float64Array(0),
          colors: new Float64Array(0),
          size: 'small',
          texts: [],
          textColors: new Float64Array(0),
          display: DISPLAY.pane,
          forceOverlay: false,
        },
      ],
      hlines: [{ id: 0, value: 100, color: 0x808080ff, title: null, style: 'dashed' }],
      backgrounds: [{ id: 0, title: null, colors: decodeNumberChannel([null, 0xff000030, null]) }],
      barColors: [{ id: 0, title: null, colors: decodeNumberChannel([null, null, 0x00ff00ff]) }],
    });

    const { engine, ops } = paintPine(output, 3);
    const drawn = gather(ops);
    // Two true circle markers -> 2 arc+fill ops; one hline -> 1 segment; one background band -> 1 rect.
    expect(ops.filter((op) => op.op === 'arc')).toHaveLength(2);
    expect(drawn.segments).toHaveLength(1);
    expect(drawn.rects).toHaveLength(1);
    expect(barColorAt(output, 3, 0, 2)).toBe(packedCss(0x00ff00ff));
    expect(barColorAt(output, 3, 0, 0)).toBeNull();
    const recolour = frameBarColors(engine.frame());
    expect(recolour?.(2)).toBe(packedCss(0x00ff00ff));
    expect(recolour?.(0)).toBeNull();

    // Verify markerY on the main chart and in a script pane.
    const mainTarget = targetForMain(engine.frame(), output);
    expect(markerY(mainTarget, 'absolute', decodeNumberChannel([150]), 2, 25)).toBe(yOf(150));
    expect(markerY(mainTarget, 'below_bar', new Float64Array(0), 1, 5)).toBe(yOf(96) + 8);
    expect(markerY(mainTarget, 'above_bar', new Float64Array(0), 1, 5)).toBe(yOf(106) - 8);

    const paneTarget: PineRenderTarget = {
      ...targetForPane(engine.frame(), 'pane', { x: 0, y: 0, width: 200, height: 100 }, output),
      yFor: yOf,
    };
    expect(markerY(paneTarget, 'above_bar', new Float64Array(0), 1, 5)).toBe(8);
    expect(markerY(paneTarget, 'below_bar', new Float64Array(0), 1, 5)).toBe(92);

    // A tall marker moves out so that its near edge stays clear of the candle or pane edge.
    expect(markerY(mainTarget, 'below_bar', new Float64Array(0), 1, 22.8)).toBeCloseTo(
      yOf(96) + 25.8,
      5,
    );
    expect(markerY(mainTarget, 'above_bar', new Float64Array(0), 1, 22.8)).toBeCloseTo(
      yOf(106) - 25.8,
      5,
    );
    expect(
      markerY(paneTarget, 'above_bar', new Float64Array(0), 1, 22.8) - 22.8,
    ).toBeGreaterThanOrEqual(0);
    expect(
      markerY(paneTarget, 'below_bar', new Float64Array(0), 1, 22.8) + 22.8,
    ).toBeLessThanOrEqual(100);
  });

  it('fills_between_plots_need_both_plots_and_a_colour', () => {
    const a: Decoded<PlotOutput> = {
      ...plotOutput([110, 110, 110, 110], 'line'),
      id: 1,
      display: 0,
    };
    const b: Decoded<PlotOutput> = {
      ...plotOutput([100, 100, null, 100], 'line'),
      id: 2,
      display: 0,
    };
    const output = emptyPineOutput({
      overlay: true,
      barCount: 4,
      plots: [a, b],
      fills: [
        {
          id: 0,
          plotA: 1,
          plotB: 2,
          colors: decodeNumberChannel([0x00ff0040, 0x00ff0040, 0x00ff0040, 0x00ff0040]),
          title: null,
          gradientTops: new Float64Array(0),
          gradientBottoms: new Float64Array(0),
          gradientTopColors: new Float64Array(0),
          gradientBottomColors: new Float64Array(0),
        },
      ],
    });
    // Bars 0-1 form a run; bar 2 has no second plot; bar 3 alone is too short to fill.
    expect(paintPine(output, 4).shapes).toBe(1);

    const firstFill = output.fills[0];
    if (firstFill === undefined) throw new Error('expected fill');
    const unknownPlot = emptyPineOutput({
      ...output,
      fills: [{ ...firstFill, plotB: 99 }],
    });
    expect(paintPine(unknownPlot, 4).shapes).toBe(0);
  });

  it('plotbar_draws_a_stem_and_two_ticks_and_plotcandle_a_wick_and_a_body', () => {
    const bar = oneCandleOutput(true, 0x00ff00ff, 0xff0000ff);
    expect(paintPine(bar, 1).shapes).toBe(3);

    // A candle with no border of its own: a wick and a body.
    const candle = oneCandleOutput(false, 0x00ff00ff, null);
    expect(paintPine(candle, 1).shapes).toBe(2);

    // A bar with no colour draws nothing; so does a bar the script left `na`.
    const invisible = oneCandleOutput(true, null, null);
    expect(paintPine(invisible, 1).shapes).toBe(0);
  });

  it('a_plotcandle_doji_keeps_a_pixel_of_body_and_its_rows_sit_on_the_grid', () => {
    const output = oneCandleOutput(false, 0x00ff00ff, null, 101.3, 101.3);
    const { ops } = paintPine(output, 1);
    const rects = gather(ops).rects;
    expect(rects).toHaveLength(2);
    const [wick, body] = rects;
    if (wick === undefined || body === undefined) throw new Error('expected wick and body');
    expect(body.height).toBe(1);
    expect(body.y >= wick.y && body.y + body.height <= wick.y + wick.height).toBe(true);
    for (const edge of [wick.y, wick.y + wick.height, body.y, body.y + body.height]) {
      expect(edge).toBe(Math.round(edge));
    }
  });

  it('a_script_may_colour_a_bar_more_than_once_and_the_last_colour_wins', () => {
    const output = emptyPineOutput({
      ...empty(),
      barColors: [
        {
          id: 0,
          title: null,
          colors: decodeNumberChannel([0xff0000ff, 0xff0000ff, null, null, null]),
        },
        {
          id: 1,
          title: null,
          colors: decodeNumberChannel([null, 0x00ff00ff, null, null, 0x0000ffff]),
        },
      ],
    });
    const red = packedCss(0xff0000ff);
    const green = packedCss(0x00ff00ff);
    expect(barColorAt(output, 5, 0, 0)).toBe(red);
    expect(barColorAt(output, 5, 0, 1)).toBe(green);
    expect(barColorAt(output, 5, 0, 2)).toBeNull();
    expect(barColorAt(output, 5, 0, 4)).toBe(packedCss(0x0000ffff));
  });

  it('a_scrolled_back_window_reads_the_colours_of_its_own_bars', () => {
    const output = emptyPineOutput({
      ...empty(),
      barColors: [
        {
          id: 0,
          title: null,
          colors: decodeNumberChannel([0xff0000ff, null, null, null, 0x00ff00ff]),
        },
      ],
    });
    // Three bars in view, the two newest off screen to the right: bars 0..3.
    expect(barColorAt(output, 3, 2, 0)).toBe(packedCss(0xff0000ff));
    // Showing the newest three: bars 2..5.
    expect(barColorAt(output, 3, 0, 2)).toBe(packedCss(0x00ff00ff));

    const { engine } = paintPine(output, 3);
    const scrolled: PineRenderTarget = {
      ...targetForMain(engine.frame(), output),
      tail: 2,
    };
    expect(barColorAt(scrolled.pine, scrolled.end - scrolled.start, scrolled.tail, 0)).toBe(
      packedCss(0xff0000ff),
    );
  });
});

describe('Pine geometry (DegenView src/ui/pine/geometry.rs & src/pine/outputs/mod.rs)', () => {
  it('colours_unpack_rgba_and_fade', () => {
    expect(rgba(0xff8000ff)).toEqual({ r: 255, g: 128, b: 0, a: 255 });
    expect(rgba(0x00000000)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(isVisible(0x12345601) && !isVisible(0x12345600)).toBe(true);
    expect(faded(0xff0000ff, 0.5).a).toBe(128);
    expect(fontSize('auto')).toBe(12);
    expect(fontSize('huge')).toBe(20);
    expect(fontSize({ points: 14 })).toBe(12);
    expect(fontSize({ points: 28 })).toBe(24);
    expect(markerRadius('tiny')).toBe(3);
    expect(markerRadius('auto')).toBe(5);
    expect(triangleRadius('tiny')).toBe(4.5);
    expect(triangleRadius('tiny')).toBeGreaterThan(markerRadius('tiny'));
    const ladder = ['tiny', 'small', 'normal', 'large', 'huge'] as const;
    for (let i = 0; i + 1 < ladder.length; i += 1) {
      const a = ladder[i] ?? 'tiny';
      const b = ladder[i + 1] ?? 'huge';
      expect(triangleRadius(a)).toBeLessThan(triangleRadius(b));
      expect(markerRadius(a)).toBeLessThan(markerRadius(b));
    }
    expect(shapeRadius('circle', 'small')).toBe(5);
    expect(shapeRadius('triangle_up', 'small')).toBe(8.5);
  });

  it('line_styles_pick_dashes_and_arrowheads', () => {
    expect(pineDashPattern('dashed')).toEqual([6, 4]);
    expect(pineDashPattern('dotted')).toEqual([1, 3]);
    expect(pineDashPattern('arrow_both')).toEqual([]);
    expect(arrowheads('arrow_left')).toEqual([true, false]);
    expect(arrowheads('arrow_both')).toEqual([true, true]);
    expect(arrowheads('solid')).toEqual([false, false]);
  });

  it('an_arrow_runs_from_its_tip_away_from_the_bar', () => {
    const tip = { x: 50, y: 100 };
    const up = arrowShape(tip, true, 30);
    expect(up.head[0]).toEqual(tip);
    expect(up.head[1].y).toBe(107);
    expect([up.shaft?.y, (up.shaft?.y ?? 0) + (up.shaft?.height ?? 0)]).toEqual([107, 130]);

    const down = arrowShape(tip, false, 30);
    expect(down.head[1].y).toBe(93);
    expect([down.shaft?.y, (down.shaft?.y ?? 0) + (down.shaft?.height ?? 0)]).toEqual([70, 93]);

    const stub = arrowShape(tip, true, 5);
    expect(stub.head[1].y).toBe(105);
    expect(stub.shaft).toBeNull();
    expect(arrowShape(tip, true, 7).shaft).toBeNull();
  });

  it('a_triangle_marker_points_where_it_is_told', () => {
    const centre = { x: 10, y: 20 };
    const up = trianglePoints(centre, 5, false);
    expect(up[0]).toEqual({ x: 10, y: 15.25 });
    expect([up[1], up[2]]).toEqual([
      { x: 15, y: 24.75 },
      { x: 5, y: 24.75 },
    ]);

    const down = trianglePoints(centre, 5, true);
    expect(down[0]).toEqual({ x: 10, y: 24.75 });
    expect([down[1], down[2]]).toEqual([
      { x: 15, y: 15.25 },
      { x: 5, y: 15.25 },
    ]);
  });

  it('a_diamond_has_its_corners_on_the_axes', () => {
    const corners = diamondPoints({ x: 10, y: 20 }, 4);
    expect(corners[0]).toEqual({ x: 10, y: 16 });
    expect(corners[1]).toEqual({ x: 14, y: 20 });
    expect(corners[2]).toEqual({ x: 10, y: 24 });
    expect(corners[3]).toEqual({ x: 6, y: 20 });
  });

  it('series_line_up_on_the_right_edge_of_the_candles', () => {
    expect(seriesIndex(5, 3, 0)).toBe(2);
    expect(seriesIndex(5, 3, 2)).toBe(4);
    expect(seriesIndex(2, 3, 0)).toBeNull();
    expect(seriesIndex(2, 3, 1)).toBe(0);
    expect(candleIndexForBar(10, 11, 5)).toBe(4);
    expect(candleIndexForBar(4, 11, 5)).toBe(-2);
    expect(candleIndexForBar(12, 11, 5)).toBe(6);
  });

  it('a_pane_ranges_over_what_it_shows_with_padding', () => {
    const plot = (values: readonly (number | null)[], style: PlotStyle): Decoded<PlotOutput> => ({
      ...plotOutput(values, style),
      lineWidth: 1,
      histBase: 0,
    });
    const output = emptyPineOutput({
      overlay: true,
      barCount: 10,
      plots: [plot([10, null, 20, 15], 'line')],
      hlines: [{ id: 0, value: 30, color: 0, title: null, style: 'dashed' }],
    });
    expect(paneValueRange(output, 3, 0.1)).toEqual([15 - 1.5, 30 + 1.5]);
    expect(paneValueRange(empty(3), 3, 0.1)).toEqual([0, 1]);

    const flat = emptyPineOutput({
      ...empty(3),
      plots: [plot([100], 'line')],
    });
    expect(paneValueRange(flat, 3, 0.1)).toEqual([99, 101]);

    const histogram = emptyPineOutput({
      ...empty(3),
      plots: [plot([5, 8], 'histogram')],
    });
    expect(paneValueRange(histogram, 3, 0)).toEqual([0, 8]);
  });

  it('plotcandles_extend_the_range_by_their_wicks', () => {
    const output = emptyPineOutput({
      ...empty(3),
      candles: [
        {
          id: 0,
          title: null,
          display: DISPLAY.pane,
          barStyle: false,
          editable: true,
          forceOverlay: false,
          opens: decodeNumberChannel([5]),
          highs: decodeNumberChannel([9]),
          lows: decodeNumberChannel([1]),
          closes: decodeNumberChannel([6]),
          colors: decodeNumberChannel([null]),
          wickColors: decodeNumberChannel([null]),
          borderColors: decodeNumberChannel([null]),
        },
      ],
    });
    expect(paneValueRange(output, 3, 0)).toEqual([1, 9]);
  });

  function makeLine(x1: number | null, y1: number, x2: number | null, y2: number): LineOutput {
    return {
      id: 0,
      x1,
      y1,
      x2,
      y2,
      color: 0,
      width: 1,
      style: 'solid',
      extend: 'none',
      timeAnchored: false,
      forceOverlay: false,
    };
  }

  it('only_drawings_that_overlap_the_visible_bars_count', () => {
    const base = emptyPineOutput({
      ...empty(100),
      lines: [
        makeLine(95, 10, 99, 20),
        makeLine(10, 500, 20, 600),
        makeLine(98, 40, null, Number.NaN),
      ],
    });
    expect(drawingValues(base, 10, 0)).toEqual([10, 20]);

    const withPoly = emptyPineOutput({
      ...base,
      polylines: [
        {
          id: 0,
          points: [
            { index: 96, price: 7 },
            { index: 105, price: 8 },
          ],
          closed: false,
          lineColor: null,
          fillColor: null,
          style: 'solid',
          width: 1,
          curved: false,
          forceOverlay: false,
        },
      ],
    });
    expect(drawingValues(withPoly, 10, 0)).toEqual([10, 20, 7, 8]);

    const withFutureLine = emptyPineOutput({
      ...withPoly,
      lines: [...withPoly.lines, makeLine(104, 70, 108, 80)],
    });
    expect(drawingValues(withFutureLine, 10, 0)).not.toContain(70);
    expect(drawingValues(withFutureLine, 10, 6)).toContain(70);
    expect(drawingValues(withFutureLine, 0, 0)).toEqual([]);
  });

  it('future_bars_are_capped_at_the_share_of_candles_shown', () => {
    const one = emptyPineOutput({
      ...empty(100),
      lines: [makeLine(90, 1, 104, 2)],
    });
    expect(futureBars(one, 50)).toBe(5);

    const capped = emptyPineOutput({
      ...one,
      lines: [...one.lines, makeLine(90, 1, 400, 2)],
    });
    expect(futureBars(capped, 50)).toBe(50);

    const anchoredByTime = emptyPineOutput({
      ...empty(100),
      lines: [{ ...makeLine(0, 1, 400, 2), timeAnchored: true }],
    });
    expect(futureBars(anchoredByTime, 50)).toBe(0);
    expect(futureBars(empty(100), 50)).toBe(0);
    expect(futureBars(capped, 0)).toBe(0);
  });

  it('overlay_extent_covers_only_overlay_scripts', () => {
    const overlay = emptyPineOutput({
      ...empty(10),
      plots: [{ ...plotOutput([50, 60], 'histogram'), histBase: 0 }],
      lines: [makeLine(8, 40, 12, 70)],
    });
    const pane = emptyPineOutput({
      ...empty(10),
      overlay: false,
      plots: [{ ...plotOutput([1000], 'line'), histBase: 0 }],
    });
    const extent = overlayExtent([overlay, pane], 5);
    expect(extent.futureBars).toBe(3);
    expect(extent.values).toContain(40);
    expect(extent.values).toContain(70);
    expect(extent.values).toContain(60);
    expect(extent.values).not.toContain(1000);
    expect(extent.values).not.toContain(0);
    expect(overlayExtent([], 5)).toEqual({ futureBars: 0, values: [] });
  });

  it('marker_and_extend_helpers', () => {
    expect(pointsDown('triangle_down')).toBe(true);
    expect(pointsDown('circle')).toBe(false);
    expect(isLocationBelow('below_bar')).toBe(true);
    expect(isLocationBelow('above_bar')).toBe(false);
    expect(extendsLeft('both') && extendsRight('both')).toBe(true);
    expect(extendsLeft('right')).toBe(false);
  });

  it('drawing_completeness', () => {
    const incomplete = makeLine(1, 10, null, Number.NaN);
    expect(isLineComplete(incomplete)).toBe(false);
    expect(isLineComplete(makeLine(1, 10, 2, 20))).toBe(true);
  });

  it('an_arrows_length_is_in_proportion_to_the_largest_value', () => {
    const output = {
      values: decodeNumberChannel([2, -8, null, 4]),
      minHeight: 5,
      maxHeight: 100,
    };
    const largest = arrowLargest(output);
    expect(largest).toBe(8);
    expect(arrowHeight(output, 8, largest)).toBe(100);
    expect(arrowHeight(output, -8, largest)).toBe(100);
    expect(arrowHeight(output, 0, largest)).toBe(5);
    expect(arrowHeight(output, 4, largest)).toBe(52.5);
    expect(arrowHeight(output, 1, 0)).toBe(5);
  });
});

describe('Gradient fills, plotchar and property tests on testEngine', () => {
  it('paints gradient fills with linear gradients and plotchar with characters', () => {
    const a: Decoded<PlotOutput> = { ...plotOutput([120, 125, 130], 'line'), id: 1, display: 0 };
    const b: Decoded<PlotOutput> = { ...plotOutput([100, 105, 110], 'line'), id: 2, display: 0 };
    const output = emptyPineOutput({
      overlay: true,
      barCount: 3,
      plots: [a, b],
      fills: [
        {
          id: 0,
          plotA: 1,
          plotB: 2,
          colors: decodeNumberChannel([null, null, null]),
          title: null,
          gradientTops: decodeNumberChannel([120, 125, 130]),
          gradientBottoms: decodeNumberChannel([100, 105, 110]),
          gradientTopColors: decodeNumberChannel([0xff0000ff, 0xff0000ff, 0xff0000ff]),
          gradientBottomColors: decodeNumberChannel([0x0000ffff, 0x0000ffff, 0x0000ffff]),
        },
      ],
      markers: [
        {
          id: 0,
          markerKind: 'character',
          title: null,
          character: '★',
          color: 0x00ff00ff,
          location: 'above_bar',
          style: 'circle',
          size: 'normal',
          display: DISPLAY.pane,
          forceOverlay: false,
          values: decodeBoolChannel([true, false, true]),
          prices: new Float64Array(3).fill(Number.NaN),
          colors: decodeNumberChannel([0x00ff00ff, null, 0x00ff00ff]),
          texts: ['top', null, null],
          textColors: decodeNumberChannel([0xffffffff, null, null]),
        },
      ],
    });

    const { ops } = paintPine(output, 3);
    expect(ops.filter((op) => op.op === 'createLinearGradient')).toHaveLength(2);
    const drawn = gather(ops);
    expect(drawn.texts.map((t) => t.text)).toEqual(['★', 'top', '★']);
  });

  it('property: painting arbitrary plot series and ranges never emits non-finite canvas coordinates', () => {
    const valueArb = fc.oneof(
      { weight: 4, arbitrary: fc.double({ min: -1e4, max: 1e4, noNaN: true }) },
      { weight: 1, arbitrary: fc.constant(null) },
    );
    const styleArb = fc.constantFrom(...PLOT_STYLES);

    fc.assert(
      fc.property(
        fc.array(valueArb, { minLength: 1, maxLength: 20 }),
        styleArb,
        (values, style) => {
          const output = emptyPineOutput({
            overlay: false,
            barCount: values.length,
            plots: [plotOutput(values, style)],
          });
          const [low, high] = paneValueRange(output, values.length, 0.1);
          expect(Number.isFinite(low) && Number.isFinite(high)).toBe(true);
          expect(low).toBeLessThan(high);

          const engine = testEngine();
          attachPineSeries(engine);
          const block = new Float64Array(values.length * BAR_STRIDE);
          for (let i = 0; i < values.length; i += 1) {
            block.set([i * HOUR, (i + 1) * HOUR - 1, 100, 105, 95, 102, 1], i * BAR_STRIDE);
          }
          engine.setBars(block);
          engine.setPine('p', toPineOutputView(output, 1), {
            name: 'P',
            visible: true,
            visualOrder: 'script',
            paneCollapsed: false,
            order: 0,
          });
          const { scene } = paintAll(engine);
          const list = scene.displayList();
          expect(scene.saveDepth()).toBe(0);
          for (const op of list) {
            if (op.op !== 'set') {
              for (const arg of op.args) {
                expect(arg).not.toBe('NaN');
                expect(arg).not.toBe('Infinity');
                expect(arg).not.toBe('-Infinity');
              }
            }
          }
        },
      ),
    );
  });
});

/** Every filled path in `ops`: the fill it was painted in and the points it was built from. */
function pathFills(ops: readonly DisplayOp[]): { fill: DisplayValue; points: number[][] }[] {
  const fills: { fill: DisplayValue; points: number[][] }[] = [];
  let fill: DisplayValue = '#000000';
  let points: number[][] = [];
  for (const op of ops) {
    if (op.op === 'set') {
      if (op.prop === 'fillStyle') fill = op.value;
    } else if (op.op === 'beginPath') {
      points = [];
    } else if (op.op === 'moveTo' || op.op === 'lineTo') {
      points.push([Number(op.args[0]), Number(op.args[1])]);
    } else if (op.op === 'fill') {
      fills.push({ fill, points });
    }
  }
  return fills;
}

const RED = 0xff0000ff;
const GREEN = 0x00ff00ff;
const BLUE = 0x0000ffff;

// On `paintPine`'s chart bar `i` stands at x = 10 + 20 * i and a price `p` at y = 200 - p.
describe('Series outputs on testEngine: what DegenView draws, measured', () => {
  it('a line run after a colour change starts on the last bar of the run before it', () => {
    const plot: Decoded<PlotOutput> = {
      ...plotOutput([100, 100, 100, 100], 'line'),
      colors: decodeNumberChannel([RED, RED, GREEN, GREEN]),
    };
    const { ops } = paintPine(emptyPineOutput({ overlay: true, barCount: 4, plots: [plot] }), 4);
    // The segment that ends on a bar takes that bar's colour: no gap where the colour changes.
    expect(gather(ops).segments.map((s) => [s.color, s.from[0], s.to[0]])).toEqual([
      [packedCss(RED), 10, 30],
      [packedCss(GREEN), 30, 50],
      [packedCss(GREEN), 50, 70],
    ]);
  });

  it('an area is filled down to its base, faded, in the colour of the last bar of its run', () => {
    const plot: Decoded<PlotOutput> = {
      ...plotOutput([110, 120, 130], 'area'),
      colors: decodeNumberChannel([RED, RED, GREEN]),
    };
    const { ops } = paintPine(emptyPineOutput({ overlay: true, barCount: 3, plots: [plot] }), 3);
    expect(pathFills(ops)).toEqual([
      {
        fill: packedCss(0x00ff004d),
        points: [
          [10, 90],
          [30, 80],
          [50, 70],
          [50, 100],
          [10, 100],
        ],
      },
    ]);
  });

  it('histogram bars and columns stand on their base, columns the wider', () => {
    const rects = (style: PlotStyle) => {
      const plot = { ...plotOutput([120, 180], style), histBase: 150 };
      const { ops } = paintPine(emptyPineOutput({ overlay: true, barCount: 2, plots: [plot] }), 2);
      return gather(ops).rects.map(({ x, y, width, height }) => [x, y, width, height]);
    };
    // 120 hangs from the base at 150 (y 50) down to y 80; 180 rises from it to y 20.
    expect(rects('histogram')).toEqual([
      [6.5, 50, 7, 30],
      [26.5, 20, 7, 30],
    ]);
    expect(rects('columns')).toEqual([
      [2, 50, 16, 30],
      [22, 20, 16, 30],
    ]);
  });

  it('each quad of a gradient fill takes the gradient of the bar it ends on, top colour on top', () => {
    const a: Decoded<PlotOutput> = { ...plotOutput([120, 125, 130], 'line'), id: 1, display: 0 };
    const b: Decoded<PlotOutput> = { ...plotOutput([100, 105, 110], 'line'), id: 2, display: 0 };
    const output = emptyPineOutput({
      overlay: true,
      barCount: 3,
      plots: [a, b],
      fills: [
        {
          id: 0,
          plotA: 1,
          plotB: 2,
          title: null,
          colors: decodeNumberChannel([null, null, null]),
          gradientTops: decodeNumberChannel([140, 150, 160]),
          gradientBottoms: decodeNumberChannel([100, 105, 110]),
          gradientTopColors: decodeNumberChannel([RED, RED, RED]),
          gradientBottomColors: decodeNumberChannel([BLUE, BLUE, BLUE]),
        },
      ],
    });
    const stops = [
      [0, packedCss(RED)],
      [1, packedCss(BLUE)],
    ];
    expect(pathFills(paintPine(output, 3).ops)).toEqual([
      {
        fill: { linearGradient: [0, 50, 0, 95], stops },
        points: [
          [10, 80],
          [30, 75],
          [30, 95],
          [10, 100],
        ],
      },
      {
        fill: { linearGradient: [0, 40, 0, 90], stops },
        points: [
          [30, 75],
          [50, 70],
          [50, 90],
          [30, 95],
        ],
      },
    ]);
  });

  it('a flat fill is one strip per run of one colour, the next run starting where it ends', () => {
    const a: Decoded<PlotOutput> = {
      ...plotOutput([110, 110, 110, 110], 'line'),
      id: 1,
      display: 0,
    };
    const b: Decoded<PlotOutput> = {
      ...plotOutput([100, 100, 100, 100], 'line'),
      id: 2,
      display: 0,
    };
    const none = decodeNumberChannel([null, null, null, null]);
    const output = emptyPineOutput({
      overlay: true,
      barCount: 4,
      plots: [a, b],
      fills: [
        {
          id: 0,
          plotA: 1,
          plotB: 2,
          title: null,
          colors: decodeNumberChannel([0x00ff0040, 0x00ff0040, 0x0000ff40, 0x0000ff40]),
          gradientTops: none,
          gradientBottoms: none,
          gradientTopColors: none,
          gradientBottomColors: none,
        },
      ],
    });
    const strips = pathFills(paintPine(output, 4).ops).map(({ fill, points }) => {
      const xs = points.map(([x]) => x ?? 0);
      return [fill, Math.min(...xs), Math.max(...xs)];
    });
    expect(strips).toEqual([
      [packedCss(0x00ff0040), 10, 30],
      [packedCss(0x0000ff40), 30, 70],
    ]);
  });

  it('a bgcolor band is one slot wide and as tall as the plot', () => {
    const output = emptyPineOutput({
      overlay: true,
      barCount: 3,
      backgrounds: [{ id: 0, title: null, colors: decodeNumberChannel([null, 0xff000030, null]) }],
    });
    const { engine, ops } = paintPine(output, 3);
    const { plot } = engine.frame();
    expect(gather(ops).rects).toEqual([
      { x: 20, y: plot.y, width: 20, height: plot.height, fill: packedCss(0xff000030) },
    ]);
  });

  it('plotarrow points up from under a bar for a rise and down from over it for a fall', () => {
    const output = emptyPineOutput({
      overlay: true,
      barCount: 2,
      arrows: [
        {
          id: 0,
          title: null,
          minHeight: 5,
          maxHeight: 100,
          display: DISPLAY.all,
          forceOverlay: false,
          values: decodeNumberChannel([50, -1]),
          upColors: decodeNumberChannel([0x2196f3ff, 0x2196f3ff]),
          downColors: decodeNumberChannel([RED, RED]),
        },
      ],
    });
    // Bar 0's low is 95 (y 105) and bar 1's high 106 (y 94); each tip keeps MARKER_OFFSET away,
    // each arrow in the colour of its direction. The fall is the smallest value: an arrow 6.9
    // long, shorter than a head, so all head.
    expect(pathFills(paintPine(output, 2).ops)).toEqual([
      {
        fill: packedCss(0x2196f3ff),
        points: [
          [10, 113],
          [5.5, 120],
          [14.5, 120],
        ],
      },
      {
        fill: packedCss(RED),
        points: [
          [30, 86],
          [25.5, 79.1],
          [34.5, 79.1],
        ],
      },
    ]);
  });

  it('a plotbar stem reaches its open past its own high and low; the open ticks left, the close right', () => {
    // A high of 98 and a low of 104 contradict each other and the open of 110: the stem runs
    // from 98 to 110.
    const { ops } = paintPine(oneCandleOutput(true, GREEN, null, 110, 103), 1);
    expect(gather(ops).segments.map((s) => [s.from, s.to])).toEqual([
      [
        [10, 90],
        [10, 102],
      ],
      [
        [3.2, 90],
        [10, 90],
      ],
      [
        [10, 97],
        [16.8, 97],
      ],
    ]);
  });

  it('an hline runs across the plot in its own style: dashed, dotted or solid', () => {
    const level = (id: number, value: number, style: 'dashed' | 'dotted' | 'solid') => ({
      id,
      value,
      color: RED,
      title: null,
      style,
    });
    const output = emptyPineOutput({
      overlay: true,
      barCount: 3,
      hlines: [level(0, 110, 'dashed'), level(1, 120, 'dotted'), level(2, 130, 'solid')],
    });
    const { engine, ops } = paintPine(output, 3);
    const { plot } = engine.frame();
    const right = plot.x + plot.width;
    expect(gather(ops).segments.map((s) => [s.from, s.to, s.dash])).toEqual([
      [
        [plot.x, 90],
        [right, 90],
        [6, 4],
      ],
      [
        [plot.x, 80],
        [right, 80],
        [1, 3],
      ],
      [[plot.x, 70], [right, 70], []],
    ]);
  });

  it('scrolled back, each value is drawn on its own bar and only the bars in view are recoloured', () => {
    const output = emptyPineOutput({
      overlay: true,
      barCount: 25,
      plots: [
        plotOutput(
          Array.from({ length: 25 }, (_, i) => 100 + i),
          'line',
        ),
      ],
      barColors: [
        {
          id: 0,
          title: null,
          colors: decodeNumberChannel(
            Array.from({ length: 25 }, (_, i) => (i === 20 ? RED : i === 24 ? GREEN : null)),
          ),
        },
      ],
    });
    // Three bars in view, the two newest off screen to the right: bars 20..23.
    const { engine, ops } = paintPine(output, 25, { visibleBars: 3, rightOffset: 2 });
    const frame = engine.frame();
    expect([frame.window.start, frame.window.end]).toEqual([20, 23]);
    expect(gather(ops).segments.map((s) => [s.from, s.to])).toEqual([
      [
        [10, 80],
        [30, 79],
      ],
      [
        [30, 79],
        [50, 78],
      ],
    ]);
    const recolour = frameBarColors(frame);
    expect(recolour?.(20)).toBe(packedCss(RED));
    expect(recolour?.(21)).toBeNull();
    expect(recolour?.(24)).toBeNull();
  });
});

describe('where an output sits on the chart (the chart accuracy review R1)', () => {
  const MINUTE = 60_000;

  /** A line plot over `values`, its bar 0 run on the bar opening at `firstBarTime`. */
  function anchored(values: readonly (number | null)[], firstBarTime: number | null) {
    return emptyPineOutput({
      overlay: true,
      barCount: values.length,
      firstBarTime,
      plots: [{ ...plotOutput(values, 'line'), display: DISPLAY.all }],
    });
  }

  it('R1: an output starts on the bar of its first bar time, else ends on the newest', () => {
    const bars = candles(5);
    expect(outputStart(anchored([1, 2], 0), bars)).toBe(0);
    expect(outputStart(anchored([1, 2], 2 * MINUTE), bars)).toBe(2);
    // A time the bars do not hold, or none: its last bar is the newest.
    expect(outputStart(anchored([1, 2], 2 * MINUTE + 1), bars)).toBe(3);
    expect(outputStart(anchored([1, 2], null), bars)).toBe(3);
    expect(outputStart(emptyPineOutput({ barCount: 2 }), bars)).toBe(3);
    expect(outputStart(anchored([1, 2], 0), new Float64Array())).toBe(-2);
    // Its bars past the bar before `end`: negative when it ends before it.
    expect(outputTail(anchored([1, 2], 0), bars, 5)).toBe(-3);
    expect(outputTail(anchored([1, 2], 3 * MINUTE), bars, 5)).toBe(0);
    expect(outputTail(anchored([1, 2], 3 * MINUTE), bars, 3)).toBe(2);
  });

  it('R1: an output ending before the newest bar paints, scales and reads where it ran', () => {
    // Bars 0 and 1 of three ran; bar 2 is forming.
    const output = anchored([140, 160], 0);
    const { engine, ops } = paintPine(output, 3);
    expect(gather(ops).segments.map((s) => [s.from, s.to])).toEqual([
      [
        [10, 60],
        [30, 40],
      ],
    ]);
    const frame = engine.frame();
    const target = targetForMain(frame, output);
    expect(target.tail).toBe(-1);
    expect(overlayExtent([output], 3, [target.tail]).values).toEqual([140, 160]);
    expect(paneExtent(output, 3, target.tail)).toEqual({ low: 140, high: 160 });
  });

  it('R1: the bars a phone cap leaves out come before the output, the forming one after', () => {
    // Five bars; the cap ran the newest three, a strategy two of them.
    const output = anchored([130, 150], 2 * MINUTE);
    const { ops } = paintPine(output, 5);
    expect(gather(ops).segments.map((s) => [s.from[0], s.to[0]])).toEqual([[50, 70]]);
  });

  it('R1: drawings and bar colours of an output that ends early sit on its bars', () => {
    const output = emptyPineOutput({
      overlay: true,
      barCount: 2,
      firstBarTime: 0,
      barColors: [{ id: 0, title: null, colors: decodeNumberChannel([0xff0000ff, 0x00ff00ff]) }],
      lines: [
        {
          id: 1,
          x1: 1,
          y1: 150,
          x2: 1,
          y2: 160,
          color: 0xffffffff,
          width: 1,
          style: 'solid',
          extend: 'none',
          timeAnchored: false,
          forceOverlay: false,
        },
      ],
    });
    const { engine, ops } = paintPine(output, 3);
    const vertical = gather(ops).segments.find((s) => s.from[0] === s.to[0]);
    expect(vertical?.from[0]).toBe(30);
    const recolour = frameBarColors(engine.frame());
    expect(recolour?.(0)).toBe(packedCss(0xff0000ff));
    expect(recolour?.(1)).toBe(packedCss(0x00ff00ff));
    expect(recolour?.(2)).toBeNull();
    // A drawing at its last bar reaches no further than the bar before the newest.
    expect(futureBars(output, 3, outputTail(output, candles(3), 3))).toBe(0);
    const reaching = { ...output, lines: [{ ...output.lines[0], x2: 4 } as Decoded<LineOutput>] };
    expect(futureBars(reaching, 3, -1)).toBe(2);
  });
});
