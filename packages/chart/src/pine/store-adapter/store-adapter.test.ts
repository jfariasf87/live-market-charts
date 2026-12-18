// Ported from DegenView src/pine/compiler/program.rs (`forced_overlay_visuals_split_off_a_pane_script`,
// `forced_drawings_move_to_the_main_chart_and_leave_the_pane`,
// `a_linefill_follows_its_lines_only_when_both_are_forced`,
// `a_forced_table_alone_is_a_forced_overlay`) and src/model/pine/instance.rs
// (`visual_order_defaults_to_the_script_and_overrides_it_either_way`) (GPL-3.0-only).
// Skipped from program.rs: `bar_phase_flags` (tests `BarPhase` inside the engine).
// Skipped from instance.rs: `an_instance_round_trips_with_its_inputs_and_defaults_missing_fields`
// (tested in `@md/protocol/layout`).
import {
  type BoxOutput,
  type CandleOutput,
  type Decoded,
  DISPLAY,
  type FillOutput,
  type LabelOutput,
  type LinefillOutput,
  type LineOutput,
  type PlotOutput,
  type PolylineOutput,
  type TableOutput,
} from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import type { DecodedPineOutput } from '../../api/index.ts';
import { gather, paintAll, series, testEngine } from '../../engine/testing.ts';
import { attachPineSeries } from '../series/index.ts';
import {
  createPineStoreView,
  hasForcedOverlay,
  isBehindChart,
  type PineStoreSource,
  splitForcedOverlay,
} from './index.ts';
import { decodeNumberChannel, emptyPineOutput } from './testing.ts';

function plot(id: number, forceOverlay: boolean): Decoded<PlotOutput> {
  return {
    id,
    title: null,
    values: decodeNumberChannel([1]),
    color: 0,
    lineWidth: 1,
    style: 'line',
    colors: decodeNumberChannel([0]),
    display: DISPLAY.all,
    histBase: 0,
    forceOverlay,
  };
}

function fill(id: number, plotA: number, plotB: number): Decoded<FillOutput> {
  return {
    id,
    plotA,
    plotB,
    colors: decodeNumberChannel([0]),
    title: null,
    gradientTops: new Float64Array(0),
    gradientBottoms: new Float64Array(0),
    gradientTopColors: new Float64Array(0),
    gradientBottomColors: new Float64Array(0),
  };
}

function line(id: number, forceOverlay: boolean): LineOutput {
  return {
    id,
    x1: 0,
    y1: 1,
    x2: 1,
    y2: 2,
    color: 0,
    width: 1,
    style: 'solid',
    extend: 'none',
    timeAnchored: false,
    forceOverlay,
  };
}

function label(id: number, forceOverlay: boolean): LabelOutput {
  return {
    id,
    x: 0,
    y: 1,
    text: '',
    color: null,
    textColor: 0,
    style: 'label_down',
    size: 'normal',
    tooltip: null,
    textAlign: 'center',
    yloc: 'price',
    timeAnchored: false,
    forceOverlay,
  };
}

function boxed(id: number, forceOverlay: boolean): BoxOutput {
  return {
    id,
    left: 0,
    top: 2,
    right: 1,
    bottom: 1,
    borderColor: null,
    borderWidth: 1,
    backgroundColor: null,
    borderStyle: 'solid',
    extend: 'none',
    text: '',
    textColor: 0,
    textSize: 'normal',
    textHorizontalAlign: 'center',
    textVerticalAlign: 'center',
    timeAnchored: false,
    forceOverlay,
  };
}

function table(id: number, forceOverlay: boolean): TableOutput {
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
    cells: [],
    forceOverlay,
  };
}

function polyline(id: number, forceOverlay: boolean): PolylineOutput {
  return {
    id,
    points: [],
    closed: false,
    lineColor: null,
    fillColor: null,
    style: 'solid',
    width: 1,
    curved: false,
    forceOverlay,
  };
}

function linefill(id: number, line1: number, line2: number): LinefillOutput {
  return {
    id,
    line1,
    line2,
    color: 0,
  };
}

const ids = <T extends { readonly id: number }>(items: readonly T[]): number[] =>
  items.map((item) => item.id);

