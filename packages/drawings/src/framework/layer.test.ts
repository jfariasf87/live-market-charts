// Ported from DegenView src/ui/drawing/layer/mod.rs (`paint`, `paint_draft`, `paint_drawing`) and
// src/ui/drawing/render.rs (the ruler's readout, its tests) (GPL-3.0-only).
// What the drawing layer paints, and where: the stored drawings on the scene, what moves with the
// pointer on the overlay, the handles of the one selected drawing and the frame of a locked one,
// the tags on the axes, the Eraser's faint marks, and the ruler with its readout.
import { BAR_OFFSET, RecordingContext } from '@md/chart/api';
import { lastPriceBand } from '@md/chart/render';
import { gather, HOUR } from '@md/chart/testing';
import { themeMetrics } from '@md/chart/theme';
import { BAR_STRIDE } from '@md/protocol/base';
import type { Anchor, Drawing } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import { DRAWING_TEXT_EN } from '../api/index.ts';
import { toolRegistry, V1_TOOL_SPECS, V1_TOOLS } from '../registry/index.ts';
import {
  barsBetween,
  coverageText,
  duration,
  percentText,
  priceText,
  rulerReadout,
} from './ruler.ts';
import { DrawingRig, LINE, line, RIG_TOOLS } from './testing.ts';

const at = (bar: number, price: number): Anchor => ({ time: bar * HOUR, price });
const first = line('first', at(300, 260), at(340, 290));
const level: Drawing = { id: 'level', tool: 'horizontal_line', anchors: [at(320, 270)] };

type LayerName = 'drawings' | 'drawing-tags' | 'drawing-edit';

/** What one of the drawing layer's layers paints on the rig's frame now. */
function painted(rig: DrawingRig, name: LayerName): RecordingContext {
  const layer = rig.layer.layers.find((each) => each.id === name);
  if (layer === undefined) throw new Error(name);
  const ctx = new RecordingContext();
  layer.paint(ctx, rig.frame());
  return ctx;
}

function arcs(ctx: RecordingContext): number {
  return ctx.displayList().filter((op) => op.op === 'arc').length;
}

function middleOf(rig: DrawingRig, drawing: Drawing): { x: number; y: number } {
  const [a, b] = drawing.anchors.map((anchor) => rig.at(anchor));
  return { x: ((a?.x ?? 0) + (b?.x ?? 0)) / 2, y: ((a?.y ?? 0) + (b?.y ?? 0)) / 2 };
}

