// Ported from DegenView src/ui/drawing/layer/tests/mod.rs (MARK: Text on a line,
// `the_text_of_a_shape_is_still_edited_in_the_dialog_not_in_place`) and
// src/ui/drawing/layer/tests/note_tests.rs (GPL-3.0-only).
// The editor in place, on the real chart page: a selected line's "Add text" opens it, Return or
// leaving the field keeps the text as one step, Shift+Return adds a line, Escape drops the edit and
// is spent on it, and the keys typed never reach the chart. A Text drawing is made only with its
// text. Typing into a real text field (selection, the clipboard, input methods) is the browser's.
import type { Point, Projection } from '@md/chart/api';
import type { DrawingLayer } from '@md/drawings/framework';
import type { Drawing } from '@md/protocol/drawing';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../app/store.ts';
import {
  button,
  cleanup,
  click,
  FakeWebSocket,
  hasText,
  settle,
  viewport,
} from '../../app/testing.tsx';
import { toolContextOf } from './place.ts';
import { useDrawingToolsUi } from './prefs.ts';
import {
  charted,
  clickChart,
  type DrawingPage,
  lineAt,
  newest,
  openingView,
  POINTS,
  press,
  renderDrawingPage,
  saved,
  serverWith,
} from './testing.tsx';

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  useAppStore.getState().setTheme('dark');
  localStorage.clear();
  useDrawingToolsUi.getState().reload();
});
afterEach(cleanup);
// A page takes real time to open (its code is a dynamic import), and a loop opens one per tool.
vi.setConfig({ testTimeout: 60_000 });

const P0 = POINTS[0] as Point;
const P1 = POINTS[1] as Point;

/** A page whose chart holds `drawings`, the first one selected (`line_awaiting_text`). */
async function awaiting(
  make: (page: Projection) => Drawing[] = (page) => [lineAt(page, 'line', P0, P1)],
) {
  const probe = await openingView();
  const drawings = make(probe);
  const page = await renderDrawingPage({ server: serverWith(drawings) });
  const [first] = drawings;
  if (first !== undefined) {
    await act(async () => page.rig().engine.selectDrawings([first.id]));
    await settle(2);
  }
  return page;
}

