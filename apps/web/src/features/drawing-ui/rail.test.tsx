// Ported from DegenView src/ui/workspace/tool_sidebar.rs (tests), src/workspace/drawing/tool_rail.rs
// (tests), src/workspace/drawing/favorites.rs (tests) and src/workspace/drawing/mod.rs
// (`lock_all_and_unlock_all_act_on_every_chart_and_report_their_state`) (GPL-3.0-only).
// The rail beside the chart, the favorites bar and the phone's sheet, on the real chart page: what
// each tile arms, its menus, the stars, the cursors, the options, and lock, hide and remove all.
// The rail's egui geometry (its tiles' places, a short window's menu, tooltips) is the browser's
// layout here, and is not tested.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../app/store.ts';
import {
  button,
  byText,
  cleanup,
  click,
  FakeWebSocket,
  hasText,
  settle,
  viewport,
} from '../../app/testing.tsx';
import { useDrawingToolsUi } from './prefs.ts';
import {
  appear,
  charted,
  clickChart,
  type DrawingPage,
  lineAt,
  openingView,
  openUntil,
  POINTS,
  pointerDown,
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
// A page takes real time to open (its code is a dynamic import), and a loop opens one per tool.
vi.setConfig({ testTimeout: 60_000 });

const armed = (page: DrawingPage) => page.rig().frame().drawings.armed;

/** A row of the open menu, by its label. */
function row(label: string): Promise<HTMLElement> {
  return appear(() =>
    document.querySelector<HTMLElement>(`[role^="menuitem"][aria-label="${label}"]`),
  );
}

/** The labels of the open menu's rows, top to bottom. */
function rows(): string[] {
  return [...document.querySelectorAll('[role="menuitem"]')].map(
    (each) => each.getAttribute('aria-label') ?? '',
  );
}

const menuOpen = () => document.querySelector('[role="menu"]') !== null;

/** Opens a tile's menu from its corner. */
async function openCorner(label: string): Promise<void> {
  await openUntil(
    () => click(button(label)),
    () => document.querySelector('[role="menu"]'),
  );
}

/** A page whose chart holds one trend line. */
async function withLine(): Promise<DrawingPage> {
  const probe = await openingView();
  const line = lineAt(probe, 'line', POINTS[0] ?? { x: 0, y: 0 }, POINTS[1] ?? { x: 0, y: 0 });
  return renderDrawingPage({ server: serverWith([line]) });
}

describe('the rail (tool_sidebar.rs)', () => {
  it('the_strip_draws_headlessly_in_every_state', async () => {
    await renderDrawingPage();
    for (const label of [
      'Cursors',
      'Trend line',
      'Fib retracement',
      'Long position',
      'Brush',
      'Text',
      'Ruler',
      'Zoom in',
      'Magnet off',
      'Keep drawing: on (stay on the tool)',
      'Lock all drawings',
      'Hide all drawings',
      'Remove all drawings',
    ]) {
      expect(button(label), label).toBeDefined();
    }
    // With nothing drawn, there is nothing to lock, hide or remove.
    expect(button('Lock all drawings').disabled).toBe(true);
    expect(button('Hide all drawings').disabled).toBe(true);
    expect(button('Remove all drawings').disabled).toBe(true);
    expect(document.querySelector('nav[aria-label="Drawing tools"]')).not.toBeNull();
  });

  it('the_lines_tile_shows_its_last_tool_and_a_click_arms_it', async () => {
    const page = await renderDrawingPage();
    await click(button('Trend line'));
    expect(armed(page)).toBe('trend_line');
    expect(button('Trend line').getAttribute('aria-pressed'), 'lit while armed').toBe('true');
    // A second click puts it down.
    await click(button('Trend line'));
    expect(armed(page)).toBeNull();
    // A pick from the menu is the tile's tool from then on.
    await openCorner('More lines, channels and pitchforks');
    await click(await row('Schiff pitchfork'));
    expect(armed(page)).toBe('schiff_pitchfork');
    expect(hasText('Trend line')).toBe(false);
    await click(button('Schiff pitchfork'));
    expect(armed(page)).toBeNull();
    await click(button('Schiff pitchfork'));
    expect(armed(page)).toBe('schiff_pitchfork');
    // The Fibonacci tile arms its own, and lights neither of the others.
    await click(button('Fib retracement'));
    expect(armed(page)).toBe('fib_retracement');
    expect(button('Schiff pitchfork').getAttribute('aria-pressed')).toBe('false');
    expect(button('Fib retracement').getAttribute('aria-pressed')).toBe('true');
  });

  it('the_grouped_menu_opens_from_the_corner_lists_every_tool_and_arms_the_pick', async () => {
    const page = await renderDrawingPage();
    // A click on the tile itself arms its tool and opens nothing.
    await click(button('Brush'));
    expect(armed(page)).toBe('brush');
    expect(menuOpen()).toBe(false);
    await openCorner('More brushes, arrows and shapes');
    expect(menuOpen()).toBe(true);
    expect(rows()).toEqual(['Brush', 'Arrow', 'Rectangle', 'Path', 'Ellipse']);
    for (const heading of ['Brushes', 'Arrows', 'Shapes']) expect(hasText(heading)).toBe(true);
  });

  it('picking_a_row_arms_that_tool_and_closes_the_menu', async () => {
    const page = await renderDrawingPage();
    for (const tool of [
      ['Arrow', 'arrow'],
      ['Path', 'path'],
      ['Ellipse', 'ellipse'],
    ] as const) {
      await openCorner('More brushes, arrows and shapes');
      await click(await row(tool[0]));
      expect(armed(page)).toBe(tool[1]);
      expect(menuOpen(), `the menu stays open after ${tool[0]}`).toBe(false);
    }
  });

  it('the_lines_menu_lists_lines_channels_and_pitchforks_in_order', async () => {
    await renderDrawingPage();
    await openCorner('More lines, channels and pitchforks');
    expect(rows()).toEqual([
      'Trend line',
      'Ray',
      'Extended line',
      'Horizontal line',
      'Horizontal ray',
      'Vertical line',
      'Crossline',
      'Parallel channel',
      'Pitchfork',
      'Schiff pitchfork',
      'Modified Schiff pitchfork',
      'Inside pitchfork',
    ]);
  });

  it('a_row_prints_the_shortcut_of_the_tool_it_arms', async () => {
    await renderDrawingPage();
    await openCorner('More lines, channels and pitchforks');
    expect((await row('Trend line')).textContent).toContain('Alt+T');
    expect((await row('Horizontal ray')).textContent).toContain('Alt+J');
    expect((await row('Ray')).textContent).not.toContain('Alt');
  });

  it('a_star_marks_a_favorite_without_picking_the_tool_or_closing_the_menu', async () => {
    const page = await renderDrawingPage();
    await openCorner('More brushes, arrows and shapes');
    await click(button('Favorite Brush'));
    await click(button('Favorite Arrow'));
    expect(useDrawingToolsUi.getState().favorites).toEqual(['brush', 'arrow']);
    expect(armed(page), 'starring arms nothing').toBeNull();
    expect(menuOpen(), 'the menu stays open').toBe(true);
    await click(button('Favorite Brush'));
    expect(useDrawingToolsUi.getState().favorites).toEqual(['arrow']);
    // The stars are kept on this device.
    expect(JSON.parse(localStorage.getItem('md.drawingTools') ?? '{}').favorites).toEqual([
      'arrow',
    ]);
  });

  it('a_star_tells_a_screen_reader_whether_the_tool_is_a_favorite', async () => {
    useDrawingToolsUi.getState().toggleFavorite('brush');
    await renderDrawingPage();
    await openCorner('More brushes, arrows and shapes');
    expect(button('Favorite Brush').getAttribute('aria-pressed')).toBe('true');
    expect(button('Favorite Arrow').getAttribute('aria-pressed')).toBe('false');
  });

  it('a_click_on_the_name_still_arms_the_tool', async () => {
    const page = await renderDrawingPage();
    await openCorner('More brushes, arrows and shapes');
    await click(await row('Rectangle'));
    expect(armed(page)).toBe('rectangle');
    expect(menuOpen()).toBe(false);
  });

  it('the_cursor_tile_shows_the_cursor_and_a_click_opens_the_menu_without_arming_anything', async () => {
    const page = await renderDrawingPage();
    await pointerDown(button('Cursors'));
    expect(menuOpen()).toBe(true);
    expect(rows()).toEqual(['Cross', 'Dot', 'Arrow', 'Demonstration', 'Eraser']);
    expect(armed(page)).toBeNull();
    expect(page.rig().frame().cursor).toBe('cross');
  });

  it('picking_a_cursor_row_reports_it_and_closes_the_menu', async () => {
    const page = await renderDrawingPage();
    await pointerDown(button('Cursors'));
    await click(await row('Dot'));
    expect(page.rig().frame().cursor).toBe('dot');
    expect(menuOpen()).toBe(false);
    // A cursor that persists is saved with the settings.
    expect(page.server.settings.cursor).toBe('dot');
  });

  it('a_cursors_star_marks_a_favorite_without_picking_the_cursor_or_closing_the_menu', async () => {
    const page = await renderDrawingPage();
    await pointerDown(button('Cursors'));
    await click(button('Favorite Eraser'));
    expect(useDrawingToolsUi.getState().favorites).toEqual(['cursor:eraser']);
    expect(page.rig().frame().cursor).toBe('cross');
    expect(menuOpen()).toBe(true);
  });

  it('the_values_tooltip_switch_keeps_the_menu_open', async () => {
    const page = await renderDrawingPage();
    await pointerDown(button('Cursors'));
    const toggle = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]');
    if (toggle === null) throw new Error('no switch');
    expect(toggle.textContent).toContain('Values tooltip on long press');
    await click(toggle);
    expect(page.rig().frame().drawings.prefs.valuesTooltip).toBe(false);
    expect(page.server.settings.valuesTooltip).toBe(false);
    expect(menuOpen(), 'a switch does not close the menu').toBe(true);
  });

  it('zoom_in_sits_under_the_ruler_and_a_click_toggles_the_mode', async () => {
    const page = await renderDrawingPage();
    await click(button('Ruler'));
    expect(armed(page)).toBe('ruler');
    await click(button('Zoom in'));
    expect(armed(page)).toBe('zoom_in');
    await click(button('Zoom in'));
    expect(armed(page)).toBeNull();
  });

  it('cycles the magnet, and switches Keep drawing, as settings', async () => {
    const page = await renderDrawingPage();
    await click(button('Magnet off'));
    expect(page.rig().frame().drawings.prefs.magnet).toBe('weak');
    expect(button('Weak magnet').textContent, 'its strength in the corner').toContain('W');
    await click(button('Weak magnet'));
    expect(page.rig().frame().drawings.prefs.magnet).toBe('strong');
    await click(button('Strong magnet'));
    expect(page.rig().frame().drawings.prefs.magnet).toBe('off');
    expect(page.server.settings.magnet).toBe('off');
    await click(button('Keep drawing: on (stay on the tool)'));
    expect(page.rig().frame().drawings.prefs.keepDrawing).toBe(false);
    expect(page.server.settings.keepDrawing).toBe(false);
    // Off, a placed drawing puts the tool down.
    await click(button('Trend line'));
    await clickChart(page, POINTS[0] ?? { x: 0, y: 0 });
    await clickChart(page, POINTS[1] ?? { x: 0, y: 0 });
    expect(charted(page)).toHaveLength(1);
    expect(armed(page)).toBeNull();
    expect(button('Trend line').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('the rail and the workspace (tool_rail.rs)', () => {
  it('zoom_in_and_a_drawing_tool_are_one_choice', async () => {
    const page = await renderDrawingPage();
    await click(button('Trend line'));
    await click(button('Zoom in'));
    expect(armed(page), 'Zoom In takes the pointer from the tool').toBe('zoom_in');
    await click(button('Brush'));
    expect(armed(page)).toBe('brush');
    await click(button('Zoom in'));
    await pointerDown(button('Cursors'));
    await click(await row('Cross'));
    expect(armed(page), 'the cursor puts it down').toBeNull();
  });

  it('picking_a_cursor_puts_down_the_tool_and_zoom_and_is_remembered', async () => {
    const page = await renderDrawingPage();
    await click(button('Trend line'));
    await pointerDown(button('Cursors'));
    await click(await row('Dot'));
    expect(armed(page)).toBeNull();
    expect(page.rig().frame().cursor).toBe('dot');
    await click(button('Zoom in'));
    await pointerDown(button('Cursors'));
    await click(await row('Arrow'));
    expect(armed(page)).toBeNull();
    expect(page.server.settings.cursor, 'saved, so the next page starts on it').toBe('arrow');
  });

  it('an_armed_tool_or_zoom_holds_the_cross_and_the_choice_waits', async () => {
    const page = await renderDrawingPage();
    await pointerDown(button('Cursors'));
    await click(await row('Arrow'));
    await click(button('Brush'));
    expect(page.rig().frame().cursor).toBe('cross');
    await click(button('Brush'));
    expect(page.rig().frame().cursor, 'the strip gives it back').toBe('arrow');
    await click(button('Zoom in'));
    expect(page.rig().frame().cursor).toBe('cross');
    await press({ key: 'Escape', code: 'Escape' });
    expect(page.rig().frame().cursor, 'and so does Escape').toBe('arrow');
  });

  it('the_eraser_and_demonstration_are_modes_of_the_moment_that_are_never_remembered', async () => {
    for (const moment of ['Eraser', 'Demonstration'] as const) {
      const page = await withLine();
      await pointerDown(button('Cursors'));
      await click(await row('Dot'));
      await act(async () => page.rig().engine.selectDrawings(['line']));
      await settle(2);
      await pointerDown(button('Cursors'));
      await click(await row(moment));
      const mode = moment === 'Eraser' ? 'eraser' : 'demonstration';
      expect(page.rig().frame().cursor).toBe(mode);
      expect(page.rig().frame().drawings.selected, 'nothing stays picked').toEqual([]);
      expect(page.server.settings.cursor, 'the next page starts on the resting cursor').toBe('dot');
      // Escape puts it down, back to the resting cursor.
      await press({ key: 'Escape', code: 'Escape' });
      expect(page.rig().frame().cursor).toBe('dot');
      // Arming a tool holds the cross; Escape then ends the tool, not the cursor under it.
      await pointerDown(button('Cursors'));
      await click(await row(moment));
      await click(button('Brush'));
      expect(page.rig().frame().cursor).toBe('cross');
      await press({ key: 'Escape', code: 'Escape' });
      expect(page.rig().frame().cursor, 'the mode waits under the tool').toBe(mode);
      await press({ key: 'Escape', code: 'Escape' });
      expect(page.rig().frame().cursor).toBe('dot');
      cleanup();
      FakeWebSocket.reset();
    }
  });
});

describe('lock, hide and remove all (workspace/drawing/mod.rs)', () => {
  it('lock_all_and_unlock_all_act_on_every_chart_and_report_their_state', async () => {
    const page = await withLine();
    await click(button('Lock all drawings'));
    expect(charted(page).every((row) => (row as { locked?: boolean }).locked === true)).toBe(true);
    expect(button('Unlock all drawings').getAttribute('aria-pressed')).toBe('true');
    // One undo step.
    await press({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(button('Lock all drawings')).toBeDefined();
    await click(button('Lock all drawings'));
    await click(button('Unlock all drawings'));
    expect(charted(page).some((row) => (row as { locked?: boolean }).locked === true)).toBe(false);
  });

  it('hides every drawing from sight, as a view that is never saved', async () => {
    const page = await withLine();
    await click(button('Hide all drawings'));
    expect(charted(page).every((row) => (row as { hidden?: boolean }).hidden === true)).toBe(true);
    expect(page.server.puts, 'a view: nothing is saved').toEqual([]);
    await click(button('Show all drawings'));
    expect(charted(page).some((row) => (row as { hidden?: boolean }).hidden === true)).toBe(false);
    // So does its shortcut.
    await press({ key: 'h', code: 'KeyH', ctrlKey: true, altKey: true });
    expect(button('Show all drawings')).toBeDefined();
  });

  it('asks before it removes every drawing, and an undo puts them back', async () => {
    const page = await withLine();
    await click(button('Remove all drawings'));
    expect(hasText('Remove all drawings?')).toBe(true);
    expect(hasText('1 drawing will be removed from this chart. You can undo it.')).toBe(true);
    // Cancel has the keyboard, so Return does not destroy.
    expect(document.activeElement?.textContent).toBe('Cancel');
    await click(button('Cancel'));
    expect(charted(page)).toHaveLength(1);
    await click(button('Remove all drawings'));
    await click(button('Remove All'));
    expect(charted(page)).toHaveLength(0);
    await press({ key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(charted(page)).toHaveLength(1);
  });
});

describe('the favorites bar (favorites.rs)', () => {
  it('a_star_is_shared_through_the_store_and_arms_nothing', async () => {
    const page = await renderDrawingPage();
    await click(button('Brush'));
    await openCorner('More lines, channels and pitchforks');
    await click(button('Favorite Trend line'));
    expect(armed(page), 'starring leaves the armed tool as it was').toBe('brush');
    expect(document.querySelector('[aria-label="Favorite drawing tools"]')).not.toBeNull();
  });

  it('taking_the_star_off_the_armed_tool_keeps_it_armed', async () => {
    useDrawingToolsUi.getState().toggleFavorite('brush');
    const page = await renderDrawingPage();
    const bar = () => document.querySelector('[aria-label="Favorite drawing tools"]');
    const inBar = () => bar()?.querySelector<HTMLButtonElement>('[aria-label="Brush"]') ?? null;
    await click(inBar() as HTMLButtonElement);
    expect(armed(page)).toBe('brush');
    expect(inBar()?.getAttribute('aria-pressed')).toBe('true');
    // The lit button puts it down, as a tile does.
    await click(inBar() as HTMLButtonElement);
    expect(armed(page)).toBeNull();
    await click(inBar() as HTMLButtonElement);
    useDrawingToolsUi.getState().toggleFavorite('brush');
    await settle(2);
    expect(bar(), 'nothing starred, no bar').toBeNull();
    expect(armed(page)).toBe('brush');
  });

  it('a_cursors_star_is_the_same_list_and_its_button_picks_the_cursor_and_puts_it_down_again', async () => {
    useDrawingToolsUi.getState().toggleFavorite('cursor:eraser');
    const page = await renderDrawingPage();
    const eraser = () =>
      document
        .querySelector('[aria-label="Favorite drawing tools"]')
        ?.querySelector<HTMLButtonElement>('[aria-label="Eraser"]') as HTMLButtonElement;
    expect(page.rig().frame().cursor).toBe('cross');
    await click(eraser());
    expect(page.rig().frame().cursor).toBe('eraser');
    // The lit button puts the cursor down, back to the cross.
    await click(eraser());
    expect(page.rig().frame().cursor).toBe('cross');
    // A cursor button takes the pointer from an armed tool and from Zoom In.
    await click(button('Brush'));
    await click(eraser());
    expect(armed(page)).toBeNull();
    expect(page.rig().frame().cursor).toBe('eraser');
  });

  it('a name this build does not know is kept and left out of the bar', async () => {
    localStorage.setItem('md.drawingTools', JSON.stringify({ favorites: ['wolfe_wave', 'ray'] }));
    useDrawingToolsUi.getState().reload();
    await renderDrawingPage();
    const bar = document.querySelector('[aria-label="Favorite drawing tools"]');
    expect(bar?.querySelectorAll('button')).toHaveLength(1);
    useDrawingToolsUi.getState().toggleFavorite('brush');
    expect(JSON.parse(localStorage.getItem('md.drawingTools') ?? '{}').favorites).toEqual([
      'wolfe_wave',
      'ray',
      'brush',
    ]);
  });
});

describe('the drawings not read yet', () => {
  it('keeps the tools down until the drawings load, and says when they did not', async () => {
    const server = serverWith([]);
    server.failGet = 'storage_unavailable';
    await renderDrawingPage({ server });
    expect(button('Trend line').disabled).toBe(true);
    expect(button('Ruler').disabled, 'the ruler keeps nothing').toBe(false);
    expect(hasText(/The drawings didn’t load, so none can be made yet/)).toBe(true);
    server.failGet = null;
    await click(byText('Try again'));
    await settle();
    expect(button('Trend line').disabled).toBe(false);
    expect(hasText(/The drawings didn’t load/)).toBe(false);
  });
});

describe('the phone’s sheet', () => {
  it('has a button that opens every tool on a sheet, and no rail', async () => {
    viewport(390);
    const page = await renderDrawingPage();
    expect(document.querySelector('nav[aria-label="Drawing tools"]')).toBeNull();
    await click(button('Drawing tools'));
    const sheet = document.querySelector('[role="dialog"]');
    expect(sheet?.textContent).toContain('Drawing tools');
    // Every choice is a 44 px target.
    const choices = [...(sheet?.querySelectorAll('button[aria-pressed]') ?? [])];
    expect(choices.length).toBeGreaterThan(24);
    for (const choice of choices) expect(choice.className).toContain('min-h-11');
    await click(byText('Rectangle'));
    expect(armed(page)).toBe('rectangle');
    expect(document.querySelector('[role="dialog"]'), 'a pick puts the sheet away').toBeNull();
    expect(button('Drawing tools: Rectangle')).toBeDefined();
    await click(button('Drawing tools: Rectangle'));
    await click(byText('Stop drawing'));
    expect(armed(page)).toBeNull();
  });

  it('switches the options from the sheet', async () => {
    viewport(390);
    const page = await renderDrawingPage();
    await click(button('Drawing tools'));
    await click(byText('Strong'));
    expect(page.rig().frame().drawings.prefs.magnet).toBe('strong');
  });
});
