// Ported from DegenView src/ui/drawing/layer/tests/{erase_tests,inert_tests}.rs (GPL-3.0-only).
// The Eraser and Demonstration cursors on the drawing layer: the Eraser removes what a click or a
// sweep passes over, as one undo step once the button is let go, never a locked or hidden drawing
// nor a row this version cannot read; Demonstration leaves every drawing alone. Tests that were
// about egui's frames (a press and release in one frame) have no counterpart: events arrive one by
// one here.
import { HOUR, plus } from '@md/chart/testing';
import { DEFAULT_VIEWPORT } from '@md/core/chart/viewport';
import type { Anchor, Drawing, StoredDrawing } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import { box, DrawingRig, line } from './testing.ts';

const at = (bar: number, price: number): Anchor => ({ time: bar * HOUR, price });

function erasing(drawings: readonly StoredDrawing[]): DrawingRig {
  const rig = new DrawingRig({ drawings });
  rig.engine.setCursor('eraser');
  rig.paint();
  return rig;
}

function middleOf(rig: DrawingRig, drawing: Drawing): { x: number; y: number } {
  const [a, b] = drawing.anchors.map((anchor) => rig.at(anchor));
  return { x: ((a?.x ?? 0) + (b?.x ?? 0)) / 2, y: ((a?.y ?? 0) + (b?.y ?? 0)) / 2 };
}

const first = line('first', at(300, 260), at(340, 290));
const second = line('second', at(300, 240), at(340, 250));
const level: Drawing = { id: 'level', tool: 'horizontal_line', anchors: [at(320, 270)] };

