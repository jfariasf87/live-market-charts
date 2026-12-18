// Ported from DegenView src/ui/drawing/layer/tests/mod.rs (`the_duplicate_shortcut_copies_the_selection`,
// `a_dialog_that_has_the_keyboard_keeps_return_delete_and_duplicate`) and
// src/workspace/drawing/tools.rs (`escape`) (GPL-3.0-only).
// The keys on the real chart page: undo and redo of drawing changes, the tools' hotkeys, Escape's
// steps back, and Delete, Return and the duplicate shortcut, which a field or a dialog with the
// keyboard keeps for itself.
import type { Point } from '@md/chart/api';
import type { DrawingLayer } from '@md/drawings/framework';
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
import { useDrawingToolsUi } from './prefs.ts';
import {
  charted,
  clickChart,
  lineAt,
  newest,
  openingView,
  POINTS,
  press,
  renderDrawingPage,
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
vi.setConfig({ testTimeout: 60_000 });

const P0 = POINTS[0] as Point;
const P1 = POINTS[1] as Point;
const ctrl = (key: string, extra: KeyboardEventInit = {}) => ({
  key,
  code: `Key${key.toUpperCase()}`,
  ctrlKey: true,
  ...extra,
});

/** A page holding one line, selected. */
async function selectedLine() {
  const page = await renderDrawingPage({
    server: serverWith([lineAt(await openingView(), 'line', P0, P1)]),
  });
  await act(async () => page.rig().engine.selectDrawings(['line']));
  await settle(2);
  return page;
}

describe('undo and redo', () => {
  it('takes back what was drawn, and does it again, one step a press', async () => {
    const page = await renderDrawingPage();
    await click(button('Trend line'));
    await clickChart(page, P0);
    await clickChart(page, P1);
    await clickChart(page, POINTS[2] as Point);
    await clickChart(page, POINTS[3] as Point);
    expect(charted(page)).toHaveLength(2);
    await press(ctrl('z'));
    expect(charted(page)).toHaveLength(1);
    await press(ctrl('z'));
    expect(charted(page)).toHaveLength(0);
    await press(ctrl('z'));
    expect(charted(page), 'nothing earlier to undo').toHaveLength(0);
    await press(ctrl('Z', { shiftKey: true }));
    expect(charted(page)).toHaveLength(1);
    await press(ctrl('y'));
    expect(charted(page)).toHaveLength(2);
  });

  it('leaves a field’s own undo to it', async () => {
    const page = await selectedLine();
    const field = document.createElement('input');
    document.body.append(field);
    await click(button('Delete'));
    expect(charted(page)).toHaveLength(0);
    await press(ctrl('z'), field);
    expect(charted(page), 'Ctrl+Z in a field is the field’s').toHaveLength(0);
    await press(ctrl('z'));
    expect(charted(page)).toHaveLength(1);
  });
});

describe('the tools’ hotkeys', () => {
  it('arm their tool with Alt (Option), and put it down again', async () => {
    const page = await renderDrawingPage();
    for (const [letter, tool] of [
      ['t', 'trend_line'],
      ['h', 'horizontal_line'],
      ['j', 'horizontal_ray'],
      ['v', 'vertical_line'],
      ['c', 'crossline'],
      ['f', 'fib_retracement'],
    ] as const) {
      await press({ key: letter, code: `Key${letter.toUpperCase()}`, altKey: true });
      expect(page.rig().frame().drawings.armed, letter).toBe(tool);
    }
    await press({ key: 'f', code: 'KeyF', altKey: true });
    expect(page.rig().frame().drawings.armed).toBeNull();
    // The tile of the tool's menu shows it from then on.
    expect(button('Fib retracement')).toBeDefined();
    await press({ key: 'h', code: 'KeyH', altKey: true });
    expect(button('Horizontal line').getAttribute('aria-pressed')).toBe('true');
  });

  it('leave a focused text field alone', async () => {
    const page = await renderDrawingPage();
    const field = document.createElement('input');
    document.body.append(field);
    await press({ key: 't', code: 'KeyT', altKey: true }, field);
    expect(page.rig().frame().drawings.armed).toBeNull();
  });
});

describe('Escape (tools.rs)', () => {
  it('drops a drawing in progress, then puts the tool down, then the selection', async () => {
    const page = await selectedLine();
    await click(button('Trend line'));
    await clickChart(page, POINTS[2] as Point);
    const layer = page.rig().engine.drawingPort as DrawingLayer;
    expect(layer.controller.state, 'a draft waits for its second point').toBe('placing');
    // The page has the keyboard: the chart is handed Escape first and drops the draft.
    await press({ key: 'Escape', code: 'Escape' });
    expect(layer.controller.state).toBe('idle');
    expect(page.rig().frame().drawings.armed, 'the draft went, the tool stays').toBe('trend_line');
    await clickChart(page, POINTS[3] as Point);
    expect(charted(page), 'a new draft, nothing made').toHaveLength(1);
    await press({ key: 'Escape', code: 'Escape' });
    await press({ key: 'Escape', code: 'Escape' });
    expect(page.rig().frame().drawings.armed).toBeNull();
    await act(async () => page.rig().engine.selectDrawings(['line']));
    await press({ key: 'Escape', code: 'Escape' });
    expect(page.rig().frame().drawings.selected).toEqual([]);
  });
});

describe('the chart’s keys', () => {
  it('deletes the selection with Delete or Backspace, from the page or the chart', async () => {
    const page = await selectedLine();
    await press({ key: 'Delete', code: 'Delete' });
    expect(charted(page)).toHaveLength(0);
    await press(ctrl('z'));
    await act(async () => page.rig().engine.selectDrawings(['line']));
    const host = document.querySelector('[role="application"]') as HTMLElement;
    await press({ key: 'Backspace', code: 'Backspace' }, host);
    expect(charted(page)).toHaveLength(0);
  });

  it('the_duplicate_shortcut_copies_the_selection', async () => {
    const page = await selectedLine();
    await press(ctrl('d'));
    expect(charted(page)).toHaveLength(2);
    expect(page.rig().frame().drawings.selected).toEqual([newest(page).id]);
  });

  it('a_dialog_that_has_the_keyboard_keeps_return_delete_and_duplicate', async () => {
    const page = await selectedLine();
    await click(button('Settings'));
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    const tab = dialog.querySelector('[role="tab"]') as HTMLElement;
    await press({ key: 'Delete', code: 'Delete' }, tab);
    await press({ key: 'Backspace', code: 'Backspace' }, tab);
    expect(charted(page), 'Delete belongs to the dialog').toHaveLength(1);
    await press(ctrl('d'), tab);
    expect(charted(page), 'so does the duplicate shortcut').toHaveLength(1);
    await click(button('Cancel'));
    // With the dialog gone they work again: Return opens the properties.
    await act(async () => page.rig().engine.selectDrawings(['line']));
    await press({ key: 'Enter', code: 'Enter' });
    expect(hasText('Changes show on the chart; OK keeps them')).toBe(true);
  });
});