/** Where drawing `id`'s text goes, as the tool lays it out now (`text_place`). */
function textPlace(page: DrawingPage, id: string): Point {
  const engine = page.rig().engine;
  const layer = engine.drawingPort as DrawingLayer;
  const drawing = charted(page).find((row) => row.id === id) as Drawing;
  const ctx = toolContextOf(engine.frame());
  const spec = layer.controller.specOf(drawing);
  const geometry = layer.controller.geometry(drawing, ctx);
  const box = spec?.textBox?.(geometry) ?? null;
  if (box === null) throw new Error('no text place');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function editor(): HTMLTextAreaElement | null {
  return document.querySelector('textarea');
}

/** Types `text` into the editor in place of what it holds. */
async function typeText(text: string): Promise<void> {
  const field = editor();
  if (field === null) throw new Error('no editor');
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** A key pressed in the editor. */
async function key(key: string, shiftKey = false): Promise<void> {
  const field = editor();
  if (field === null) throw new Error('no editor');
  await press({ key, code: key, shiftKey }, field);
}

const textOf = (page: DrawingPage, id = 'line') =>
  (charted(page).find((row) => row.id === id) as Drawing | undefined)?.text;

describe('text on a line (layer/tests/mod.rs)', () => {
  it('a_selected_line_invites_text_and_a_click_on_the_invitation_opens_the_editor', async () => {
    const page = await awaiting();
    expect(editor()).toBeNull();
    await clickChart(page, textPlace(page, 'line'));
    expect(editor()).not.toBeNull();
    expect(document.activeElement, 'the field has the keyboard').toBe(editor());
    expect(
      page.rig().frame().drawings.selected,
      'the line stays selected while it is typed on',
    ).toEqual(['line']);
    expect(charted(page)).toHaveLength(1);
  });

  it('typed_text_is_kept_by_return_as_one_undo_step', async () => {
    const page = await awaiting();
    await clickChart(page, textPlace(page, 'line'));
    await typeText('sup');
    await typeText('support');
    await saved(page);
    expect(page.server.puts, 'nothing is written while typing').toEqual([]);
    expect(textOf(page)).toBeUndefined();
    await key('Enter');
    expect(editor()).toBeNull();
    expect(textOf(page)).toBe('support');
    expect(newest(page).tool).toBe('trend_line');
    // One edit, one step.
    await press({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(textOf(page)).toBeUndefined();
    await press({ key: 'y', code: 'KeyY', ctrlKey: true });
    expect(textOf(page)).toBe('support');
    // The text now shows where it was invited, and a click on it edits it again.
    await clickChart(page, textPlace(page, 'line'));
    expect(editor()?.value).toBe('support');
  });

  it('escape_drops_the_edit_and_is_spent_on_it', async () => {
    const page = await awaiting();
    await clickChart(page, textPlace(page, 'line'));
    await typeText('never');
    await key('Escape');
    expect(editor()).toBeNull();
    expect(textOf(page)).toBeUndefined();
    expect(page.rig().frame().drawings.selected, 'so it does not also deselect the line').toEqual([
      'line',
    ]);
    await saved(page);
    expect(page.server.puts).toEqual([]);
  });

  it('keys_typed_into_the_editor_do_not_reach_the_chart', async () => {
    const page = await awaiting();
    await clickChart(page, textPlace(page, 'line'));
    await typeText('x');
    await key('Backspace');
    await key('Delete');
    expect(charted(page), 'Delete and Backspace edit the text, not the chart').toHaveLength(1);
    expect(editor()).not.toBeNull();
    // Return with the editor open keeps the text; it opens no properties.
    await key('Enter');
    expect(editor()).toBeNull();
    expect(hasText('Changes show on the chart; OK keeps them')).toBe(false);
    // Nor does a tool's shortcut typed into it arm the tool.
    await clickChart(page, textPlace(page, 'line'));
    await press({ key: 't', code: 'KeyT', altKey: true }, editor() as HTMLTextAreaElement);
    expect(page.rig().frame().drawings.armed).toBeNull();
  });

  it('shift_return_adds_a_line_and_return_keeps_both', async () => {
    const page = await awaiting();
    await clickChart(page, textPlace(page, 'line'));
    await typeText('one');
    await key('Enter', true);
    expect(editor(), 'Shift+Return does not end the edit').not.toBeNull();
    await typeText('one\ntwo');
    await key('Enter');
    expect(textOf(page)).toBe('one\ntwo');
  });

  it('clearing_the_text_leaves_the_line_without_any', async () => {
    const page = await awaiting();
    const plain = JSON.stringify(newest(page));
    await clickChart(page, textPlace(page, 'line'));
    await typeText('hi');
    await key('Enter');
    expect(textOf(page)).toBe('hi');
    await clickChart(page, textPlace(page, 'line'));
    await typeText('');
    await key('Enter');
    expect(textOf(page)).toBeUndefined();
    expect(JSON.stringify(newest(page))).toBe(plain);
  });

  it('a_locked_line_offers_no_text_and_a_drawing_that_cannot_hold_text_none', async () => {
    const page = await awaiting((probe) => [lineAt(probe, 'line', P0, P1, { locked: true })]);
    await clickChart(page, textPlace(page, 'line'));
    expect(editor()).toBeNull();
    expect(hasText('Add text')).toBe(false);
    // A path has no text.
    cleanup();
    FakeWebSocket.reset();
    const path = await awaiting((probe) => [{ ...lineAt(probe, 'path', P0, P1), tool: 'path' }]);
    expect(document.querySelector('[role="toolbar"][aria-label="Drawing"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Add text"]')).toBeNull();
    expect(path.rig().frame().drawings.selected).toEqual(['path']);
  });

  it('the_edit_ends_when_the_line_is_deleted_under_it', async () => {
    const page = await awaiting();
    await clickChart(page, textPlace(page, 'line'));
    expect(editor()).not.toBeNull();
    await act(async () =>
      page
        .rig()
        .engine.emit('drawingCommands', [{ kind: 'delete', drawing: newest(page), index: 0 }]),
    );
    await settle(2);
    expect(editor()).toBeNull();
  });

  it('opens from the toolbar’s Add text, and leaving the field keeps the text', async () => {
    const page = await awaiting();
    await click(button('Add text'));
    expect(editor()).not.toBeNull();
    await typeText('level');
    await act(async () => editor()?.blur());
    await settle(2);
    expect(editor()).toBeNull();
    expect(textOf(page)).toBe('level');
    expect(button('Edit text'), 'a line with text edits it').toBeDefined();
  });

  it('the_text_of_a_shape_is_still_edited_in_the_dialog_not_in_place', async () => {
    const middle = { x: (P0.x + P1.x) / 2, y: (P0.y + P1.y) / 2 };
    // A point on each shape's outline: its top edge, its line, its leftmost point.
    for (const [tool, on] of [
      ['rectangle', { x: middle.x, y: P0.y }],
      ['arrow', middle],
      ['ellipse', { x: P0.x, y: middle.y }],
    ] as const) {
      const page = await awaiting((probe) => [{ ...lineAt(probe, 'shape', P0, P1), tool }]);
      expect(document.querySelector('[aria-label="Add text"]'), tool).toBeNull();
      await clickChart(page, on);
      expect(editor(), tool).toBeNull();
      expect(page.rig().frame().drawings.selected, tool).toEqual(['shape']);
      cleanup();
      FakeWebSocket.reset();
    }
  });
});

describe('the Text tool (note_tests.rs)', () => {
  it('a_text_waits_for_its_text_and_escape_leaves_nothing_behind', async () => {
    const page = await renderDrawingPage();
    await click(button('Text'));
    await clickChart(page, P0);
    // It opens its editor, and is not added yet.
    expect(editor()?.getAttribute('aria-label')).toBe('New text');
    expect(charted(page), 'text is not added yet').toEqual([]);
    await key('Escape');
    expect(editor()).toBeNull();
    expect(charted(page)).toEqual([]);
    await saved(page);
    expect(page.server.puts, 'and is no undo step, nothing is saved').toEqual([]);
    expect(page.rig().frame().drawings.armed, 'the tool stays armed for the next one').toBe('text');
  });

  it('keeping_no_text_adds_nothing', async () => {
    const page = await renderDrawingPage();
    await click(button('Text'));
    await clickChart(page, P0);
    await typeText('   ');
    await key('Enter');
    expect(charted(page)).toEqual([]);
    expect(editor()).toBeNull();
  });

  it('a_text_is_added_with_its_text_in_one_undo_step_at_the_clicked_point', async () => {
    const page = await renderDrawingPage();
    await click(button('Text'));
    await clickChart(page, P0);
    await typeText('Breakout');
    await key('Enter');
    expect(charted(page)).toHaveLength(1);
    expect(newest(page).text).toBe('Breakout');
    expect(page.rig().frame().drawings.selected).toEqual([newest(page).id]);
    const { projection } = page.rig().frame();
    const [anchor] = newest(page).anchors;
    expect(
      Math.abs(projection.x(projection.indexOfTime(anchor?.time ?? 0)) - P0.x),
      'where it was clicked',
    ).toBeLessThan(1);
    await press({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(charted(page), 'one step').toEqual([]);
  });
});