describe('force_overlay split and visual order (DegenView program.rs, instance.rs)', () => {
  it('forced_overlay_visuals_split_off_a_pane_script', () => {
    const candle: Decoded<CandleOutput> = {
      id: 2,
      title: null,
      display: DISPLAY.all,
      barStyle: false,
      editable: true,
      forceOverlay: true,
      opens: decodeNumberChannel([null]),
      highs: decodeNumberChannel([null]),
      lows: decodeNumberChannel([null]),
      closes: decodeNumberChannel([null]),
      colors: decodeNumberChannel([null]),
      wickColors: decodeNumberChannel([null]),
      borderColors: decodeNumberChannel([null]),
    };
    const output = emptyPineOutput({
      overlay: false,
      barCount: 1,
      plots: [plot(0, false), plot(1, true), plot(3, true)],
      fills: [fill(10, 1, 3), fill(11, 0, 1)],
      candles: [candle],
    });
    expect(hasForcedOverlay(output)).toBe(true);
    const [pane, forced] = splitForcedOverlay(output);
    expect(forced.overlay && !forced.behindChart).toBe(true);
    expect(forced.plots).toHaveLength(2);
    expect(forced.plots[0]?.id).toBe(1);
    expect(forced.candles).toHaveLength(1);
    // The pane keeps every plot (a fill may still need the forced one) but no longer draws it.
    expect(pane.plots).toHaveLength(3);
    // A fill between two forced plots is drawn with them on the main chart; one that reaches
    // into the pane stays there.
    expect(ids(forced.fills)).toEqual([10]);
    expect(ids(pane.fills)).toEqual([11]);
    expect((pane.plots[0]?.display ?? 0) & DISPLAY.pane).not.toBe(0);
    expect((pane.plots[1]?.display ?? 0) & DISPLAY.pane).toBe(0);
    expect((pane.candles[0]?.display ?? 0) & DISPLAY.pane).toBe(0);
    expect(hasForcedOverlay(emptyPineOutput())).toBe(false);
  });

  it('forced_drawings_move_to_the_main_chart_and_leave_the_pane', () => {
    const output = emptyPineOutput({
      overlay: false,
      barCount: 1,
      lines: [line(0, true), line(1, false)],
      labels: [label(2, false), label(3, true)],
      boxes: [boxed(4, true), boxed(5, false)],
      tables: [table(6, false), table(7, true)],
      polylines: [polyline(8, true), polyline(9, false)],
    });
    expect(hasForcedOverlay(output)).toBe(true);
    const [pane, forced] = splitForcedOverlay(output);
    expect(forced.overlay && forced.barCount === 1).toBe(true);
    expect(ids(forced.lines)).toEqual([0]);
    expect(ids(pane.lines)).toEqual([1]);
    expect(ids(forced.labels)).toEqual([3]);
    expect(ids(pane.labels)).toEqual([2]);
    expect(ids(forced.boxes)).toEqual([4]);
    expect(ids(pane.boxes)).toEqual([5]);
    expect(ids(forced.tables)).toEqual([7]);
    expect(ids(pane.tables)).toEqual([6]);
    expect(ids(forced.polylines)).toEqual([8]);
    expect(ids(pane.polylines)).toEqual([9]);
  });

  it('a_linefill_follows_its_lines_only_when_both_are_forced', () => {
    const output = emptyPineOutput({
      overlay: false,
      lines: [line(0, true), line(1, true), line(2, true), line(3, false)],
      linefills: [linefill(10, 0, 1), linefill(11, 1, 3), linefill(12, 3, 3)],
    });
    const [pane, forced] = splitForcedOverlay(output);
    expect(ids(forced.linefills)).toEqual([10]);
    expect(ids(pane.linefills)).toEqual([11, 12]);
  });

  it('a_forced_table_alone_is_a_forced_overlay', () => {
    const output = emptyPineOutput({
      overlay: false,
      tables: [table(0, true)],
    });
    expect(hasForcedOverlay(output)).toBe(true);
    const unforced = emptyPineOutput({
      tables: [table(0, false)],
      lines: [line(1, false)],
      labels: [label(2, false)],
      boxes: [boxed(3, false)],
      polylines: [polyline(4, false)],
    });
    expect(hasForcedOverlay(unforced)).toBe(false);
  });

  it('visual_order_defaults_to_the_script_and_overrides_it_either_way', () => {
    expect(isBehindChart('script', true)).toBe(true);
    expect(isBehindChart('script', false)).toBe(false);
    expect(isBehindChart('front', true)).toBe(false);
    expect(isBehindChart('behind', false)).toBe(true);
  });
});

describe('PineStoreSource adapter', () => {
  it('createPineStoreView tracks live store revisions and paints updates through testEngine', () => {
    const store: { rev: number | null; output: DecodedPineOutput | null } = {
      rev: null,
      output: null,
    };
    const view = createPineStoreView(store satisfies PineStoreSource, false);
    expect(view.revision).toBe(0);
    expect(view.overlay).toBe(false);

    const engine = testEngine();
    attachPineSeries(engine);
    engine.setBars(series(10));
    engine.setPine('rsi', view, {
      name: 'RSI',
      visible: true,
      visualOrder: 'script',
      paneCollapsed: false,
      order: 0,
    });
    paintAll(engine);
    expect(engine.checkPine()).toBe(false);

    // Mutate store as PineOutputStore does when a full snapshot arrives.
    store.rev = 1;
    store.output = emptyPineOutput({
      overlay: false,
      barCount: 10,
      hlines: [{ id: 0, value: 50, color: 0xff0000ff, title: 'mid', style: 'dashed' }],
    });
    expect(view.revision).toBe(1);
    expect(engine.checkPine()).toBe(true);

    const drawn = gather(paintAll(engine).scene.displayList());
    expect(drawn.segments.some((seg) => seg.color === '#ff0000')).toBe(true);
  });
});

describe('where an output sits (the chart accuracy review R1)', () => {
  it('R1: the view and both halves of a forced split keep the first bar time', () => {
    const output = emptyPineOutput({
      overlay: false,
      barCount: 2,
      lines: [
        {
          id: 1,
          x1: 0,
          y1: 1,
          x2: 1,
          y2: 2,
          color: 0xffffffff,
          width: 1,
          style: 'solid',
          extend: 'none',
          timeAnchored: false,
          forceOverlay: true,
        },
      ],
    });
    const source: { rev: number; output: DecodedPineOutput; firstBarTime: number | null } = {
      rev: 1,
      output,
      firstBarTime: 60_000,
    };
    const view = createPineStoreView(source, false);
    expect(view.firstBarTime).toBe(60_000);
    const [pane, forced] = splitForcedOverlay(view);
    expect([pane.firstBarTime, forced.firstBarTime]).toEqual([60_000, 60_000]);
    source.firstBarTime = null;
    expect(view.firstBarTime).toBeNull();
    expect(createPineStoreView({ rev: null, output: null }).firstBarTime).toBeNull();
  });
});