describe('painting', () => {
  it('stored drawings paint with the chart and their handles over it', () => {
    const rig = new DrawingRig({ drawings: [first] });
    expect(gather(painted(rig, 'drawings').displayList()).segments.length).toBeGreaterThan(0);
    expect(arcs(painted(rig, 'drawing-edit')), 'no handles unselected').toBe(0);
    rig.select(['first']);
    expect(arcs(painted(rig, 'drawing-edit')), 'its two ends').toBe(2);
    expect(painted(rig, 'drawings').saveDepth()).toBe(0);
  });

  it('a_locked_selection_shows_a_frame_not_handles', () => {
    const rig = new DrawingRig({ drawings: [{ ...first, locked: true }] });
    rig.select(['first']);
    const edit = painted(rig, 'drawing-edit');
    expect(arcs(edit)).toBe(0);
    expect(edit.displayList().filter((op) => op.op === 'roundRect')).toHaveLength(1);
  });

  it('a_hovered_trend_line_shows_its_ends', () => {
    const rig = new DrawingRig({ drawings: [first] });
    rig.send('move', middleOf(rig, first), { button: null });
    expect(rig.frame().drawings.hovered).toBe('first');
    expect(arcs(painted(rig, 'drawing-edit'))).toBe(2);
    // A hovered drawing is drawn with its halo on the scene: a wider stroke under the line.
    const widths = gather(painted(rig, 'drawings').displayList()).segments.map(
      (segment) => segment.width,
    );
    expect(Math.max(...widths) - Math.min(...widths)).toBe(5);
  });

  it('a_dragged_drawing_leaves_the_scene_for_the_overlay_while_it_moves', () => {
    const rig = new DrawingRig({ drawings: [first] });
    const from = middleOf(rig, first);
    const sceneSegments = () => gather(painted(rig, 'drawings').displayList()).segments.length;
    const resting = sceneSegments();
    rig.press(from);
    rig.dragTo(from, { x: from.x + 40, y: from.y });
    expect(sceneSegments(), 'off the scene').toBe(0);
    expect(
      gather(painted(rig, 'drawing-edit').displayList()).segments.length,
      'on the overlay',
    ).toBeGreaterThan(0);
    rig.release({ x: from.x + 40, y: from.y });
    const back = gather(painted(rig, 'drawings').displayList()).segments;
    expect(resting).toBe(1);
    // Back on the scene, moved by the drag, and selected: with its halo under it.
    expect(back).toHaveLength(2);
    expect(back[1]?.from[0]).toBeCloseTo(rig.at(first.anchors[0] as Anchor).x + 40, 2);
  });

  it('edits_repaint_the_scene_when_they_begin_and_end_and_not_as_they_move', () => {
    const rig = new DrawingRig({ drawings: [first] });
    const from = middleOf(rig, first);
    const layer = rig.layer.layers.find((each) => each.id === 'drawings');
    if (layer === undefined) throw new Error('the drawings layer');
    let paints = 0;
    const paint = layer.paint.bind(layer);
    Object.assign(layer, {
      paint: (...args: Parameters<typeof paint>) => {
        paints += 1;
        paint(...args);
      },
    });
    const sceneRepainted = (act: () => void): boolean => {
      const before = paints;
      act();
      return paints > before;
    };
    // Selected already: no selection change repaints the scene for the edit.
    rig.select(['first']);
    rig.press(from);
    expect(
      sceneRepainted(() =>
        rig.send('move', { x: from.x + 20, y: from.y }, { button: null, pressed: true }),
      ),
      'the edit begins',
    ).toBe(true);
    expect(
      sceneRepainted(() =>
        rig.send('move', { x: from.x + 30, y: from.y }, { button: null, pressed: true }),
      ),
      'it moves',
    ).toBe(false);
    expect(
      sceneRepainted(() => rig.release({ x: from.x + 30, y: from.y })),
      'it ends',
    ).toBe(true);
  });

  it('a_draft_shows_its_handles_on_the_overlay_and_a_stroke_none', () => {
    const rig = new DrawingRig();
    rig.arm('trend_line');
    rig.click({ x: 200, y: 200 });
    rig.send('move', { x: 300, y: 260 }, { button: null });
    const edit = painted(rig, 'drawing-edit');
    expect(arcs(edit), 'the placed anchor and the one following the pointer').toBe(2);
    expect(gather(painted(rig, 'drawings').displayList()).segments, 'nothing stored yet').toEqual(
      [],
    );

    const stroke = new DrawingRig();
    stroke.arm('brush');
    stroke.press({ x: 200, y: 200 });
    stroke.dragTo({ x: 200, y: 200 }, { x: 300, y: 260 });
    expect(arcs(painted(stroke, 'drawing-edit'))).toBe(0);
  });

  it('a_level_tags_its_price_on_the_axis_in_the_axis_words', () => {
    const rig = new DrawingRig({ drawings: [level] });
    const tags = gather(painted(rig, 'drawing-tags').displayList());
    expect(tags.texts.map((text) => text.text)).toEqual([rig.frame().format.tag(270)]);
    const [text] = tags.texts;
    expect(text?.x, 'on the price axis').toBeGreaterThan(
      rig.frame().plot.x + rig.frame().plot.width,
    );
    // While it is dragged, its tag moves with it on the overlay.
    rig.select(['level']);
    const on = rig.at(level.anchors[0] as Anchor);
    rig.press(on);
    rig.dragTo(on, { x: on.x, y: on.y - 40 });
    expect(gather(painted(rig, 'drawing-tags').displayList()).texts).toEqual([]);
    expect(gather(painted(rig, 'drawing-edit').displayList()).texts).toHaveLength(1);
  });

  it('a level at the last price puts its tag past the last-price tag, so both read', () => {
    const probe = new DrawingRig();
    const frame = probe.frame();
    const count = frame.candles.length / BAR_STRIDE;
    const last = frame.candles[(count - 1) * BAR_STRIDE + BAR_OFFSET.close] ?? Number.NaN;
    const band = lastPriceBand(frame);
    if (band === null) throw new Error('Expected the last price in view');
    const atLast: Drawing = { id: 'at-last', tool: 'horizontal_line', anchors: [at(320, last)] };
    const rig = new DrawingRig({ drawings: [atLast] });
    const [text] = gather(painted(rig, 'drawing-tags').displayList()).texts;
    expect(text?.text).toBe(rig.frame().format.tag(last));
    const { tagHalfHeight: half } = themeMetrics(rig.frame().theme);
    expect(text?.y, 'under the last-price tag, not on it').toBeCloseTo(band.bottom + 1 + half, 2);
  });

  it('what_a_sweep_has_passed_over_is_drawn_faint', () => {
    const rig = new DrawingRig({ drawings: [first] });
    rig.engine.setCursor('eraser');
    rig.press(middleOf(rig, first));
    const list = painted(rig, 'drawings').displayList();
    expect(
      list.some((op) => op.op === 'set' && op.prop === 'globalAlpha' && op.value === 0.3),
    ).toBe(true);
  });

  it('a_drawing_wholly_off_the_plot_is_not_painted', () => {
    const away = line('away', at(100, 260), at(120, 290));
    const rig = new DrawingRig({ drawings: [away] });
    expect(gather(painted(rig, 'drawings').displayList()).segments).toEqual([]);
  });

  it('the_ruler_shows_its_box_and_what_it_measures', () => {
    const rig = new DrawingRig();
    rig.arm('ruler');
    const [a, b] = [rig.at(at(300, 250)), rig.at(at(324, 275))];
    rig.drag(a, b.x - a.x, b.y - a.y);
    const texts = gather(painted(rig, 'drawing-edit').displayList()).texts.map((text) => text.text);
    expect(texts).toEqual([expect.stringMatching(/^\+10\.00% \(\+/), '25 bars · 1d']);
  });

  it('paints the ruler readout using setText without recreating the layer', () => {
    const rig = new DrawingRig();
    rig.layer.setText({
      ...DRAWING_TEXT_EN,
      bars: (count) => (count === 1 ? '1 barra' : `${count} barras`),
    });
    rig.arm('ruler');
    const [a, b] = [rig.at(at(300, 250)), rig.at(at(324, 275))];
    rig.drag(a, b.x - a.x, b.y - a.y);
    const texts = gather(painted(rig, 'drawing-edit').displayList()).texts.map((text) => text.text);
    expect(texts).toEqual([expect.stringMatching(/^\+10\.00% \(\+/), '25 barras · 1d']);
  });
});

describe('the ruler readout', () => {
  it('readout_up_and_down', () => {
    const up = rulerReadout(100, 104.23, 10, 3600);
    expect(percentText(up)).toBe('+4.23%');
    const down = rulerReadout(100, 90, 1, 30);
    expect(percentText(down)).toBe('-10.00%');
    expect(coverageText(down)).toBe('1 bar');
    expect(coverageText(rulerReadout(1, 1, 23, 138 * 3600))).toBe('23 bars · 5d 18h');
  });

  it('the_ruler_writes_its_price_as_the_chart_does', () => {
    const rig = new DrawingRig();
    const down = rulerReadout(2500, 67.81, 3, 60);
    expect(priceText(down, rig.frame().format.price)).toBe(`-${rig.frame().format.price(2432.19)}`);
  });

  it('bars_between_is_inclusive', () => {
    const rig = new DrawingRig();
    const ctx = rig.context();
    expect(barsBetween(300 * HOUR, 301 * HOUR, ctx)).toBe(2);
    expect(barsBetween(300 * HOUR, 300 * HOUR, ctx)).toBe(1);
    expect(barsBetween(303 * HOUR, 300 * HOUR, ctx)).toBe(4);
  });

  it('a_duration_reads_in_days_hours_and_minutes', () => {
    expect(duration(59)).toBe('');
    expect(duration(60)).toBe('1m');
    expect(duration(3600)).toBe('1h');
    expect(duration(3660)).toBe('1h 1m');
    expect(duration(86_400)).toBe('1d');
    expect(duration(90_000)).toBe('1d 1h');
  });
});

describe('the registry', () => {
  it('holds one row a v1 tool, and refuses a stranger or a second row', () => {
    expect(toolRegistry(RIG_TOOLS).size).toBe(RIG_TOOLS.length);
    expect(() => toolRegistry([LINE, LINE])).toThrow('two rows');
    expect(() => toolRegistry([{ ...LINE, id: 'ruler' as never }])).toThrow(
      'not a v1 drawing tool',
    );
    // The tool tasks append their rows to V1_TOOL_SPECS.
    expect(V1_TOOLS.size).toBe(V1_TOOL_SPECS.length);
  });
});