describe('the Eraser', () => {
  it('a_click_erases_every_kind_of_drawing_in_one_undo_step', () => {
    const kinds: Drawing[] = [
      first,
      box('box', at(300, 260), at(340, 290)),
      level,
      { id: 'path', tool: 'path', anchors: [at(300, 250), at(320, 280), at(340, 255)] },
      { id: 'stroke', tool: 'brush', anchors: [at(300, 250), at(340, 260)] },
    ];
    for (const drawing of kinds) {
      const rig = erasing([drawing]);
      rig.click(rig.at(drawing.anchors[0] as Anchor));
      expect(rig.batches, drawing.id).toHaveLength(1);
      expect(
        rig.batches[0]?.map((command) => command.kind),
        drawing.id,
      ).toEqual(['delete']);
      expect(rig.drawings, drawing.id).toEqual([]);
    }
  });

  it('nothing_is_erased_until_the_button_is_let_go_and_what_is_passed_over_is_marked', () => {
    const rig = erasing([first, second]);
    const from = middleOf(rig, first);
    rig.press(from);
    rig.send('move', middleOf(rig, second), { button: null, pressed: true });
    expect([...rig.layer.controller.marked()].sort()).toEqual(['first', 'second']);
    expect(rig.batches, 'nothing yet').toEqual([]);
    rig.release(middleOf(rig, second));
    expect(rig.batches).toHaveLength(1);
    expect(
      rig.batches[0]?.map((command) => (command.kind === 'delete' ? command.drawing.id : '')),
    ).toEqual(['second', 'first']);
  });

  it('a_sweep_removes_everything_it_crosses_as_one_step_and_the_mode_stays_on', () => {
    const rig = erasing([first, second, level]);
    rig.drag({ x: rig.xOf(320), y: 40 }, 0, 420);
    expect(rig.drawings).toEqual([]);
    expect(rig.batches).toHaveLength(1);
    expect(rig.frame().cursor).toBe('eraser');
  });

  it('a_quick_drag_cannot_step_over_a_thin_line', () => {
    const rig = erasing([level]);
    const y = rig.at(level.anchors[0] as Anchor).y;
    const from = { x: 200, y: y - 150 };
    rig.press(from);
    rig.send('move', { x: 200, y: y + 150 }, { button: null, pressed: true });
    rig.release({ x: 200, y: y + 150 });
    expect(rig.drawings).toEqual([]);
  });

  it('a_move_across_the_whole_plot_never_skips_a_thin_line', () => {
    const rig = erasing([level]);
    const { plot } = rig.frame();
    rig.press({ x: plot.x + 5, y: plot.y + 2 });
    rig.send(
      'move',
      { x: plot.x + plot.width - 5, y: plot.y + plot.height - 2 },
      { button: null, pressed: true },
    );
    rig.release({ x: plot.x + plot.width - 5, y: plot.y + plot.height - 2 });
    expect(rig.drawings).toEqual([]);
  });

  it('a_locked_drawing_is_left_alone_and_says_so', () => {
    const locked = { ...first, locked: true };
    const rig = erasing([locked]);
    rig.send('move', middleOf(rig, locked), { button: null });
    expect(rig.cursor(), 'the pointer says it is protected').toBe('not-allowed');
    rig.click(middleOf(rig, locked));
    expect(rig.drawings).toEqual([locked]);
    expect(rig.batches).toEqual([]);
  });

  it('hidden_and_other_timeframe_drawings_are_out_of_reach', () => {
    const hidden = { ...first, hidden: true };
    const daily = { ...second, visibility: { hours: false } };
    const rig = erasing([hidden, daily]);
    rig.click(middleOf(rig, first));
    rig.click(middleOf(rig, second));
    expect(rig.drawings).toEqual([hidden, daily]);
  });

  it('a_row_this_version_cannot_read_is_never_touched', () => {
    const unknown = {
      id: 'future',
      tool: 'some_future_tool',
      anchors: [at(320, 270)],
    } as StoredDrawing;
    const rig = erasing([unknown, first]);
    rig.drag({ x: rig.xOf(320), y: 40 }, 0, 420);
    expect(rig.drawings).toEqual([unknown]);
    expect(rig.batches[0]).toEqual([{ kind: 'delete', drawing: first, index: 1 }]);
  });

  it('a_click_on_overlapping_drawings_takes_the_top_one_only', () => {
    const under = box('under', at(300, 240), at(340, 300));
    const over = box('over', at(305, 245), at(335, 295));
    const rig = erasing([under, over]);
    rig.click(middleOf(rig, over));
    expect(rig.drawings.map((row) => row.id)).toEqual(['under']);
  });

  it('escape_cancels_a_sweep_and_the_rest_of_the_press_does_not_pan', () => {
    const rig = erasing([first, second]);
    rig.press(middleOf(rig, first));
    expect(rig.key('Escape'), 'spent on the sweep').toBe(true);
    rig.send('move', middleOf(rig, second), { button: null, pressed: true });
    rig.send('move', plus(middleOf(rig, second), 200, 0), { button: null, pressed: true });
    rig.release(plus(middleOf(rig, second), 200, 0));
    expect(rig.batches).toEqual([]);
    expect(rig.engine.viewport).toEqual(DEFAULT_VIEWPORT);
  });

  it('empty_space_erases_nothing_and_still_holds_the_drag', () => {
    const rig = erasing([first]);
    rig.drag({ x: 120, y: 440 }, 200, -10);
    expect(rig.batches).toEqual([]);
    expect(rig.engine.viewport, 'no pan under the Eraser').toEqual(DEFAULT_VIEWPORT);
  });

  it('the_eraser_neither_selects_nor_opens_the_drawing_menu', () => {
    const rig = erasing([first]);
    rig.send('down', middleOf(rig, first), { button: 'secondary' });
    expect(rig.events('contextMenu').map((menu) => menu.target)).toEqual([{ kind: 'plot' }]);
    expect(rig.selected()).toEqual([]);
  });

  it('putting_the_eraser_down_mid_sweep_drops_it', () => {
    const rig = erasing([first, second]);
    rig.press(middleOf(rig, first));
    rig.engine.setCursor('cross');
    rig.send('move', middleOf(rig, second), { button: null, pressed: true });
    rig.release(middleOf(rig, second));
    expect(rig.batches).toEqual([]);
    expect(rig.layer.controller.marked().size).toBe(0);
  });
});

describe('Demonstration', () => {
  it('demonstration_picks_moves_and_deletes_nothing', () => {
    const rig = new DrawingRig({ drawings: [first] });
    rig.engine.setCursor('demonstration');
    rig.click(middleOf(rig, first));
    rig.drag(middleOf(rig, first), 60, 20);
    rig.key('Delete');
    expect(rig.selected()).toEqual([]);
    expect(rig.batches).toEqual([]);
    expect(rig.engine.viewport, 'nor pans').toEqual(DEFAULT_VIEWPORT);
  });

  it('demonstration_keeps_the_charts_menu_on_a_right_click', () => {
    const rig = new DrawingRig({ drawings: [first] });
    rig.engine.setCursor('demonstration');
    rig.send('down', middleOf(rig, first), { button: 'secondary' });
    expect(rig.events('contextMenu').map((menu) => menu.target)).toEqual([{ kind: 'plot' }]);
  });
});
